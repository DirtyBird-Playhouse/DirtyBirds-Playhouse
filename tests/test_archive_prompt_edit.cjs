const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('web/jsdirtybirds_saveprompt.js', 'utf8');
const events = {};
const promptBox = {value: '', setAttribute() {}, addEventListener(name, fn) {events[name] = fn;}};
let save;
const requests = [];
const context = {node: {_dbSavePositive: 'resolved prompt'}, promptBox,
  posWidget: {value: 'legacy prompt'}, negWidget: null, promptDetails: {},
  app: {graph: {_nodes: [{type: 'DirtyBirdsPrompt', _dbResolvedPositive: 'upstream prompt'}]}},
  syncPanelH() {}, status: {dataset: {}}, fullPromptPath: () => 'synthetic.txt',
  savePromptBtn: {addEventListener(name, fn) {save = fn;}},
  async fetchJSON(url, options) {requests.push(JSON.parse(options.body)); return {ok: true};}
};
vm.createContext(context);
vm.runInContext(source.slice(source.indexOf('      promptBox.setAttribute'),
  source.indexOf('      const promptDetails')), context);
vm.runInContext(source.slice(source.indexOf('      node._dbSavePaint ='),
  source.indexOf('      node._dbSaveReveal =')), context);
vm.runInContext(source.slice(source.indexOf('      savePromptBtn.addEventListener'),
  source.indexOf('      saveRow.append')), context);
(async () => {
  context.node._dbSavePaint();
  assert.equal(promptBox.value, 'resolved prompt');
  promptBox.value = 'my edited prompt'; events.input();
  context.node._dbSavePaint();
  assert.equal(promptBox.value, 'my edited prompt', 'repaint preserves edits');
  await save();
  assert.equal(requests[0].positive, 'my edited prompt');
  assert.equal(requests[0].prompts_file, 'synthetic.txt');
  promptBox.value = ''; events.input(); context.node._dbSavePaint();
  await save();
  assert.equal(requests.length, 1, 'empty edit must not save stale or upstream text');
  assert.equal(context.status.textContent, 'Positive prompt is empty.');
  context.node._dbSavePositive = 'next run'; context.node._dbSavePaint();
  assert.equal(promptBox.value, 'next run');
  console.log('PASS: edited text is saved, repaint preserves edits, empty edits rejected, new runs replace editor');
})().catch(error => {console.error(error); process.exitCode = 1;});
