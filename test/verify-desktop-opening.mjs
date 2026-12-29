// Offline Windows desktop contract: synthetic HWNDs and input snapshots only.
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { createDesktopControl, desktopControlTool } from '../src/main/desktop/desktop-control.mjs';
import { createDesktopAppOpener } from '../src/main/desktop/desktop-app.mjs';

const paint = { hwnd: 801, className: 'MSPaintApp', processName: 'mspaint', processId: process.pid + 1,
  title: 'Untitled', width: 400, height: 300 };
const rect = { x: 0, y: 0, width: 400, height: 300 };
const header = Buffer.from('89504e470d0a1a0a0000000d49484452000001900000012c', 'hex');
const args = { action: 'open', app: 'paint' };
const data = r => JSON.parse(r.content[0].text);

async function scenario(name, timeoutMs, run) {
  const state = { foreground: 400, stamp: 1, point: { x: 30, y: 35 }, minimized: true, restores: 0,
    activations: 0, captures: 0, stages: [], starts: 0, lists: 0 };
  const controller = new AbortController();
  const safety = setTimeout(() => controller.abort(Error('opening test hung')), 6000);
  const desktop = createDesktopControl({
    openingTimeoutMs: timeoutMs, getSessionId: () => 'session', platform: 'win32',
    openApp: createDesktopAppOpener({ getSystemDirectory: () => 'C:\\Windows\\System32',
      start: async () => { state.starts++; } }),
    createWindow: () => ({
      inputStamp: () => state.stamp, foreground: () => state.foreground,
      userInput: () => ({ point: state.point, stamp: state.stamp, held: state.held, escape: state.escape }),
      focus: () => 101, show() {}, hide() {}, hit: () => true,
      read: () => ({ isForeground: state.foreground === paint.hwnd, hidden: state.minimized,
        minimized: state.minimized, rect, frame: rect }),
      placement: async (_win, options) => {
        assert.equal(options.windowAction, 'restore');
        state.restores++;
        state.minimized = false;
      },
      activate: () => {
        state.activations++;
        if (!state.denyFocus) state.foreground = paint.hwnd;
        state.onActivate?.();
      },
    }),
    createCapture: () => async () => {
      state.captures++;
      await state.onCapture?.();
      return header;
    },
    run: async command => {
      assert.equal(command[0], 'list-windows');
      state.lists++;
      await state.onList?.();
      return state.missing ? [] : [{ ...paint, isMinimized: state.minimized, isForeground: state.foreground === paint.hwnd }];
    },
  });
  const tool = desktopControlTool((params, signal, report) => desktop.control('session', params, signal, report));
  const call = async (params = args) => data(await tool.execute('test', params, controller.signal, update => {
    state.stages.push(update.details.desktopProgress);
    if (update.details.desktopProgress === state.cancelAt) controller.abort();
  }));
  try {
    await run(state, call, controller);
    assert.equal(state.starts, 0, 'Never relaunch an existing window');
    console.log('PASS ' + name);
  } finally {
    clearTimeout(safety);
    desktop.revoke();
  }
}

await Promise.all([
  scenario('input during discovery restores a minimized app without demanding foreground first', 4800, async (s, call) => {
    s.onList = async () => { s.stamp++; await wait(70); };
    const start = performance.now();
    const response = await call();
    assert.ok(response.focused && response.clickable && !response.launched);
    assert.ok(performance.now() - start >= 1500);
    assert.deepEqual([s.lists, s.restores, s.activations, s.captures], [1, 1, 1, 1]);
    assert.ok(s.stages.some(message => message.includes('空闲')));
    assert.ok(s.stages.includes('正在还原最小化窗口') && s.stages.includes('正在获取窗口画面'));
  }),
  scenario('focus keeps its total budget while a key is held', 420, async (s, call) => {
    await call({ action: 'list' });
    s.held = true;
    const result = await call({ action: 'focus', hwnd: paint.hwnd });
    assert.ok(result.timedOut && !result.clickable);
    assert.equal(result.hwnd, paint.hwnd);
    assert.equal(s.restores + s.activations + s.captures, 0);
  }),
  scenario('no restore after manual switch during discovery', 500, async (s, call) => {
    s.onList = async () => { s.foreground = 900; s.stamp++; await wait(70); };
    const result = await call();
    assert.ok(result.timedOut && result.stage === 'switched' && !result.clickable);
    assert.equal(s.restores + s.activations + s.captures, 0);
  }),
  scenario('refused foreground and cursor motion return a focus result', 2500, async (s, call) => {
    s.denyFocus = true;
    s.onActivate = () => { s.point = { x: 150, y: 200 }; s.stamp++; };
    const result = await call();
    assert.equal(result.stage, 'focus');
    assert.ok(!result.focused && !result.clickable && !result.timedOut);
    assert.equal(s.activations, 1);
  }),
  scenario('lost foreground during capture does not wait on a cleared target', 1000, async (s, call) => {
    s.minimized = false;
    s.foreground = paint.hwnd;
    s.onCapture = async () => { s.stamp++; s.foreground = 900; await wait(60); };
    const result = await call();
    assert.ok(!result.timedOut && !result.focused && !result.observed && !result.clickable);
    assert.equal(s.captures, 1);
  }),
  scenario('stalled provider cannot block later calls or publish a late frame', 250, async (s, call) => {
    let late;
    s.minimized = false;
    s.foreground = paint.hwnd;
    s.onCapture = () => new Promise(resolve => { late = resolve; });
    const result = await call();
    assert.ok(result.timedOut && result.stage === 'capture' && result.hwnd === paint.hwnd && !result.clickable);
    s.onCapture = undefined;
    assert.ok((await call()).clickable);
    late();
    await wait(30);
    assert.equal(s.captures, 2);
  }),
  scenario('input grace is bounded even if a key remains held', 10000, async (s, call) => {
    s.held = true;
    const began = performance.now();
    const result = await call();
    assert.ok(result.timedOut && result.stage === 'input' && !result.clickable);
    assert.ok(performance.now() - began < 5800);
    assert.equal(s.restores + s.activations, 0);
  }),
  scenario('manual cancellation wins over timeout', 1800, async (s, call, controller) => {
    s.held = true;
    setTimeout(() => controller.abort(), 100);
    await assert.rejects(call(), /停止|abort/i);
    assert.equal(s.restores, 0);
  }),
  ...['正在启动应用', '正在切换到目标窗口'].map(cancelAt =>
    scenario('cancel before dispatch ' + cancelAt, 1800, async (s, call) => {
      s.minimized = false;
      s.cancelAt = cancelAt;
      s.missing = cancelAt === '正在启动应用';
      await assert.rejects(call(), /停止|abort/i);
      assert.equal(s.starts + s.activations, 0);
    })),
]);
