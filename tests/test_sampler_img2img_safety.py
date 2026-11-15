"""Regression guards for Image-to-Image sampling defaults."""

from pathlib import Path

from _source_text import read_source


ROOT = Path(__file__).resolve().parents[1]


def test_sampler_defaults_to_both_and_preserves_zero_denoise():
    source = read_source(ROOT / "nodes" / "sampler" / "__init__.py")

    assert '"noise_mode": (["cpu", "both", "gpu"], {"default": "both"})' in source
    assert 'noise_mode="both"' in source
    assert 'mode = (noise_mode or "both").lower()' in source

    # 0.0 is a valid img2img strength; only None may take the legacy fallback.
    assert 'raw_denoise = pipe.get("denoise")' in source
    assert 'denoise = 1.0 if raw_denoise is None else float(raw_denoise)' in source
    assert 'float(pipe.get("denoise") or 1.0)' not in source


def test_sampler_ui_uses_the_audition_defaults():
    source = read_source(ROOT / "web" / "jsdirtybirds_sampler.js")
    backend = read_source(ROOT / "nodes" / "sampler" / "__init__.py")
    assert 'const cur = noiseWidget?.value ?? "both";' in source
    assert '"steps": ("INT", {"default": 25,' in backend
    assert '"default": 3.5, "min": 0.0' in backend
    assert "stepsWidget?.value ??" not in source
    assert "cfgWidget?.value ??" not in source
