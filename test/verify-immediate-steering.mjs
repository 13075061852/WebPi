import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isolatePi } from './helpers/isolated-pi.mjs';

const fixture = isolatePi('halo-immediate-steering-');
delete process.env.PI_HALO_PI_PATH;
Object.assign(process.env, {
  HOME: fixture.dir, USERPROFILE: fixture.dir, PI_OFFLINE: '1',
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(fixture.dir, '.gitconfig'),
});

async function within(promise, label) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Timeout: ' + label)), 5000);
    })]);
  } finally { clearTimeout(timer); }
}

function users(messages) {
  return messages.filter(m => m.role === 'user').map(m => m.content[0].text);
}

try {
  const { PiBridge, HaloStore } = await import('../src/main/pi-bridge.mjs');
  const { createAssistantMessageEventStream } = await import('@earendil-works/pi-ai');
  const project = path.join(fixture.dir, 'project');
  fs.mkdirSync(project);
  const bridge = new PiBridge(new HaloStore(path.join(fixture.dir, 'settings.json')), {},
    { sessionDir: path.join(fixture.dir, 'sessions') });
  try {
    await bridge.start(project);
    const events = [];
    bridge.onEvent((channel, payload) => { if (channel === 'pi:event') events.push(payload.event); });
    const promote = async text => {
      await bridge.followUp(text);
      const { followUp: queue, revision } = bridge.snapshotView().queued;
      return bridge.promoteQueued({ sessionId: bridge.session.sessionId, index: queue.length - 1, queue, revision });
    };

    for (const scenario of ['stream', 'tool', 'retry', 'threshold', 'handoff', 'stop']) {
      if (scenario !== 'stream') await bridge.newSession();
      const session = bridge.session;
      const requests = [], active = Promise.withResolvers(), second = Promise.withResolvers();
      if (scenario === 'retry') {
        session.settingsManager.getRetrySettings = () => ({ enabled: true, maxRetries: 2, baseDelayMs: 15000 });
        session.subscribe(event => {
          if (event.type === 'auto_retry_start') {
            queueMicrotask(() => active.resolve(session._retryAbortController?.signal));
          }
        });
      }
      if (scenario === 'threshold') {
        // Hold the optional post-response summary until the SDK's real
        // abortCompaction releases it. No provider or long transcript needed.
        session._checkCompaction = async () => {
          if (requests.length !== 1) return false;
          const controller = session._autoCompactionAbortController = new AbortController();
          session._emit({ type: 'compaction_start', reason: 'threshold' });
          active.resolve(controller.signal);
          await new Promise(resolve => controller.signal.addEventListener('abort', resolve, { once: true }));
          session._autoCompactionAbortController = undefined;
          session._emit({ type: 'compaction_end', reason: 'threshold', aborted: true });
          return false;
        };
      }
      const calls = [];
      const tool = {
        name: 'offline_wait', label: 'Offline wait', description: 'Wait until cancelled',
        parameters: { type: 'object', properties: {} },
        async execute(id, args, signal) {
          calls.push(id);
          active.resolve(signal);
          await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
          throw new Error('Operation aborted');
        },
      };
      // Only the transport and the tool are fixtures. Pi owns the agent loop,
      // input queue, session history, extension hooks and cancellation signals.
      session.agent.streamFunction = (model, context, { signal }) => {
        const stream = createAssistantMessageEventStream();
        const message = {
          role: 'assistant', api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
          usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          content: [], stopReason: 'stop',
        };
        requests.push({ users: users(context.messages), aborted: signal.aborted });
        const first = requests.length === 1;
        stream.push({ type: 'start', partial: message });
        if (first && scenario === 'retry') {
          stream.push({ type: 'error', reason: 'error',
            error: { ...message, stopReason: 'error', errorMessage: '503 Service Unavailable' } });
        } else if (first && scenario === 'tool') {
          message.content = [{ type: 'toolCall', id: 'wait-1', name: tool.name, arguments: {} }];
          message.stopReason = 'toolUse';
          stream.push({ type: 'done', reason: 'toolUse', message });
        } else if ((first && scenario !== 'threshold') || (scenario === 'stream' && requests.length === 2)) {
          // Never complete the old request naturally. A test cannot pass just
          // because steering reached the next normal turn boundary.
          const cancel = () => stream.push({ type: 'error', reason: 'aborted',
            error: { ...message, stopReason: 'aborted', errorMessage: 'Operation aborted' } });
          if (signal.aborted) cancel();
          else signal.addEventListener('abort', cancel, { once: true });
          (first ? active : second).resolve(signal);
        } else {
          message.content = [{ type: 'text', text: '完成' }];
          stream.push({ type: 'done', reason: 'stop', message });
        }
        return stream;
      };
      events.length = 0;
      const run = session._startRun({ messageType: 'user', prompt: '原任务' }, () => {
        session.agent.state.tools = [tool];
      });
      const original = await within(active.promise, scenario + ' started');
      await bridge.followUp('排队一');
      await bridge.followUp('排队二');
      assert.equal(original.aborted, false, 'ordinary follow-ups must not interrupt');
      let handoff;
      if (scenario === 'handoff') {
        await bridge.followUp('补充说明');
        // The first intervention has left the physical queue, but its next
        // provider request has not started yet (e.g. while decoding images).
        session.subscribe(event => {
          if (event.type !== 'message_start' || event.message.role !== 'user' ||
              event.message.content[0].text !== '改方向') return;
          const { followUp: queue, revision } = bridge.snapshotView().queued;
          handoff = bridge.promoteQueued({ sessionId: session.sessionId, index: 2, queue, revision });
        });
      }
      const promotion = promote('改方向');
      if (scenario === 'stop') {
        // Stop as soon as the interrupted transport observes cancellation.
        original.addEventListener('abort', () => { void bridge.abort(); }, { once: true });
      }
      await within(promotion, 'promote while ' + scenario);
      assert.equal(original.aborted, true, 'must cancel the active ' + scenario + ' immediately');
      const expected = ['原任务', '改方向'];
      if (scenario === 'stream') {
        const redirected = await within(second.promise, 'second model request');
        assert.equal(redirected.aborted, false);
        await promote('再次调整');
        assert.equal(redirected.aborted, true);
        expected.push('再次调整');
      }
      await within(run, scenario + ' settled');
      const settled = events.filter(e => e.type === 'agent_settled');
      assert.equal(settled.length, 1, 'one terminal event for the entire task');
      assert.equal(settled[0].aborted, scenario === 'stop');
      if (scenario === 'stop') {
        assert.equal(requests.length, 1, 'explicit stop must win over pending redirection');
        assert.deepEqual(users(session.messages), ['原任务']);
        session.clearQueue();
        continue;
      }
      if (scenario === 'handoff') {
        assert.ok(handoff);
        await handoff;
        expected.push('补充说明');
      }
      expected.push('排队一', '排队二');
      const deliveries = expected.map((_, i) => expected.slice(0, i + 1));
      if (scenario === 'handoff') deliveries.splice(1, 1);
      assert.ok(requests.every(r => !r.aborted), 'never dispatch with a cancelled signal');
      assert.deepEqual(requests.map(r => r.users), deliveries);
      assert.deepEqual(users(session.messages), expected, 'no duplicated user messages in history');
      assert.equal(session.pendingMessageCount, 0);
      if (scenario === 'tool') {
        assert.deepEqual(calls, ['wait-1']);
        const toolIndex = session.messages.findIndex(m => m.role === 'assistant' && m.content[0]?.type === 'toolCall');
        assert.ok(toolIndex >= 0);
        const result = session.messages[toolIndex + 1];
        assert.equal(result.role, 'toolResult');
        assert.equal(result.toolCallId, 'wait-1');
        assert.equal(session.messages[toolIndex + 2].role, 'user');
      }
    }
    for (const hints of [[], ['图片尺寸已调整']]) {
      await bridge.newSession();
      const session = bridge.session;
      const summary = Promise.withResolvers();
      session.compact = () => summary.promise;
      session.abortCompaction = () => summary.resolve({});
      session._normalizePromptImages = async images => ({ images, hints });
      const delivered = [];
      session.subscribe(event => {
        if (event.type === 'message_start' && event.message.role === 'user') {
          delivered.push(event.message.content.find(part => part.type === 'image')?.data);
        }
      });
      session.agent.streamFunction = (model) => {
        const stream = createAssistantMessageEventStream();
        stream.push({ type: 'done', reason: 'stop', message: {
          role: 'assistant', api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
          usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          content: [{ type: 'text', text: '完成' }], stopReason: 'stop',
        } });
        return stream;
      };
      const compacting = bridge.compact();
      for (const data of ['AAAA', 'BBBB']) {
        await bridge.followUp('', { images: [{ type: 'image', mimeType: 'image/png', data }], names: [data + '.png'] });
      }
      const { followUp: queue, revision } = bridge.snapshotView().queued;
      await bridge.promoteQueued({ sessionId: session.sessionId, index: 1, queue, revision });
      await compacting;
      await within(session.waitForIdle(), 'image steering after compaction');
      assert.deepEqual(delivered, ['BBBB', 'AAAA']);
      assert.equal(session.pendingMessageCount, 0);
      assert.deepEqual(bridge.snapshotView().queued.steeringAttachments, []);
    }
    console.log('PASS immediate steering through real Pi streams, tools, retry backoff, repeated input, compaction, images, FIFO and explicit stop');
  } finally { await bridge.dispose(); }
} finally { fixture.cleanup(); }
