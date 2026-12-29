// Windows x64, interactive desktop. Use --baseline <trusted pre-change checkout>.
// A borderless fixture displays the known pixels. Never save an unverified frame.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import koffi from 'koffi';
import sharp from 'sharp';
import { createDesktopFrames } from '../../src/main/desktop/desktop-frames.mjs';
import { createDesktopControl } from '../../src/main/desktop/desktop-control.mjs';
import { createDesktopWindow } from '../../src/main/desktop/desktop-window.mjs';
import { until } from './desktop-target.mjs';

assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
const { values: { baseline } } = parseArgs({ options: { baseline: { type: 'string' } } });
const source = name => path.resolve(baseline || '.', 'src/main/desktop', name + '.mjs');
const load = name => import(pathToFileURL(source(name)).href);
const { createDesktopCapture } = await load('desktop-capture');
const { decodePatch, comparePatch } = await load('desktop-observation');
const oldController = await load('desktop-control');
const oldWindow = await load('desktop-window');
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const rounds = 21, margin = 12;
const report = {
  at: new Date().toISOString(), rounds, node: process.version, baseline: baseline ? 'snapshot' : 'current-js',
  hashes: { capture: sha(source('desktop-capture')), observation: sha(source('desktop-observation')),
    oldControl: sha(source('desktop-control')), control: sha('src/main/desktop/desktop-control.mjs'),
    native: sha('build/generated/halo-desktop.exe'), bridge: sha('src/main/desktop/desktop-frames.mjs') },
  method: 'Wall ms on the same foreground fixture. Ordered first calls separate, then alternating or rotating order. Raw and PNG include capture, PNG encoding uses Sharp level 1. Ink includes previous PNG decode in each path. Validation outside timings.',
  responsiveness: 'Median maximum interval in ms between 1 ms timer callbacks, including initial and final intervals and OS scheduling. Also record time until each operation first returns control to the caller. Neither is renderer FPS.',
  cases: [],
};
const user = koffi.load('user32.dll');
const setDpi = user.func('intptr_t SetThreadDpiAwarenessContext(intptr_t)');
const getDpi = user.func('uint GetDpiForWindow(uintptr_t)');
const foreground = user.func('uintptr_t GetForegroundWindow()');
const show = user.func('int ShowWindowAsync(uintptr_t, int)');
const iconic = user.func('int IsIconic(uintptr_t)');
const owner = user.func('uint GetWindowThreadProcessId(uintptr_t, void*)');
const getClass = user.func('int GetClassNameW(uintptr_t, void*, int)');
const getRect = user.func('int GetWindowRect(uintptr_t, void*)');
const flush = koffi.load('dwmapi.dll').func('int DwmFlush()');
const temp = fs.realpathSync.native(os.tmpdir());
const dir = fs.mkdtempSync(path.join(temp, 'halo-frames-'));
const results = path.resolve('test/results');
const signal = AbortSignal.timeout(90000);
const frames = createDesktopFrames();
const legacy = createDesktopCapture();
const encode = ({ rect: { width, height }, pixels }) =>
  sharp(pixels, { raw: { width, height, channels: 3 } }).png({ compressionLevel: 1 }).toBuffer();
let child, exited;

