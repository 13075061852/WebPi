import assert from 'node:assert/strict';
import { setImmediate as flush, setTimeout as delay } from 'node:timers/promises';
import { createLiveSession } from '../src/main/live/live-session.mjs';
import { createInterruptionFilter } from '../src/main/live/live-interruption.mjs';

{
  let now = 100;
  const filter = createInterruptionFilter(1200, () => now);
  filter.playback('我看一下。')(new Uint8Array(48000));
  filter.playback('正在检查项目文件。')(new Uint8Array(96000));
  assert.equal(filter.final('我看一下'), false);
  assert.equal(filter.final('正在检查项目文件'), true, 'Do not suppress words that have not played yet');
  assert.equal(filter.partial('you'), false);
  assert.equal(filter.partial('等一'), false);
  assert.equal(filter.partial('等一下'), true, 'Progressing speech without a local VAD');
  filter.reset();
  now = 1200;
  assert.equal(filter.partial('正在检查'), false);
  assert.equal(filter.final('正在检查项目文件。'), false);
  assert.equal(filter.final('停'), true);
  assert.equal(filter.final('等等，先不要检查项目文件'), true);
  now = 4000;
  assert.equal(filter.final('正在检查项目文件'), true, 'People may repeat what they heard after playback');
}

const greeting = '哈喽哈喽，能听到我讲话吗。';
const answer = text => ({ stopReason: 'stop', content: [{ type: 'text', text }] });
const task = { stopReason: 'toolUse', content: [{ type: 'toolCall', name: 'voice_action', arguments: { action: 'start' } }] };
const args = { sessionId: 'one', callId: 'c' };
function fixture(options = {}) {
  const events = [], spoken = [], prompts = [], calls = [], audio = [], vad = [];
  const model = { provider: 'fixture', id: 'current', maxTokens: 4096 };
  const bridge = {
    session: { sessionId: 'one', model, isStreaming: false, messages: [] },
    assertCurrentSession(id) { assert.equal(this.session.sessionId, id); },
    services: { modelRuntime: { completeSimple(model, context, options) {
      calls.push({ model, context, options });
      return f.result;
    } } },
    prompt(text, options, id) { prompts.push([text, options, id]); },
    abort() { assert.fail('unexpected task abort'); },
  };
  const f = { events, spoken, prompts, calls, audio, vad, bridge, model, result: answer('听得到，你好。') };
  f.live = createLiveSession({
    bridge, settings: { credentials: async () => ({}) }, notify: e => events.push(e), turnDelayMs: 0,
    createSpeech: opts => f.speech = {
      ...opts, async start() {}, standby() {}, close() { f.closed = true; }, audio(bytes) { audio.push(bytes); },
      async speak(text, { onAudio, signal }) {
        spoken.push({ text, onAudio, signal });
        if (f.failTts) throw Error('private transport error');
        onAudio(new Uint8Array([17, 21]));
      },
    },
    createVad: opts => f.detector = { ...opts, audio(bytes) { vad.push(bytes); }, close() { f.vadClosed = true; } },
    ...options,
  });
  return f;
}
async function run(test, options = {}) {
  const f = fixture(options);
  try {
    assert.deepEqual(await f.live.start(args), { connected: true });
    await test(f);
  } finally { f.live.stop(); }
}

