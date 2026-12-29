// Interactive Windows integration. Start only on an idle desktop with Paint
// closed. Optional argument: a trusted source snapshot under tmp/ for A/B tests.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import koffi from 'koffi';
import sharp from 'sharp';
import { createDesktopEngine } from '../../src/main/desktop/desktop-engine.mjs';
import { createDesktopWindow } from '../../src/main/desktop/desktop-window.mjs';
import { planStrokes } from '../../src/main/desktop/desktop-strokes.mjs';

assert.equal(process.platform, 'win32');
const elephant = [
  'M 170 220 C 165 116 241 77 349 100 C 412 45 505 72 523 146 C 531 182 525 211 552 213 Q 581 215 592 174 Q 613 170 629 184 C 619 292 524 287 484 229 Q 460 254 425 254 L 425 317 Q 407 334 357 320 L 351 277 Q 306 291 258 275 L 252 319 Q 221 332 178 319 Z',
  'M 176 178 Q 131 172 134 226 Q 135 250 110 249',
  'M 112 249 Q 102 230 82 241 Q 92 261 112 249',
  'M 404 126 Q 355 55 291 134 C 253 201 321 269 373 226 Q 397 210 401 178',
  'M 496 192 Q 477 217 457 202',
  'M 450 144 Q 463 134 474 145',
  'E 463 166 10 14','E 465 166 6 10','E 465 162 2 3',
  'M 383 146 C 363 112 313 120 313 162 C 310 197 343 225 370 197 Q 382 181 383 146 Z',
  'M 523 216 L 536 211','M 535 229 L 546 220','M 594 189 L 603 193',
  'M 357 319 Q 364 294 378 322 Q 386 298 399 324',
  'M 179 318 Q 185 294 201 323 Q 211 297 224 323',
  'M 425 295 Q 446 301 457 295 L 454 247',
  'M 253 303 Q 272 312 283 303 L 285 280',
  'M 610 150 Q 587 89 531 100 Q 603 58 610 150 Z',
  'M 620 156 Q 625 110 679 123 Q 648 127 620 156 Z',
  'M 617 128 Q 599 53 624 54 Q 647 59 617 128 Z',
  'E 553 67 8 5','E 660 94 5 9','E 639 37 4 5','E 584 46 4 5',
];
assert.equal(elephant.length, 24);
const report = { runs: [] };
const file = 'test/results/desktop-paint-speed';
fs.mkdirSync('test/results', { recursive: true });
const user = koffi.load('user32.dll');
const foreground = user.func('uintptr_t GetForegroundWindow()');
const close = user.func('int PostMessageW(uintptr_t, uint, uintptr_t, intptr_t)');
const send = user.func('uint SendInput(uint, void*, int)');
const owner = user.func('uint GetWindowThreadProcessId(uintptr_t, void*)');
const pid = new Uint32Array(1);
const native = createDesktopWindow();
const session = 'paint-performance';
let hwnd, processId, region, strokes, samples, blank, last, reference;
async function loadVersion(folder) {
  // Historical A/B snapshots kept the desktop modules directly under main.
  const main = path.resolve(folder, 'src/main');
  const dir = fs.existsSync(path.join(main, 'desktop')) ? path.join(main, 'desktop') : main;
  const load = name => import(pathToFileURL(path.join(dir, 'desktop-' + name + '.mjs')).href);
  const { createDesktopControl } = await load('control');
  const { createDesktopCapture } = await load('capture');
  const { createDesktopPointer } = await load('pointer');
  const { planStrokes } = await load('strokes');
  let drawingMs, captureMs;
  const desktop = createDesktopControl({ getSessionId: () => session, engine: createDesktopEngine(), frames: null,
    createCapture: () => {
      const capture = createDesktopCapture();
      return async area => {
        const start = performance.now();
        const png = await capture(area);
        captureMs = Math.round(performance.now() - start);
        return png;
      };
    },
    createPointer: () => {
      const pointer = createDesktopPointer();
      return { ...pointer, async perform(options) {
        const start = performance.now();
        const result = await pointer.perform(options);
        drawingMs = Math.round(performance.now() - start);
        return result;
      } };
    },
  });
  async function call(action, args = {}) {
    const input = ['list', 'open'].includes(action) ? { action } : { action, hwnd };
    const result = await desktop.control(session, { ...input, ...args });
    last = result.content[1]?.data && Buffer.from(result.content[1].data, 'base64');
    return JSON.parse(result.content[0].text);
  }
  return { call, planStrokes, dispose: desktop.revoke, elapsed: () => ({ drawingMs, captureMs }) };
}
function guard() {
  assert.ok(hwnd && foreground() === hwnd && owner(hwnd, pid) && pid[0] === processId);
  assert.match(native.title(hwnd), /^\*?(无标题 - 画图|Untitled - Paint)$/);
}
const flatten = elements => (elements || []).flatMap(e => [e, ...flatten(e.children)]);
const gray = png => sharp(png).greyscale().removeAlpha().raw().toBuffer();
async function park(call) {
  // Paint previews the brush tip even when no button is pressed.
  await call('screenshot');
  const hover = await call('hover', { x: region.x + 12, y: 32, holdMs: 80, region, observeAfter: true });
  assert.ok(hover.performed && hover.observed, JSON.stringify(hover));
}
async function setup() {
  const control = await loadVersion('.');
  try {
    const { call } = control;
    const windows = await call('list');
    assert.ok(!windows.some(item => /^(ms)?paint(\.exe)?$/i.test(item.processName)), 'Close Paint before testing');
    const start = performance.now();
    const opened = await call('open', { app: 'paint', activity: '打开测试画布' });
    report.openMs = Math.round(performance.now() - start);
    assert.ok(opened.launched && opened.focused && opened.clickable, JSON.stringify(opened));
    hwnd = opened.hwnd;
    assert.ok(owner(hwnd, pid));
    processId = pid[0];
    guard();
    assert.ok(!native.title(hwnd).startsWith('*'));
    const tree = await call('inspect', { depth: 16, observeAfter: true });
    const canvas = flatten(tree.windows.find(w => w.hwnd === hwnd).elements).find(e => e.automationId === 'image' && !e.isOffscreen);
    assert.ok(canvas && /画笔|brush/i.test(canvas.name), 'Default brush required');
    assert.ok(canvas.width >= 800 && canvas.height >= 450);
    // WinUI Paint overlays its brush sliders on the left of the reported
    // canvas when the document is wider than the window. Keep the entire
    // test region clear of that toolbar, including the blank pixel check.
    const scale = Math.min(1.45, (canvas.width - 128) / 720, (canvas.height - 24) / 360);
    const width = Math.ceil(720 * scale), height = Math.ceil(360 * scale);
    region = { x: canvas.x - tree.origin.x + Math.floor((canvas.width - width) / 2),
      y: canvas.y - tree.origin.y + Math.floor((canvas.height - height) / 2), width, height };
    strokes = elephant.map(line => line.replace(/\d+/g, n => String(Math.round(Number(n) * scale))));
    samples = planStrokes(strokes, { ...region, x: 0, y: 0 });
    report.region = region;
    await park(call);
    blank = await gray(last);
    assert.ok(blank.every(pixel => pixel > 240), 'A clean white test canvas is required');
    console.log('Opened blank Paint', report.openMs, 'ms', region);
  } finally { control.dispose(); }
}
// Undo only the test strokes in the newly opened, identity-checked Paint.
// The benchmark timer excludes restoring the canvas between runs.
async function undo(call) {
  await park(call);
  const keys = Buffer.alloc(40 * 4);
  [17, 90, 90, 17].forEach((vk, i) => {
    keys.writeUInt32LE(1, 40 * i);
    keys.writeUInt16LE(vk, 40 * i + 8);
    if (i >= 2) keys.writeUInt32LE(2, 40 * i + 12);
  });
  for (let i = 0; i < strokes.length; i++) {
    guard();
    assert.equal(send(4, keys, 40), 4);
    await wait(55);
  }
  await wait(300);
  guard();
  await call('screenshot', { region });
  assert.ok((await gray(last)).equals(blank), 'Undo must restore the identical blank canvas');
}
async function run(name, folder) {
  const control = await loadVersion(folder);
  try {
    const { call } = control;
    guard();
    assert.ok((await call('list')).some(w => w.hwnd === hwnd));
    assert.deepEqual(control.planStrokes(strokes, { ...region, x: 0, y: 0 }), samples);
    await call('screenshot');
    const hover = await call('hover', { x: region.x + 12, y: region.y + 12, holdMs: 60, observeAfter: true, region });
    assert.ok(hover.observed && hover.clickable);
    const start = performance.now();
    const result = await call('draw', { activity: '绘制喷水的小象', strokes, region, observeAfter: true });
    const totalMs = Math.round(performance.now() - start);
    assert.ok(result.performed && result.observed && result.released && result.strokeCount === strokes.length, JSON.stringify(result));
    assert.equal(result.samples, samples.reduce((total, line) => total + line.length - 1, 0));
    const pixels = await gray(last);
    const image = file + '-' + name + '.png';
    fs.writeFileSync(image, last);
    // Check continuous coverage of the actual brush mark, including curves
    // and tiny ellipses. Do not accept a faster run that dropped points.
    const inkAt = (x, y) => {
      for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) {
        if (pixels[(y + j) * region.width + x + i] < 180) return true;
      }
      return false;
    };
    let missing = 0, checked = 0;
    for (const line of samples) for (let n = 1; n < line.length; n++) {
      const a = line[n - 1], b = line[n];
      const len = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y));
      for (let i = 0; i <= len; i++) {
        checked++;
        if (!inkAt(Math.round(a.x + (b.x - a.x) * i / len), Math.round(a.y + (b.y - a.y) * i / len))) missing++;
      }
    }
    const ink = pixels.reduce((sum, pixel) => sum + Number(pixel < 180), 0);
    if (!reference || reference.strokes !== strokes.length) reference = { strokes: strokes.length, pixels };
    const maskDiff = pixels.reduce((sum, pixel, index) => sum + Number((pixel < 180) !== (reference.pixels[index] < 180)), 0);
    const row = { name, totalMs, ...control.elapsed(), strokes: strokes.length, samples: result.samples, checked, missing, ink, maskDiff };
    console.log(row);
    report.runs.push(row);
    fs.writeFileSync(file + '.json', JSON.stringify(report, null, 2));
    await undo(call);
    assert.equal(missing, 0, 'Missing real brush marks');
    assert.ok(maskDiff < ink * .01, 'Brush coverage changed by more than 1%');
  } finally { control.dispose(); }
}
const baseline = process.argv[2];
if (baseline) {
  assert.ok(path.resolve(baseline).startsWith(path.resolve('tmp') + path.sep));
  report.baseline = path.basename(baseline);
}
await setup();
const order = baseline ? ['before', 'after', 'after', 'before', 'before', 'after'] : ['after'];
for (const name of order) await run(name, name === 'before' ? baseline : '.');
// A separate, denser drawing exercises real input past the previous
// 40-stroke cutoff. It is excluded from the paired timings.
for (let i = 0; i < 7; i++) {
  const x = Math.round(region.width * (i + 1) / 8), y = region.height - 12;
  for (const dx of [-10, 0, 10]) {
    strokes.push('M' + x + ' ' + y + ' Q' + x + ' ' + (y - 9) + ' ' + (x + dx) + ' ' + (y - (dx ? 13 : 20)));
  }
}
assert.equal(strokes.length, 45);
samples = planStrokes(strokes, { ...region, x: 0, y: 0 });
await run('extended', '.');
guard();
assert.ok(close(hwnd, 16, 0, 0));
await wait(600);
// Some Paint builds prompt even after Undo restored every pixel. Only
// dismiss the prompt on our own blank document with no Undo history.
if (owner(hwnd, pid)) {
  guard();
  const control = await loadVersion('.');
  try {
    await control.call('list');
    const tree = await control.call('inspect', { depth: 16, observeAfter: true });
    const ui = flatten(tree.windows.find(w => w.hwnd === hwnd).elements).filter(e => !e.isOffscreen && e.width > 0);
    const no = ui.find(e => e.automationId === 'SecondaryButton' && /^(不保存|Don.t save)$/i.test(e.name));
    assert.ok(no && ui.some(e => /^(撤消|Undo)$/i.test(e.name) && !e.isEnabled));
    guard();
    await control.call('click', { x: Math.floor(no.x + no.width / 2) - tree.origin.x,
      y: Math.floor(no.y + no.height / 2) - tree.origin.y });
    await wait(650);
    assert.ok(!owner(hwnd, pid));
  } finally { control.dispose(); }
}
console.log('PASS real Windows Paint, same geometry and complete brush coverage, canvas restored');
