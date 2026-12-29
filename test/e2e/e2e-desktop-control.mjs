// Run only on an interactive Windows desktop. All actions target the two
// disposable fixture HWNDs. No real model, saved profile or clipboard.
import electron from 'electron';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { createDesktopCapture } from '../../src/main/desktop/desktop-capture.mjs';
import { createDesktopControl } from '../../src/main/desktop/desktop-control.mjs';
import { createDesktopPointer } from '../../src/main/desktop/desktop-pointer.mjs';
import { createPointerOverlay } from '../../src/main/desktop/desktop-pointer-overlay.mjs';
import { createFixtureCapture, startDesktopTarget, until } from './desktop-target.mjs';

if (!process.versions.electron) {
  assert(typeof electron === 'string', 'Node should resolve Electron to its executable path');
  // Remove the profile after Electron releases its locks.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-desktop-test-'));
  try {
    execFileSync(electron, [process.argv[1], '--user-data-dir=' + path.join(dir, 'profile')], {
      stdio: 'inherit', windowsHide: true, timeout: 90000,
      env: { ...process.env, HOME: dir, USERPROFILE: dir, TEMP: dir, TMP: dir, PI_OFFLINE: '1' },
    });
  } finally {
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    assert.match(path.basename(dir), /^halo-desktop-test-/);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
  }
} else {
  const { app } = electron;
  app.whenReady().then(() => verify(os.tmpdir())).then(() => app.exit(0), error => { console.error(error); app.exit(1); });
}

function timings(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = p => sorted[Math.ceil(sorted.length * p) - 1];
  return { count: samples.length, medianMs: percentile(0.5), p95Ms: percentile(0.95), maxMs: sorted.at(-1), samplesMs: samples };
}

