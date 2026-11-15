# Wildcard Engine

`nodes/prompt/utils/wildcard_engine.py` expands wildcards and processes `[[variable]]`
declarations with roll-scoped register-lock.

## Register-lock syntax

- `[[reg=value]]` - declare/assign a register for the current roll scope.
- `[[reg]]` - read the locked register value.
- Declarations are processed anywhere they appear, including inside templates
  pulled in via the scenario-template-file pattern.
- The lock is scoped per roll, so repeated reads within a roll return the same
  resolved value.

## Join optional categories without blank commas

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

## Notes

- Scenario-template files can be pulled in and still have their `[[variable]]`
  declarations processed.
- For the test run command and module split details, see memory
  `[[wildcard-engine-variables]]`.
- `instructions.md` is the plain-language user guide for this engine; keep it in
  sync when syntax changes.
