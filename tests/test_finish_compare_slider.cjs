// Synthetic DOM only: no ComfyUI, user images, or network requests.
const assert = require('node:assert/strict');
const fs = require('node:fs');
class Element {
  constructor(tag) {
    this.tag = tag; this.style = {}; this.children = []; this.listeners = {};
    this.attributes = {}; this.classes = new Set();
    this.classList = { toggle: (name, on) => on ? this.classes.add(name) : this.classes.delete(name) };
  }
  append(...children) { this.children.push(...children); }
  setAttribute(key, value) { this.attributes[key] = value; }
  removeAttribute(key) { delete this[key]; }
  addEventListener(type, handler) { (this.listeners[type] ||= []).push(handler); }
  dispatchEvent(event) { for (const handler of this.listeners[event.type] || []) handler(event); }
}
const document = { createElement: tag => new Element(tag) };
const shared = fs.readFileSync('web/db_shared.js', 'utf8');
const code = shared.slice(shared.indexOf('export function makeImageWipe('), shared.indexOf('// Keys in the node'))
  .replaceAll('export function ', 'function ');
const makeCompareView = new Function('document', 'makeInput', 'makeButton', code + '\nreturn makeCompareView;')(
  document, () => new Element('input'), () => new Element('button'));
const compare = makeCompareView(296);
const [before, after, divider, labels, slider] = compare.el.children;
compare.setPair('synthetic-before.png', 'synthetic-after.png');
// The graph is zoomed to 50%: screen coordinates must map to local pixels.
compare.el.clientWidth = 200;
compare.el.clientHeight = 100;
compare.el.getBoundingClientRect = () => ({left: 10, top: 20, width: 100, height: 50});
function gesture(type, extra = {}) {
  const event = {type, clientX: 35, clientY: 45, deltaY: -Math.log(2) / 0.002,
    preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }, ...extra};
  compare.el.dispatchEvent(event);
  return event;
}
const zoomed = gesture('wheel');
assert.equal(zoomed.prevented, true);
assert.equal(zoomed.stopped, true, 'wheel must not zoom the graph');
assert.equal(before.style.transform, 'translate(-50px, -50px) scale(2)');
assert.equal(after.style.transform, before.style.transform, 'both layers share zoom and pan');
assert.equal(after.style.clipPath, 'inset(0 0 0 37.5%)', 'divider stays at screen midpoint');
gesture('pointerdown', {shiftKey: true, pointerId: 1});
gesture('pointermove', {clientX: 10, clientY: 45});
assert.equal(before.style.transform, 'translate(-100px, -50px) scale(2)');
assert.equal(after.style.transform, before.style.transform);
gesture('pointercancel');
gesture('pointermove', {clientX: 60});
assert.equal(before.style.transform, 'translate(-100px, -50px) scale(2)', 'cancel ends pan');
gesture('wheel', {deltaY: -1e6});
assert.match(before.style.transform, /scale\(16\)/, 'zoom has an upper bound');
gesture('wheel', {deltaY: 1e6});
assert.equal(before.style.transform, 'translate(0px, 0px) scale(1)', 'zoom out returns to fitted view');
gesture('wheel');
slider.dispatchEvent({type: 'keydown', key: '0', preventDefault() {}, stopPropagation() {}});
assert.equal(before.style.transform, 'translate(0px, 0px) scale(1)', '0 resets zoom');
assert.equal(compare.el.style.height, '296px');
assert.equal(before.src, 'synthetic-before.png');
assert.equal(after.src, 'synthetic-after.png');
assert.equal(slider.value, '50');
assert.equal(after.style.clipPath, 'inset(0 0 0 50%)');
assert.equal(labels.children[0].textContent, 'Before');
assert.equal(labels.children[1].textContent, 'After');
for (const value of [0, 25, 75, 100]) {
  slider.value = String(value);
  slider.dispatchEvent(new Event('input'));
  assert.equal(after.style.clipPath, `inset(0 0 0 ${value}%)`);
  assert.equal(divider.style.left, `${value}%`);
}
let stopped = false;
slider.dispatchEvent({ type: 'pointerdown', stopPropagation() { stopped = true; } });
assert.equal(stopped, true, 'drag must not move the graph node');
assert.equal(compare.el.listeners.click, undefined, 'click-to-flip is gone');
compare.setPair('new-before.png', 'new-after.png');
assert.equal(slider.value, '50', 'new run resets the divider');
compare.setPair('', '');
assert.equal(before.src, undefined);
assert.equal(after.src, undefined);
assert.equal(slider.disabled, true);
assert.equal(compare.el.classes.has('db-image-wipe-empty'), true);
compare.setCaption('Run to preview');
assert.equal(compare.el.children.at(-1).textContent, 'Run to preview');

