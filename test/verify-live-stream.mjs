import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai';
import { Socket } from './helpers/live-socket.mjs';
import { createLiveSession } from '../src/main/live/live-session.mjs';
import { voiceLevels } from '../src/main/live/live-reasoning.mjs';
import { liveDefaults } from '../src/shared/live-voices.mjs';

const actions = ws => ws.sent.map(frame => frame.header.action);
const spoken = ws => ws.sent.map(frame => frame.payload.input.text || '').join('');
const delta = text => ({ type: 'text_delta', delta: text });
const done = text => ({ type: 'done', message: { stopReason: 'stop', content: [{ type: 'text', text }] } });
const action = (args, stopReason = 'toolUse') => ({ type: 'done', message: { stopReason, content: [
  { type: 'toolCall', name: 'voice_action', arguments: args },
] } });

// Real session, turn validation, interruption filter and socket protocol. Hold
// back the provider's final event until the first audio is observable.
async function run(test, options = {}) {
  const sockets = [], events = [], requests = [], prompts = [], catalog = [];
  const session = {
    sessionId: 's', thinkingLevel: 'max',
    model: { provider: 'local', id: 'chosen', reasoning: true, thinkingLevelMap: { xhigh: 'xhigh', max: 'max' } },
    getAvailableThinkingLevels() { return getSupportedThinkingLevels(this.model); },
  };
  const bridge = {
    session, assertCurrentSession(id) { assert.equal(id, 's'); },
    modelRuntime: { getAvailableSnapshot: () => catalog, streamSimple(model, context, { signal, reasoning }) {
      return new ReadableStream({ start(controller) {
        requests.push({ signal, model, reasoning, context, push: event => controller.enqueue(event) });
      } });
    } },
    prompt(text, options) { prompts.push({ text, options }); },
    abort() { session.isStreaming = false; assert.fail('Interrupted speech must leave project work alone'); },
  };
  let vad, prefs = liveDefaults;
  const live = createLiveSession({
    bridge, notify: e => events.push(e), turnDelayMs: 0,
    settings: { credentials: () => ({}), preferences: () => prefs, savePreferences: p => prefs = p },
    createSocket() { const ws = new Socket(); sockets.push(ws); return ws; },
    createVad: options => vad = { ...options, audio() {}, close() {} }, ...options,
  });
  mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  try {
    const ready = live.start({ callId: 'c', sessionId: 's' });
    await flush();
    const asr = sockets[0];
    asr.open();
    asr.event('task-started');
    await ready;
    let id = 1;
    function hear(text, final = true) {
      asr.sentence({ text, sentence_id: id, sentence_end: final });
      if (final) id++;
    }
    await test({ live, session, sockets, events, requests, prompts, vad, hear, catalog,
      of: type => events.filter(event => event.type === type) });
  } finally {
    live.stop();
    // Drain aborted decisions before the next test reuses mock timer IDs.
    await flush();
    mock.timers.reset();
  }
}

await run(async ({ live, session, hear, catalog, requests, sockets, prompts, of }) => {
  const selected = { provider: 'other', id: session.model.id };
  const voice = { ...selected, name: 'Voice', reasoning: true, thinkingLevelMap: { minimal: null, high: null } };
  catalog.push(session.model, voice);
  for (const model of [voice, { ...voice, reasoning: false }, { ...voice, thinkingLevelMap: { xhigh: 'xhigh' } }]) {
    assert.deepEqual(voiceLevels(model, session), getSupportedThinkingLevels(model).filter(level => level !== 'off'));
  }
  live.savePreferences({ ...liveDefaults, mode: 'deep', model: selected });
  hear('换个模型说话');
  const turn = requests[0], tts = sockets[1];
  assert.equal(turn.model, voice);
  assert.equal(turn.reasoning, 'medium', 'Use voice model capabilities and the project reasoning ceiling');
  session.model = { ...session.model, id: 'new-text' };
  tts.open();
  turn.push(delta('独立回答。'));
  await flush();
  tts.event('task-started');
  tts.pcm([1, 2]);
  assert.equal(of('audio').length, 1, 'Changing text model must not mute the chosen voice model');
  turn.push(done('独立回答。'));
  await flush();
  tts.event('task-finished');
  assert.equal(of('output').at(-1).text, '独立回答。');
  hear('旧模型的任务');
  live.savePreferences(liveDefaults);
  assert.equal(requests[1].signal.aborted, true);
  assert.equal(of('warning').at(-1).text, '旧模型的任务');
  requests[1].push(action({ action: 'start' }));
  hear('现在用哪个模型');
  assert.equal(requests[2].model, session.model);
  requests[2].push(done('文本模型。'));
  await flush();
  assert.deepEqual(prompts, []);
  live.savePreferences({ ...liveDefaults, model: selected });
  catalog.pop();
  hear('账号已登出');
  await flush();
  assert.equal(requests.length, 3, 'Never silently send an unavailable model’s turn to a different provider');
  assert.match(of('warning').at(-1).error, /模型不可用/);
});

