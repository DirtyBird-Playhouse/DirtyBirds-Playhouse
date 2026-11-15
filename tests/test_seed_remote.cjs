// Offline only: run the remote and original seed handlers with synthetic nodes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

class Element {
  constructor() {
    this.children = []; this.textContent = ''; this.style = {};
    this.classList = { toggle() {} }; this.listeners = {};
  }
  append(...elements) { this.children.push(...elements); }
  addEventListener(name, handler) { this.listeners[name] = handler; }
  click() { if (!this.disabled) this.listeners.click?.(); }
}
const document = { createElement: () => new Element() };
const button = (text, handler) => {
  const result = new Element(); result.textContent = text;
  result.addEventListener('click', handler); return result;
};
let extension;
const context = {
  document, console, DB_COLOR: '', DB_BGCOLOR: '', ensureStylesheet() {},
  makeButton: button, makeSegment: () => new Element(),
  makeTwoColumn: () => new Element(), makeSectionLabel: () => new Element(),
  reserveHeight: n => n + 20,
  bindWidthSync(node, elements) { assert.equal(elements.length, 1); },
  app: { registerExtension(value) { extension = value; } },
};
vm.createContext(context);
vm.runInContext(fs.readFileSync('web/jsdirtybirds_seed.js', 'utf8')
  .replace(/^import[\s\S]*?;\s*$/gm, '').replace('export function', 'function'), context);

function target(kind, last) {
  const node = { comfyClass: kind, setDirtyCanvas() {}, widgets: [] };
  const seedWidget = { value: 123 }, rerollWidget = { value: false };
  let controls;
  if (kind === 'DirtyBirdsLoader') {
    node._dbLastSeed = last;
    const source = fs.readFileSync('web/jsdirtybirds.js', 'utf8');
    const block = source.slice(source.indexOf('  const fixedSeed = button('),
      source.indexOf('  seedSegment.append(fixedSeed, randomSeed, lastSeed);'));
    controls = new Function('button', 'widgets', 'node', 'newRandomSeed', 'setWidget', 'setSeedMode',
      block + '\nreturn [fixedSeed, randomSeed, lastSeed];')(
      button, { seed: seedWidget }, node, () => 456,
      (w, value) => { w.value = value; }, mode => { node.mode = mode; });
  } else {
    node._dbLastQueuedSeed = last;
    const source = fs.readFileSync('web/jsdirtybirds_prompt.js', 'utf8');
    const start = source.indexOf('      function randomSeedValue()');
    const modes = source.slice(start, source.indexOf('      // ── "Load Wildcards"', start));
    const uiStart = source.indexOf('      const seedRow = document.createElement');
    const ui = source.slice(uiStart, source.indexOf('      paintSeedMode = () => {', uiStart));
    controls = new Function('document', 'node', 'seedWidget', 'rerollWidget',
      'let paintSeedMode = () => {};\n' + modes + ui +
      '\nreturn [seedNewFixed, seedRandom, seedLast];')(
      document, node, seedWidget, rerollWidget);
  }
  node.widgets.push({ element: { querySelectorAll(selector) {
    assert.equal(selector, kind === 'DirtyBirdsLoader'
      ? '.db-generation-seed-row .db-generation-segment-btn'
      : '.db-prompt-seed-row .db-seg-opt');
    return controls;
  } } });
  return { node, seedWidget, rerollWidget };
}
const loader = target('DirtyBirdsLoader', 789);
const prompt = target('DirtyBirdsPrompt', 987);
const unrelated = { comfyClass: 'Other', widgets: [] };
const graph = { _nodes: [loader.node, prompt.node, unrelated] };
context.graph = graph;
const send = action => JSON.parse(JSON.stringify(vm.runInContext(
  `sendSeedAction(graph, ${JSON.stringify(action)})`, context)));
assert.deepEqual(send('Random'), { applied: 2, unavailable: 0 });
assert.equal(loader.node.mode, 'random');
assert.equal(prompt.rerollWidget.value, true);
assert.deepEqual(send('Last'), { applied: 2, unavailable: 0 });
assert.equal(loader.seedWidget.value, 789);
assert.equal(prompt.seedWidget.value, 987);
assert.equal(loader.node.mode, 'fixed');
assert.equal(prompt.rerollWidget.value, false);
send('Fixed');
assert.equal(loader.seedWidget.value, 456);
assert.notEqual(prompt.seedWidget.value, 987);
assert.equal(prompt.rerollWidget.value, false);
delete loader.node._dbLastSeed;
delete prompt.node._dbLastQueuedSeed;
assert.deepEqual(send('Last'), { applied: 0, unavailable: 2 });
graph._nodes.push(target('DirtyBirdsLoader', 111).node);
assert.equal(send('Random').applied, 3);
assert.deepEqual(send('invalid'), { applied: 0, unavailable: 0 });
graph._nodes = [{ comfyClass: 'DirtyBirdsPrompt', widgets: [] }];
assert.deepEqual(send('Fixed'), { applied: 0, unavailable: 1 });
graph._nodes = [];
assert.deepEqual(send('Random'), { applied: 0, unavailable: 0 });

// Registration and actual remote buttons: each click looks up the current graph.
function Remote() {}
extension.beforeRegisterNodeDef(Remote, { name: 'DirtyBirdsSeed' });
const remote = new Remote();
remote.graph = { _nodes: [loader.node, prompt.node] };
remote.addDOMWidget = (name, type, panel) => { remote.panel = panel; };
remote.onNodeCreated();
const [columns] = remote.panel.children.slice(1);
const [segment, status] = columns.children;
segment.children[1].click();
assert.equal(status.textContent, 'Random: 2 updated, 0 skipped.');
remote.graph = { _nodes: [] };
segment.children[0].click();
assert.equal(status.textContent, 'No Generation Setup or Prompt Builder in this graph.');
console.log('PASS: original Fixed/Random/Last handlers, independent history, missing nodes, multiple targets, remote UI');