// A batch stays in the same-sized slider; navigation swaps matching pairs.
const navigation = compare.el.children.find(child => child.className === 'db-compare-navigation');
const [previous, counter, next] = navigation.children;
compare.setBatch(['before-1', 'before-2'], ['after-1', 'after-2'], 'Batch');
assert.equal(compare.el.style.height, '296px');
assert.equal(navigation.style.display, 'flex');
assert.equal(counter.textContent, '1 / 2');
assert.equal(previous.disabled, true);
assert.equal(next.disabled, false);
assert.equal(before.src, 'before-1');
assert.equal(after.src, 'after-1');
next.dispatchEvent(new Event('click'));
assert.equal(counter.textContent, '2 / 2');
assert.equal(before.src, 'before-2');
assert.equal(after.src, 'after-2');
assert.equal(next.disabled, true);
assert.equal(slider.disabled, false);
previous.dispatchEvent(new Event('click'));
assert.equal(before.src, 'before-1');
compare.setBatch(['single-before'], ['single-after'], 'Single');
assert.equal(navigation.style.display, 'none');
assert.equal(after.src, 'single-after');
compare.setBatch([], []);
assert.equal(navigation.style.display, 'none');
assert.equal(after.src, undefined);

// Execute the hosted path used by Final Touch: no thumbnail grid is created.
const hostedCode = shared.slice(shared.indexOf('export function installComparePreview('),
  shared.indexOf('// Route the node\'s execution result'))
  .replace('export function', 'function');
const fullSizeOpened = [];
const installComparePreview = new Function('makeCompareView', 'makeSectionLabel', 'viewURL', 'openDefaultImage',
  'COMPARE_IMG_H', hostedCode + '\nreturn installComparePreview;')(
    makeCompareView, () => new Element('label'), info => info.filename, info => fullSizeOpened.push(info), 190);
const host = new Element('div');
const hostedNode = { setDirtyCanvas() {} };
const elements = installComparePreview(hostedNode, 'db_finish', host, 296);
assert.equal(elements.length, 2);
hostedNode._dbComparePreview([{filename:'b1'}, {filename:'b2'}], [{filename:'a1'}, {filename:'a2'}], '',
  [{filename:'full-1'}, {filename:'full-2'}]);
assert.equal(elements[1].style.height, '296px');
assert.equal(elements[1].children[0].src, 'b1');
const nav = elements[1].children.find(child => child.className === 'db-compare-navigation');
nav.children[2].dispatchEvent(new Event('click'));
assert.equal(elements[1].children[0].src, 'b2');
assert.equal(elements[1].children[1].src, 'a2');
elements[1].dispatchEvent(new Event('dblclick', {cancelable: true}));
assert.deepEqual(fullSizeOpened, [{filename:'full-2'}]);
assert.equal(elements[1].children[1].src, 'a2', 'full file never loads into inline image');
// The visible image is covered by a native range input: double-click the
// actual slider target, not merely its surrounding container.
const actualClickTarget = elements[1].children[4];
fullSizeOpened.length = 0;
const clickOnSlider = detail => actualClickTarget.dispatchEvent({ type: 'click', detail,
  preventDefault() {}, stopPropagation() {} });
clickOnSlider(1);
assert.equal(fullSizeOpened.length, 0, 'single clicks only position the divider');
clickOnSlider(2);
assert.deepEqual(fullSizeOpened, [{filename:'full-2'}]);
actualClickTarget.dispatchEvent(new Event('dblclick', {cancelable:true}));
assert.equal(fullSizeOpened.length, 1, 'native dblclick must not open a second tab');
actualClickTarget.value = '70';
actualClickTarget.dispatchEvent(new Event('input'));
assert.equal(elements[1].children[1].style.clipPath, 'inset(0 0 0 70%)', 'dragging still works');
actualClickTarget.dispatchEvent(new Event('dblclick', {cancelable:true}));
assert.equal(fullSizeOpened.length, 2, 'direct dblclick events are supported too');
const openCode = shared.slice(shared.indexOf('export function openDefaultImage('),
  shared.indexOf('// ── Node theme'));
const openedTabs = [];
const nativeOpen = new Function('window', 'viewURL', openCode.replace('export function','function') +
  '\nreturn openDefaultImage;')({open: (...args) => { openedTabs.push(args); return {}; }},
    info => `/view?filename=${info.filename}`);
nativeOpen({filename:'full-resolution.png'});
assert.deepEqual(openedTabs[0], ['/view?filename=full-resolution.png', '_blank', 'noopener,noreferrer']);

const save = fs.readFileSync('web/jsdirtybirds_saveprompt.js', 'utf8');
const hook = save.slice(save.indexOf('    const onExecuted ='), save.indexOf('    const onNodeCreated ='));
let coreMessage, painted = 0, revealed = 0;
const nodeType = { prototype: { onExecuted(message) { coreMessage = message; } } };
new Function('nodeType', hook)(nodeType);
const node = { _dbSavePaint() { painted++; }, _dbSaveReveal() { revealed++; } };
nodeType.prototype.onExecuted.call(node, {
  images: [{ filename: 'cached.png' }], db_prompts_md: ['positive', 'negative'], db_settings_md: ['settings']
});
assert.equal('images' in coreMessage, false, 'cached results cannot attach native preview');
assert.equal(node._dbSavePositive, 'positive');
assert.equal(node._dbSaveSettings, 'settings');
assert.equal(painted, 1);
assert.equal(revealed, 1);
assert.equal(save.includes('_dbSavePaintImages'), false);
assert.equal(save.includes('onDrawBackground'), false, 'no preview mutations during canvas draws');
console.log('PASS: divider positions, reset, empty preview, graph isolation, prompt-only saved output');
