import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { createLiveSession } from '../src/main/live/live-session.mjs';
import { createLiveLookups } from '../src/main/live/live-lookups.mjs';
import { localClock } from '../src/main/live/live-turn.mjs';
import { liveDefaults } from '../src/shared/live-voices.mjs';

const answer = text => ({ stopReason: 'stop', content: [{ type: 'text', text }] });
const tool = (name, args) => ({ stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'test', name, arguments: args }] });
const lookup = target => tool('voice_action', { action: 'lookup', target });
const input = { callId: 'call', sessionId: 'live' };

function fixture() {
  let activeTools = ['read', 'preview_inspect'];
  const queries = [], turns = [], outputs = [], events = [];
  const session = { sessionId: 'live', isStreaming: true, thinkingLevel: 'max', pendingMessageCount: 1,
    model: { provider: 'local', id: 'selected' }, getActiveToolNames: () => activeTools,
    messages: [{ role: 'assistant', content: '今天是2026年7月31日。' }] };
  const untouched = () => assert.fail('A voice lookup cannot submit, interrupt, queue or stop project work');
  const bridge = { session, cwd: 'test-only', serverTargets: new Map(), previewContexts: new Map(),
    assertCurrentSession(id) { assert.equal(session.sessionId, id); },
    prompt: untouched, followUp: untouched, steer: untouched, abort: untouched, controlDesktop: untouched,
    modelRuntime: { getAvailableSnapshot: () => [session.model, f.voiceModel].filter(Boolean), completeSimple(model, context, options) {
      assert.equal(model, f.voiceModel ?? session.model);
      if (context.tools?.[0]?.name === 'voice_action') {
        const [{ text }] = context.messages[0].content;
        const data = JSON.parse(text.slice(text.indexOf('\n')));
        turns.push(data);
        return f.decide(data, context, options);
      }
      const pending = Promise.withResolvers();
      queries.push({ pending, options, context });
      return pending.promise;
    } },
  };
  const f = { session, bridge, turns, queries, outputs, events, decide: () => lookup('device'),
    disableTools() { activeTools = []; } };
  f.live = createLiveSession({
    searchWeb: () => assert.fail('Local or project queries must not send a public search'),
    bridge, settings: { credentials: () => ({}), savePreferences: value => value }, turnDelayMs: 0, revokeDesktop: untouched,
    notify(e) { events.push(e); },
    createSpeech(options) {
      f.hear = text => options.onFinal(text);
      return { async start() {}, async speak(text) { outputs.push(text); }, close() {} };
    },
    createVad: () => ({ close() {} }),
  });
  return f;
}

async function run(test) {
  const f = fixture();
  try {
    await f.live.start(input);
    await test(f);
    assert.equal(f.session.pendingMessageCount, 1);
    assert.equal(f.session.isStreaming, true);
    assert.equal(f.session.thinkingLevel, 'max');
    assert.deepEqual(f.events.filter(event => event.type === 'warning'), []);
  } finally {
    f.live.stop();
    await flush();
  }
}

// Use local constructor fields, independent of the machine's time zone.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 27, 23, 59, 59).getTime() });
try {
  await run(async f => {
    f.decide = (data, context) => {
      assert.match(context.systemPrompt, /本机时间/);
      assert.match(context.systemPrompt, /lookup/);
      assert.ok(context.tools[0].parameters.properties.action.enum.includes('lookup'));
      assert.match(data.项目对话[0].text, /7月31日/);
      return answer(data.本机时间.date + '，' + data.本机时间.weekday);
    };
    f.hear('今天不是12月27号吗');
    await flush();
    assert.deepEqual(f.turns[0].本机时间, localClock());
    assert.equal(f.turns[0].本机时间.time, '23:59:59');
    assert.match(f.turns[0].本机时间.utcOffset, /^UTC[+-]\d\d:\d\d$/);
    assert.equal(f.turns[0].本机时间.timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone);
    assert.equal(f.outputs.at(-1), '2026-12-27，星期日');
    mock.timers.tick(1000);
    f.hear('过了零点呢');
    await flush();
    assert.equal(f.outputs.at(-1), '2026-12-28，星期一');
    assert.equal(f.queries.length, 0);
  });
} finally { mock.timers.reset(); }

await run(async f => {
  const selected = { provider: 'fixture', id: 'spoken' };
  f.voiceModel = { ...selected, reasoning: false };
  f.live.savePreferences({ ...liveDefaults, model: selected });
  f.hear('检查系统');
  await flush();
  assert.equal(f.queries[0].options.reasoning, undefined);
  f.session.model = { ...f.session.model, id: 'alternate-text' };
  f.queries[0].pending.resolve(answer('已独立核对。'));
  await flush();
  assert.equal(f.outputs.at(-1), '已独立核对。');
  f.hear('检查处理器');
  await flush();
  f.live.savePreferences(liveDefaults);
  assert.equal(f.queries[1].options.signal.aborted, true);
  f.queries[1].pending.resolve(answer('过期回复。'));
  await flush();
  assert.doesNotMatch(f.outputs.join(), /过期/);
});

