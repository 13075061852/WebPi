import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createStartupLifecycle } from '../src/main/startup-lifecycle.mjs';
import { waitForStartupFrame } from '../src/renderer/js/startup.mjs';
import { rendererEvent } from '../src/main/renderer-event.mjs';

// A fast background restore must never show a blank renderer. An early error
// must still reveal retry controls when the renderer finally paints.
for (const error of [true, false]) {
  let shows = 0;
  const early = createStartupLifecycle({ reveal: () => { shows++; } });
  early.begin('core');
  if (error) early.fail('core', 'fixture');
  else { early.complete('core'); early.complete('workspace'); }
  early.wired();
  assert.equal(shows, 0);
  early.painted();
  assert.equal(shows, 1);
  assert.equal(early.snapshot().ready, !error);
}

const partial = { content: [{ type: 'text', text: '答'.repeat(50000) }] };
for (const type of ['text_delta', 'thinking_delta', 'toolcall_delta']) {
  const packet = { seq: 5, sessionId: 'active', event: { type: 'message_update', message: partial,
    assistantMessageEvent: { type, partial, delta: '新' } } };
  const sent = rendererEvent(packet, 'active');
  assert.deepEqual(sent, { seq: 5, sessionId: 'active', event: { type: 'message_update',
    assistantMessageEvent: { type, delta: '新' } } });
  assert.equal(rendererEvent(packet, 'other'), null, 'Background deltas never cross IPC');
  assert.equal(packet.event.assistantMessageEvent.partial, partial, 'Snapshot retains original content');
}
const done = { seq: 6, sessionId: 'other', event: { type: 'agent_settled' } };
assert.equal(rendererEvent(done, 'active'), done, 'Background badges still get lifecycle events');
const completed = { sessionId: 'active', event: { type: 'message_end', message: { role: 'assistant', ...partial } } };
assert.equal(rendererEvent(completed, 'active'), completed, 'Non-streaming final answers stay complete');
assert.deepEqual(rendererEvent({ event: { type: 'agent_end', messages: [partial], willRetry: true } }, 'active'),
  { event: { type: 'agent_end', willRetry: true } });

// Workspace handoff must survive a hidden renderer whose frame never arrives.
for (const first of ['frame', 'timer']) {
  let frameCallback, timerCallback, cancelled = false, cleared = false, settled = false;
  const waiting = waitForStartupFrame({
    requestAnimationFrame(fn) { frameCallback = fn; return 1; },
    cancelAnimationFrame(id) { assert.equal(id, 1); cancelled = true; },
    setTimeout(fn, delay) { assert.equal(delay, 50); timerCallback = fn; return 2; },
    clearTimeout(id) { assert.equal(id, 2); cleared = true; },
  }).then(() => { settled = true; });
  await Promise.resolve();
  assert.equal(settled, false, 'Restoration yields before revealing');
  (first === 'frame' ? frameCallback : timerCallback)();
  await waiting;
  assert.ok(cancelled && cleared && settled, 'Either route cleans up both callbacks');
}

// A painted shell warms the core, but the small window stays until work completes.
for (const order of [['painted', 'wired'], ['wired', 'painted']]) {
  let time = 120, reveals = 0, starts = 0;
  const updates = [];
  const lifecycle = createStartupLifecycle({ now: () => time, onChange: state => updates.push(state), onInterfaceReady: () => starts++, reveal: () => reveals++ });
  lifecycle[order[0]]();
  assert.equal(reveals, 0, 'A blank or unwired window must not be shown');
  time = 200; lifecycle[order[1]]();
  assert.equal(starts, 1, 'Start core preparation as soon as the hidden shell is ready');
  assert.equal(reveals, 0, 'Do not show the large window over the launch animation');
  assert.equal(lifecycle.snapshot().ready, false);
  lifecycle.painted(); lifecycle.wired();
  assert.equal(starts, 1, 'Duplicate paint/wiring must not start the core twice');
  time = 450; lifecycle.begin('core');
  time = 750; lifecycle.complete('core'); lifecycle.begin('workspace');
  assert.equal(lifecycle.snapshot().ready, false, 'Session ready must not imply history restoration complete');
  assert.equal(reveals, 0, 'History restoration must finish before the handoff');
  time = 950; lifecycle.complete('workspace');
  const ready = lifecycle.snapshot();
  assert.equal(ready.ready, true);
  assert.equal(ready.timings.windowShown, 950);
  assert.equal(ready.timings.workspaceReady, 950);
  lifecycle.complete('workspace');
  assert.equal(reveals, 1, 'Repeated completion cannot reveal twice');
  assert.ok(updates.length > 4);
}

for (const stage of ['core', 'workspace']) {
  let reveals = 0;
  const lifecycle = createStartupLifecycle({ reveal: () => reveals++ });
  lifecycle.painted(); lifecycle.wired();
  if (stage === 'workspace') lifecycle.complete('core');
  lifecycle.fail(stage, new Error('加载失败'));
  const failure = lifecycle.snapshot();
  assert.equal(reveals, 1, 'Failures must expose the main retry controls instead of trapping the splash');
  assert.equal(failure.ready, false);
  lifecycle.begin(stage); lifecycle.complete('core'); lifecycle.complete('workspace');
  assert.equal(lifecycle.snapshot().ready, true);
  assert.equal(reveals, 1);
  assert.equal(failure.steps.find(step => step.id === stage).status, 'error');
}

// Closing/quitting while startup tasks are pending must never resurrect a window.
let reveals = 0, updates = 0;
const closed = createStartupLifecycle({ reveal: () => reveals++, onChange: () => updates++ });
closed.painted(); closed.dispose(); closed.wired(); closed.complete('core');
assert.equal(reveals, 0); assert.equal(updates, 0);

for (const readyFirst of [true, false]) {
  const failed = createStartupLifecycle({ reveal: () => reveals++ });
  if (readyFirst) failed.wired();
  failed.fail('interface', 'Renderer initialization failed');
  failed.painted(); failed.wired();
  assert.equal(reveals, 0, 'Late paint/readiness must not reveal a renderer that failed to initialize');
}

// Constructed-but-unwired renderers used to lose fatal startup errors and final ready state.
const source = fs.readFileSync('src/main/main.mjs', 'utf8');
const events = [];
const context = vm.createContext({
  mainWin: { isDestroyed: () => false, webContents: { send: (...args) => events.push(args) } },
  LIMITS: { EARLY_EVENTS: 2 },
});
const start = source.indexOf('  const pendingEvents = []');
const end = source.indexOf('  const completionNotifications =', start);
assert.ok(start >= 0 && end > start, 'Startup fixture must end before notification wiring');
vm.runInContext(source.slice(start, end) + '\nglobalThis.send = emit; globalThis.listen = () => { rendererReady = true; flushPendingEvents(); };', context);
context.send('halo:state', { ready: false });
context.send('halo:error', { message: 'Initialization failed' });
context.send('pi:event', { seq: 1 });
context.send('halo:state', { ready: true });
assert.equal(events.length, 0);
context.listen();
assert.deepEqual(events.map(([channel]) => channel), ['halo:state', 'halo:error', 'pi:event']);
assert.equal(events[0][1].ready, true);
context.listen();
assert.equal(events.length, 3, 'Buffered events must not replay twice');
context.send('pi:event', { seq: 2 });
assert.equal(events.length, 4);
console.log('PASS small-window startup gate, hidden core preparation, workspace handoff, failure recovery, close race and early event retention');