await run(async f => {
  const { live, speech, spoken, events, calls, bridge } = f;
  const frame = new Uint8Array(640);
  live.audio('other', frame);
  live.audio('c', new Uint8Array(42));
  live.audio('c', frame);
  assert.deepEqual(f.audio, [], 'Silent frames stay on the device');
  assert.deepEqual(f.vad, [frame]);
  assert.throws(() => live.start(args), /已有/);
  speech.onPartial('哈喽');
  speech.onPartial('哈喽哈喽，能听到');
  assert.equal(calls.length, 0);
  speech.onFinal(greeting);
  await flush();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, f.model);
  assert.equal(calls[0].context.messages[0].content.at(-1).text.endsWith(greeting), true);
  assert.equal(spoken[0].text, '听得到，你好。');
  assert.deepEqual(events.slice(-3).map(e => e.type), ['output', 'audio', 'audio-end']);
  assert.ok(events.at(-1).speechId);
  assert.ok(events.slice(-3).every(e => e.speechId === events.at(-1).speechId));
  assert.equal(f.prompts.length, 0);
  live.interrupt('other');
  assert.ok(!spoken[0].signal.aborted);
  live.interrupt('c');
  assert.ok(!spoken[0].signal.aborted, 'An energy threshold alone must not interrupt');
  f.detector.onSpeechConfirmed();
  speech.onPartial('查看');
  assert.ok(spoken[0].signal.aborted);
  spoken[0].onAudio(new Uint8Array([99, 99]));
  assert.equal(events.at(-2).type, 'clear');
  assert.equal(events.at(-1).type, 'partial');
  bridge.session.model = { ...f.model, id: 'second' };
  f.result = task;
  speech.onFinal('查看测试');
  await flush();
  assert.equal(calls[1].model, bridge.session.model);
  assert.match(calls[1].context.messages[0].content[0].text, /听得到/);
  assert.deepEqual(f.prompts, [['查看测试', {}, 'one']]);
  assert.equal(spoken.at(-1).text, '我来处理。');
  live.stop('other');
  assert.ok(!f.closed);
  bridge.session.sessionId = 'two';
  live.audio('c', frame);
  assert.ok(f.closed && f.vadClosed);
  assert.equal(events.at(-1).type, 'closed');
  speech.onFinal('迟到的命令');
  await flush();
  assert.equal(calls.length, 2);
});

await run(async f => {
  const { speech, detector, calls, events, spoken } = f;
  f.result = answer('你要的是办事利索，以后要求明确，我就直接办。');
  speech.onFinal('你就会说抱歉是吧');
  await flush();
  const original = spoken[0];
  original.onAudio(new Uint8Array(480000));
  const mark = events.length;
  f.live.interrupt('c');
  detector.onSpeechStart();
  speech.onSpeechStart();
  speech.onPartial('you');
  detector.onSpeechConfirmed();
  speech.onUnconfirmed('you');
  assert.equal(events.length, mark, 'An isolated unconfirmed word produces no clear, caption or warning');
  assert.equal(original.signal.aborted, false);
  original.onAudio(new Uint8Array([12, 23]));
  assert.equal(events.at(-1).type, 'audio');
  detector.onSpeechConfirmed();
  speech.onSpeechStart();
  speech.onPartial('你要的是');
  speech.onFinal('你要的是办事利索。');
  await flush();
  assert.equal(calls.length, 1, 'Do not reply to a fragment of our own speech');
  assert.equal(original.signal.aborted, false);
  speech.onSpeechStart();
  speech.onPartial('等一下');
  assert.equal(original.signal.aborted, false);
  detector.onSpeechConfirmed();
  assert.ok(original.signal.aborted, 'VAD can confirm a pending partial before sentence_end');
  f.result = answer('好。');
  speech.onFinal('等一下我想补充一点');
  await flush();
  assert.equal(calls.length, 2);
  speech.onSpeechStart();
  speech.onPartial('停');
  speech.onFinal('停。');
  await flush();
  assert.equal(calls.length, 3, 'Short confirmed instructions remain usable');
  assert.equal(spoken[1].signal.aborted, true);
});

await run(async f => {
  const pending = Promise.withResolvers();
  f.result = pending.promise;
  f.speech.onFinal('能听见吗');
  f.speech.onSpeechStart();
  f.speech.onPartial('you');
  pending.resolve(answer('听得见。'));
  await flush();
  f.speech.onUnconfirmed('you');
  await flush();
  assert.equal(f.calls.length, 1);
  assert.equal(f.spoken[0].text, '听得见。');
  assert.equal(f.events.some(e => e.type === 'warning'), false);
});

