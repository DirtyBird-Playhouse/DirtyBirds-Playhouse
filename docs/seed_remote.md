# Seed Remote

Add **DirtyBirds → Seed Remote — DirtyBirds** to the workflow. It needs no wires.
Its buttons operate every Generation Setup and Prompt Builder in the same graph:

- **Fixed** clicks each node's existing Fixed action, creating a new fixed seed in each.
- **Random** clicks each node's existing Random action.
- **Last** clicks each node's existing Last action, recalling that node's own last-used seed. Nodes without a last-used seed are skipped.

To keep the seeds from a completed run, click Last. To choose fresh seeds and
hold them for repeated runs, click Fixed.

The remote reports how many nodes were updated or unavailable. It does not
make the two numerical seeds identical, change queue behavior, or override later
manual changes. It only sends actions when clicked. Removing the remote leaves
the existing nodes working normally. Multiple remotes are safe because they
have no automatic synchronization or stored mode.

Targets must be in the remote's own graph; it does not traverse subgraphs.
After installing the new files, restart ComfyUI and refresh the browser yourself
to load the new node and frontend extension.

Verification: `node tests/test_seed_remote.cjs` exercises the existing handlers
with synthetic nodes, without connecting to ComfyUI. Live UI validation has not
been performed.
