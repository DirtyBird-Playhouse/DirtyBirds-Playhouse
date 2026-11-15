// Actual popup-picker lifecycle, synthetic messages only. No server or DOM.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('web/jsdirtybirds_sampler.js', 'utf8');
let listener, popup, closed = 0, responseOK = true;
const replies = [];
const livePreview = { untouched: true };
const node = { imgs: livePreview };
const context = {
  node, URLSearchParams, console,
  api: {
    addEventListener(name, callback) { listener = callback; },
    async fetchApi(route, options) {
      replies.push(JSON.parse(options.body));
      return { ok: responseOK, status: responseOK ? 200 : 409, json: async () => ({ ok: true }) };
    }
  },
  app: { graph: { getNodeById: id => id === 74 ? node : null } },
  openPickerModal(options) {
    popup = { options, status: '', countdown: '' };
    return { close() { closed++; }, setStatus(t) { popup.status = t; },
      setCountdown(t) { popup.countdown = t; } };
  }
};
vm.createContext(context);
vm.runInContext(source.slice(source.indexOf('const PICK_EVENT'), source.indexOf('app.registerExtension')), context);
vm.runInContext(source.slice(source.indexOf('      node._dbSel = new Set();'), source.indexOf('      // ── width sync')), context);
const flush = () => new Promise(resolve => setImmediate(resolve));
(async () => {
  for (let cycle = 0; cycle < 4; cycle++) {
    const token = `synthetic-${cycle}`;
    listener({ detail: { token, node_id: 74, images: [{ filename: 'synthetic.png' }] } });
    assert.equal(node._dbActivePick, true);
    assert.equal(node._dbImages.length, 1);
    listener({ detail: { token, tick: 61 } });
    assert.equal(popup.countdown, '1:01');
    assert.equal(replies.length, cycle);
    if (cycle === 3) popup.options.onCancel();
    else {
      if (cycle !== 0) popup.options.selection.add(0);
      popup.options.onSend();
    }
    await flush();
    assert.deepEqual(replies.at(-1).selection, cycle === 3 || cycle === 0 ? [] : [0]);
    assert.equal(node._dbActivePick, false);
    assert.equal(node._dbImages.length, 0);
    assert.equal(node.imgs, livePreview, 'live preview must remain owned by ComfyUI');
  }
  listener({ detail: { token: 'timeout', node_id: 74, images: [{ filename: 'synthetic.png' }] } });
  listener({ detail: { token: 'timeout', timeout: true } });
  assert.equal(node._dbActivePick, false);
  assert.equal(closed, 5);
  const hook = source.slice(source.indexOf('    const onExecuted ='), source.indexOf('    const onNodeCreated ='));
  let coreCalls = 0;
  const nodeType = { prototype: { onExecuted() { coreCalls++; } } };
  new Function('nodeType', hook)(nodeType);
  nodeType.prototype.onExecuted.call(node, { db_sampler_done: [true] });
  assert.equal(coreCalls, 1);
  assert.equal(node.imgs, livePreview);
  assert.equal(source.includes('db_payoff_imgs'), false);
  console.log('PASS: repeated modal picks, send/cancel, countdown, timeout, completion, live preview ownership');
})().catch(error => { console.error(error); process.exitCode = 1; });
