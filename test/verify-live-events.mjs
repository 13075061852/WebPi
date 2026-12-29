import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isolatePi } from './helpers/isolated-real-pi.mjs';
import { decideVoiceTurn, speakable } from '../src/main/live/live-turn.mjs';
import { createLiveTasks } from '../src/main/live/live-tasks.mjs';

const input = {
  text: '能听见吗？', status: { running: true, phase: '正在查看文件。' },
  signal: new AbortController().signal, history: [{ role: 'assistant', text: '上句回答' }],
  messages: [
    { role: 'user', content: '之前的问题' },
    { role: 'system', content: 'PRIVATE_SYSTEM' },
    { role: 'toolResult', content: 'PRIVATE_TOOL' },
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'PRIVATE_THINKING' },
      { type: 'text', text: 'PRIVATE_COMMENTARY', textSignature: '{"v":1,"id":"prev","phase":"commentary"}' },
      { type: 'toolCall', arguments: { path: 'PRIVATE_PATH' } }, { type: 'text', text: '上次任务结果 token=PRIVATE_TOKEN' }] },
  ],
};
const isolated = isolatePi('voice-model');
let runtime;
try {
  const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
  const modelsPath = path.join(isolated.agentDir, 'models.json');
  fs.writeFileSync(modelsPath, JSON.stringify({ providers: { fixture: {
    baseUrl: 'http://127.0.0.1:1/v1', api: 'openai-completions', apiKey: 'fixture-only',
    models: [{ id: 'chosen', name: 'Offline', reasoning: true, contextWindow: 64000, maxTokens: 16384 }],
  }, responses: {
    baseUrl: 'http://127.0.0.1:1/v1', api: 'openai-responses', apiKey: 'fixture-only',
    models: [{ id: 'gpt-fixture', name: 'Offline GPT', reasoning: true, contextWindow: 64000, maxTokens: 16384 }],
  } } }), 'utf8');
  const payloads = [];
  const packet = (delta, finish_reason = null) => 'data: ' + JSON.stringify({
    id: 'voice', object: 'chat.completion.chunk', created: 1, model: 'chosen', choices: [{ index: 0, delta, finish_reason }],
  }) + '\n\n';
  const end = reason => packet({}, reason) + 'data: [DONE]\n\n';
  let releaseChat, receivedEarly = false;
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input?.url || input), 'http://127.0.0.1:1/v1/chat/completions');
    payloads.push(JSON.parse(init.body));
    const headers = { 'content-type': 'text/event-stream' };
    const thinking = packet({ role: 'assistant', reasoning_content: 'PRIVATE_REASONING' });
    if (payloads.length === 1) {
      // Withhold the tail until the app receives the first text delta. The
      // watchdog lets a buffering regression fail instead of hanging CI.
      return new Response(new ReadableStream({ start(controller) {
        const timer = setTimeout(() => releaseChat(), 5000);
        releaseChat = () => {
          clearTimeout(timer);
          releaseChat = undefined;
          controller.enqueue(Buffer.from(packet({ content: '得到。' }) + end('stop')));
          controller.close();
        };
        controller.enqueue(Buffer.from(thinking + packet({ content: '听' })));
      } }), { headers });
    }
    if (payloads.length === 2) {
      const tool = { index: 0, id: 'v', type: 'function', function: { name: 'voice_action', arguments: '{"action":"steer",' } };
      const tail = { index: 0, function: { arguments: '"instruction":"只查看入口文件","reply":"好。"}' } };
      return new Response(thinking + packet({ tool_calls: [tool] }) + packet({ tool_calls: [tail] }) + end('tool_calls'), { headers });
    }
    return new Response(packet({ role: 'assistant', content: '好的。' }) + end('stop'), { headers });
  };
  runtime = await ModelRuntime.create({ modelsPath, allowModelNetwork: false });
  const model = runtime.getModel('fixture', 'chosen');
  assert.ok(model);
  const deltas = [];
  let tools = 0;
  const callbacks = {
    onText(delta) {
      deltas.push(delta);
      if (releaseChat && delta === '听') {
        receivedEarly = true;
        releaseChat();
      }
    },
    onTool() { tools++; },
  };
  const chat = await decideVoiceTurn({ ...input, model, runtime, ...callbacks });
  assert.ok(receivedEarly, 'First delta reaches voice before the local SSE stream finishes');
  assert.deepEqual(deltas, ['听', '得到。']);
  assert.equal(tools, 0);
  assert.deepEqual(chat, { action: 'reply', reply: '听得到。' });
  deltas.length = 0;
  const tool = await decideVoiceTurn({ ...input, text: '只看入口', model, runtime, ...callbacks });
  assert.deepEqual(deltas, [], 'Thinking and tool arguments never become spoken text');
  assert.equal(tools, 1, 'One notification even for a multi-chunk tool call');
  assert.deepEqual(tool, { action: 'steer', instruction: '只查看入口文件', target: undefined, reply: '好。' });
  assert.equal(payloads.length, 2);
  for (const payload of payloads) {
    assert.equal(payload.model, 'chosen');
    assert.deepEqual(payload.tools.map(tool => tool.function.name), ['voice_action']);
    const body = JSON.stringify(payload.messages);
    assert.doesNotMatch(body, /PRIVATE_|fixture-only/);
    for (const phrase of ['之前的问题', '上次任务结果', '正在查看文件', '上句回答']) assert.ok(body.includes(phrase));
  }

  // Exercise the real model runtime while observing the per-request options
  // before provider-specific reasoning mapping. Leave the selected model intact.
  const original = structuredClone(model);
  const cases = [
    [undefined, 'high', '你好', 'minimal'],
    ['smart', 'high', '哈喽哈喽，能听到我讲话吗？', 'minimal'],
    ['smart', 'high', '架构分析进度怎么样？', 'minimal'],
    ['smart', 'high', '排查进展如何，还要多久？', 'minimal'],
    ['smart', 'high', '不要分析了，告诉我今天星期几', 'minimal'],
    ['smart', 'high', '帮我把语速调到1.2倍。', 'minimal'],
    ['smart', 'high', '帮我打开死锁分析.md', 'low'],
    ['smart', 'high', '打开架构分析报告', 'low'],
    ['smart', 'high', '这三个模式有什么区别', 'medium'],
    ['smart', 'high', '把队列里的上一个任务改成只检查首页', 'medium'],
    ['smart', 'high', '为什么一说话就断开', 'high'],
    ['smart', 'high', '为什么回复这么慢？', 'high'],
    ['smart', 'high', '分析一下这个 bug', 'high'],
    ['smart', 'high', '分析这个项目的架构', 'high'],
    ['smart', 'high', '如何降低延迟，同时不能影响识别准确率？', 'high'],
    ['smart', 'high', '比较两个方案的优缺点', 'high'],
    ['smart', 'medium', '深入分析这个问题', 'medium'],
    ['smart', 'high', '打开' + '很长的文件名'.repeat(14) + '文档', 'low'],
    ['smart', 'high', '读'.repeat(63), 'low'],
    ['smart', 'high', '读'.repeat(64), 'low'],
    ['smart', 'high', '一，二，三，四', 'low'],
    ['smart', 'high', '一，二，三，四。', 'low'],
    ['smart', 'low', '读'.repeat(64), 'low'],
    ['smart', 'minimal', '读'.repeat(64), 'minimal'],
    ['fast', 'high', '你好', 'minimal'],
    ['fast', 'high', '读'.repeat(64), 'minimal'],
    ['deep', 'high', '你好', 'high'],
    ['deep', 'medium', '你好', 'medium'],
    ...['fast', 'smart', 'deep'].map(mode => [mode, 'off', '读'.repeat(64), undefined]),
  ];
  for (const [mode, thinkingLevel, text, expected] of cases) {
    const preferences = Object.freeze({ language: 'zh', mode: mode ?? 'smart' });
    const calls = [];
    const observed = { streamSimple(selected, context, options) {
      assert.equal(selected, model);
      assert.deepEqual(selected, original);
      assert.ok(context.messages[0].content.at(-1).text.endsWith(text));
      if (text.length >= 64) assert.equal(options.maxTokens, 8192);
      calls.push(options.reasoning);
      return runtime.streamSimple(selected, context, options);
    } };
    const config = Object.freeze({ ...input, mode, thinkingLevel, text, model, preferences, runtime: observed });
    await decideVoiceTurn(config);
    assert.deepEqual(calls, [expected], JSON.stringify({ mode, thinkingLevel, text }));
    assert.deepEqual(model, original);
  }

  // Pi assigns contiguous content indices, while Responses output indices
  // can include non-message items. Its textSignature arrives at text_end.
  const gpt = runtime.getModel('responses', 'gpt-fixture');
  assert.ok(gpt);
  const raw = (type, fields) => 'data: ' + JSON.stringify({ type: 'response.' + type, ...fields }) + '\n\n';
  const message = (output_index, phase, text) => raw('output_item.' + (text ? 'done' : 'added'), {
    output_index, item: { type: 'message', id: 'm' + output_index, phase, role: 'assistant',
      content: text ? [{ type: 'output_text', text }] : [] },
  });
  const delta = (output_index, delta) => raw('output_text.delta', { output_index, delta });
  const completed = raw('completed', { response: { status: 'completed' } });
  const preamble = message(1, 'commentary') + delta(1, '我来查一下。') + message(1, undefined, '我来查一下。');
  let releaseAnswer, early = false;
  globalThis.fetch = async url => {
    assert.equal(String(url?.url || url), 'http://127.0.0.1:1/v1/responses');
    return new Response(new ReadableStream({ start(controller) {
      const timer = setTimeout(() => releaseAnswer(), 5000);
      releaseAnswer = () => {
        clearTimeout(timer);
        releaseAnswer = undefined;
        controller.enqueue(Buffer.from(delta(2, '得到。') + message(2, 'final_answer', '听得到。') + completed));
        controller.close();
      };
      controller.enqueue(Buffer.from(preamble + message(2, 'final_answer') + delta(2, '听')));
    } }), { headers: { 'content-type': 'text/event-stream' } });
  };
  deltas.length = 0;
  const answer = await decideVoiceTurn({ ...input, model: gpt, runtime, onText(text) {
    deltas.push(text);
    if (text === '听' && releaseAnswer) {
      early = true;
      releaseAnswer();
    }
  } });
  assert.ok(early, 'A final_answer delta reaches speech before output_item.done');
  assert.deepEqual(deltas, ['听', '得到。']);
  assert.deepEqual(answer, { action: 'reply', reply: '听得到。' });

  const call = { type: 'function_call', name: 'voice_action', call_id: 'call', id: 'item' };
  globalThis.fetch = async () => new Response(preamble +
    raw('output_item.added', { output_index: 2, item: { ...call, arguments: '' } }) +
    raw('output_item.done', { output_index: 2, item: { ...call, arguments: '{"action":"start"}' } }) +
    completed, { headers: { 'content-type': 'text/event-stream' } });
  deltas.length = 0;
  tools = 0;
  const action = await decideVoiceTurn({ ...input, model: gpt, runtime, ...callbacks });
  assert.deepEqual(deltas, [], 'No preamble should play before a tool');
  assert.equal(tools, 1);
  assert.equal(action.action, 'start');
  assert.equal(action.reply, '', 'No commentary fallback for a tool without a reply');

  // Exercise the actual Responses adapter, including hidden commentary and a
  // split tool payload, without either leaving the local fixture or using a key.
  const passes = [];
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url?.url || url), 'http://127.0.0.1:1/v1/responses');
    passes.push(JSON.parse(init.body));
    const output = passes.length === 1 ? preamble +
      raw('output_item.added', { output_index: 2, item: { ...call, arguments: '' } }) +
      raw('function_call_arguments.delta', { output_index: 2, item_id: call.id, delta: '{"action":"delib' }) +
      raw('function_call_arguments.delta', { output_index: 2, item_id: call.id, delta: 'erate"}' }) +
      raw('output_item.done', { output_index: 2, item: { ...call, arguments: '{"action":"deliberate"}' } }) :
      message(1, 'final_answer') + delta(1, '第一种。') + message(1, 'final_answer', '第一种。');
    return new Response(output + completed, { headers: { 'content-type': 'text/event-stream' } });
  };
  tools = 0;
  const result = await decideVoiceTurn({ ...input, model: gpt, runtime, ...callbacks,
    text: '这几种走法你怎么看？', thinkingLevel: 'high' });
  assert.deepEqual(passes.map(p => p.reasoning.effort), ['medium', 'high']);
  assert.deepEqual(passes.map(p => p.tools[0].parameters.properties.action.enum.includes('deliberate')), [true, false]);
  assert.equal(tools, 0, 'Internal escalation never reaches the task handler');
  assert.deepEqual(deltas, ['第一种。']);
  assert.deepEqual(result, { action: 'reply', reply: '第一种。' });
  isolated.assertOffline();
} finally {
  await runtime?.dispose?.();
  isolated.restore();
}