// Never use a user's document, window, clipboard or proxy settings as a target.
// The two test sizes have opaque margins to exclude DWM corner decoration.
const host = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -Name Display -Namespace Frames -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern System.IntPtr SetThreadDpiAwarenessContext(System.IntPtr value);
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool ShowWindow(System.IntPtr hwnd, int cmd);
'@
[void][Frames.Display]::SetThreadDpiAwarenessContext([IntPtr](-4))
Add-Type -AssemblyName System.Windows.Forms
$dir = $env:TMP
$form = [Windows.Forms.Form]::new()
$form.Text = 'Halo test - frame parity'
$form.AutoScaleMode = 'None'
$form.FormBorderStyle = 'None'
$form.StartPosition = 'Manual'
$form.TopMost = $true
$picture = [Windows.Forms.PictureBox]::new()
$picture.SizeMode = 'Normal'
$form.Controls.Add($picture)
function Render-Fixture($name) {
    $file = [IO.Path]::Combine($dir, $name + '.png')
    $image = [Drawing.Image]::FromFile($file)
    $pad = [int]$env:FRAME_MARGIN
    $area = [Windows.Forms.Screen]::PrimaryScreen.Bounds
    $form.ClientSize = [Drawing.Size]::new($image.Width+2*$pad, $image.Height+2*$pad)
    $form.Left = $area.Left + [int](($area.Width - $form.Width) / 2)
    $form.Top = $area.Top + [int](($area.Height - $form.Height) / 2)
    $picture.SetBounds($pad, $pad, $image.Width, $image.Height)
    $old = $picture.Image
    $picture.Image = $image
    if ($old) { $old.Dispose() }
    $form.Show()
    [void][Frames.Display]::ShowWindow($form.Handle, 5)
    $form.Activate()
    $form.Refresh()
    [IO.File]::WriteAllText([IO.Path]::Combine($dir, $name + '.hwnd'), [string]$form.Handle.ToInt64())
}
Render-Fixture 'desktop'
$timer = [Windows.Forms.Timer]::new()
$timer.Interval = 40
$clock = [Diagnostics.Stopwatch]::StartNew()
$timer.Add_Tick({
    if ($clock.Elapsed.TotalSeconds -gt 100 -or [IO.File]::Exists([IO.Path]::Combine($dir, 'stop'))) { $form.Close(); return }
    if ([IO.File]::Exists([IO.Path]::Combine($dir, 'resize')) -and ![IO.File]::Exists([IO.Path]::Combine($dir, 'short.hwnd'))) {
        Render-Fixture 'short'
    }
})
$timer.Start()
try { [Windows.Forms.Application]::Run($form) }
finally { $timer.Dispose(); if ($picture.Image) { $picture.Image.Dispose() }; $form.Dispose() }
`;

async function fixtureImage(name, width, height) {
  const file = path.join(dir, name + '.png');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 900 550" preserveAspectRatio="none">
    <rect width="900" height="550" fill="#f4f7fa"/>
    <rect x="24" y="24" width="852" height="502" rx="14" fill="white" stroke="#c0ccdc"/>
    <g font-family="Segoe UI" fill="#122948">
      <text x="60" y="82" font-size="30" font-weight="bold">Project notes</text>
      <text x="60" y="128" font-size="19">Drawing and pixel comparison</text>
      <text x="695" y="78" font-size="18">Halo desktop</text>
    </g>
    <path d="M60 177H840 M60 243H840 M60 309H840 M60 375H840 M60 441H840" stroke="#dce5ef"/>
    <path d="M60 392Q120 176 190 316T320 256T460 288T625 213T840 275" stroke="#215bac" stroke-width="7" fill="none"/>
    <path d="M60 294L182 347L309 317L440 268L550 391L710 345L840 188" stroke="#be5b24" stroke-width="4" fill="none"/>
    <circle cx="440" cy="268" r="9" fill="#156950"/>
    <rect x="60" y="466" width="74" height="22" rx="4" fill="#ba3056"/>
    <rect x="145" y="466" width="74" height="22" rx="4" fill="#2868cf"/>
  </svg>`;
  await sharp(Buffer.from(svg)).removeAlpha().png({ compressionLevel: 1 }).toFile(file);
  return sharp(file).removeAlpha().raw().toBuffer();
}