await run(async ({ live, session, hear, requests, sockets, of }) => {
  session.isStreaming = true;
  live.savePreferences({ ...liveDefaults, network: 'smart' });
  assert.equal(of('closed').length, 0, 'old settings already mean smart routing');
  hear('后台任务进展如何');
  assert.equal(sockets.length, 2);
  live.savePreferences({ ...liveDefaults, network: 'direct' });
  assert.match(of('closed').at(-1).error, /网络.*重新连接/);
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(session.isStreaming, true);
  assert.ok(sockets.every(ws => ws.readyState === 3));
});

await run(async ({ hear, requests, session, sockets, of }) => {
  hear('能听见吗');
  const turn = requests[0], tts = sockets[1];
  assert.equal(turn.model, session.model);
  assert.equal(turn.reasoning, 'minimal');
  assert.equal(session.thinkingLevel, 'max');
  tts.open();
  assert.deepEqual(tts.sent, [], 'Warmup makes no synthesis request');
  turn.push({ type: 'thinking_delta', delta: 'PRIVATE' });
  turn.push(delta('听得到。'));
  await flush();
  mock.timers.tick(249);
  assert.deepEqual(tts.sent, []);
  assert.equal(of('output-partial').length, 0);
  mock.timers.tick(1);
  tts.event('task-started');
  assert.deepEqual(actions(tts), ['run-task', 'continue-task']);
  assert.equal(spoken(tts), '听得到。');
  tts.event('result-generated', { output: { type: 'sentence-begin', original_text: '听得到。' } });
  tts.pcm([1, 2]);
  assert.equal(of('audio').length, 1);
  assert.equal(of('output-partial').at(-1).text, '听得到。');
  assert.equal(of('answered').length, 0);
  turn.push(delta('版本是 GPT-6.'));
  await flush();
  assert.equal(spoken(tts), '听得到。', 'Do not break a number at a decimal point');
  turn.push(delta('3。'));
  await flush();
  tts.event('result-generated', { output: { type: 'sentence-begin', original_text: '版本是 GPT-6.3。' } });
  tts.pcm([3, 4]);
  assert.equal(spoken(tts), '听得到。版本是 GPT-6.3。');
  hear('版本是 GPT-6.3。');
  assert.equal(requests.length, 1, 'Echo of a later sentence must not cancel playback');
  const answer = '听得到。版本是 GPT-6.3。还有什么想问的';
  turn.push(delta('还有什么想问的'));
  turn.push(done(answer));
  await flush();
  assert.equal(spoken(tts), answer);
  assert.deepEqual(actions(tts), ['run-task', 'continue-task', 'continue-task', 'continue-task', 'finish-task']);
  assert.equal(of('output').length, 1);
  assert.equal(of('output')[0].text, answer);
  tts.pcm([5, 6]);
  tts.event('task-finished');
  assert.equal(of('audio').length, 3);
  assert.equal(of('warning').length, 0);
}, { turnDelayMs: 250 });

