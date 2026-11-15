/** Keep Model Lineup compact while preserving all saved checkpoint slots. */
import { app } from "../../../scripts/app.js";
import { DB_BGCOLOR, DB_COLOR, ensureStylesheet } from "./db_shared.js";

ensureStylesheet();

function installLineupVisibility(node) {
  const countWidget = node.widgets?.find((widget) => widget.name === "checkpoint_count");
  if (!countWidget) return;

  const sync = () => {
    const count = Math.min(6, Math.max(1, Number.parseInt(countWidget.value, 10) || 1));
    for (let index = 1; index <= 6; index += 1) {
      const widget = node.widgets?.find((item) => item.name === `checkpoint_${index}`);
      setNativeWidgetShown(node, widget, index <= count);
    }
    // Native widget layouts calculate their height from the currently shown
    // rows. Resize after that calculation; do not do this from a draw hook.
    requestAnimationFrame(() => {
      const required = node.computeSize?.();
      if (!required) return;
      node.setSize?.([Math.max(node.size?.[0] || 0, required[0]), required[1]]);
    });
  };

  const originalCallback = countWidget.callback;
  countWidget.callback = function (...args) {
    const result = originalCallback?.apply(this, args);
    sync();
    return result;
  };

  const originalConfigure = node.onConfigure;
  node.onConfigure = function (...args) {
    const result = originalConfigure?.apply(this, args);
    requestAnimationFrame(sync);
    return result;
  };
  sync();
}

// Checkpoint rows are native canvas widgets, not DOM widgets. Nodes 2.0 may
// continue to paint a row whose `type` alone is set to hidden, so preserve and
// suppress its draw/hit-test functions as well as its layout footprint.
function setNativeWidgetShown(node, widget, shown) {
  if (!widget) return;
  if (!widget._dbLineupCaptured) {
    widget._dbLineupCaptured = true;
    widget._dbLineupType = widget.type;
    widget._dbLineupDraw = widget.draw;
    widget._dbLineupMouse = widget.mouse;
    widget._dbLineupComputeSize = widget.computeSize;
    widget._dbLineupMinHeight = widget.getMinHeight;
  }
  widget.type = shown ? widget._dbLineupType : "hidden";
  widget.hidden = !shown;
  widget.draw = shown ? widget._dbLineupDraw : () => {};
  widget.mouse = shown ? widget._dbLineupMouse : () => false;
  widget.computeSize = shown ? widget._dbLineupComputeSize : () => [0, -4];
  widget.getMinHeight = shown ? widget._dbLineupMinHeight : () => -4;
  widget.computedHeight = shown ? undefined : 0;
  node.setDirtyCanvas?.(true, true);
}

app.registerExtension({
  name: "DirtyBirds.ModelLineup",
  beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "DirtyBirdsModelLineup") return;
    const originalCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const result = originalCreated?.apply(this, arguments);
      this.color = DB_COLOR;
      this.bgcolor = DB_BGCOLOR;
      installLineupVisibility(this);
      return result;
    };
  },
});
