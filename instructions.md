# DirtyBirds — Wildcard Prompt Guide (start here)

A plain, step-by-step guide to writing prompts with the **🗨️ Prompt Builder**
node. No coding needed. Read top to bottom the first time.

## Connecting the generation nodes

For image-to-image, connect **Image Loader → Prompt Builder → Generation Setup →
Sampler & Picker**, using the `db_pipe` output at each step (the Sampler input is
called `pipe`). Select **Image2Image** in Generation Setup.

For text-to-image, start at **Prompt Builder** and select **Text2Image** in
Generation Setup. Leave Prompt Builder's `db_pipe` input unconnected.

The pipe carries the source image, mask, captions, positive and negative prompts,
and each cycler line. Generation Setup adds the model and generation settings.
Text Overlay can use the cycler line from the pipe without another connection.
Generation Setup receives its image and positive/negative prompts through
`db_pipe`.
Its pipe input must be connected; a disconnected Production Setup cannot run.

Continue from Sampler through **Finish → Save Image & Prompt** using the pipe.
The Audition also has an **image** output for its selected images (or the entire
batch when picking is off). Other processing nodes expose only the pipe.
**Pipe Out** extracts individual
parts and **Pipe In** adds or replaces them. Use their **positive_text** and
**negative_text** sockets for raw prompts (for example, with Prompt Enhance).
Their **positive** and **negative** sockets carry encoded conditioning instead.
Mask, caption, latent, image, seed, model, CLIP, VAE, and LoRA stack connections
are also available on Pipe In/Out. Inpainting reads its image and mask from the
pipe; without a usable mask, it segments the area described in its prompt.

