// Reproduce server-side RETURN_TYPES[linked_slot] validation with saved graphs.
// No ComfyUI process, browser, image, workflow file, or endpoint is accessed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const source = fs.readFileSync('web/db_shared.js', 'utf8');
const start = source.indexOf('export function migratePipeWorkflow(');
const end = source.indexOf('// Normalize saved slots BEFORE', start);
const migrate = new Function(source.slice(start, end).replace('export function', 'function') +
  '\nreturn migratePipeWorkflow;')();
const api = JSON.parse(fs.readFileSync('tests/fixtures/refactor_baseline/public_api.json', 'utf8')).nodes;
function fixture() {
  const nodes = [
    [1, 'DirtyBirdsLoadImage', [], ['image', 'mask', 'caption', 'all_captions', 'db_pipe']],
    [2, 'DirtyBirdsPrompt', ['concat_positive', 'concat_negative', 'db_pipe'], ['positive', 'negative', 'cycler_line', 'db_pipe']],
    [3, 'DirtyBirdsLoader', ['positive', 'negative', 'image', 'db_pipe'], ['db_pipe']],
    [74, 'DirtyBirdsSampler', ['pipe', 'cycler_line'], ['pipe', 'latent', 'image']],
    [75, 'DirtyBirdsFinish', ['image', 'db_pipe'], ['db_pipe', 'image', 'caption']],
    [76, 'DirtyBirdsSavePrompt', ['images', 'positive', 'negative', 'pipe'], []],
    [99, 'ExternalPreview', ['image'], []]
  ].map(([id, type, inputs, outputs]) => ({
    id, type, widgets_values: ['preserve', 4242],
    inputs: inputs.map(name => ({ name, link: null })),
    outputs: outputs.map(name => ({ name, links: [] }))
  }));
  const links = [
    [101, 1, 4, 2, 2, 'PIPE_LINE'],
    [102, 2, 3, 3, 3, 'PIPE_LINE'],
    [103, 3, 0, 74, 0, 'PIPE_LINE'],
    [104, 74, 0, 75, 1, 'PIPE_LINE'],
    [105, 75, 0, 76, 3, 'DIRTYBIRDS_PIPE'],
    [106, 74, 2, 99, 0, 'IMAGE']
  ];
  for (const [id, origin, output, target, input] of links) {
    nodes.find(n => n.id === origin).outputs[output].links.push(id);
    nodes.find(n => n.id === target).inputs[input].link = id;
  }
  return { nodes, links };
}
function tuple(link) {
  return Array.isArray(link) ? link : [link.id, link.origin_id, link.origin_slot,
    link.target_id, link.target_slot, link.type];
}
function validate(graph) {
  for (const raw of graph.links) {
    const [, origin, index, target, input] = tuple(raw);
    const source = graph.nodes.find(n => n.id === origin);
    const type = api[source.type]?.return_types[index];
    if (type === undefined) throw new RangeError('tuple index out of range');
    const slot = graph.nodes.find(n => n.id === target).inputs[input];
    assert.ok(slot, 'target input index exists');
  }
}
for (const format of ['tuple', 'object']) {
  const graph = fixture();
  assert.throws(() => validate(graph), /tuple index out of range/);
  if (format === 'object') graph.links = graph.links.map(([id, origin_id, origin_slot, target_id, target_slot, type]) =>
    ({ id, origin_id, origin_slot, target_id, target_slot, type }));
  migrate(graph);
  validate(graph);
  assert.equal(graph.links.length, 6);
  for (const link of graph.links) {
    assert.equal(tuple(link)[2], tuple(link)[5] === 'IMAGE' ? 1 : 0);
    assert.equal(tuple(link)[4], 0);
  }
  assert.equal(graph.nodes.find(n => n.id === 99).inputs[0].link, 106);
  assert.ok(graph.nodes.every(n => n.widgets_values[1] === 4242));
  const once = JSON.stringify(graph);
  migrate(graph);
  assert.equal(JSON.stringify(graph), once, 'migration is idempotent');
}
// Restore the input on pipe-only saves and preserve existing direct image links.
for (const hasImageInput of [true, false]) {
  const graph = fixture();
  const finish = graph.nodes.find(node => node.id === 75);
  if (hasImageInput) {
    finish.inputs[0].link = 107;
    graph.nodes.find(node => node.id === 1).outputs[0].links.push(107);
    graph.links.push([107, 1, 0, 75, 0, "IMAGE"]);
  } else {
    finish.inputs.shift();
    graph.links.find(link => link[0] === 104)[4] = 0;
  }
  migrate(graph);
  assert.deepEqual(finish.inputs.map(slot => slot.name), ["db_pipe", "image"]);
  assert.equal(finish.inputs[0].link, 104);
  assert.equal(finish.inputs[1].link, hasImageInput ? 107 : null);
  if (hasImageInput) assert.equal(graph.links.find(link => link[0] === 107)[4], 1);
  const once = JSON.stringify(graph);
  migrate(graph);
  assert.equal(JSON.stringify(graph), once);
}
// Partially migrated: the slot arrays are current, but old link indices remain.
const partial = fixture();
partial.nodes[0].outputs = [partial.nodes[0].outputs[4]];
partial.nodes[1].outputs = [partial.nodes[1].outputs[3]];
migrate(partial);
validate(partial);
assert.equal(partial.links[0][2], 0);
assert.equal(partial.links[1][2], 0);
// A graph restored during the pipe refactor could retain Script -> Audition
// while Production Setup was also fed by Script. The former is a partial
// context and must be redirected to Production Setup's complete pipe.
const directToAudition = fixture();
const directScript = directToAudition.nodes.find(node => node.id === 2);
const directSetup = directToAudition.nodes.find(node => node.id === 3);
const auditionLink = directToAudition.links.find(link => link[0] === 103);
directSetup.outputs[0].links = [];
directScript.outputs[3].links.push(103);
auditionLink[1] = 2;
auditionLink[2] = 3;
migrate(directToAudition);
const repairedAuditionLink = directToAudition.links.find(link => link[0] === 103);
assert.equal(repairedAuditionLink[1], 3);
assert.equal(repairedAuditionLink[2], 0);
assert.deepEqual(directToAudition.nodes.find(node => node.id === 2).outputs[0].links, [102]);
assert.deepEqual(directToAudition.nodes.find(node => node.id === 3).outputs[0].links, [103]);
// Same migration applies inside embedded subgraphs.
const nested = { definitions: { subgraphs: [fixture()] } };
migrate(nested);
validate(nested.definitions.subgraphs[0]);
// Script and Reference Room can have duplicate db_pipe outputs. Collapse them
// without disconnecting either output's downstream consumers.
for (const format of ['tuple', 'object']) {
 for (const [type, nodeId, originalLink] of [
   ['DirtyBirdsPrompt', 2, 102], ['DirtyBirdsLoadImage', 1, 101]
 ]) {
  const duplicated = fixture();
  const script = duplicated.nodes.find(n => n.type === type);
  const duplicateIndex = script.outputs.length;
  script.outputs.push({ name: 'db_pipe', links: [107] });
  duplicated.nodes.push({ id: 77, type: 'DirtyBirdsLoader',
    inputs: [{ name: 'db_pipe', link: 107 }], outputs: [{ name: 'db_pipe', links: [] }] });
  duplicated.links.push([107, nodeId, duplicateIndex, 77, 0, 'PIPE_LINE']);
  if (format === 'object') duplicated.links = duplicated.links.map(([id, origin_id, origin_slot, target_id, target_slot, type]) =>
    ({ id, origin_id, origin_slot, target_id, target_slot, type }));
  migrate(duplicated);
  assert.deepEqual(script.outputs.map(slot => slot.name), type === 'DirtyBirdsLoadImage' ? ['db_pipe', 'image', 'caption'] : ['db_pipe']);
  assert.deepEqual(script.outputs[0].links.sort(), [originalLink, 107]);
  validate(duplicated);
  assert.equal(tuple(duplicated.links.find(link => tuple(link)[0] === 107))[2], 0);
  const once = JSON.stringify(duplicated);
  migrate(duplicated);
  assert.equal(JSON.stringify(duplicated), once);
 }
}
// Preserve legacy Reference Room image consumers while keeping pipe first.
for (const format of ['tuple', 'object']) {
  const graph = fixture();
  const reference = graph.nodes.find(node => node.id === 1);
  reference.outputs[0].links.push(107);
  graph.nodes.push({ id: 100, type: 'ExternalPreview', inputs: [{ name: 'image', link: 107 }], outputs: [] });
  graph.links.push([107, 1, 0, 100, 0, 'IMAGE']);
  if (format === 'object') graph.links = graph.links.map(([id, origin_id, origin_slot, target_id, target_slot, type]) =>
    ({ id, origin_id, origin_slot, target_id, target_slot, type }));
  migrate(graph);
  validate(graph);
  assert.deepEqual(reference.outputs.map(slot => slot.name), ['db_pipe', 'image', 'caption']);
  assert.equal(tuple(graph.links.find(link => tuple(link)[0] === 107))[2], 1);
  assert.deepEqual(reference.outputs[1].links, [107]);
  const once = JSON.stringify(graph);
  migrate(graph);
  assert.equal(JSON.stringify(graph), once);
}
const surface = fs.readFileSync('web/jsdirtybirds_surface.js', 'utf8');
assert.ok(surface.includes('beforeConfigureGraph(graphData)'));
assert.ok(surface.includes('migratePipeWorkflow(graphData)'));
console.log('PASS: legacy validation reproduced and repaired; tuple/object links, partial migration, subgraphs, settings, idempotence');

for (const hasImageOutput of [true, false]) {
  const graph = fixture();
  const finish = graph.nodes.find(node => node.id === 75);
  if (hasImageOutput) {
    [finish.outputs[0], finish.outputs[1]] = [finish.outputs[1], finish.outputs[0]];
    graph.links.find(link => link[0] === 105)[2] = 1;
    finish.outputs[0].links.push(107);
    graph.nodes.push({ id: 100, type: 'ExternalPreview', inputs: [{ name: 'image', link: 107 }], outputs: [] });
    graph.links.push([107, 75, 0, 100, 0, 'IMAGE']);
  } else {
    finish.outputs = finish.outputs.slice(0, 1);
  }
  migrate(graph);
  validate(graph);
  assert.deepEqual(finish.outputs.map(slot => slot.name), ['db_pipe', 'image']);
  assert.equal(graph.links.find(link => link[0] === 105)[2], 0);
  if (hasImageOutput) assert.equal(graph.links.find(link => link[0] === 107)[2], 1);
}
