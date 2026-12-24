import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mock } from 'node:test';
import { isolatePi } from './helpers/isolated-pi.mjs';

const fixture = isolatePi('halo-session-retention-');
const { PiBridge, HaloStore } = await import('../src/main/pi-bridge.mjs');
const store = new HaloStore(path.join(fixture.dir, 'settings.json'));
const options = { sessionDir: path.join(fixture.dir, 'sessions') };
const bridge = new PiBridge(store, {}, options);
bridge.servers = { list: () => [{ id: 'first' }, { id: 'second' }] };
function append(text) {
  const message = { role: 'user', content: [{ type: 'text', text }] };
  bridge.session.sessionManager.appendMessage(message);
  bridge.session.messages.push(message);
  bridge._noteSession();
}
const gate = Promise.withResolvers();
const requests = [];
try {
  await bridge.start(fixture.dir);
  await bridge.switchProject(fixture.dir);
  append('local only');
  const local = bridge.session;
  const project = bridge._findProject(bridge.cwd);
  assert.equal(project.lastSession, local.sessionFile);
  await bridge.selectServer('first');
  assert.notEqual(bridge.session, local);
  assert.equal(bridge.session.messages.length, 0);
  assert.equal(bridge.session.sessionManager.getCwd(), bridge.serverWorkspace('first'));
  assert.equal(bridge.serverTargets.has(local.sessionId), false);
  append('remote only');
  const remote = bridge.session;
  assert.equal(project.lastSession, local.sessionFile);
  assert.equal(store.data.serverLastSessions.first, remote.sessionFile);
  store.data.serverLastSessions.second = remote.sessionFile;
  await bridge.selectServer('second');
  const draft = bridge.session;
  assert.equal(draft.messages.length, 0, 'Stale history pointers cannot cross servers');
  assert.equal(bridge.serverTargets.get(remote.sessionId), 'first');
  await bridge.selectServer('first');
  assert.equal(bridge.session, remote);
  await bridge.selectServer(null);
  assert.equal(bridge.session, local);
  await bridge.selectServer('second');
  assert.equal(bridge.session, draft, 'Reuse the idle server draft');

  project.lastSession = remote.sessionFile;
  const restarted = new PiBridge(store, {}, options);
  restarted.servers = bridge.servers;
  try {
    await restarted.start(fixture.dir);
    assert.equal(restarted.session.sessionId, local.sessionId, 'Recover the local project after an old server binding');
    await restarted.selectServer('first');
    assert.equal(restarted.session.sessionId, remote.sessionId);
  } finally { await restarted.dispose(); }

  for (let i = 0; i < 10; i++) {
    const cwd = path.join(fixture.dir, 'project-' + i);
    fs.mkdirSync(cwd);
    await bridge.newSession(null, { cwd });
    bridge.session.prompt = () => gate.promise;
    requests.push(bridge.prompt('waiting for input hook'));
    if (!i) await bridge.abort(); // The SDK abort may resolve before the prompt hook.
  }
  const active = bridge.session;
  assert.equal(bridge.previewContexts.size, 10, 'Unsettled requests survive idle pool pressure');
  assert.equal(bridge.serverTargets.has(draft.sessionId), false, 'Evicted unpersisted draft binding released');
  assert.equal(bridge.serverTargets.get(remote.sessionId), 'first', 'Persisted server binding preserved');
  gate.resolve();
  await Promise.all(requests);
  assert.equal(bridge.previewContexts.size, PiBridge.POOL_LIMIT, 'Reclaim idle sessions even without focus changes');
  assert.equal(bridge.session, active);
  assert.ok(bridge.previewContexts.has(active.sessionId));
  const restored = await bridge.selectServer('second');
  assert.equal(restored.resumeDraftId, draft.sessionId);
  assert.equal(bridge.serverTargets.get(restored.sessionId), 'second');

  // A single idle timer trims only persisted, quiescent chats. Keep all live
  // work and never lose the composer or a response not written by the SDK.
  await bridge.dispose();
  mock.timers.enable({ apis: ['setTimeout'] });
  const saved = [];
  for (let i = 0; i < PiBridge.POOL_LIMIT; i++) {
    const cwd = path.join(fixture.dir, 'saved-' + i);
    fs.mkdirSync(cwd);
    if (!i) await bridge.start(cwd);
    else await bridge.newSession(null, { cwd });
    append('内容 ' + i);
    saved.push(bridge.session);
    bridge.previewContexts.set(bridge.session.sessionId, {});
  }
  const [retrying, pending, compacting, unsaved, releasable, focused] = saved;
  retrying.isRetrying = true;
  pending.pendingMessageCount = 1;
  compacting.isCompacting = true;
  fs.unlinkSync(unsaved.sessionFile);
  mock.timers.tick(PiBridge.IDLE_POOL_DELAY_MS - 1);
  assert.equal(bridge.previewContexts.size, saved.length);
  mock.timers.tick(1);
  assert.equal(bridge.previewContexts.size, saved.length - 1);
  assert.equal(bridge.previewContexts.has(releasable.sessionId), false);
  assert.equal(bridge.session, focused);
  assert.equal(bridge.updateTasks().length, 3);
  for (const session of [retrying, pending, compacting]) {
    assert.equal(bridge.isProjectBusy(session.sessionManager.getCwd()), true);
    await assert.rejects(bridge.deleteSession(session.sessionFile), /任务进行中/);
    assert.equal(fs.existsSync(session.sessionFile), true);
  }
  await assert.rejects(bridge.start(fixture.dir), /任务进行中/);
  retrying.isRetrying = false;
  pending.pendingMessageCount = 0;
  compacting.isCompacting = false;
  unsaved.sessionManager.save();
  await bridge.openSession(releasable.sessionFile);
  assert.equal(bridge.session.sessionId, releasable.sessionId);
  assert.equal(bridge.session.messages[0].content[0].text, '内容 4');
  bridge.previewContexts.set(bridge.session.sessionId, {});
  mock.timers.tick(PiBridge.IDLE_POOL_DELAY_MS);
  assert.equal(bridge.previewContexts.size, PiBridge.IDLE_POOL_LIMIT);
  assert.ok(bridge.previewContexts.has(focused.sessionId));
  assert.ok(bridge.previewContexts.has(releasable.sessionId));
} finally {
  gate.resolve();
  await Promise.allSettled(requests);
  await bridge.dispose();
  mock.timers.reset();
  store.flush();
  fixture.cleanup();
}
assert.equal(bridge.previewContexts.size, 0);
console.log('PASS local and server ownership, draft eviction, pending abort, pool reclamation and shutdown');