await run(async ({ hear, requests, sockets, of }) => {
  hear('看一下说明');
  const turn = requests[0], tts = sockets[1];
  const chunks = ['可以。请看[文档。', '](https://example.org)下一步请先备份。然后继续', '就行'];
  tts.open();
  turn.push(delta(chunks[0]));
  await flush();
  tts.event('task-started');
  assert.equal(spoken(tts), '可以。');
  turn.push(delta(chunks[1]));
  await flush();
  assert.equal(spoken(tts), '可以。请看文档。下一步请先备份。');
  turn.push(delta(chunks[2]));
  turn.push(done(chunks.join('')));
  await flush();
  assert.equal(spoken(tts), '可以。请看文档。下一步请先备份。然后继续就行');
  tts.pcm([1, 2]);
  tts.event('task-finished');
  await flush();
  assert.equal(of('warning').length, 0);
});

await run(async ({ hear, requests, prompts, vad }) => {
  hear('执行测试');
  requests[0].push(action({ action: 'start' }));
  await flush();
  vad.onSpeechConfirmed();
  hear('停', false);
  mock.timers.tick(1500);
  await flush();
  assert.equal(prompts.length, 0, 'Do not release an action while a confirmed speaker is saying a short word');
  hear('停');
  requests[1].push(action({ action: 'quiet' }));
  mock.timers.tick(250);
  await flush();
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(prompts.length, 0);
}, { turnDelayMs: 250 });

await run(async ({ hear, requests, sockets }) => {
  hear('进度怎么样');
  const turn = requests[0], tts = sockets[1];
  tts.open();
  turn.push(delta('好，我来打开QQ。请检查窗口。'));
  await flush();
  tts.event('task-started');
  for (const text of ['好，我来打开QQ。', '请检查窗口。']) {
    tts.event('result-generated', { output: { type: 'sentence-begin', original_text: text } });
    tts.pcm(Buffer.alloc(48000));
  }
  hear('打开QQ');
  assert.equal(requests.length, 1, 'Short echo from a playing sentence must not launch a command');
  hear('请检查窗口');
  assert.equal(requests.length, 2, 'A sentence buffered ahead of playback is not yet an echo');
  assert.equal(turn.signal.aborted, true);
  assert.equal(tts.readyState, 3);
});

await run(async ({ hear, requests, sockets, of, vad, session, prompts }) => {
  session.isStreaming = true;
  const originalModel = session.model;
  hear('分析一下这个项目的架构');
  const turn = requests[0], tts = sockets[1];
  assert.ok(['high', 'xhigh', 'max'].includes(turn.reasoning), 'A short architecture question deserves deeper reasoning');
  assert.equal(session.thinkingLevel, 'max');
  tts.open();
  turn.push(delta('项目分为两层。'));
  await flush();
  tts.event('task-started');
  tts.pcm(Buffer.alloc(48000));
  assert.equal(of('audio').length, 1);
  assert.equal(of('output-partial').at(-1).text, '项目分为两层。');
  assert.equal(of('answered').length, 0);
  hear('you', false);
  turn.push(delta('这一句暂缓。'));
  await flush();
  assert.equal(spoken(tts), '项目分为两层。');
  assert.ok(!turn.signal.aborted);
  mock.timers.tick(1201);
  assert.equal(spoken(tts), '项目分为两层。这一句暂缓。');
  vad.onSpeechConfirmed();
  hear('进度怎么样', false);
  assert.equal(turn.signal.aborted, true);
  assert.equal(tts.readyState, 3);
  hear('进度怎么样');
  assert.equal(requests.length, 2);
  assert.equal(sockets.length, 3);
  const progress = requests[1], next = sockets[2];
  assert.equal(progress.model, originalModel);
  assert.equal(progress.reasoning, 'minimal', 'Re-evaluate the new question after barge-in');
  assert.ok(!JSON.stringify(progress.context).includes('这一句暂缓'));
  next.open();
  progress.push(delta('还在执行。'));
  await flush();
  next.event('task-started');
  const count = of('audio').length;
  tts.pcm([9, 9]);
  turn.push(action({ action: 'stop' }));
  await flush();
  assert.equal(of('audio').length, count);
  assert.equal(of('output').length, 0);
  assert.equal(of('warning').length, 0);
  assert.deepEqual(prompts, []);
  assert.equal(session.isStreaming, true);
  assert.equal(session.thinkingLevel, 'max');
  assert.equal(progress.signal.aborted, false);
  assert.equal(spoken(next), '还在执行。');
  next.pcm([3, 4]);
  progress.push(done('还在执行。'));
  await flush();
  next.event('task-finished');
  assert.deepEqual([...of('audio').at(-1).bytes], [3, 4]);
  assert.deepEqual(of('output').map(e => e.text), ['还在执行。']);
  assert.equal(session.model, originalModel);
  assert.equal(session.thinkingLevel, 'max');
  assert.equal(session.isStreaming, true);
});

