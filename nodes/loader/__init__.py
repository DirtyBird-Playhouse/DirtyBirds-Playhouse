import torch
import json
import os
import logging
import random
import re
from collections import OrderedDict
import folder_paths
from aiohttp import web
from server import PromptServer
from comfy.sd import load_checkpoint_guess_config, load_lora_for_models
import comfy.utils

# Imports library_backend so its /dirtybirds/* metadata + Civitai routes register.
from .library_backend import resolve_lora_filename  # noqa: F401 (also registers routes)
from .dimension_store import (
    is_random as is_random_dimension,
    load_dimensions,
    normalize_runtime_dimensions,
    pick_random_dimension,
    save_dimensions as persist_dimensions,
)
from .seed_util import resolve_seed
from .._pipe_type import PIPE_INPUT, PIPE_TYPE

logger = logging.getLogger(__name__)

BAKED_VAE = "Baked VAE"

_PROMPT_LORA_RE = re.compile(
    r"<lora:([^:>]+):([-\d.]+)(?::([-\d.]+))?>",
    re.IGNORECASE,
)


def _extract_prompt_loras(text):
    """Remove LoRA tags from prompt text and return their requested weights."""
    found = []

    def replace(match):
        found.append(
            (
                match.group(1).strip(),
                float(match.group(2)),
                float(match.group(3) or match.group(2)),
            )
        )
        return ""

    return _PROMPT_LORA_RE.sub(replace, str(text or "")), found


def _vae_options():
    """Standalone VAEs on disk, for the vae_name combo. Never raises."""
    try:
        return sorted(folder_paths.get_filename_list("vae") or [])
    except Exception:  # noqa: BLE001 - a VAE listing must not break registration
        return []


# Loaded checkpoints and VAEs, kept across runs so "random" seed / resolution
# modes (which force re-execution every queue via IS_CHANGED) don't reload the
# checkpoint from disk each time.
#
# Bounded, because these hold whole models. Unbounded, every checkpoint the user
# ever selected in a session stayed resident — seven checkpoints is tens of GB of
# host RAM that nothing ever frees. Two is enough to make A/B-ing a pair of
# checkpoints free while still releasing the rest.
_CHECKPOINT_CACHE_SIZE = 2
_VAE_CACHE_SIZE = 2
_CHECKPOINT_CACHE = OrderedDict()
_VAE_CACHE = OrderedDict()


def _cache_get(cache, key):
    """Fetch and mark most-recently-used, or None."""
    if key not in cache:
        return None
    cache.move_to_end(key)
    return cache[key]


def _cache_put(cache, key, value, limit):
    """Insert as most-recently-used, evicting the least-recently-used."""
    cache[key] = value
    cache.move_to_end(key)
    while len(cache) > limit:
        evicted, _ = cache.popitem(last=False)
        logger.info("[DirtyBirds] Released cached model: %s", evicted)
    return value


def _load_vae(vae_name):
    """Load a standalone VAE by filename (cached). Returns None on failure so the
    caller can fall back to the checkpoint's baked VAE."""
    try:
        vae_path = folder_paths.get_full_path("vae", vae_name)
        if not vae_path or not os.path.exists(vae_path):
            logger.warning("[DirtyBirds] VAE not found, using baked: %s", vae_name)
            return None
        cached = _cache_get(_VAE_CACHE, vae_path)
        if cached is not None:
            return cached
        import comfy.sd

        vae = comfy.sd.VAE(sd=comfy.utils.load_torch_file(vae_path))
        return _cache_put(_VAE_CACHE, vae_path, vae, _VAE_CACHE_SIZE)
    except Exception as e:
        logger.warning(
            "[DirtyBirds] Failed to load VAE %s, using baked: %s", vae_name, e
        )
        return None


_DEFAULT_DIMENSIONS_PATH = os.path.join(os.path.dirname(__file__), "dimensions.json")


def _user_dimensions_path():
    return os.path.join(
        folder_paths.get_user_directory(), "DirtyBirds-Playhouse", "dimensions.json"
    )


def _load_dimensions():
    return load_dimensions(_DEFAULT_DIMENSIONS_PATH, _user_dimensions_path())


