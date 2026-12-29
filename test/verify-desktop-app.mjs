import assert from 'node:assert/strict';
import { createDesktopAppOpener, desktopApps } from '../src/main/desktop/desktop-app.mjs';

// Only synthetic rows and mock process dispatch. No real launcher or DLL.
const paint = { hwnd: 12, processId: process.pid + 1, processName: 'mspaint', className: 'MSPaintApp',
  title: 'Untitled - Paint', width: 820, height: 440, isForeground: false };
const other = { ...paint, hwnd: 13, processId: process.pid + 2 };
const editor = { ...other, processName: 'NOTEPAD.EXE', className: 'Notepad', title: 'Paint - Notepad' };
const host = { ...other, processName: 'ApplicationFrameHost', className: 'ApplicationFrameWindow', title: '设置' };
const calc = { ...host, hwnd: 14, title: '计算器' };
const active = { ...other, isForeground: true };
const directory = 'D:\\Example Windows\\System32';
const launcher = (exe) => [directory + '\\' + exe, []];
function fixture(rows, dispatch = async () => {}) {
  const controller = new AbortController();
  const state = { ms: 0, calls: [], reads: 0, waits: [] };
  const run = createDesktopAppOpener({
    now: () => state.ms,
    getSystemDirectory: () => directory,
    start: async (file, args) => {
      state.calls.push([file, args]);
      await dispatch(state, controller);
    },
    wait: async ms => { state.ms += ms; state.waits.push(ms); },
  });
  const open = (app, list = async () => rows[Math.min(state.reads++, rows.length - 1)]) =>
    run({ app, signal: controller.signal, list });
  return { open, state, controller };
}

assert.deepEqual(desktopApps, ['paint', 'notepad', 'calculator']);
{
  const { open, state } = fixture([[]]);
  for (const value of [undefined, null, 0, ['paint'], 'mspaint.exe', 'paint /x', 'notepad & calc', 'constructor',
    'toString', '__proto__', 'C:\\Windows\\System32\\mspaint.exe', 'paint\0']) {
    await assert.rejects(open(value), /仅支持/);
  }
  assert.equal(state.reads, 0);
  await assert.rejects(open('paint', async () => ({})), /无法确认/);
  assert.equal(state.calls.length, 0);
}
for (const [app, rows, chosen] of [
  ['paint', [editor, paint, { ...active, className: 'Windows.Internal.Shell.TabProxyWindow' }], paint],
  ['paint', [paint, active], active],
  ['paint', [paint, paint], paint],
  ['notepad', [paint, editor], editor],
  ['calculator', [host, calc, { ...host, hwnd: 15, title: 'Calculator notes' }], calc],
]) {
  const { open, state } = fixture([rows]);
  assert.deepEqual(await open(app), { win: chosen, launched: false });
  assert.equal(state.reads, 1);
  assert.deepEqual(state.calls, []);
}
{
  const minimized = { ...paint, width: 0, height: 0, isMinimized: true };
  const { open, state } = fixture([[minimized]]);
  assert.equal((await open('paint')).win, minimized);
  assert.equal(state.calls.length, 0);
}
{
  const { open, state } = fixture([[paint, other]]);
  const result = await open('paint');
  assert.equal(result.win, undefined);
  assert.deepEqual(result.candidates, [paint, other]);
  assert.equal(state.calls.length, 0);
}
for (const [app, filename, window] of [['paint', 'mspaint.exe', paint], ['notepad', 'notepad.exe', editor],
  ['calculator', 'calc.exe', { ...calc, processName: 'CalculatorApp', title: 'Calculator' }]]) {
  const { open, state } = fixture([[
    host, { ...host, title: 'Calculator', className: 'Unrelated' }, { ...window, processId: process.pid },
    { ...window, hwnd: 0 }, { ...window, className: '#32770' },
  ], [window]]);
  assert.deepEqual(await open(app), { win: window, launched: true });
  assert.deepEqual(state.calls, [launcher(filename)]);
  assert.equal(state.reads, 2);
  assert.deepEqual(state.waits, []);
}
const missing = () => Object.assign(Error('missing'), { code: 'ENOENT' });
{
  let calls = 0, ready = true;
  const open = createDesktopAppOpener({ getSystemDirectory: () => directory, start: async () => { calls++; } });
  const result = await open({ app: 'paint', list: async () => { ready = false; return []; },
    canStart: () => ready, signal: new AbortController().signal });
  assert.ok(!result.launched);
  assert.match(result.message, /用户接管/);
  assert.equal(calls, 0);
}
{
  const { open, state } = fixture([[]]);
  let count = 0;
  const ready = await open('paint', async () => {
    if (++count === 2) throw Error('transient list failure');
    return count === 1 ? [] : [paint];
  });
  assert.deepEqual(ready, { win: paint, launched: true });
  assert.equal(state.calls.length, 1);
}
{
  const { open, state } = fixture([[], [], [paint]], async state => {
    if (state.calls.length === 1) throw missing();
  });
  assert.deepEqual(await open('paint'), { win: paint, launched: true });
  assert.deepEqual(state.calls, [launcher('mspaint.exe'),
    ['D:\\Example Windows\\explorer.exe', ['shell:AppsFolder\\Microsoft.Paint_8wekyb3d8bbwe!App']]]);
  assert.deepEqual(state.waits, [60]);
}
for (const app of desktopApps) {
  const { open, state } = fixture([[]], async () => { throw app === 'paint' ? Error('permission denied') : missing(); });
  await assert.rejects(open(app), /未能启动/);
  assert.equal(state.calls.length, 1);
}
{
  const { open, state } = fixture([[]]);
  const timeout = await open('paint');
  assert.ok(timeout.pending && timeout.launched && !timeout.candidates.length);
  assert.equal(state.ms, 5000);
  assert.ok(state.reads < 32);
  const repeat = await open('paint');
  assert.ok(repeat.pending && !repeat.launched);
  assert.equal(state.calls.length, 1);
  assert.deepEqual(await open('paint', async () => [paint]), { win: paint, launched: false });
}
{
  const { open, state } = fixture([[], [], [paint]]);
  await Promise.all([open('paint'), open('paint')]);
  assert.equal(state.calls.length, 1);
}
for (const when of ['before', 'listing', 'fallback', 'launched']) {
  const { open, state, controller } = fixture([[]], async () => {
    controller.abort();
    if (when === 'fallback') throw missing();
  });
  if (when === 'before') controller.abort();
  await assert.rejects(open('paint', async () => {
    if (when === 'listing') controller.abort();
    return [];
  }), /已停止/);
  assert.equal(state.calls.length, ['before', 'listing'].includes(when) ? 0 : 1);
}
console.log('PASS desktop app reuse, ambiguity, fixed launches, staged readiness, timeout deduplication and cancellation');
