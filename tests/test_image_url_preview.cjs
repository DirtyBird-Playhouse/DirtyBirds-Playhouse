// Isolated preview behavior: no ComfyUI instance or network access.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const source = fs.readFileSync('web/jsdirtybirds_image.js', 'utf8');
const start = source.indexOf('      let urlPreviewVersion = 0;');
const end = source.indexOf('      function scheduleUrlPreview()', start);
assert.ok(start >= 0 && end > start);
const requests = [], images = [], statuses = [];
let response = { ok: true, json: async () => ({ image_url: 'https://example.invalid/image.png' }) };
let shown = null, restored = false;
const node = { setDirtyCanvas() {} };
const preview = new Function('fetch', 'Image', 'node', 'showPreview', 'setStatus', 'restoreSelectedFilePreview',
  source.slice(start, end) + '\nreturn previewFromUrl;')(
  async url => { requests.push(url); return response; },
  class { constructor() { images.push(this); } }, node,
  img => { shown = img; }, (...args) => statuses.push(args), () => { restored = true; }
);
(async () => {
  const post = 'https://aibooru.online/posts/12345';
  await preview(post);
  assert.equal(requests[0], '/dirtybirds/aibooru-post-tags?url=' + encodeURIComponent(post));
  assert.equal(images[0].src, 'https://example.invalid/image.png');
  images[0].onload();
  assert.equal(shown, images[0]);
  await preview('https://example.invalid/direct.jpg');
  assert.equal(requests.length, 1);
  assert.equal(images[1].src, 'https://example.invalid/direct.jpg');
  await preview('');
  assert.equal(restored, true);
  images[1].onload();
  assert.equal(shown, images[0], 'stale image load must not replace restored preview');
  response = { ok: false, json: async () => ({ error: 'Post unavailable' }) };
  await preview(post);
  assert.deepEqual(statuses.at(-1), ['Post unavailable', 'err']);
  assert.equal(images.length, 2);
  let release;
  response = { ok: true, json: () => new Promise(resolve => { release = resolve; }) };
  const pending = preview(post);
  await Promise.resolve();
  await preview('');
  release({ image_url: 'https://example.invalid/stale.png' });
  await pending;
  assert.equal(images.length, 2, 'stale lookup must not start an image load');
  console.log('PASS: post resolution, preview callback, direct URL, clear, errors, stale requests');
})().catch(error => { console.error(error); process.exitCode = 1; });