const tool = args => ({ type: 'toolCall', name: 'voice_action', arguments: args });
const hint = tool({ action: 'deliberate' });
const ok = { stopReason: 'stop', content: [{ type: 'text', text: '好。' }] };
const ask = (requests, overrides = {}, answer = () => ok) => decideVoiceTurn({
  ...input, text: '这几种走法你更倾向哪种？', model: { reasoning: true }, thinkingLevel: 'max', ...overrides,
  runtime: { completeSimple: async (model, context, options) => {
    requests.push({ model, context, options });
    return answer(requests.length);
  } },
});
const canDeepen = req => req.context.tools[0].parameters.properties.action.enum.includes('deliberate');
const topic = { role: 'user', text: '帮我评估一下这个项目的安全风险' };
for (const [text, overrides, expected] of [
  ['What time is it?', {}, 'minimal'],
  ['Why does this crash?', {}, 'high'],
  ['你聽唔聽到我講嘢？', {}, 'minimal'],
  ['今日は何曜日？', {}, 'minimal'],
  ['지금 몇 시야?', {}, 'minimal'],
  ['第二个', { preferences: { selecting: 'voice' } }, 'minimal'],
  ['深入分析', {}, 'max'],
  ['为什么？', { history: [topic, { role: 'assistant', text: '好的。' }] }, 'high'],
  ['那怎么解决？', { status: { running: true, current: topic.text } }, 'high'],
  ['另一种呢？', { messages: [{ role: 'user', content: topic.text }] }, 'high'],
  ['为什么？', { history: [{ ...topic, role: 'assistant' }] }, 'medium'],
  ['进度怎么样？', { history: [topic] }, 'minimal'],
  ['排查故障', { availableLevels: ['off', 'low', 'medium'] }, 'medium'],
  ['排查故障', { availableLevels: ['off', 'high'], thinkingLevel: 'low' }, undefined],
  ['排查故障', { model: { reasoning: false } }, undefined],
  ['排查故障', { model: { thinkingLevelMap: { high: null } } }, 'medium'],
]) {
  const reqs = [];
  await ask(reqs, { text, ...overrides });
  assert.deepEqual(reqs.map(r => r.options.reasoning), [expected], text);
}

