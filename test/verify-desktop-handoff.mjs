import assert from 'node:assert/strict';
import { createHandoff, Handoff } from '../src/main/desktop/desktop-handoff.mjs';
import { createDesktopControl } from '../src/main/desktop/desktop-control.mjs';
import { createDesktopAppOpener } from '../src/main/desktop/desktop-app.mjs';
import { runSequence } from '../src/main/desktop/desktop-sequence.mjs';

function fixture() {
  let time = 0, state = { stamp: 1, point: { x: 0, y: 0 } };
  const statuses = [];
  const controller = new AbortController();
  const handoff = createHandoff({
    native: { userInput: () => state }, now: () => time,
    wait: async ms => { time += ms; }, display: value => statuses.push(value?.phase),
    onEscape: () => controller.abort(Error('Esc')),
  });
  const change = fields => { state = { ...state, stamp: state.stamp + 1, ...fields }; };
  const move = x => change({ point: { x, y: 0 } });
  const recover = (inspect, ready = () => true) =>
    handoff.recover({ signal: controller.signal, ready, check() {}, inspect });
  handoff.guard();
  return { handoff, controller, change, move, recover, statuses, elapsed: () => time };
}

{
  const { handoff, move, change, recover, elapsed, statuses } = fixture();
  move(1);
  handoff.guard();
  change({});
  assert.throws(handoff.guard, Handoff);
  assert.ok(handoff.edited, 'Same position input after 1px jitter is still an edit');
  let checks = 0;
  const resumed = await recover(edited => {
    assert.ok(edited);
    if (++checks === 1) {
      move(42);
      throw Error('window changed while the user moved again');
    }
    return 'done';
  });
  assert.equal(resumed.result, 'done');
  assert.ok(elapsed() >= 3000 && !handoff.pending);
  assert.ok(['yield','resume','review'].every(phase => statuses.includes(phase)));
}

{
  const { handoff, move, change, elapsed, recover } = fixture();
  for (let i = 1; i <= 4; i++) { move(i); handoff.sample(); }
  assert.ok(handoff.pending && !handoff.edited);
  change({ held: true });
  await recover(() => assert.ok(elapsed() >= 3500), () => {
    if (elapsed() < 2000) return false;
    if (elapsed() < 2040) change({ held: false });
    return true;
  });
  change({ held: true });
  handoff.sample();
  await assert.rejects(recover(() => assert.fail()), /两分钟/);
}

// Input sent by the controller itself must not be seen as an intervention.
{
  const { handoff, move, change, recover } = fixture();
  move(300);
  handoff.sent();
  handoff.guard();
  change({ mousePressed: true, held: true });
  handoff.sent(true);
  handoff.guard();
  move(310);
  handoff.sample();
  assert.ok(handoff.pending);
  change({ escape: true });
  await assert.rejects(recover(() => assert.fail()), /Esc/);
}

const win = { hwnd: 501, processId: process.pid + 1, className: 'Paint', processName: 'mspaint',
  title: 'Test', isForeground: true, width: 200, height: 120 };
const rect = { x: 0, y: 0, width: 200, height: 120 };
{
  // A manual launch while the opener is yielding must be detected before
  // dispatching another executable.
  let ready = false, reads = 0;
  const open = createDesktopAppOpener({ getSystemDirectory: () => 'C:\\Windows\\System32',
    start: () => assert.fail('duplicate launch') });
  const result = await open({ app: 'paint', canStart: () => ready, settle: async () => { ready = true; },
    list: async () => (++reads === 1 ? [] : [win]) });
  assert.equal(result.win, win);
  assert.equal(result.launched, false);
  assert.equal(reads, 2);
}

