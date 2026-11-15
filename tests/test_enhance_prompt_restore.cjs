// Synthetic prompt metadata only; no user prompt files or ComfyUI access.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('web/jsdirtybirds_prompt_enhance.js', 'utf8');
const legacy = 'Turn this idea into a full image-generation positive prompt.';
const options = [{file: '', name: 'Default', system: 'coded default system'},
  {file: 'inspiration.txt', name: 'Inspiration', system: 'custom system instructions'}];
const context = {promptOptions: [], promptFileWidget: {value: ''},
  instructionWidget: {value: legacy}, instructionArea: {}, promptName: {}, promptRow: {},
  fetchJSON: async () => ({prompts: options})};
vm.createContext(context);
vm.runInContext(source.slice(source.indexOf('      function promptLabel('),
  source.indexOf('      promptRow.addEventListener')), context);
(async () => {
  // Metadata arrives first. Saved widget values arrive onConfigure afterward.
  await context.loadPromptOptions();
  context.promptFileWidget.value = 'inspiration.txt';
  context.instructionWidget.value = legacy;
  context.syncPromptSelection();
  assert.equal(context.promptName.textContent, 'Inspiration');
  assert.equal(context.instructionArea.value, 'custom system instructions');
  // The other order also works: selection before metadata arrives.
  context.promptOptions = [];
  context.instructionWidget.value = legacy;
  context.syncPromptSelection();
  await context.loadPromptOptions();
  assert.equal(context.instructionArea.value, 'custom system instructions');
  context.instructionWidget.value = 'my saved edits';
  context.syncPromptSelection();
  await context.loadPromptOptions();
  assert.equal(context.instructionArea.value, 'my saved edits', 'do not overwrite saved custom instructions');
  context.promptFileWidget.value = 'Inspiration';
  context.instructionWidget.value = '';
  context.syncPromptSelection();
  assert.equal(context.instructionArea.value, 'custom system instructions', 'legacy name selection is supported');
  const restore = source.slice(source.indexOf('      node._dbEnhanceRestorePreferences = () =>'),
    source.indexOf('      loadPromptOptions();', source.indexOf('      node._dbEnhanceRestorePreferences = () =>')));
  assert.ok(restore.includes('syncPromptSelection();'), 'workflow restoration must resync instructions');
  console.log('PASS: selected system prompt displays after restore in either load order; saved edits preserved');
})().catch(error => {console.error(error); process.exitCode = 1;});
