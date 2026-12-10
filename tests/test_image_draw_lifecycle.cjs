// Exercise the registered draw hook without ComfyUI, DOM, or network access.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
let extension;
const source = fs.readFileSync('web/jsdirtybirds_image.js', 'utf8')
  .replace(/^import\s+[\s\S]*?;\s*$/gm, '');
vm.runInNewContext(source, {
  app: { registerExtension(value) { extension = value; } },
  ensureStylesheet() {},
});

(async () => {
  let stockDraws = 0;
  const stock = function (...args) {
    stockDraws++;
    assert.equal(this, legacy);
    assert.deepEqual(args, ['context', 42]);
    return 'stock-result';
  };
  const nodeType = { prototype: { onDrawBackground: stock } };
  await extension.beforeRegisterNodeDef(nodeType, { name: 'DirtyBirdsLoadImage' });
  const images = [{ src: 'synthetic-image' }];
  const owned = { _dbOwnsImagePreview: true };
  let writes = 0;
  for (const key of ['imgs', 'images', 'imageIndex']) {
    Object.defineProperty(owned, key, {
      get() { return key === 'imageIndex' ? 0 : images; },
      set() { writes++; },
    });
  }
  for (let frame = 0; frame < 60; frame++) {
    nodeType.prototype.onDrawBackground.call(owned, 'context', 42);
  }
  assert.equal(writes, 0, 'draw must never mutate reactive preview state');
  assert.equal(owned.imgs, images, 'downstream image access remains intact');
  assert.equal(stockDraws, 0, 'custom preview must suppress duplicate stock rendering');
  const legacy = { _dbOwnsImagePreview: false };
  assert.equal(nodeType.prototype.onDrawBackground.call(legacy, 'context', 42), 'stock-result');
  assert.equal(stockDraws, 1, 'nodes without a custom preview retain stock rendering');
  const unrelated = { prototype: { onDrawBackground: stock } };
  await extension.beforeRegisterNodeDef(unrelated, { name: 'OtherNode' });
  assert.equal(unrelated.prototype.onDrawBackground, stock);
  console.log('PASS: render-only draw, preserved images, duplicate suppression, stock fallback');
})().catch(error => { console.error(error); process.exitCode = 1; });
