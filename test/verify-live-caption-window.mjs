import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mock } from 'node:test';
import { mkdtempSync, readFileSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as flush } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { createLiveCaptionWindow } from '../src/main/live/live-caption-window.mjs';
import { createLiveSession } from '../src/main/live/live-session.mjs';
import { HaloStore } from '../src/main/halo-store.mjs';
import { liveDefaults } from '../src/shared/live-voices.mjs';
import { adjustCaptionBounds, dragCaptionBounds, restoreCaptionBounds } from '../src/main/live/live-caption-bounds.mjs';
import { captionSlots } from '../src/main/live/live-caption-dock.mjs';

const windows = [];
class BrowserWindow extends EventEmitter {
  constructor(options) {
    super();
    this.options = options;
    this.focusable = options.focusable;
    this.skipTaskbar = options.skipTaskbar;
    this.messages = [];
    this.webContents = Object.assign(new EventEmitter(), {
      ipc: new EventEmitter(), mainFrame: {},
      send: (channel, rows, layout) => {
        assert.equal(channel, 'halo:caption-rows');
        this.layout = layout;
        this.messages.push(rows);
      },
      setWindowOpenHandler: handler => assert.equal(handler().action, 'deny'),
    });
    windows.push(this);
  }
  setIgnoreMouseEvents(value, options) {
    this.passThrough = value;
    if (value) assert.equal(options.forward, true);
  }
  setFocusable(value) { this.focusable = value; }
  setAlwaysOnTop(flag, level) { assert.ok(flag); this.level = level; }
  setSkipTaskbar(value) { this.skipTaskbar = value; }
  setAppDetails(value) { this.details = value; }
  minimize() {
    assert.ok(this.focusable && !this.skipTaskbar && this.visible);
    this.minimized = true;
    this.visible = false;
    this.emit('minimize');
  }
  restore() {
    this.minimized = false;
    this.visible = true;
    this.emit('restore');
  }
  isMinimized() { return !!this.minimized; }
  control(command, frame = this.webContents.mainFrame) {
    this.webContents.ipc.emit('halo:caption-control', { sender: this.webContents, senderFrame: frame }, command);
  }
  loadFile(page) {
    assert.match(readFileSync(page, 'utf8'), /default-src 'none'/);
    this.webContents.mainFrame.url = pathToFileURL(page).href;
    return new Promise(resolve => { this.loaded = resolve; });
  }
  getBounds() { return { ...this.bounds }; }
  setBounds(bounds) { this.bounds = { ...bounds, height: Math.max(this.minHeight || 0, bounds.height) }; }
  showInactive() { this.visible = true; }
  hide() { this.visible = false; }
  isVisible() { return !!this.visible; }
  isDestroyed() { return !!this.destroyed; }
  destroy() { this.hide(); this.destroyed = true; this.emit('closed'); }
}
let focused = true, minimized = false, visible = true;
const mainWindow = Object.assign(new EventEmitter(), {
  isFocused: () => focused, isMinimized: () => minimized, isVisible: () => visible, isDestroyed: () => false,
});
let area = { x: -1280, y: 10, width: 1280, height: 960 };
let cursor;
const screen = Object.assign(new EventEmitter(), {
  getCursorScreenPoint: () => cursor || ({ x: area.x, y: area.y }),
  getDisplayNearestPoint: () => ({ workArea: area }),
  getDisplayMatching: () => ({ workArea: area, id: 1, bounds: { ...area, height: area.height + 48 } }),
  screenToDipRect: (_win, rect) => rect,
});
const taskbars = {
  async taskbars(signal) {
    this.signal = signal;
    const y = area.y + area.height;
    return [{ ...area, y, height: 48, occupied: [
      { x: area.x + area.width / 2 - 50, y, width: 100, height: 48 },
      { x: area.x + area.width - 30, y, width: 30, height: 48 },
    ] }];
  },
  dispose() {},
};
const store = { data: {}, writes: 0, set(key, value) {
  assert.equal(key, 'liveCaptionLayout');
  this.data[key] = structuredClone(value);
  this.writes++;
} };
const nativeTheme = Object.assign(new EventEmitter(), { shouldUseDarkColorsForSystemIntegratedUI: true });
const liveCaptions = createLiveCaptionWindow({ BrowserWindow, screen, mainWindow, store, taskbars, nativeTheme, appId: 'test.captions' });
const bridge = { session: { sessionId: 's', model: {} }, assertCurrentSession() {} };
const live = createLiveSession({
  bridge, settings: { credentials: async () => ({}) },
  createSpeech: () => ({ async start() {}, close() {} }), createVad: () => ({ close() {} }),
  notify(event) { if (event.type === 'closed') liveCaptions.clear(); },
});
const main = readFileSync('src/main/main.mjs', 'utf8');
const ipcMain = new EventEmitter();
const start = main.indexOf("  ipcMain.on('halo:live-captions'");
assert.ok(start > 0);
vm.runInNewContext(main.slice(start, main.indexOf('\n  });', start) + 6), {
  ipcMain, live, liveCaptions, trustedSender: e => e.trusted, rendererReady: true, quitting: false, switchingDesktop: false,
});
const me = { speaker: 'user', text: '测试字幕' };
const reply = { speaker: 'assistant', text: '好的，<b>我在听</b>。' };
const send = (rows, id = 'a', trusted = true) => ipcMain.emit('halo:live-captions', { trusted }, id, rows);
try {
  const start = live.start({ sessionId: 's', callId: 'a' });
  send([me]); // Connecting
  await start;
  assert.equal(liveCaptions.adjust({ action: 'taskbar' }), false, 'A disabled caption surface stays hidden');
  send([me], 'b');
  send([me], 'a', false);
  for (const bad of [null, {}, [null], [{ speaker: 'system', text: 'x' }], [{ ...me, text: 'x'.repeat(2001) }],
    [{ ...me, text: ' ' }], [me, reply, me]]) send(bad);
  focused = false;
  mainWindow.emit('blur');
  assert.equal(windows.length, 0);
  focused = true;
  send([me]);
  assert.equal(windows.length, 0, 'No extra window while focused');
  focused = false;
  mainWindow.emit('blur');
  const first = windows[0];
  const { options } = first;
  assert.ok(!options.focusable && options.skipTaskbar && options.alwaysOnTop && first.passThrough);
  assert.ok(options.webPreferences.sandbox && options.webPreferences.contextIsolation && !options.webPreferences.nodeIntegration);
  send([me, { ...reply, ignored: 'secret' }]);
  assert.equal(first.messages.length, 0);
  first.loaded();
  await flush();
  assert.deepEqual(first.messages, [[me, reply]], 'Only the latest snapshot and plain caption fields');
  assert.equal(first.visible, true);
  assert.deepEqual(first.bounds, { width: 420, height: 76, x: -850, y: 866 });
  assert.equal(first.details.appId, 'test.captions');
  const enable = { action: 'interactive', value: true };
  first.control(enable, { ...first.webContents.mainFrame });
  assert.ok(first.passThrough, 'Reject a subframe carrying the same URL');
  first.control(enable);
  assert.ok(!first.passThrough);
  first.control({ action: 'size', width: 100, height: 10 });
  first.control({ action: 'begin', edge: 'unknown' });
  first.control({ action: 'drag' });
  assert.equal(first.bounds.width, 420, 'Reject arbitrary renderer geometry');
  cursor = { x: -660, y: 830 };
  first.control({ action: 'begin', edge: 'move' });
  cursor = { x: -560, y: 740 };
  first.control({ action: 'drag' });
  first.control({ action: 'interactive', value: false });
  assert.ok(!first.passThrough, 'Capture continues beyond the grip');
  assert.equal(store.writes, 0, 'No disk write per pointer move');
  first.control({ action: 'end' });
  assert.deepEqual(first.bounds, { width: 420, height: 76, x: -750, y: 776 });
  assert.deepEqual(store.data.liveCaptionLayout.bounds, first.bounds);
  first.control({ action: 'begin', edge: 'se' });
  cursor = { x: -510, y: 764 };
  first.control({ action: 'end' });
  assert.deepEqual(first.bounds, { width: 470, height: 100, x: -750, y: 776 });
  assert.equal(store.writes, 2);
  first.control({ action: 'begin', edge: 'nw' });
  cursor = { x: 1200, y: 1100 };
  first.control({ action: 'end' });
  assert.deepEqual(first.bounds, { width: 240, height: 64, x: -520, y: 812 });
  first.control({ action: 'larger' });
  assert.deepEqual(first.bounds, { width: 288, height: 77, x: -544, y: 806 });
  first.control({ action: 'smaller' });
  assert.equal(first.bounds.width, 240);
  assert.ok(liveCaptions.adjust({ action: 'place', position: 'top-left' }));
  assert.equal(first.bounds.x, -1252);
  assert.equal(first.bounds.y, 38);
  const desktopBounds = first.getBounds();
  first.control({ action: 'taskbar' });
  await flush();
  assert.deepEqual(first.bounds, { width: 232, height: 48, x: -938, y: 970 });
  assert.deepEqual(first.layout, { dock: 'left', canDock: true, light: false });
  nativeTheme.shouldUseDarkColorsForSystemIntegratedUI = false;
  nativeTheme.emit('updated');
  assert.equal(first.layout.light, true);
  assert.equal(first.level, 'pop-up-menu');
  assert.ok(first.visible && first.passThrough && !first.focusable && first.skipTaskbar);
  assert.deepEqual(store.data.liveCaptionLayout, { side: 'left', bounds: desktopBounds });
  send([me, reply]);
  assert.deepEqual(first.messages.at(-1), [me, reply]);
  focused = true;
  mainWindow.emit('focus');
  assert.ok(first.visible, 'A pinned caption stays in the taskbar when the workspace gains focus');
  first.control(enable);
  first.control({ action: 'switch-side' });
  await flush();
  assert.equal(first.layout.dock, 'right');
  assert.deepEqual(first.bounds, { width: 232, height: 48, x: -574, y: 970 });
  // A native minimum can make a 32 DIP taskbar window 38 DIP high.
  // The actual window must still share the taskbar's vertical midpoint.
  first.minHeight = 38;
  const full = taskbars.taskbars;
  taskbars.taskbars = async signal => (await full.call(taskbars, signal)).map(bar => ({ ...bar, height: 32 }));
  screen.emit('display-metrics-changed');
  await flush();
  assert.equal(first.bounds.height, 38);
  assert.equal(first.bounds.y + first.bounds.height / 2, 970 + 16);
  taskbars.taskbars = full;
  first.minHeight = 0;
  focused = false;
  mainWindow.emit('blur');
  first.control(enable);
  first.control({ action: 'restore' });
  assert.deepEqual(first.bounds, desktopBounds);
  assert.equal(first.layout.dock, null);
  assert.equal(first.layout.light, false);
  assert.equal(first.level, 'floating');
  assert.ok(taskbars.signal.aborted);
  first.control(enable);
  first.control({ action: 'minimize' });
  assert.ok(first.minimized && !first.visible && liveCaptions.visible());
  assert.ok(live.isActive('a'));
  const count = first.messages.length;
  assert.deepEqual(first.messages.at(-1), []);
  first.control({ action: 'reset' });
  send([reply]);
  send([reply, me]);
  assert.ok(first.minimized && !first.visible && first.messages.length === count);
  first.restore(); // Native taskbar click.
  assert.ok(first.visible && first.skipTaskbar && !first.focusable && first.passThrough);
  assert.deepEqual(first.messages.at(-1), [reply, me]);
  assert.equal(first.bounds.x, -1252);
  assert.ok(liveCaptions.adjust({ action: 'minimize' }));
  assert.ok(liveCaptions.adjust({ action: 'restore' }));
  assert.ok(!first.minimized && first.skipTaskbar && first.visible);
  assert.ok(liveCaptions.adjust({ action: 'size', width: 650, height: 200 }));
  assert.ok(liveCaptions.adjust({ action: 'move', x: 100, y: 80 }));
  assert.ok(liveCaptions.adjust({ action: 'resize', width: 80, height: -28 }));
  assert.deepEqual(first.bounds, { width: 730, height: 172, x: -1220, y: 104 });
  assert.deepEqual(restoreCaptionBounds(screen, store.data.liveCaptionLayout.bounds), first.bounds);
  focused = true;
  mainWindow.emit('focus');
  focused = false;
  mainWindow.emit('blur');
  assert.deepEqual(first.bounds, store.data.liveCaptionLayout.bounds);
  first.control(enable);
  first.control({ action: 'reset' });
  assert.equal(store.data.liveCaptionLayout.bounds, null);
  assert.deepEqual(first.bounds, { width: 420, height: 76, x: -850, y: 866 });
  cursor = undefined;
  area = { x: 0, y: 0, width: 480, height: 800 };
  screen.emit('display-removed');
  assert.ok(first.bounds.x > 0 && first.bounds.x + first.bounds.width < 480);

  // Run the sandbox preload against a tiny DOM. Names and words use plain text.
  const ipcRenderer = new EventEmitter();
  const lines = [me, reply].map(() => ({
    strong: {}, span: { scrollHeight: 340 },
    querySelector(tag) { return this[tag]; }, setAttribute() {},
    toggleAttribute(key, flag) { this[key] = flag; },
  }));
  const document = { body: { toggleAttribute() {} }, addEventListener() {},
    querySelectorAll: sel => sel === 'main > div' ? lines : lines.filter(line => !line.hidden).map(line => line.span) };
  vm.runInNewContext(readFileSync(options.webPreferences.preload, 'utf8'), {
    require: () => ({ ipcRenderer }), document, window: { addEventListener() {} },
  });
  ipcRenderer.emit('halo:caption-rows', {}, first.messages[0]);
  assert.deepEqual(lines.map(line => line.strong.textContent), ['我', '星环']);
  assert.equal(lines[1].span.textContent, reply.text);
  assert.equal(lines[1].span.scrollTop, 340);
  focused = true;
  mainWindow.emit('focus');
  assert.equal(first.visible, false);
  ipcRenderer.emit('halo:caption-rows', {}, first.messages.at(-1));
  assert.ok(lines.every(line => line.hidden && !line.span.textContent));
  minimized = true;
  mainWindow.emit('minimize');
  assert.equal(first.visible, true);
  send([]);
  assert.ok(first.destroyed);
  send([reply]);
  const late = windows.at(-1);
  first.control(enable);
  assert.ok(late.passThrough, 'A closed window cannot enable mouse handling for a new window');
  live.stop('a');
  late.loaded();
  await flush();
  send([me]);
  assert.ok(late.destroyed && !late.visible && !late.messages.length);
  assert.equal(windows.length, 2, 'Late updates cannot reopen a terminated call');
  await live.start({ sessionId: 's', callId: 'new' });
  visible = false;
  minimized = false;
  send([me], 'new');
  const next = windows.at(-1);
  next.loaded();
  await flush();
  assert.ok(next.visible);
  next.webContents.emit('render-process-gone');
  send([reply], 'new');
  assert.ok(next.destroyed && windows.length === 3, 'No restart loop after a crash');
  visible = true;
  mainWindow.emit('focus');
  visible = false;
  mainWindow.emit('hide');
  assert.equal(windows.length, 4);
  mainWindow.emit('closed');
  assert.ok(windows.at(-1).destroyed);
  assert.equal(screen.listenerCount('display-removed'), 0);
  assert.equal(nativeTheme.listenerCount('updated'), 0);
} finally { live.stop(); }
// All eight resize grips anchor the opposite edge, even on smaller screens.
const bounds = { x: 80, y: 260, width: 350, height: 150 };
for (const edge of ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']) {
  const rect = dragCaptionBounds(area, { bounds, point: { x: 0, y: 0 }, edge }, { x: 600, y: -500 });
  assert.ok(rect.x >= 0 && rect.y >= 0 && rect.width >= 240 && rect.height >= 64);
  assert.ok(rect.x + rect.width <= area.width && rect.y + rect.height <= area.height);
  if (edge.includes('w')) assert.equal(rect.x + rect.width, 430);
  else assert.equal(rect.x, 80);
  if (edge.includes('n')) assert.equal(rect.y + rect.height, 410);
  else assert.equal(rect.y, 260);
}
assert.equal(adjustCaptionBounds(area, bounds, { action: 'size', width: Infinity }), undefined);
assert.deepEqual(restoreCaptionBounds(screen, { ...bounds, x: -1800 }), { x: 65, y: 622, width: 350, height: 150 });
assert.deepEqual(restoreCaptionBounds(screen, { ...bounds, x: NaN }), restoreCaptionBounds(screen, null));

