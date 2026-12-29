// Windows x64 interactive desktop only. Keep the real input, observation and
// rendering paths. The second actor injects into verified disposable forms.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import koffi from 'koffi';
import sharp from 'sharp';
import { createDesktopControl } from '../../src/main/desktop/desktop-control.mjs';
import { createDesktopEngine } from '../../src/main/desktop/desktop-engine.mjs';
import { createDesktopFrames } from '../../src/main/desktop/desktop-frames.mjs';
import { createDesktopWindow } from '../../src/main/desktop/desktop-window.mjs';
import { createDesktopPointer } from '../../src/main/desktop/desktop-pointer.mjs';
import { createDesktopKeyboard } from '../../src/main/desktop/desktop-keyboard.mjs';
import { createPointerOverlay } from '../../src/main/desktop/desktop-pointer-overlay.mjs';
import { createFixtureCapture, startDesktopTarget, until } from './desktop-target.mjs';

assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
assert.ok(fs.existsSync('build/generated/halo-desktop.exe'), 'Run npm run build:desktop first');
const user = koffi.load('user32.dll');
const foreground = user.func('uintptr_t GetForegroundWindow()');
const owner = user.func('uint GetWindowThreadProcessId(uintptr_t, void*)');
const at = user.func('uintptr_t WindowFromPoint(int64_t)');
const metric = user.func('int GetSystemMetrics(int)');
const send = user.func('uint SendInput(uint, void*, int)');
const native = createDesktopWindow();
const engine = createDesktopEngine();
const frameReads = [];
const frames = process.argv.includes('--native') ? createDesktopFrames({onSample: read => frameReads.push(read)}) : null;
const overlay = createPointerOverlay();
const keyboard = createDesktopKeyboard();
const clip = await createFixtureCapture();
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-handoff-'));
const session = 'handoff-fixture';
const report = {};
const colors = { yield: 0xa85205, resume: 0x087a55, review: 0x6e46ba };
const snapshots = new Map();
const stop = new AbortController();
const escapes = [];
let target, primary, secondary, action;

function guard(win, point) {
  const pid = new Uint32Array(1);
  assert.ok(owner(win.hwnd, pid) && pid[0] === target.pid && foreground() === win.hwnd,
    'Fixture lost focus or identity, stopping without reclaiming the desktop');
  if (point) assert.ok(native.hit(win.hwnd, point.x, point.y), 'Fixture is covered or moved');
}

const button = win => ({ x: win.buttonX, y: win.buttonY });
const field = win => ({ x: win.buttonX + 160, y: win.buttonY - 46 });
const absolute = (win, point) => ({ x: win.x + point.x, y: win.y + point.y });
function requireControl(win, point, handle) {
  guard(win, point);
  assert.equal(at((BigInt(point.y) << 32n) | BigInt(point.x >>> 0)), handle);
}

// All test input except the paired release is guarded. Never leave a held
// mouse button or Escape key behind, even on cancellation or loss of focus.
function inject(flags, escape = false, point = undefined) {
  const packet = Buffer.alloc(40);
  if (escape) {
    packet.writeUInt32LE(1);
    packet.writeUInt16LE(27, 8);
  }
  if (point) {
    packet.writeInt32LE(Math.floor((point.x - metric(76) + 0.5) * 65536 / metric(78)), 8);
    packet.writeInt32LE(Math.floor((point.y - metric(77) + 0.5) * 65536 / metric(79)), 12);
  }
  packet.writeUInt32LE(flags, escape ? 12 : 20);
  assert.equal(send(1, packet, packet.length), 1, 'Test input rejected by Windows');
}

function moveAway(win, expected) {
  const destination = absolute(win, field(win));
  requireControl(win, destination, win.fieldHwnd);
  const input = native.userInput();
  assert.deepEqual(input.point, expected, 'Unexpected external pointer movement during test');
  assert.ok(!input.held && !input.escape);
  inject(0xc001, false, destination);
  assert.deepEqual(native.userInput().point, destination);
  return destination;
}

async function helpClick(win, point) {
  requireControl(win, point, win.buttonHwnd);
  const input = native.userInput();
  assert.ok(!input.held && !input.escape);
  assert.deepEqual(input.point, point);
  inject(2);
  try { await sleep(145); } finally { inject(4); }
}

