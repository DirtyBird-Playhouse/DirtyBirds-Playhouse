# Finish and Cycler help

## Finish

The three optional tools are stacked on the left. The preview is on the right.
Each tool can be turned off independently. Strength belongs to Face Restore;
it is not a fourth tool.

Tools run in this order: **Upscale → Face Restore → Sharpen**.

### Upscale

Choose an upscaler, or select **None** to skip it.

**Size** sets the final size relative to the input image:

- **model (0):** use the selected upscaler's native scale.
- **0.5×:** half the input width and height.
- **1×:** the same width and height as the input.
- **2×:** twice the input width and height.

For example, a 4× upscaler with Size set to 2× produces a final 2× image.
Fast options resample the image; model upscalers can add detail.

### Face Restore

Choose a face restoration model under **Faces**, or select **Off** to skip it.
Restoration applies to detected faces and can change fine details or identity.

**Strength** blends the restored result with the original:

- **0:** bypass restoration completely; the face model does not run.
- **0.10:** 10% restored result and 90% original.
- **1:** the full restored result.

**CodeFormer Fidelity** applies only to CodeFormer and is dimmed for other
models. At 0, CodeFormer favors restoration quality and may change the face
more. At 1, it favors resemblance to the original. Strength still controls how
much of that result is used.

### Sharpen

**Amount** controls edge sharpening. Set it to **0** to skip sharpening.
The default is **0.15**.

### Preview

The right column shows the full image fitted inside the preview area without
cropping. After a single-image run, drag the divider to compare
**Before** on the left and **After** on the right. The comparison also supports
the arrow keys when focused. For multiple images, **Previous** and **Next** switch
between matching Before/After pairs at the same preview size. Before the first
result, the preview says **Run to preview**.
Double-click the comparison to open the selected finished image at full
resolution in a new browser tab, matching ComfyUI's standard **Open Image** action.

Save Image & Prompt saves Finish's output and shows the prompt and generation
settings, without a duplicate image preview.
The Audition keeps ComfyUI's live sampling preview and opens a popup to select
images. It does not display a separate completed-image gallery.

## Cycler comparisons

Cycler tests prompt additions under consistent generation settings.

1. Open **Prompt Tools → Cycler** in Prompt Builder.
2. Enter one prompt addition per line, up to 50 lines.
3. Connect Prompt Builder's **db_pipe** output to Generation Setup's **db_pipe**
   input, then Generation Setup's **db_pipe** output to Sampler's **pipe** input.
   Cycler lines travel inside that pipe.
4. Run the workflow to compare the results together in the Sampler.

Every entry in that comparison uses the **first entry's seed, starting latent,
and resolution**, while keeping its own prompt conditioning. You do not need to
switch random settings off to keep them consistent within the comparison.
Random settings can choose a new baseline on the next queued run. For repeatable
comparisons across separate runs, select a fixed seed and an explicit resolution
in Loader.

An empty Cycler runs once without a prompt addition. Lists that are not Cycler
comparisons retain their existing seed and resolution behavior.