// A centered 125% taskbar with widgets, app buttons, a third-party monitor
// and a system tray. Both gaps lie outside the work area, inside the display.
const sample = { x: 0, y: 1380, width: 2560, height: 60,
  occupied: [[2037, 212], [8, 190], [2254, 306], [891, 557], [892, 776]].map(([x, width]) =>
    ({ x, y: 1380, width, height: 60 })) };
const dual = {
  screenToDipRect(_window, r) {
    return r.x < 0 ? r : { x: 0, y: r.y / 1.25, width: r.width / 1.25, height: r.height / 1.25 };
  },
  getDisplayMatching: r => r.x < 0 ? { id: 2, bounds: { x: -1280, y: 0, width: 1280, height: 800 } } :
    { id: 1, bounds: { x: 0, y: 0, width: 2048, height: 1152 } },
};
const secondary = { x: -1280, y: 0, width: 1280, height: 40,
  occupied: [{ x: -800, y: 0, width: 300, height: 40 }] };
assert.deepEqual(captionSlots(dual, [secondary, sample], bounds), {
  left: { x: 464, y: 1104, width: 232, height: 48 }, right: { x: 1351, y: 1104, width: 232, height: 48 },
});
assert.equal(captionSlots(dual, [sample, secondary], { ...bounds, x: -500 }).right.x, -484);
assert.deepEqual(captionSlots(dual, [{ ...sample, occupied: [] }], bounds), {});
assert.deepEqual(captionSlots(dual, [{ ...sample, y: 1439 }], bounds), {});
assert.deepEqual(captionSlots(dual, [{ ...sample, height: 1440, width: 60 }], bounds), {});

