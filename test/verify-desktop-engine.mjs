import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createDesktopEngine } from '../src/main/desktop/desktop-engine.mjs';
import { createDesktopControl } from '../src/main/desktop/desktop-control.mjs';

const row = { hwnd: 165, processId: process.pid + 1, title: '窗口名称', className: 'test',
  processName: 'test', x: -200, y: 10, width: 200, height: 160, isForeground: true, isMinimized: false };
const signal = new AbortController().signal;
const children = [];
let response, tick = 0;
function launch(file, args, options) {
  assert.ok(path.isAbsolute(file));
  assert.deepEqual(args, []);
  assert.equal(options.windowsHide, true);
  assert.deepEqual(Object.keys(options.env).sort(), ['PATH','SystemRoot','WINDIR']);
  const proc = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), killed: false,
    kill() { this.killed = true; },
  });
  proc.stdin.on('data', chunk => {
    const request = JSON.parse(chunk.toString());
    queueMicrotask(() => response(request, proc));
  });
  children.push(proc);
  return proc;
}
const engine = createDesktopEngine({ launch, now: () => tick, retryMs: 1000, timeoutMs: 100, idleMs: 40 });
const success = ({ id, op }, proc) => {
  const buf = Buffer.from(JSON.stringify({ id, ok: true, data: op === 'list' ? [row] : false }) + '\n');
  const start = Math.max(0, buf.indexOf('窗') + 1);
  proc.stdout.write(buf.subarray(0, start));
  proc.stdout.write(buf.subarray(start));
};
response = success;
assert.deepEqual(await engine.list(signal), [row]);
const bars = [{ x: -1920, y: 1040, width: 1920, height: 40,
  occupied: [{ x: -1080, y: 1040, width: 240, height: 40 }] }];
response = ({ id, ...fields }, proc) => {
  assert.deepEqual(fields, { op: 'taskbars' });
  proc.stdout.write(JSON.stringify({ id, ok: true, data: bars }) + '\n');
};
assert.deepEqual(await engine.taskbars(signal), bars);
response = success;
assert.equal(await engine.hasText(row, '目标', signal), false);
assert.equal(await engine.focusedText(row, '目标', signal), false);
const exact = '  Hello 星环 🐱 ';
response = ({ id, ...fields }, proc) => {
  assert.deepEqual(fields, { op: 'focusedText', hwnd: row.hwnd, processId: row.processId, className: row.className, text: exact });
  proc.stdout.write(JSON.stringify({ id, ok: true, data: true }) + '\n');
};
assert.equal(await engine.focusedText(row, exact, signal), true);
for (const invalid of [null, '', 'a\0b', '\ud800', 'a'.repeat(4001), '猫'.repeat(3900)]) {
  assert.equal(await engine.focusedText(row, invalid, signal), undefined);
}
const rejected = error => ({ id }, proc) =>
  proc.stdout.write(JSON.stringify({ id, ok: false, error }) + '\n');
response = rejected('focus_unavailable');
assert.equal(await engine.focusedText(row, exact, signal), undefined);
response = success;
assert.equal(await engine.hasText(row, '目标', signal), false, 'unsupported field must not block general UI checks');
response = rejected('target_changed');
await assert.rejects(engine.hasText(row, '目标', signal), /重新观察/);
await assert.rejects(engine.focusedText(row, exact, signal), /重新观察/);
response = rejected('uia_unavailable');
assert.equal(await engine.hasText(row, '目标', signal), undefined);
response = success;
assert.equal(await engine.hasText(row, '目标', signal), undefined);
assert.equal(await engine.focusedText(row, exact, signal), undefined);
assert.deepEqual(await engine.list(signal), [row]);
tick += 1001;
assert.equal(await engine.hasText(row, '目标', signal), false);
assert.equal(children.length, 1);
const fallback = [];
const control = createDesktopControl({ platform: 'win32', engine, getSessionId: () => 'test',
  createWindow: () => ({ read: () => ({}), hide: () => {} }),
  run: async args => { fallback.push(args); return [row]; } });
const list = () => control.control('test', { action: 'list' });
assert.ok(!JSON.stringify(await list()).includes(row.title));
assert.deepEqual(fallback, []);
for (const failure of [
  (_, proc) => proc.emit('exit', 1),
  (_, proc) => proc.stdout.write('bad json\n'),
  ({ id }, proc) => proc.stdout.write(JSON.stringify({ id: id + 1, ok: true, data: [row] }) + '\n'),
  ({ id }, proc) => proc.stdout.write(JSON.stringify({ id, ok: true, data: [{ ...row, processId: 0 }] }) + '\n'),
  (_, proc) => proc.stdin.emit('error', Error('broken pipe')),
  () => {}, // unresponsive helper
]) {
  response = failure;
  await list();
  assert.deepEqual(fallback.pop(), ['list-windows']);
  const n = children.length;
  assert.ok(children.at(-1).killed);
  await list();
  assert.equal(children.length, n, 'cooldown avoids a launch loop');
  assert.deepEqual(fallback.pop(), ['list-windows']);
  tick += 1001;
}
const controller = new AbortController();
const inflight = control.control('test', { action: 'list' }, controller.signal);
controller.abort();
await assert.rejects(inflight);
assert.ok(children.at(-1).killed);
assert.deepEqual(fallback, [], 'cancellation must not trigger another observation');
response = success;
await list();
await sleep(100);
assert.ok(children.at(-1).killed);
await list();
control.revoke();
assert.ok(children.at(-1).killed);
assert.deepEqual(fallback, []);
console.log('PASS private pipe, UTF-8, missing response, invalid rows, cancellation, fallback, cooldown and idle shutdown');

if (process.argv.includes('--native')) {
  const native = createDesktopEngine({ timeoutMs: 3000 });
  try {
    const taskbars = await native.taskbars(signal);
    assert.ok(Array.isArray(taskbars));
    for (const rect of taskbars) {
      assert.deepEqual(Object.keys(rect).sort(), ['height', 'occupied', 'width', 'x', 'y']);
      for (const element of rect.occupied) {
        assert.deepEqual(Object.keys(element).sort(), ['height', 'width', 'x', 'y']);
        assert.ok(element.x >= rect.x && element.y >= rect.y &&
          element.x + element.width <= rect.x + rect.width && element.y + element.height <= rect.y + rect.height);
      }
    }
    console.log('PASS native taskbar geometry only, ' + taskbars.length + ' taskbar(s)');
  } finally { native.dispose(); }
  const requests = [{ id: 1, op: 'list' }, { id: 2, op: 'type', text: 'forbidden' }, { id: 3, op: 'list' },
    { id: 4, op: 'focusedText', hwnd: 1, processId: process.pid, className: 'Missing', text: exact }];
  const output = execFileSync(path.resolve('build/generated/halo-desktop.exe'), [], {
    input: requests.map(item => JSON.stringify(item) + '\n').join(''), encoding: 'utf8', windowsHide: true,
    timeout: 8000, maxBuffer: 10 * 1024 * 1024, stdio: ['pipe', 'pipe', 'ignore'],
  });
  const results = output.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(results.map(r => [r.id, r.ok]), [[1, true], [2, false], [3, true], [4, false]]);
  assert.deepEqual(results[3], { id: 4, ok: false, error: 'target_changed' });
  assert.ok(Array.isArray(results[0].data) && Array.isArray(results[2].data));
  console.log('PASS Windows release executable, read-only requests and clean EOF');
}