await run(async f => {
  const { session } = f.bridge;
  session.model = { name: 'GPT-6.3 Astra', id: 'gpt-6.3', provider: 'fixture', maxTokens: 24000 };
  session.thinkingLevel = 'max';
  session.messages = [
    { role: 'user', content: '打开我的 QQ' },
    ...Array.from({ length: 35 }, () => ({ role: 'toolResult', content: 'RAW_WINDOW_DATA' })),
    { role: 'assistant', content: '已经打开 QQ。' },
  ];
  f.bridge.workspaceDisplayName = () => '系统';
  f.bridge.controlDesktop = () => assert.fail('Foreground voice must not operate the desktop');
  session.getActiveToolNames = () => ['desktop_control'];
  for (const event of [
    { type: 'tool_execution_start', toolName: 'desktop_control', toolCallId: 't', args: { action: 'inspect', title: 'RAW_WINDOW_DATA' } },
    { type: 'tool_execution_end', toolName: 'desktop_control', toolCallId: 't', result: { content: [{ type: 'text', text: 'RAW_WINDOW_DATA' }] } },
  ]) f.live.observe('pi:event', { sessionId: 'one', event });
  f.result = { stopReason: 'toolUse', content: [{ type: 'toolCall', name: 'voice_action',
    arguments: { action: 'inspect', instruction: 'QQ 现在显示哪个页面？', reply: '已经打开聊天页。' } }] };
  f.speech.onFinal('我问的是 GPT6.3，刚才那个窗口显示哪个页面？');
  await flush();
  const { context, options } = f.calls[0];
  const prompt = JSON.stringify(context.messages);
  assert.match(prompt, /GPT-6.3 Astra/);
  assert.match(prompt, /系统/);
  assert.match(prompt, /打开我的 QQ/);
  assert.match(prompt, /已经打开 QQ/);
  assert.match(prompt, /近期桌面工具调用记录/);
  assert.doesNotMatch(prompt, /RAW_WINDOW_DATA/);
  assert.equal(options.reasoning, 'low');
  assert.equal(session.thinkingLevel, 'max');
  assert.ok(options.maxTokens > 1024);
  assert.ok(context.tools[0].parameters.properties.action.enum.includes('inspect'));
  assert.equal(f.prompts.length, 1);
  assert.match(f.prompts[0][0], /只查看.*QQ 现在显示哪个页面/);
  assert.equal(f.spoken[0].text, '我看一下。');
  session.thinkingLevel = 'off';
  session.getActiveToolNames = () => [];
  f.speech.onFinal('再看一下');
  await flush();
  assert.equal(f.calls[1].options.reasoning, undefined);
  assert.ok(!f.calls[1].context.tools[0].parameters.properties.action.enum.includes('inspect'));
  assert.equal(f.prompts.length, 1, 'A disabled desktop tool cannot be used for inspection');
});

await run(async f => {
  const old = Promise.withResolvers();
  f.result = old.promise;
  f.speech.onFinal('执行任务');
  f.detector.onSpeechStart();
  old.resolve(task);
  await flush();
  assert.equal(f.prompts.length, 0);
  assert.equal(f.spoken.length, 0);
  f.speech.onPartial('先别动');
  assert.ok(f.calls[0].options.signal.aborted);
  f.result = answer('好的，先讨论。');
  f.speech.onFinal('先别动，讨论一下。');
  await flush();
  assert.equal(f.prompts.length, 0);
  assert.deepEqual(f.spoken.map(item => item.text), ['好的，先讨论。']);
});