// Exercise the real final-transcript path, including a command while the
// window is loading, a fresh store on restart and hangup while minimized.
const directory = mkdtempSync(join(tmpdir(), 'halo-caption-'));
const file = join(directory, 'halo-settings.json');
try {
  focused = false;
  visible = false;
  new HaloStore(file).set('liveCaptionLayout', { bounds, side: null });
  const sessionWindow = () => Object.assign(new EventEmitter(), {
    isFocused: () => focused, isMinimized: () => minimized, isVisible: () => visible, isDestroyed: () => false,
  });
  const owner = sessionWindow();
  const view = createLiveCaptionWindow({ BrowserWindow, screen, mainWindow: owner, store: new HaloStore(file), taskbars });
  let mic, requests = 0;
  const call = createLiveSession({
    bridge, settings: { credentials: () => ({}), preferences: () => ({ ...liveDefaults, volume: 0 }) },
    turnDelayMs: 0, captionsVisible: view.visible, adjustCaptions: view.adjust,
    createSpeech(callbacks) { mic = callbacks; return { async start() {}, close() {} }; },
    createVad: () => ({ close() {} }),
    decide() { requests++; return { action: 'quiet' }; },
    notify({ type, text }) {
      if (type === 'input' || type === 'output') view.update([{ speaker: type === 'input' ? 'user' : 'assistant', text }]);
      if (type === 'closed') view.clear();
    },
  });
  try {
    await call.start({ sessionId: 's', callId: 'voice' });
    mic.onFinal('把字幕移到左上角');
    await flush();
    const win = windows.at(-1);
    win.loaded();
    await flush();
    assert.deepEqual(win.bounds, { ...bounds, x: 28, y: 28 });
    mic.onFinal('再大一点');
    await flush();
    assert.deepEqual(win.bounds, { x: 0, y: 13, width: 420, height: 180 });
    mic.onFinal('把他放到任务栏中');
    await flush();
    assert.ok(win.visible && !win.minimized && call.isActive('voice'));
    assert.deepEqual(win.bounds, { x: 16, y: 800, width: 158, height: 48 });
    assert.equal(win.layout.dock, 'left');
    mic.onFinal('切换到任务栏右侧');
    await flush();
    assert.equal(win.layout.dock, 'right');
    assert.equal(win.bounds.x, 306);
    mic.onFinal('恢复字幕');
    await flush();
    assert.ok(win.visible && !win.minimized && win.passThrough && win.skipTaskbar);
    assert.equal(win.messages.at(-1)[0].text, '字幕已恢复。');
    mic.onFinal('把字幕收进任务栏');
    await flush();
    assert.ok(win.minimized && call.isActive('voice'));
    call.stop();
    assert.ok(win.destroyed);
    assert.equal(requests, 0);
    owner.emit('closed');
    const restarted = sessionWindow();
    const fresh = createLiveCaptionWindow({ BrowserWindow, screen, mainWindow: restarted, store: new HaloStore(file), taskbars });
    fresh.update([me]);
    const popup = windows.at(-1);
    popup.loaded();
    await flush();
    assert.ok(popup.visible && !popup.minimized);
    assert.deepEqual(popup.bounds, win.bounds);
    assert.equal(await fresh.adjust({ action: 'taskbar', side: 'right' }), true);
    assert.doesNotMatch(readFileSync(file, 'utf8'), /字幕|任务栏/);
    restarted.emit('closed');
    assert.ok(taskbars.signal.aborted);
    const savedStore = new HaloStore(file);
    const nextOwner = sessionWindow();
    let busy = false, blocked = false;
    const dynamic = { dispose() {}, async taskbars(signal) {
      const [bar] = await taskbars.taskbars(signal);
      if (busy) bar.occupied.push({ ...bar, x: 280, width: 200 });
      if (blocked) bar.occupied.push({ ...bar, x: 0, width: 220 });
      return [bar];
    } };
    const pinned = createLiveCaptionWindow({ BrowserWindow, screen, mainWindow: nextOwner, store: savedStore, taskbars: dynamic });
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      pinned.update([reply]);
      assert.equal(windows.at(-1), popup, 'Do not flash a floating window while restoring the dock');
      await flush();
      const resumed = windows.at(-1);
      resumed.loaded();
      await flush();
      assert.equal(resumed.layout.dock, 'right');
      busy = true;
      mock.timers.tick(1600);
      await flush();
      assert.equal(resumed.layout.dock, 'left');
      assert.equal(savedStore.data.liveCaptionLayout.side, 'right');
      blocked = true;
      mock.timers.tick(1600);
      await flush();
      assert.deepEqual(resumed.bounds, win.bounds, 'When both gaps fill, keep the caption off all icons');
      assert.equal(resumed.layout.dock, null);
      busy = blocked = false;
      mock.timers.tick(1600);
      await flush();
      assert.equal(resumed.layout.dock, 'right');
      pinned.clear();
      assert.ok(resumed.destroyed && taskbars.signal.aborted);
    } finally { nextOwner.emit('closed'); mock.timers.reset(); }

    const oldOwner = sessionWindow();
    const legacy = { data: { liveCaptionBounds: { x: 10, y: 100, width: 640, height: 94 } } };
    const waiting = Promise.withResolvers();
    const old = createLiveCaptionWindow({ BrowserWindow, screen, mainWindow: oldOwner, store: legacy,
      taskbars: { taskbars: () => waiting.promise, dispose() {} } });
    old.update([me]);
    const compact = windows.at(-1);
    compact.loaded();
    await flush();
    assert.deepEqual(compact.bounds, { x: 60, y: 118, width: 420, height: 76 });
    const pending = old.adjust({ action: 'taskbar' });
    old.clear();
    waiting.resolve(await taskbars.taskbars(new AbortController().signal));
    assert.equal(await pending, false, 'A delayed probe cannot revive captions after hangup');
    assert.ok(compact.destroyed && !compact.visible);
    oldOwner.emit('closed');
  } finally { call.stop(); }
} finally {
  rmSync(file, { force: true });
  rmdirSync(directory);
}
console.log('PASS background captions, drag and resize, taskbar, placement, focus, displays, isolation and teardown');
