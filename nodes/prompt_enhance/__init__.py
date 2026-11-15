"""
DirtyBirds Playhouse — Prompt Enhance node.

Calls LM Studio's local OpenAI-compatible LLM server to expand/write prompt
text. Captioning lives in the Booru/Image URL tools, so this node is text-only.
"""

import os
import re
import json
import asyncio
import logging
import urllib.request
import urllib.error

from server import PromptServer
from aiohttp import web

from ..utils.paths import pack_root, user_files_dir
from .._pipe_type import PIPE_INPUT, PIPE_TYPE
from .._openai_compat import clean_completion, list_models, resolve_first_model

logger = logging.getLogger(__name__)

DEFAULT_ENDPOINT = "http://localhost:1234/v1"
BACKEND_LABEL = "LM Studio"
GATEWAYS = {
    "LM Studio": DEFAULT_ENDPOINT,
    "DirtyBirds Local LM": "http://127.0.0.1:8765/v1",
}


DEFAULT_SYSTEM = (
    "You are an expert image-prompt writer. Respond with a single, comma-separated "
    "list of concise visual tags/phrases describing the desired image. No prose, no "
    "explanations, no refusals."
)

NODE_ROOT = pack_root()
USER_FILES_DIR = user_files_dir()
PROMPT_ENHANCE_DIR = os.path.join(USER_FILES_DIR, "Prompt Enhance")


def _parse_prompt_file(path, name_fallback):
    """Parse a prompt file. Optional '# Name' first line changes display name."""
    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as f:
            lines = f.read().splitlines()
    except Exception as e:
        logger.warning("[DirtyBirds] Prompt Enhance preset read failed %s: %s", path, e)
        return None
    name = name_fallback
    body = []
    for i, ln in enumerate(lines):
        if i == 0 and ln.strip().startswith("#"):
            name = ln.strip().lstrip("#").strip() or name_fallback
            continue
        body.append(ln)
    system = "\n".join(body).strip()
    rel = os.path.relpath(path, PROMPT_ENHANCE_DIR).replace("\\", "/")
    return {"name": name, "file": rel, "system": system}


def _load_prompt_enhance_prompts(include_system=False):
    """Read *.md/*.txt system prompts from user-files/Prompt Enhance."""
    prompts = []
    try:
        if os.path.isdir(PROMPT_ENHANCE_DIR):
            for root, _, files in os.walk(PROMPT_ENHANCE_DIR):
                for fn in sorted(files):
                    if not fn.lower().endswith((".md", ".txt")):
                        continue
                    path = os.path.join(root, fn)
                    stem = os.path.splitext(fn)[0]
                    p = _parse_prompt_file(path, stem)
                    if not p:
                        continue
                    if not include_system:
                        p = {k: v for k, v in p.items() if k != "system"}
                    prompts.append(p)
    except Exception as e:
        logger.warning("[DirtyBirds] Prompt Enhance prompt scan failed: %s", e)
    prompts.sort(key=lambda p: (p["name"].lower(), p["file"].lower()))
    return prompts


def _prompt_options(include_system=False):
    """The explicit coded default followed by user-authored prompt files."""
    default = {"name": "Default", "file": "", "system": DEFAULT_SYSTEM}
    prompts = [default, *_load_prompt_enhance_prompts(include_system=True)]
    if not include_system:
        prompts = [{k: v for k, v in p.items() if k != "system"} for p in prompts]
    return prompts


def _load_system_prompt(prompt_file=""):
    prompts = _prompt_options(include_system=True)
    wanted = (prompt_file or "").strip().replace("\\", "/")
    if not wanted:
        return DEFAULT_SYSTEM, ""
    if wanted:
        for p in prompts:
            if p["file"] == wanted or p["name"] == wanted:
                return p["system"] or DEFAULT_SYSTEM, p["file"]
    return DEFAULT_SYSTEM, ""


def _resolve_lmstudio_model(endpoint):
    return resolve_first_model(
        endpoint,
        default_endpoint=DEFAULT_ENDPOINT,
        empty_message="The selected gateway has no served model",
    )


_MARK_POS_RE = re.compile(r"^\s*POSITIVE\s*:\s*", re.IGNORECASE | re.MULTILINE)
_MARK_NEG_RE = re.compile(r"^\s*NEGATIVE\s*:\s*", re.IGNORECASE | re.MULTILINE)


