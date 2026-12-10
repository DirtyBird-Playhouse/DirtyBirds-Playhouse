"""Execute node classes with synthetic data and no ComfyUI imports or services."""
import ast
import logging
import json
from pathlib import Path
from types import SimpleNamespace

import torch

ROOT = Path(__file__).resolve().parents[1]


def node_class(relative, name, **namespace):
    tree = ast.parse((ROOT / relative).read_text(encoding="utf-8-sig"))
    cls = next(item for item in tree.body if isinstance(item, ast.ClassDef) and item.name == name)
    scope = dict(PIPE_TYPE="PIPE_LINE", PIPE_INPUT="PIPE_LINE,DIRTYBIRDS_PIPE",
                 BAKED_VAE="Baked VAE", PICK_TIMEOUT=1,
                 logger=logging.getLogger(__name__), torch=torch, json=json)
    scope.update(namespace)
    exec(compile(ast.Module(body=[cls], type_ignores=[]), relative, "exec"), scope)
    return scope[name]


def prompt_class():
    return node_class("nodes/prompt/__init__.py", "DirtyBirdsPrompt",
        load_prompt_wildcard_dict=lambda: {},
        resolve=lambda text, *_: (text, SimpleNamespace(longest=0)),
        process=lambda text, *_: text,
        cycle_text=lambda text: text.splitlines() or [""],
        append_positive=lambda base, extra, separator=", ": separator.join(filter(None, (base, extra))))


class Clip:
    def tokenize(self, text):
        return text

    def encode_from_tokens(self, tokens, return_pooled):
        return tokens, "pooled"


def loader_class():
    return node_class("nodes/loader/__init__.py", "DirtyBirdsLoader",
        _checkpoint_options=lambda: ["synthetic"],
        resolve_seed=lambda seed, mode: seed,
        folder_paths=SimpleNamespace(get_full_path=lambda *_: "synthetic",
                                     get_filename_list=lambda *_: ["synthetic"]),
        _vae_options=lambda: [],
        _CHECKPOINT_CACHE={}, _cache_get=lambda *_: (
            SimpleNamespace(load_device="cpu", model_dtype=lambda: torch.float32),
            Clip(), SimpleNamespace(encode=lambda image: image.permute(0, 3, 1, 2))),
        _extract_prompt_loras=lambda text: (text, []),
        _load_dimensions=lambda: {"tiny": [64, 64]},
        is_random_dimension=lambda _: False,
        normalize_runtime_dimensions=lambda *wh: wh)


def test_prompt_to_setup_preserves_images_mask_and_cycler_without_mutation():
    image = torch.zeros(1, 64, 64, 3)
    mask = torch.ones(1, 64, 64)
    original = {"images": image, "mask": mask, "caption": "reference",
                "loader_settings": {"custom": "kept"}}
    result = prompt_class()().process("portrait", "blur", reroll_each_run=False,
                                      cycler_text="red\nblue", db_pipe=original)["result"]
    pipes = result[0]
    assert len(pipes) == 2
    assert original["loader_settings"] == {"custom": "kept"}
    assert "cycler_line" not in original
    for pipe, line in zip(pipes, ["red", "blue"]):
        assert pipe["images"] is image
        assert pipe["mask"] is mask
        prepared = loader_class()().process("Image2Image", "synthetic", db_pipe=pipe)["result"][0]
        assert prepared["positive"][0][0] == "portrait " + line
        assert prepared["negative"][0][0] == "blur"
        assert prepared["cycler_line"] == line
        assert prepared["mask"] is mask
        assert prepared["images"] is image
        assert prepared["caption"] == "reference"
        assert prepared["loader_settings"]["custom"] == "kept"
        assert prepared["samples"]["samples"].shape == (1, 3, 64, 64)
        assert pipe["images"] is image


def test_single_caption_replaces_positive_prompt_through_script_and_setup():
    incoming = {"db_caption_positive": "a reference caption"}
    result = prompt_class()().process(
        "portrait", "blur", reroll_each_run=False,
        cycler_text="red", db_pipe=incoming,
    )
    assert result["ui"]["db_prompts_md"] == ["a reference caption", "blur"]
    pipe = result["result"][0][0]
    prepared = loader_class()().process(
        "Text2Image", "synthetic", dimension="tiny", db_pipe=pipe,
    )["result"][0]
    assert prepared["positive"][0][0] == "a reference caption"
    assert prepared["negative"][0][0] == "blur"


def test_text_to_image_pipe_needs_no_image_loader_and_legacy_overrides_work():
    pipe = prompt_class()().process("portrait", "blur", reroll_each_run=False)["result"][0][0]
    loader = loader_class()()
    prepared = loader.process("Text2Image", "synthetic", dimension="tiny", db_pipe=pipe)["result"][0]
    assert prepared["positive"][0][0] == "portrait"
    assert prepared["samples"]["samples"].shape == (1, 4, 8, 8)
    overridden = loader.process("Text2Image", "synthetic", dimension="tiny",
                                db_pipe=pipe, positive="", negative="legacy")["result"][0]
    assert overridden["positive"][0][0] == ""
    assert overridden["negative"][0][0] == "legacy"


def test_production_setup_requires_connected_pipe_before_loading_models():
    import pytest
    cls = loader_class()
    schema = cls.INPUT_TYPES()
    assert "db_pipe" in schema["required"]
    assert "db_pipe" not in schema["optional"]
    with pytest.raises(ValueError, match="Connect The Script"):
        cls().process("Text2Image", "synthetic", dimension="tiny")
    # A wired empty pipe is an intentional blank prompt, not a missing wire.
    pipe = cls().process("Text2Image", "synthetic", dimension="tiny", db_pipe={})["result"][0]
    assert pipe["positive"][0][0] == ""


def test_sampler_receives_cycler_lines_from_each_pipe():
    def stop_before_sampling(pipes, lines):
        raise StopIteration(lines)

    sampler = node_class("nodes/sampler/__init__.py", "DirtyBirdsSampler",
                         lock_comparison_inputs=stop_before_sampling,
                         comfy=SimpleNamespace(samplers=SimpleNamespace(
                             KSampler=SimpleNamespace(SAMPLERS=["euler"], SCHEDULERS=["normal"]))))
    # Run through input normalization and stop before any sampling or UI work.
    import pytest
    with pytest.raises(StopIteration) as caught:
        sampler().sample([{"cycler_line": "red"}, {"cycler_line": "blue"}],
                         ["euler"], ["normal"], [1], [1.0])
    assert caught.value.args[0] == ["red", "blue"]
    assert "cycler_line" not in sampler.INPUT_TYPES().get("optional", {})
    assert "cycler_line" not in prompt_class().RETURN_NAMES


def test_cycler_character_limit_only_shortens_overlay_labels():
    prompt = prompt_class()()
    result = prompt.process(
        "portrait", "", reroll_each_run=False,
        cycler_text="red dress and boots\nblue coat", cycler_overlay_chars=9,
    )["result"][0]
    assert [pipe["cycler_line"] for pipe in result] == ["red dress", "blue coat"]
    assert result[0]["loader_settings"]["positive"] == "portrait red dress and boots"
    unlimited = prompt.process(
        "portrait", "", reroll_each_run=False,
        cycler_text="red dress and boots", cycler_overlay_chars=0,
    )["result"][0]
    assert unlimited[0]["cycler_line"] == "red dress and boots"