{
  // Even a synchronous SDK cancellation and resource cleanup must leave
  // Escape latched until a new user instruction starts in the same session.
  const stop = new AbortController();
  let escaped = false;
  const desktop = createDesktopControl({ platform: 'win32', getSessionId: () => 'one',
    onEscape: () => stop.abort(), engine: { list: async () => [win], dispose() {} },
    createWindow: () => ({
      userInput: () => ({ stamp: 1, escape: escaped, point: { x: 10, y: 10 } }),
      read: () => ({ isForeground: true, rect }), hide() {},
    }) });
  const list = signal => desktop.control('one', { action: 'list' }, signal);
  await list();
  escaped = true;
  await assert.rejects(list(stop.signal), /Esc/);
  escaped = false;
  desktop.revoke();
  const event = (sessionId, role) => desktop.observe('pi:event', { sessionId, event: { type: 'message_start', message: { role } } });
  event('one', 'assistant');
  event('two', 'user');
  await assert.rejects(list(), /Esc/);
  event('one', 'user');
  await list();
  desktop.revoke();
}

// Tab already reached Excel before the focus-settling wait was interrupted.
// Movement alone can resume on the same grid, but never by resending Tab.
for (const scenario of ['move', 'edit', 'lost-grid']) {
  const { handoff, move, change, recover, controller, statuses } = fixture();
  const events = [];
  const grid = 21;
  let focus = grid;
  const result = await runSequence({
    args: { steps: [{ action: 'key', key: 'tab' }, { action: 'type', text: '二三得六' }] },
    frame: { rect, focus }, hwnd: win.hwnd, signal: controller.signal, handoff, recover,
    validate() {}, focus: () => focus, isGrid: child => child === grid,
    pointer: { checkpoint: () => ({ x: 0, y: 0 }), clear() {} },
    input: async ({ args, onCommit }) => {
      events.push(args.key ?? args.text);
      onCommit();
      handoff.sent();
      if (args.key === 'tab') {
        if (scenario === 'edit') change({});
        else move(50);
        if (scenario === 'lost-grid') focus++;
      }
    },
  });
  const resumed = scenario === 'move';
  assert.ok(statuses.includes('review'), scenario);
  assert.equal(result.performed, resumed, scenario);
  assert.equal(result.completed, resumed ? 2 : 1, scenario);
  assert.deepEqual(events, resumed ? ['tab', '二三得六'] : ['tab'], scenario);
  if (!resumed) assert.ok(result.needsReview, scenario);
}

// A completed prefix, a partial send and an unchanged receipt are separate
// cases. Simulate a held click, unverified field change and user receipt.
for (const scenario of ['sent','stale','skip','other-field','partial']) {
  const { handoff, move, change, recover, controller } = fixture();
  const click = { action: 'click', x: 62, y: 29 };
  const type = { action: 'type', text: 'hello' };
  const steps = scenario === 'partial' ? [type, click] :
    [click, { ...click, ...(scenario === 'sent' ? {} : { waitFor: 'Done' }) }, scenario === 'other-field' ? type : click];
  let receipt = scenario === 'stale', calls = 0, inputs = 0, focus = 5;
  const pixel = rect => ({ rect, pixels: Buffer.alloc(rect.width * rect.height * 3) });
  const result = await runSequence({ args: { steps }, signal: controller.signal, handoff, recover,
    frame: { at: performance.now(), rect, png: pixel(rect), focus }, hwnd: win.hwnd, capture: pixel,
    validate() {}, focus: () => focus, hasText: async () => receipt, focusedText: async () => false,
    pointer: { checkpoint: () => ({ x: 0, y: 0 }), clear() {},
      async perform({ onCommit }) {
        if (++calls !== 2) { onCommit(); return; }
        if (scenario === 'sent') { onCommit(); move(15); }
        else { change({ mousePressed: false }); receipt = true; focus = 21; }
        handoff.guard();
      } },
    input: async ({ onCommit }) => {
      inputs++;
      onCommit();
      move(50);
      handoff.guard();
    },
  });
  const ok = scenario === 'skip';
  assert.equal(result.performed, ok, scenario);
  assert.equal(inputs, scenario === 'partial' ? 1 : 0);
  assert.equal(calls, scenario === 'partial' ? 0 : ok ? 3 : 2);
  if (ok) assert.deepEqual(result.completedByUser, [2]);
  else assert.ok(result.needsReview);
}
console.log('PASS manual launch, jitter, repeated intervention, timeout, Esc latch, stale receipt, focus and no replay');
