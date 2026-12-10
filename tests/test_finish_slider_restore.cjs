const assert = require("node:assert/strict");
const fs = require("node:fs");
const shared = fs.readFileSync("web/db_shared.js", "utf8");
const finish = fs.readFileSync("web/jsdirtybirds_finish.js", "utf8");

const document = { createElement() {
  return {
    style: {}, children: [], listeners: {},
    append(...children) { this.children.push(...children); },
    addEventListener(type, callback) { this.listeners[type] = callback; },
  };
} };
const makeSlider = new Function("document", shared.slice(
  shared.indexOf("export function makeSlider("), shared.indexOf("export function openImageViewer("),
).replace("export function", "function") + "\nreturn makeSlider;")(document);

const numberHelper = finish.match(/export function normalizeFinishNumber[\s\S]*?\r?\n}/)[0]
  .replace("export ", "");
const numericSetup = finish.slice(finish.indexOf("      const numericWidgets = [];"),
  finish.indexOf("      const paints = [];"));
const changed = finish.slice(finish.indexOf("      function changed("),
  finish.indexOf("      function selectField("));
const slider = finish.slice(finish.indexOf(": makeSlider(") + 2,
  finish.indexOf("          const field = row.row"));
const sync = finish.slice(finish.indexOf("      node._dbFinishSyncControls = () => {"),
  finish.lastIndexOf("      node._dbFinishSyncControls();"));
const configure = finish.slice(finish.indexOf("    const previousConfigure ="),
  finish.indexOf("    const onNodeCreated ="));
const nodeType = { prototype: { onConfigure() { this.configured = true; } } };
new Function("nodeType", configure)(nodeType);

const widgets = { sharpen: { value: 0 }, face_restore_strength: { value: 0 } };
const options = { default: 0.75, min: 0, max: 1, step: 0.05 };
const inputs = { sharpen: ["FLOAT", options], face_restore_strength: ["FLOAT", options] };
const node = {};
const rows = new Function("makeSlider", "node", "inputs", "widgets", "syncWidth", [
  numberHelper, numericSetup, changed,
  "const paints = [];",
  "const rows = Object.entries(widgets).map(([label, widget]) => {",
  "  const [type, options] = inputs[label];",
  "  const row = " + slider,
  "  paints.push(row.paint);",
  "  return row.row;",
  "});",
  sync,
  "return rows;",
].join("\n"))(makeSlider, node, inputs, widgets, () => {});

assert.equal(rows[1].children[2].textContent, "0.00");
widgets.face_restore_strength.value = 0.75;
widgets.sharpen.value = 0.15;
nodeType.prototype.onConfigure.call(node);
assert.equal(node.configured, true);
assert.equal(rows[1].children[1].value, "0.75");
assert.equal(rows[1].children[2].textContent, "0.75");
assert.equal(rows[0].children[2].textContent, "0.15");

for (const [input, value] of [["0", 0], ["0.10", 0.1], ["0.70", 0.7]]) {
  rows[1].children[1].value = input;
  rows[1].children[1].listeners.input();
  assert.equal(widgets.face_restore_strength.value, value);
  assert.equal(widgets.face_restore_strength.serializeValue(), value);
  assert.equal(rows[1].children[2].textContent, value.toFixed(2));
}
console.log("PASS: restored workflow values repaint Finish sliders and edits serialize");
