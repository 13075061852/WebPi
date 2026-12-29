// Windows 11 Paint, interactive, on an idle desktop. Never reuse an existing
// process, open a user's file, or dismiss a save prompt. Run GUI tests serially.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import koffi from 'koffi';
import sharp from 'sharp';
import { createDesktopControl } from '../../src/main/desktop/desktop-control.mjs';
import { createDesktopEngine } from '../../src/main/desktop/desktop-engine.mjs';
import { createDesktopFrames } from '../../src/main/desktop/desktop-frames.mjs';
import { createDesktopUia } from '../../src/main/desktop/desktop-uia.mjs';
import { createDesktopWindow } from '../../src/main/desktop/desktop-window.mjs';

assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
const user = koffi.load('user32.dll');
const dpiContext = user.func('intptr_t SetThreadDpiAwarenessContext(intptr_t)');
const dpiOf = user.func('uint GetDpiForWindow(uintptr_t)');
const owner = user.func('uint GetWindowThreadProcessId(uintptr_t, void*)');
const hung = user.func('int IsHungAppWindow(uintptr_t)');
const ping = user.func('intptr_t SendMessageTimeoutW(uintptr_t, uint, uintptr_t, intptr_t, uint, uint, void*)');
const close = user.func('int PostMessageW(uintptr_t, uint, uintptr_t, intptr_t)');
const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
function paintProcesses() {
  const script = [
    "$apps = @('mspaint','paint') | ForEach-Object { [Diagnostics.Process]::GetProcessesByName($_) }",
    'ConvertTo-Json -Compress -InputObject @($apps | ForEach-Object {',
    '  @{ pid = $_.Id; started = ([DateTimeOffset]$_.StartTime).ToUnixTimeMilliseconds() }',
    '})',
  ].join('\n');
  return JSON.parse(execFileSync(powershell, ['-NoProfile','-NonInteractive','-Command',script],
    { encoding: 'utf8', windowsHide: true, timeout: 5000 }));
}

const tools = process.env.HALO_PACKAGED_EXE && path.join(path.dirname(process.env.HALO_PACKAGED_EXE), 'resources/desktop-tools');
const file = tools ? path.join(tools, 'halo-desktop.exe') : path.resolve('build/generated/halo-desktop.exe');
const output = path.resolve('test/results/desktop-paint-color' + (tools ? '-packaged' : ''));
const native = createDesktopWindow();
const session = 'paint-edit-colors';
const signal = AbortSignal.timeout(65000);
const desktop = createDesktopControl({ getSessionId: () => session,
  createWindow: () => native, engine: createDesktopEngine({ file }),
  frames: createDesktopFrames({ file }), uia: createDesktopUia({ file }) });
const report = { at: new Date().toISOString(), packagedHelper: !!tools, responsesMs: {} };
const pid = new Uint32Array(1);
let hwnd, processId, scale, origin;

function guard() {
  signal.throwIfAborted();
  assert.ok(hwnd && owner(hwnd, pid) && pid[0] === processId && native.foreground() === hwnd,
    'Paint lost foreground or identity');
  assert.match(native.title(hwnd), /^(无标题 - 画图|Untitled - Paint)$/i, 'Paint no longer holds an untouched test document');
  assert.ok(native.canCapture(hwnd));
}

function responsive(phase) {
  guard();
  const start = performance.now();
  assert.equal(hung(hwnd), 0, phase + ' IsHungAppWindow');
  // WM_NULL, SMTO_BLOCK | SMTO_ABORTIFHUNG | SMTO_ERRORONEXIT.
  assert.ok(ping(hwnd, 0, 0, 0, 0x23, 1500, new BigUint64Array(1)), phase + ' WM_NULL timed out');
  report.responsesMs[phase] = +(performance.now() - start).toFixed(2);
  guard();
}

