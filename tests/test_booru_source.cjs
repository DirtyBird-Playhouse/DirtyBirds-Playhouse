// Offline Booru source and stale-response regression; no live ComfyUI access.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const source = fs.readFileSync('web/jsdirtybirds_prompt.js', 'utf8');
const first = { comfyClass: 'DirtyBirdsLoadImage', widgets: [{name:'image_url', value:'https://aibooru.online/posts/1'}] };
let liveUrl = 'https://aibooru.online/posts/2';
const second = { ...first, _dbImageSourceChangedAt: 10, _dbGetImageUrl: () => liveUrl };
const app = {graph:{_nodes:[first, second]}};
const start = source.indexOf('      function currentImageLoader()');
const end = source.indexOf('      const booruBtn', start);
const helpers = new Function('app', 'absolutize', source.slice(start,end) + '\nreturn {currentImageUrl, currentImageLoader};')(app, x => x);
assert.equal(helpers.currentImageUrl(), liveUrl);
liveUrl = 'https://aibooru.online/posts/3';
assert.equal(helpers.currentImageUrl(), liveUrl);
let callback;
const button = {addEventListener: (_, fn) => {callback = fn;}};
const clickStart = source.indexOf('      booruBtn.addEventListener("click"');
const clickEnd = source.indexOf('      function openCaptionFlyout', clickStart);
const replaced = [], requests = [], statuses = [];
let release;
new Function('booruBtn','currentImageUrl','isAibooruPostUrl','openBooruHelperFlyout','openCaptionFlyout','fetchJSON','replaceText','setTimeout',source.slice(clickStart,clickEnd))(
 button, helpers.currentImageUrl, () => true, () => {},
 () => ({setStatus: x => statuses.push(x), close() {}}),
 (url, options) => {requests.push({url, options}); return new Promise(resolve => {release = resolve;});},
 x => replaced.push(x), () => {}
);
(async () => {
 const pending = callback();
 liveUrl = 'https://aibooru.online/posts/4';
 release({tags:['old_tag']});
 await pending;
 assert.deepEqual(replaced, []);
 const next = callback();
 assert.ok(requests.at(-1).url.includes(encodeURIComponent(liveUrl)));
 assert.equal(requests.at(-1).options.cache, 'no-store');
 release({tags:['new_tag', 'portrait']});
 await next;
 assert.deepEqual(replaced, ['new_tag, portrait']);
 app.graph._nodes = [first];
 assert.equal(helpers.currentImageLoader(), first);
 console.log('PASS: edited loader, live URL, stale response, fresh tags, removed loader');
})().catch(error => {console.error(error); process.exitCode = 1;});
