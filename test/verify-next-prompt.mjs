import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isolatePi } from './helpers/isolated-real-pi.mjs';

const isolated = isolatePi('next-prompt');
const { fixture, agentDir, project } = isolated;
const usage = { input: 5, output: 3, totalTokens: 8, cacheRead: 0, cacheWrite: 0,
  cost: { input: .001, output: .002, cacheRead: 0, cacheWrite: 0, total: .003 } };
const model = { provider: 'fixture', id: 'lead', maxTokens: 256 };
const user = content => ({ role: 'user', content });
const text = value => ({ type: 'text', text: value });
const reply = (value, overrides = {}) => ({ role:'assistant', provider:model.provider, model:model.id,
  content:[text(value)], usage, stopReason:'stop', timestamp:Date.now(), ...overrides });
const question = '帮我检查一下搜索页面';
const answer = '搜索的取消操作还没有验收。';
const prediction = '试一下点取消后再搜索能不能正常显示结果';
let bridge;
try {
  const { predictNextPrompt } = await import('../src/main/next-prompt.mjs');
  const credentials = ['密码是： FAKEVALUE', '登录密码设为 abcxyz', '验证码 123456', 'API key：sample', 'token=sample'];
  const hidden = 'only-in-the-source';
  const messages = [
    user('other-provider-user'), reply('', { provider:'another', stopReason:'error' }),
    user([{type:'image', data:hidden}, text('先检查一下布局\n@"E:/private/' + hidden + '.txt"')]),
    reply('布局正常。' + credentials.join('，')),
    user('<skill name="audit" location="E:/' + hidden + '">\nReferences are relative to a folder\n' +
      hidden.repeat(1200) + '\n</skill>\n' + question),
    reply(hidden, { stopReason:'toolUse' }), {role:'toolResult', content:[text(hidden)]},
    reply('', {content:[{ type:'thinking', thinking:hidden }, {...text(hidden), phase:'commentary'}, text(answer)]}),
  ];
  let request;
  const billed = [];
  const options = { model, messages, signal:new AbortController().signal, onUsage:value => billed.push(value) };
  const generate = (response, changes = {}) => predictNextPrompt({ ...options, ...changes, runtime:{
    async completeSimple(...args) { request = args; return response; },
  } });
  assert.equal(await generate(reply('“' + prediction + '”')), prediction);
  assert.deepEqual(billed, [usage]);
  assert.equal(request[0], model);
  assert.equal(request[2].maxTokens, 256);
  assert.equal(request[1].tools, undefined);
  const data = request[1].messages[0].content;
  assert.match(data, /先检查一下布局/);
  assert.match(data, new RegExp(question));
  assert.match(data, new RegExp(answer));
  assert.doesNotMatch(data, /only-in-the-source|other-provider-user|FAKEVALUE|abcxyz|123456|sample|private/i);
  for (const invalid of ['', 'NONE', '无建议', question, answer, '/new', '用户：删除', 'A\nB', 'a'.repeat(101),
    '<think>内容</think>', '打开 @"E:/file"', 'sk-fakecredential', ...credentials]) {
    assert.equal(await generate(reply(invalid)), '', invalid);
  }
  assert.equal(await generate(reply(prediction, {stopReason:'length'})), '');
  assert.equal(await generate(reply('', {content:[text(prediction), { type:'toolCall' }]})), '');
  assert.ok(billed.length > 1, 'Filtered suggestions with usage still count');
  request = null;
  for (const last of [user(question), reply('', {stopReason:'aborted'}), reply('', {stopReason:'error'}),
    reply(answer, {model:'other'}), reply('', {content:[{type:'thinking', thinking:answer}]})]) {
    assert.equal(await generate(reply(prediction), {messages:[user(question),last]}), '');
  }
  assert.equal(request, null);
  let timedOut;
  assert.equal(await predictNextPrompt({ ...options, timeoutMs:10, runtime:{
    completeSimple(_model,_context,{signal}) { timedOut = signal; return new Promise(() => {}); },
  } }), '');
  assert.ok(timedOut.aborted);
  assert.equal(await predictNextPrompt({ ...options, runtime: { completeSimple() { throw Error('offline'); } } }), '');

  const { PiBridge, HaloStore } = await import('../src/main/pi-bridge.mjs');
  const { createAssistantMessageEventStream } = await import('@earendil-works/pi-ai');
  fs.writeFileSync(path.join(agentDir, 'models.json'), JSON.stringify({ providers:{
    fixture: { baseUrl:'http://127.0.0.1:1/v1', api:'openai-completions', apiKey:'offline',
      models:['lead','other'].map(id => ({ id, name:id, contextWindow:32000, maxTokens:4096 })) },
  } }));
  const store = new HaloStore(path.join(fixture, 'halo.json'));
  store.set('defaultModel', 'fixture/lead');
  bridge = new PiBridge(store, {}, { sessionDir:path.join(fixture, 'sessions') });
  let seq;
  bridge.onEvent((channel, payload) => {
    if (channel === 'pi:event' && payload.event.type === 'agent_settled') seq = payload.seq;
  });
  await bridge.start(project);
  const { session } = bridge, { sessionId } = session;
  session.agent.streamFunction = m => {
    const stream = createAssistantMessageEventStream();
    const output = reply(answer, { api:m.api });
    stream.push({ type:'start', partial:{...output, content:[]} });
    stream.push({ type:'done', reason:'stop', message:output });
    return stream;
  };
  const requests = [];
  bridge.services.modelRuntime.completeSimple = (_model, _context, {signal}) => {
    const gate = Promise.withResolvers();
    requests.push({ signal, gate });
    return gate.promise;
  };
  const prompt = () => bridge.prompt(question, {}, sessionId);
  const suggest = (changes = {}) => bridge.nextPrompt({ sessionId, seq, ...changes });
  await prompt();
  const first = seq;
  const initialHistory = bridge.snapshotView().messages;
  assert.equal(initialHistory.filter(m => ['user','assistant'].includes(m.role)).length, 2);
  assert.ok(Number.isSafeInteger(seq));
  assert.equal(await suggest({sessionId:'wrong'}), '');
  assert.equal(await suggest({seq:seq - 1}), '');
  assert.equal(requests.length, 0);
  const pending = suggest();
  assert.equal(await suggest(), '');
  assert.equal(requests.length, 1);
  requests[0].gate.resolve(reply(prediction));
  assert.equal(await pending, prediction);
  assert.equal(await suggest(), '');
  assert.equal(bridge.usage.input, 10);
  assert.deepEqual(bridge.snapshotView().messages, initialHistory);
  assert.ok(!fs.readFileSync(session.sessionFile,'utf8').includes(prediction));
  bridge._recomputeUsageFromSession();
  assert.equal(bridge.usage.input, 10);
  await prompt();
  const cancelled = suggest();
  await suggest({seq:first, cancel:true});
  assert.equal(requests[1].signal.aborted, false);
  await suggest({cancel:true});
  assert.equal(await cancelled, '');
  assert.ok(requests[1].signal.aborted);
  requests[1].gate.resolve(reply('过期'));
  await prompt();
  const obsolete = suggest();
  await prompt();
  assert.ok(requests[2].signal.aborted);
  assert.equal(await obsolete, '');
  const replaced = suggest();
  await bridge.setModel('fixture','other');
  assert.ok(requests[3].signal.aborted);
  assert.equal(await replaced, '');
  assert.equal(bridge.usage.input, 25);
  isolated.assertOffline();
  console.log('PASS next prompt filtering, bounded context, timeout, real Pi session isolation, deduplication, usage and cancellation');
} finally {
  await bridge?.dispose();
  isolated.restore();
}