// DwmFlush + BitBlt in the same show call allows us to inspect short-lived
// review states. Save only the title strip of the focused fixture window.
function observeStatus(hwnd, frame, status) {
  native.show(hwnd, frame, status);
  const phase = status?.phase;
  if (!action || !Object.hasOwn(colors, phase) || hwnd !== action.win.hwnd || foreground() !== hwnd) return;
  action.waited = true;
  const key = (hwnd === primary.hwnd ? 'normal-' : 'short-') + phase;
  if (snapshots.has(key)) return;
  guard(action.win);
  const win = target.state().find(row => row.hwnd === hwnd);
  if (!win?.focused) return;
  const image = clip(win, frame.x - win.x, frame.y - win.y, frame.width, Math.min(110, frame.height));
  guard(win);
  let count = 0;
  for (let i = 0; i < image.buffer.length; i += 4) {
    if ((image.buffer.readUInt32LE(i) & 0xffffff) === colors[phase]) count++;
  }
  if (count > 180) snapshots.set(key, image);
}

function draw(frame) {
  overlay.draw(frame);
  if (!action) return;
  if (frame.phase === 'down') {
    action.downs.push(performance.now());
    action.origins.push({ ...frame.point });
  }
  if (action.work || !action.trigger(frame, action)) return;
  const task = action;
  task.work = task.intervene(task.win, frame.point, task).catch(error => {
    task.error = error;
    stop.abort();
  });
}

const desktop = createDesktopControl({
  engine, frames,
  getSessionId: () => session,
  onEscape: id => escapes.push(id),
  createWindow: () => ({ ...native, show: observeStatus }),
  createPointer: () => createDesktopPointer(undefined, { draw, hide: overlay.hide }),
});
async function call(win, args) {
  guard(win);
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(15000)]);
  return JSON.parse((await desktop.control(session, { hwnd: win.hwnd, ...args }, signal)).content[0].text);
}
async function prepare(win, region = undefined) {
  const listed = await call(win, { action: 'list' });
  assert.ok(listed.some(item => item.hwnd === win.hwnd && item.isForeground));
  assert.ok((await call(win, { action: 'screenshot', region })).clickable);
}
async function interrupt(win, args, intervene, trigger = frame => frame.phase === 'aim', region = undefined) {
  await prepare(win, region);
  const task = action = { win, intervene, trigger, downs: [], origins: [] };
  try {
    const result = await call(win, { pace: 'careful', ...args });
    return { result, task };
  } finally {
    await task.work;
    action = undefined;
    if (task.error) throw task.error;
    assert.ok(task.work, 'Did not exercise the requested point in the live gesture');
  }
}

async function focus(win) {
  guard(win === primary ? secondary : primary);
  target.command(win === primary ? 'focus0' : 'focus1');
  await until(() => foreground() === win.hwnd && target.state().some(item =>
    item.hwnd === win.hwnd && item.focused && item.inputFocused), 'focus peer fixture');
  guard(win);
}
function current(win) { return target.state().find(item => item.hwnd === win.hwnd); }

async function enterAsUser(win, text, replace = false) {
  const validate = () => {
    requireControl(win, absolute(win, field(win)), win.fieldHwnd);
    assert.equal(native.focus(win.hwnd), win.fieldHwnd);
  };
  const enter = args => keyboard({ args, hwnd: win.hwnd, signal: stop.signal, validate });
  if (replace) await enter({ action: 'key', key: 'ctrl+a' });
  await enter({ action: 'type', text });
  await until(() => current(win).text === text, 'actual user Unicode echo');
}

