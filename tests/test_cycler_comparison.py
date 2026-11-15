import importlib.util
from pathlib import Path

path = Path(__file__).resolve().parents[1] / "nodes/sampler/cycler_comparison.py"
spec = importlib.util.spec_from_file_location("cycler_comparison", path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def test_comparisons_share_seed_latent_and_dimensions_without_mutating_inputs():
    first_samples, second_samples = object(), object()
    pipes = [
        {"seed": 123, "samples": {"samples": first_samples}, "positive": "red",
         "loader_settings": {"empty_latent_width": 1152, "empty_latent_height": 1024}},
        {"seed": 456, "samples": {"samples": second_samples}, "positive": "blue",
         "loader_settings": {"empty_latent_width": 1408, "empty_latent_height": 1024}},
    ]
    result = module.lock_comparison_inputs(pipes, ["red", "blue"])
    assert [item["seed"] for item in result] == [123, 123]
    assert all(item["samples"]["samples"] is first_samples for item in result)
    assert result[1]["loader_settings"]["empty_latent_width"] == 1152
    assert [item["positive"] for item in result] == ["red", "blue"]
    assert pipes[1]["seed"] == 456
    assert pipes[1]["samples"]["samples"] is second_samples
    assert pipes[1]["loader_settings"]["empty_latent_width"] == 1408


def test_non_cycler_lists_are_unchanged():
    pipes = [{"seed": 1}, {"seed": 2}]
    assert module.lock_comparison_inputs(pipes, ["", ""]) is pipes


def test_sampler_locks_inputs_before_sampling():
    source = (path.parent / "__init__.py").read_text(encoding="utf-8")
    body = source.split("def sample(", 1)[1]
    assert body.index("pipes = lock_comparison_inputs(pipes, cycler_lines)") < body.index("self._sample_one(")
