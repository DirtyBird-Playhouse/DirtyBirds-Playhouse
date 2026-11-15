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
