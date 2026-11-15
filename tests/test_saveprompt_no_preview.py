"""Exercise actual PNG saving using synthetic tensors and stubbed paths."""
import json
import os
from types import SimpleNamespace

import numpy as np
import torch
from PIL import Image
from PIL.PngImagePlugin import PngInfo

from test_pipe_chain import node_class


def test_save_keeps_pngs_and_metadata_without_duplicate_preview(tmp_path):
    cls = node_class("nodes/saveprompt/__init__.py", "DirtyBirdsSavePrompt",
        DEFAULT_PROMPTS_FILE="unused.txt", os=os, np=np, Image=Image,
        PngInfo=PngInfo, json=json,
        folder_paths=SimpleNamespace(
            get_output_directory=lambda: str(tmp_path),
            get_save_image_path=lambda *args: (str(tmp_path), "test", 1, "", "test")),
        generation_summary=lambda pipe: {"seed": pipe["seed"]},
        summary_line=lambda summary: f"seed {summary['seed']}")
    result = cls().save(pipe={
        "images": torch.zeros(2, 16, 24, 3), "seed": 42,
        "loader_settings": {"positive": "synthetic portrait", "negative": "blur"}},
        prompt={"synthetic": True}, extra_pnginfo={"workflow": {"nodes": []}})
    ui = result["ui"]
    assert "images" not in ui
    assert "db_original_images" not in ui
    assert len(ui["db_saved_images"]) == 2
    assert ui["db_prompts_md"] == ["synthetic portrait", "blur"]
    assert ui["db_settings_md"] == ["seed 42"]
    for descriptor in ui["db_saved_images"]:
        with Image.open(tmp_path / descriptor["filename"]) as image:
            assert image.size == (24, 16)
            assert image.info["prompt_positive"] == "synthetic portrait"
            assert json.loads(image.info["db_generation"]) == {"seed": 42}
            assert json.loads(image.info["workflow"]) == {"nodes": []}
