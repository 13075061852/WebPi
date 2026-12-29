import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isolatePi } from './helpers/isolated-real-pi.mjs';
import { liveDefaults } from '../src/shared/live-voices.mjs';

const isolated = isolatePi('live-pi');
const { fixture, project, agentDir } = isolated;
const callId = randomUUID();
const requests = [], inferences = [], settled = [], notices = [], spoken = [], decisions = [];
const plan = new Map();
let bridge, live, speech, vad;

async function until(read, label) {
  const deadline = performance.now() + 10000;
  while (performance.now() < deadline) {
    const value = read();
    if (value) return value;
    await delay(5);
  }
  const recent = notices.filter(event => event.type !== 'audio').slice(-4);
  assert.fail('Timed out waiting for ' + label + ' — ' + JSON.stringify(recent));
}

// ASR and TTS stay offline. Capture real interruption signals and allow
// a new utterance while the previous reply is still being synthesized.
const chatReply = '当然，我会边做边听。';
function createSpeech(options) {
  speech = options;
  return {
    async start() {}, audio() {}, close() {},
    async speak(text, { signal, onAudio, preferences }) {
      spoken.push({ text, signal, language: preferences.language });
      onAudio(new Uint8Array(960));
      if (text === chatReply && !signal.aborted) {
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      }
    },
  };
}

function say(text, decision) {
  plan.set(text, decision);
  speech.onSpeechStart();
  vad.onSpeechConfirmed();
  speech.onPartial(text.slice(0, 2));
  speech.onFinal(text);
}

async function startTask(text, action = 'start') {
  const index = inferences.length;
  say(text, { action, instruction: text });
  return until(() => inferences[index], text);
}

async function expectSpoken(text, from = 0) {
  const utterance = await until(() => spoken.slice(from).find(item => item.text.includes(text)), 'spoken ' + text);
  assert.ok(notices.some(e => e.type === 'output' && e.text?.includes(text)), 'output caption for ' + text);
  return utterance;
}

const users = messages => messages.filter(m => m.role === 'user').map(m => m.content[0].text);

