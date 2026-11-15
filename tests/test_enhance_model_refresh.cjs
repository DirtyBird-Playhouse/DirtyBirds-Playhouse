// Model discovery UI only. No ComfyUI or model server is accessed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('web/jsdirtybirds_prompt_enhance.js', 'utf8');
function element() {
  return {options: [], listeners: {}, setAttribute() {},
    append(option) {this.options.push(option);}, replaceChildren() {this.options = [];},
    addEventListener(name, handler) {this.listeners[name] = handler;}};
}
let gateway = 'DirtyBirds Local LM';
const pending = [];
const context = {makeSelect: element, makeButton: element,
  document: {createElement: element}, modelWidget: {value: 'chosen-model'},
  node: {setDirtyCanvas() {}}, selectedGateway: () => gateway,
  GATEWAYS: {'LM Studio': 'studio', 'DirtyBirds Local LM': 'local'},
  fetchJSON: url => new Promise(resolve => pending.push({url, resolve})),
  paintPower() {}, isEnabled: () => true};
vm.createContext(context);
vm.runInContext(source.slice(source.indexOf('      const modelSelect ='),
  source.indexOf('      const tempRow =')) +
  '\nglobalThis.ui = {loadModelOptions, modelSelect, refreshModelsBtn};', context);
(async () => {
  let load = context.ui.loadModelOptions();
  pending.shift().resolve({models: [], error: 'WinError 10061'});
  await load;
  assert.match(context.ui.modelSelect.options[0].textContent, /Refresh models/);
  assert.doesNotMatch(context.ui.modelSelect.options[0].textContent, /WinError/);
  assert.equal(context.modelWidget.value, 'chosen-model', 'failed refresh preserves selection');
  context.ui.refreshModelsBtn.listeners.click();
  pending.shift().resolve({models: ['chosen-model', 'other-model']});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(context.ui.modelSelect.value, 'chosen-model');
  // A workflow restores a different gateway while the first request is pending.
  gateway = 'LM Studio';
  load = context.ui.loadModelOptions();
  gateway = 'DirtyBirds Local LM';
  pending.shift().resolve({models: [], error: 'old host error'});
  await new Promise(resolve => setImmediate(resolve));
  assert.match(pending[0].url, /endpoint=local/);
  pending.shift().resolve({models: ['local-model']});
  await load;
  assert.equal(context.ui.modelSelect.value, 'local-model');
  console.log('PASS: failed discovery recovers on Refresh models; restored gateway rejects stale response');
})().catch(error => {console.error(error); process.exitCode = 1;});
