const assert = require("assert");
const fs = require("fs");

const source = fs.readFileSync("web/jsdirtybirds_audition.js", "utf8");
assert(source.includes('nodeData.name !== "DirtyBirdsModelLineup"'));
assert(source.includes("setNativeWidgetShown(node, widget, index <= count)"));
assert(source.includes("widget.draw = shown ? widget._dbLineupDraw : () => {}"));
assert(source.includes("countWidget.callback"));
assert(source.includes("node.onConfigure"));
assert(!source.includes("addWidget("));
console.log("PASS: Model Lineup limits visible checkpoint rows without creating local controls.");