const retry = { stopReason: 'toolUse', content: [hint] };
const attempts = [];
assert.equal((await ask(attempts, {}, n => n === 1 ? retry : ok)).reply, '好。');
assert.deepEqual(attempts.map(r => r.options.reasoning), ['low', 'high']);
assert.deepEqual(attempts.map(canDeepen), [true, false]);
assert.equal(attempts[0].model, attempts[1].model);
assert.equal(attempts[0].options.signal, attempts[1].options.signal);
assert.deepEqual(attempts[0].context.messages, attempts[1].context.messages);
const repeated = [];
await assert.rejects(ask(repeated, {}, () => retry), /有效/);
assert.equal(repeated.length, 2, 'At most one model-requested escalation');
for (const overrides of [{ mode: 'fast' }, { mode: 'deep' }, { thinkingLevel: 'low' }, { thinkingLevel: 'off' },
  { text: '你好' }, { text: '打开QQ' }, { text: '分析项目架构' }]) {
  const reqs = [];
  await assert.rejects(ask(reqs, overrides, () => retry), /有效/);
  assert.deepEqual(reqs.map(canDeepen), [false]);
}
for (const content of [[hint, tool({ action: 'start' })], [hint, ...ok.content],
  [tool({ action: 'deliberate', instruction: '执行任务' })], [{ ...hint, argumentsError: true }]]) {
  const reqs = [];
  await assert.rejects(ask(reqs, {}, () => ({ stopReason: 'toolUse', content })), /有效/);
  assert.equal(reqs.length, 1, 'Do not retry a mixed or malformed model action');
}
const act = tool({ action: 'stop' });
const decide = (content, stopReason = 'toolUse') => decideVoiceTurn({
  ...input, model: {}, runtime: { completeSimple: async () => ({ stopReason, content }) },
});
for (const invalid of [[], [act, act], [{ ...act, name: 'bash' }], [tool({ action: 'delete' })],
  [tool({ action: 'start', instruction: 5 })], [tool({ action: 'revise', target: [] })]]) {
  await assert.rejects(decide(invalid), /有效/);
}
await assert.rejects(decide([act], 'length'), /未能完成/);
assert.equal((await decide([
  { type: 'text', phase: 'commentary', text: '检查中。' },
  { type: 'text', textSignature: '{"v":1,"id":"a","phase":"commentary"}', text: '准备回答。' },
  { type: 'text', textSignature: 'legacy', text: '好' },
  { type: 'text', textSignature: '{malformed', text: '了。' },
], 'stop')).reply, '好了。');
assert.equal((await decide([tool({ action: 'quiet', reply: '不要说出来' })])).reply, '');
assert.doesNotMatch(speakable('代码 ' + '\x60\x60\x60js\nPRIVATE_CODE\n\x60\x60\x60' +
  ' [链接](https://PRIVATE_HOST) sk-PRIVATE_KEY C:\\PRIVATE_FILE 密码：PRIVATE_PASSWORD'), /PRIVATE/);

