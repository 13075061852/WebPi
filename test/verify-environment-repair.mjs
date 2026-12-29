import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EnvironmentManager } from '../src/main/environment/environment-manager.mjs';
import { EnvironmentRepair } from '../src/main/environment/environment-repair.mjs';
import { registerGitAndEnvIpc } from '../src/main/ipc/git-and-env.mjs';
import { redactDiagnostics } from '../src/shared/environment-diagnostics.mjs';
import { isolatePi } from './helpers/isolated-real-pi.mjs';

const tools = ['python', 'node', 'git'];
const proposal = (targets = ['git'], source = 'official') => ({
  stopReason: 'toolUse', content: [{ type: 'toolCall', name: 'configure_environment', arguments: { targets, source } }],
});
const text = value => ({ stopReason: 'stop', content: [{ type: 'text', text: value }] });
const make = (problems = { git: 'missing' }, respond = async () => proposal(), timeoutMs = 2000) => {
  const requests = [], actions = [], updates = [];
  const manager = new EnvironmentManager({
    platform: 'win32', env: {}, arch: 'arm64', refreshPath: async () => {},
    detect: async () => ({
      platform: 'win32', installer: { available: true, version: '1.30.0', path: 'C:\\Fixture\\winget.exe' },
      tools: tools.map(id => ({ id, name: id, installed: !problems[id], problem: problems[id],
        ...(problems[id] === 'path' && { repairPaths: ['C:\\Fixture\\' + id] }) })),
    }),
    run: async (_file, args) => {
      const id = args[2].split('.')[0].toLowerCase();
      actions.push('winget:' + id); delete problems[id]; return { code: 0 };
    },
    fallbackAvailable: () => true,
    fallback: async id => { actions.push('official:' + id); delete problems[id]; return { code: 0 }; },
    repairPath: async ([dir]) => {
      const id = path.win32.basename(dir);
      actions.push('path:' + id); delete problems[id]; return { code: 0 };
    },
    onChange: state => updates.push(state),
  });
  const store = { data: { defaultModel: 'fixture/custom/id' } };
  const bridge = { modelRuntime: {
    getModel: (provider, id) => provider === 'fixture' && id === 'custom/id' ? { provider, id, maxTokens: 512 } : null,
    completeSimple: (...args) => { requests.push(args); return respond(...args); },
  } };
  const repair = new EnvironmentRepair({ environment: manager, bridge, store, timeoutMs });
  const handlers = {};
  registerGitAndEnvIpc({ handle: (k, fn) => { handlers[k] = fn; }, environment: manager, environmentRepair: repair, store, bridge });
  return { manager, repair, problems, store, requests, updates, actions, start: handlers['halo:environment-repair'],
    stop: handlers['halo:environment-repair-stop'], install: handlers['halo:environment-install'], status: handlers['halo:environment-status'] };
};

// Healthy and deterministic PATH-only cases are local, even without a model.
for (const [problems, expectation] of [[{}, 'skipped'], [{ python: 'path' }, 'success']]) {
  const f = make(problems);
  f.store.data.defaultModel = '';
  const result = await f.start();
  assert.equal(result.repair.status, expectation);
  assert.equal(result.repairSkipped, expectation === 'skipped');
  assert.equal(f.requests.length, 0);
  assert.deepEqual(f.actions, expectation === 'success' ? ['path:python'] : []);
  assert.ok(!f.repair.busy);
}

{
  const f = make({ python: 'path', git: 'missing' });
  f.manager.progress('git', 'retrying', 'WinGet failed', 'PROXY_UNREACHABLE');
  assert.equal((await f.start()).repair.status, 'success');
  assert.deepEqual(f.actions, ['path:python', 'official:git']);
  const request = f.requests[0][1];
  assert.match(JSON.stringify(request), /PROXY_UNREACHABLE/);
  assert.deepEqual(request.tools[0].parameters.properties.targets.items.enum, ['git']);
}

