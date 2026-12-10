"""Shared before/after preview payload for DirtyBirds nodes.

Any node that changes an image it was handed can emit one of these, and the
shared ``installComparePreview`` in ``web/db_shared.js`` renders it as the
click-to-flip compare view. One payload contract, one renderer — rather than a
private pair per node that drifts.

Not a node package: ``nodes/__init__.py`` imports from an explicit list, so this
module is only ever pulled in by the nodes that use it.
"""

# The keys the JS side reads. Changing one means changing db_shared.js with it,
# which tests/test_finish.py checks.
BEFORE_KEY = "db_compare_before"
AFTER_KEY = "db_compare_after"
CAPTION_KEY = "db_compare_caption"


def resolution(image):
    """``WIDTHxHEIGHT`` for a BHWC IMAGE tensor, or "" if it isn't one."""
    try:
        return f"{int(image.shape[2])}×{int(image.shape[1])}"
    except (AttributeError, IndexError, TypeError, ValueError):
        return ""


# Longest edge, in pixels, of the PNG a preview is saved at.
#
# These previews are decoration: the compare view is 190px tall and the batch
# strip's thumbnails are smaller still. Saving at full resolution meant ✨ Finish
# — the one node whose whole job is making images bigger — wrote two 4096px PNGs
# per run and handed both to the browser, which decoded them at full size into a
# 190px box. Two ~67MB bitmaps per node, per run, and the before image is never
# torn down; that stall on the main thread is what froze the canvas. 512 is
# comfortably more than either view can show, even on a HiDPI display.
PREVIEW_MAX_EDGE = 512


def _downscale_for_preview(image, max_edge=PREVIEW_MAX_EDGE):
    """Resample a BHWC IMAGE down to ``max_edge`` on its long edge.

    Returns ``image`` untouched when it is already small enough, and on any
    failure — a preview that cannot be shrunk is still worth showing.
    """
    try:
        height, width = int(image.shape[1]), int(image.shape[2])
        longest = max(height, width)
        max_edge = max(1, int(max_edge))
        if longest <= max_edge:
            return image

        # Plain torch, not comfy.utils.common_upscale. This module is imported
        # by every node that shows a before/after and deliberately pulls in
        # nothing from ComfyUI at module scope; a thumbnail does not justify
        # making that a runtime dependency. Antialiased bilinear is the right
        # filter for a large downsample anyway, and no one is inspecting detail
        # in a 190px box.
        import torch.nn.functional as F

        ratio = max_edge / float(longest)
        target_h = max(1, int(round(height * ratio)))
        target_w = max(1, int(round(width * ratio)))
        samples = image.movedim(-1, -3).float()
        out = F.interpolate(
            samples,
            size=(target_h, target_w),
            mode="bilinear",
            align_corners=False,
            antialias=True,
        )
        return out.movedim(-3, -1).clamp(0.0, 1.0)
    except Exception:  # noqa: BLE001
        return image


def save_preview(image, max_edge=PREVIEW_MAX_EDGE):
    """Temp-save an IMAGE tensor, returning ComfyUI's ``images`` list or None.

    The one place a node is allowed to reach for ``PreviewImage``. The image is
    downscaled to ``max_edge`` first; ``None`` preserves full resolution for
    explicitly opening an image. Returns None
    on any failure: a preview is a convenience and must never fail the graph.
    """
    if image is None:
        return None
    try:
        from nodes import PreviewImage

        output = image if max_edge is None else _downscale_for_preview(image, max_edge)
        return PreviewImage().save_images(output)["ui"]["images"]
    except Exception:  # noqa: BLE001
        return None


def compare_preview(before, after, caption="", full_size=False):
    """Save ``before``/``after`` as temp previews for the compare view.

    Returns the ``ui`` dict, or None when there is nothing worth showing.

    None when ``after`` is ``before`` — the same tensor means nothing ran, and
    writing two identical temp PNGs every run to show an unchanged image is pure
    cost. None on any failure too: a preview is a convenience and must never be
    able to fail the graph.
    """
    if after is before or before is None or after is None:
        return None
    before_images = save_preview(before)
    after_images = save_preview(after)
    if not before_images or not after_images:
        return None
    result = {
        BEFORE_KEY: before_images,
        AFTER_KEY: after_images,
        CAPTION_KEY: [str(caption or "")],
    }
    if full_size:
        # Keep full-resolution files out of the inline image elements. They are
        # opened only on demand, without retaining another tensor in memory.
        result["db_compare_full"] = save_preview(after, max_edge=None) or []
    return result


def stage_previews(preview, snapshots, enabled=None):
    """Attach per-stage pairs, reusing files shared by adjacent stages."""
    images = iter(snapshots.items())
    _, original = next(images)
    final = next(reversed(snapshots.values()))
    if preview is None:
        # With every stage bypassed, all five comparisons share one image.
        if original is not final:
            return None
        original_inline = save_preview(original)
        if not original_inline:
            return None
        preview = {
            BEFORE_KEY: original_inline,
            AFTER_KEY: original_inline,
            CAPTION_KEY: [resolution(original)],
        }
    if not preview.get(BEFORE_KEY) or not preview.get(AFTER_KEY):
        return preview

    def full_size(image, inline, saved=None):
        if max(image.shape[1:3]) <= PREVIEW_MAX_EDGE:
            return inline
        return saved or save_preview(image, max_edge=None) or inline

    original_inline = preview[BEFORE_KEY]
    final_inline = preview[AFTER_KEY]
    original_full = full_size(original, original_inline)
    final_full = original_full if original is final else full_size(
        final, final_inline, preview.get("db_compare_full")
    )
    preview["db_compare_full"] = final_full
    preview["db_compare_full_before"] = original_full
    cache = {id(original): (original_inline, original_full), id(final): (final_inline, final_full)}

    def files(image):
        key = id(image)
        if key not in cache:
            inline = save_preview(image) or []
            cache[key] = (inline, full_size(image, inline) if inline else [])
        return cache[key]

    stages = {}
    previous = original
    for name, image in images:
        before, full_before = files(previous)
        after, full_after = files(image)
        if before and after:
            stages[name] = {
                "before": before, "after": after,
                "fullBefore": full_before, "fullAfter": full_after,
                "unchanged": image is previous,
                "enabled": enabled is None or bool(enabled[name]),
            }
        previous = image
    preview["db_compare_stages"] = [stages]
    return preview
