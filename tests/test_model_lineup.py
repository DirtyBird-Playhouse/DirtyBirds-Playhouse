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
