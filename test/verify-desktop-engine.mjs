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
const identity = { hwnd: row.hwnd, processId: row.processId, className: row.className };
const answer = (expected, data) => ({ id, ...fields }, proc) => {
  assert.deepEqual(fields, { ...identity, ...expected });
  proc.stdout.write(JSON.stringify({ id, ok: true, data }) + '\n');
};
response = answer({ op: 'state' }, row);
assert.deepEqual(await engine.state(row, signal), row);
response = answer({ op: 'state' }, null);
assert.equal(await engine.state(row, signal), null);
const button = { name: '确定', type: 'Button', x: -123, y: 18, width: 60, height: 40, isEnabled: true, children: [] };
response = answer({ op: 'inspect', depth: 1 }, [button]);
assert.deepEqual(await engine.inspect(row, 1, signal), [button]);
response = answer({ op: 'verifyText', depth: 27, text: ' x 🐱 ' }, true);
assert.equal(await engine.verifyText(row, ' x 🐱 ', 27, signal), true);
for (const badDepth of [-1, 0, 1.5, 31, '2']) {
  assert.equal(await engine.inspect(row, badDepth, signal), undefined);
  assert.equal(await engine.verifyText(row, 'x', badDepth, signal), undefined);
}
for (const badText of ['', '  ', '\ud800', 'a\0', '猫'.repeat(201)]) {
  assert.equal(await engine.verifyText(row, badText, 12, signal), undefined);
}
// Invalid identity or a provider trying to expand the narrow response
// shape must close the pipe before returning anything to the tool.
for (const [op, data, read] of [
  [{ op: 'state' }, { ...row, processId: 7 + row.processId }, helper => helper.state(row, signal)],
  [{ op: 'inspect', depth: 1 }, [{ ...button, value: 'hidden' }], helper => helper.inspect(row, 1, signal)],
  [{ op: 'inspect', depth: 1 }, [{ ...button, children: [button] }], helper => helper.inspect(row, 1, signal)],
  [{ op: 'verifyText', text: 'x', depth: 12 }, 'true', helper => helper.verifyText(row, 'x', 12, signal)],
]) {
  response = answer(op, data);
  const helper = createDesktopEngine({ launch });
  assert.equal(await read(helper), undefined);
  assert.ok(children.pop().killed);
}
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
response = rejected('paint_dialog');
const paint = { ...row, className: 'MSPaintApp' };
await assert.rejects(engine.inspect(paint, 8, signal), /画图弹窗/);
await assert.rejects(engine.verifyText(paint, '目标', 12, signal), /画图弹窗/);
await assert.rejects(engine.hasText(paint, '目标', signal), /画图弹窗/);
await assert.rejects(engine.focusedText(paint, exact, signal), /画图弹窗/);
response = success;
assert.equal(await engine.hasText(row, '目标', signal), false, 'unsupported field must not block general UI checks');
response = rejected('target_changed');
await assert.rejects(engine.inspect(row, 5, signal), /重新观察/);
await assert.rejects(engine.verifyText(row, '目标', 12, signal), /重新观察/);
await assert.rejects(engine.hasText(row, '目标', signal), /重新观察/);
await assert.rejects(engine.focusedText(row, exact, signal), /重新观察/);
response = rejected('observation_blocked');
await assert.rejects(engine.inspect(row, 5, signal), /受保护/);
await assert.rejects(engine.verifyText(row, '目标', 12, signal), /受保护/);
await assert.rejects(engine.hasText(row, '目标', signal), /受保护/);
response = rejected('uia_unavailable');
assert.equal(await engine.hasText(row, '目标', signal), undefined);
response = success;
assert.equal(await engine.hasText(row, '目标', signal), undefined);
assert.equal(await engine.focusedText(row, exact, signal), undefined);
assert.equal(await engine.inspect(row, 5, signal), undefined);
assert.equal(await engine.verifyText(row, '目标', 12, signal), undefined);
response = answer({ op: 'state' }, row);
assert.deepEqual(await engine.state(row, signal), row, 'UIA cooldown must not affect Win32 snapshots');
response = success;
assert.deepEqual(await engine.list(signal), [row]);
tick += 1001;
assert.equal(await engine.hasText(row, '目标', signal), false);
assert.equal(children.length, 1);
const fallback = [];
const control = createDesktopControl({ platform: 'win32', engine, getSessionId: () => 'test',
  createWindow: () => ({ read: () => ({}), hide: () => {},
    list(signal) { signal.throwIfAborted(); fallback.push('list'); return [row]; } }) });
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
  assert.deepEqual(fallback.pop(), 'list');
  const n = children.length;
  assert.ok(children.at(-1).killed);
  await list();
  assert.equal(children.length, n, 'cooldown avoids a launch loop');
  assert.deepEqual(fallback.pop(), 'list');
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
