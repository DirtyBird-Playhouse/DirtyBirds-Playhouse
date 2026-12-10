"""Node discovery with synthetic checkpoint roots; no ComfyUI imports."""
import ast
import logging
import os
from pathlib import Path
from types import SimpleNamespace


SOURCE = Path(__file__).resolve().parents[1] / "nodes/loader/__init__.py"


def load_scope(folder_paths):
    tree = ast.parse(SOURCE.read_text(encoding="utf-8-sig"))
    selected = [node for node in tree.body
                if isinstance(node, (ast.FunctionDef, ast.ClassDef))
                and node.name in ("_checkpoint_options", "DirtyBirdsLoader")]
    scope = dict(folder_paths=folder_paths, os=os, logger=logging.getLogger(__name__),
                 PIPE_INPUT="PIPE_LINE", PIPE_TYPE="PIPE_LINE", BAKED_VAE="Baked VAE",
                 PICK_TIMEOUT=30, _load_dimensions=lambda: {"test": [512, 512]},
                 _vae_options=lambda: [])
    exec(compile(ast.Module(body=selected, type_ignores=[]), str(SOURCE), "exec"), scope)
    return scope


def test_normal_checkpoint_listing_is_preserved():
    expected = ["z.safetensors", "a.ckpt"]
    scope = load_scope(SimpleNamespace(get_filename_list=lambda _: expected))
    assert scope["_checkpoint_options"]() is expected


def test_missing_root_does_not_remove_node_or_hide_valid_models(tmp_path):
    valid = tmp_path / "models"
    nested = valid / "nested"
    nested.mkdir(parents=True)
    (nested / "model.SAFETENSORS").touch()
    (valid / "another.ckpt").touch()
    (valid / "notes.txt").touch()
    missing = tmp_path / "unavailable"
    roots = [str(missing), str(valid)]
    registry = {"checkpoints": (roots, {".safetensors", ".ckpt"})}

    def broken_listing(_):
        raise FileNotFoundError(2, "synthetic missing checkpoint root", str(missing))

    scope = load_scope(SimpleNamespace(
        get_filename_list=broken_listing,
        get_folder_paths=lambda _: roots,
        folder_names_and_paths=registry,
    ))
    definition = scope["DirtyBirdsLoader"].INPUT_TYPES()
    assert definition["required"]["ckpt_name"][0] == sorted([
        "another.ckpt", os.path.join("nested", "model.SAFETENSORS")])
    assert scope["DirtyBirdsLoader"].CATEGORY == "DirtyBirds"
    assert roots == [str(missing), str(valid)]
    assert not missing.exists()


def test_no_remaining_roots_still_publishes_node_definition():
    def broken_listing(_):
        raise FileNotFoundError("synthetic")

    scope = load_scope(SimpleNamespace(
        get_filename_list=broken_listing,
        get_folder_paths=lambda _: [],
        folder_names_and_paths={"checkpoints": ([], {".safetensors"})},
    ))
    assert scope["DirtyBirdsLoader"].INPUT_TYPES()["required"]["ckpt_name"] == ([],)
