import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { isolatePi } from './helpers/isolated-pi.mjs';

const fixture = isolatePi('halo-project-selection-');
const { PiBridge, HaloStore } = await import('../src/main/pi-bridge.mjs');
const [a, b, c] = ['a', 'b', 'c'].map(name => path.join(fixture.dir, name));
for (const dir of [a, b, c]) fs.mkdirSync(dir);
const bridge = new PiBridge(new HaloStore(path.join(fixture.dir, 'settings.json')), {}, { sessionDir: path.join(fixture.dir, 'sessions') });
const releases = [];
let aborts = 0;
function runTask(session) {
  session.prompt = () => {
    // The real runtime persists the user message before executing a task.
    // Empty drafts are intentionally excluded from the conversation list.
    const message = { role: 'user', content: [{ type: 'text', text: 'Keep working' }], timestamp: Date.now() };
    session.sessionManager.appendMessage(message);
    session.agent.state.messages.push(message);
    session.isStreaming = true;
    return new Promise(resolve => releases.push(() => { session.isStreaming = false; resolve(); }));
  };
  const abort = session.abort.bind(session);
  session.abort = async () => { aborts++; await abort(); };
  return bridge.prompt('Keep working');
}

try {
  await bridge.start(a);
  const sa = bridge.session, pa = runTask(sa);
  await bridge.switchProject(c);
  const sc = bridge.session, pc = runTask(sc);

  const source = fs.readFileSync('src/main/main.mjs', 'utf8');
  const handlers = new Map();
  let desktopRevocations = 0, voiceStops = 0;
  let selection = { canceled: false, filePaths: [b] };
  const context = vm.createContext({
    bridge, store: bridge.store, fs, path, mainWin: {},
    desktop: { revoke: () => { desktopRevocations++; } },
    live: { stop: () => { voiceStops++; } },
    normP: PiBridge.normPath,
    dialog: { showOpenDialog: async () => selection },
    handle: (name, handler) => handlers.set(name, handler),
  });
  const queueStart = source.indexOf('  let sessionSwitchQueue = ');
  vm.runInContext(source.slice(queueStart, source.indexOf('  handle("halo:preview-touch"', queueStart)), context);
  const pickerStart = source.indexOf('  handle("halo:pick-project"');
  vm.runInContext(source.slice(pickerStart, source.indexOf('  /* ---------------- 插件与技能', pickerStart)), context);
  vm.runInContext(source.split('\n').find(line => line.includes('handle("halo:project-add"')), context);

  assert.equal(await handlers.get('halo:pick-project')(c), b);
  assert.equal(voiceStops, 0, 'Picking a folder does not end the current call');
  assert.equal(bridge.session, sc, 'Selecting a folder must not switch or reset the runtime');
  assert.equal(bridge.cwd, c.replaceAll('\\', '/'));
  assert.equal(aborts, 0);
  await handlers.get('halo:project-add')({ dir: b });
  assert.equal(voiceStops, 1, 'Changing projects detaches the previous voice session');
  assert.equal(bridge.cwd, b.replaceAll('\\', '/'));
  assert.ok(sa.isStreaming && sc.isStreaming, 'Adding a project must preserve both background tasks');
  assert.equal(aborts, 0);
  assert.equal(bridge.isProjectBusy(a), true, 'The Git mutation guard sees an active background project');
  assert.equal(bridge.isProjectBusy(c), true, 'The Git mutation guard checks every pooled session, not only the focused project');
  assert.equal(bridge.isProjectBusy(b), false, 'An idle focused project does not inherit another project\'s busy state');

  let alias = path.join(fixture.dir, 'alias-a');
  try {
    fs.symlinkSync(a, alias, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (!['EPERM', 'EACCES', 'ENOTSUP', 'EOPNOTSUPP'].includes(error.code)) throw error;
    console.log(`SKIP directory alias capability: ${process.platform} ${error.code}`);
    alias = null;
  }
  if (alias) assert.equal(bridge.isProjectBusy(alias), true, 'A junction or directory symlink cannot bypass the busy project guard');
  bridge.serverTargets.set(sc.sessionId, 'fixture-remote');
  try {
    assert.equal(bridge.isProjectBusy(c), false, 'A remote server session must not block a local Git project with the same cwd');
    assert.equal(bridge.isProjectBusy(a), true, 'Excluding a remote session preserves the other local project guard');
  } finally { bridge.serverTargets.delete(sc.sessionId); }
  assert.equal(bridge.isProjectBusy(c), true, 'Removing the remote marker restores the active local guard');
  await assert.rejects(bridge.removeProject(a), /任务进行中/, 'Active background project cannot be removed while busy');
  const forbidden = { removeFiles: async () => assert.fail('Must not recycle a busy or shared folder') };
  await assert.rejects(bridge.removeProject(a, forbidden), /任务进行中/);
  await bridge.openSession(sa.sessionFile);
  assert.equal(bridge.session, sa, 'The original running runtime remains available');

  selection = { canceled: true, filePaths: [] };
  assert.equal(await handlers.get('halo:pick-project')(a), null);
  assert.equal(bridge.session, sa);

  // Restoring a workspace must wait for startup, then share ordering with add-project.
  const revocationsBeforeQueue = desktopRevocations;
  let finishStartup;
  bridge.startingPromise = new Promise(resolve => { finishStartup = resolve; });
  const adding = handlers.get('halo:project-add')({ dir: b });
  const restoring = handlers.get('halo:use-project')(c);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(bridge.session, sa, 'Project restoration cannot overtake startup');
  finishStartup();
  await Promise.all([adding, restoring]);
  bridge.startingPromise = null;
  assert.equal(bridge.session, sc, 'The last queued project selection wins');
  assert.equal(desktopRevocations - revocationsBeforeQueue, 2, 'Queued project switches revoke desktop access');
  assert.ok(sa.isStreaming && sc.isStreaming);
  assert.equal(aborts, 0);

  await assert.rejects(handlers.get('halo:use-project')(path.join(fixture.dir, 'missing')), /不存在/);
  await handlers.get('halo:use-project')(a);
  assert.equal(bridge.session, sa, 'A rejected selection must not block later requests');
  releases.forEach(release => release());
  await Promise.all([pa, pc]);
  assert.equal(aborts, 0);
  for (const dir of [a, b, c]) assert.equal(bridge.isProjectBusy(dir), false, 'Completing a task releases its project mutation guard');
  if (alias) assert.equal(bridge.isProjectBusy(alias), false, 'The canonical alias also becomes idle when the task finishes');
  const beforeRemoval = bridge.session;
  assert.equal((await bridge.removeProject(b)).switched, false);
  assert.equal(bridge.session, beforeRemoval);
  assert.equal((await bridge.removeProject(a)).switched, true);
  assert.equal(bridge.cwd, c.replaceAll('\\', '/'));
  assert.equal((await bridge.removeProject(c)).switched, true);
  assert.equal((await bridge.projectsList()).length, 0);
  assert.equal(bridge.cwd, path.join(fixture.dir, 'workspace').replaceAll('\\', '/'));
  for (const dir of [a, b, c]) assert.ok(fs.existsSync(dir), 'Removing a project must preserve its files');
  const child = path.join(b, 'child');
  fs.mkdirSync(child);
  await bridge.addProject(child);
  await bridge.addProject(b);
  await bridge.addProject(a);
  await assert.rejects(bridge.removeProject(b, forbidden), /其他项目/);
  await bridge.removeProject(child);
  const active = bridge.session;
  const recycle = cwd => bridge.removeProject(cwd, { removeFiles: () => fs.promises.rename(cwd, cwd + '-recycled') });
  assert.equal((await recycle(b)).switched, false);
  assert.equal(bridge.session, active, 'Recycling a background project keeps the active session');
  assert.equal((await recycle(a)).switched, true);
  assert.equal(bridge.cwd, path.join(fixture.dir, 'workspace').replaceAll('\\', '/'));
  assert.equal((await bridge.projectsList()).length, 0);
  assert.ok(fs.existsSync(sa.sessionFile), 'Recycling a checkout preserves independent conversation files');
  console.log('PASS folder selection, two background tasks, canonical busy guards, remote exclusion, cancellation, startup ordering and workspace recovery');
} finally {
  releases.forEach(release => release());
  await bridge.dispose();
  fixture.cleanup();
}