For testing prompt additions with consistent seeds and resolution, see
[Cycler comparisons](docs/finish-and-cycler.md#cycler-comparisons). The same guide
explains the [Finish node controls](docs/finish-and-cycler.md#finish).

---

## 1. The big idea (read once)

You write a short "template" and the node fills in the blanks every time it runs,
so each image gets a fresh, varied prompt.

There are two files behind the scenes, both in this folder:

```
C:\Users\mpick\My_AI_Tools\Projects\DirtyBirds-Playhouse\user_files\wildcards\
```

- **Wildcard_Master.yaml** = your _word lists_ (hair colors, clothing, poses...).
- **templates.yaml** = your _saved scenarios_ (ready-made prompts you reuse).

You do not have to touch either file to make a prompt. You can just type in the
node. The files are there when you want to save and reuse things.

---

## 2. Make your first prompt (do this)

1. In ComfyUI, find the **🗨️ Prompt Builder** node.
2. Click in the big **positive** box.
3. Type a prompt. To drop in a random word from a list, wrap a list name in double
   underscores, like `__hair/color__`.
4. Run the workflow. The node replaces `__hair/color__` with one random color from
   that list. The preview shows the finished prompt before the image renders.

Example you can type:

```
a portrait of a woman with __hair/color__ hair, __expression/facial__
```

Every run, the underscored bits get filled in differently.

---

## 3. The four things you can type

### a) Pull a random word from a list → `__list/name__`

```
__hair/color__
__clothing/footwear/business__
```

The name is the path to the list, with `/` between levels. Capitals and spaces
do not matter (`Long hair` also works as `long-hair`).

### b) Pick one of a few choices → `{a|b|c}`

```
{smiling|laughing|serious}
```

Picks one at random.

### c) Make one choice more likely → `number::choice`

```
{7::a|3::b}
```

`a` shows up about 70% of the time, `b` about 30%.

### d) Pick several at once → `number$$choices`

```
{2$$a|b|c}        pick exactly 2
{1-3$$a|b|c}      pick anywhere from 1 to 3
```

You can mix these choices in one prompt. To combine optional categories without
blank commas, see the join instructions below.

---

## 3a. Join optional categories without blank commas

Use `[[join:part|part]]` to combine categories that can return nothing. The
processor expands each part in order, removes leading and trailing whitespace,
skips empty results, and inserts `, ` only between the remaining results.
Keep the individual category entries free of separator commas so they can also
be used on their own.

For a combined Composition entry, add this alongside Framing, View, Angle,
Focus, and Lighting:

```yaml
Composition:
  Full:
    - "[[join:__composition/framing__|__composition/view__|__composition/angle__|__composition/focus__|__composition/lighting__]]"
```

Keep your existing branches under Composition; the example shows only the new
Full branch. Use `__composition/full__` wherever you want the combined result.
If Framing returns `full body`, View and Angle return nothing, Focus returns
`sharp focus`, and Lighting returns `soft lighting`, the result is:

```text
full body, sharp focus, soft lighting
```

If every part is empty, the join returns nothing. Commas inside a nonempty part
are preserved. Unresolved wildcard names remain visible so you can spot a missing
category. This instruction does not remove commas elsewhere in the prompt.

Separate the category references with `|`. Put weighted alternatives such as
`{1::front view|3::}` inside the referenced categories, rather than directly
inside the join instruction.

This is a DirtyBirds Playhouse processor feature. Other wildcard processors,
including Wildcard Studio's current preview, may leave this syntax unresolved.

---

## 4. Keep outfits (and looks) from clashing → the register lock

The problem: if you pull a top, bottoms, and shoes separately, you can end up with
a business jacket and beach sandals. The fix is to **choose the style once and
reuse it**.

Use a label in double square brackets. Set it once, then reuse it:

```
[[outfit={Casual|Business}]]__clothing/tops/[[outfit]]__, __clothing/bottoms/[[outfit]]__, __clothing/footwear/[[outfit]]__
```

What this does, in plain words:

1. `[[outfit={Casual|Business}]]` flips a coin once: Casual or Business. It prints
   nothing itself.
2. Each `[[outfit]]` after it gets that same answer.
3. So the top, bottoms, and shoes all come from the same style. No mismatch.

The words in `{Casual|Business}` must match your list names (you have
`Clothing/Tops/Casual` and `Clothing/Tops/Business`, etc., so it works).

Same trick for any pair that should match, like hair length:

```
[[len={Long hair|Short hair}]]__hair/style/[[len]]__
```

Tip: if you always want one style, fix it with `[[outfit=Business]]` (no
`{ }`) and every piece stays Business.

---

## 5. Save a scenario so you can reuse it

Once you have a prompt you like, save it as a named scenario. Then you only type
its short name to run it.

1. Open `templates.yaml` in `user_files\wildcards\` with any text editor
   (Notepad is fine).
2. Add a new line under `templates:`, indented, in this shape:

   ```yaml
   templates:
     my-look:
       [
         "[[outfit={Casual|Business}]]a woman, __clothing/tops/[[outfit]]__, __clothing/footwear/[[outfit]]__, __expression/facial__",
       ]
   ```

   - `my-look` is the name you choose.
   - The whole prompt goes inside `["` and `"]` on one line.

3. Save the file. No restart needed.
4. In the node's positive box, just type:

   ```
   __templates/my-look__
   ```

   The node loads that scenario and fills it in. You already have
   `professional`, `editorial-fashion`, `editorial-glamour`, and `everyday` set up
   the same way.

Why a separate file: your big word-list file (`Wildcard_Master.yaml`) stays clean,
and you edit your saved prompts in one small place.

---

## 6. If something looks wrong

- **A `__token__` shows up in the final prompt as plain text** (like
  `__clothing/hats__` literally): that list name does not exist in your files.
  Check the spelling, or that the list exists in `Wildcard_Master.yaml`.
- **A `[[word]]` shows up in the output**: you used a label you never set. Add the
  `[[word=...]]` line, or fix the spelling.
- **An outfit still mixes styles**: make sure every clothing piece uses the same
  `[[outfit]]` label, and that the list it points to does not itself contain the
  wrong style (e.g. dress shoes hiding in the Casual list).
- **Same prompt every time**: turn on _reroll_each_run_ on the node (it re-rolls
  randomly). With it off, the seed gives the same result on purpose.

---

## 7. The node's switches (quick reference)

- **positive / negative** — where you type your prompt.
- **reroll_each_run** — ON: new random roll every run. OFF: same roll from the
  seed.
- **seed** — the number that fixes a roll when reroll is OFF.
- **db_pipe** — optional incoming image, mask, and caption from Image Loader.

---

## For the techy stuff (optional)

- Word lists and scenarios load from every `.yaml` / `.yml` / `.txt` in
  `user_files/wildcards/`, re-read on every run (no restart to see edits).
- Engine code: `nodes/prompt/utils/wildcard_engine.py` (the resolver) and
  `nodes/prompt/__init__.py` (the ComfyUI node). Tests in `tests/`.
- A second safety net exists in the Wildcard Studio app: an Expand-tab "Check
  coherence" button that asks your local model to flag any contradictions a
  register lock cannot catch (scene/weather, body type, free `{a|b}` picks).