{
  const f = make({ python: 'missing', git: 'missing' });
  for (const id of ['python', 'git', 'node']) {
    f.manager.progress(id, 'retrying', id + ' first', 'network unavailable');
    f.manager.progress(id, 'error', id + ' error', 'Authorization: Bearer SECRET\n' + '-'.repeat(1400) + id + '_TAIL');
  }
  f.manager.progress(null, 'error', 'summary');
  const result = await f.start();
  assert.equal(result.repair.status, 'partial');
  assert.match(result.repair.message, /git.*python/);
  assert.deepEqual(f.actions, ['official:git']);
  assert.equal(f.requests.length, 1);
  const [model, req, options] = f.requests[0];
  assert.equal(model.id, 'custom/id');
  assert.equal(options.maxTokens, 512);
  assert.equal(options.maxRetries, 0);
  assert.equal(options.cacheRetention, 'none');
  assert.deepEqual(req.tools.map(tool => tool.name), ['configure_environment']);
  const body = JSON.stringify(req);
  assert.match(body, /arm64/);
  for (const label of ['python_TAIL', 'git_TAIL', 'python first', 'git first']) assert.ok(body.includes(label), label);
  assert.doesNotMatch(body, /node_TAIL|SECRET|Fixture|summary|halo-imagegen|powershell/);
  assert.doesNotMatch(JSON.stringify(f.updates), /SECRET/);
  assert.ok(f.updates.every((s, i) => !i || s.revision > f.updates[i - 1].revision));
  assert.equal((await f.status()).repair.status, 'partial');
  delete f.problems.python;
  assert.equal((await f.status()).repair, null, 'A manual fix supersedes the previous failure');
}

for (const credential of [
  'Proxy-Authorization: Basic SECRET', 'authorization: Bearer SECRET', 'Cookie: a=SECRET',
  'https://x:SECRET@host/path?sig=SECRET', 'socks5://me:SECRET@host:1234',
  '{"apiKey":"SECRET","refresh_token":"SECRET","password":"has SECRET space"}',
  'https://host/item?X-Amz-Signature=SECRET', 'sk-testSECRET', 'ghp_SECRET',
]) assert.doesNotMatch(redactDiagnostics(credential), /SECRET/);

{
  const f = make();
  f.manager.progress('git', 'error', 'blocked by policy', '', true);
  const result = await f.start();
  assert.equal(result.repair.status, 'blocked');
  assert.equal(f.requests.length, 0);
  assert.equal(f.actions.length, 0);
  f.install(); await f.manager.job;
  assert.equal(f.manager.snapshot().repair, null);
  assert.deepEqual(f.actions, ['winget:git']);
}
{
  const f = make({ git: 'conflict' }, async () => text('请检查 PATH 顺序'));
  assert.equal((await f.start()).repair.status, 'failed');
  assert.equal(f.requests[0][1].tools, undefined);
  assert.match(f.manager.snapshot().repair.output, /PATH/);
  assert.equal(f.actions.length, 0);
}
for (const response of [
  text('已完成修复。'), proposal(['node']), proposal(['git', 'git']), proposal(['git'], 'external'),
  { stopReason: 'toolUse', content: [{ type: 'toolCall', name: 'powershell', arguments: {} }] },
  { stopReason: 'toolUse', content: [...proposal().content, ...proposal().content] },
  { stopReason: 'length', content: proposal().content }, { stopReason: 'error', errorMessage: '401 SECRET' },
  { stopReason: 'toolUse', content: [{ type: 'toolCall', name: 'configure_environment',
    arguments: { source: 'official', targets: ['git'], command: 'SECRET' } }] },
]) {
  const f = make(undefined, async () => response);
  const result = await f.start();
  assert.equal(result.repair.status, 'failed');
  assert.match(result.repair.message, /git/);
  if (response.errorMessage) assert.match(result.repair.message, /认证失败/);
  assert.doesNotMatch(JSON.stringify(result), /SECRET|已完成修复/);
  assert.deepEqual(f.actions, []);
}
{
  const f = make();
  f.store.data.defaultModel = null;
  assert.match((await f.start()).repair.message, /默认大模型/);
  f.store.data.defaultModel = 'fixture/custom/id';
  assert.equal((await f.start()).repair.status, 'success');
  assert.doesNotMatch(f.manager.snapshot().repair.message, /默认大模型/);
}
{
  const f = make();
  const task = f.start();
  assert.throws(f.start, /进行中/);
  assert.throws(f.install, /等待/);
  f.stop();
  assert.equal((await task).repair.status, 'cancelled');
  assert.deepEqual(f.requests, []);
}
for (const stop of [true, false]) {
  let signal, reached, answer;
  const active = new Promise(resolve => { reached = resolve; });
  const f = make(undefined, (_model, _req, opts) => {
    signal = opts.signal; reached();
    return new Promise(resolve => { answer = resolve; });
  }, stop ? 5000 : 25);
  const task = f.start();
  await active;
  assert.equal((await f.status()).repair.status, 'running');
  if (stop) f.stop();
  const result = await task;
  assert.equal(result.repair.status, stop ? 'cancelled' : 'failed');
  assert.match(result.repair.message, stop ? /停止/ : /超时/);
  assert.ok(signal.aborted);
  answer(proposal());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.actions.length, 0, 'No late action after cancellation or timeout');
}
{
  const f = make({ python: 'missing', git: 'missing' }, async () => proposal(['python', 'git']));
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  f.manager.fallback = async id => { f.actions.push(id); f.stop(); await gate; return { code: 0 }; };
  const op = f.start();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(f.repair.busy);
  assert.throws(f.install, /等待/);
  release();
  assert.equal((await op).repair.status, 'cancelled');
  assert.deepEqual(f.actions, ['python']);
}

