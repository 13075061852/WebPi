// Run separately with node test/verify-immediate-steering-windows.mjs.
// Use the installed Pi PowerShell tool and a real process, but no provider account.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isolatePi } from './helpers/isolated-pi.mjs';

if (process.platform !== 'win32') {
  console.log('SKIP real Windows PowerShell steering integration');
  process.exit(0);
}

const fixture = isolatePi('halo-powershell-steering-');
delete process.env.PI_HALO_PI_PATH;
Object.assign(process.env, {
  HOME: fixture.dir, USERPROFILE: fixture.dir, PI_OFFLINE: '1',
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(fixture.dir, '.gitconfig'),
});
try {
  const { PiBridge, HaloStore } = await import('../src/main/pi-bridge.mjs');
  const { createAssistantMessageEventStream } = await import('@earendil-works/pi-ai');
  const project = path.join(fixture.dir, 'project');
  fs.mkdirSync(project);
  const bridge = new PiBridge(new HaloStore(path.join(fixture.dir, 'settings.json')), {},
    { sessionDir: path.join(fixture.dir, 'sessions') });
  try {
    await bridge.start(project);
    const session = bridge.session;
    const started = Promise.withResolvers(), requests = [];
    let abortedAt, toolEndedAt, result;
    bridge.onEvent((channel, payload) => {
      if (channel !== 'pi:event' || payload.event.toolCallId !== 'sleep-1') return;
      const event = payload.event;
      // The marker appears in the arguments too. Wait for actual shell output.
      if (event.type === 'tool_execution_update' && event.partialResult?.content?.some(p => p.text?.includes('started-now'))) {
        started.resolve();
      }
      if (event.type === 'tool_execution_end') {
        result = event;
        toolEndedAt = performance.now();
      }
    });
    session.agent.streamFunction = (model, context, { signal }) => {
      requests.push({ at: performance.now(), aborted: signal.aborted,
        users: context.messages.filter(m => m.role === 'user').map(m => m.content[0].text) });
      const stream = createAssistantMessageEventStream();
      const message = {
        role: 'assistant', api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
        usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        content: [{ type: 'text', text: '完成' }], stopReason: 'stop',
      };
      if (requests.length === 1) {
        signal.addEventListener('abort', () => { abortedAt = performance.now(); }, { once: true });
        message.stopReason = 'toolUse';
        message.content = [{ type: 'toolCall', id: 'sleep-1', name: 'powershell',
          arguments: { command: "Write-Output 'started-now'; Start-Sleep -Seconds 12; Write-Output 'normal-completion'" } }];
      }
      stream.push({ type: 'start', partial: { ...message, content: [] } });
      stream.push({ type: 'done', reason: message.stopReason, message });
      return stream;
    };
    const run = session._startRun({ messageType: 'user', prompt: '等待命令' });
    await Promise.race([started.promise, run.then(() => {
      throw new Error('PowerShell exited without an observable startup marker');
    })]);
    await bridge.followUp('立即改方向');
    const { followUp: queue, revision } = bridge.snapshotView().queued;
    assert.equal(result, undefined, 'the shell must still be running before promotion');
    const start = performance.now();
    await bridge.promoteQueued({ sessionId: session.sessionId, index: 0, queue, revision });
    await run;
    assert.ok(abortedAt >= start && toolEndedAt >= abortedAt);
    assert.equal(result.isError, true);
    const output = result.result.content.map(p => p.text).join('');
    assert.match(output, /aborted|cancelled/i);
    assert.doesNotMatch(output, /normal-completion/);
    assert.equal(requests.length, 2);
    assert.ok(requests[1].at >= toolEndedAt);
    assert.equal(requests[1].aborted, false);
    assert.deepEqual(requests[1].users, ['等待命令', '立即改方向']);
    assert.equal(session.pendingMessageCount, 0);
    const elapsed = at => Math.round((at - start) * 10) / 10;
    console.log('PASS real PowerShell cancellation and immediate steering (offline provider)', {
      abortSignalMs: elapsed(abortedAt), toolEndMs: elapsed(toolEndedAt), nextRequestMs: elapsed(requests[1].at),
    });
  } finally { await bridge.dispose(); }
} finally { fixture.cleanup(); }
