// Opt-in Windows integration. A real Excel grid receives a single Halo batch.
// The fixture only opens a blank workbook and reads it after all input.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import koffi from 'koffi';
import { createDesktopCapture } from '../../src/main/desktop/desktop-capture.mjs';
import { createDesktopControl, desktopControlTool } from '../../src/main/desktop/desktop-control.mjs';
import { createDesktopEngine } from '../../src/main/desktop/desktop-engine.mjs';
import { createDesktopKeyboard } from '../../src/main/desktop/desktop-keyboard.mjs';
import { createDesktopWindow } from '../../src/main/desktop/desktop-window.mjs';

assert.equal(process.platform, 'win32');
const engine = createDesktopEngine();
const native = createDesktopWindow();
const keyboard = createDesktopKeyboard();
const user = koffi.load('user32.dll');
const clipboardVersion = user.func('uint GetClipboardSequenceNumber()');
const owner = user.func('uint GetWindowThreadProcessId(uintptr_t, void*)');
const pid = new Uint32Array(1);
const session = 'excel-keyboard-integration';
const commits = [], captures = [];
const desktop = createDesktopControl({
  getSessionId: () => session, engine, createWindow: () => native,
  run: async () => assert.fail('Unexpected WinApp fallback'),
  createKeyboard: () => options => keyboard({ ...options, onCommit: () => {
    commits.push(options.args.action === 'key' ? options.args.key : 'type');
    options.onCommit?.();
  } }),
  createCapture: () => {
    const capture = createDesktopCapture();
    return rect => {
      captures.push(commits.length);
      return capture(rect);
    };
  },
});
const tool = desktopControlTool((args, signal) => desktop.control(session, args, signal));
const call = args => tool.execute('excel', args, new AbortController().signal);
const info = result => JSON.parse(result.content[0].text);
const fixture = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
  '-File', path.resolve('test/fixtures/desktop-excel.ps1')], { windowsHide: true, timeout: 90000, stdio: ['pipe', 'pipe', 'inherit'] });
const exit = once(fixture, 'exit');
const lines = createInterface({ input: fixture.stdout })[Symbol.asyncIterator]();
async function receive() {
  const message = await lines.next();
  assert.ok(!message.done, 'Excel fixture exited before replying');
  return JSON.parse(message.value);
}
try {
  const target = await receive();
  const { hwnd } = target;
  assert.ok(owner(hwnd, pid) && pid[0] === target.pid);
  const win = info(await call({ action: 'list' })).find(item => item.hwnd === hwnd);
  assert.ok(win && /^excel(?:\.exe)?$/i.test(win.processName), 'Isolated Excel instance not found');
  if (!win.isForeground) await call({ action: 'focus', hwnd, observeAfter: false });
  for (let i = 0; i < 40 && !native.isGrid(native.focus(hwnd)); i++) await wait(100);
  assert.ok(native.isGrid(native.focus(hwnd)), 'A blank Excel worksheet must be in the foreground');
  const steps = [];
  for (let row = 1; row <= 9; row++) {
    for (let column = 1; column <= row; column++) {
      steps.push({ action: 'type', inputMode: 'keyboard', text: column + '×' + row + '=' + row * column });
      steps.push({ action: 'key', key: column === row ? 'enter' : 'tab' });
    }
  }
  const before = clipboardVersion();
  const start = performance.now();
  const reply = await call({ action: 'batch', activity: '逐格键入乘法口诀', hwnd, steps, observeAfter: true });
  const durationMs = Math.round(performance.now() - start);
  const outcome = info(reply);
  assert.equal(outcome.performed, true, 'Stopped after ' + outcome.completed + ' actions: ' + outcome.stoppedReason);
  assert.equal(outcome.completed, 90);
  assert.deepEqual(commits, steps.map(s => s.key || 'type'));
  assert.equal(clipboardVersion(), before, 'Clipboard changed during keyboard-only entry');
  assert.equal(outcome.observed, true);
  assert.deepEqual(captures, [90], 'Expected just one final screenshot');
  const file = 'test/results/desktop-excel';
  fs.mkdirSync('test/results', { recursive: true });
  fs.writeFileSync(file + '.png', Buffer.from(reply.content[1].data, 'base64'));
  fixture.stdin.end('verify\n');
  const { cells, formulas, used } = await receive();
  assert.equal(formulas, false);
  assert.equal(used, '$A$1:$I$9');
  assert.equal(cells.length, 81);
  const errors = [];
  cells.forEach((text, i) => {
    const x = (i % 9) + 1, y = Math.floor(i / 9) + 1;
    const expected = x <= y ? x + '×' + y + '=' + (x * y) : '';
    if (text !== expected) errors.push(String.fromCharCode(64 + x) + y);
  });
  assert.deepEqual(errors, [], 'Incorrect Excel cells: ' + errors.join(', '));
  const evidence = { durationMs, steps: commits.length, typed: commits.filter(key => key === 'type').length,
    tabs: commits.filter(key => key === 'tab').length, enters: commits.filter(key => key === 'enter').length,
    capturesAfterStep: captures, clipboardUnchanged: true, used, formulas, cells };
  fs.writeFileSync(file + '.json', JSON.stringify(evidence, null, 2));
  console.log('PASS real Excel: 45 typed cells, 36 Tab, 9 Enter, one final screenshot, 81 cells checked, no clipboard or formulas,', durationMs, 'ms');
} finally {
  desktop.revoke();
  if (!fixture.stdin.writableEnded) fixture.stdin.end('close\n');
  const [code] = await exit;
  assert.equal(code, 0, 'Excel fixture failed');
}