// Actual Pi runtime, a provider defined only in the isolated profile and a model
// added exclusively via Halo's dynamic cache. No external network or agent tools.
const isolated = isolatePi('env-model');
let bridge;
try {
  const { fixture, agentDir, project } = isolated;
  fs.writeFileSync(path.join(agentDir, 'models.json'), JSON.stringify({ providers: { 'halo-fixture': {
    baseUrl: 'http://127.0.0.1:1/v1', api: 'openai-completions', apiKey: 'fixture-only',
    models: [{ id: 'base', name: 'Offline', contextWindow: 64000, maxTokens: 2048 }],
  } } }));
  fs.writeFileSync(path.join(fixture, 'dynamic-models.json'), JSON.stringify({
    schema: 1, providers: { 'halo-fixture': { models: [{ id: 'dynamic', type: 'chat' }] } },
  }));
  let payload;
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input?.url || input), 'http://127.0.0.1:1/v1/chat/completions');
    payload = JSON.parse(init.body);
    const call = { index: 0, id: 'trial', type: 'function', function: { name: 'configure_environment', arguments: '{"source":"official","targets":["git"]}' } };
    const chunks = [[{ role: 'assistant', tool_calls: [call] }, null], [{}, 'tool_calls']];
    return new Response(chunks.map(([delta, finish_reason]) => 'data: ' + JSON.stringify({
      id: 'test', object: 'chat.completion.chunk', created: 1, model: 'dynamic', choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n').join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  const { PiBridge, HaloStore } = await import('../src/main/pi-bridge.mjs');
  const store = new HaloStore(path.join(fixture, 'settings.json'));
  bridge = new PiBridge(store, {}, { sessionDir: path.join(fixture, 'sessions') });
  await bridge.start(project);
  const session = bridge.session, count = session.messages.length;
  assert.ok(bridge.modelRuntime.getModel('halo-fixture', 'dynamic'));
  store.set('defaultModel', 'halo-fixture/dynamic');
  const f = make();
  const repair = new EnvironmentRepair({ environment: f.manager, store, bridge });
  const result = await repair.start();
  assert.equal(result.repair.status, 'success', result.repair.message);
  assert.deepEqual(f.actions, ['official:git']);
  assert.equal(payload.model, 'dynamic');
  assert.deepEqual(payload.tools.map(tool => tool.function.name), ['configure_environment']);
  assert.doesNotMatch(JSON.stringify(payload), /halo-imagegen|office_document|<available_skills>|SECRET/);
  assert.equal(bridge.session, session); assert.equal(session.messages.length, count);
  assert.ok(!fs.existsSync(path.join(fixture, 'environment-repair')));
  isolated.assertOffline();
} finally {
  await bridge?.dispose();
  isolated.restore();
}
console.log('PASS environment repair: preflight, scope, redaction, blocked installs, validation, timeout, cancellation, recheck, real Pi dynamic model and bounded tools');
