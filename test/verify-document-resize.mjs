import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import JSZip from 'jszip';

const source = fs.readFileSync('src/renderer/js/document-viewer.js', 'utf8');
const start = source.indexOf('function fitDocumentToWidth(');
const end = source.indexOf('\n// Paginate at', start);
const frames = new Map(), windowListeners = new Map(), documentListeners = new Map();
let sequence = 0, observer, disconnected = false;
const content = { clientWidth: 656, scrollTop: 0 };
const surface = { style: {}, isConnected: true };
const context = vm.createContext({
  getComputedStyle: () => ({ paddingTop: '28', paddingLeft: '28', paddingRight: '28' }),
  requestAnimationFrame: fn => { frames.set(++sequence, fn); return sequence; },
  cancelAnimationFrame: id => frames.delete(id),
  ResizeObserver: class { constructor(fn) { observer = fn; } observe(node) { assert.equal(node, content); } disconnect() { disconnected = true; } },
  window: { addEventListener: (name, fn) => windowListeners.set(name, fn), removeEventListener: name => windowListeners.delete(name) },
  document: { addEventListener: (name, fn) => documentListeners.set(name, fn), removeEventListener: name => documentListeners.delete(name) },
});
vm.runInContext(source.slice(start, end), context);
const flush = () => { for (const [id, fn] of frames) { frames.delete(id); fn(); } };
const stop = context.fitDocumentToWidth(content, surface, () => 1200, Infinity);
assert.equal(surface.style.zoom, .5);
content.scrollTop = 328;
content.clientWidth = 1256;
observer(); windowListeners.get('resize')();
assert.equal(frames.size, 1, 'Resize events share one frame');
flush();
assert.equal(surface.style.zoom, 1);
assert.equal(content.scrollTop, 628, 'Keep the same point in the document after scaling');
content.clientWidth = 0;
observer(); flush();
assert.equal(surface.style.zoom, 1, 'Hidden documents do not acquire a zero scale');
content.clientWidth = 356;
documentListeners.get('visibilitychange')(); flush();
assert.equal(surface.style.zoom, .25, 'Revealed document adapts without reopening');
content.clientWidth = 656;
windowListeners.get('focus')(); flush();
assert.equal(surface.style.zoom, .5);
observer(); stop();
assert.equal(disconnected, true);
assert.equal(frames.size, 0);
assert.equal(windowListeners.size, 0);
assert.equal(documentListeners.size, 0);
const stopCapped = context.fitDocumentToWidth(content, surface, () => 300);
assert.equal(surface.style.zoom, 1, 'Word and sheets keep natural size when the viewport is wider');
stopCapped();
assert.doesNotMatch(source, /stopWordFit/, 'All document lifecycle cleanup uses the shared disposer');
console.log('PASS shared document fitting, frame coalescing, reading position, hidden/reveal/focus updates, scale cap and lifecycle cleanup');

// Verify sanitizePptxForPreview strips phantom Content_Types overrides emitted by PptxGenJS.
const sanStart = source.indexOf('async function sanitizePptxForPreview(');
const sanEnd = source.indexOf('\n// Basic OOXML fallback', sanStart);
const sanContext = vm.createContext({ window: { JSZip } });
vm.runInContext(source.slice(sanStart, sanEnd), sanContext);
const sampleZip = new JSZip();
sampleZip.file('ppt/slideMasters/slideMaster1.xml', '<p:sldMaster/>');
sampleZip.file('ppt/slides/slide1.xml', '<p:sld/>');
sampleZip.file('[Content_Types].xml',
  '<Types><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="a"/><Override PartName="/ppt/slideMasters/slideMaster2.xml" ContentType="a"/><Override PartName="/ppt/slides/slide1.xml" ContentType="b"/></Types>');
const rawBytes = await sampleZip.generateAsync({ type: 'uint8array' });
const sanitized = await sanContext.sanitizePptxForPreview(rawBytes);
const checkZip = await JSZip.loadAsync(sanitized);
const cleanedCt = await checkZip.file('[Content_Types].xml').async('string');
assert.ok(cleanedCt.includes('/ppt/slideMasters/slideMaster1.xml'), 'Existing parts must be retained');
assert.ok(cleanedCt.includes('/ppt/slides/slide1.xml'), 'Existing slides must be retained');
assert.ok(!cleanedCt.includes('/ppt/slideMasters/slideMaster2.xml'), 'Phantom slideMaster override must be removed');
console.log('PASS PPTX preview sanitizer removes phantom Content_Types overrides without altering existing parts');