await run(async ({ hear, requests, session, sockets, of, prompts }) => {
  session.isStreaming = true;
  hear('这几种走法你怎么看？');
  const first = requests[0], tts = sockets[1];
  tts.open();
  first.push(delta('\n'));
  first.push({ type: 'toolcall_start' });
  first.push(action({ action: 'deliberate', reply: null }));
  await flush();
  assert.deepEqual(requests.map(r => r.reasoning), ['medium', 'high']);
  const deeper = requests[1];
  assert.equal(deeper.model, session.model);
  assert.equal(first.signal, deeper.signal);
  assert.deepEqual(tts.sent, []);
  assert.equal(of('output-partial').length, 0);
  deeper.push(delta('第一种风险较低。'));
  await flush();
  tts.event('task-started');
  assert.equal(spoken(tts), '第一种风险较低。');
  tts.pcm([1, 2]);
  assert.equal(of('output-partial').at(-1).text, '第一种风险较低。');
  hear('进度怎么样？');
  assert.equal(deeper.signal.aborted, true);
  assert.equal(tts.readyState, 3);
  assert.equal(requests[2].reasoning, 'minimal');
  deeper.push(action({ action: 'stop' }));
  requests[2].push(done('还在运行。'));
  await flush();
  assert.deepEqual(of('output').map(e => e.text), ['还在运行。']);
  assert.deepEqual(prompts, []);
  assert.equal(of('warning').length, 0);
  assert.equal(session.isStreaming, true);
  assert.equal(session.thinkingLevel, 'max');
});

for (const change of ['mode', 'language', 'model', 'thinking', 'text', 'interrupt']) {
  await run(async ({ hear, requests, session, live, prompts }) => {
    hear('这几种走法你怎么看？');
    if (change === 'mode') live.savePreferences({ ...liveDefaults, mode: 'fast' });
    if (change === 'language') live.savePreferences({ ...liveDefaults, language: 'en' });
    if (change === 'model') session.model = { ...session.model, id: 'other' };
    if (change === 'thinking') session.thinkingLevel = 'off';
    if (change === 'text') requests[0].push(delta('有一个办法。'));
    if (change === 'interrupt') hear('告诉我现在几点', false);
    requests[0].push(action({ action: 'deliberate' }));
    await flush();
    assert.equal(requests.length, 1, 'Do not escalate after ' + change);
    assert.deepEqual(prompts, []);
  });
}

await run(async ({ hear, requests, of }) => {
  hear('这几种走法你怎么看？');
  mock.timers.tick(1500);
  requests[0].push(action({ action: 'deliberate' }));
  await flush();
  mock.timers.tick(501);
  await flush();
  assert.equal(requests[1].signal.aborted, true, 'The second pass inherits the original deadline');
  assert.match(of('warning')[0].error, /超时/);
}, { modelTimeoutMs: 2000 });

await run(async ({ hear, requests, session, live }) => {
  live.savePreferences({ ...liveDefaults, volume: 0 });
  session.model.thinkingLevelMap.minimal = null;
  assert.equal(session.getAvailableThinkingLevels().find(level => level !== 'off'), 'low');
  hear('进度怎么样');
  assert.equal(requests[0].reasoning, 'low', 'Use the lowest supported level instead of an unavailable minimal');
  requests[0].push(done('还在执行。'));
  await flush();
  assert.equal(session.thinkingLevel, 'max');

  session.thinkingLevel = 'low';
  hear('分析一下这个项目的架构');
  assert.equal(requests[1].reasoning, 'low', 'A complex question cannot raise the user’s limit');
  requests[1].push(done('我来分析一下。'));
  await flush();
  assert.equal(session.thinkingLevel, 'low');

  session.thinkingLevel = 'off';
  hear('分析一下这个项目的架构');
  assert.equal(requests[2].reasoning, undefined, 'Smart mode respects disabled reasoning');
  requests[2].push(done('我来分析一下。'));
  await flush();
  assert.equal(session.thinkingLevel, 'off');
});

