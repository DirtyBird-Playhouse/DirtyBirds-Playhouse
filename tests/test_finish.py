"""Tests for the ✨ Final Touch node and shared finishing helpers.

These passes briefly lived inside the Inpainting node. That merge left twelve of
its twenty inputs inert whenever you were not inpainting, so they were split back
out: inpainting is an authored, masked edit; these are global, automatic
finishing passes that need no model, VAE, conditioning or mask.
"""

import importlib.util
import re
import sys
from pathlib import Path

import torch

from _comfy_env import load_node_package

ROOT = Path(__file__).resolve().parents[1]


def _load_module():
    """Load the node as a package so its relative imports resolve.

    ``upscale`` and ``face_restore`` touch ComfyUI's folder_paths at import, so
    without a real ComfyUI they raise — which is why the node guards them. The
    tests below exercise only the parts that stand alone.
    """
    return load_node_package("finish")


def _finish_without_new_stages(node, **kwargs):
    return node.finish(
        clarity_enabled=False, deconvolution_enabled=False, **kwargs,
    )


def _sharpen():
    """The sharpen module alone — pure torch, no ComfyUI needed."""
    path = ROOT / "nodes" / "finish" / "sharpen.py"
    spec = importlib.util.spec_from_file_location("db_sharpen", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# --------------------------------------------------------------------------- #
# Sharpen — a port of blueprints/.glsl/Sharpen_23.frag
# --------------------------------------------------------------------------- #


def test_sharpen_matches_the_blueprint_shader():
    """edges = centre*4 - top - bottom - left - right; out = centre + edges*strength"""
    sharpen = _sharpen()
    image = torch.zeros((1, 5, 5, 3))
    image[0, 2, 2] = 1.0  # single bright pixel

    out = sharpen.sharpen_image(image, 0.5)

    # Centre: 1 + 0.5*(1*4) = 3.0 -> clamped to 1.0
    assert torch.allclose(out[0, 2, 2], torch.ones(3))
    # A 4-neighbour: 0 + 0.5*(0*4 - 1) = -0.5 -> clamped to 0
    assert torch.allclose(out[0, 1, 2], torch.zeros(3))
    # Untouched corner stays put.
    assert torch.allclose(out[0, 0, 0], torch.zeros(3))
    # Strength 0 is an exact no-op, same object semantics as the other passes.
    assert sharpen.sharpen_image(image, 0.0) is image


def _textured(size=96):
    """Noise through a small blur: real detail at ~1-2px, like a render has.

    NOT a linear gradient. A Laplacian is a second derivative and is exactly
    zero on one, so a ramp measures only the border rows where edge-clamping
    breaks the linearity -- an artifact, not the filter working.
    """
    torch.manual_seed(0)
    noise = torch.rand(1, 3, size, size)
    kernel = torch.ones(3, 1, 3, 3) / 9.0
    padded = torch.nn.functional.pad(noise, (1, 1, 1, 1), mode="replicate")
    return torch.nn.functional.conv2d(padded, kernel, groups=3).movedim(-3, -1)


def test_sharpen_strength_increases_the_effect():
    sharpen = _sharpen()
    image = _textured()

    previous = 0.0
    for amount in (0.25, 0.5, 1.0, 2.0):
        moved = (sharpen.sharpen_image(image, amount) - image).abs().mean().item()
        assert moved > previous, f"strength {amount} did not increase the effect"
        previous = moved


def test_sharpen_stencil_widens_with_an_upscale():
    """One strength must mean the same thing with or without an upscale.

    The stencil samples the pixels touching the centre, which is right at native
    resolution and far too fine after one. Detail spans more pixels, neighbours
    are nearly identical, and the filter finds nothing. Measured before this
    fix: at 4x, strength 2.35 moved the image 0.0296 -- weaker than strength
    0.50 with no upscale (0.0724). Reported as "the slider does nothing".
    """
    sharpen = _sharpen()
    base = _textured()
    import torch.nn.functional as F

    upscaled = (
        F.interpolate(base.movedim(-1, -3), scale_factor=4, mode="bicubic")
        .movedim(-3, -1)
        .clamp(0, 1)
    )

    native = (sharpen.sharpen_image(base, 2.35) - base).abs().mean().item()
    unscaled_stencil = (
        (sharpen.sharpen_image(upscaled, 2.35, 1) - upscaled).abs().mean().item()
    )
    scaled_stencil = (
        (sharpen.sharpen_image(upscaled, 2.35, 4) - upscaled).abs().mean().item()
    )

    assert unscaled_stencil < native / 4, "the defect itself: a fixed stencil fades"
    assert scaled_stencil > native * 0.75, "widening it must restore the effect"

    # Spacing 1 is the untouched blueprint behaviour, and is the default.
    assert torch.equal(
        sharpen.sharpen_image(base, 2.35), sharpen.sharpen_image(base, 2.35, 1)
    )


def test_sharpen_border_has_no_halo():
    """GLSL texture() is clamp-to-edge; zero padding would darken the border."""
    sharpen = _sharpen()
    flat = torch.full((1, 8, 8, 3), 0.5)
    # A perfectly flat image has no edges, so sharpening must not change it —
    # least of all at the border, where the padding mode shows up.
    assert torch.allclose(sharpen.sharpen_image(flat, 2.0), flat, atol=1e-6)


def test_finish_needs_no_model_vae_or_conditioning():
    """The whole point of the split: no pipe required, works on any IMAGE."""
    module = _load_module()
    schema = module.DirtyBirdsFinish.INPUT_TYPES()

    assert "db_pipe" not in schema["required"], "the pipe must stay optional"
    for name in ("model", "vae", "positive", "negative", "mask"):
        assert name not in schema["required"]


def test_image_may_arrive_by_socket_or_by_pipe():
    """Neither may be 'required': the pipe alone is a legitimate wiring.

    Marking ``image`` required makes ComfyUI refuse to queue a graph that feeds
    the node only through db_pipe -- "Required input slots have no connection
    feeding them" -- even though the pipe is carrying the image.
    """
    module = _load_module()
    schema = module.DirtyBirdsFinish.INPUT_TYPES()

    assert "image" not in schema["required"]
    assert set(schema["optional"]) == {"db_pipe", "image"}
    assert schema["optional"]["image"] == ("IMAGE",)

    node = module.DirtyBirdsFinish()
    from_pipe = torch.rand((1, 8, 8, 3))
    _finished_pipe, _ = _finish_without_new_stages(
        node, db_pipe={"images": from_pipe}, face_restore_enabled=False, sharpen_enabled=False,
    )
    out = _finished_pipe["images"]
    assert out is from_pipe, "the pipe's image must be used when none is wired"

    # An explicit wire beats whatever the chain is carrying.
    direct = torch.rand((1, 8, 8, 3))
    _finished_pipe, _ = _finish_without_new_stages(
        node, image=direct, db_pipe={"images": from_pipe},
        face_restore_enabled=False, sharpen_enabled=False,
    )
    out = _finished_pipe["images"]
    assert out is direct


def test_finish_errors_when_no_image_reaches_it():
    """A silent pass-through of nothing is worse than a named failure."""
    module = _load_module()
    node = module.DirtyBirdsFinish()

    import pytest

    with pytest.raises(ValueError, match="no image"):
        node.finish()



def test_every_pass_is_on_by_default():
    schema = _load_module().DirtyBirdsFinish.INPUT_TYPES()["required"]
    for stage in ("clarity", "deconvolution", "face_restore", "sharpen"):
        assert schema[f"{stage}_enabled"] == ("BOOLEAN", {"default": True})
    assert schema["face_restore"][1]["default"] == "GFPGAN"
    assert schema["sharpen"][1]["default"] == 0.15
    assert not {"upscale_model", "upscale_scale"} & schema.keys()


def test_clarity_defaults_match_crt_reference():
    module = _load_module()
    schema = module.DirtyBirdsFinish.INPUT_TYPES()["required"]
    expected = {
        "ClarityRadius": 3,
        "ClarityOffset": 2.00,
        "ClarityStrength": 0.40,
        "ClarityBlendMode": "Vivid Light",
        "ClarityBlendIfDark": 50,
        "ClarityBlendIfLight": 205,
        "ClarityDarkIntensity": 0.40,
        "ClarityLightIntensity": 0.00,
    }
    assert {name: schema[name][1]["default"] for name in expected} == expected
    assert module._CLARITY_DEFAULTS == expected


def test_finish_passes_the_pipe_through_without_mutating_it():
    """It can sit mid-chain, but must never edit the caller's pipe."""
    module = _load_module()
    image = torch.rand((1, 8, 8, 3))
    source = {"images": None, "model": object(), "loader_settings": {"keep": True}}

    pipe, _ = _finish_without_new_stages(module.DirtyBirdsFinish(),
        image=image, sharpen=0.5, db_pipe=source, face_restore_enabled=False
    )
    out = pipe["images"]

    assert pipe is not source
    assert source["images"] is None, "input pipe was mutated"
    assert pipe["model"] is source["model"], "pipe contents must survive"
    assert pipe["loader_settings"] is not source["loader_settings"]
    assert pipe["images"] is out
    assert not torch.equal(out, image), "sharpen should have changed the image"


def test_finish_works_with_no_pipe_at_all():
    module = _load_module()
    image = torch.rand((1, 8, 8, 3))
    pipe, finished = _finish_without_new_stages(
        module.DirtyBirdsFinish(), image=image, sharpen=0.5, face_restore_enabled=False,
    )
    assert pipe["images"] is finished
    assert torch.equal(finished, module.sharpen_image(image, 0.5))


def test_finish_ui_hides_exactly_the_widgets_the_node_declares():
    declared = set(_load_module().DirtyBirdsFinish.INPUT_TYPES()["required"])
    source = (ROOT / "web/jsdirtybirds_finish.js").read_text(encoding="utf-8")
    stages = source.split("const stages = [", 1)[1].split("export function", 1)[0]
    assert all(f'"{name}"' in stages for name in declared)
    assert "names.map((name) => [name, hideWidget(node, name)])" in source


def test_finish_ui_sizes_from_a_constant_not_a_measurement():
    """Panel heights are hand-maintained across this pack on purpose: measuring
    content and calling setSize re-triggers the measurement that resized it."""
    source = (ROOT / "web" / "jsdirtybirds_finish.js").read_text(encoding="utf-8")
    assert re.search(r"^const PANEL_H = \d+;", source, re.M)
    # The constant is a CONTENT height; reserveHeight adds ComfyUI's per-widget
    # chrome on top of it. That is arithmetic on a known number, not a
    # measurement, so the no-feedback-loop rule below still holds.
    assert "getMinHeight: () => reserveHeight(panelHeight)" in source
    assert "ResizeObserver" not in source
    assert "computeSize()" not in source


def test_finish_ui_marks_fidelity_inert_for_non_codeformer():
    """codeformer_fidelity does nothing on GFPGAN, so the UI must say so."""
    source = (ROOT / "web" / "jsdirtybirds_finish.js").read_text(encoding="utf-8")
    assert "db-finish-inert" in source
    css = (ROOT / "web" / "css" / "style.css").read_text(encoding="utf-8")
    assert ".db-finish-inert" in css




def test_face_restore_strength_belongs_in_face_restore_section():
    source = (ROOT / "web/jsdirtybirds_finish.js").read_text(encoding="utf-8")
    restore = source.split('["Face Restore", "face_restore_enabled"', 1)[1]
    restore = restore.split('["Sharpen", "sharpen_enabled"', 1)[0]
    assert '["Strength", "face_restore_strength"]' in restore
    assert '["CodeFormer Fidelity", "codeformer_fidelity"]' in restore


# --------------------------------------------------------------------------- #
# Before/After compare
# --------------------------------------------------------------------------- #


class _FakePreviewImage:
    """Stand-in for ComfyUI's PreviewImage, which needs a real install."""

    saved = []

    def save_images(self, images):
        _FakePreviewImage.saved.append(images)
        return {
            "ui": {
                "images": [
                    {
                        "filename": f"db_{len(_FakePreviewImage.saved)}.png",
                        "subfolder": "",
                        "type": "temp",
                    }
                ]
            }
        }


def _with_fake_preview(monkeypatch):
    import types

    fake = types.ModuleType("nodes")
    fake.PreviewImage = _FakePreviewImage
    _FakePreviewImage.saved = []
    monkeypatch.setitem(sys.modules, "nodes", fake)
    return fake


def test_all_disabled_stages_share_one_preview_image(monkeypatch):
    module = _load_module()
    _with_fake_preview(monkeypatch)

    result = _finish_without_new_stages(module.DirtyBirdsFinish(),
        image=torch.rand((1, 8, 8, 3)), face_restore_enabled=False, sharpen_enabled=False,
    )

    stages, = result["ui"]["db_compare_stages"]
    assert len(stages) == 4
    assert all(not pair["enabled"] for pair in stages.values())
    assert all(pair["unchanged"] and pair["before"] == pair["after"] for pair in stages.values())
    assert len(_FakePreviewImage.saved) == 1


def test_preview_sends_a_before_and_an_after(monkeypatch):
    module = _load_module()
    _with_fake_preview(monkeypatch)
    image = torch.rand((1, 8, 8, 3))

    out = _finish_without_new_stages(module.DirtyBirdsFinish(), image=image, sharpen=0.5, face_restore_enabled=False)

    assert isinstance(out, dict), "a changed image must emit a ui payload"
    ui = out["ui"]
    assert len(ui["db_compare_before"]) == 1
    assert len(ui["db_compare_after"]) == 1
    # Distinct files, or the flip would show the same picture twice.
    assert (
        ui["db_compare_before"][0]["filename"] != ui["db_compare_after"][0]["filename"]
    )
    # The pipe/image return is unchanged by the preview.
    pipe, final = out["result"]
    assert pipe["images"] is final
    assert not torch.equal(final, image)


def test_full_size_viewer_file_is_not_downscaled_like_inline_previews(monkeypatch):
    _with_fake_preview(monkeypatch)
    spec = importlib.util.spec_from_file_location("db_fullsize_compare", ROOT / "nodes" / "_compare.py")
    compare = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(compare)
    before = torch.zeros((1, 600, 900, 3))
    after = before + 0.1
    ui = compare.compare_preview(before, after, full_size=True)
    assert len(_FakePreviewImage.saved) == 3
    assert max(_FakePreviewImage.saved[0].shape[1:3]) == 512
    assert max(_FakePreviewImage.saved[1].shape[1:3]) == 512
    assert _FakePreviewImage.saved[2] is after
    assert _FakePreviewImage.saved[2].shape == (1, 600, 900, 3)
    assert ui["db_compare_full"][0]["filename"] != ui["db_compare_after"][0]["filename"]


def test_preview_failure_never_breaks_the_graph(monkeypatch):
    """A preview is a convenience. If saving it raises, the run still returns."""
    module = _load_module()
    import types

    class Exploding:
        def save_images(self, images):
            raise RuntimeError("no temp directory")

    fake = types.ModuleType("nodes")
    fake.PreviewImage = Exploding
    monkeypatch.setitem(sys.modules, "nodes", fake)

    result = _finish_without_new_stages(module.DirtyBirdsFinish(),
        image=torch.rand((1, 8, 8, 3)), sharpen=0.5, face_restore_enabled=False
    )
    assert isinstance(result, tuple)


def test_caption_names_what_actually_ran():
    module = _load_module()
    image = torch.rand((1, 64, 48, 3))  # H=64, W=48

    caption = module._summarize(True, True, "CodeFormer", 0.5, 0.7, image)
    assert "Clarity FX (CRT) · Deconvolution" in caption
    assert "CodeFormer 0.70" in caption, "fidelity belongs with the method"
    assert "Sharpen 0.50" in caption
    assert "48×64" in caption, "resolution is width×height"

    quiet = module._summarize(
        False, False, module.FACE_RESTORE_OFF, 0, 0.5, image
    )
    assert "Sharpen" not in quiet and "CodeFormer" not in quiet


def test_compare_is_a_shared_before_after_slider():
    """The shared slider reveals aligned before/after images without resizing."""
    shared = (ROOT / "web" / "db_shared.js").read_text(encoding="utf-8")
    assert "export function makeCompareView" in shared
    assert 'slider.addEventListener("input", paint)' in shared
    assert "saved.style.clipPath = `inset(0 0 0 " in shared

    finish = (ROOT / "web" / "jsdirtybirds_finish.js").read_text(encoding="utf-8")
    assert "makeCompareView(TOOL_PREVIEW_HEIGHT, true)" in finish
    # The node module must not build its own compare out of raw elements.
    assert "db-compare" not in finish, "compare markup belongs in db_shared.js"

    css = (ROOT / "web" / "css" / "style.css").read_text(encoding="utf-8")
    for rule in (".db-compare", ".db-image-wipe-slider", ".db-image-wipe-divider"):
        assert rule in css


def test_compare_payload_keys_match_between_python_and_js():
    """One contract, defined in nodes/_compare.py and read by db_shared.js."""
    python = (ROOT / "nodes" / "_compare.py").read_text(encoding="utf-8")
    js = (ROOT / "web" / "db_shared.js").read_text(encoding="utf-8")
    for key in ("db_compare_before", "db_compare_after", "db_compare_caption"):
        assert key in python, f"{key} not emitted by nodes/_compare.py"
        assert key in js, f"{key} not read by db_shared.js"


def test_both_editing_nodes_share_one_compare_implementation():
    """Finish and Inpainting must not grow private copies of this.

    The Fixer's picker was reimplemented rather than shared and then patched
    until it broke; this is the same shape of feature in two nodes.
    """
    for module in ("finish", "inpaint"):
        source = (ROOT / "nodes" / module / "__init__.py").read_text(encoding="utf-8")
        assert "from .._compare import" in source
        assert "PreviewImage" not in source, "saving previews belongs in _compare.py"

    # Finish still shows a before/after flip. Inpainting deliberately does not:
    # it paints the mask overlay mid-run so a bad segment can be cancelled, then
    # replaces it with the result — two moments in one run, not two halves of a
    # flip. Both still save previews through _compare.save_preview above.
    finish_js = (ROOT / "web" / "jsdirtybirds_finish.js").read_text(encoding="utf-8")
    assert "makeCompareView(TOOL_PREVIEW_HEIGHT, true)" in finish_js
    assert "installCompareExecuted" in finish_js

    inpaint_js = (ROOT / "web" / "jsdirtybirds_inpaint.js").read_text(encoding="utf-8")
    assert "makeCompareView" not in inpaint_js, "no private copy of the compare"


def test_inpainting_no_longer_carries_the_finishing_passes():
    """Guards the split. Inpainting is an edit; these are finishing passes.

    Merged, twelve of Inpainting's twenty inputs did nothing unless you were
    actually inpainting — the same defect that got the Fixer's sampler widgets
    removed.
    """
    inpaint = (ROOT / "nodes" / "inpaint" / "__init__.py").read_text(encoding="utf-8")
    for symbol in ("upscale_image", "sharpen_image", "FaceRestoreManager"):
        assert symbol not in inpaint, f"{symbol} belongs to the Finish node"
    # And the db_workflow coupling that gated it went with them.
    assert "db_workflow" not in inpaint
    for name in ("upscale.py", "face_restore.py", "sharpen.py"):
        assert not (ROOT / "nodes" / "inpaint" / name).exists()
        assert (ROOT / "nodes" / "finish" / name).exists()


def test_nodes_that_return_a_ui_payload_are_output_nodes():
    """A node returning {"ui": ...} must declare OUTPUT_NODE = True.

    ComfyUI only executes nodes on the dependency path of an output node.
    A node that returns a ui payload but is not an output node gets pruned
    whenever nothing downstream of it is one — it never runs, and its preview
    can never render. Finish and Inpaint both shipped without the flag: a
    Preview Image wired to the sampler still worked, so it looked like the pipe
    was failing to carry the image rather than the node never executing.
    """
    import re

    # Always mid-chain: their outputs feed the sampler, so they are on the
    # dependency path of an output node in every usable graph and cannot be
    # pruned. Terminal nodes have no such guarantee — that is the distinction
    # this test is really about. Move a node out of here if it ever becomes
    # usable as the end of a chain.
    ALWAYS_UPSTREAM = {"loader", "prompt"}

    root = Path(__file__).resolve().parents[1] / "nodes"
    offenders = []
    for path in sorted(root.rglob("__init__.py")):
        if path.parent.name in ALWAYS_UPSTREAM:
            continue
        source = path.read_text(encoding="utf-8", errors="ignore")
        # Only the node classes that hand a ui payload back to the frontend.
        if not re.search(r"return\s*\{\s*[\"']ui[\"']", source) and not re.search(
            r"[\"']ui[\"']\s*:\s*\w+.*?[\"']result[\"']", source, re.S
        ):
            continue
        if "OUTPUT_NODE = True" not in source:
            offenders.append(str(path.relative_to(root.parent)))
    assert not offenders, (
        "these nodes return a ui payload but are not output nodes, so ComfyUI "
        f"will prune them and the payload never arrives: {offenders}"
    )


def _upscale():
    import pytest
    from _comfy_env import ensure_comfy
    if ensure_comfy() is None:
        pytest.skip("ComfyUI is unavailable")
    from importlib import import_module

    module = _load_module()
    try:
        return module, import_module(f"{module.__package__}.upscale")
    except ImportError as exc:
        pytest.skip(f"ComfyUI dependencies are unavailable: {exc}")


def test_upscale_scale_overrides_the_models_own_factor():
    """A 4x upscaler asked for 2 must produce 2x, not 4x.

    The model still runs at its own factor and the result is resampled down, so
    the detail it invented survives. Uses the model-free Lanczos path so the
    test needs no checkpoint on disk.
    """
    _, upscale = _upscale()
    image = torch.rand((1, 32, 48, 3))

    out = upscale.upscale_image(image, "Fast 4x (Lanczos)", 2)
    assert (int(out.shape[1]), int(out.shape[2])) == (64, 96)


def test_upscale_scale_zero_keeps_the_models_own_factor():
    """0 means "whatever the model does" — what every pre-existing workflow
    sends, since the widget did not exist when they were saved."""
    _, upscale = _upscale()
    image = torch.rand((1, 32, 48, 3))

    for scale in (0, 0.0, None):
        out = upscale.upscale_image(image, "Fast 4x (Lanczos)", scale)
        assert (int(out.shape[1]), int(out.shape[2])) == (128, 192), scale


def test_upscale_scale_can_exceed_the_models_factor():
    """Asking for more than the model gives is still honoured, by resampling up."""
    _, upscale = _upscale()
    image = torch.rand((1, 32, 48, 3))

    out = upscale.upscale_image(image, "Fast 2x (Lanczos)", 4)
    assert (int(out.shape[1]), int(out.shape[2])) == (128, 192)


def test_upscale_scale_is_ignored_when_no_upscaler_is_selected():
    """Off means off — the size control must not resize on its own."""
    _, upscale = _upscale()
    image = torch.rand((1, 32, 48, 3))

    assert upscale.upscale_image(image, "None", 4) is image




def test_face_restore_strength_preserves_original_texture(monkeypatch):
    module = _load_module()
    original = torch.tensor([[[[0.1, 0.4, 0.9]]]], dtype=torch.float64)
    restored = torch.tensor([[[[0.9, 0.2, 0.1]]]], dtype=torch.float32)

    class FakeManager:
        @classmethod
        def get_instance(cls):
            return cls()

        def restore(self, image, method, fidelity, align=True):
            return restored

    monkeypatch.setattr(module, "FaceRestoreManager", FakeManager)
    _finished_pipe, _ = _finish_without_new_stages(module.DirtyBirdsFinish(),
        image=original,
        face_restore="GFPGAN",
        face_restore_strength=0.25,
        sharpen=0,
    )
    blended = _finished_pipe["images"]

    expected_source = original.to(device=restored.device, dtype=restored.dtype)
    assert blended.device == restored.device
    assert blended.dtype == restored.dtype
    assert torch.allclose(blended, torch.lerp(expected_source, restored, 0.25))


def test_zero_restore_bypasses_model_and_preserves_exact_image(monkeypatch):
    module = _load_module()
    original = torch.rand((2, 12, 16, 3), dtype=torch.float64)
    snapshot = original.clone()

    class MustNotRun:
        @classmethod
        def get_instance(cls):
            raise AssertionError("Restore zero must not load or run a face model")

    monkeypatch.setattr(module, "FaceRestoreManager", MustNotRun)
    captions = []
    monkeypatch.setattr(module, "compare_preview", lambda before, after, caption, **kwargs:
                        captions.append(caption))
    for method in ("GFPGAN", "CodeFormer"):
        pipe, _ = _finish_without_new_stages(module.DirtyBirdsFinish(),
            image=original, face_restore=method, face_restore_strength=0,
            sharpen=0,
        )
        output = pipe["images"]
        assert output is original
        assert pipe["images"] is original
        assert torch.equal(output, snapshot)
        assert method not in captions[-1]

    # Bypass must also work when the optional restoration dependency is absent.
    monkeypatch.setattr(module, "FaceRestoreManager", None)
    _finished_pipe, _ = _finish_without_new_stages(module.DirtyBirdsFinish(),
        image=original, face_restore="GFPGAN", face_restore_strength=0, sharpen=0,
    )
    output = _finished_pipe["images"]
    assert output is original


def test_restore_point_one_and_point_seven_produce_different_images(monkeypatch):
    module = _load_module()
    original = torch.full((1, 8, 8, 3), 0.2)
    restored = torch.full_like(original, 0.8)

    class FakeManager:
        @classmethod
        def get_instance(cls):
            return cls()

        def restore(self, image, method, fidelity, align=True):
            return restored

    monkeypatch.setattr(module, "FaceRestoreManager", FakeManager)
    monkeypatch.setattr(module, "compare_preview", lambda *args, **kwargs: None)
    outputs = []
    for strength in (0.1, 0.7):
        _finished_pipe, _ = _finish_without_new_stages(module.DirtyBirdsFinish(),
            image=original, face_restore="GFPGAN",
            face_restore_strength=strength, sharpen=0,
        )
        output = _finished_pipe["images"]
        outputs.append(output)
        assert torch.allclose(output, original * (1 - strength) + restored * strength)
    assert not torch.equal(*outputs)
    assert torch.equal(original, torch.full_like(original, 0.2))


def test_full_finish_runs_bundled_effects_in_order(monkeypatch):
    import types

    module = _load_module()
    devices = types.SimpleNamespace(
        get_torch_device=lambda: torch.device("cpu"),
        intermediate_device=lambda: torch.device("cpu"),
        intermediate_dtype=lambda: torch.float32,
    )
    monkeypatch.setitem(sys.modules, "comfy", types.SimpleNamespace(model_management=devices))
    from importlib import import_module
    deconvolution = import_module(f"{module.__package__}.deconvolution_kj")

    image = torch.rand((2, 24, 25, 3))
    (clear,) = module.ClarityFX().apply_clarity(image, **module._CLARITY_DEFAULTS)
    deconvolved = deconvolution._deconvolution(clear, 0.5, 1.0, 10)

    class FakeManager:
        @classmethod
        def get_instance(cls):
            return cls()

        def restore(self, faces, method, fidelity, align=True):
            assert torch.equal(faces, deconvolved)
            assert method == "GFPGAN"
            return faces * 0.5

    monkeypatch.setattr(module, "FaceRestoreManager", FakeManager)
    monkeypatch.setattr(module, "compare_preview", lambda *args, **kwargs: None)
    pipe, _ = module.DirtyBirdsFinish().finish(db_pipe={"images": image})
    expected = module.sharpen_image(torch.lerp(deconvolved, deconvolved * 0.5, 0.75), 0.15)
    assert torch.equal(pipe["images"], expected)
    assert pipe["images"].shape == image.shape


def test_stage_previews_share_adjacent_images_and_keep_full_resolution(monkeypatch):
    _with_fake_preview(monkeypatch)
    module = _load_module()
    original = torch.zeros((1, 540, 24, 3))
    clear = original + 0.1
    final = clear + 0.2
    preview = module.compare_preview(original, final, full_size=True)
    module.stage_previews(preview, {
        "original": original,
        "clarity_enabled": clear,
        "deconvolution_enabled": clear,
        "face_restore_enabled": final,
        "sharpen_enabled": final,
    })
    stages, = preview["db_compare_stages"]
    assert set(stages) == {
        "clarity_enabled", "deconvolution_enabled", "face_restore_enabled", "sharpen_enabled",
    }
    assert stages["deconvolution_enabled"]["unchanged"]
    assert stages["sharpen_enabled"]["unchanged"]
    assert stages["clarity_enabled"]["fullBefore"] == preview["db_compare_full_before"]
    assert stages["clarity_enabled"]["fullAfter"] == stages["face_restore_enabled"]["fullBefore"]
    assert stages["face_restore_enabled"]["fullAfter"] == preview["db_compare_full"]
    assert len(_FakePreviewImage.saved) == 6
