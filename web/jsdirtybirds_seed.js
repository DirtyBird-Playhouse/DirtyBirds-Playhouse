/** A wireless remote: invoke existing seed buttons, preserving their behavior. */
import { app } from "../../../scripts/app.js";
import {
  DB_COLOR, DB_BGCOLOR, ensureStylesheet, makeButton, makeSegment,
  makeTwoColumn, makeSectionLabel, reserveHeight, bindWidthSync,
} from "./db_shared.js";

ensureStylesheet();

const TARGETS = {
  DirtyBirdsLoader: ".db-generation-seed-row .db-generation-segment-btn",
  DirtyBirdsPrompt: ".db-prompt-seed-row .db-seg-opt",
};

// Deliberately use the original click handlers rather than duplicating seed
// resolution, changing widgets, wrapping execution, or changing queue behavior.
export function sendSeedAction(graph, action) {
  if (!["Fixed", "Random", "Last"].includes(action)) return { applied: 0, unavailable: 0 };
  let applied = 0;
  let unavailable = 0;
  for (const node of graph?._nodes || []) {
    const selector = TARGETS[node.comfyClass];
    if (!selector) continue;
    let control;
    for (const widget of node.widgets || []) {
      control = Array.from(widget.element?.querySelectorAll?.(selector) || [])
        .find((element) => element.textContent.trim() === action);
      if (control) break;
    }
    const hasLast = node.comfyClass === "DirtyBirdsLoader"
      ? node._dbLastSeed != null : Number.isFinite(node._dbLastQueuedSeed);
    if (!control || control.disabled || (action === "Last" && !hasLast)) {
      unavailable++;
      continue;
    }
    control.click();
    node.setDirtyCanvas?.(true, true);
    applied++;
  }
  return { applied, unavailable };
}

app.registerExtension({
  name: "DirtyBirds.SeedRemote",
  beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "DirtyBirdsSeed") return;
    const original = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const result = original?.apply(this, arguments);
      this.color = DB_COLOR;
      this.bgcolor = DB_BGCOLOR;
      const panel = document.createElement("div");
      panel.className = "db-seed-remote-panel db-control-surface";
      panel.append(makeSectionLabel("Wireless Seed Remote"));
      const columns = makeTwoColumn();
      const segment = makeSegment();
      const status = document.createElement("span");
      status.className = "db-slider-label";
      status.textContent = "Controls both node types in this graph.";
      for (const action of ["Fixed", "Random", "Last"]) {
        const button = makeButton(action, () => {
          const { applied, unavailable } = sendSeedAction(this.graph, action);
          status.textContent = !applied && !unavailable
            ? "No Generation Setup or Prompt Builder in this graph."
            : `${action}: ${applied} updated, ${unavailable} skipped.`;
          status.title = action === "Last" && unavailable
            ? "Last requires each node to have completed a run in this session. Nodes without seed controls are also skipped."
            : "Nodes whose seed controls are unavailable are skipped.";
        }, "db-seg-opt");
        button.title = {
          Fixed: "Create a new fixed seed in each node using its existing Fixed action.",
          Random: "Enable each node's existing random seed mode.",
          Last: "Recall each node's own last used seed. Nodes without a last seed are skipped.",
        }[action];
        segment.append(button);
      }
      columns.append(segment, status);
      panel.append(columns);
      this.addDOMWidget("db_seed_remote", "custom", panel, {
        serialize: false,
        getMinHeight: () => reserveHeight(120),
        computeSize: () => [0, reserveHeight(120)],
      });
      bindWidthSync(this, [panel]);
      return result;
    };
  },
});
