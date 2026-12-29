// Offline pipe and controller contracts. No real window handles or input here.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { desktopExecutable } from '../src/main/desktop/desktop-engine.mjs';
import { inspectFull } from '../src/main/desktop/desktop-inspection.mjs';
import { createDesktopControl } from '../src/main/desktop/desktop-control.mjs';
import { createDesktopUia } from '../src/main/desktop/desktop-uia.mjs';

const target = { hwnd: 1, processId: 21, className: 'Test' };
const button = { op: 'invoke', selector: 'ApplyButton', pattern: 'invoke' };
const field = { op: 'fill', selector: 'Note', text: '示例' };
const action = { elementId: button.selector, requestedAction: 'invoke', performedAction: 'invoke',
  pattern: 'InvokePattern', hwnd: target.hwnd };
const tree = { depth: 5, windows: [{ hwnd: 1, elementCount: 1, coordinateSpace: 'physical-screen-pixels',
  elements: [{ type: 'Edit', name: '备注', isEnabled: true, x: -17, y: 1, width: 12, height: 9 }] }] };

function fixture(backend, options = {}) {
  const requests = [], samples = [], signal = new AbortController();
  const state = { session: 's', focus: 7, foreground: !options.background, other: 91, hidden: false, stamp: 0 };
  const rect = { x: -100, y: 0, width: 500, height: 300 };
  const win = { ...target, ...rect, title: 'test', className: options.hosted ? 'ApplicationFrameWindow' : 'Test' };
  let launches = 0;
  const uia = createDesktopUia({
    timeoutMs: options.timeout ?? 500, idleMs: 25, onSample: sample => samples.push(sample),
    launch(file, args, params) {
      assert.equal(file, desktopExecutable);
      assert.deepEqual(args, ['--uia']);
      assert.equal(params.windowsHide, true);
      assert.deepEqual(Object.keys(params.env).sort(), ['PATH','SystemRoot','WINDIR']);
      launches++;
      if (options.missing) throw Error('missing');
      const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} });
      proc.stdin.on('data', chunk => {
        const req = JSON.parse(chunk);
        requests.push(req);
        const respond = reply => {
          const data = Buffer.from(JSON.stringify({ id: req.id, ...reply }) + '\n');
          for (const byte of data) proc.stdout.write(Buffer.from([byte]));
        };
        queueMicrotask(() => backend({ req, respond, proc, state, signal }));
      });
      return proc;
    },
  });
  const app = createDesktopControl({
    platform: 'win32', getSessionId: () => state.session, uia,
    createWindow: () => ({
      foreground: () => state.foreground ? win.hwnd : state.other,
      read: () => ({ isForeground: state.foreground, hidden: state.hidden, rect, frame: rect }),
      focus: () => state.focus, canCapture: () => !state.protected, show() {}, hide() {},
      userInput: () => ({ point: { x: 5, y: 6 }, stamp: state.stamp, escape: state.escape }),
    }),
    engine: { list: () => [win], dispose() {} },
  });
  const call = async (op, args) => JSON.parse((await app.control('s', { action: op, hwnd: 1, ...args },
    signal.signal)).content[0].text);
  return { state, signal, app, uia, requests, samples, call, launches: () => launches };
}

async function exercise(backend, test, options = {}) {
  const f = fixture(backend, options);
  try {
    await f.call('list');
    await test(f);
    assert.ok(!JSON.stringify(f.samples).includes('示例'), 'no payload in diagnostics');
  } finally { f.app.revoke(); }
}
const ready = ({ respond }) => respond({ ok: true, ready: true });
const unsupported = ({ respond }) => respond({ ok: false, error: 'unsupported' });
await exercise(({ respond }) => respond({ ok: false, error: 'paint_dialog' }), async ({ call, requests }) => {
  for (const args of [['inspect'], ['fill', field], ['type', { text: 'ABCDEF' }], ['invoke', button]]) {
    await assert.rejects(call(...args), /画图弹窗/);
  }
  assert.deepEqual(requests.map(r => r.op), ['inspectFull', 'fill', 'type', 'invoke']);
});
await exercise(reply => {
  if (reply.req.op === 'inspectFull') return reply.respond({ ok: true, data: tree });
  if (reply.req.op !== 'commit') return ready(reply);
  reply.respond({ ok: true, data: action });
}, async ({ call, requests, launches }) => {
  assert.equal((await call('inspect', { selector: 'Note' })).windows[0].elements[0].name, '备注');
  assert.deepEqual(await call('invoke', button), action);
  assert.equal(requests[0].selector, 'Note');
  assert.deepEqual(requests[2], { op: 'commit', id: 2 });
  assert.equal(launches(), 1);
  await sleep(50);
  await call('invoke', button);
  assert.equal(launches(), 2);
  assert.equal(requests.filter(r => r.op === 'commit').length, 2);
});