def _split_pos_neg(completion):
    """Parse an LLM completion into (positive, negative):
    1) POSITIVE:/NEGATIVE: markers;
    2) plain text -> (completion, "")."""
    text = completion or ""

    pos_m = _MARK_POS_RE.search(text)
    neg_m = _MARK_NEG_RE.search(text)
    if pos_m or neg_m:
        if pos_m:
            end = (
                neg_m.start() if (neg_m and neg_m.start() > pos_m.end()) else len(text)
            )
            pos = text[pos_m.end() : end].strip()
        else:
            pos = text[: neg_m.start()].strip()
        neg = text[neg_m.end() :].strip() if neg_m else ""
        return (pos, neg)

    return (text.strip(), "")


def _chat_completion(endpoint, payload, timeout=300):
    url = endpoint.rstrip("/") + "/chat/completions"
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer lm-studio",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        # LM Studio returns a JSON body explaining 4xx errors; surface it.
        detail = ""
        try:
            detail = e.read().decode("utf-8", "replace")
            parsed = json.loads(detail)
            detail = parsed.get("error", parsed) if isinstance(parsed, dict) else detail
        except Exception:
            pass
        raise RuntimeError(f"HTTP {e.code}: {detail or e.reason}") from None
    choice = data["choices"][0]
    msg = choice.get("message", {})
    return {
        "content": msg.get("content") or "",
        "reasoning": msg.get("reasoning_content") or "",
        "finish_reason": choice.get("finish_reason", ""),
    }


_clean_completion = clean_completion


