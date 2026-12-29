// Windows x64. Real overlapping WinForms windows, no requests against other
// HWNDs. Validate the occluded marker before saving any background image.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import koffi from 'koffi';
import { createDesktopControl } from '../../src/main/desktop/desktop-control.mjs';
import { createDesktopEngine } from '../../src/main/desktop/desktop-engine.mjs';
import { createDesktopFrames } from '../../src/main/desktop/desktop-frames.mjs';
import { decodePatch } from '../../src/main/desktop/desktop-observation.mjs';
import { createDesktopUia } from '../../src/main/desktop/desktop-uia.mjs';
import { createDesktopWindow } from '../../src/main/desktop/desktop-window.mjs';
import { startDesktopTarget, until } from './desktop-target.mjs';

assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
const tools = process.env.HALO_PACKAGED_EXE && path.join(path.dirname(process.env.HALO_PACKAGED_EXE), 'resources/desktop-tools');
const file = tools ? path.join(tools, 'halo-desktop.exe') : path.resolve('build/generated/halo-desktop.exe');
assert.ok(fs.existsSync(file), 'Build the desktop helper before testing');
const results = path.resolve('test/results'), suffix = tools ? '-packaged' : '';
const user = koffi.load('user32.dll');
const owner = user.func('uint GetWindowThreadProcessId(uintptr_t, void*)');
const className = user.func('int GetClassNameW(uintptr_t, void*, int)');
const foreground = user.func('uintptr_t GetForegroundWindow()');
const at = user.func('uintptr_t WindowFromPoint(int64_t)');
const setDpi = user.func('intptr_t SetThreadDpiAwarenessContext(intptr_t)');
const signal = AbortSignal.timeout(60000);
const native = createDesktopWindow();
const engine = createDesktopEngine({ file });
const samples = [], actions = [];
const frames = createDesktopFrames({ file, onSample: sample => samples.push(sample) });
const uia = createDesktopUia({ file, onSample: sample => actions.push(sample) });
const temp = fs.realpathSync.native(os.tmpdir());
const dir = fs.mkdtempSync(path.join(temp, 'halo-background-'));
const report = { at: new Date().toISOString(), packagedHelpers: !!tools, rounds: 7,
  method: 'Background controller call through PNG and base64. Marker and window state checked outside timing.' };
let fixture, desktop, activations;
const dpi = setDpi(-4);

function identity(hwnd) {
  const pid = new Uint32Array(1), name = Buffer.alloc(512);
  const n = className(hwnd, name, 256);
  assert.ok(n && owner(hwnd, pid) && pid[0] === fixture.pid, 'Fixture identity changed');
  return { hwnd, processId: pid[0], className: name.toString('utf16le', 0, n * 2) };
}
function assertMarker({ pixels, rect }, region) {
  for (let y = region.y; y < region.y + region.height; y++) {
    for (let x = region.x; x < region.x + region.width; x++) {
      const i = 3 * (y * rect.width + x);
      assert.ok(pixels[i] === 35 && pixels[i + 1] === 147 && pixels[i + 2] === 103,
        'Background capture missed the occluded green marker');
    }
  }
}