try {
  Object.assign(process.env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(fixture, '.gitconfig'), GIT_TERMINAL_PROMPT: '0' });
  fs.writeFileSync(path.join(project, 'note.txt'), '星河七号', 'utf8');
  fs.writeFileSync(path.join(agentDir, 'models.json'), JSON.stringify({ providers: {
    fixture: { baseUrl: 'http://127.0.0.1:1/v1', api: 'openai-completions', apiKey: 'offline',
      models: [{ id: 'local', name: 'Local', reasoning: true, contextWindow: 32000, maxTokens: 1024 },
        { id: 'voice', name: 'Voice', reasoning: false, contextWindow: 32000, maxTokens: 1024 }] },
  } }), 'utf8');
  const { PiBridge, HaloStore } = await import('../src/main/pi-bridge.mjs');
  const { desktopControlTool } = await import('../src/main/desktop/desktop-control.mjs');
  const { createLiveSession } = await import('../src/main/live/live-session.mjs');
  const { decideVoiceTurn } = await import('../src/main/live/live-turn.mjs');
  const { createAssistantMessageEventStream } = await import('@earendil-works/pi-ai');
  const store = new HaloStore(path.join(fixture, 'halo.json'));
  store.set('defaultModel', 'fixture/local');
  bridge = new PiBridge(store, {}, { sessionDir: path.join(fixture, 'sessions') });
  await bridge.start(project);
  const session = bridge.session;
  const selectedModel = session.model;
  assert.equal(selectedModel?.id, 'local');
  bridge.setThinkingLevel('medium');
  assert.equal(session.thinkingLevel, 'medium');
  const projectRequests = [];

  // Child requests use the session's own runtime. Keep the final answer
  // pending until a separate foreground chat turn has completed.
  const lookupCalls = [];
  const lookupAnswer = '独立核对结果是星河七号。';
  const lookupGate = Promise.withResolvers();
  bridge.services.modelRuntime.completeSimple = async (model, context, options) => {
    lookupCalls.push({ model, reasoning: options.reasoning, signal: options.signal,
      tools: context.tools?.map(t => t.name), messages: context.messages.slice() });
    if (lookupCalls.length === 1) {
      return { role: 'assistant', stopReason: 'toolUse', content: [
        { type: 'toolCall', id: 'lookup-note', name: 'project_read', arguments: { path: 'note.txt' } },
      ] };
    }
    await lookupGate.promise;
    return { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: lookupAnswer }] };
  };

  // Let the SDK execute its real read tool. Keep inference pending after the tool
  // returns, so a transcript received before settlement cannot pass by timing.
  const readNote = id => ({ type: 'toolCall', id, name: 'read', arguments: { path: 'note.txt' } });
  const toolBatches = [[readNote('read-note')]];
  session.agent.streamFunction = (model, context, { signal, reasoning }) => {
    projectRequests.push({ provider: model.provider, id: model.id, reasoning });
    requests.push(context.messages);
    const stream = createAssistantMessageEventStream();
    const partial = {
      role: 'assistant', api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
      usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      content: [], stopReason: 'stop',
    };
    stream.push({ type: 'start', partial });
    if (toolBatches.length) {
      stream.push({ type: 'done', reason: 'toolUse', message: { ...partial, stopReason: 'toolUse',
        content: toolBatches.shift() } });
    } else {
      const finish = text => stream.push({ type: 'done', reason: 'stop',
        message: { ...partial, content: [{ type: 'text', text }] } });
      signal.addEventListener('abort', () => stream.push({ type: 'error', reason: 'aborted',
        error: { ...partial, stopReason: 'aborted', errorMessage: 'Operation aborted' } }), { once: true });
      inferences.push({ signal, finish });
    }
    return stream;
  };

  // Run the foreground mode logic too. Only replace the network completion.
  function decide(input) {
    const { text, model, thinkingLevel, mode, status, history } = input;
    decisions.push({ text, model, thinkingLevel, mode, status, history });
    const choice = plan.get(text);
    const response = typeof choice === 'function' ? choice(status) : choice;
    return decideVoiceTurn({ ...input, runtime: { async completeSimple() {
      if (response.action === 'reply') return { stopReason: 'stop', content: [{ type: 'text', text: response.reply }] };
      return { stopReason: 'toolUse', content: [{ type: 'toolCall', name: 'voice_action', arguments: response }] };
    } } });
  }
  let prefs = liveDefaults;
  live = createLiveSession({
    bridge, createSpeech, decide, turnDelayMs: 0,
    settings: {
      credentials: async () => ({ workspaceId: 'demo', apiKey: 'offline' }),
      preferences: () => prefs, savePreferences: value => prefs = value,
    },
    createVad: options => vad = { ...options, audio() {}, close() {}, ready: Promise.resolve() },
    notify: event => notices.push(event), revokeDesktop() {},
  });
  bridge.onEvent((channel, payload) => {
    live.observe(channel, payload);
    if (channel === 'pi:event' && payload.event.type === 'agent_settled') settled.push(payload.event.aborted);
  });
  // Foreground modes choose a response budget without reconfiguring Pi.
  function checkMode(mode) {
    const voice = decisions.at(-1);
    assert.equal(voice.mode, mode);
    assert.equal(voice.thinkingLevel, 'medium');
    assert.equal(voice.model, selectedModel);
    assert.equal(session.model, selectedModel);
    assert.equal(session.thinkingLevel, 'medium');
    assert.equal(store.data.thinkingLevel, 'medium');
  }
  await live.start({ callId, sessionId: session.sessionId });
  const prompt = '读取 note.txt 并告诉我项目代号';
  const answer = '项目代号是星河七号。';
  const read = await startTask(prompt);
  checkMode('smart');
  assert.ok(requests[1].some(m => m.role === 'toolResult' && m.toolCallId === 'read-note' &&
    m.content.some(part => part.text?.includes('星河七号'))), 'Real Pi tool returned the file content');

  // Even in fast voice mode, a read-only lookup uses the project's model
  // and reasoning level. It must not enter, interrupt or queue behind Pi.
  live.savePreferences({ ...prefs, mode: 'fast' });
  const mainTranscript = JSON.stringify(session.messages);
  const mainSignal = session.agent.signal;
  function assertProjectUntouched() {
    assert.equal(session.isStreaming, true);
    assert.equal(session.pendingMessageCount, 0);
    assert.equal(session.agent.signal, mainSignal);
    assert.equal(read.signal.aborted, false);
    assert.equal(projectRequests.length, 2);
    assert.equal(settled.length, 0);
    assert.equal(JSON.stringify(session.messages), mainTranscript);
    checkMode('fast');
  }
  say('顺便核实一下项目代号', { action: 'lookup', target: 'project', instruction: '核实 note.txt 项目代号' });
  try {
    const result = await until(() => lookupCalls[1], 'independent project read during a running Pi task');
    assert.ok(lookupCalls[0].tools.includes('project_read'));
    assert.ok(result.messages.some(m => m.role === 'toolResult' && m.toolCallId === 'lookup-note' &&
      !m.isError && m.content.some(part => part.text?.includes('星河七号'))));
    for (const call of lookupCalls) {
      assert.equal(call.model, selectedModel);
      assert.equal(call.reasoning, 'medium');
      assert.notEqual(call.signal, mainSignal);
      assert.ok((call.tools ?? []).every(name => ['project_list', 'project_find', 'project_read'].includes(name)),
        'Project lookups should only expose read-only project tools');
    }
    assertProjectUntouched();
    say('查的时候可以聊天吗', { action: 'reply', reply: '可以，我还在核对。' });
    await expectSpoken('可以，我还在核对。');
    assert.equal(result.signal.aborted, false);
    assertProjectUntouched();
  } finally {
    lookupGate.resolve();
  }
  await expectSpoken(lookupAnswer);
  assert.equal(lookupCalls.length, 2);
  assertProjectUntouched();

  // Barge-in cancels synthesis without touching the task or creating a queued prompt.
  const chat = '现在还能和我说话吗';
  say(chat, { action: 'reply', reply: chatReply });
  const speaking = await expectSpoken(chatReply);
  checkMode('fast');
  assert.equal(speaking.signal.aborted, false);
  assert.ok(notices.some(e => e.callId === callId && e.type === 'input' && e.text === chat));
  assert.ok(notices.some(e => e.callId === callId && e.type === 'partial' && e.text === chat.slice(0, 2)));
  live.interrupt(callId);
  assert.equal(speaking.signal.aborted, false, 'A transient sound keeps synthesis running');
  speech.onPartial('现在进度');
  vad.onSpeechConfirmed();
  assert.equal(speaking.signal.aborted, true, 'Interrupt stops synthesis before recognition finishes');
  assert.equal(notices.at(-2).type, 'clear');
  const question = '现在进度怎么样';
  say(question, { action: 'reply', reply: '刚才已读完文件。' });
  await expectSpoken('刚才已读完文件');
  const progress = decisions.at(-1);
  assert.equal(progress.text, question);
  assert.equal(progress.model.id, session.model.id);
  assert.ok(progress.history.some(row => row.role === 'user' && row.text === chat));
  assert.equal(progress.status.running, true);
  assert.equal(progress.status.current, prompt);
  assert.match(progress.status.recent, /查看文件已返回结果/);
  assert.equal(session.isStreaming, true);
  assert.equal(read.signal.aborted, false);
  assert.equal(session.pendingMessageCount, 0);
  assert.equal(settled.length, 0);
  read.finish(answer);
  await expectSpoken(answer);
  await session.waitForIdle();
  assert.deepEqual(users(session.messages), [prompt]);
  assert.doesNotMatch(JSON.stringify(session.messages), /lookup-note|独立核对结果|顺便核实一下/);

  // An explicit correction interrupts Pi. The interrupted stream must not
  // consume the slot for the updated answer.
  const original = '写一段关于这个项目的介绍';
  const correction = '改成一句话，保留项目代号';
  const revised = '星河七号是一个离线演示项目。';
  const previous = await startTask(original);
  checkMode('fast');
  live.savePreferences({ ...prefs, mode: 'deep' });
  assert.equal(previous.signal.aborted, false, 'Changing mode leaves the running job alone');
  const updated = await startTask(correction, 'steer');
  checkMode('deep');
  assert.equal(previous.signal.aborted, true);
  assert.equal(updated.signal.aborted, false);
  assert.deepEqual(users(requests.at(-1)), [prompt, original, correction]);
  updated.finish(revised);
  await expectSpoken(revised);
  await session.waitForIdle();

  const active = await startTask('整理项目清单');
  checkMode('deep');
  say('停止当前任务', { action: 'stop', reply: '已停止。' });
  await until(() => active.signal.aborted, 'explicit task cancellation');
  await expectSpoken('已停止。');
  await session.waitForIdle();
  assert.deepEqual(settled, [false, false, true]);

  // Editing a queued voice request must leave the active job running.
  const beforeOverride = prefs;
  live.savePreferences({ ...prefs, model: { provider: 'fixture', id: 'voice' } });
  const first = await startTask('核对项目进度');
  assert.equal(decisions.at(-1).model.id, 'voice');
  assert.equal(decisions.at(-1).model.name, 'Voice', 'Resolve a model definition, not the saved reference');
  assert.equal(session.model, selectedModel);
  assert.deepEqual(projectRequests.at(-1), { provider: 'fixture', id: 'local', reasoning: 'medium' });
  live.savePreferences(beforeOverride);
  assert.equal(first.signal.aborted, false);
  const queued = '生成发布说明';
  say(queued, { action: 'start', instruction: queued, reply: '已排队。' });
  await until(() => session.getFollowUpMessages().includes(queued), 'queued task');
  const changed = '生成三页发布说明';
  say('把排队的发布说明改成三页', status => ({
    action: 'revise', target: status.queued.find(q => q.text === queued)?.id, instruction: changed, reply: '已调整。',
  }));
  await until(() => session.getFollowUpMessages().some(t => t.includes(changed)), 'edited queued task');
  assert.equal(session.pendingMessageCount, 1);
  assert.equal(first.signal.aborted, false);
  const index = inferences.length;
  first.finish('第一项已核对。');
  const next = await until(() => inferences[index], 'delivery of revised task');
  assert.ok(users(requests.at(-1)).at(-1).includes(changed));
  next.finish('发布说明已完成。');
  await session.waitForIdle();
  await expectSpoken('第一项已核对');
  await expectSpoken('发布说明已完成');

  // Disconnecting speech must not cancel a running job or play a late answer.
  const detached = await startTask('列出项目成员');
  live.stop(callId);
  assert.equal(detached.signal.aborted, false);
  detached.finish('项目成员清单已更新。');
  await session.waitForIdle();
  assert.deepEqual(settled, [false, false, true, false, false]);
  assert.ok(!spoken.some(({ text }) => text.includes('成员清单')));

  // A call joining a keyboard task may report status but must not read the
  // original typed prompt or answer aloud.
  const before = inferences.length;
  const typed = bridge.prompt('核对内部样本清单', {}, session.sessionId);
  const existing = await until(() => inferences[before], 'typed task');
  const rejoined = randomUUID();
  const beforeRejoin = prefs;
  live.savePreferences({ ...prefs, model: { provider: 'fixture', id: 'offline-missing' } });
  assert.throws(() => live.start({ callId: rejoined, sessionId: session.sessionId }), /模型不可用/);
  live.savePreferences({ ...prefs, model: { provider: 'fixture', id: 'voice' } });
  await live.start({ callId: rejoined, sessionId: session.sessionId });
  say('当前任务正在执行吗', { action: 'reply', reply: '仍在运行。' });
  await expectSpoken('仍在运行');
  assert.equal(decisions.at(-1).model.id, 'voice');
  live.savePreferences(beforeRejoin);
  assert.equal(decisions.at(-1).status.running, true);
  assert.equal(existing.signal.aborted, false);
  existing.finish('内部样本有三条记录。');
  await typed;
  assert.equal(session.messages.at(-1).content[0].text, '内部样本有三条记录。');
  assert.ok(!spoken.some(({ text }) => text.includes('内部样本')));

  // The earlier typed requests match the voice work both before and after
  // revision. A steering message then repeats the revised text as well.
  const blocker = await startTask('准备项目概览');
  await bridge.followUp(queued, {}, session.sessionId);
  await bridge.followUp(changed, {}, session.sessionId);
  say(queued, { action: 'start', instruction: queued });
  await until(() => session.pendingMessageCount === 3, 'duplicate queued task');
  say('只修改刚才的语音排队任务', status => ({
    action: 'revise', target: status.queued.find(q => q.text === queued)?.id, instruction: changed,
  }));
  await until(() => session.getFollowUpMessages()[2] === changed, 'revise duplicate by identity');
  assert.deepEqual(session.getFollowUpMessages(), [queued, changed, changed]);
  const correctionRun = await startTask(changed, 'steer');
  assert.ok(blocker.signal.aborted);
  const typedResults = ['键盘任务私有结果甲。', '键盘任务私有结果乙。'];
  let running = correctionRun;
  for (const [position, result] of ['插话调整完成。', ...typedResults].entries()) {
    const nextIndex = inferences.length;
    running.finish(result);
    running = await until(() => inferences[nextIndex], 'duplicate delivery ' + position);
    assert.equal(users(requests.at(-1)).at(-1), [queued, changed, changed][position]);
  }
  running.finish('语音排队任务完成。');
  await session.waitForIdle();
  await expectSpoken('插话调整完成。');
  await expectSpoken('语音排队任务完成。');
  assert.ok(!spoken.some(({ text }) => typedResults.includes(text)), 'Never synthesize a typed answer');
  assert.ok(!notices.some(e => e.type === 'output' && typedResults.includes(e.text)));

  // Register the same offline tool on every OS. Pi rebuilds the agent's tool
  // list from its registry for each prompt, including queued voice requests.
  const originalTools = session.getActiveToolNames();
  const originalDesktop = bridge.controlDesktop;
  assert.ok(!session._toolRegistry.has('desktop_control'));
  const actions = [];
  const toolResult = id => requests.at(-1).find(m => m.role === 'toolResult' && m.toolCallId === id);
  try {
    let view = { hwnd: 42, title: 'QQ 登录页' };
    bridge.controlDesktop = async (_sessionId, { action }) => {
      actions.push(action);
      return { content: [{ type: 'text', text: JSON.stringify(view) }] };
    };
    const desktop = desktopControlTool(args => bridge.controlDesktop(session.sessionId, args));
    session._toolRegistry.set(desktop.name, desktop);
    session.setActiveToolsByName([...originalTools, desktop.name]);
    const question = 'QQ 现在显示哪个页面？';
    toolBatches.push([
      readNote('inspect-read'),
      { type: 'toolCall', id: 'inspect-focus', name: desktop.name, arguments: { action: 'focus', hwnd: 42 } },
      { type: 'toolCall', id: 'inspect-qq', name: desktop.name, arguments: { action: 'inspect', hwnd: 42 } },
    ]);
    const inspection = await startTask(question, 'inspect');
    assert.equal(decisions.at(-1).status.desktopAvailable, true);
    await expectSpoken('我看一下。');
    assert.ok(users(requests.at(-1)).at(-1).includes(question));
    for (const id of ['inspect-read', 'inspect-focus']) {
      assert.equal(toolResult(id)?.isError, true);
      assert.match(toolResult(id).content[0].text, /desktop_control/);
    }
    assert.doesNotMatch(toolResult('inspect-read').content[0].text, /星河七号/);
    assert.deepEqual(actions, ['inspect']);
    assert.equal(JSON.parse(toolResult('inspect-qq').content[0].text).title, 'QQ 登录页');
    inspection.finish('QQ 正在显示登录页。');
    await expectSpoken('QQ 正在显示登录页。');
    await session.waitForIdle();

    // The restriction belongs to the inspection message, not the whole call.
    toolBatches.push([readNote('after-inspect')]);
    const regular = await startTask('请再读一遍 note.txt');
    assert.equal(toolResult('after-inspect')?.isError, false);
    assert.match(toolResult('after-inspect').content[0].text, /星河七号/);
    regular.finish('已重新读取项目代号。');
    await expectSpoken('已重新读取项目代号。');
    await session.waitForIdle();

    // A prior observation must not validate a later unverified claim.
    const stale = await startTask('再看一次 QQ 的页面', 'inspect');
    stale.finish('QQ 已进入聊天页。');
    await expectSpoken('这次没能核实窗口内容');
    await session.waitForIdle();
    assert.ok(!spoken.some(({ text }) => text.includes('已进入聊天页')));

    // A normal tool response can still report an incomplete observation.
    view = { observed: false, needsReview: true };
    toolBatches.push([{ type: 'toolCall', id: 'inspect-review', name: desktop.name, arguments: { action: 'inspect', hwnd: 42 } }]);
    const review = await startTask('现在 QQ 登录了吗？', 'inspect');
    assert.equal(toolResult('inspect-review')?.isError, false);
    assert.deepEqual(JSON.parse(toolResult('inspect-review').content[0].text), view);
    const beforeReview = spoken.length;
    const guess = 'QQ 已经登录成功。';
    review.finish(guess);
    await session.waitForIdle();
    assert.ok(!notices.some(e => e.type === 'output' && e.text === guess));
    await expectSpoken('这次没能核实窗口内容', beforeReview);
    assert.ok(!spoken.some(({ text }) => text.includes(guess)));

    // Only the provider sees the language hint. Real Pi must preserve the
    // original deliverable language, exact text and tool rounds in the chat.
    say('接下来用英语说', { action: 'language', target: 'en' });
    await until(() => prefs.language === 'en', 'English voice');
    const bilingual = 'Read note.txt and write the project summary in French.';
    toolBatches.push([readNote('english-read')]);
    const english = await startTask(bilingual);
    assert.equal((await expectSpoken('I’ll get started.')).language, 'en');
    for (const messages of requests.slice(-2)) {
      assert.match(messages[0].content, /本轮语音答复请用自然的英语/);
      assert.equal(users(messages).at(-1), bilingual);
    }
    assert.match(toolResult('english-read').content[0].text, /星河七号/);

    // The same text appears twice in the queue, first typed and then spoken.
    // Switching languages leaves Pi running and localizes the old receipt.
    await bridge.followUp(bilingual, {}, session.sessionId);
    say(bilingual, { action: 'start', instruction: bilingual });
    await expectSpoken('I’ve queued it.');
    assert.deepEqual(session.getFollowUpMessages(), [bilingual, bilingual]);
    say('Please switch to Japanese', { action: 'language', target: 'ja' });
    await until(() => prefs.language === 'ja', 'Japanese voice');
    assert.equal(english.signal.aborted, false);
    const prior = inferences.length;
    english.finish('I wrote the summary in French.');
    const keyboard = await until(() => inferences[prior], 'typed duplicate without voice hint');
    assert.equal((await expectSpoken('タスクが終了しました')).language, 'ja');
    assert.doesNotMatch(requests.at(-1)[0].content, /本轮语音答复/);
    keyboard.finish('Typed result only.');
    const japanese = await until(() => inferences[prior + 1], 'voice duplicate in Japanese');
    assert.match(requests.at(-1)[0].content, /本轮语音答复请用自然的日语/);
    japanese.finish('フランス語の要約ができました。');
    await expectSpoken('フランス語の要約ができました。');
    await session.waitForIdle();
    assert.deepEqual(users(session.messages).slice(-3), [bilingual, bilingual, bilingual]);
    assert.doesNotMatch(JSON.stringify(session.messages), /本轮语音答复/);
    assert.ok(!spoken.some(({ text }) => /I wrote the summary|Typed result only/.test(text)));

    const check = await startTask('今のQQの画面を確認して', 'inspect');
    await expectSpoken('確認しますね。');
    check.finish('ログイン画面です。');
    await expectSpoken('内容を確認できませんでした');
    await session.waitForIdle();

    say('换成粤语', { action: 'language', target: 'yue' });
    await until(() => prefs.language === 'yue', 'Cantonese voice');
    const cantonese = await startTask('幫我整理份報告');
    assert.equal((await expectSpoken('我而家就做。')).language, 'yue');
    assert.match(requests.at(-1)[0].content, /粤语用字/);
    say('改用韩语', { action: 'language', target: 'ko' });
    await until(() => prefs.language === 'ko', 'Korean voice');
    assert.equal(cantonese.signal.aborted, false);
    say('현재 작업을 중지해 주세요', { action: 'stop' });
    assert.equal((await expectSpoken('현재 작업의 중지를 요청했어요.')).language, 'ko');
    assert.equal(cantonese.signal.aborted, true);
    await session.waitForIdle();
    say('切回普通话', { action: 'language', target: 'zh' });
    await until(() => prefs.language === 'zh', 'Mandarin voice');

    // The queued request must remain read-only when it runs after hang-up.
    const busy = await startTask('总结项目进展');
    assert.match(requests.at(-1)[0].content, /本轮语音答复请用自然的普通话/);
    say(question, { action: 'inspect', instruction: question });
    await until(() => session.pendingMessageCount === 1, 'queued inspection');
    live.stop(rejoined);
    const spokenBefore = spoken.length;
    const nextIndex = inferences.length;
    toolBatches.push([readNote('detached-read')]);
    busy.finish('已总结进展。');
    const pending = await until(() => inferences[nextIndex], 'inspection after hang-up');
    assert.ok(users(requests.at(-1)).at(-1).includes(question));
    assert.equal(toolResult('detached-read')?.isError, true);
    pending.finish('未能查看。');
    await session.waitForIdle();
    assert.equal(spoken.length, spokenBefore);
  } finally {
    bridge.controlDesktop = originalDesktop;
    session._toolRegistry.delete('desktop_control');
    session.setActiveToolsByName(originalTools);
  }
  for (const result of [lookupAnswer, answer, revised, '已停止。', '第一项已核对。', '发布说明已完成。', '插话调整完成。', '语音排队任务完成。']) {
    assert.equal(spoken.filter(item => item.text.includes(result)).length, 1, 'One receipt for ' + result);
  }
  assert.deepEqual(notices.filter(event => event.type === 'warning'), []);
  // Check every provider request, including tool continuations, steering,
  // queued work and the later typed job, independently of saved settings.
  for (const request of projectRequests) {
    assert.deepEqual(request, { provider: 'fixture', id: 'local', reasoning: 'medium' });
  }
  isolated.assertOffline();
  console.log('PASS real Pi read, concurrent project lookup and chat, barge-in, status, steering, cancellation, queue edits, hang-up, typed work, read-only inspection, voice languages and mode isolation');
} finally {
  live?.stop();
  try { await bridge?.dispose(); } finally { isolated.restore(); }
}
