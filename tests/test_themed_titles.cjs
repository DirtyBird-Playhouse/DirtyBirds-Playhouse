const assert = require('node:assert/strict');
const fs = require('node:fs');
const source = fs.readFileSync('web/jsdirtybirds_surface.js', 'utf8');
const start = source.indexOf('const PREVIOUS_TITLES');
const end = source.indexOf('app.registerExtension', start);
const { refreshTitle, PREVIOUS_TITLES } = new Function(source.slice(start, end) +
  '\nreturn { refreshTitle, PREVIOUS_TITLES };')();
const baseline = JSON.parse(fs.readFileSync('tests/fixtures/refactor_baseline/public_api.json', 'utf8'));
for (const [name, oldTitles] of Object.entries(PREVIOUS_TITLES)) {
  const data = { name, display_name: baseline.nodes[name].display };
  for (const title of [...oldTitles, name, '']) {
    const node = { title, type: name };
    refreshTitle(node, data);
    assert.equal(node.title, data.display_name);
    assert.equal(node.type, name, 'internal identity is unchanged');
  }
  const custom = { title: 'My custom title' };
  refreshTitle(custom, data);
  assert.equal(custom.title, 'My custom title');
}
console.log('PASS: all 11 themed titles refresh stock names and preserve custom titles');
