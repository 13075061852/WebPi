import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { isolatePi } from './helpers/isolated-pi.mjs';
import { ConversationIndex } from '../src/main/conversation/conversation-index.mjs';
import { SessionTurn } from '../src/main/conversation/session-turn.mjs';
import { conversationTitle, forgetConversation } from '../src/main/conversation/conversation-meta.mjs';

// Real bundled Pi 1.10, private synthetic histories, no model or user account.
const fixture = isolatePi('halo-session-index-');
const original = { fetch: globalThis.fetch, stream: fs.createReadStream, offline: process.env.PI_OFFLINE };
delete process.env.PI_HALO_PI_PATH;
process.env.PI_OFFLINE = '1';
globalThis.fetch = async () => { throw Error('No network permitted'); };
let reads = 0, bridge;
fs.createReadStream = (file, options) => {
  if (String(file).endsWith('.jsonl')) reads++;
  return original.stream(file, options);
};
syncBuiltinESMExports();
const timed = async action => {
  const start = performance.now(), before = reads;
  const rows = await action();
  return { rows, reads: reads - before, ms: Math.round((performance.now() - start) * 10) / 10 };
};

// Run a mutation after the OS captured file metadata but before the index
// receives it. Avoid timing assumptions and always restore the real fs method.
async function duringStat(method, file, nth, mutate, read) {
  const stat = fs.promises[method];
  let calls = 0, mutated = false;
  fs.promises[method] = async (...args) => {
    const result = await stat(...args);
    if (args[0] === file && ++calls === nth) {
      mutate();
      mutated = true;
    }
    return result;
  };
  try {
    const result = await read();
    assert.ok(mutated, 'The intended asynchronous stat boundary must be reached');
    return result;
  } finally { fs.promises[method] = stat; }
}

