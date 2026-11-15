// Offline workflow-restore regression using the actual shared slider and
// Finish's control creation / synchronization functions. No image or server.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const shared = fs.readFileSync('web/db_shared.js', 'utf8');
const finish = fs.readFileSync('web/jsdirtybirds_finish.js', 'utf8');
const document = { createElement() { return {
  style: {}, children: [], listeners: {},
  append(...children) { this.children.push(...children); },
  addEventListener(type, callback) { this.listeners[type] = callback; },
}; } };
const makeSlider = new Function('document', shared.slice(
  shared.indexOf('export function makeSlider('), shared.indexOf('export function openImageViewer(')
).replace('export function', 'function') + '\nreturn makeSlider;')(document);
const helpers = finish.slice(finish.indexOf('      const sliderPaints = [];'),
  finish.indexOf('      const twoDp'));
const sync = finish.slice(finish.indexOf('      node._dbFinishSyncControls = () => {'),
  finish.indexOf('      requestAnimationFrame(() => node._dbFinishSyncControls());'));
const widgets = {
  sharpen: { value: 0 }, face_restore_strength: { value: 0 },
  upscale_model: { value: 'None' }, face_restore: { value: 'GFPGAN' },
};
const node = {};
const rows = new Function('makeSlider', 'node', 'widgets',
  'upscale', 'restore', 'paintScale', 'paintFidelity', 'syncWidth', helpers +
  `const rows = ['sharpen', 'face_restore_strength'].map(name =>
    slider(name, widgets[name], 0, 1, 0.05, v => v.toFixed(2)));\n` +
  sync + '\nreturn rows;')(
    makeSlider, node, widgets, { select: {} }, { select: {} }, () => {}, () => {}, () => {});
assert.equal(rows[1].children[2].textContent, '0.00');
widgets.face_restore_strength.value = 0.75;
widgets.sharpen.value = 0.15;
node._dbFinishSyncControls();
assert.equal(rows[1].children[1].value, '0.75');
assert.equal(rows[1].children[2].textContent, '0.75');
assert.equal(rows[0].children[2].textContent, '0.15');
// Moving Restore back to zero updates the actual widget used for execution.
rows[1].children[1].value = '0';
rows[1].children[1].listeners.input();
assert.equal(widgets.face_restore_strength.value, 0);
assert.equal(rows[1].children[2].textContent, '0.00');
const nodeType = { prototype: { onConfigure() { this.configured = true; } } };
new Function('nodeType', finish.slice(finish.indexOf('    const previousConfigure ='),
  finish.indexOf('    const onNodeCreated =')))(nodeType);
widgets.face_restore_strength.value = 0.5;
nodeType.prototype.onConfigure.call(node);
assert.equal(node.configured, true);
assert.equal(rows[1].children[2].textContent, '0.50');
// Include the actual hidden-widget serialization used for the queue payload.
const hideWidget = new Function(shared.slice(shared.indexOf('export function hideWidget('),
  shared.indexOf('// ── Section-title DOM widget')).replace('export function', 'function') +
  '\nreturn hideWidget;')();
widgets.face_restore_strength.name = 'face_restore_strength';
hideWidget({ widgets: [widgets.face_restore_strength] }, 'face_restore_strength');
const serialized = [];
for (const value of ['0.10', '0.70']) {
  rows[1].children[1].value = value;
  rows[1].children[1].listeners.input();
  serialized.push(widgets.face_restore_strength.serializeValue());
}
assert.deepEqual(serialized, [0.1, 0.7]);
console.log('PASS: restored workflow values repaint sliders, zero edits reach widgets, configure hook preserves lifecycle');