async function testInk(win) {
  guard(win);
  target.command('ink0');
  await until(() => current(win).inkMode, 'fixture ink input enabled');
  await sleep(100);
  const region = { x: win.padX - 230, y: win.padY - 90, width: 460, height: 180 };
  const origin = absolute(win, region);
  const local = (x, y) => ({ x: origin.x + x, y: origin.y + y });
  for (const corner of [local(0, 0), local(459, 179)]) requireControl(win, corner, win.padHwnd);
  const strokes = ['M 20 104 Q 75 16 130 104', 'M 164 88 L 314 88', 'E 379 90 39 46'];
  const trigger = (frame, task) => frame.phase === 'draw' && task.downs.length === 2 &&
    frame.point.x >= origin.x + 204 && frame.point.x <= origin.x + 300;
  const { task, result } = await interrupt(win, { action: 'draw', strokes }, async (form, point, step) => {
    // Move back five pixels on top of the line that was just drawn. The pen
    // belongs to the controller, which must release it before yielding.
    const back = { x: point.x - 5, y: point.y };
    requireControl(form, point, win.padHwnd);
    requireControl(form, back, win.padHwnd);
    const input = native.userInput();
    assert.ok(input.held && !input.escape);
    assert.deepEqual(input.point, point);
    step.interruptedAt = { ...point };
    inject(0xc001, false, back);
    step.movedAt = performance.now();
    assert.deepEqual(native.userInput().point, back);
    await sleep(300);
    guard(form);
    assert.ok(!native.userInput().held, 'Pen must not stay down during the idle grace period');
    assert.equal(current(form).inkEnds, 2);
  }, trigger, region);
  assert.equal(result.performed, true, JSON.stringify(result));
  assert.equal(result.strokeCount, 3);
  assert.ok(task.waited && task.downs[2] - task.movedAt >= 1500);
  assert.deepEqual(task.origins, [local(20, 104), local(164, 88), task.interruptedAt, local(418, 90)],
    'Only the interrupted stroke may have an additional pen-down, at its continuation point');
  await until(() => current(win).inkStarts === 4 && current(win).inkEnds === 4, 'four balanced physical pen strokes');
  guard(win);
  const image = clip(current(win), region.x, region.y, region.width, region.height);
  guard(win);
  snapshots.set('ink', image);
  for (const [x, y] of [[20, 104], [75, 60], [130, 104], [164, 88], [314, 88], [418, 90], [340, 90], [379, 44], [379, 136]]) {
    assert.equal(image.buffer.readUInt32LE((y * image.width + x) * 4) & 0xffffff, 0x2155aa, 'Missing ink at ' + x + ',' + y);
  }
  report.ink = { strokes: result.strokeCount, penDowns: task.downs.length, resumedAtX: task.interruptedAt.x - origin.x };
  console.log('PASS interrupted mid-stroke, pen released, continued without retracing the first stroke or restarting the line');
}

async function evidence() {
  for (const [key, { buffer, width, height }] of snapshots) {
    for (let i = 0; i < buffer.length; i += 4) {
      const blue = buffer[i];
      buffer[i] = buffer[i + 2];
      buffer[i + 2] = blue;
    }
    await sharp(buffer, { raw: { width, height, channels: 4 } }).png().toFile('test/results/handoff-' + key + '.png');
  }
}

