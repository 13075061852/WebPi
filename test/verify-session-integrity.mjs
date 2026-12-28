import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isolatePi } from './helpers/isolated-pi.mjs';
import { OutputRate } from '../src/shared/output-rate.mjs';

const fixture = isolatePi('halo-session-integrity-');
const { PiBridge, HaloStore } = await import('../src/main/pi-bridge.mjs');
const a = path.join(fixture.dir, 'a'), b = path.join(fixture.dir, 'b');
fs.mkdirSync(a); fs.mkdirSync(b);
const store = new HaloStore(path.join(fixture.dir, 'settings.json'));
store.set('projects', [{ cwd: a }]);
const bridge = new PiBridge(store, {}, { sessionDir: path.join(fixture.dir, 'sessions') });
bridge.servers = { list: () => [{ id: 'server-a' }, { id: 'server-b' }] };
const record = (text) => {
  const message = { role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() };
  bridge.session.sessionManager.appendMessage(message);
  bridge.session.agent.state.messages.push(message);
  bridge._noteSession();
  return bridge.session.sessionFile;
};
try {
  await bridge.start(a);
  assert.equal(bridge.publicState().serverId, null, 'Local workspace is distinguishable from server workspaces');
  const fileA = record('A');
  const originalNow = Date.now;
  const user = bridge.session.messages.at(-1);
  try {
    let now = originalNow();
    Date.now = () => now;
    const emit = event => bridge.session.emit(event);
    const steps = [], thoughts = [];
    bridge.onEvent((channel, { event }) => {
      if (channel === 'pi:event' && event.type.startsWith('tool_execution_')) steps.push([event.toolCallId, event.stepAt]);
      if (channel === 'pi:event' && event.type.startsWith('message_') && event.stepAt) thoughts.push(event.stepAt);
    });
    emit({ type: 'tool_execution_start', toolCallId: 'stale', toolName: 'read' });
    emit({ type: 'agent_start' });
    assert.deepEqual(bridge.snapshotView().toolTimings, {});
    steps.length = 0;
    emit({ type: 'message_start', message: user });
    const live = bridge.session.messages, originalLength = live.length;
    const assistant = { role: 'assistant', timestamp: now, content: [{ type: 'thinking', thinking: '分析' }], usage: { output: 100 } };
    const delta = (type, contentIndex, delta) => emit({ type: 'message_update', assistantMessageEvent: { type, contentIndex, delta, partial: assistant } });
    emit({ type: 'message_start', message: assistant });
    delta('thinking_delta', 0, '分析');
    const thinking = bridge.snapshotView().partial;
    now += 500;
    assistant.content.push({ type: 'text', text: '结论' });
    delta('text_delta', 1, '结论');
    assert.deepEqual(thinking.content[0].stepTiming, { start: now - 500 });
    assert.deepEqual(bridge.snapshotView().partial.content[0].stepTiming, { start: now - 500, end: now });
    now += 250;
    assistant.content.push({ type: 'thinking', thinking: '检查' });
    delta('thinking_delta', 2, '检');
    now += 250;
    delta('thinking_delta', 2, '查');
    assistant.content.push({ type: 'toolCall', id: '__proto__', name: 'bash' }, { type: 'toolCall', id: 'constructor', name: 'read' });
    live.push(assistant);
    emit({ type: 'message_end', message: assistant });
    assert.deepEqual(thoughts, [now - 1000, now - 500, now - 250, now]);
    assert.deepEqual(bridge.snapshotView(true).messages.at(-1).content[2].stepTiming, { start: now - 250, end: now });
    assert.equal(bridge.snapshotMessages([structuredClone(assistant)])[0].content[0].stepTiming, undefined, 'No SDK mutation or matching old messages by timestamp');
    // Overlapping tools share the same timestamps on the live stream and on restore.
    const start = now;
    emit({ type: 'tool_execution_start', toolCallId: '__proto__', toolName: 'bash' });
    now += 1000;
    emit({ type: 'tool_execution_start', toolCallId: 'constructor', toolName: 'read' });
    const running = bridge.snapshotView();
    assert.deepEqual(running.activeTools, { ['__proto__']: 'bash', constructor: 'read' });
    now += 3000;
    const picture = { type: 'image', mimeType: 'image/png', data: 'YWJj' };
    emit({ type: 'tool_execution_end', toolCallId: 'constructor', result: { content: [picture] }, durationMs: 3000 });
    const partial = bridge.snapshotView();
    const image = partial.messages.at(-1), sessionId = bridge.session.sessionId;
    assert.deepEqual(image.content, [{ type: 'image', part: 0, mimeType: picture.mimeType }]);
    assert.equal(image.durationMs, 3000);
    assert.equal(image.imageMessage, live.length + 1, 'Out-of-order read keeps the eventual absolute image offset');
    const ref = { message: image.imageMessage, part: 0, toolCallId: image.toolCallId };
    const uri = 'data:image/png;base64,YWJj';
    assert.equal(bridge.historyImage(sessionId, ref), uri);
    assert.throws(() => bridge.historyImage('other', ref), /会话已切换/);
    for (const change of [{ message: live.length }, { toolCallId: '__proto__' }, { part: 1 }, { inline: 0 }]) {
      assert.throws(() => bridge.historyImage(sessionId, { ...ref, ...change }), /图片已不可用/);
    }
    assert.deepEqual(partial.toolTimings, { ['__proto__']: { start }, constructor: { start: start + 1000, end: now } });
    assert.deepEqual(running.toolTimings.constructor, { start: start + 1000 }, 'A past snapshot must not acquire later end times');
    partial.toolTimings.__proto__.start = 0;
    now += 5000; // Nine seconds of tool execution are excluded from generation rate.
    const failure = { type: 'text', text: 'failed' };
    emit({ type: 'tool_execution_end', toolCallId: '__proto__', isError: true, result: { content: [failure, picture], details: { private: true } } });
    assert.deepEqual(steps, [['__proto__', start], ['constructor', start + 1000], ['constructor', start + 4000], ['__proto__', now]]);
    const finished = bridge.snapshotView();
    assert.deepEqual(finished.activeTools, {});
    assert.deepEqual(finished.toolTimings.__proto__, { start, end: now }, 'Changing a snapshot cannot change live timing');
    assert.equal(finished.toolTimings.constructor.end, start + 4000);
    const failed = finished.messages.find(m => m.toolCallId === '__proto__');
    assert.equal(failed.isError, true);
    assert.deepEqual(failed.content, [failure]);
    assert.equal(failed.details, undefined);
    const official = [
      { role: 'toolResult', toolCallId: '__proto__', toolName: 'bash', isError: true, content: [failure] },
      { role: 'toolResult', toolCallId: 'constructor', toolName: 'read', content: [picture] },
    ];
    live.push(...official);
    assert.equal(bridge.snapshotView().messages.length, live.length, 'No duplicates when Pi publishes messages just before message_end');
    for (const message of official) emit({ type: 'message_end', message });
    assert.equal(bridge.historyImage(sessionId, ref), uri);
    live.splice(originalLength);
    assert.equal(bridge.snapshotView().messages.length, originalLength, 'Formal results release transient content');
    assert.throws(() => bridge.historyImage(sessionId, ref), /图片已不可用/);
    emit({ type: 'message_start', message: { role: 'assistant' } });
    emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '最终' } });
    now += 1000;
    emit({ type: 'message_update', assistantMessageEvent: { type: 'toolcall_delta', delta: '{}' } });
    emit({ type: 'message_end', message: { role: 'assistant', usage: { output: 20 } } });
    emit({ type: 'agent_settled' });
    assert.deepEqual(bridge.snapshotView().toolTimings, {});
    assert.equal(bridge.snapshotMessages([assistant])[0].content[0].stepTiming, undefined);
    emit({ type: 'tool_execution_end', toolCallId: 'constructor' });
    assert.deepEqual(bridge.snapshotView().toolTimings, {}, 'Late tool events cannot revive a settled turn');
    const saved = bridge.snapshotView().turnTimings[String(user.timestamp)];
    assert.equal(Object.hasOwn(saved, 'toolTimings'), false);
    assert.equal(new OutputRate(saved.outputRate).average(), '60.0 token/s');
    assert.equal(saved.end - saved.start, 11000);
    const restarted = new HaloStore(store.file);
    assert.deepEqual(restarted.data.turnTimings[bridge.session.sessionId][String(user.timestamp)], saved);
    emit({ type: 'message_start', message: { role: 'user', timestamp: user.timestamp + 1 } });
    assert.deepEqual(bridge.snapshotView().turnTimings[String(user.timestamp)], saved, 'Next turn cannot overwrite the earlier rate');
  } finally { Date.now = originalNow; bridge.emitter = null; }
  const durations = bridge.snapshotMessages([
    ...[0, 123.5, -1, NaN, Infinity, '200', undefined].map(durationMs => ({ role: 'toolResult', durationMs })),
    { role: 'assistant', durationMs: 100 },
  ]);
  assert.deepEqual(durations.filter(m => Object.hasOwn(m, 'durationMs')).map(m => m.durationMs), [0, 123.5]);
  bridge._recomputeUsageFromSession(); // Synthetic rate events above are not persisted model messages.
  const message = { role: 'assistant', content: [{ type: 'text', text: 'done' }],
    usage: { input: 100, output: 20, cacheRead: 10, cacheWrite: 5, cost: { total: 0.1 } } };
  bridge.session.sessionManager.appendMessage(message);
  bridge.session.agent.state.messages.push(message);
  bridge.session.emit({ type: 'message_end', message });
  bridge.session.emit({ type: 'turn_end', message, toolResults: [] });
  const expected = { input: 100, output: 20, cacheRead: 10, cacheWrite: 5, cost: 0.1 };
  assert.deepEqual(bridge.publicState().usage, expected);
  bridge._recomputeUsageFromSession();
  assert.deepEqual(bridge.publicState().usage, expected, 'Live usage equals restored history usage');

  await bridge.start(a);
  assert.equal(bridge.session.sessionFile, fileA, 'Restart restores the last session without clicking it');
  assert.deepEqual(bridge.publicState().usage, expected, 'Startup state includes restored usage');
  await bridge.start(a);
  assert.deepEqual(bridge.publicState().usage, expected, 'Repeated restart must not double count usage');

  const runningSession = bridge.session;
  runningSession.isStreaming = true;
  runningSession.emit({ type: 'agent_start' });
  runningSession.emit({ type: 'tool_execution_start', toolCallId: 'background', toolName: 'read' });
  const backgroundStart = bridge.snapshotView().toolTimings.background.start;
  await bridge.newSession();
  assert.deepEqual(bridge.snapshotView().toolTimings, {}, 'Tool timing belongs only to the running session');
  runningSession.emit({ type: 'tool_execution_end', toolCallId: 'background', isError: true, result: { content: [{ type: 'text', text: 'failed' }] } });
  assert.equal(bridge.snapshotView().messages.some(m => m.toolCallId === 'background'), false);
  const { SessionManager } = await import('./fixtures/pi-sdk.js');
  const originalList = SessionManager.list;
  try {
    SessionManager.list = async () => []; // The SDK has not indexed the new file yet.
    const listed = await bridge.listSessions(a);
    const background = listed.find(item => item.file === fileA);
    assert.ok(background, 'Background conversation survives an empty disk index');
    assert.equal(background.running, true);
    assert.equal(background.name, 'A');
    assert.equal(background.id, runningSession.sessionId);
    assert.equal((await bridge.listSessions(b)).some(item => item.file === fileA), false);
  } finally { SessionManager.list = originalList; runningSession.isStreaming = false; }
  await bridge.openSession(fileA);
  const restored = bridge.snapshotView().toolTimings.background;
  assert.equal(restored.start, backgroundStart);
  assert.ok(restored.end >= restored.start, 'Background tools retain their completion time until settlement');
  assert.equal(bridge.snapshotView().messages.at(-1).isError, true);
  runningSession.emit({ type: 'agent_settled' });
  assert.equal(bridge.snapshotView().messages.some(m => m.toolCallId === 'background'), false);
  assert.equal((await bridge.listSessions(a)).filter(item => item.file === fileA).length, 1, 'Disk and live lists are deduplicated');

  await bridge.switchProject(b);
  const fileB = record('B');
  bridge.session.isStreaming = true;
  await assert.rejects(bridge.deleteSession(fileB), /任务进行中/);
  assert.ok(fs.existsSync(fileB));
  bridge.session.isStreaming = false;
  assert.equal((await bridge.deleteSession(fileB)).switched, true);
  assert.equal(PiBridge.normPath(bridge.cwd), PiBridge.normPath(b));
  assert.equal(PiBridge.normPath(bridge.session.sessionManager.getCwd()), PiBridge.normPath(b));
  assert.notEqual(bridge.session.sessionFile, fileA);
  assert.equal(store.data.projects.find(p => PiBridge.normPath(p.cwd) === PiBridge.normPath(b)).lastSession, null);
  assert.ok(fs.existsSync(fileA), 'Deleting B preserves A history');
  const localB = bridge.session.sessionFile;
  await bridge.openSession(fileA);
  assert.equal(PiBridge.normPath(bridge.publicState().cwd), PiBridge.normPath(a));
  assert.deepEqual(bridge.publicState().usage, expected);
  await bridge.openSession(localB);

  await bridge.newSession('server-a');
  assert.equal(bridge.publicState().serverId, 'server-a');
  const firstServer = record('server A older'), firstId = bridge.session.sessionId;
  await bridge.newSession('server-b');
  assert.equal(bridge.publicState().serverId, 'server-b');
  const otherServer = record('server B'), otherId = bridge.session.sessionId;
  await bridge.newSession('server-a');
  const currentServer = record('server A newest'), currentId = bridge.session.sessionId;
  await bridge.deleteSession(currentServer);
  assert.equal(bridge.session.sessionFile, firstServer, 'Deleting a server session stays on that server when possible');
  assert.equal(bridge.serverTargets.get(bridge.session.sessionId), 'server-a');
  assert.equal(bridge.serverTargets.has(currentId), false);
  await bridge.deleteSession(firstServer);
  assert.equal(bridge.session.sessionFile, localB, 'The last server session returns to the selected local project');
  assert.equal(bridge.publicState().serverId, null);
  assert.equal(PiBridge.normPath(bridge.session.sessionManager.getCwd()), PiBridge.normPath(b));
  assert.equal(PiBridge.normPath(bridge.cwd), PiBridge.normPath(b));
  assert.equal(bridge.serverTargets.has(firstId), false);
  assert.equal((await bridge.serverConversations()).some(row => row.serverId === 'server-a'), false);
  assert.equal((await bridge.deleteSession(otherServer)).switched, false);
  assert.equal(bridge.serverTargets.has(otherId), false);
  assert.equal((await bridge.serverConversations()).length, 0);
  const saved = new HaloStore(store.file);
  assert.equal(saved.data.serverSessions[firstServer], undefined);
  assert.equal(saved.data.serverLastSessions['server-a'], undefined);
  console.log('PASS usage counts once; project deletion/cwd isolation; busy rejection; server fallback and persistent cleanup');
} finally {
  await bridge.dispose();
  fixture.cleanup();
}
