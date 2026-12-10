"""Execute pipeline nodes with synthetic tensors; no ComfyUI imports/services."""
import ast
import copy

import pytest
import torch

from test_pipe_chain import ROOT, node_class


@pytest.mark.parametrize("batch_mode", [True, False])
def test_sampler_returns_matching_images_and_latents_in_one_pipe(batch_mode):
    cls = node_class("nodes/sampler/__init__.py", "DirtyBirdsSampler",
        PICKER_PREVIEW_MAX_EDGE=512,
        lock_comparison_inputs=lambda pipes, lines: pipes,
        collate_spatial_batch=lambda parts, **_: torch.cat(parts),
        save_preview=lambda image, **_: [{"filename": str(i)} for i in range(len(image))],
        should_bypass_picker=lambda batch, overlay: batch or overlay,
        uuid=type("UUID", (), {"uuid4": staticmethod(lambda: "synthetic")}),
        _wait_for_pick=lambda *args: [1])
    samples = torch.stack([torch.zeros(4, 8, 8), torch.ones(4, 8, 8)])
    images = torch.stack([torch.zeros(64, 64, 3), torch.ones(64, 64, 3)])
    source = {"images": None, "samples": {"samples": torch.zeros(1, 4, 8, 8)},
              "caption": "kept"}
    node = cls()
    node._sample_one = lambda *args: ({"samples": samples}, samples, images)
    result = node.sample([source], ["euler"], ["normal"], [2], [1.0],
                         batch_mode=[batch_mode])["result"]
    assert len(result) == 2
    pipe = result[0]
    assert result[1] is pipe["images"]
    expected = 2 if batch_mode else 1
    assert len(pipe["images"]) == len(pipe["samples"]["samples"]) == expected
    if not batch_mode:
        assert torch.all(pipe["images"] == 1)
        assert torch.all(pipe["samples"]["samples"] == 1)
    assert pipe["caption"] == "kept"
    assert source["images"] is None
    assert len(source["samples"]["samples"]) == 1


def test_finish_returns_pipe_and_image_with_preview_intact():
    preview_calls = []
    def preview(before, after, caption, **kwargs):
        preview_calls.append((before, after))
        return {"db_compare_before": ["before"], "db_compare_after": ["after"]}
    cls = node_class("nodes/finish/__init__.py", "DirtyBirdsFinish",
        FACE_RESTORE_OFF="Off", SHARPEN_DEFAULT=0.15, copy=copy,
        sharpen_image=lambda image, strength: image + 0.2,
        compare_preview=preview, stage_previews=lambda preview, *_: preview,
        _summarize=lambda *args: "synthetic")
    image = torch.zeros(1, 8, 8, 3)
    source = {"images": image, "loader_settings": {"positive": "kept"}}
    result = cls().finish(
        db_pipe=source, clarity_enabled=False, deconvolution_enabled=False,
        face_restore_enabled=False,
    )
    pipe, finished = result["result"]
    assert pipe["images"] is finished
    assert torch.allclose(finished, image + 0.2)
    assert preview_calls[0][0] is image
    assert preview_calls[0][1] is pipe["images"]
    assert source["images"] is image
    assert pipe["loader_settings"] == source["loader_settings"]


@pytest.mark.parametrize("has_mask", [True, False])
def test_inpaint_reads_image_and_mask_from_pipe(has_mask):
    segmented = []
    def segment(image, *args):
        segmented.append(image)
        return torch.ones(image.shape[:3])
    cls = node_class("nodes/inpaint/__init__.py", "DirtyBirdsInpaint", copy=copy,
        _prepare_image=lambda image: image,
        _prepare_inputs=lambda image, mask: (image, mask),
        _grow_mask=lambda mask, grow: mask,
        _segment_image=segment, _push_mask_preview=lambda *args: None,
        _masked_sample=lambda model, samples, *args: {"samples": samples + 0.1},
        _blend_feathered=lambda image, decoded, mask, feather: decoded,
        save_preview=lambda image: None)
    class VAE:
        encode = staticmethod(lambda image: image.permute(0, 3, 1, 2))
        decode = staticmethod(lambda latent: latent.permute(0, 2, 3, 1))
    image = torch.zeros(1, 8, 8, 3)
    mask = torch.ones(1, 8, 8) if has_mask else torch.zeros(1, 8, 8)
    source = {"images": image, "mask": mask, "model": "synthetic", "vae": VAE(),
              "positive": "portrait", "negative": "blur"}
    result = cls().inpaint(source, "hat", 0.5, 1, 2, 1.0, "euler", "normal",
                          1.0, 0, "Image First", 0)
    assert len(result) == 1
    pipe = result[0]
    assert torch.allclose(pipe["images"], image + 0.1)
    assert bool(segmented) is not has_mask
    assert torch.all(pipe["mask"] == 1)
    assert source["images"] is image
    assert source["mask"] is mask


def test_processing_nodes_expose_no_duplicate_component_sockets():
    for name in ("image", "prompt", "sampler", "finish", "inpaint", "saveprompt", "loader"):
        tree = ast.parse((ROOT / "nodes" / name / "__init__.py").read_text(encoding="utf-8-sig"))
        cls = next(node for node in tree.body if isinstance(node, ast.ClassDef))
        returns = next(node.value for node in cls.body if isinstance(node, ast.Assign)
                       and any(isinstance(t, ast.Name) and t.id == "RETURN_TYPES" for t in node.targets))
        assert len(returns.elts) == {"saveprompt": 0, "image": 3, "sampler": 2, "finish": 2}.get(name, 1)
        method = next(n for n in cls.body if isinstance(n, ast.FunctionDef) and n.name == "INPUT_TYPES")
        dictionary = next(n.value for n in ast.walk(method) if isinstance(n, ast.Return))
        for key, group in zip(dictionary.keys, dictionary.values):
            if isinstance(key, ast.Constant) and key.value == "optional":
                names = [k.value for k in group.keys]
                allowed = {"db_pipe", "pipe", "pos_embedding", "neg_embedding"} if name != "image" else set(names)
                if name == "finish":
                    allowed.add("image")
                if name == "prompt":
                    allowed.add("cycler_overlay_chars")
                assert set(names) <= allowed, (name, names)
