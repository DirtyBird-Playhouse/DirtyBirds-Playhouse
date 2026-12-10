"""Safety contract for local JoyCaption model initialization."""

from pathlib import Path

from _source_text import canon, read_source


def test_joycaption_disables_transformers_async_weight_loading_before_model_load():
    source = read_source(
        Path(__file__).resolve().parents[1] / "nodes" / "image" / "captioning.py"
    )
    raw = str(source)
    start = raw.index("def _load_local_joycaption(")
    end = raw.index("def unload_local_joycaption(")
    loader = canon(raw[start:end])

    disable_at = loader.index('os.environ.setdefault("HF_DEACTIVATE_ASYNC_LOAD","1")')
    model_load_at = loader.index("LlavaForConditionalGeneration.from_pretrained(")
    assert disable_at < model_load_at


# Extract only the pure loader function: no ComfyUI imports, model loads, or HTTP.
import ast
import sys
from types import SimpleNamespace
import pytest


def _offline_loader(monkeypatch, fail_at=None):
    calls = []
    processor = object()
    model = SimpleNamespace(eval=lambda: calls.append(("eval", {})))

    def load(kind, value):
        def fake_load(name, **kwargs):
            calls.append((kind, kwargs))
            assert kwargs.get("local_files_only") is True
            if kind == fail_at:
                raise OSError("missing cached file")
            return value
        return SimpleNamespace(from_pretrained=fake_load)

    monkeypatch.setitem(sys.modules, "torch", SimpleNamespace(bfloat16="bfloat16"))
    monkeypatch.setitem(sys.modules, "transformers", SimpleNamespace(
        AutoProcessor=load("processor", processor),
        LlavaForConditionalGeneration=load("model", model),
        BitsAndBytesConfig=lambda **kwargs: kwargs,
    ))
    source = (Path(__file__).resolve().parents[1] / "nodes/image/captioning.py").read_text(encoding="utf-8-sig")
    function = next(node for node in ast.parse(source).body
                    if isinstance(node, ast.FunctionDef) and node.name == "_load_local_joycaption")
    scope = dict(_LOCAL_PROCESSOR=None, _LOCAL_MODEL=None, _LOCAL_MODEL_KEY=None,
                 DEFAULT_JOYCAPTION_MODEL="test/local-model", os=SimpleNamespace(environ={}))

    def unload():
        scope.update(_LOCAL_PROCESSOR=None, _LOCAL_MODEL=None, _LOCAL_MODEL_KEY=None)

    scope["unload_local_joycaption"] = unload
    exec(compile(ast.Module(body=[function], type_ignores=[]), "offline_loader", "exec"), scope)
    return scope, calls, processor, model


@pytest.mark.parametrize("quantization", ["4bit", "8bit", "bf16"])
def test_local_caption_processor_and_model_are_cache_only(monkeypatch, quantization):
    scope, calls, processor, model = _offline_loader(monkeypatch)
    assert scope["_load_local_joycaption"]("test/local-model", quantization) == (processor, model)
    assert [kind for kind, _ in calls] == ["processor", "model", "eval"]


@pytest.mark.parametrize("fail_at", ["processor", "model"])
def test_missing_local_caption_files_fail_without_online_retry(monkeypatch, fail_at):
    scope, calls, _, _ = _offline_loader(monkeypatch, fail_at)
    with pytest.raises(RuntimeError, match="Network downloads are disabled"):
        scope["_load_local_joycaption"]("test/missing-model", "4bit")
    assert [kind for kind, _ in calls] == (["processor"] if fail_at == "processor" else ["processor", "model"])
    assert scope["_LOCAL_MODEL"] is None
    assert scope["_LOCAL_PROCESSOR"] is None


def test_loaded_local_caption_model_is_reused_without_file_checks(monkeypatch):
    scope, calls, processor, model = _offline_loader(monkeypatch)
    load = scope["_load_local_joycaption"]
    load("test/local-model", "4bit")
    calls.clear()
    assert load("test/local-model", "4bit") == (processor, model)
    assert calls == []