try {
  assert.ok(dpi, 'Per-monitor DPI required');
  fixture = await startDesktopTarget(dir);
  const [first, second] = fixture.state().map(win => identity(win.hwnd));
  fixture.command('cover0');
  await until(() => {
    const [back, front] = fixture.state();
    return back.panelHwnd && front.panelHwnd && front.inputFocused && foreground() === second.hwnd;
  }, 'occluding window has focus');
  activations = fixture.state()[0].activations;
  const guard = () => {
    signal.throwIfAborted();
    const [back, front] = fixture.state();
    assert.deepEqual(identity(back.hwnd), first);
    assert.deepEqual(identity(front.hwnd), second);
    assert.equal(foreground(), second.hwnd, 'Background operation changed the foreground window');
    assert.equal(native.focus(second.hwnd), front.fieldHwnd);
    assert.equal(back.activations, activations, 'Background target briefly obtained focus');
    assert.equal(front.text, '');
    assert.equal(front.clicks, 0);
  };
  guard();
  const fallback = native.list(signal);
  for (const target of [first, second]) {
    const match = fallback.find(row => row.hwnd === target.hwnd);
    assert.ok(match && match.processId === fixture.pid && match.className === target.className &&
      match.isForeground === (target === second), 'Window discovery must work during helper restart');
  }
  const rect = native.read(first).rect, target = { ...first, ...rect };
  const region = { x: Math.floor(rect.width / 2) - 32, y: Math.floor(rect.height / 2) - 14, width: 64, height: 28 };
  const occluded = () => {
    guard();
    const marker = fixture.state()[1].panelHwnd;
    identity(marker);
    for (const x of [region.x, region.x + region.width - 1]) for (const y of [region.y, region.y + region.height - 1]) {
      const point = (BigInt(rect.y + y) << 32n) | BigInt((rect.x + x) >>> 0);
      assert.equal(at(point), marker, 'Foreground fixture must cover the whole test crop');
    }
  };
  occluded();
  desktop = createDesktopControl({
    getSessionId: () => 'background', frames, uia,
    // Restrict discovery to the known target and disable unrelated overlays.
    engine: { ...engine, list: async () => { guard(); return [await engine.state(first, signal)]; } },
    createWindow: () => ({ ...native, show() {}, hide() {} }),
    createCapture: () => assert.fail('Never use screen capture on a background window'),
  });
  const call = async (action, options = {}) => {
    guard();
    const output = await desktop.control('background', { action, hwnd: first.hwnd, ...options }, signal);
    guard();
    return { data: JSON.parse(output.content[0].text), image: output.content[1] };
  };
  const [listed] = (await call('list')).data;
  assert.equal(listed.hwnd, first.hwnd);
  assert.equal(listed.isForeground, false);

  async function screenshot(cropped) {
    occluded();
    const count = samples.length;
    const begin = performance.now();
    const { data, image } = await call('screenshot', cropped ? { region } : {});
    const elapsed = +(performance.now() - begin).toFixed(2);
    occluded();
    assert.equal(samples.length, count + 1);
    assert.deepEqual(samples.at(-1), { op: 'captureWindow', native: true });
    assert.equal(data.clickable, false);
    assert.deepEqual(data.region, cropped ? region : undefined);
    const size = cropped ? region : rect;
    assert.equal(data.width, size.width);
    assert.equal(data.height, size.height);
    assert.equal(image.mimeType, 'image/png');
    const png = Buffer.from(image.data, 'base64');
    assertMarker(await decodePatch(size, png), cropped ? { ...region, x: 0, y: 0 } : region);
    return { elapsed, png };
  }
  fs.mkdirSync(results, { recursive: true });
  report.firstMs = (await screenshot(false)).elapsed;
  const times = { full: [], crop: [] };
  for (let i = 0; i < report.rounds; i++) {
    for (const kind of i % 2 ? ['crop', 'full'] : ['full', 'crop']) {
      const { elapsed, png } = await screenshot(kind === 'crop');
      times[kind].push(elapsed);
      if (!i) fs.writeFileSync(path.join(results, 'desktop-background-' + kind + suffix + '.png'), png);
    }
  }
  report.timingsMs = times;
  report.medianMs = Object.fromEntries(Object.entries(times).map(([kind, values]) =>
    [kind, [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]]));
  for (const mismatch of [{ className: 'NoSuchFixture' }, { processId: process.pid }, { x: rect.x + 1 }, { height: rect.height - 1 }]) {
    await assert.rejects(frames.captureWindow({ ...target, ...mismatch }, signal), /变化|重新观察/);
  }
  await assert.rejects(frames.captureWindow({ ...second, ...native.read(second).rect }, signal), /变化|重新观察/);
  await assert.rejects(call('type', { text: 'must not be sent' }), /失焦|前台/);
  assert.equal(actions.length, 0);
  const text = '后台测试 0123';
  assert.ok((await call('fill', { selector: 'NoteInput', text })).data.performed);
  await until(() => { guard(); return fixture.state()[0].text === text; }, 'background value');
  const tree = (await call('inspect', { selector: 'NoteInput' })).data;
  assert.equal(tree.windows[0].elements[0].value, text);
  assert.equal((await call('invoke', { selector: 'ApplyButton' })).data.performedAction, 'invoke');
  await until(() => { guard(); return fixture.state()[0].clicks === 1; }, 'one background click');
  assert.deepEqual(actions.map(s => [s.op, s.committed, s.ok]), [
    ['fill', true, true], ['inspectFull', false, true], ['invoke', true, true],
  ]);
  for (const protect of [true, false]) {
    fixture.command(protect ? 'protect0' : 'unprotect0');
    await until(() => {
      const status = fixture.state()[0].protection;
      assert.notEqual(status, -1, 'Windows could not set display affinity on test target');
      return status === Number(protect);
    }, 'protect/unprotect fixture');
    assert.equal(native.canCapture(first.hwnd), !protect);
    if (protect) {
      await assert.rejects(frames.captureWindow(target, signal), /保护/);
      await assert.rejects(call('screenshot'), /保护/);
      await assert.rejects(call('fill', { selector: 'NoteInput', text: 'forbidden' }), /保护/);
      assert.equal(actions.length, 3);
    }
  }
  await screenshot(true);
  fixture.command('minimize0');
  await until(() => fixture.state()[0].state === 'Minimized', 'minimized background fixture');
  await assert.rejects(frames.captureWindow(target, signal), /变化|重新观察/);
  await assert.rejects(call('screenshot'), /不可见|还原/);
  await sleep(120);
  guard();
  assert.equal(fixture.state()[0].clicks, 1);
  assert.equal(fixture.state()[0].text, text);
  const output = path.join(results, 'desktop-background' + suffix + '.json');
  fs.writeFileSync(output, JSON.stringify({ ...report, passed: true, captures: samples.length, activations: 0, clicks: 1 }, null, 2) + '\n');
  console.log('PASS occluded background PNG, crop, stale geometry, protection, background actions, no focus theft', report.medianMs);
} finally {
  desktop?.revoke();
  engine.dispose();
  uia.dispose();
  frames.dispose();
  if (dpi) setDpi(dpi);
  try { await fixture?.stop(); } finally {
    assert.equal(path.dirname(dir), temp);
    assert.equal(fs.realpathSync.native(dir), dir);
    assert.ok(path.basename(dir).startsWith('halo-background-'));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}