await run(async ({ hear, requests, sockets, of, prompts }) => {
  hear('执行测试');
  const turn = requests[0], tts = sockets[1];
  tts.open();
  turn.push({ type: 'toolcall_start' });
  turn.push({ type: 'toolcall_delta', delta: '{"action":"start","instruction":"PRIVATE"}' });
  turn.push(delta('不要朗读工具参数。'));
  await flush();
  assert.deepEqual(prompts, []);
  assert.deepEqual(tts.sent, []);
  assert.equal(of('output-partial').length, 0);
  turn.push(action({ action: 'start', reply: '开始测试。' }));
  await flush();
  assert.deepEqual(prompts, []);
  mock.timers.tick(250);
  await flush();
  assert.deepEqual(prompts, [{ text: '执行测试', options: {} }]);
  tts.event('task-started');
  assert.equal(spoken(tts), '开始测试。');
  tts.pcm([1, 2]);
  tts.event('task-finished');
  hear('另一项工作');
  requests[1].push(action({ action: 'start' }, 'length'));
  await flush();
  mock.timers.tick(250);
  assert.equal(prompts.length, 1);
  assert.equal(of('warning').length, 1);
}, { turnDelayMs: 250 });

await run(async ({ hear, requests, sockets, of, session }) => {
  hear('说一下细节');
  const turn = requests[0], tts = sockets[1];
  tts.open();
  turn.push(delta('先说第一点。'));
  await flush();
  tts.event('task-started');
  tts.pcm([1, 2]);
  session.model = { ...session.model, id: 'replacement' };
  tts.pcm([3, 4]);
  turn.push(delta('再说第二点。'));
  turn.push(done('先说第一点。再说第二点。'));
  await flush();
  assert.equal(tts.readyState, 3);
  assert.equal(of('audio').length, 1);
  assert.equal(of('output').length, 0);
  assert.match(of('warning')[0].error, /切换/);
});

await run(async ({ hear, requests, sockets, of }) => {
  hear('播报一段话');
  const turn = requests[0], tts = sockets[1];
  tts.open();
  turn.push(delta('第一句。'));
  await flush();
  tts.event('task-started');
  tts.pcm([1, 2]);
  tts.close();
  turn.push(done('第一句。第二句。'));
  await flush();
  assert.equal(of('output')[0].text, '第一句。第二句。');
  assert.match(of('warning')[0].error, /语言输出失败/);
  assert.equal(sockets.length, 2, 'An audio failure must not replay the answer');
});

await run(async ({ hear, requests, sockets, live, of }) => {
  hear('检查项目');
  requests[0].push(action({ action: 'start' }));
  await flush();
  const tts = sockets[1];
  tts.open();
  tts.event('task-started');
  tts.pcm([1, 2]);
  tts.event('task-finished');
  await flush();
  hear('给我介绍一下');
  const turn = requests[1];
  turn.push(delta('正在分析。'));
  await flush();
  tts.event('task-started');
  tts.pcm([3, 4]);
  live.observe('pi:event', { sessionId: 's', event: { type: 'agent_settled' } });
  assert.equal(of('output').length, 1, 'Task receipts wait for the foreground reply');
  turn.push(done('正在分析。请稍等。'));
  await flush();
  assert.equal(of('output').length, 3);
  assert.equal(actions(tts).filter(action => action === 'run-task').length, 2);
  tts.pcm([5, 6]);
  tts.event('task-finished');
  await flush();
  assert.equal(actions(tts).at(-1), 'run-task', 'Synthesis of the receipt waits for the last audio packet');
  tts.event('task-started');
  assert.equal(tts.sent.at(-2).payload.input.text, of('output').at(-1).text);
  tts.pcm([7, 8]);
  tts.event('task-finished');
  assert.equal(of('warning').length, 0);
});

