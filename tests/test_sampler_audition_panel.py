"""The Audition keeps modal picking and a separate live preview."""
import importlib.util
from types import SimpleNamespace
from PIL import Image
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_live_preview_is_bounded_and_never_enters_native_progress_images():
    spec = importlib.util.spec_from_file_location(
        'sampler_live_preview', ROOT / 'nodes/sampler/live_preview.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    updates = []
    events = []
    now = [0.0]
    image = Image.new('RGB', (1024, 768))

    class Progress:
        def update_absolute(self, *args, **kwargs):
            updates.append((args, kwargs))

    previewer = SimpleNamespace(decode_latent_to_preview_image=lambda *_: ('JPEG', image, 512))
    callback = module.make_preview_callback(
        previewer, Progress(), lambda *args: events.append(args), 42, lambda: now[0])
    for step, tick in enumerate([0, .1, .2, .3, .4]):
        now[0] = tick
        callback(step, object(), object(), 5)
    assert updates == [((step, 5), {}) for step in range(1, 6)]
    assert len(events) == 3  # first, throttled update, final
    assert all(event == module.EVENT and data['node_id'] == '42' for event, data in events)
    import base64
    import io
    decoded = Image.open(io.BytesIO(base64.b64decode(events[-1][1]['image'])))
    assert decoded.size == (512, 384)
    assert image.size == (1024, 768)


def test_disabled_global_preview_keeps_progress_working():
    spec = importlib.util.spec_from_file_location(
        'sampler_live_preview', ROOT / 'nodes/sampler/live_preview.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    updates = []
    progress = SimpleNamespace(update_absolute=lambda *args: updates.append(args))
    callback = module.make_preview_callback(None, progress,
        lambda *_: (_ for _ in ()).throw(AssertionError('unexpected image')), 42)
    callback(0, None, None, 1)
    assert updates == [(1, 1)]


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
