"""The Audition keeps live sampling and modal picking, with no result gallery."""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_completed_images_do_not_create_an_inline_gallery():
    source = (ROOT / 'web/jsdirtybirds_sampler.js').read_text(encoding='utf-8')
    assert '_dbRenderImages' not in source
    assert 'db_payoff_imgs' not in source
    assert 'db_payofflabel' not in source
    assert 'imgPanel' not in source
    assert 'onDrawBackground' not in source
    assert 'this.imgs =' not in source
    assert 'onExecuted?.apply(this, arguments)' in source


def test_modal_picker_still_uses_high_resolution_previews():
    backend = (ROOT / 'nodes/sampler/__init__.py').read_text(encoding='utf-8')
    assert 'PICKER_PREVIEW_MAX_EDGE = 1024' in backend
    assert 'save_preview(image, max_edge=PICKER_PREVIEW_MAX_EDGE)' in backend
    assert '"db_images"' not in backend
    assert '"db_sampler_done": [True]' in backend