async function target(name, width, height) {
  const file = path.join(dir, name + '.hwnd');
  await until(() => {
    assert.equal(child.exitCode, null, 'Fixture exited before rendering');
    return fs.existsSync(file) && Number(fs.readFileSync(file, 'utf8')) > 0;
  }, 'fixture HWND');
  const hwnd = Number(fs.readFileSync(file, 'utf8'));
  const pid = new Uint32Array(1), text = Buffer.alloc(512), bounds = new Int32Array(4);
  assert.ok(owner(hwnd, pid) && pid[0] === child.pid && getRect(hwnd, bounds));
  const n = getClass(hwnd, text, 256);
  assert.ok(n);
  const [x, y, right, bottom] = bounds;
  assert.equal(right - x, width + 2 * margin);
  assert.equal(bottom - y, height + 2 * margin);
  const win = { hwnd, processId: child.pid, className: text.toString('utf16le', 0, n * 2),
    x, y, width: right - x, height: bottom - y };
  const rect = { x: x + margin, y: y + margin, width, height };
  if (name === 'desktop' && foreground() !== hwnd) {
    show(hwnd, 7);
    await until(() => iconic(hwnd), 'fixture minimized');
    assert.ok(owner(hwnd, pid) && pid[0] === child.pid);
    show(hwnd, 9);
    await until(() => !iconic(hwnd), 'fixture restored');
    await sleep(150);
  }
  if (name === 'desktop' && foreground() !== hwnd) {
    // A hidden PowerShell launcher need not receive focus. Activate only the
    // verified fixture during setup. Never reclaim focus during sampling.
    const { createDesktopPointer } = await import('../../src/main/desktop/desktop-pointer.mjs');
    const native = createDesktopWindow();
    const from = { x: x + 6, y: y + 32 };
    const validate = () => assert.ok(owner(hwnd, pid) && pid[0] === child.pid && native.hit(hwnd, from.x, from.y),
      'Fixture obscured or replaced');
    await createDesktopPointer().perform({ args: { action: 'click' }, from, validate, signal: AbortSignal.timeout(2000) });
  }
  await until(() => foreground() === hwnd && !iconic(hwnd), 'foreground test image');
  await sleep(250);
  flush();
  function guard() {
    signal.throwIfAborted();
    assert.ok(owner(hwnd, pid) && pid[0] === child.pid && foreground() === hwnd && getRect(hwnd, bounds) &&
      bounds[0] === x && bounds[1] === y && bounds[2] === right && bounds[3] === bottom, 'Fixture moved or lost focus');
  }
  return { win, rect, guard };
}

async function measure(test, op, methods, validate) {
  const names = Object.keys(methods);
  const row = { name: test.name, op, width: test.rect.width, height: test.rect.height, dpi: getDpi(test.win.hwnd), methods: {} };
  for (const key of names) row.methods[key] = { times: [], gaps: [], sync: [] };
  for (let i = -1; i < rounds; i++) {
    for (let j = 0; j < names.length; j++) {
      const key = names[(j + Math.max(0, i)) % names.length];
      test.guard();
      let gap = 0, last;
      const tick = () => {
        const time = performance.now();
        gap = Math.max(gap, time - last);
        last = time;
      };
      const timer = setInterval(tick, 1);
      const start = last = performance.now();
      let output, sync;
      try {
        const task = methods[key]();
        sync = performance.now() - start;
        output = await task;
      }
      finally { tick(); clearInterval(timer); }
      const elapsed = +(performance.now() - start).toFixed(3);
      test.guard();
      assert.notEqual(output, undefined, key + ' unexpectedly unavailable during ' + op);
      await validate(output, key);
      if (i < 0) row.methods[key].first = elapsed;
      else {
        row.methods[key].times.push(elapsed);
        row.methods[key].gaps.push(+gap.toFixed(3));
        row.methods[key].sync.push(+sync.toFixed(3));
      }
    }
  }
  for (const stat of Object.values(row.methods)) {
    const sorted = [...stat.times].sort((a, b) => a - b);
    stat.median = sorted[Math.floor(rounds / 2)];
    stat.p95 = sorted[Math.ceil(rounds * 0.95) - 1];
    stat.medianGap = [...stat.gaps].sort((a, b) => a - b)[Math.floor(rounds / 2)];
    stat.medianSync = [...stat.sync].sort((a, b) => a - b)[Math.floor(rounds / 2)];
  }
  report.cases.push(row);
  console.log(test.name, op, 'median ms', Object.fromEntries(names.map(k => [k, row.methods[k].median])));
}