# ---------------------------------------------------------------------------
# Helper: Apply LoRA Stack
# ---------------------------------------------------------------------------


def _apply_lora_stack(model, clip, lora_stack):
    if not lora_stack:
        return model, clip
    for lora_path, strength_model, strength_clip in lora_stack:
        try:
            lora_data = comfy.utils.load_torch_file(lora_path, safe_load=True)
            model, clip = load_lora_for_models(
                model, clip, lora_data, float(strength_model), float(strength_clip)
            )
        except Exception as e:
            logger.warning("[DirtyBirds] Failed to load LoRA %s: %s", lora_path, e)
    return model, clip


# ---------------------------------------------------------------------------
# API Routes
# ---------------------------------------------------------------------------


@PromptServer.instance.routes.get("/dirtybirds/embeddings")
async def get_embeddings(request):
    files = folder_paths.get_filename_list("embeddings")
    return web.json_response(sorted(files))


@PromptServer.instance.routes.get("/dirtybirds/dimensions")
async def get_dimensions(request):
    return web.json_response(_load_dimensions())


@PromptServer.instance.routes.post("/dirtybirds/dimensions")
async def save_dimensions(request):
    try:
        data = await request.json()
    except Exception:
        raise web.HTTPBadRequest(text="invalid JSON")
    try:
        cleaned = persist_dimensions(data, _user_dimensions_path())
    except ValueError as error:
        raise web.HTTPBadRequest(text=str(error)) from error
    except OSError as e:
        logger.error("[DirtyBirds] Failed to save user dimensions: %s", e)
        return web.json_response({"error": str(e)}, status=500)
    return web.json_response(cleaned)


@PromptServer.instance.routes.post("/dirtybirds/send-embedding")
async def send_embedding(request):
    data = await request.json()
    node_id = data.get("node_id")
    slot = data.get("slot", "positive")  # "positive" or "negative"
    name = data.get("name", "")
    strength = data.get("strength", 1.0)
    if not node_id:
        return web.json_response(
            {"success": False, "error": "node_id required"}, status=400
        )
    PromptServer.instance.send_sync(
        "dirtybirds_set_embedding",
        {
            "node_id": str(node_id),
            "slot": slot,
            "name": name,
            "strength": strength,
        },
    )
    return web.json_response({"success": True})


# ---------------------------------------------------------------------------
# Node Definition
# ---------------------------------------------------------------------------


def _checkpoint_options():
    try:
        return folder_paths.get_filename_list("checkpoints")
    except (FileNotFoundError, NotADirectoryError, PermissionError) as error:
        logger.warning("[DirtyBirds] Scanning available checkpoint paths: %s", error)

    _, extensions = folder_paths.folder_names_and_paths["checkpoints"]
    names = set()
    for root in folder_paths.get_folder_paths("checkpoints"):
        for directory, subdirs, files in os.walk(root):
            subdirs[:] = [name for name in subdirs if name != ".git"]
            names.update(
                os.path.relpath(os.path.join(directory, name), root)
                for name in files
                if os.path.splitext(name)[1].lower() in extensions
            )
    return sorted(names)