async function call(action, args) {
  if (hwnd) guard();
  const reply = await desktop.control(session, { action, ...(hwnd && { hwnd }), ...args }, signal);
  if (hwnd) guard();
  const data = JSON.parse(reply.content[0].text);
  assert.ok(!data.needsReview && !data.completedByUser, action + ' interrupted');
  if (['batch','click'].includes(action)) assert.ok(data.performed, action + ' not completed');
  if (action === 'open') return { data };
  assert.ok(data.clickable && reply.content[1]?.mimeType === 'image/png', action + ' missing clean frame');
  if (args?.observeAfter) assert.equal(data.observed, true);
  const png = Buffer.from(reply.content[1].data, 'base64');
  const { data: pixels, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  assert.equal(info.channels, 3);
  if (data.origin) origin ??= data.origin;
  assert.ok(origin && width === origin.width && height === origin.height, 'Unexpected Paint geometry');
  if (data.origin) assert.deepEqual(data.origin, origin);
  return { data, png, width, height, rgb(x, y) {
    const i = (Math.round(y) * width + Math.round(x)) * 3;
    return [pixels[i], pixels[i + 1], pixels[i + 2]];
  } };
}

function validateBlank(frame) {
  // A clean white patch around the centre must reappear after Cancel.
  const { width, height, rgb } = frame;
  for (let y = -36; y <= 36; y += 3) for (let x = -100; x <= 100; x += 4) {
    assert.ok(rgb(width / 2 + x, height * 0.56 + y).every(v => v > 248), 'Non-blank canvas or modal still open');
  }
}

function wheel({ rgb, width, height }) {
  // Paint's ribbon rearranges groups as the window shrinks. Locate the wheel
  // by hue order and white centre, independently of the UIA depth and locale.
  const r = Math.round(9 * scale);
  const matches = [];
  for (let y = Math.round(70 * scale); y < Math.min(height, 164 * scale); y++) {
    for (let x = Math.round(width * 0.35); x < width - r; x++) {
      const [red, g, b] = rgb(x - r, y);
      if (red < 210 || g > 100 || b > 100) continue;
      const [a, green, c] = rgb(x, y - r);
      const [d, e, blue] = rgb(x + r, y);
      const [f, h, violet] = rgb(x, y + r);
      if (green > 210 && a < 200 && c < 120 && d < 145 && e > 165 && blue > 205 &&
          f > 50 && f < 220 && h < 105 && violet > 210 && rgb(x, y).every(v => v > 185)) matches.push({ x, y });
    }
  }
  assert.ok(matches.length && matches.every(p => Math.hypot(p.x - matches[0].x, p.y - matches[0].y) < r),
    'No unique Edit colors wheel on the ribbon');
  return matches[Math.floor(matches.length / 2)];
}

function locateDialog({ width, height, rgb }) {
  // Use the top edge of the 256-DIP colour spectrum as the origin. Require
  // its ordered red/green/cyan/blue ramp and the centred dialog geometry.
  const originX = width / 2 - 309 * scale;
  for (let y = Math.round(height / 2 - 285 * scale); y <= height / 2 - 210 * scale; y++) {
    for (let x = Math.round(originX - 10 * scale); x <= originX + 10 * scale; x++) {
      const [red, g, b] = rgb(x, y);
      if (red < 215 || g > 85 || b > 85) continue;
      const point = (dx, dy) => ({ x: Math.round(x + dx * scale), y: Math.round(y + dy * scale) });
      const pixel = (dx, dy) => rgb(x + dx * scale, y + dy * scale);
      const [a, green, c] = pixel(85, 4), [d, e, cyan] = pixel(128, 4), [f, h, blue] = pixel(170, 4);
      if (green > 210 && a < 80 && c < 80 && d < 80 && e > 210 && cyan > 210 &&
          f < 80 && h < 80 && blue > 210 && pixel(248, 4)[0] > 210) {
        const hex = point(425, 15), cancel = point(466, 537);
        assert.ok(cancel.y + 12 * scale < height && cancel.x < width);
        return { hex, cancel, pixel };
      }
    }
  }
  throw Error('Edit colors spectrum was not found');
}

function checkPoint(point) {
  guard();
  assert.ok(native.hit(hwnd, origin.x + point.x, origin.y + point.y), 'Target is obscured');
}

const dpi = dpiContext(-4);
try {
  assert.ok(dpi);
  assert.equal(paintProcesses().length, 0, 'Close all Paint instances before this test');
  const began = Date.now();
  const { data: opened } = await call('open', { app: 'paint' });
  assert.ok(opened.launched && opened.focused && opened.clickable, 'A new blank Paint window is required');
  hwnd = opened.hwnd;
  assert.ok(owner(hwnd, pid));
  processId = pid[0];
  const running = paintProcesses();
  assert.ok(running.length === 1 && running[0].pid === processId && running[0].started >= began,
    'Refusing to use an existing Paint process');
  responsive('opened');
  scale = dpiOf(hwnd) / 96;
  assert.ok(scale >= 1 && scale <= 3);
  // Do not warm up full UI Automation: it changes the failure being tested.
  const blank = await call('inspect', { inspectMode: 'basic', depth: 5, observeAfter: true });
  validateBlank(blank);
  const icon = wheel(blank);
  checkPoint(icon);
  report.wheel = icon;
  report.size = [blank.width, blank.height];
  await call('click', { ...icon, observeAfter: true });
  const first = await call('inspect', { inspectMode: 'basic', depth: 8, observeAfter: true });
  assert.equal(first.data.screenshotOnly, true);
  responsive('onOpenDialog');
  await wait(4000, undefined, { signal });
  responsive('beforeModalInspect');
  const modal = await call('inspect', { inspectMode: 'basic', depth: 8, observeAfter: true });
  const row = modal.data.windows.find(w => w.hwnd === hwnd);
  assert.equal(modal.data.screenshotOnly, true);
  assert.deepEqual(row?.elements, [], 'Paint dialog must use screenshot-only observation');
  const before = locateDialog(modal);
  const full = await call('inspect', { inspectMode: 'full', depth: 16, observeAfter: true });
  assert.equal(full.data.screenshotOnly, true);
  assert.deepEqual(locateDialog(full).hex, before.hex);
  responsive('afterModalInspect');
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output + '-before.png', modal.png);
  checkPoint(before.hex);
  const typed = await call('batch', { observeAfter: true, pace: 'normal', steps: [
    { action: 'click', ...before.hex }, { action: 'key', key: 'ctrl+a' },
    { action: 'type', text: 'FAF3E2', inputMode: 'keyboard' },
  ] });
  assert.equal(typed.data.completed, 3);
  await wait(450, undefined, { signal });
  responsive('afterInput');
  const changed = await call('screenshot');
  const after = locateDialog(changed);
  assert.deepEqual(after.hex, before.hex);
  let matches = 0, previous = 0;
  for (let y = 8; y < 248; y += 4) for (let x = 274; x < 306; x += 4) {
    const beige = ([r, g, b]) => Math.abs(r - 250) <= 3 && Math.abs(g - 243) <= 3 && Math.abs(b - 226) <= 3;
    if (beige(after.pixel(x, y))) matches++;
    if (beige(before.pixel(x, y))) previous++;
  }
  fs.writeFileSync(output + '-after.png', changed.png);
  assert.ok(matches > 120 && previous === 0, 'The real color preview did not change to #FAF3E2');
  report.previewSamples = matches;
  checkPoint(after.cancel);
  await call('click', { ...after.cancel, observeAfter: true });
  await wait(550, undefined, { signal });
  responsive('afterCancel');
  const restored = await call('inspect', { inspectMode: 'full', depth: 16, observeAfter: true });
  assert.ok(restored.data.windows[0].elements.length && !restored.data.screenshotOnly);
  validateBlank(restored);
  assert.deepEqual(wheel(restored), icon);
  guard();
  desktop.revoke();
  guard();
  assert.ok(close(hwnd, 0x10, 0, 0), 'Could not request normal Paint close');
  for (let i = 0; i < 50 && owner(hwnd, pid) && pid[0] === processId; i++) await wait(100);
  assert.ok(!owner(hwnd, pid) || pid[0] !== processId, 'Paint did not close normally');
  fs.writeFileSync(output + '.json', JSON.stringify({ ...report, passed: true }, null, 2) + '\n');
  console.log('PASS new Paint, Edit colors, responsive screenshot-only inspection, real hex input and Cancel', report);
} finally {
  // On failure leave the window and document alone. Never kill a process.
  desktop.revoke();
  if (dpi) dpiContext(dpi);
}
