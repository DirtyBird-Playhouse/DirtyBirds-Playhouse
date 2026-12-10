// Synthetic DOM only: image arrival must not touch canvas or node geometry.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('web/db_shared.js', 'utf8');
const start = source.indexOf('export function makeLivePreview');
const end = source.indexOf('// ── Preview image URLs', start);
const elements = [];
const context = {
  document: { createElement(tag) {
    const el = { tag, append() {}, removeAttribute(key) { delete this[key]; } };
    elements.push(el);
    return el;
  } },
};
vm.createContext(context);
vm.runInContext(source.slice(start, end).replace('export ', '') + '\nthis.preview = makeLivePreview();', context);
const { preview } = context;
const image = elements.find(el => el.tag === 'img');
preview.update('first');
assert.equal(image.src, 'data:image/jpeg;base64,first');
preview.update('second');
preview.update('latest');
assert.equal(image.src, 'data:image/jpeg;base64,first');
image.onload();
assert.equal(image.src, 'data:image/jpeg;base64,latest');
image.onerror();
preview.update('after-error');
assert.equal(image.src, 'data:image/jpeg;base64,after-error');
preview.dispose();
preview.update('removed');
assert.equal(image.src, undefined);
assert.equal(image.onload, null);

const sampler = fs.readFileSync('web/jsdirtybirds_sampler.js', 'utf8');
let handler;
let routed;
const node = { type: 'DirtyBirdsSampler', _dbLivePreview: { update(value) { routed = value; } } };
vm.runInNewContext(sampler.slice(sampler.indexOf('api.addEventListener("dirtybirds-sampler-preview"'), sampler.indexOf('const NOISE_MODES')), {
  api: { addEventListener(event, fn) { handler = fn; } },
  app: { graph: { getNodeById(id) { return id === '42' ? node : null; } } },
});
handler({ detail: { node_id: '42', image: 'frame' } });
assert.equal(routed, 'frame');
handler({ detail: { node_id: 'missing', image: 'ignored' } });
node.type = 'OtherNode';
handler({ detail: { node_id: '42', image: 'ignored' } });
assert.equal(routed, 'frame');
console.log('PASS: latest-frame queue, errors, disposal, node-specific preview routing');