class DirtyBirdsLoader:

    @classmethod
    def INPUT_TYPES(cls):
        ckpt_list = _checkpoint_options()

        dims_data = _load_dimensions()
        dim_options = list(dims_data.keys())

        return {
            "required": {
                "db_pipe": (PIPE_INPUT,),
                # Hidden – driven by workflow toggle in JS
                "workflow": (["Text2Image", "Image2Image"], {"default": "Text2Image"}),
                # Checkpoint dropdown
                "ckpt_name": (ckpt_list,),
                # Hidden – resolution pills
                "dimension": ("STRING", {"default": dim_options[0]}),
                # Hidden – inline LoRA picker (JSON array of selected loras)
                "loras_data": ("STRING", {"default": "[]"}),
                # Hidden – trigger word chip states (JSON array of { lora, text, active })
                "trigger_words_data": ("STRING", {"default": "[]"}),
                # Batch size for generation (slider 1-5)
                "batch_size": (
                    "INT",
                    {"default": 1, "min": 1, "max": 5, "step": 1, "display": "slider"},
                ),
                # Seed + denoise — ride the pipe out to the DirtyBirds sampler.
                # control_after_generate disabled: the JS UI manages randomization.
                "seed": (
                    "INT",
                    {
                        "default": 0,
                        "min": 0,
                        "max": 0xFFFFFFFFFFFFFFFF,
                        "control_after_generate": False,
                    },
                ),
                "denoise": (
                    "FLOAT",
                    {"default": 1.0, "min": 0.0, "max": 1.0, "step": 0.01},
                ),
                # Seed mode — JS flyout toggles fixed vs. re-roll-every-run.
                "seed_mode": (["fixed", "random"], {"default": "fixed"}),
                # CLIP skip — stop N layers early (2 is typical for Pony/Illustrious).
                # Appended last so existing saved workflows keep their widget order.
                "clip_skip": ("INT", {"default": 1, "min": 1, "max": 12, "step": 1}),
                # VAE override — BAKED_VAE keeps the checkpoint's own VAE.
                # Built from the real models/vae listing. The second entry used
                # to be a hardcoded "", which advertised a blank, unselectable
                # option and meant _load_vae could never be reached by any value
                # the combo actually offered.
                "vae_name": (
                    [BAKED_VAE, *_vae_options()],
                    {"default": BAKED_VAE},
                ),
            },
            "optional": {
                # Embedding selection — wired from DirtyBirdsEmbeddingLoader or set inline
                "pos_embedding": ("STRING", {"default": ""}),
                "neg_embedding": ("STRING", {"default": ""}),
            },
        }

    RETURN_TYPES = (PIPE_TYPE,)
    RETURN_NAMES = ("db_pipe",)
    FUNCTION = "process"
    CATEGORY = "DirtyBirds"

    @classmethod
    def VALIDATE_INPUTS(cls, vae_name=None):
        """Accept a vae_name this build's combo no longer offers.

        The combo used to be a hardcoded ``[BAKED_VAE, ""]``, so graphs saved
        against it serialized ``vae_name: ""`` — and the widget is hidden, so
        nobody ever saw it. Now that the list is built from the real models/vae
        listing, ComfyUI's own combo check rejects that blank with "Value not in
        list" before the node ever runs.

        Naming ``vae_name`` in this signature tells ComfyUI to skip only that
        input's built-in validation, so every other widget is still checked
        normally. ``process()`` already treats a blank or unknown name as "use
        the checkpoint's baked VAE", which is exactly what those graphs meant.
        """
        return True

    @classmethod
    def IS_CHANGED(cls, dimension="", seed_mode="fixed", **kwargs):
        # Random seed mode drives both the sampling seed and any random resolution,
        # so it must execute on every queue. With a fixed seed, random resolution
        # is deterministic and normal input caching is desirable.
        if seed_mode == "random":
            return random.random()
        return dimension

    def process(
        self,
        workflow,
        ckpt_name,
        positive=None,
        negative=None,
        dimension="__random__",
        loras_data="[]",
        trigger_words_data="[]",
        batch_size=1,
        seed=0,
        denoise=1.0,
        seed_mode="fixed",
        clip_skip=1,
        vae_name=BAKED_VAE,
        lora_stack=None,
        pos_embedding="",
        neg_embedding="",
        db_pipe=None,
    ):
        if db_pipe is None:
            raise ValueError(
                "Production Setup requires db_pipe. Connect The Script's db_pipe output."
            )
        incoming = db_pipe or {}
        incoming_settings = incoming.get("loader_settings") or {}
        if lora_stack is None:
            lora_stack = incoming_settings.get("lora_stack")
        if positive is None:
            positive = incoming_settings.get("positive", "")
        if negative is None:
            negative = incoming_settings.get("negative", "")
        image = incoming.get("images")
        # Seed mode. In "random" the sampling seed is re-rolled every run so each
        # generation differs (IS_CHANGED already forces re-execution); in "fixed"
        # the widget value is used verbatim for reproducibility. The chosen seed
        # rides the pipe to the sampler and is echoed back as db_seed_used so the
        # UI's "Last seed" recall shows the value that was actually used.
        resolved_seed = resolve_seed(seed, seed_mode)
        if resolved_seed != seed:
            logger.info("[DirtyBirds] Random seed selected: %s", resolved_seed)
        seed = resolved_seed

        # ── Checkpoint ──────────────────────────────────────────────────────
        ckpt_name = incoming.get("db_lineup_checkpoint") or ckpt_name
        ckpt_path = folder_paths.get_full_path("checkpoints", ckpt_name)
        cached = _cache_get(_CHECKPOINT_CACHE, ckpt_path)
        if cached is not None:
            model, clip, vae = cached
        else:
            model, clip, vae = load_checkpoint_guess_config(ckpt_path)[:3]
            _cache_put(
                _CHECKPOINT_CACHE,
                ckpt_path,
                (model, clip, vae),
                _CHECKPOINT_CACHE_SIZE,
            )

        # ── VAE override ────────────────────────────────────────────────────
        # Default keeps the checkpoint's baked VAE; otherwise load the chosen one.
        if vae_name and vae_name != BAKED_VAE:
            override_vae = _load_vae(vae_name)
            if override_vae is not None:
                vae = override_vae

        device = model.load_device
        dtype = model.model_dtype()

        # ── Build combined LoRA stack ────────────────────────────────────────
        combined_stack = []

        try:
            inline_entries = (
                json.loads(loras_data) if isinstance(loras_data, str) else []
            )
        except Exception as e:
            logger.warning("[DirtyBirds] Malformed loras_data JSON, skipping: %s", e)
            inline_entries = []

        active_inline_loras = set()
        for entry in inline_entries:
            if not entry.get("active", True):
                continue
            name = entry.get("name", "").strip()
            if not name:
                continue
            active_inline_loras.add(name)
            # LoRA Manager sends bare names (no subfolder/extension); resolve
            # to the canonical filename so get_full_path finds the file.
            name = resolve_lora_filename(name)
            lora_path = folder_paths.get_full_path("loras", name)
            if not lora_path or not os.path.exists(lora_path):
                logger.warning("[DirtyBirds] LoRA not found: %s", name)
                continue
            combined_stack.append(
                (
                    lora_path,
                    float(entry.get("strength", 1.0)),
                    float(entry.get("clip_strength", entry.get("strength", 1.0))),
                )
            )

        inline_count = len(combined_stack)

        # lora_stack entries (e.g. from "Lora Cycler (LoraManager)") carry a name
        # RELATIVE to the loras root, not a full path. _apply_lora_stack feeds the
        # first element straight to load_torch_file, which resolves against the cwd —
        # so resolve to a real path here (mirrors the inline-entry handling above),
        # tolerating both relative names and already-absolute paths.
        for entry in lora_stack or []:
            try:
                name, sm, sc = entry[0], entry[1], entry[2]
            except (TypeError, IndexError):
                continue
            resolved = (
                name
                if (os.path.isabs(name) and os.path.exists(name))
                else folder_paths.get_full_path("loras", name)
            )
            if not resolved or not os.path.exists(resolved):
                logger.warning("[DirtyBirds] lora_stack LoRA not found: %s", name)
                continue
            combined_stack.append((resolved, float(sm), float(sc)))

        external_stack_count = len(combined_stack) - inline_count

        # Prompt Builder wildcards may emit standard LoRA tags. Resolve and
        # apply those tags here, then remove them before CLIP sees the text so
        # they do not become literal prompt tokens.
        prompt_lora_paths = {path for path, _, _ in combined_stack}
        prompt_lora_count = 0
        for prompt_name, raw_prompt in (("positive", positive), ("negative", negative)):
            cleaned_prompt, prompt_loras = _extract_prompt_loras(raw_prompt)
            if prompt_name == "positive":
                positive = cleaned_prompt
            else:
                negative = cleaned_prompt
            for name, sm, sc in prompt_loras:
                resolved_name = resolve_lora_filename(name)
                resolved = folder_paths.get_full_path("loras", resolved_name)
                if not resolved or not os.path.exists(resolved):
                    logger.warning("[DirtyBirds] Prompt LoRA not found: %s", name)
                    continue
                if resolved in prompt_lora_paths:
                    continue
                prompt_lora_paths.add(resolved)
                combined_stack.append((resolved, sm, sc))
                prompt_lora_count += 1

        if prompt_lora_count > 0:
            logger.info(
                "[DirtyBirds] Found %d LoRA tag(s) in prompt text",
                prompt_lora_count,
            )

        if combined_stack:
            logger.info(
                "[DirtyBirds] Applying %d LoRA(s): %d inline + %d prompt tag(s) + %d via lora_stack",
                len(combined_stack),
                inline_count,
                prompt_lora_count,
                external_stack_count,
            )
            model, clip = _apply_lora_stack(model, clip, combined_stack)

        # ── CLIP skip ────────────────────────────────────────────────────────
        # Stop N layers early (clip_skip=2 → last layer -2). Clone first so the
        # cached checkpoint CLIP is never mutated. clip_skip=1 is a no-op.
        if clip_skip and int(clip_skip) > 1:
            clip = clip.clone()
            clip.clip_layer(-int(clip_skip))

        # ── Trigger words (appended to positive before encoding) ─────────────
        try:
            tw_entries = (
                json.loads(trigger_words_data)
                if isinstance(trigger_words_data, str)
                else []
            )
        except Exception as e:
            logger.warning(
                "[DirtyBirds] Malformed trigger_words_data JSON, skipping: %s", e
            )
            tw_entries = []

        trigger_terms = []
        for entry in tw_entries:
            if not entry.get("active", True):
                continue
            # Saved workflows can retain trigger-word chips after their LoRA
            # has been removed. Never let that stale UI state alter prompts.
            if entry.get("lora") not in active_inline_loras:
                continue
            text = entry.get("text", "").strip()
            if text:
                trigger_terms.append(text)

        trigger_words = ", ".join(trigger_terms)
        if trigger_words:
            positive = (
                (positive + ", " + trigger_words) if positive.strip() else trigger_words
            )

        # ── Encode prompts (after LoRA so clip modifications apply) ──────────
        # Embedding widget value is "name" or "name:strength" (set from Casting Coach).
        def _embed_prefix(raw):
            raw = (raw or "").strip()
            if not raw:
                return ""
            if raw.startswith("!"):
                return ""  # toggled off in UI
            if ":" in raw:
                base, _, strength = raw.rpartition(":")
                try:
                    s = float(strength)
                    if abs(s - 1.0) > 1e-3:
                        return f"(embedding:{base}:{s:.2f})"
                    raw = base
                except ValueError:
                    pass
            return f"embedding:{raw}"

        pos_prefix = _embed_prefix(pos_embedding)
        neg_prefix = _embed_prefix(neg_embedding)
        pos_text = (pos_prefix + ", " if pos_prefix else "") + positive
        neg_text = (neg_prefix + ", " if neg_prefix else "") + negative

        pos_tokens = clip.tokenize(pos_text)
        pos_cond, pos_pooled = clip.encode_from_tokens(pos_tokens, return_pooled=True)
        positive_cond = [[pos_cond, {"pooled_output": pos_pooled}]]

        neg_tokens = clip.tokenize(neg_text)
        neg_cond, neg_pooled = clip.encode_from_tokens(neg_tokens, return_pooled=True)
        negative_cond = [[neg_cond, {"pooled_output": neg_pooled}]]

        # ── Latent ──────────────────────────────────────────────────────────
        dims_data = _load_dimensions()

        if workflow == "Text2Image":
            if is_random_dimension(dimension):
                # 🎲 Random (optionally filtered to portrait/landscape/square)
                # is tied to the resolved generation seed. A fixed seed therefore
                # reproduces both image noise and resolution; random seed mode
                # naturally re-rolls both on every execution.
                dimension = pick_random_dimension(
                    dimension, dims_data, rng=random.Random(seed)
                )
                logger.info("[DirtyBirds] Random resolution selected: %s", dimension)
            # Resolution is stored as a "WIDTHxHEIGHT" string (ratio grid + custom
            # picker). Prefer the named preset, else parse the raw WxH directly.
            wh = dims_data.get(dimension)
            if not wh:
                parts = str(dimension).lower().split("x")
                try:
                    wh = [int(parts[0]), int(parts[1])]
                except (ValueError, IndexError):
                    wh = [1024, 1024]
            width, height = normalize_runtime_dimensions(*wh)
            latent_tensor = torch.zeros(
                [batch_size, 4, height // 8, width // 8], device=device, dtype=dtype
            )
            latent = {"samples": latent_tensor}
        else:
            if image is None:
                raise ValueError("Image 2 Image mode requires an image in db_pipe. Connect Image Loader through Prompt Builder.")
            if not torch.is_tensor(image):
                raise ValueError("Image input must be a tensor.")
            if image.ndim != 4:
                raise ValueError("Image input must be a 4D tensor.")

            # ComfyUI IMAGE tensors are channels-last [B, H, W, C]; VAE.encode
            # expects that layout (it moves channels internally). Do NOT permute
            # to channels-first here or encode will scramble the spatial dims.
            if image.shape[-1] in (3, 4):
                image_bhwc = image[..., :3]
            elif image.shape[1] in (3, 4):
                # Fallback: an already channels-first [B, C, H, W] tensor
                image_bhwc = image.permute(0, 2, 3, 1)[..., :3]
            else:
                raise ValueError("Image tensor must have 3 or 4 channels.")

            image_bhwc = image_bhwc.to(device=device, dtype=dtype)
            latent_tensor = vae.encode(image_bhwc)
            # Tile a single encoded image up to the requested batch size.
            if batch_size > 1 and latent_tensor.shape[0] == 1:
                latent_tensor = latent_tensor.repeat(batch_size, 1, 1, 1)
            latent = {"samples": latent_tensor}
            # Dimensions for loader_settings (channels-last axes)
            height = image_bhwc.shape[1]
            width = image_bhwc.shape[2]

        # ── PIPE_LINE dict (Easy_Use compatible) ─────────────────────────────
        pipe = {
            **incoming,
            # Core – required by all Easy_Use consumers
            "model": model,
            "clip": clip,
            "vae": vae,
            "positive": positive_cond,
            "negative": negative_cond,
            "samples": latent,
            "images": image,
            "seed": int(seed),
            "denoise": float(denoise),
            # Loader settings – read by pre-sampling / sampler nodes
            "loader_settings": {
                **incoming_settings,
                "ckpt_name": ckpt_name,
                "clip_skip": int(clip_skip),
                "vae_name": vae_name,
                "lora_name": None,
                "lora_stack": combined_stack,
                "positive": positive,
                "negative": negative,
                "empty_latent_width": width,
                "empty_latent_height": height,
                "batch_size": batch_size,
                # DirtyBirds-specific extras (harmless to Easy_Use nodes)
                "db_pos_embedding": pos_embedding,
                "db_neg_embedding": neg_embedding,
                "db_workflow": workflow,
                "db_dimension": dimension,
            },
        }

        # Send executed prompt text and external lora names back to the node UI.
        ext_lora_names = [os.path.basename(path) for path, _, _ in (lora_stack or [])]
        # Sole output: db_pipe carries model/clip/vae, conditioning, samples,
        # plus seed + denoise for the DirtyBirds sampler.
        return {
            "ui": {
                "db_prompts": [positive, negative],
                "db_lora_stack": ext_lora_names,
                "db_seed_used": [seed],
                # Echo the resolution actually used (post-snap, and post-roll in
                # 🎲 Random) so the UI can show what was picked instead of just
                # "Random". In Image2Image this is the connected image's size.
                "db_dimension_used": [f"{int(width)}x{int(height)}"],
            },
            "result": (pipe,),
        }


# ---------------------------------------------------------------------------
# Mappings
# ---------------------------------------------------------------------------

NODE_CLASS_MAPPINGS = {"DirtyBirdsLoader": DirtyBirdsLoader}
NODE_DISPLAY_NAME_MAPPINGS = {"DirtyBirdsLoader": "🎬 Production Setup"}
