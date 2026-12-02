import assert from 'node:assert/strict';
import path from 'node:path';
import { isolatePi } from './helpers/isolated-pi.mjs';

const fixture = isolatePi('halo-video-progress-');
const { PiBridge, HaloStore } = await import('../src/main/pi-bridge.mjs');
const bridge = new PiBridge(new HaloStore(path.join(fixture.dir, 'settings.json')), {}, { sessionDir: path.join(fixture.dir, 'sessions') });
try {
  await bridge.start(fixture.dir);
  const session = bridge.session;
  session.emit({ type: 'agent_start' });
  session.emit({ type: 'tool_execution_start', toolCallId: 'vid-1', toolName: 'video_generate' });
  session.emit({
    type: 'tool_execution_update',
    toolCallId: 'vid-1',
    partialResult: {
      details: {
        provider: 'apimart',
        provider_name: 'APIMart',
        model: 'MiniMax-H3',
        status: 'awaiting_confirmation',
        confirmation: { id: 'c1' },
      },
    },
  });
  assert.deepEqual(bridge.snapshotView().videoProgress, {}, 'Awaiting confirmation must not mount a running video progress snapshot');

  const startedAt = Date.now() - 18000;
  session.emit({
    type: 'tool_execution_update',
    toolCallId: 'vid-1',
    partialResult: {
      details: {
        provider: 'apimart',
        provider_name: 'APIMart',
        model: 'MiniMax-H3',
        status: 'running',
        duration: 7,
        resolution: '768P',
        ratio: '16:9',
        prompt: '雨夜霓虹书店缓推镜头',
        task_id: 'task-v1',
        progress: 64,
        startedAt,
      },
    },
  });
  const snap = bridge.snapshotView().videoProgress['vid-1'];
  assert.equal(snap.status, 'running');
  assert.equal(snap.provider_name, 'APIMart');
  assert.equal(snap.model, 'MiniMax-H3');
  assert.equal(snap.duration, 7);
  assert.equal(snap.resolution, '768P');
  assert.equal(snap.ratio, '16:9');
  assert.equal(snap.task_id, 'task-v1');
  assert.equal(snap.progress, 64);
  assert.equal(snap.startedAt, startedAt);

  const copy = bridge.snapshotView().videoProgress;
  copy['vid-1'].status = 'queued';
  assert.equal(bridge.snapshotView().videoProgress['vid-1'].status, 'running', 'View mutation must not change live progress');

  session.emit({ type: 'tool_execution_end', toolCallId: 'vid-1' });
  assert.deepEqual(bridge.snapshotView().videoProgress, {});

  session.emit({ type: 'tool_execution_start', toolCallId: 'vid-2', toolName: 'video_generate' });
  session.emit({
    type: 'tool_execution_update',
    toolCallId: 'vid-2',
    partialResult: { details: { provider: 'apimart', provider_name: 'APIMart', model: 'MiniMax-H3', status: 'queued', startedAt } },
  });
  session.emit({ type: 'agent_settled' });
  assert.deepEqual(bridge.snapshotView().videoProgress, {}, 'Settled tasks must clear video progress snapshots');
  session.emit({
    type: 'tool_execution_update',
    toolCallId: 'vid-2',
    partialResult: { details: { provider: 'apimart', provider_name: 'APIMart', model: 'MiniMax-H3', status: 'running', startedAt } },
  });
  assert.deepEqual(bridge.snapshotView().videoProgress, {}, 'Late updates must not resurrect settled video progress');
  console.log('PASS video progress snapshots, confirmation exclusion, independent views, completion and settlement');
} finally {
  await bridge.dispose();
  fixture.cleanup();
}