await run(async f => {
  f.result = task;
  f.speech.onFinal('开始执行');
  assert.equal(f.calls.length, 1, 'The model starts during the correction window');
  f.speech.onSpeechStart();
  await delay(35);
  assert.equal(f.prompts.length, 0);
  f.result = answer('先看看方案。');
  f.speech.onFinal('等一下，先看看方案');
  await delay(35);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].options.signal.aborted, true);
  assert.equal(f.prompts.length, 0);
  assert.doesNotMatch(f.calls[1].context.messages[0].content[0].text, /开始执行/);
  assert.match(f.calls[1].context.messages[0].content[1].text, /开始执行\n等一下/);
}, { turnDelayMs: 12 });

await run(async f => {
  f.speech.onFinal('开始执行');
  f.speech.onPartial('先等等');
  f.detector.onSpeechStart();
  await delay(45);
  f.speech.onUnconfirmed('先等等');
  assert.equal(f.events.at(-1).text, '开始执行\n先等等');
  assert.equal(f.events.at(-1).type, 'warning');
  assert.equal(f.events.at(-1).reason, 'unconfirmed');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].options.signal.aborted, true);
  assert.equal(f.spoken.length, 0);
  f.speech.onFinal('新问题');
  await delay(35);
  assert.equal(f.calls.length, 2);
  assert.doesNotMatch(JSON.stringify(f.calls[1].context.messages), /开始执行/);
}, { turnDelayMs: 12, onsetGraceMs: 12 });

await run(async f => {
  f.speech.onFinal(greeting);
  f.live.interrupt('c');
  await flush();
  assert.equal(f.spoken.length, 0);
  await delay(45);
  assert.equal(f.spoken.length, 1, 'a false onset only defers the response');
  assert.equal(f.calls.length, 1);
}, { onsetGraceMs: 18 });

await run(async f => {
  const pending = Promise.withResolvers();
  f.result = pending.promise;
  f.speech.onFinal('执行任务');
  f.bridge.session.model = { ...f.model, provider: 'different' };
  pending.resolve(task);
  await flush();
  assert.equal(f.prompts.length, 0);
  assert.match(f.events.at(-1).error, /切换/);
  assert.equal(f.events.at(-1).text, '执行任务');
  f.failTts = true;
  f.result = answer('仍然能显示字幕');
  f.speech.onFinal('在吗');
  await flush();
  assert.match(f.events.at(-1).error, /语言输出失败/);
  assert.equal(f.events.at(-2).text, '仍然能显示字幕');
  assert.ok(!f.closed);
  f.speech.onError('语音识别已断开');
  assert.ok(f.closed && f.vadClosed);
});

await run(async f => {
  const old = Promise.withResolvers();
  f.result = old.promise;
  f.speech.onFinal('不要重复提交');
  await delay(40);
  assert.ok(f.calls[0].options.signal.aborted);
  assert.match(f.events.at(-1).error, /超时/);
  old.resolve(task);
  await flush();
  assert.deepEqual(f.prompts, []);
  assert.equal(f.calls.length, 1);
}, { modelTimeoutMs: 16 });

await run(async f => {
  const old = Promise.withResolvers();
  f.result = old.promise;
  f.speech.onFinal('迟到任务');
  f.live.stop('c');
  old.resolve(task);
  await flush();
  assert.ok(f.calls[0].options.signal.aborted);
  assert.deepEqual(f.prompts, []);
  assert.equal(f.events.at(-1).type, 'closed');
});

await run(async f => {
  await delay(40);
  assert.ok(f.closed);
  assert.match(f.events.at(-1).error, /未交谈/);
}, { idleMs: 16 });
const waiting = fixture({ settings: { credentials: () => new Promise(() => {}) }, handshakeMs: 15 });
await assert.rejects(waiting.live.start(args), /连接超时/);
const unconfigured = fixture();
unconfigured.bridge.session.model = undefined;
assert.throws(() => unconfigured.live.start(args), /选择对话模型/);
console.log('PASS speech → selected model → speech, task handoff, interruptions, stale turns, switches, hang-up and timeouts');
