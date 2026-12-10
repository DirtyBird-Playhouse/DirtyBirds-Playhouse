const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const frontend = fs.readFileSync(path.join(__dirname, "../web/jsdirtybirds_finish.js"), "utf8");
const source = frontend
  .replace(/\r/g, "")
  .replace(/^import [\s\S]*?;\n/gm, "")
  .replace(/^export /gm, "");
const { migrateFinishWidgets: migrate, normalizeFinishNumber: normalize } = vm.runInNewContext(
  source + "\n({ migrateFinishWidgets, normalizeFinishNumber })", {
  app: { registerExtension() {} },
  ensureStylesheet() {},
});

const names = [
  "clarity_enabled", "deconvolution_enabled", "face_restore_enabled",
  "face_restore", "codeformer_fidelity", "face_restore_strength",
  "sharpen_enabled", "sharpen",
];
const defaults = [true, true, true, "GFPGAN", 0.5, 0.75, true, 0.15];

assert.deepEqual(Array.from(migrate(
  ["Fast 4x", "CodeFormer", 0.45, 0.6, 2, 0.2], names, defaults,
)), [true, true, true, "CodeFormer", 0.45, 0.2, true, 0.6]);

assert.deepEqual(Array.from(migrate(
  ["None", "Off", 0, 0], names, defaults,
)), [true, true, true, "GFPGAN", 0, 0.75, true, 0]);

const current = [false, true, false, "GFPGAN", 0.3, 0.4, false, 0];
assert.equal(migrate(current, names, defaults), current);

const clarityOffset = { min: 1, max: 5, default: 2 };
assert.equal(normalize(0.5, "FLOAT", clarityOffset), 2);
assert.equal(normalize(7, "FLOAT", clarityOffset), 2);
assert.equal(normalize("3.25", "FLOAT", clarityOffset), 3.25);
assert.equal(normalize(1, "FLOAT", clarityOffset), 1);
const clarityRadius = { min: 0, max: 4, default: 3 };
assert.equal(normalize(0, "INT", clarityRadius), 0);
assert.equal(normalize("", "INT", clarityRadius), 3);
assert.equal(normalize(1.5, "INT", clarityRadius), 3);

const schemaNames = ["clarity_enabled", "ClarityRadius", "ClarityOffset", "ClarityStrength",
  "ClarityBlendMode", "face_restore", "codeformer_fidelity", "sharpen", "face_restore_strength"];
const schemaDefaults = [true, 3, 2, 0.4, "Vivid Light", "GFPGAN", 0.5, 0.15, 0.75];
// Older nodes can append values for their panel after the six controls.
// The old fidelity at index two must never land in ClarityOffset.
const legacyWithPanel = ["None", "Off", 0.5, 0.15, 1, 0.75, null];
assert.deepEqual(Array.from(migrate(legacyWithPanel, schemaNames, schemaDefaults)), schemaDefaults);
assert.equal(migrate(undefined, schemaNames, schemaDefaults), undefined);