// After commit, never reissue the action under any failure shape.
for (const fail of [
  ({ proc }) => proc.emit('exit', 1), ({ proc }) => proc.stdout.end('incomplete'),
  ({ proc }) => proc.stdout.write('bad\n'), ready, unsupported,
  ({ respond }) => respond({ ok: false, error: '' }),
  ({ respond }) => respond({ ok: false, error: 'action_uncertain' }),
  ({ respond }) => respond({ ok: true, data: { ...action, hwnd: 2 } }),
  ({ respond }) => respond({ ok: true, data: action, id: 12 }),
  () => {}, // timeout
]) {
  await exercise(r => (r.req.op === 'commit' ? fail : ready)(r), async ({ call, requests }) => {
    const reply = await call('invoke', button);
    assert.ok(!reply.performed && reply.needsReview && reply.mayHaveExecuted);
    assert.deepEqual(requests.map(q => q.op), ['invoke','commit']);
  }, { timeout: 80 });
}
for (const op of ['type','fill']) {
  await exercise(r => (r.req.op === 'commit' ? unsupported : ready)(r), async ({ call, requests }) => {
    assert.equal((await call(op, field)).needsReview, true);
    assert.deepEqual(requests.map(q => q.op), [op, 'commit']);
  });
}
for (const error of ['blocked', 'ambiguous', 'target_changed', 'unknown']) {
  await exercise(({ respond }) => respond({ ok: false, error }), async ({ call, requests }) => {
    await assert.rejects(call('fill', field));
    assert.ok(!requests.some(r => r.op === 'commit'));
    assert.equal(requests.length, 1);
  });
}
for (const change of ['focus','foreground','hidden','session','protected','stamp','escape','abort']) {
  await exercise(r => {
    if (change === 'abort') return r.signal.abort();
    r.state[change] = { focus: 18, foreground: false, session: 'other', stamp: 123 }[change] ?? true;
    ready(r);
  }, async ({ call, requests }) => {
    if (change === 'stamp') {
      const reply = await call('fill', field);
      assert.ok(reply.needsReview && !reply.mayHaveExecuted);
    } else await assert.rejects(call('fill', field));
    assert.deepEqual(requests.map(q => q.op), ['fill']);
    assert.ok(!requests.some(r => r.op === 'commit'));
  });
}
const filtered = { windows: [{ hwnd: 2, elements: [{ name: 'other' }] }, { hwnd: 1, elements: [
  { name: 'public' }, { isPassword: true, children: [{ value: 'private' }] },
  { type: 'Custom', automationId: 'api_Key', value: 'private' }, { isOffscreen: true, name: 'hidden' },
  { type: 'Edit', name: '密码' }, { isEditable: true, automationId: 'pass-code', children: [{ value: 'private' }] },
] }] };
assert.deepEqual(inspectFull(filtered, target).windows, [{ hwnd: 1, elementCount: 1, elements: [{ name: 'public' }] }]);
for (const options of [{}, { missing: true }, { hosted: true }]) {
  await exercise(unsupported, async ({ call, requests, launches }) => {
    for (const args of [['inspect'], ['fill', field], ['type', { text: '@abc' }], ['invoke', button]]) {
      await assert.rejects(call(...args), /不支持|未找到|无法读取|不可用/);
    }
    assert.ok(!requests.some(r => r.op === 'commit'));
    if (options.hosted) assert.ok(requests.length === 4 && requests.every(r => r.className === 'ApplicationFrameWindow'));
    if (options.missing) assert.equal(launches(), 4);
  }, options);
}
await exercise(r => r.req.op === 'commit' ? r.respond({ok:true, data:action}) : ready(r), async ({call,requests}) => {
  assert.deepEqual(await call('invoke',button),action);
  assert.equal(requests[0].background,true);
  assert.deepEqual(requests[1],{op:'commit',id:1});
  await assert.rejects(call('type',{text:'forbidden'}),/失焦/);
  assert.equal(requests.length,2);
}, {background:true});
await exercise(r => { r.state.other++; ready(r); }, async ({call,requests}) => {
  await assert.rejects(call('fill',field),/焦点/);
  assert.deepEqual(requests.map(r => r.op),['fill']);
}, {background:true});
await exercise(ready, async ({call,state,requests}) => {
  state.stamp++;
  const reply = await call('invoke',button);
  assert.ok(reply.needsReview && reply.mayHaveExecuted === false);
  assert.equal(requests.length,0);
}, {background:true});
await exercise(({ respond }) => respond({ ok: false, error: 'blocked' }), async ({ call, requests }) => {
  await assert.rejects(call('fill', { ...field, text: 'x'.repeat(4001) }), /保护/);
  for (const text of ['x'.repeat(32768), '\ud800', '\0']) await assert.rejects(call('type', { text }));
  assert.ok(!requests.some(r => r.op === 'commit'));
  assert.equal(requests.length, 1);
});
console.log('PASS UIA protocol, cancellation, handoff, background guard, privacy and no action replay');

if (process.argv.includes('--native')) {
  assert.equal(process.platform, 'win32');
  const row = { ...target, processId: process.pid, className: 'HaloInvalidFixture' };
  const run = (args, input) => execFileSync(desktopExecutable, args, {
    input, encoding: 'utf8', windowsHide: true, timeout: 5000,
  });
  const lines = [{ op: 'inspectFull', depth: 1 }, { op: 'inspectFull', depth: 30, selector: 'Note' },
    field, button, { op: 'type', text: '🌙' }, { op: 'type', text: 'x'.repeat(4001) },
    { ...field, text: '--literal', background: true }, { ...button, selector: '@note', background: true },
    { op: 'type', text: 'test', background: true }, { ...button, background: false }, { ...field, text: '\0' }, { ...button, pattern: 'key' }, { op: 'inspectFull', depth: 31 },
    { ...button, extra: true }, { op: 'commit' }].map((op, i) => JSON.stringify({ id: i + 1, ...row, ...op }) + '\n');
  const replies = run(['--uia'], lines.join('')).trim().split('\n').map(s => JSON.parse(s));
  assert.equal(replies.length, lines.length);
  replies.forEach((reply, i) => assert.deepEqual(reply, {
    id: i + 1, ok: false, error: i < 8 ? 'target_changed' : 'invalid_request',
  }));
  assert.equal(run(['--uia'], 'x'.repeat(204801) + '\n' + lines[3]), '');
  assert.equal(run(['--uia'], lines[3].trim()), '');
  assert.equal(JSON.parse(run([], lines[3])).error, 'invalid_request');
  console.log('PASS Windows native UIA protocol, malformed messages, invalid targets and read-only isolation');
}
