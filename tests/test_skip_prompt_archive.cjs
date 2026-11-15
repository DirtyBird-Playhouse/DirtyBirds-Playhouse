// Real picker event/click handlers with a synthetic connected graph.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('web/jsdirtybirds_sampler.js', 'utf8');
let listener, picker, accepted = true, displayed = '', revealed = 0;
const sampler = { id: 1, type: 'DirtyBirdsSampler', outputs: [
  { type: 'PIPE_LINE', links: [1] }, { type: 'IMAGE', links: [3] }], _dbSel: new Set() };
const finish = { id: 2, outputs: [{ type: 'PIPE_LINE', links: [2] }] };
const archive = { id: 3, type: 'DirtyBirdsSavePrompt',
  _dbSavePaint() { displayed = this._dbSavePositive; },
  _dbSaveReveal() { revealed++; } };
const unrelated = { id: 4, type: 'DirtyBirdsSavePrompt' };
const nodes = [sampler, finish, archive, unrelated];
const graph = { links: {1: {target_id: 2}, 2: {target_id: 3}, 3: {target_id: 4}},
  getNodeById: id => nodes.find(n => n.id === Number(id)) };
const context = { console, URLSearchParams, app: {graph}, api: {
  addEventListener(name, callback) { listener = callback; },
  async fetchApi() { return {ok: accepted, status: 409, json: async () => ({ok: true})}; }
}, openPickerModal(options) { picker = options; return {close() {}, setStatus() {}}; } };
vm.createContext(context);
vm.runInContext(source.slice(source.indexOf('const PICK_EVENT'), source.indexOf('app.registerExtension')), context);
sampler._dbStartPick = () => vm.runInContext('openPickerPopup()', context);
async function skip(text) {
  listener({detail: {node_id: 1, token: 'synthetic', images: [{}],
    db_prompts_md: [text, 'negative prompt']}});
  assert.equal(picker.cancelLabel, 'Skip images');
  picker.onCancel();
  await new Promise(resolve => setImmediate(resolve));
}
(async () => {
  await skip('resolved wildcard prompt');
  assert.equal(displayed, 'resolved wildcard prompt');
  assert.equal(archive._dbSaveNegative, 'negative prompt');
  assert.equal(revealed, 1);
  assert.equal(unrelated._dbSavePositive, undefined, 'do not follow image wires');
  await skip('next run');
  assert.equal(displayed, 'next run', 'replace prior run text');
  accepted = false;
  await skip('rejected reply');
  assert.equal(displayed, 'next run', 'failed replies must not publish a prompt');
  console.log('PASS: Skip images reveals resolved prompt in connected Archive; repeated runs and rejected replies');
})().catch(error => { console.error(error); process.exitCode = 1; });
