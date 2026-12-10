"""Final Touch stages and before/after preview for the DirtyBirds image pipe."""

import copy

import torch

from .._compare import compare_preview, resolution, stage_previews
from .._pipe_type import PIPE_INPUT, PIPE_TYPE

from .clarity_crt import ClarityFX
from .sharpen import (
    SHARPEN_MAX,
    SHARPEN_DEFAULT,
    SHARPEN_STEP,
    sharpen_image,
)

# Keep the node available when the face restoration dependencies are missing.
_FACE_RESTORE_ERROR = None
try:
    from .face_restore import (
        FACE_RESTORE_OFF,
        FACE_RESTORE_OPTIONS,
        FaceRestoreManager,
    )
except Exception as exc:  # noqa: BLE001
    _FACE_RESTORE_ERROR = exc
    FACE_RESTORE_OFF = "Off"
    FACE_RESTORE_OPTIONS = (FACE_RESTORE_OFF, "GFPGAN", "CodeFormer")
    FaceRestoreManager = None

_CLARITY_INPUTS = {
    name: spec for name, spec in ClarityFX.INPUT_TYPES()["required"].items()
    if name != "image"
}
_CLARITY_INPUTS["ClarityBlendMode"] = (
    _CLARITY_INPUTS["ClarityBlendMode"][0],
    {"default": "Vivid Light"},
)
_CLARITY_DEFAULTS = {name: spec[1]["default"] for name, spec in _CLARITY_INPUTS.items()}


def _summarize(clarity, deconvolution, method, sharpen, fidelity, image):
    """One line naming what ran, shown on the compare view."""
    parts = []
    if clarity:
        parts.append("Clarity FX (CRT)")
    if deconvolution:
        parts.append("Deconvolution")
    if str(method or FACE_RESTORE_OFF) != FACE_RESTORE_OFF:
        label = str(method)
        if label == "CodeFormer":
            label += f" {float(fidelity):.2f}"
        parts.append(label)
    try:
        if float(sharpen) > 0:
            parts.append(f"Sharpen {float(sharpen):.2f}")
    except (TypeError, ValueError):
        pass
    size = resolution(image)
    if size:
        parts.append(size)
    return " · ".join(parts)


