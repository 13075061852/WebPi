import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isolatePi } from './helpers/isolated-pi.mjs';
import { registerWorkspaceIpc } from '../src/main/ipc/media-and-workspace.mjs';
import { isInsideWorkspace } from '../src/main/workspace-path.mjs';
const fixture = isolatePi('halo-project-groups-');
const { PiBridge, HaloStore } = await import('../src/main/pi-bridge.mjs');
const a = path.join(fixture.dir, 'a'), b = path.join(fixture.dir, 'b');
fs.mkdirSync(a); fs.mkdirSync(b);
const store = new HaloStore(path.join(fixture.dir, 'settings.json'));
store.set('projects', [{ cwd: a }, { cwd: b }]);
const bridge = new PiBridge(store, {}, { sessionDir: path.join(fixture.dir, 'sessions') });
bridge.servers = { list: () => [{ id: 'server-only' }] };
try {
  await bridge.start(a);
  const draft = await bridge.newSession();
  assert.equal((await bridge.listSessions()).length, 0);
  assert.ok((await bridge.projectsList()).every(p => p.sessions.length === 0));
  const repeated = await bridge.newSession();
  assert.equal(repeated.sessionId, draft.sessionId, 'Invisible empty draft is still reused');
  const message = { role: 'user', content: [{ type: 'text', text: 'first message' }], timestamp: Date.now() };
  bridge.session.sessionManager.appendMessage(message);
  bridge.session.agent.state.messages.push(message);
  const projects = await bridge.projectsList();
  assert.equal(projects.find(p => p.cwd === a).sessions.length, 1);
  assert.equal(projects.find(p => p.cwd === a).sessions[0].file, draft.sessionFile);
  assert.equal(projects.find(p => p.cwd === b).sessions.length, 0);
  await bridge.newSession('server-only');
  assert.equal((await bridge.projectsList()).find(p => p.cwd === a).sessions.length, 1);
  const before = structuredClone(store.data.projects);
  assert.throws(() => bridge.renameProject(b, '   '), /项目名称/);
  assert.throws(() => bridge.renameProject(b, 'x'.repeat(121)), /项目名称/);
  assert.throws(() => bridge.renameProject(path.join(fixture.dir, 'missing'), 'name'), /不存在/);
  assert.deepEqual(bridge.renameProject(b, '  我的项目  '), { name: '我的项目' });
  before.find(p => p.cwd === b).name = '我的项目';
  assert.equal((await bridge.projectsList()).find(p => p.cwd === b).name, '我的项目');
  assert.equal(new HaloStore(store.file).data.projects.find(p => p.cwd === b).name, '我的项目', 'Project name persists');
  store.set('githubRepositories', { 'owner:a': { localPath: a.replaceAll('\\', '/') + '/' } });
  assert.deepEqual((await bridge.projectsList()).map(p => p.cwd), [b], 'Previously opened repository is excluded from projects');
  const repository = (await bridge.projectsList({ includeRepositories: true })).find(p => p.cwd === a);
  assert.equal(repository.kind, 'repository');
  assert.equal(repository.sessions[0].file, draft.sessionFile, 'Repository keeps its conversations');
  assert.deepEqual(store.data.projects, before, 'Classification must not delete saved conversation bindings');
  await bridge.switchProject(a);
  assert.deepEqual((await bridge.projectsList()).map(p => p.cwd), [b], 'Opening a repository does not add it back to the project list');
  const c = path.join(fixture.dir, 'c');
  fs.mkdirSync(c);
  await bridge.addProject(c);
  assert.deepEqual((await bridge.projectsList()).map(p => p.cwd), [b, c]);
  assert.equal((await bridge.projectsList()).every(p => p.missing === false), true);
  bridge.reorderProjects([c, b]);
  assert.deepEqual((await bridge.projectsList()).map(p => p.cwd), [c, b], 'Reordering projects persists while preserving hidden repository entries');
  assert.throws(() => bridge.reorderProjects([c, c]), /项目列表已变化/);

  // Only the project menu may open another registered root. Keep file access local.
  const handlers = {}, opened = [], { cwd, session } = bridge;
  let shellError = '';
  registerWorkspaceIpc({
    bridge, handle: (channel, fn) => { handlers[channel] = fn; },
    isInsideProject: file => isInsideWorkspace(bridge.cwd, file),
    shell: { openPath: async folder => { opened.push(folder); return shellError; } },
  });
  const openFolder = cwd => handlers['halo:project-open-folder']({ cwd });
  assert.equal(await openFolder(c), true);
  shellError = 'fixture open failure';
  await assert.rejects(openFolder(b), /fixture open failure/);
  shellError = '';
  assert.equal(await openFolder(b + path.sep), true, 'Open the saved root, not the supplied spelling');
  assert.equal(bridge.cwd, cwd);
  assert.equal(bridge.session, session);
  const child = path.join(b, '未登记子目录'), file = path.join(b, 'notes.txt');
  fs.mkdirSync(child);
  fs.writeFileSync(file, 'original');
  for (const invalid of [fixture.dir, child, file]) await assert.rejects(openFolder(invalid), /未添加/);
  await assert.rejects(handlers['halo:open-path'](b), /超出项目范围/);
  await assert.rejects(handlers['halo:read-file'](file), /超出项目范围/);
  assert.throws(() => handlers['halo:save-editable-file']({ path: file, content: 'changed', revision: 'test' }), /超出当前项目范围/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'original');
  fs.rmSync(b, { recursive: true, force: true });
  assert.equal((await bridge.projectsList()).find(p => p.cwd === b).missing, true, 'Missing local project directory is flagged cleanly');
  await assert.rejects(openFolder(b), /目录不存在/);
  fs.writeFileSync(b, 'replaced directory');
  await assert.rejects(openFolder(b), /目录不存在/);
  fs.unlinkSync(b);
  fs.mkdirSync(b);
  // Removing an inactive project while its directory check is pending must revoke the request.
  await Promise.all([assert.rejects(openFolder(b), /列表已变化/), bridge.removeProject(b)]);
  await assert.rejects(openFolder(b), /已移除/);
  assert.deepEqual(opened, [c, b, b], 'Invalid or removed paths must never reach the OS');
  console.log('PASS opening registered project folders without switching or expanding file permissions');
  console.log('PASS project groups: hidden empty drafts, draft reuse, first message visibility, server isolation, reorder and missing dir detection');
} finally { await bridge.dispose(); fixture.cleanup(); }