try {
  const { PiBridge, HaloStore, loadPi } = await import('../src/main/pi-bridge.mjs');
  const sdk = await loadPi();
  assert.equal(sdk.getAgentDir(), process.env.PI_CODING_AGENT_DIR);
  const a = path.join(fixture.dir, '中文 A'), b = path.join(fixture.dir, 'B');
  fs.mkdirSync(a); fs.mkdirSync(b);
  const store = new HaloStore(path.join(fixture.dir, 'settings.json'));
  store.set('projects', [{ cwd: a }, { cwd: b }]);
  bridge = new PiBridge(store);
  const sessions = [], count = 96;
  const make = (cwd, index, dir) => {
    const session = sdk.SessionManager.create(cwd, dir);
    const timestamp = 1700000000000 + 1000 * index;
    session.appendMessage({ role: 'user', content: [{ type: 'text', text: '问题 ' + index },
      { type: 'text', text: index ? '详情' : 'a'.repeat(10000) }], timestamp });
    session.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'private-content'.repeat(4400) }], timestamp: timestamp + 1 });
    if (index % 3 === 1) session.appendSessionInfo('   Session ' + index + '  ');
    if (index % 5 === 1) session.appendSessionInfo('');
    if (index === 2) {
      session.appendMessage({ role: 'toolResult', content: 'result', timestamp: timestamp + 500000 });
      fs.appendFileSync(session.getSessionFile(), '{invalid line}\n');
    }
    return session;
  };
  for (let i = 0; i < count; i++) sessions.push(make(a, i));
  const dir = sessions[0].getSessionDir();
  const bytes = sessions.reduce((sum, sm) => sum + fs.statSync(sm.getSessionFile()).size, 0);
  const sdkRows = async () => (await sdk.SessionManager.list(a)).map(row => ({
    file: row.path, id: row.id, name: conversationTitle(row.name || row.firstMessage),
    messageCount: row.messageCount, modified: row.modified, running: false,
  }));
  const baseline = await timed(sdkRows);
  const cold = await timed(() => bridge.listSessions(a));
  assert.deepEqual(cold.rows, baseline.rows);
  assert.equal(cold.reads, count);
  const repeats = 3;
  const repeat = async action => {
    let rows;
    for (let i = 0; i < repeats; i++) rows = await action();
    return rows;
  };
  const old = await timed(() => repeat(sdkRows));
  const warm = await timed(() => repeat(() => bridge.listSessions(a)));
  assert.deepEqual(warm.rows, old.rows);
  assert.equal(old.reads, repeats * count);
  assert.equal(warm.reads, 0, 'Unchanged files should only be statted');
  assert.ok(!fs.readFileSync(store.file, 'utf8').includes('private-content'));
  assert.equal(fs.readdirSync(dir).length, count, 'No new files in session directory');
  warm.rows[0].modified.setTime(0);
  warm.rows[0].running = true;
  assert.deepEqual(await bridge.listSessions(a), baseline.rows, 'Cached state must not be exposed to IPC callers');

  const changed = sessions[0], file = changed.getSessionFile();
  changed.appendSessionInfo('updated');
  const concurrent = await timed(() => Promise.all(Array.from({ length: 12 }, () => bridge.listSessions(a))));
  assert.equal(concurrent.reads, 1, 'Concurrent refreshes share the changed file read');
  assert.ok(concurrent.rows.every(rows => rows.find(row => row.file === file).name === 'updated'));
  const firstStamp = fs.statSync(file);
  const replacement = file + '.replace';
  fs.writeFileSync(replacement, fs.readFileSync(file, 'utf8').replace('updated', 'revised'));
  fs.utimesSync(replacement, firstStamp.atime, firstStamp.mtime);
  fs.renameSync(replacement, file);
  const replaced = await timed(() => bridge.listSessions(a));
  assert.equal(replaced.reads, 1);
  assert.equal(replaced.rows.find(r => r.file === file).name, 'revised');
  const added = make(a, 999);
  const deleted = sessions[1].getSessionFile();
  fs.unlinkSync(deleted);
  const external = await timed(() => bridge.listSessions(a));
  assert.equal(external.reads, 1);
  assert.equal(external.rows[0].file, added.getSessionFile());
  assert.ok(!external.rows.some(r => r.file === deleted));
  assert.equal(external.rows.length, count);
  await bridge.renameSession(file, 'custom title');
  assert.equal((await bridge.listSessions(a)).find(r => r.file === file).name, 'custom title');
  assert.equal((await bridge.listSessions(b)).length, 0);
  assert.ok(!fs.existsSync(sdk.SessionManager.create(b).getSessionDir()), 'Discovery should not create empty folders');

  // Shared directory, separate projects. Exercise live flags and old remote
  // bindings independently of file changes, including a hidden empty draft.
  const shared = path.join(fixture.dir, 'mixed');
  const first = make(a, 1, shared), other = make(b, 2, shared);
  const cache = new ConversationIndex({ maxFiles: 2 });
  const pool = new Map(), targets = new Map();
  const list = cwd => cache.list(sdk, cwd, shared, pool, targets, store);
  const mixed = await timed(() => Promise.all([list(a), list(b)]));
  assert.equal(mixed.reads, 2);
  assert.deepEqual(mixed.rows.map(rows => rows.map(r => r.file)), [[first.getSessionFile()], [other.getSessionFile()]]);
  const session = { sessionFile: first.getSessionFile(), sessionId: first.getSessionId(), messages: [] };
  const live = { runtime: { session }, cwd: a, busy: 1 };
  pool.set('local', live);
  assert.equal((await list(a))[0].running, true);
  live.busy = 0;
  assert.equal((await list(a))[0].running, false);
  session.isStreaming = true;
  targets.set(session.sessionId, 'remote');
  assert.deepEqual(await list(a), []);
  assert.equal((await cache.servers(pool, targets, store))[0].running, true);
  targets.clear();
  store.data.serverSessions = { [session.sessionFile]: { serverId: 'remote', file: session.sessionFile } };
  assert.deepEqual(await list(a), []);
  store.data.serverSessions = {};
  session.messages.push({ role: 'user', content: 'local task' });
  fs.unlinkSync(session.sessionFile);
  live.createdAt = 1000;
  assert.equal((await list(a))[0].modified, live.createdAt);
  live.turn = new SessionTurn();
  live.turn.update({ type: 'agent_start' });
  const [pending] = await list(a);
  assert.ok(pending.running);
  assert.equal(pending.modified, live.turn.startedAt);
  session.messages[0].timestamp = live.turn.startedAt + 300;
  assert.equal((await list(a))[0].modified, session.messages[0].timestamp);
  session.isStreaming = false;
  assert.deepEqual(await list(a), [], 'Externally deleted idle sessions must not reappear');
  pool.clear();
  for (let i = 0; i < 5; i++) make(a, 10 + i, shared);
  assert.equal((await list(a)).length, 5, 'The LRU limit must not truncate the visible list');
  assert.equal(cache.size, 2);
  assert.equal((await timed(() => list(a))).reads, 4, 'Bounded cache retains hits above capacity');

  const raceDir = path.join(fixture.dir, 'races'), index = new ConversationIndex();
  const raceStore = new HaloStore(path.join(fixture.dir, 'race-settings.json'));
  const discover = (source = sdk) => index.list(source, a, raceDir, pool, targets, raceStore);
  const racingFile = make(a, 50, raceDir).getSessionFile();
  const contents = fs.readFileSync(racingFile, 'utf8');
  const remove = () => {
    fs.unlinkSync(racingFile);
    index.forget(racingFile);
    forgetConversation(raceStore, racingFile);
  };
  const stale = await duringStat('lstat', racingFile, 2, remove, () => Promise.all([discover(), discover()]));
  assert.deepEqual(stale, [[], []], 'A deleted file cannot survive either reader of a shared scan');
  assert.equal(index.size, 0, 'A delayed stat cannot reinsert a deleted file into the LRU');
  assert.deepEqual(raceStore.data.conversationOrder || [], []);
  fs.writeFileSync(racingFile, contents);
  assert.equal((await discover()).length, 1, 'A path is reusable after interrupted readers finish');
  let afterDelete;
  const hit = await duringStat('lstat', racingFile, 1, () => {
    remove();
    fs.writeFileSync(racingFile, contents.replace('问题 50', '新记录'));
    afterDelete = discover();
  }, discover);
  assert.deepEqual(hit, []);
  assert.match((await afterDelete)[0].name, /^新记录/, 'A post-delete lookup must not join the original scan');
  assert.equal((await timed(discover)).reads, 0, 'A stale cache hit must not replace the new summary');
  const fallback = { SessionManager: { async list() {
    remove();
    return [{ path: racingFile, messageCount: 2, firstMessage: 'stale' }];
  } } };
  assert.deepEqual(await discover(fallback), [], 'Custom SDK results must respect deletion during list()');
  assert.deepEqual(raceStore.data.conversationOrder, []);

  // Deleting a remote file, removing a whole server (without deleting its
  // files), or updating its metadata while a stat is pending must win.
  fs.writeFileSync(racingFile, contents);
  const remote = { serverId:'S', file:racingFile, name:'before' };
  const servers = () => index.servers(pool, targets, raceStore);
  raceStore.data.serverSessions = { [racingFile]: remote };
  const deletedRemote = await duringStat('stat', racingFile, 1, () => {
    remove();
    raceStore.data.serverSessions = {};
  }, servers);
  assert.deepEqual(deletedRemote, []);
  assert.deepEqual(raceStore.data.conversationOrder, [], 'No stale metadata may be persisted');
  fs.writeFileSync(racingFile, contents);
  raceStore.data.serverLastSessions = { S: racingFile };
  assert.deepEqual(await duringStat('stat', racingFile, 1, () => {
    raceStore.data.serverLastSessions = {};
  }, servers), []);
  raceStore.data.serverSessions = { [racingFile]: remote };
  const updatedRemote = { ...remote, name:'after', modified: 1234 };
  assert.deepEqual(await duringStat('stat', racingFile, 1, () => {
    raceStore.data.serverSessions[racingFile] = updatedRemote;
  }, servers), [updatedRemote]);
  console.log('PASS in-flight deletion, path reuse, custom SDK and remote metadata races');
  console.log('PASS real SDK conversation index', JSON.stringify({ files: count, bytes, repeats,
    sdk: { reads: old.reads, ms: old.ms }, indexed: { reads: warm.reads, ms: warm.ms },
    cold: { sdkMs: baseline.ms, indexedMs: cold.ms }, concurrentRefreshes: 12, changedFileReads: concurrent.reads }));
} finally {
  fs.createReadStream = original.stream;
  globalThis.fetch = original.fetch;
  if (original.offline === undefined) delete process.env.PI_OFFLINE;
  else process.env.PI_OFFLINE = original.offline;
  await bridge?.dispose();
  fixture.cleanup();
  syncBuiltinESMExports();
}
