# DirtyBirds Playhouse — Codex Project Instructions

## Shared UI architecture

All DirtyBirds nodes must use the centralized UI system in `web/db_shared.js` and the shared theme in `web/css/style.css`.

- Do not create buttons, text areas, inputs, or selectors directly in individual node modules.
- Use the shared component constructors, sizing controller, design tokens, two-column layout, and common node width.
- Keep node-specific UI code limited to content and behavior.
- Do not introduce local fonts, colors, control dimensions, or competing resize logic.
- Preserve the regression test that rejects direct form-control construction in node modules.
- Treat `C:\Users\mpick\My_AI_Tools\Projects\DirtyBirds-Playhouse` as the source workspace. The live ComfyUI custom-node folder is a symbolic link to it, so edits belong only in this source workspace.

## Sampler batch integrity

- Cycler entries may resolve random Loader dimensions independently. Before the Sampler creates one picker/output batch, collate mixed BCHW latents and BHWC images with `nodes/sampler/batch_collation.py`; preserve content by center-padding rather than resizing.
- Keep `tests/test_sampler_mixed_dimensions.py` as the focused platform for mixed-resolution regressions, including the reported 144-versus-176 latent-width case.

## Image captioning

- Image Loader owns NVIDIA vision captioning; Prompt Builder must remain free of image-caption controls.
- Captioning is off by default. Single mode captions the loaded image; batch-folder mode captions supported images case-insensitively, writes adjacent UTF-8 `.txt` sidecars, may skip existing sidecars, and uses the first folder image as the loader output when no separate source is selected.
- Keep caption backends in `nodes/image/captioning.py`. Local JoyCaption Beta One is the default and downloads through Transformers on first use; default to 4-bit loading and unload after the run to fit the 16 GB GPU and return VRAM to ComfyUI. Also support NVIDIA's hosted endpoint and user-configured OpenAI-compatible vision hosts; host API keys are optional for local servers. Use `NVIDIA_API_KEY` when the NVIDIA password field is empty, preserve content caching and remote request throttling, and keep `caption` plus `all_captions` as additive outputs after `image` and `mask`.
- The complete JoyCaption Beta One snapshot `ebf414ea497a020da0f82df3913e5b6cb8e9663a` is present in the shared Hugging Face cache; all 17 files were checksum-verified. The ComfyUI venv has `bitsandbytes` 0.50.2, and real 4-bit local inference was verified on this machine.

## Error log

### E-002 — Face-restore blend used tensors on different devices

- Date: 2026-09-03
- Error: The Finish node blended the original CPU image with a CodeFormer result on `cuda:0`, causing `torch.lerp` to raise a device-mismatch RuntimeError.
- Cause: The face-detail blend assumed `FaceRestoreManager.restore()` returned a tensor on the input image's device, but the manager returns its result on ComfyUI's model device.
- Correction: Move the original blend source to the restored tensor's device and dtype before calling `torch.lerp`, and cover placement normalization with a regression test.
- Prevention rule: Before combining tensors returned by model-backed helpers with caller-owned tensors, explicitly normalize device and dtype and test that boundary.

### E-003 — Misstated the Finish upscale Size control

- Date: 2026-09-03
- Error: Codex said a Size value of `0.5` was applied after a model's native 4x factor and would produce a final 2x image, but the Finish node produced half the input dimensions.
- Cause: Codex inferred generic post-upscale multiplier semantics without checking the node's implementation and tooltip.
- Correction: `upscale_scale` is the final size relative to the original input; `0.5` produces 0.5x dimensions, `2` produces 2x dimensions, and `0` uses the model's native scale.
- Prevention rule: Inspect the named control's implementation before explaining its numerical semantics; do not substitute behavior from a generic workflow.

### E-004 — Sampler preview fix covered only the legacy frontend state

- Date: 2026-09-03
- Error: Codex reported the Sampler preview overlap and new-batch clearing as fixed, but the user observed no change and the overlay remained.
- Cause: The fix cleared only legacy `node.imgs` state and directly spliced the widget array; current ComfyUI can also use `node.images`, preview stores, and Nodes 2.0 widget registration.
- Correction: Clear every supported preview state, unregister the native widget through `removeWidget`, and keep the core executed handler from claiming the custom `db_images` payload.
- Prevention rule: For frontend compatibility fixes, inspect and cover both legacy LiteGraph and current Nodes 2.0 state/registration paths before reporting completion.

### E-005 — Preview cleanup mutated reactive state on every canvas draw

- Date: 2026-09-03
- Error: The revised Sampler preview cleanup could freeze the canvas.
- Cause: `onDrawBackground` repeatedly assigned preview properties and touched preview stores on the canvas hot path; Nodes 2.0 can react to those mutations by scheduling more rendering and layout work.
- Correction: Remove the draw hook and perform preview cleanup once at execution start and once when the completed custom result arrives.
- Prevention rule: Canvas draw callbacks must be render-only; never mutate widgets, layout, or reactive application stores from a per-frame drawing path.

### E-006 — Iterative preview patches broke the canvas

- Date: 2026-09-03
- Error: After successive attempts to suppress and clear the Sampler preview, the user reported that the entire canvas was broken.
- Cause: Codex continued expanding an unverified frontend compatibility fix after the first attempt failed, including modifications to core preview state and widget registration.
- Correction: Revert all Sampler frontend and Sampler test changes from the session to the previously working repository baseline; leave the original preview-overlap issue unresolved.
- Prevention rule: When a frontend lifecycle patch produces worsening live behavior, restore the last known working baseline before attempting another design, and do not claim success from source-contract tests alone.