async function verify(dir) {
  assert.equal(process.platform, 'win32');
  const { default: koffi } = await import('koffi');
  const user = koffi.load('user32.dll');
  const foreground = user.func('uintptr_t GetForegroundWindow()');
  const atPoint = user.func('uintptr_t WindowFromPoint(int64_t)');
  const ancestor = user.func('uintptr_t GetAncestor(uintptr_t, uint)');
  const snippet = await createFixtureCapture(electron.nativeImage);
  const { command, border, state, stop } = await startDesktopTarget(dir);
  const [a, b] = state().map(win => win.hwnd);
  function checkFocus() {
    const active = foreground();
    assert.ok(active === a || active === b, 'Fixture lost focus, stopping without refocusing');
  }
  const overlay = createPointerOverlay();
  const snapshots = new Map();
  const dragFrames = [];
  let timeDrag = false, snapshotMs = 0, memoryShots = 0, lastPng = Buffer.alloc(0);
  function draw(frame) {
    checkFocus();
    overlay.draw(frame);
    const { phase, point, start, end } = frame;
    // Count only movement updates, not the stationary "待松开" overlay.
    if (timeDrag && phase === 'drag' && frame.label === '拖拽') dragFrames.push(performance.now());
    if (snapshots.has(phase)) return;
    if (phase === 'aim' && frame.label === '单击') {
      const began = performance.now();
      const win = state()[0];
      snapshots.set(phase, snippet(win, win.buttonX - 56, win.buttonY - 65, 242, 140));
      snapshotMs = performance.now() - began;
    }
    if ((phase === 'drag' && Math.abs(point.x - (start.x + end.x) / 2) < 48) || phase === 'drop') {
      const win = state()[0];
      snapshots.set(phase, snippet(win, win.padX - 240, win.padY - 76, 480, 152));
    }
  }
  // Exercise the in-process capture backend deterministically. The native
  // foreground and background pipelines have dedicated pixel checks.
  const desktop = createDesktopControl({ getSessionId: () => 'test', frames: null,
    createCapture: () => {
      const capture = createDesktopCapture();
      return async rect => {
        lastPng = await capture(rect);
        memoryShots++;
        return lastPng;
      };
    },
    createPointer: () => createDesktopPointer(undefined, { draw, hide: overlay.hide }) });
  const call = (action, hwnd = a, extra = {}, signal = undefined) => {
    checkFocus();
    return desktop.control('test', { action, hwnd, ...extra }, signal);
  };
  const data = reply => JSON.parse(reply.content[0].text);
  // Compare pixels seen by the user with the clean screenshot sent to the model.
  // Both views are clipped to the DWM rectangle of the disposable form.
  function captureStatus(hwnd, file) {
    const win = state().find(item => item.hwnd === hwnd);
    const frame = border(hwnd);
    assert.ok(frame && win.focused && foreground() === hwnd);
    const image = snippet(win, frame.x - win.x, frame.y - win.y, frame.width, frame.height);
    const pixels = image.toBitmap();
    fs.writeFileSync('test/results/desktop-status-' + file + '.png', image.toPNG());
    let blue = 0, x = 0, y = 0;
    const ink = [];
    const rows = Math.min(180, frame.height);
    for (let i = 0; i < rows * frame.width; i++) {
      const rgb = pixels.readUInt32LE(i * 4) & 0xffffff;
      if (rgb === 0x205ad0) { blue++; x += i % frame.width; y += Math.floor(i / frame.width); }
      // Count dark strokes of #172c52 on #f5f9ff, including antialiased glyphs.
      const red = pixels[i * 4 + 2], green = pixels[i * 4 + 1], navy = pixels[i * 4];
      if (red >= 23 && red < 84 && Math.abs(green - red - 21) < 8 && Math.abs(navy - green - 38) < 14) ink.push(i);
    }
    assert.ok(blue > 250 && ink.length > 32, 'Missing AI indicator or activity text in ' + file);
    // Probe the visible label itself. Clicking the title bar as a test would
    // drag the form and could invalidate the remaining gesture coordinates.
    const screenX = frame.x + Math.round(x / blue), screenY = frame.y + Math.round(y / blue);
    const hit = atPoint((BigInt(screenY) << 32n) | BigInt(screenX >>> 0));
    assert.equal(ancestor(hit, 2 /* GA_ROOT */), hwnd, 'AI label must be click-through');
    return ink;
  }
  async function capture(hwnd, file, activity) {
    const shot = await call('screenshot', hwnd, { activity });
    assert.ok(data(shot).clickable);
    const image = electron.nativeImage.createFromBuffer(Buffer.from(shot.content[1].data, 'base64'));
    const win = state().find(item => item.hwnd === hwnd);
    const frame = border(hwnd);
    assert.ok(frame && win.focused);
    const crop = image.crop({ width: frame.width, height: frame.height, x: frame.x - win.x, y: frame.y - win.y });
    const bytes = crop.toBitmap();
    for (const index of [Math.floor(frame.width / 2), Math.floor(frame.height / 2) * frame.width,
      Math.floor(frame.height / 2) * frame.width + frame.width - 1, frame.width * frame.height - Math.floor(frame.width / 2)]) {
      assert.equal(bytes.readUInt32LE(index * 4) & 0xffffff, 0x2766ec, 'visible blue edge');
    }
    fs.mkdirSync('test/results', { recursive: true });
    fs.writeFileSync('test/results/desktop-' + file + '.png', crop.toPNG());
    let badgePixels = 0;
    for (let i = 0; i < bytes.length; i += 4) {
      if ((bytes.readUInt32LE(i) & 0xffffff) === 0x205ad0) badgePixels++;
    }
    assert.ok(badgePixels < 40, 'AI status must not be burned into model screenshots');
    captureStatus(hwnd, file);
    return { x: win.buttonX, y: win.buttonY };
  }
  try {
    const listed = data(await call('list'));
    for (const id of [a, b]) assert.ok(listed.some(win => win.hwnd === id));
    assert.equal(border(a), null);
    const inspected = data(await call('inspect'));
    assert.ok(inspected.windows.some(win => win.hwnd === a));
    assert.ok(JSON.stringify(inspected).includes('NoteInput'));
    assert.ok(border(a));
    await call('focus');
    await call('fill', a, { selector: 'NoteInput', text: 'Draft' });
    await until(() => state()[0].inputFocused && state()[0].text === 'Draft', 'visible input focus');
    await call('key', a, { key: 'ctrl+a' });
    await call('type', a, { text: 'Review notes 0123' });
    await until(() => state()[0].text === 'Review notes 0123', 'real keyboard echo');
    // Warm up native libraries and verify the border before sampling the full
    // screenshot tool, including PNG encoding and base64 response construction.
    const point = await capture(a, 'normal', '检查便笺中的内容');
    const fixture = state()[0];
    const samples = [], priorShots = memoryShots;
    for (let i = 0; i < 7; i++) {
      assert.equal(foreground(), a, 'Primary fixture lost focus');
      const began = performance.now();
      const shot = await call('screenshot');
      samples.push(performance.now() - began);
      assert.deepEqual(data(shot), { clickable: true, width: fixture.width, height: fixture.height });
      assert.equal(memoryShots - priorShots, i + 1, 'Expected one in-memory screenshot per request');
      assert.ok(lastPng.equals(Buffer.from(shot.content[1].data, 'base64')), 'Expected exact in-memory PNG');
    }
    const shotTimings = { width: fixture.width, height: fixture.height, memoryShots: memoryShots - priorShots, ...timings(samples) };
    lastPng = Buffer.alloc(0);
    const clicked = performance.now();
    await call('click', a, point);
    const clickMs = performance.now() - clicked;
    await until(() => state()[0].clicks === 1, 'click through overlay');
    await assert.rejects(call('click', a, point), /重新截图/);
    await call('invoke', a, { selector: 'ApplyButton' });
    await until(() => state()[0].clicks === 2, 'UI Automation invoke');
    console.log('PASS direct inspect, focus, fill, type, click and invoke');

    const pad = index => ({ x: state()[index].padX, y: state()[index].padY });
    const action = async (name, args = {}) => {
      await call('screenshot');
      return data(await call(name, a, { ...pad(0), ...args }));
    };
    await action('hover', { activity: '查看拖放区域', holdMs: 840 });
    await until(() => state()[0].hoverWaits > 0, 'hover');
    const hoverStatus = captureStatus(a, 'hover');
    await action('double_click');
    await until(() => state()[0].doubles === 1, 'double click');
    await action('right_click');
    await until(() => state()[0].rights === 1, 'right click');
    await action('long_press', { activity: '长按便笺以准备移动', holdMs: 610 });
    await until(() => state()[0].holdMs >= 570, 'hold duration');
    assert.notDeepEqual(hoverStatus, captureStatus(a, 'hold'), 'Activity should change with the gesture');
    await action('scroll', { deltaY: 2, deltaX: -1 });
    await until(() => state()[0].wheelY === -240 && state()[0].wheelX === -120, 'horizontal/vertical wheels');
    console.log('PASS hover, double click, right click, long press, vertical and horizontal wheel deltas');
    const local = await action('drag', { x: pad(0).x - 170, toX: pad(0).x + 170, toY: pad(0).y, verifyText: 'Received 1' });
    assert.ok(local.released && local.samples > 5 && local.verified, JSON.stringify(local));
    await until(() => state()[0].drops === 1 && state()[0].dragResult === 'Copy', 'local drag');
    for (const [phase, color] of [['aim', 0x305de6], ['drag', 0x733bdd], ['drop', 0x008771]]) {
      const image = snapshots.get(phase);
      assert.ok(image, String(phase));
      fs.writeFileSync('test/results/desktop-pointer-' + phase + '.png', image.toPNG());
      const pixels = image.toBitmap();
      let colored = 0;
      for (let i = 0; i < pixels.length; i += 4) if ((pixels.readUInt32LE(i) & 0xffffff) === color) colored++;
      assert.ok(colored > 80, phase + ' marker must be visible on screen');
    }
    await call('inspect', b);
    await call('inspect', a);
    // All evidence crops were taken during the local drag. The cross-window
    // drag has no synchronous DwmFlush / BitBlt work in its overlay callback.
    timeDrag = true;
    const cross = data(await call('drag', a, { ...pad(0), toHwnd: b, toX: pad(1).x, toY: pad(1).y, verifyText: 'Review notes 0123' }));
    timeDrag = false;
    assert.ok(cross.released && cross.samples > 5 && cross.verified, JSON.stringify(cross));
    assert.equal(dragFrames.length, cross.samples, 'One draw per actual movement');
    const intervals = timings(dragFrames.slice(1).map((time, i) => time - dragFrames[i]));
    await until(() => state()[1].dropText === 'Review notes 0123' && state()[0].dragStarts === 2 && state()[0].dragEnds === 2, 'cross-window OLE drop');
    assert.ok(border(b) && !border(a));
    console.log('PASS same-window and cross-window real OLE mouse drops and target verification');

    await call('focus');
    await call('screenshot');
    const abort = new AbortController();
    const cancelled = assert.rejects(call('drag', a, { ...pad(0),
      toX: pad(0).x + 210, toY: pad(0).y, durationMs: 1500 }, abort.signal), /aborted|停止/);
    await until(() => state()[0].dragStarts === 3, 'OLE drag started');
    abort.abort();
    await cancelled;
    await until(() => state()[0].dragEnds === 3 && state()[0].dragResult === 'None', 'OLE drag cancelled');
    assert.deepEqual(state().map(win => win.drops), [1, 1]);
    assert.equal(border(a), null);
    console.log('PASS cancelling a held OLE drag without an additional drop');
    await call('list');

    await call('focus');
    await call('screenshot');
    const old = border(a);
    command('move0');
    await until(() => border(a)?.x === old.x + 48 && border(a)?.y === old.y + 24, 'border follows movement');
    await assert.rejects(call('click', a, point), /重新截图/);
    await call('inspect');
    const place = async (windowAction, args = {}) => data(await call('window', a, { windowAction, ...args }));
    const { x: left, y: top, width, height } = state()[0];
    await assert.rejects(place('move', { left: -2000000, top }), /移出/);
    await place('move', { left: left - 20, top: top - 20 });
    await place('resize', { width: width - 44, height: height - 24 });
    await until(() => state()[0].width === width - 44 && state()[0].x === left - 20, 'move and resize');
    await place('resize', { width, height });
    await place('maximize');
    await until(() => state()[0].state === 'Maximized' && border(a)?.width > old.width, 'maximized border');
    await sleep(300);
    await place('restore');
    await place('minimize');
    await until(() => state()[0].state === 'Minimized' && !border(a), 'minimized border hidden');
    await place('restore');
    await call('focus');
    await until(() => state()[0].focused && border(a)?.width === old.width, 'restored border');
    command('pin0');
    await until(() => border(a)?.pinned, 'topmost target marked');
    await call('inspect', b);
    await until(() => border(b)?.pinned === false, 'normal target underneath topmost window');
    command('unpin0');
    await sleep(150);
    await call('focus', b);
    await until(() => state()[1].focused && !!border(b) && !border(a), 'only second window marked');
    await call('fill', b, { selector: 'NoteInput', text: 'Quick note' });
    await until(() => state()[1].text === 'Quick note', 'second window input');
    const small = await capture(b, 'short', '核对新便笺的标题和收到的内容');
    await call('click', b, small);
    await until(() => state()[1].clicks === 1, 'small window click');
    await assert.rejects(call('type', a, { text: 'must not send' }), /失焦/);
    assert.equal(state()[0].text, 'Review notes 0123');
    assert.equal(state()[1].text, 'Quick note');
    console.log('PASS moved, maximized, minimized, restored, small and unfocused targets');

    await call('inspect', b);
    desktop.observe('pi:event', { sessionId: 'test', event: { type: 'agent_settled' } });
    assert.equal(border(b), null);
    assert.equal(foreground(), b);
    const clean = state()[1];
    const pixels = snippet(clean, 12, 2, clean.width - 24, 96).toBitmap();
    let stale = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if ((pixels.readUInt32LE(i) & 0xffffff) === 0x205ad0) stale++;
    }
    assert.ok(stale < 40, 'The AI status label must disappear when the agent settles');
    console.log('PASS visible, click-through activity on regular and short windows, clean model images and cleanup');
    await call('list');
    await call('focus');
    assert.ok(border(a));
    command('close0');
    await until(() => state()[0].closed, 'closed window');
    await sleep(160);
    await assert.rejects(call('inspect'), /关闭|list/);
    await call('inspect', b);
    assert.ok(border(b));
    desktop.revoke();
    assert.equal(border(b), null);
    console.log('PASS task end, closed target and cancellation cleanup');
    const report = {
      measuredAt: new Date().toISOString(), screenshot: shotTimings,
      firstClick: { totalMs: clickMs, includedEvidenceCaptureMs: snapshotMs },
      crossWindowDrag: { movementFrames: dragFrames.length, evidenceCaptures: 0, overlayIntervals: intervals },
    };
    fs.writeFileSync('test/results/desktop-interaction-timing.json', JSON.stringify(report, null, 2) + '\n');
    console.log(`TIMING ${fixture.width}×${fixture.height} memory PNG ×${shotTimings.memoryShots} median ${shotTimings.medianMs.toFixed(1)} ms,`,
      `first click ${clickMs.toFixed(1)} ms (includes ${snapshotMs.toFixed(1)} ms evidence capture),`,
      `drag overlay intervals median ${intervals.medianMs.toFixed(1)} ms, p95 ${intervals.p95Ms.toFixed(1)} ms`);
  } finally {
    desktop.revoke();
    await stop();
  }
}