class DirtyBirdsFinish:
    """Apply the four finishing stages to an image."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "clarity_enabled": ("BOOLEAN", {"default": True}),
                "ClarityRadius": _CLARITY_INPUTS["ClarityRadius"],
                "ClarityOffset": _CLARITY_INPUTS["ClarityOffset"],
                "ClarityStrength": _CLARITY_INPUTS["ClarityStrength"],
                "ClarityBlendMode": _CLARITY_INPUTS["ClarityBlendMode"],
                "ClarityBlendIfDark": _CLARITY_INPUTS["ClarityBlendIfDark"],
                "ClarityBlendIfLight": _CLARITY_INPUTS["ClarityBlendIfLight"],
                "ClarityDarkIntensity": _CLARITY_INPUTS["ClarityDarkIntensity"],
                "ClarityLightIntensity": _CLARITY_INPUTS["ClarityLightIntensity"],
                "deconvolution_enabled": ("BOOLEAN", {"default": True}),
                "deconvolution_strength": (
                    "FLOAT", {"default": 0.5, "min": 0.0, "max": 1.0, "step": 0.01},
                ),
                "deconvolution_radius": (
                    "FLOAT", {"default": 1.0, "min": 0.5, "max": 5.0, "step": 0.1},
                ),
                "deconvolution_iterations": (
                    "INT", {"default": 10, "min": 1, "max": 100, "step": 1},
                ),
                "face_restore_enabled": ("BOOLEAN", {"default": True}),
                "face_restore": (
                    [method for method in FACE_RESTORE_OPTIONS if method != FACE_RESTORE_OFF],
                    {
                        "default": "GFPGAN",
                        "tooltip": "Dedicated face-restore GANs, applied to every "
                        "face found. Prompt-independent, and trained on real "
                        "photographs — they pull stylised faces toward photoreal.",
                    },
                ),
                "codeformer_fidelity": (
                    "FLOAT",
                    {
                        "default": 0.5,
                        "min": 0.0,
                        "max": 1.0,
                        "step": 0.05,
                        "tooltip": "CodeFormer only. 0 = maximum quality (may drift "
                        "from the original face), 1 = maximum fidelity to it.",
                    },
                ),
                "face_restore_strength": (
                    "FLOAT",
                    {
                        "default": 0.75,
                        "min": 0.0,
                        "max": 1.0,
                        "step": 0.05,
                        "tooltip": "Face Restore strength. 0 bypasses restoration; "
                        "0.10 uses 10% restored and 90% original. Blend between the original face and "
                        "the restored face. Lower values retain more freckles, "
                        "pores, and identity detail; 1 uses the restored face fully.",
                    },
                ),
                "sharpen_enabled": ("BOOLEAN", {"default": True}),
                "sharpen": (
                    "FLOAT",
                    {
                        "default": SHARPEN_DEFAULT,
                        "min": 0.0,
                        "max": SHARPEN_MAX,
                        "step": SHARPEN_STEP,
                        "tooltip": "Edge sharpen strength. 0 is off.",
                    },
                ),
            },
            "optional": {
                "db_pipe": (PIPE_INPUT,),
                "image": ("IMAGE",),
            },
        }

    RETURN_TYPES = (PIPE_TYPE, "IMAGE")
    RETURN_NAMES = ("db_pipe", "image")
    FUNCTION = "finish"
    CATEGORY = "DirtyBirds"
    # Required, not cosmetic. ComfyUI only executes nodes on the dependency path
    # of an output node. Without this, a Finish whose outputs go nowhere — the
    # normal way to use it, since it saves nothing itself — is pruned before the
    # run: it never receives the image, and the compare preview it returns below
    # can never appear. A Preview Image wired to the sampler still worked, which
    # made it look like the pipe was at fault.
    OUTPUT_NODE = True

    def finish(
        self,
        face_restore="GFPGAN",
        codeformer_fidelity=0.5,
        sharpen=SHARPEN_DEFAULT,
        face_restore_strength=0.75,
        image=None,
        db_pipe=None,
        clarity_enabled=True,
        deconvolution_enabled=True,
        deconvolution_strength=0.5,
        deconvolution_radius=1.0,
        deconvolution_iterations=10,
        face_restore_enabled=True,
        sharpen_enabled=True,
        **clarity_settings,
    ):
        # The image socket wins when both are connected, so an explicit wire
        # always overrides whatever the chain happens to be carrying.
        if image is None and db_pipe is not None:
            image = db_pipe.get("images")
        if image is None:
            if db_pipe is not None:
                return (dict(db_pipe), None)
            raise ValueError(
                "✨ Finish has no image: connect db_pipe carrying an image. "
                "Use Pipe In to add an image from another node."
            )

        final_image = image
        snapshots = {"original": image}

        if clarity_enabled:
            settings = _CLARITY_DEFAULTS | clarity_settings
            (final_image,) = ClarityFX().apply_clarity(final_image, **settings)

        snapshots["clarity_enabled"] = final_image

        use_deconvolution = deconvolution_enabled and deconvolution_strength != 0
        if use_deconvolution:
            from .deconvolution_kj import _deconvolution

            # The upstream reflect padding requires both dimensions to exceed
            # the kernel radius. Extend smaller images at their edges, then crop.
            height, width = final_image.shape[1:3]
            pad = max(int(3.0 * deconvolution_radius + 0.5), 1)
            if height <= pad or width <= pad:
                final_image = torch.nn.functional.pad(
                    final_image.movedim(-1, 1),
                    (0, max(0, pad + 1 - width), 0, max(0, pad + 1 - height)),
                    mode="replicate",
                ).movedim(1, -1)
            final_image = _deconvolution(
                final_image, deconvolution_strength, deconvolution_radius,
                deconvolution_iterations,
            )[:, :height, :width, :]

        snapshots["deconvolution_enabled"] = final_image

        method = str(face_restore or FACE_RESTORE_OFF)
        try:
            restore_strength = max(0.0, min(1.0, float(face_restore_strength)))
        except (TypeError, ValueError):
            restore_strength = 0.75
        # Zero is a true bypass: do not load/run the model or convert the
        # original tensor's dtype/device only to blend it back at weight zero.
        use_face_restore = (
            face_restore_enabled and method != FACE_RESTORE_OFF and restore_strength > 0.0
        )
        fidelity = 0.5
        if use_face_restore:
            if FaceRestoreManager is None:
                raise RuntimeError(
                    f"Face restore is unavailable ({_FACE_RESTORE_ERROR}). Run "
                    "`pip install -r requirements.txt` in the DirtyBirds-Playhouse "
                    "folder, or switch Face Restore off."
                )
            try:
                fidelity = float(codeformer_fidelity)
            except (TypeError, ValueError):
                fidelity = 0.5
            original_faces = final_image
            restored_faces = FaceRestoreManager.get_instance().restore(
                original_faces, method, fidelity, align=True
            )
            # Model-backed restoration runs on ComfyUI's model device, while
            # incoming IMAGE tensors commonly live on CPU. lerp requires both
            # operands to share device and dtype.
            blend_source = original_faces.to(
                device=restored_faces.device, dtype=restored_faces.dtype
            )
            final_image = torch.lerp(blend_source, restored_faces, restore_strength)

        snapshots["face_restore_enabled"] = final_image

        if sharpen_enabled:
            final_image = sharpen_image(final_image, sharpen)

        snapshots["sharpen_enabled"] = final_image

        # Pass the pipe through untouched apart from the new image, so this node
        # can sit mid-chain. Never mutate the caller's dict.
        pipe = dict(db_pipe or {})
        pipe["images"] = final_image
        if "loader_settings" in pipe:
            pipe["loader_settings"] = copy.copy(pipe["loader_settings"])
        result = (pipe, final_image)

        preview = compare_preview(
            image,
            final_image,
            _summarize(
                clarity_enabled, use_deconvolution,
                method if use_face_restore else FACE_RESTORE_OFF,
                sharpen if sharpen_enabled else 0, fidelity, final_image,
            ),
            full_size=True,
        )
        preview = stage_previews(preview, snapshots, {
            "clarity_enabled": clarity_enabled,
            "deconvolution_enabled": deconvolution_enabled,
            "face_restore_enabled": face_restore_enabled,
            "sharpen_enabled": sharpen_enabled,
        })
        return {"ui": preview, "result": result} if preview else result


NODE_CLASS_MAPPINGS = {"DirtyBirdsFinish": DirtyBirdsFinish}
NODE_DISPLAY_NAME_MAPPINGS = {"DirtyBirdsFinish": "✨ Final Touch"}