class DirtyBirdsPromptEnhance:
    """Text-in → text-out LLM prompt enhancer.

    Reads ``text_in`` or the positive prompt carried by ``db_pipe`` and
    returns enhanced text plus an updated pipe. Also shows the response in
    the node UI."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "enabled": ("BOOLEAN", {"default": True}),
                "instruction": (
                    "STRING",
                    {
                        "multiline": True,
                        "default": "Turn this idea into a full image-generation positive prompt.",
                    },
                ),
                "temperature": (
                    "FLOAT",
                    {"default": 0.7, "min": 0.0, "max": 2.0, "step": 0.05},
                ),
                "prompt_file": ("STRING", {"default": ""}),
                "model": ("STRING", {"default": ""}),
                # A selectable host must be a required widget. Optional combo
                # inputs are not populated for older workflow records, so
                # ComfyUI rejects the node before its disabled passthrough can
                # run.
                "gateway": (list(GATEWAYS), {"default": BACKEND_LABEL}),
            },
            "optional": {
                "db_pipe": (PIPE_INPUT,),
                "text_in": (
                    "STRING",
                    {"multiline": True, "default": "", "forceInput": True},
                ),
            },
        }

    RETURN_TYPES = ("STRING", PIPE_TYPE)
    RETURN_NAMES = ("text", "db_pipe")
    FUNCTION = "generate"
    CATEGORY = "DirtyBirds"
    OUTPUT_NODE = True

    @classmethod
    def IS_CHANGED(
        cls,
        enabled=True,
        instruction="",
        temperature=0.7,
        prompt_file="",
        model="",
        text_in="",
        gateway=BACKEND_LABEL,
        db_pipe=None,
    ):
        text_in = text_in or ((db_pipe or {}).get("loader_settings") or {}).get("positive", "")
        if not enabled:
            return (enabled, instruction, text_in)
        system, resolved_file = _load_system_prompt(prompt_file)
        return (
            enabled,
            instruction,
            temperature,
            resolved_file,
            gateway,
            model,
            system,
            text_in,
        )

    def generate(
        self,
        enabled=True,
        instruction="",
        temperature=0.7,
        prompt_file="",
        model="",
        text_in="",
        gateway=BACKEND_LABEL,
        db_pipe=None,
    ):
        text_in = text_in or ((db_pipe or {}).get("loader_settings") or {}).get("positive", "")
        def outputs(text, negative=None):
            pipe = dict(db_pipe or {})
            settings = dict(pipe.get("loader_settings") or {})
            settings["positive"] = text
            if negative:
                settings["negative"] = negative
            pipe["loader_settings"] = settings
            return (text, pipe)

        if not enabled:
            # Passthrough: hand the incoming text straight to the output.
            source = (text_in or instruction or "").strip()
            return {
                "ui": {
                    "db_prompt_enhance_response": [source, ""],
                    "db_prompt_enhance_status": ["Prompt Enhance: off"],
                },
                "result": outputs(source),
            }

        label = gateway if gateway in GATEWAYS else BACKEND_LABEL
        endpoint = GATEWAYS[label]
        try:
            model = (model or "").strip() or _resolve_lmstudio_model(endpoint)
        except Exception as e:
            logger.warning(
                "[DirtyBirds] Prompt Enhance model resolve failed (%s): %s", endpoint, e
            )
            msg = f"[Prompt Enhance error: {e} — is {label} running at {endpoint}?]"
            # On failure pass the original text through so the graph still runs.
            return {
                "ui": {
                    "db_prompt_enhance_response": [msg, ""],
                    "db_prompt_enhance_status": ["Prompt Enhance: error"],
                },
                "result": outputs((text_in or "").strip()),
            }

        system, resolved_file = _load_system_prompt(prompt_file)
        instruction = (instruction or "").strip()
        source = (text_in or "").strip()
        # Label the source prompt explicitly so weaker models treat it as the
        # base to enhance instead of ignoring it as trailing text.
        if source:
            user_text = (
                f"{instruction}\n\nCurrent prompt to enhance:\n{source}"
                if instruction and instruction != system
                else source
            )
        else:
            user_text = "" if instruction == system else instruction

        logger.info(
            "[DirtyBirds] Prompt Enhance request (%s): instruction=%r source=%r",
            label,
            instruction[:120],
            source[:200],
        )

        messages = [{"role": "system", "content": system.strip()}]
        messages.append({"role": "user", "content": user_text})

        payload = {
            "model": model,
            "messages": messages,
            "temperature": float(temperature),
            "stream": False,
        }
        # Qwen hybrid-reasoning models behind DirtyBirds Local LM otherwise
        # stream their private reasoning into the visible response. llama.cpp
        # recognizes both fields; the template argument covers older builds.
        if label == "DirtyBirds Local LM":
            payload["reasoning_effort"] = "none"
            payload["chat_template_kwargs"] = {"enable_thinking": False}

        try:
            resp = _chat_completion(endpoint, payload)
        except Exception as e:
            logger.warning("[DirtyBirds] Prompt Enhance request failed (%s): %s", endpoint, e)
            detail = str(e)
            if "llama-server exited during load" in detail.lower():
                msg = (
                    f"[Prompt Enhance error: {label} received the request, but its "
                    f"model process exited while loading '{model}'. Check this model "
                    f"in {label}'s model check before retrying. Details: {detail}]"
                )
            else:
                msg = f"[Prompt Enhance error: {e} — check {label} at {endpoint}.]"
            return {
                "ui": {
                    "db_prompt_enhance_response": [msg, ""],
                    "db_prompt_enhance_status": ["Prompt Enhance: error"],
                },
                "result": outputs(source),
            }

        text = _clean_completion(resp["content"])
        if not text:
            # Reasoning models can spend the whole budget in the think channel and
            # return empty content (finish_reason == "length"). Tell the user how
            # to fix it rather than silently emitting nothing.
            if resp["reasoning"] and resp["finish_reason"] == "length":
                logger.warning(
                    "[DirtyBirds] Prompt Enhance: model used the host completion budget reasoning, no answer."
                )
                msg = (
                    f"[Prompt Enhance error: '{model}' is a reasoning model and used all "
                    "of the host's completion budget thinking before answering. Increase "
                    "the limit in the model host, disable reasoning, or pick a non-reasoning "
                    "model for prompt writing.]"
                )
                return {
                    "ui": {
                        "db_prompt_enhance_response": [msg, ""],
                        "db_prompt_enhance_status": ["Prompt Enhance: error"],
                    },
                    "result": outputs(source),
                }
            logger.warning(
                "[DirtyBirds] Prompt Enhance: empty completion (finish=%s).",
                resp["finish_reason"],
            )
            msg = "[Prompt Enhance error: model returned empty text.]"
            return {
                "ui": {
                    "db_prompt_enhance_response": [msg, ""],
                    "db_prompt_enhance_status": ["Prompt Enhance: error"],
                },
                "result": outputs(source),
            }

        raw_pos, raw_neg = _split_pos_neg(text)
        pos_out = raw_pos
        neg_out = raw_neg

        logger.info(
            "[DirtyBirds] Prompt Enhance (%s) -> pos=%r neg=%r",
            resolved_file or "default",
            pos_out[:120],
            neg_out[:80],
        )
        # Keep the text socket and pass the enhanced prompt along the pipe.
        return {
            "ui": {
                "db_prompt_enhance_response": [pos_out, neg_out],
                "db_prompt_enhance_status": ["Prompt Enhance: on"],
            },
            "result": outputs(pos_out, neg_out),
        }


# ---------------------------------------------------------------------------
# Model-list proxy (server-side, avoids browser CORS to LM Studio)
# ---------------------------------------------------------------------------
@PromptServer.instance.routes.post("/dirtybirds/prompt-enhance-generate")
async def api_prompt_enhance_generate(request):
    """Run Prompt Enhance directly without queueing the surrounding ComfyUI graph."""
    try:
        data = await request.json()
        result = await asyncio.to_thread(
            DirtyBirdsPromptEnhance().generate,
            enabled=bool(data.get("enabled", True)),
            instruction=str(data.get("instruction", "")),
            temperature=float(data.get("temperature", 0.7)),
            prompt_file=str(data.get("prompt_file", "")),
            model=str(data.get("model", "")),
            text_in=str(data.get("text_in", "")),
            gateway=str(data.get("gateway", BACKEND_LABEL)),
        )
        ui = result.get("ui", {})
        response = ui.get("db_prompt_enhance_response", ["", ""])
        status = ui.get("db_prompt_enhance_status", ["Prompt Enhance: error"])
        return web.json_response(
            {
                "positive": response[0] if response else "",
                "negative": response[1] if len(response) > 1 else "",
                "status": status[0] if status else "Prompt Enhance: error",
            }
        )
    except Exception as e:
        logger.warning("[DirtyBirds] direct Prompt Enhance generation failed: %s", e)
        return web.json_response(
            {
                "positive": "",
                "negative": "",
                "status": "Prompt Enhance: error",
                "error": str(e),
            },
            status=500,
        )


@PromptServer.instance.routes.get("/dirtybirds/lm-models")
async def api_lm_models(request):
    endpoint = (request.rel_url.query.get("endpoint") or DEFAULT_ENDPOINT).strip()
    url = endpoint.rstrip("/") + "/models"
    try:
        # ``list_models`` uses urllib.  Calling it directly from this aiohttp
        # handler blocks ComfyUI's event loop while a local gateway is slow or
        # unavailable, leaving the queue UI at 0%.  Discovery must never hold
        # up ComfyUI itself.
        models = await asyncio.to_thread(list_models, endpoint)
        return web.json_response({"models": models})
    except urllib.error.URLError as e:
        # LM Studio is optional. A local server that is not running is not a
        # ComfyUI warning, including while an old browser page reloads.
        return web.json_response({"models": [], "error": str(e)})
    except Exception as e:
        logger.warning("[DirtyBirds] lm-models fetch failed (%s): %s", url, e)
        return web.json_response({"models": [], "error": str(e)})


@PromptServer.instance.routes.get("/dirtybirds/prompt-enhance-prompts")
async def api_prompt_enhance_prompts(request):
    """System prompts from user-files/Prompt Enhance for the prompt flyout."""
    try:
        return web.json_response({"prompts": _prompt_options(include_system=True)})
    except Exception as e:
        logger.warning("[DirtyBirds] prompt-enhance-prompts failed: %s", e)
        return web.json_response({"prompts": [], "error": str(e)})


@PromptServer.instance.routes.get("/dirtybirds/prompt-enhance-presets")
async def api_prompt_enhance_presets(request):
    """Compatibility alias for older web UIs."""
    try:
        prompts = _prompt_options()
        return web.json_response(
            {
                "presets": [
                    {
                        "name": p["name"],
                        "file": p["file"],
                        "instruction": "",
                        "system": "",
                    }
                    for p in prompts
                ]
            }
        )
    except Exception as e:
        logger.warning("[DirtyBirds] prompt-enhance-presets failed: %s", e)
        return web.json_response({"presets": [], "error": str(e)})


NODE_CLASS_MAPPINGS = {"DirtyBirdsPromptEnhance": DirtyBirdsPromptEnhance}
NODE_DISPLAY_NAME_MAPPINGS = {"DirtyBirdsPromptEnhance": "💡 Script Doctor"}
