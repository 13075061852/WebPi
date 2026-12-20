import { resolvePreviewPath } from '../src/renderer/js/preview-path.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source = fs.readFileSync('src/renderer/js/app.js', 'utf8');
const start = source.indexOf('async function setPreview(');
// Match the top-level closing brace, independent of the next UI component.
const end = source.indexOf('\n}', start);
assert.ok(start >= 0 && end > start, 'Extract the real setPreview implementation');
const pending = new Map();
const body = { innerHTML: '' }, name = {}, mode = {};
const visibilityChanges = [];
const context = vm.createContext({
  fileEditor: { select() {}, detach() {}, ready() {}, hasDraft() { return false; }, async open() { return false; }, draftContent() { return undefined; } },
  sessionPreviewState: { target() { return null; }, rememberTarget() {} },
  portPreviewRequest: 0, previewService: null, selectedPortKey: null,
  S: { state: { cwd: 'C:/project' }, previewFile: null, previewMode: 'source' },
  resolvePreviewPath,
  setPreviewCollapsed: collapsed => visibilityChanges.push(collapsed),
  updatePortSelection() {},
  $: selector => ({ '#pvBody': body, '#pvName': name, '#pvMode': mode, '#btnOpenFile': {}, '#btnBrowser': { classList: { remove() {} }, setAttribute() {} } })[selector],
  window: { halo: { readFile: p => new Promise(resolve => pending.set(p, resolve)) } },
  document: { documentElement: { dataset: { projectCwd: 'C:/project' } } },
  esc: text => text,
});
vm.runInContext(fs.readFileSync('src/renderer/js/markdown.js', 'utf8'), context);
vm.runInContext(source.slice(start, end + 2), context);
for (const old of ['old.md', 'old.html', 'old.txt']) {
  context.S.previewFile = null;
  const older = context.setPreview(old);
  await new Promise(setImmediate);
  const newer = context.setPreview('new.md');
  await new Promise(setImmediate);
  pending.get('C:/project/new.md')({ data: { content: 'latest preview' } });
  await newer;
  pending.get('C:/project/' + old)({ data: { content: 'stale preview' } });
  await older;
  assert.match(body.innerHTML, /latest preview/);
  assert.doesNotMatch(body.innerHTML, /stale/);
  assert.equal(name.textContent, 'new.md');
}
context.S.previewFile = null;
const first = context.setPreview('same.md');
await new Promise(setImmediate);
const changesBeforeReopen = visibilityChanges.length;
await context.setPreview('same.md');
assert.deepEqual(visibilityChanges.slice(changesBeforeReopen), [false], 'Same-file early return must still reveal the preview');
pending.get('C:/project/same.md')({ data: { content: 'same file completes' } });
await first;
assert.match(body.innerHTML, /same file completes/);
const changesBeforeRefresh = visibilityChanges.length;
const background = context.setPreview('same.md', true, { reveal: false });
await new Promise(setImmediate);
pending.get('C:/project/same.md')({ data: { content: 'background update' } });
await background;
assert.equal(visibilityChanges.length, changesBeforeRefresh, 'Background refresh leaves visibility untouched');
assert.match(body.innerHTML, /background update/);
const nested = context.setPreview('docs/README.md');
await new Promise(setImmediate);
pending.get('C:/project/docs/README.md')({ data: { path: 'C:/project/docs/README.md', content: '![figure](./images/figure.png)\n[guide](../guide.md)' } });
await nested;
assert.match(body.innerHTML, /src="halo-preview:\/\/local\/C%3A\/project\/docs\/images\/figure.png"/);
assert.match(body.innerHTML, /href="halo-preview:\/\/local\/C%3A\/project\/guide.md"/);
assert.doesNotMatch(body.innerHTML, /__chat__/);
context.window.halo.attachmentPreview = p => new Promise(resolve => pending.set(p, resolve));
const oldAttachment = context.setPreview('C:/external/report.docx', true, { attachment: true });
await new Promise(setImmediate);
const newFile = context.setPreview('new.md', true, { attachment: false });
await new Promise(setImmediate);
pending.get('C:/project/new.md')({ data: { content: 'latest after attachment' } });
await newFile;
pending.get('C:/external/report.docx')({ ok: false, error: 'stale attachment error' });
await oldAttachment;
assert.match(body.innerHTML, /latest after attachment/);
assert.doesNotMatch(body.innerHTML, /stale attachment error/);
const widening = [], errors = [];
const wideningContext = vm.createContext({
  fileEditor: { select() {}, detach() {}, ready() {}, hasDraft() { return false; }, async open() { return false; }, draftContent() { return undefined; } },
  previewVisibilityRequest: 0, previewProjectRevision: 0,
  window: { halo: { expandForPreview: () => new Promise(resolve => widening.push(resolve)) } },
  toast: message => errors.push(message),
});
vm.runInContext(source.slice(source.indexOf('async function ensurePreviewWidth('), source.indexOf('function setPreviewCollapsed(')), wideningContext);
const cancelled = wideningContext.ensurePreviewWidth();
wideningContext.previewVisibilityRequest++;
widening.shift()({ok:true,data:true});
assert.equal(await cancelled, false, 'A manual fold must cancel a pending widen/reveal');
const switched = wideningContext.ensurePreviewWidth();
wideningContext.previewProjectRevision++;
widening.shift()({ok:true,data:true});
assert.equal(await switched, false, 'A project switch must cancel a pending widen/reveal');
const olderReveal = wideningContext.ensurePreviewWidth(), latestReveal = wideningContext.ensurePreviewWidth();
widening.shift()({ok:true,data:true}); widening.shift()({ok:true,data:true});
assert.equal(await olderReveal, false, 'Only the latest pending selection may reveal');
assert.equal(await latestReveal, true);
const failedReveal = wideningContext.ensurePreviewWidth();
widening.shift()({ok:false,error:'fixture resize failure'});
assert.equal(await failedReveal, false);
assert.deepEqual(errors,['fixture resize failure']);
console.log('PASS preview race protection, cancelled native widening and Markdown paths relative to the previewed document');