await run(async f => {
  f.hear('核实本机的内存');
  await flush();
  const first = f.queries[0];
  assert.equal(first.options.reasoning, 'max');
  assert.deepEqual(first.context.tools, []);
  assert.match(first.context.messages[0].content, /totalBytes/);
  assert.doesNotMatch(JSON.stringify(first.context), /7月31日/);
  f.hear('核实本机的内存');
  await flush();
  assert.match(f.outputs.at(-1), /还在查/);
  f.hear('查一下系统版本');
  await flush();
  const second = f.queries[1];
  assert.notEqual(first.options.signal, second.options.signal);
  f.hear('查一下处理器');
  await flush();
  assert.equal(f.queries.length, 2);
  assert.match(f.outputs.at(-1), /两项/);
  f.decide = data => {
    const pending = data.当前任务.lookups.pending;
    assert.equal(pending.length, 2);
    return tool('voice_action', { action: 'cancel_lookup', target: pending[0].id });
  };
  f.hear('取消查内存，保留系统版本查询');
  await flush();
  assert.equal(first.options.signal.aborted, true);
  assert.equal(second.options.signal.aborted, false);
  assert.match(f.outputs.at(-1), /已取消这项查询/);
  first.pending.resolve(answer('丢弃的内存答案'));
  f.live.observe('pi:event', { sessionId: 'live', event: { type: 'agent_settled' } });
  second.pending.resolve(answer('系统核对完成。'));
  await flush();
  assert.equal(f.outputs.at(-1), '系统核对完成。');
  assert.doesNotMatch(f.outputs.join(), /丢弃/);
  f.decide = data => {
    assert.deepEqual(data.当前任务.lookups.pending, []);
    assert.equal(data.最近语音.at(-1).text, '系统核对完成。');
    return answer('可以继续。');
  };
  f.hear('我还能追问吗');
  await flush();
  assert.equal(f.outputs.at(-1), '可以继续。');
});

await run(async f => {
  f.hear('核查设备');
  await flush();
  const pending = Promise.withResolvers();
  f.decide = () => pending.promise;
  f.hear('我想取消刚才那项查询');
  f.queries[0].pending.resolve(answer('迟来的答案。'));
  await flush();
  const target = f.turns[1].当前任务.lookups.pending[0].id;
  pending.resolve(tool('voice_action', { action: 'cancel_lookup', target }));
  await flush();
  assert.match(f.outputs.at(-1), /已取消这项查询/);
  assert.doesNotMatch(f.outputs.join(), /迟来/);
});

await run(async f => {
  f.hear('查一下设备配置');
  await flush();
  const previous = f.outputs.length;
  f.live.stop('call');
  assert.equal(f.queries[0].options.signal.aborted, true);
  f.queries[0].pending.resolve(answer('挂断后不应播报。'));
  await flush();
  assert.equal(f.outputs.length, previous);
});

await run(async f => {
  f.hear('查一下设备配置');
  await flush();
  const previous = f.outputs.length;
  f.session.model = { ...f.session.model, id: 'new-model' };
  f.queries[0].pending.resolve(answer('旧模型的结果。'));
  await flush();
  assert.equal(f.outputs.length, previous);
});

await run(async f => {
  f.bridge.serverTargets.set('live', 'host');
  f.bridge.previewContexts.set('live', { kind: 'service', serverId: 'host', guestId: 1 });
  f.bridge.inspectPreview = async ({ target, screenshot, context }) => {
    assert.equal(target, 'host');
    assert.equal(screenshot, false);
    assert.equal(context.guestId, 1);
    return { content: [{ type: 'text', text: '面板已连接 token=PRIVATE' }, { type: 'image', data: 'PRIVATE' }] };
  };
  f.decide = () => lookup('project');
  f.hear('查项目文件');
  await flush();
  assert.deepEqual(f.turns[0].当前任务.lookups.sources, ['device', 'preview', 'web']);
  assert.equal(f.queries.length, 0, 'Server sessions cannot read the local scratch directory');
  f.decide = () => lookup('preview');
  f.hear('查当前服务预览');
  await flush();
  assert.match(f.queries[0].context.messages[0].content, /面板已连接/);
  assert.doesNotMatch(JSON.stringify(f.queries[0].context), /PRIVATE/);
  f.bridge.previewContexts.set('live', { kind: 'service', serverId: 'host', guestId: 2 });
  f.queries[0].pending.resolve(answer('旧预览的内容'));
  await flush();
  assert.doesNotMatch(f.outputs.join(), /旧预览/);
});

await run(async f => {
  f.decide = () => lookup('project');
  f.hear('查项目');
  await flush();
  const entry = f.queries[0];
  assert.deepEqual(entry.context.tools.map(t => t.name), ['project_list', 'project_find', 'project_read']);
  entry.pending.resolve(tool('powershell', { command: 'invalid' }));
  await flush();
  assert.match(f.outputs.at(-1), /没能核实/);
  f.hear('再核实项目');
  await flush();
  f.queries[1].pending.resolve(answer('没有读取就猜测结果。'));
  await flush();
  assert.match(f.outputs.at(-1), /没能核实/);
  f.disableTools();
  f.hear('查看文件');
  await flush();
  assert.equal(f.queries.length, 2);
  assert.match(f.outputs.at(-1), /没能核实/);
});

mock.timers.enable({ apis: ['setTimeout'] });
try {
  const f = fixture(), reported = [];
  const lookups = createLiveLookups({ bridge: f.bridge, sessionId: 'live', timeoutMs: 100,
    getLanguage: () => 'zh', report(text, receipt) { if (receipt.take()) reported.push(text); } });
  lookups.apply({ action: 'lookup', target: 'device' }, '看看设备', lookups.status());
  mock.timers.tick(101);
  assert.equal(f.queries[0].options.signal.aborted, true);
  assert.deepEqual(lookups.status().pending, []);
  f.queries[0].pending.resolve(answer('过期结果'));
  await flush();
  assert.equal(reported.length, 1);
  assert.match(reported[0], /没能核实/);
  lookups.close();
} finally { mock.timers.reset(); }

console.log('PASS live local clock rollover, independent lookups, source isolation, cancellation, late results and timeout');
