# DirtyBirds Playhouse

A ComfyUI node pack with tools for prompt building, image and video workflows,
generation setup, sampling, and saving results.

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

## Help

- [Finish controls and Cycler comparisons](docs/finish-and-cycler.md)
- [Prompt Builder guide](instructions.md)
- [Quick reference](docs/QUICK_REFERENCE.md)
- [Wildcard syntax reference](docs/learnings/wildcard-engine.md)
- [Documentation index](docs/INDEX.md)
