"""Focused contracts for the native checkpoint comparison node."""

from types import SimpleNamespace

from test_pipe_chain import node_class


def lineup_class(loader):
    return node_class(
        "nodes/audition/__init__.py",
        "DirtyBirdsModelLineup",
        DirtyBirdsLoader=loader,
        BAKED_VAE="Baked VAE",
        folder_paths=SimpleNamespace(get_filename_list=lambda *_: []),
    )


def test_lineup_rebuilds_one_fixed_pipe_for_each_selected_checkpoint():
    calls = []

    class Loader:
        def process(self, workflow, ckpt_name, **kwargs):
            calls.append((workflow, ckpt_name, kwargs))
            return {"result": ({"loader_settings": {"ckpt_name": ckpt_name}},)}

    Lineup = lineup_class(Loader)
    source = {
        "seed": 123,
        "denoise": 0.75,
        "loader_settings": {
            "db_workflow": "Text2Image",
            "db_dimension": "768x1024",
            "batch_size": 1,
            "clip_skip": 2,
            "vae_name": "Baked VAE",
            "lora_stack": [("kept.safetensors", 1.0, 1.0)],
        },
    }

    (pipes,) = Lineup().build(
        source, 3, checkpoint_1="one.safetensors", checkpoint_2="None",
        checkpoint_3="three.safetensors"
    )

    assert [call[1] for call in calls] == ["one.safetensors", "three.safetensors"]
    assert all(call[2]["seed_mode"] == "fixed" for call in calls)
    assert all(call[2]["seed"] == 123 for call in calls)
    assert [pipe["cycler_line"] for pipe in pipes] == ["one.safetensors", "three.safetensors"]
    assert source["loader_settings"]["clip_skip"] == 2


def test_lineup_requires_a_checkpoint():
    import pytest

    Lineup = lineup_class(object)
    with pytest.raises(ValueError, match="at least one checkpoint"):
        Lineup().build({}, 1, checkpoint_1="None")


def test_lineup_declares_its_checkpoint_pipes_as_a_comfyui_list_output():
    Lineup = lineup_class(object)
    assert Lineup.OUTPUT_IS_LIST == (True,)


def test_two_checkpoint_lineup_survives_downstream_production_setup():
    from test_pipe_chain import loader_class

    loaded = {}

    class LineupLoader:
        def process(self, workflow, ckpt_name, **kwargs):
            assert "db_lineup_checkpoint" not in kwargs["db_pipe"]
            return {"result": ({**kwargs["db_pipe"], "loader_settings": {}},)}

    source = {"seed": 123, "loader_settings": {"positive": "portrait"}}
    pipes, = lineup_class(LineupLoader)().build(
        source, 2, checkpoint_1="one.safetensors", checkpoint_2="two.safetensors"
    )
    assert [p["db_lineup_checkpoint"] for p in pipes] == ["one.safetensors", "two.safetensors"]
    assert "db_lineup_checkpoint" not in source
    next_pipes, = lineup_class(LineupLoader)().build(
        pipes[0], 1, checkpoint_1="three.safetensors"
    )
    assert next_pipes[0]["db_lineup_checkpoint"] == "three.safetensors"
    assert pipes[0]["db_lineup_checkpoint"] == "one.safetensors"

    Loader = loader_class()
    scope = Loader.process.__globals__
    original_cached = scope["_cache_get"]
    for name in ("one.safetensors", "two.safetensors"):
        model, clip, vae = original_cached(None, None)
        loaded[name] = (model, clip, vae)
    scope["folder_paths"].get_full_path = lambda category, name: name
    scope["_cache_get"] = lambda cache, path: loaded[path]
    outputs = [Loader().process(
        "Text2Image", "ignored-dropdown.safetensors", dimension="tiny", db_pipe=p
    )["result"][0] for p in pipes]
    assert [p["loader_settings"]["ckpt_name"] for p in outputs] == list(loaded)
    assert outputs[0]["model"] is loaded["one.safetensors"][0]
    assert outputs[1]["model"] is loaded["two.safetensors"][0]
    assert outputs[0]["model"] is not outputs[1]["model"]
    assert [p["cycler_line"] for p in outputs] == list(loaded)
