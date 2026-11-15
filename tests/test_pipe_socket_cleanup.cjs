// Offline lifecycle regression for ComfyUI_frontend litegraphService.ts.
// ComfyNode.configure overlays outputs by INDEX before calling onConfigure.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const shared = fs.readFileSync('web/db_shared.js', 'utf8');
const start = shared.indexOf('export function migratePipeWorkflow(');
const end = shared.indexOf('// ── Stylesheet', start);
const { installPipeSocketMigration } = new Function(
  shared.slice(start, end).replaceAll('export function', 'function') +
  '\nreturn { installPipeSocketMigration };')();
const definitions = JSON.parse(fs.readFileSync('tests/fixtures/refactor_baseline/public_api.json', 'utf8')).nodes;
function coreClass(type) {
  const def = definitions[type];
  return class Node {
    constructor() {
      this.type = this.comfyClass = type;
      this.inputs = [{ name: type === 'DirtyBirdsSampler' || type === 'DirtyBirdsSavePrompt' ? 'pipe' : 'db_pipe', type: 'PIPE_LINE' }];
      this.outputs = def.return_names.map((name, index) => ({ name, type: def.return_types[index] }));
    }
    configure(data) {
      this.receivedBeforeCoreMerge = structuredClone(data);
      const defined = this.outputs;
      const saved = data.outputs || [];
      data.outputs = Array.from({ length: Math.max(defined.length, saved.length) }, (_, i) => {
        if (!defined[i]) return saved[i];
        if (!saved[i]) return { ...defined[i] };
        const result = { ...saved[i] };
        for (const key of ['name', 'type', 'shape', 'localized_name']) {
          if (key in defined[i]) result[key] = defined[i][key];
        }
        return result;
      });
      this.inputs = structuredClone(data.inputs || this.inputs);
      this.outputs = structuredClone(data.outputs);
      this.widgets_values = data.widgets_values;
      this.onConfigure?.(data);
      return 'core-configured';
    }
  };
}
const oldScript = {
  type: 'DirtyBirdsPrompt', id: 2,
  inputs: [{ name: 'db_pipe', link: 1 }],
  outputs: [
    { name: 'positive', type: 'STRING', links: [] },
    { name: 'negative', type: 'STRING', links: [] },
    { name: 'db_pipe', type: 'PIPE_LINE', links: [102] }
  ],
  widgets_values: ['keep my prompt', 'keep my negative', 4242]
};
// Saved data has ONE pipe. The old AFTER-restore cleanup creates TWO.
const Broken = coreClass('DirtyBirdsPrompt');
Broken.prototype.onConfigure = function () {
  this.outputs = this.outputs.filter(slot => !['positive', 'negative'].includes(slot.name));
};
const broken = new Broken();
broken.configure(structuredClone(oldScript));
assert.deepEqual(broken.outputs.map(slot => slot.name), ['db_pipe', 'db_pipe']);
const Fixed = coreClass('DirtyBirdsPrompt');
let onConfigured = 0;
Fixed.prototype.onConfigure = function () { onConfigured++; };
installPipeSocketMigration(Fixed);
const restored = new Fixed();
assert.equal(restored.configure(structuredClone(oldScript)), 'core-configured');
assert.deepEqual(restored.receivedBeforeCoreMerge.outputs.map(slot => slot.name), ['db_pipe']);
assert.deepEqual(restored.outputs.map(slot => slot.name), ['db_pipe']);
assert.deepEqual(restored.outputs[0].links, [102]);
assert.deepEqual(restored.widgets_values, oldScript.widgets_values);
assert.equal(onConfigured, 1);
const once = JSON.stringify(restored.outputs);
restored.configure({ type: restored.type, outputs: structuredClone(restored.outputs) });
assert.equal(JSON.stringify(restored.outputs), once);
assert.equal(new Fixed().outputs.length, 1, 'fresh node needs no deduplication');
for (const [type, names] of [
  ['DirtyBirdsLoadImage', ['image', 'mask', 'caption', 'db_pipe']],
  ['DirtyBirdsSampler', ['pipe', 'latent', 'image']],
  ['DirtyBirdsFinish', ['db_pipe', 'image']],
  ['DirtyBirdsInpaint', ['db_pipe', 'image', 'latent']],
  ['DirtyBirdsLoader', ['db_pipe']],
  ['DirtyBirdsSavePrompt', []],
]) {
  const Type = coreClass(type);
  installPipeSocketMigration(Type);
  const node = new Type();
  node.configure({ type, outputs: names.map(name => ({ name, type: name.includes('pipe') ? 'PIPE_LINE' : 'IMAGE' })) });
  assert.deepEqual(node.outputs.map(slot => slot.name), definitions[type].return_names);
  if (definitions[type].return_names.length === 1) {
    const name = definitions[type].return_names[0];
    const damaged = new Type();
    damaged.configure({ type, outputs: [
      { name, type: 'PIPE_LINE', links: [10] },
      { name, type: 'PIPE_LINE', links: [11] },
    ] });
    assert.deepEqual(damaged.outputs.map(slot => slot.name), [name], type);
    assert.deepEqual(damaged.outputs[0].links, [10, 11], 'both consumers survive');
  }
}
const surface = fs.readFileSync('web/jsdirtybirds_surface.js', 'utf8');
assert.ok(surface.includes('installPipeSocketMigration(nodeType)'));
for (const module of ['prompt', 'image', 'sampler', 'finish', 'inpaint', 'saveprompt']) {
  const js = fs.readFileSync(`web/jsdirtybirds_${module}.js`, 'utf8');
  assert.equal(js.includes('installPipeSocketCleanup'), false);
  assert.equal(js.includes('removeOutput'), false);
}
console.log('PASS: reproduced duplicate creation at core merge; pre-merge fix covers fresh/saved nodes, repeat restores, links, prompts, and pipeline classes');
