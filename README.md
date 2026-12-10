# DirtyBirds Playhouse

A ComfyUI node pack with tools for prompt building, image and video workflows,
generation setup, sampling, and saving results.

## Install from Git

From the ComfyUI installation's root, clone the repo:

```sh
git clone https://github.com/DirtyBird-Playhouse/DirtyBirds-Playhouse.git custom_nodes/DirtyBirds-Playhouse
```

On Windows, open `Setup_DirtyBirds.bat` in the cloned folder. Choose the Python
executable ComfyUI runs, install the dependencies, and optionally browse for user
folders. Portable and Easy Install use the bundled `python_embeded` interpreter.

For a manual dependency install, run the following with ComfyUI's Python from
the ComfyUI root:

```sh
python -m pip install -r custom_nodes/DirtyBirds-Playhouse/requirements.txt
```

Restart ComfyUI after installation. Model weights are separate.

## Prompt Builder

Build varied prompts with named wildcards, weighted choices, and roll-scoped
variables that keep related selections consistent.

**Optional-category joins:** `[[join:__category/one__|__category/two__]]` expands
categories in order and joins only nonempty results with `, `. This prevents
blank commas in combined Full entries while keeping individual categories
punctuation-free. Existing templates retain their current punctuation behavior.

See the [plain-language Prompt Builder guide](instructions.md#3a-join-optional-categories-without-blank-commas)
for a copyable Composition Full example, empty-result behavior, and compatibility
notes. The join instruction is specific to the DirtyBirds Playhouse processor;
Wildcard Studio's current preview has not been updated for it.

## User folders

A fresh install keeps its user data in `user_files/` inside the node pack.

| Path | Used by |
| --- | --- |
| `user_files/wildcards/` | The Script: wildcard `.yaml`, `.yml`, and `.txt` files |
| `user_files/prompts/My_Prompts.txt` | The Archive: default saved prompts file |
| `user_files/Prompt Enhance/` | Script Doctor: system prompt `.md` and `.txt` files |

Open ComfyUI on localhost and go to **Settings → DirtyBirds → User Folders**
to browse for alternate folders or reset each one individually. Existing
workflows can still set a specific prompt file in The Archive.

The wildcard folder and saved prompts file are created when used. Create
`user_files/Prompt Enhance/` to add your own system prompt files.

## Help

- [Finish controls and Cycler comparisons](docs/finish-and-cycler.md)
- [Prompt Builder guide](instructions.md)
- [Quick reference](docs/QUICK_REFERENCE.md)
- [Wildcard syntax reference](docs/learnings/wildcard-engine.md)
- [Documentation index](docs/INDEX.md)