async function captures(test) {
  const { win, rect, expected, name } = test;
  const verify = patch => {
    assert.deepEqual(patch.rect, rect);
    assert.ok(patch.pixels.equals(expected), name + ' pixel mismatch or obscured fixture');
  };
  const native = () => frames.capture(win, rect, signal);
  await measure(test, 'raw', { old: () => legacy.raw(rect), rust: native }, verify);
  let saved;
  await measure(test, 'png', { old: () => legacy(rect), rust: async () => encode(await native()) }, async (png, method) => {
    verify(await decodePatch(rect, png));
    if (method === 'rust') saved = png;
  });
  fs.writeFileSync(path.join(results, 'desktop-frames-' + name + '.png'), saved);
}

// End to end through the controller, including focus, RGB, PNG and base64.
// Limit discovery to the verified fixture and leave the status overlay off.
async function controllers(test) {
  const { win, rect, expected } = test;
  const samples = [];
  const reader = createDesktopFrames({ onSample: sample => samples.push(sample) });
  const session = 'fixture';
  const region = { x: margin, y: margin, width: rect.width, height: rect.height };
  function control(factory, makeWindow, frames) {
    const native = makeWindow();
    return factory({
      getSessionId: () => session, frames, createCapture: () => legacy,
      createWindow: () => ({ read:native.read, focus:native.focus, canCapture:native.canCapture, show() {}, hide() {} }),
      engine: { list: async () => [{ ...win, title:'Fixture', isForeground:true }], dispose() {} },
    });
  }
  const first = control(oldController.createDesktopControl, oldWindow.createDesktopWindow, null);
  const next = control(createDesktopControl, createDesktopWindow, reader);
  const run = tool => tool.control(session, {action:'screenshot', hwnd:win.hwnd, region}, signal);
  try {
    for (const tool of [first, next]) await tool.control(session, {action:'list'}, signal);
    await measure(test, 'controller', { old: () => run(first), app: () => run(next) }, async output => {
      const image = Buffer.from(output.content[1].data,'base64');
      assert.ok((await decodePatch(rect,image)).pixels.equals(expected));
    });
    assert.equal(samples.length,rounds,'Only the first screenshot should use the existing in-process backend');
    assert.ok(samples.every(s => s.op === 'capture' && s.native));
  } finally { first.revoke(); next.revoke(); }
  assert.equal(reader.running,false);
}

// Reproduce the pre-change controller's 17x17 mask on the actual live pixels.
function masked(before, after, points) {
  const { x, y, width, height } = before.rect;
  for (const [sx, sy] of points) {
    const px = sx - x, py = sy - y;
    for (let row = Math.max(0, py - 8); row < Math.min(height, py + 9); row++) {
      const start = (row * width + Math.max(0, px - 8)) * 3;
      before.pixels.copy(after.pixels, start, start, (row * width + Math.min(width, px + 9)) * 3);
    }
  }
  return before.pixels.equals(after.pixels);
}

async function ink(test) {
  const { rect, win, expected } = test;
  const points = Array.from({ length: 64 }, (_, i) => [rect.x + 40 + i * 4, rect.y + 80]);
  const changed = Buffer.from(expected);
  const flip = (x, y) => { changed[(rect.width * y + x) * 3] ^= 255; };
  flip(40, 80);
  flip(40, 88);
  const previous = await encode({ pixels: changed, rect });
  const before = () => decodePatch(rect, previous);
  await measure(test, 'ink', {
    old: async () => {
      const live = await legacy(rect);
      return masked(await before(), await decodePatch(rect, live), points);
    },
    raw: async () => masked(await before(), legacy.raw(rect), points),
    rust: async () => frames.checkInk(win, rect, (await before()).pixels, points, signal),
  }, match => assert.equal(match, true, 'Pixel inside drawn region'));
  flip(40, 89);
  test.guard();
  assert.equal(masked({ rect, pixels: changed }, legacy.raw(rect), points), false);
  assert.equal(await frames.checkInk(win, rect, changed, points, signal), false, 'Changed pixel just outside stroke');
  assert.equal(await frames.checkInk(win, rect, expected, [], signal), true, 'Unchanged image without ink');
}