try {
  fs.mkdirSync('test/results', { recursive: true });
  fs.writeFileSync(path.join(folder, 'show-apply-receipt'), '');
  target = await startDesktopTarget(folder);
  [primary, secondary] = target.state();
  const click = win => ({ action: 'click', ...button(win) });
  const moved = await interrupt(primary, click(primary), async (win, point, task) => {
    const first = moveAway(win, point);
    await sleep(550);
    const second = { ...first, x: first.x + 36 };
    requireControl(win, second, win.fieldHwnd);
    assert.deepEqual(native.userInput().point, first);
    inject(0xc001, false, second);
    task.movedAt = performance.now();
  });
  assert.equal(moved.result.performed, true);
  assert.equal(moved.task.downs.length, 1);
  const delay = Math.round(moved.task.downs[0] - moved.task.movedAt);
  assert.ok(delay >= 1500, 'Acted before idle grace period ended');
  await until(() => current(primary).clicks === 1, 'one resumed click');
  report.idleToButtonDownMs = delay;
  console.log('PASS pointer moved during aim, resumed after', delay, 'ms, one click');

  const text = '继续输入 Hello';
  const helped = await interrupt(primary, { action: 'batch', steps: [
    { ...click(primary), waitFor: 'Applied 2' },
    { action: 'click', ...field(primary) },
    { action: 'type', text, waitFor: text },
  ] }, helpClick);
  assert.equal(helped.result.performed, true, helped.result.stoppedReason);
  assert.equal(helped.result.completed, 3);
  assert.deepEqual(helped.result.completedByUser, [1]);
  await until(() => current(primary).text === text, 'AI continued after external receipt');
  assert.equal(current(primary).clicks, 2, 'Do not press Apply twice');
  report.receipt = { completed: helped.result.completed, completedByUser: helped.result.completedByUser };
  console.log('PASS user clicked Apply, AI observed receipt and completed remaining steps exactly once');

  await prepare(primary);
  const standalone = '单步填写 Ready';
  await enterAsUser(primary, standalone, true);
  const confirmed = await call(primary, { action: 'type', text: standalone });
  assert.equal(confirmed.performed, true, confirmed.message);
  assert.equal(confirmed.completedByUser, true);
  await sleep(170);
  assert.equal(current(primary).text, standalone);
  report.standalone = { completedByUser: confirmed.completedByUser };
  console.log('PASS standalone type recognized the user edit without appending another copy');
  await testInk(primary);

  await focus(secondary);
  await prepare(secondary);
  const typed = '用户填写 Test';
  await enterAsUser(secondary, typed);
  const focused = (await engine.list(stop.signal)).find(item => item.hwnd === secondary.hwnd && item.isForeground);
  assert.ok(focused);
  assert.equal(await engine.focusedText(focused, typed, stop.signal), true, 'Exact focused field value');
  assert.equal(await engine.focusedText(focused, typed + ' ', stop.signal), false, 'Do not trim input');
  assert.equal(await engine.focusedText(focused, typed.slice(1), stop.signal), false, 'No substring matching');
  const reply = await call(secondary, { action: 'batch', steps: [
    { action: 'type', text: typed, waitFor: typed }, click(secondary),
  ] });
  assert.equal(reply.performed, true, reply.stoppedReason);
  assert.deepEqual(reply.completedByUser, [1]);
  assert.equal(reply.completed, 2);
  await until(() => current(secondary).clicks === 1, 'AI applied user input');
  assert.equal(current(secondary).text, typed);
  report.typed = { completed: reply.completed, completedByUser: reply.completedByUser };
  console.log('PASS prefilled Unicode text not duplicated, next button applied once');

  const uncertain = await interrupt(secondary, { action: 'batch', steps: [
    click(secondary), { action: 'click', ...field(secondary) },
  ] }, helpClick);
  assert.equal(uncertain.result.performed, false);
  assert.equal(uncertain.result.needsReview, true);
  assert.equal(current(secondary).clicks, 2, 'Ambiguous external click must not be replayed');
  assert.equal(uncertain.task.downs.length, 0);
  report.ambiguous = { needsReview: uncertain.result.needsReview, extraClicks: uncertain.task.downs.length };
  console.log('PASS uncertain user click without receipt returned review, no second press');

  const switched = await interrupt(secondary, click(secondary), async (win, point) => {
    moveAway(win, point);
    await sleep(200);
    await focus(primary);
    for (let i = 0; i < 18; i++) {
      await sleep(100);
      guard(primary);
      assert.equal(current(secondary).clicks, 2);
    }
    await focus(secondary);
  });
  assert.equal(switched.result.performed, true);
  await until(() => current(secondary).clicks === 3, 'continued after foreground returned');
  assert.equal(switched.task.downs.length, 1);
  report.returned = true;
  console.log('PASS no focus theft while in peer window, resumed after switching back');

  const jitter = await interrupt(secondary, click(secondary), async (win, point) => {
    const onePixel = { ...point, x: point.x + 1 };
    requireControl(win, onePixel, win.buttonHwnd);
    assert.deepEqual(native.userInput().point, point);
    inject(0xc001, false, onePixel);
    assert.deepEqual(native.userInput().point, onePixel);
  });
  assert.equal(jitter.result.performed, true);
  assert.ok(!jitter.task.waited, 'Tiny drift must not cause a handoff');
  await until(() => current(secondary).clicks === 4, 'one click after tiny drift');
  console.log('PASS one-pixel jitter did not pause or redirect the click');

  let escaped;
  await assert.rejects(interrupt(secondary, click(secondary), async (win, point) => {
    const atField = moveAway(win, point);
    await sleep(350);
    requireControl(win, atField, win.fieldHwnd);
    assert.deepEqual(native.userInput().point, atField);
    escaped = performance.now();
    inject(0, true);
    try { await sleep(145); } finally { inject(2, true); }
  }), /Esc/i);
  report.escStopMs = Math.round(performance.now() - escaped);
  assert.ok(report.escStopMs < 1000, 'Escape must interrupt the pause');
  await sleep(1800);
  assert.deepEqual(escapes, [session]);
  await assert.rejects(call(secondary, { action: 'list' }), /Esc/i);
  assert.equal(current(secondary).clicks, 4, 'Escape must not auto-resume');
  assert.equal(target.border(secondary.hwnd), null);
  console.log('PASS Escape stops even during handoff and idle does not resume');
  for (const size of ['normal', 'short']) {
    for (const phase of Object.keys(colors)) assert.ok(snapshots.has(size + '-' + phase), 'Missing status ' + size + '-' + phase);
  }
  report.captures = [...snapshots.keys()];
  if (frames) {
    report.frameReads = Object.fromEntries(['capture','sample','checkInk'].map(op =>
      [op, frameReads.filter(read => read.op === op && read.native).length]));
    assert.ok(Object.values(report.frameReads).every(n => n > 0) && frameReads.every(read => read.native),
      'Expected native capture, live target comparisons and stroke checks without fallback');
    assert.equal(frames.running, false, 'Escape must release the frame helper');
    console.log('PASS native frame operations', report.frameReads);
  }
  fs.writeFileSync('test/results/desktop-handoff.json', JSON.stringify(report, null, 2));
  console.log('PASS real handoff indicators in regular and short windows');
} finally {
  desktop.revoke();
  await target?.stop();
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 6 });
  await evidence();
}
