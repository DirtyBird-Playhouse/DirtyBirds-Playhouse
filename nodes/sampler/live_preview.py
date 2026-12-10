"""Bounded live previews routed outside ComfyUI's native canvas image state."""
import base64
import io
import time


EVENT = "dirtybirds-sampler-preview"


def make_preview_callback(previewer, progress, send, node_id, clock=time.monotonic):
    last_sent = float("-inf")

    def callback(step, x0, x, total_steps):
        nonlocal last_sent
        # No preview argument: the core must not populate native node images.
        progress.update_absolute(step + 1, total_steps)
        now = clock()
        if previewer is None or node_id is None:
            return
        if now - last_sent < 0.25 and step + 1 != total_steps:
            return
        last_sent = now
        if getattr(x0, "is_nested", False):
            x0 = x0.tensors[0]
        _, image, _ = previewer.decode_latent_to_preview_image("JPEG", x0)
        image = image.copy()
        image.thumbnail((512, 512))
        with io.BytesIO() as buffer:
            image.save(buffer, format="JPEG", quality=80)
            encoded = base64.b64encode(buffer.getvalue()).decode("ascii")
        send(EVENT, {"node_id": str(node_id), "image": encoded})

    return callback