await run(async ({ hear, requests, sockets, live, of }) => {
  hear('讲一下这件事');
  const turn = requests[0], tts = sockets[1];
  tts.open();
  turn.push(delta('开始了。'));
  await flush();
  tts.event('task-started');
  tts.pcm([1, 2]);
  live.savePreferences({ ...liveDefaults, volume: 0 });
  assert.equal(of('clear').at(-1).keepCaption, true);
  assert.equal(tts.readyState, 3);
  live.savePreferences(liveDefaults);
  turn.push(delta('接下来。'));
  turn.push(done('开始了。接下来。'));
  await flush();
  assert.equal(of('output').length, 1);
  assert.equal(of('audio').length, 1);
  assert.equal(of('warning').length, 0);
  assert.equal(sockets.length, 2, 'Do not replay a stream stopped by mute');
});

await run(async ({ hear, requests, sockets, live, of }) => {
  live.savePreferences({ ...liveDefaults, volume: 0 });
  hear('先静音');
  requests[0].push(delta('第一句。'));
  await flush();
  assert.equal(of('output-partial')[0].text, '第一句。');
  requests[0].push(done('第一句。第二句。'));
  await flush();
  assert.equal(of('output')[0].text, '第一句。第二句。');
  assert.equal(sockets.length, 1);
  live.savePreferences({ ...liveDefaults, mode: 'deep' });
  hear('继续');
  const turn = requests[1], tts = sockets[1];
  assert.equal(turn.reasoning, 'max');
  tts.open();
  turn.push(delta('先试试。'));
  turn.push(delta('密码：PRIV'));
  turn.push(delta('ATE_VALUE 需要保密。'));
  await flush();
  tts.event('task-started');
  assert.doesNotMatch(spoken(tts), /PRIV|ATE_VALUE/);
  tts.pcm([1, 2]);
  mock.timers.tick(2001);
  await flush();
  assert.equal(tts.readyState, 3);
  assert.equal(turn.signal.aborted, true);
  assert.match(of('warning')[0].error, /超时/);
  assert.equal(of('output').length, 1);
}, { modelTimeoutMs: 2000 });

for (const interrupted of [true, false]) {
  await run(async ({ live, hear, requests, sockets, prompts, vad }) => {
    hear('执行测试');
    live.audio('c', Buffer.alloc(640));
    mock.timers.tick(5100);
    assert.equal(sockets[0].readyState, 3);
    live.interrupt('c');
    for (let i = 0; i < 75; i++) live.audio('c', Buffer.alloc(640, 3));
    const next = sockets.at(-1);
    vad.onSpeechConfirmed();
    requests[0].push(action({ action: 'start' }));
    await flush();
    mock.timers.tick(1700);
    await flush();
    assert.equal(prompts.length, 0, 'Do not submit the old action during a slow wake');
    next.open();
    next.event('task-started');
    for (let i = 0; i < 7; i++) mock.timers.tick(20);
    assert.equal(next.sent.filter(Buffer.isBuffer).length, 15);
    mock.timers.tick(1110);
    await flush();
    assert.equal(prompts.length, 0, 'Allow time for recognition after draining PCM');
    if (interrupted) next.sentence({ sentence_id: 0, text: '停', sentence_end: true });
    mock.timers.tick(300);
    await flush();
    assert.equal(prompts.length, interrupted ? 0 : 1, 'A false alarm should eventually release the pending action');
    if (interrupted) assert.equal(requests[0].signal.aborted, true);
  });
}

await run(async ({ live, vad, of }) => {
  live.audio('c', Buffer.alloc(640));
  mock.timers.tick(299500);
  live.interrupt('c');
  live.audio('c', Buffer.alloc(640, 3));
  vad.onSpeechConfirmed();
  mock.timers.tick(1000);
  assert.equal(of('closed').length, 0, 'Confirmed local speech renews the idle timer before ASR reconnects');
});

console.log('PASS streaming TTS, semantic reasoning levels, correction guard, echo, barge-in, tool validation, mute, wake and timeout');