async function local(test) {
  const { win, rect, expected } = test;
  for (const changed of [false, true]) {
    const patch = { rect, pixels: Buffer.from(expected) };
    if (changed) patch.pixels[91] ^= 255;
    const reference = await comparePatch(patch, { rect, pixels: expected });
    assert.equal(reference.changed, changed);
    await measure(test, changed ? 'sample-change' : 'sample-same', {
      old: () => comparePatch(patch, legacy.raw(rect)),
      rust: () => frames.sample(win, patch, signal),
    }, (result, key) => {
      assert.equal(result.changed, reference.changed);
      assert.equal(result.ratio, reference.ratio);
      if (key === 'rust') {
        assert.deepEqual(result.live.rect, rect);
        assert.ok(result.live.pixels.equals(expected));
      }
    });
  }
}

const dpi = setDpi(-4);
try {
  assert.ok(dpi, 'Per-monitor DPI context unavailable');
  fs.mkdirSync(results, { recursive: true });
  const desktop = await fixtureImage('desktop', 900, 550);
  const short = await fixtureImage('short', 420, 240);
  const system = process.env.SystemRoot || 'C:\\Windows';
  const ps = path.join(system, 'System32/WindowsPowerShell/v1.0');
  const env = { SystemRoot: system, WINDIR: system, ComSpec: path.join(system, 'System32/cmd.exe'),
    PATH: [ps, path.join(system, 'System32')].join(path.delimiter), USERPROFILE: dir, HOME: dir,
    TEMP: dir, TMP: dir, LOCALAPPDATA: dir, APPDATA: dir, GIT_CONFIG_NOSYSTEM: '1', PI_OFFLINE: '1',
    PSModuleAnalysisCachePath: path.join(dir, 'module-cache'), FRAME_MARGIN: String(margin) };
  child = spawn(path.join(ps, 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand',
    Buffer.from(host, 'utf16le').toString('base64')], { cwd: dir, windowsHide: true, env, stdio: 'inherit' });
  exited = once(child, 'exit');
  const main = { ...await target('desktop', 900, 550), name: 'desktop', expected: desktop };
  await captures(main);
  await controllers(main);
  await ink(main);
  const region = { ...main, name: 'patch', rect: { x: main.rect.x + 435, y: main.rect.y + 256, width: 36, height: 24 },
    expected: await sharp(desktop, { raw: { width: 900, height: 550, channels: 3 } })
      .extract({ left: 435, top: 256, width: 36, height: 24 }).raw().toBuffer() };
  await captures(region);
  await local(region);
  main.guard();
  await assert.rejects(frames.capture({ ...main.win, processId: child.pid + 1 }, region.rect, signal), /重新观察/);
  fs.writeFileSync(path.join(dir, 'resize'), '');
  const small = { ...await target('short', 420, 240), name: 'short', expected: short };
  await assert.rejects(frames.capture(main.win, region.rect, signal), /重新观察/);
  await captures(small);
  await controllers(small);
  await ink(small);
  fs.writeFileSync(path.join(dir, 'stop'), '');
  assert.equal((await exited)[0], 0);
  fs.writeFileSync(path.join(results, 'desktop-frames.json'), JSON.stringify({ ...report, passed: true }, null, 2) + '\n');
  console.log('PASS foreground fixture RGB, PNG, masked ink boundaries, local change, wrong PID and stale bounds');
} finally {
  frames.dispose();
  if (dpi) setDpi(dpi);
  if (child?.pid && child.exitCode === null) {
    fs.writeFileSync(path.join(dir, 'stop'), '');
    const timeout = setTimeout(() => child.kill(), 3000);
    try { await exited; } finally { clearTimeout(timeout); }
  }
  assert.equal(path.dirname(dir), temp);
  assert.equal(fs.realpathSync.native(dir), dir);
  assert.ok(path.basename(dir).startsWith('halo-frames-'));
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
