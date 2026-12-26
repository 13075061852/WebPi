import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isolatePi } from './helpers/isolated-real-pi.mjs';

const isolated = isolatePi('builtin-lifecycle');
const { fixture, project } = isolated;
let bridge;
try {
  const { PiBridge, HaloStore } = await import('../src/main/pi-bridge.mjs');
  const { registerPackageIpc } = await import('../src/main/ipc/packages.mjs');
  const { resolvePiEntry } = await import('../src/main/pi-runtime.mjs');
  const store = new HaloStore(path.join(fixture, 'settings.json'));
  bridge = new PiBridge(store, {}, { sessionDir: path.join(fixture, 'sessions') });
  bridge.servers = { list: () => [{ id: 'remote', name: 'Remote fixture' }] };
  const handlers = new Map();
  registerPackageIpc({ handle: (key, handler) => handlers.set(key, handler), store, bridge,
    reloadPackages: () => bridge.reloadPackages() });
  const toggle = (name, enabled) => handlers.get('halo:pkg-builtin-toggle')({ name, enabled });
  const reload = handlers.get('halo:pkg-reload');
  const pending = name => handlers.get('halo:pkg-builtin')().find(item => item.name === name).pending;
  await bridge.start(project);
  const { buildSystemPrompt } = await import(new URL('./core/system-prompt.js', pathToFileURL(resolvePiEntry())).href);
  const policyFor = async session => buildSystemPrompt((await session.extensionRunner.emitBeforeAgentStart({
    messageType: 'user', prompt: '检查内置技能',
  }, { cwd: session.cwd, forceSystemPrompt: session.systemPrompt })).systemPromptOptions);
  const checkTool = (session, name, enabled) => {
    assert.equal(session.getActiveToolNames().includes(name), enabled, name + ' active');
    assert.equal(session.getAllTools().some(tool => tool.name === name), enabled, name + ' registered');
    assert.equal(session.agent.state.tools.some(tool => tool.name === name), enabled, name + ' callable');
  };
  const hasSkill = (session, name) => session.resourceLoader.getSkills().skills.some(skill => skill.name === name);
  const first = bridge.session;
  const initialId = first.sessionId;
  const loader = first.resourceLoader;
  const shellTools = session => session.getActiveToolNames().filter(name => ['bash', 'powershell'].includes(name));
  const initialShells = shellTools(first);
  for (const name of ['halo-imagegen', 'halo-video-subtitles', 'halo-word']) toggle(name, false);
  assert.ok(hasSkill(first, 'halo-imagegen'));
  assert.ok((await policyFor(first)).includes('`halo-imagegen`'), 'An existing turn must retain a consistent snapshot');
  checkTool(first, 'image_generate', true);
  await first.reload();
  assert.equal(first.resourceLoader, loader);
  assert.deepEqual(shellTools(first), initialShells, 'Reload must retain platform shell defaults');
  assert.ok(!hasSkill(first, 'halo-imagegen'));
  assert.ok(!(await policyFor(first)).includes('`halo-imagegen`'));
  checkTool(first, 'image_generate', false);
  checkTool(first, 'video_subtitles', false);
  checkTool(first, 'office_document', true);
  for (const name of ['halo-excel', 'halo-powerpoint', 'halo-pdf']) toggle(name, false);
  await first.reload();
  checkTool(first, 'office_document', false);
  toggle('halo-pdf', true);
  toggle('halo-imagegen', true);
  bridge.services.modelRuntime.checkAuth = async () => true;
  // Use the bundled catalog and session's actual effort levels, not a
  // hard-coded list from the UI. Only credential checking is stubbed.
  for (const [provider, id, min, max] of [
    ['anthropic', 'claude-opus-5-6', 'low', 'max'],
    ['anthropic', 'claude-sonnet-5-6', 'low', 'max'],
    ['google-ai-ultra', 'gemini-helium', 'minimal', 'xhigh'],
    ['minimax-cn', 'DeepSeek-Flash', 'low', 'max'],
  ]) {
    const state = await bridge.setModel(provider, id);
    assert.equal(state.model.provider, provider);
    assert.equal(state.model.id, id);
    assert.equal(state.thinkingLevels[0], min);
    assert.equal(state.thinkingLevels.at(-1), max);
  }
  await bridge.setModel('openai', 'gpt-6.3-astra');
  bridge.setThinkingLevel('low');
  await bridge.newSession();
  const local = bridge.session;
  assert.equal(local.sessionId, initialId, 'Refresh the existing empty draft without losing its composer key');
  assert.equal(local.model?.id, 'gpt-6.3-astra');
  assert.equal(local.thinkingLevel, 'low');
  assert.equal(local.resourceLoader, bridge.services.resourceLoader);
  assert.ok(hasSkill(local, 'halo-imagegen'));
  checkTool(local, 'image_generate', true);
  checkTool(local, 'office_document', true);
  await bridge.newSession();
  assert.equal(bridge.session, local, 'Unchanged drafts need no reload');

  // Only replace the network-facing prompt. The session, resource loader,
  // extension runner, manager, server mapping and reload below are real.
  const message = { role: 'user', content: [{ type: 'text', text: 'Keep my work' }], timestamp: Date.now() };
  local.sessionManager.appendMessage(message);
  local.agent.state.messages.push(message);
  let finish;
  local.prompt = () => new Promise(resolve => { finish = resolve; });
  const work = bridge.prompt('Keep my work');
  await bridge.newSession('remote');
  const remoteId = bridge.session.sessionId;
  toggle('halo-imagegen', false);
  await bridge.newSession('remote');
  const remote = bridge.session;
  assert.equal(remote.sessionId, remoteId);
  checkTool(remote, 'image_generate', false);
  checkTool(local, 'image_generate', true);
  assert.equal(pending('halo-imagegen'),true,'A background session still uses the old skill set');
  toggle('halo-imagegen', true);
  assert.equal(pending('halo-imagegen'),true,'Reverting the toggle cannot hide the stale remote session');
  toggle('halo-imagegen', false);
  await assert.rejects(reload(), /任务进行中/);
  assert.equal(bridge.updateTasks().length, 1);
  finish();
  await work;
  const remoteLoader = remote.resourceLoader;
  const activeBefore = remote.getActiveToolNames();
  const reloading = reload();
  await assert.rejects(bridge.prompt('Must not race with reload'), /正在重载/);
  assert.equal(await reloading, true);
  assert.equal(pending('halo-imagegen'),false,'Every loaded session now agrees');
  assert.equal(bridge.session, remote);
  assert.equal(bridge.services.resourceLoader, remoteLoader);
  assert.equal(bridge.publicState().serverId, 'remote');
  assert.equal(path.resolve(bridge.cwd), project);
  assert.deepEqual(remote.getActiveToolNames(), activeBefore, 'Reload must preserve shell defaults');
  assert.equal(local.messages.at(-1).content[0].text, 'Keep my work');
  assert.equal(local.sessionId, initialId);
  checkTool(local, 'image_generate', false);
  toggle('halo-video-subtitles', true);
  await reload();
  checkTool(local, 'video_subtitles', true);
  checkTool(remote, 'video_subtitles', true);
  checkTool(remote, 'video_generate', true);

  const external = path.join(project, '.pi', 'skills', 'halo-imagegen', 'SKILL.md');
  fs.mkdirSync(path.dirname(external), { recursive: true });
  fs.writeFileSync(external, '---\nname: halo-imagegen\ndescription: Project-only fixture\n---\nExternal skill\n');
  await reload();
  const matches = local.resourceLoader.getSkills().skills.filter(skill => skill.name === 'halo-imagegen');
  assert.deepEqual(matches.map(skill => path.resolve(skill.filePath)), [external], 'A disabled built-in cannot hide an external namesake');
  assert.ok(!hasSkill(remote, 'halo-imagegen'), 'Project skills cannot leak to other workspaces');
  assert.ok(!(await policyFor(local)).includes('`halo-imagegen`'));
  checkTool(local, 'image_generate', false);
  isolated.assertOffline();
  console.log('PASS real SDK skill snapshots, shared tools, draft reuse, server focus, busy and concurrent reload guards, external namesakes');
} finally {
  try { await bridge?.dispose(); } finally { isolated.restore(); }
}