const actions = [];
const bridge = {
  session: { isStreaming: true }, assertCurrentSession(id) { assert.equal(id, 'live'); },
  abort() { actions.push('abort'); }, steer() { actions.push('steer'); },
};
const tasks = createLiveTasks({ sessionId: 'live', bridge, revokeDesktop: () => actions.push('revoke'), report: assert.fail });
const snapshot = tasks.status();
tasks.observe({ type: 'message_start', message: { role: 'user', content: '另一个任务' } });
for (const action of ['steer', 'stop']) assert.match(await tasks.apply({ action }, '旧任务', snapshot), /已变化/);
assert.equal(await tasks.apply({ action: 'quiet' }, '停止说话', tasks.status()), '');
assert.match(await tasks.apply({ action: 'start', instruction: '!echo no' }, '', tasks.status()), /核对/);
assert.match(await tasks.apply({ action: 'revise', target: 'unknown', instruction: '仅检查首页' }, '', tasks.status()), /未修改/);
assert.deepEqual(actions, []);
await tasks.apply({ action: 'stop' }, '停止项目任务', tasks.status());
assert.deepEqual(actions, ['revoke', 'abort']);
console.log('PASS real Pi SSE deltas, GPT response phases, hidden tools, smart reasoning escalation, context limits, redaction and stale task guards');
