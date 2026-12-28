import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isolatePi } from './helpers/isolated-pi.mjs';
import { peekQueue, queuedTextEditor, trackSubmittedMessage } from '../src/main/queue-promotion.mjs';

const fixture = isolatePi('halo-queue-reorder-');
delete process.env.PI_HALO_PI_PATH; // Real Pi queue with isolated storage and no model requests.
try {
  const { PiBridge, HaloStore } = await import('../src/main/pi-bridge.mjs');
  const project = path.join(fixture.dir, 'project');
  fs.mkdirSync(project);
  const bridge = new PiBridge(new HaloStore(path.join(fixture.dir, 'settings.json')), {},
    { sessionDir:path.join(fixture.dir, 'sessions') });
  try {
    await bridge.start(project);
    const session = bridge.session, agent = session.agent, events = [];
    bridge.onEvent((channel, payload) => {
      if (channel === 'pi:event' && payload.event.type === 'queue_update') events.push(payload.event);
    });
    const snapshot = () => bridge.snapshotView().queued;
    const request = (kind, index, toIndex) => {
      const queued = snapshot();
      return { sessionId:session.sessionId, kind, index, toIndex, queue:queued[kind], revision:queued.revision };
    };
    const move = (kind, index, toIndex) => {
      const before = events.length, input = request(kind, index, toIndex);
      const state = bridge.reorderQueued(input);
      assert.equal(state.sessionId, session.sessionId);
      assert.equal(events.length, before + 1, 'Exactly one synchronous queue update');
      const { type, ...published } = events.at(-1);
      assert.equal(type, 'queue_update');
      assert.equal(published.revision, input.revision + 1);
      assert.deepEqual(published, snapshot());
    };
    const photo = (name, data) => ({ names:[name], images:[{ type:'image', mimeType:'image/png', data }] });
    const file = '阅读\n@"C:/素材/设计说明.txt"';
    const voice = { readOnlyDesktop:true };
    await bridge.steer('调整方向');
    await bridge.steer('优先检查', photo('优先.png', 'CCCC'));
    await bridge.followUp('同文', photo('一.png', 'AAAA'));
    await bridge.followUp('同文', photo('二.png', 'BBBB'));
    await bridge.followUp(file);
    await trackSubmittedMessage(session, voice, () => bridge.followUp('语音'));
    const editVoice = queuedTextEditor(session, voice.message, '语音');
    const [a, b, doc, spoken] = peekQueue(session, 'followUp');
    const [first, second] = peekQueue(session, 'steering');
    assert.equal(voice.message, spoken);
    const start = snapshot(), before = events.length, item = request('followUp', 0, 1);
    bridge.reorderQueued({ ...item, toIndex:0 });
    for (const invalid of [{ sessionId:'other' }, { revision:item.revision - 1 }, { kind:'other' },
      { queue:['同文', '同文', 'changed', '语音'] }, { index:-1 }, { index:4 }, { toIndex:-1 }, { toIndex:4 }, { toIndex:1.5 }]) {
      assert.throws(() => bridge.reorderQueued({ ...item, ...invalid }), /会话已切换|队列已变化|无效/);
    }

    // A pending input hook may accept or consume a different submission.
    const waiting = Promise.withResolvers(), followUp = session.followUp;
    session.followUp = () => waiting.promise;
    const pending = bridge.followUp('尚未入队');
    assert.throws(() => bridge.reorderQueued(item), /队列正在更新/);
    waiting.resolve('handled');
    await pending;
    session.followUp = followUp;
    await bridge.newSession();
    assert.throws(() => bridge.reorderQueued(item), /会话已切换/);
    await bridge.openSession(session.sessionFile);
    assert.equal(bridge.session, session);

    // Refuse SDK storage drift before writing and restore all arrays on publish failure.
    const core = agent.followUpQueue, original = core.messages, peek = core.peek;
    core.peek = function () { return peek.call(this).map(message => ({ ...message })); };
    try { assert.throws(() => bridge.reorderQueued(item), /当前核心不支持/); }
    finally { core.peek = peek; }
    assert.equal(core.messages, original);
    const publish = session._emitQueueUpdate;
    session._emitQueueUpdate = () => { throw Error('publish failed'); };
    try { assert.throws(() => bridge.reorderQueued(item), /publish failed/); }
    finally { session._emitQueueUpdate = publish; }
    assert.equal(core.messages, original);
    assert.deepEqual(snapshot(), start);
    assert.equal(events.length, before, 'Neither unchanged nor rejected requests publish an order');

    // A downstream listener may fail after the renderer saw a tentative order.
    // The last event and the next action must both use the restored version.
    const emit = bridge.emit.bind(bridge);
    let failOnce = true;
    bridge.emit = (channel, payload) => {
      emit(channel, payload);
      if (failOnce && payload.event?.type === 'queue_update') {
        failOnce = false;
        throw Error('listener failed');
      }
    };
    try { assert.throws(() => bridge.reorderQueued(item), /listener failed/); }
    finally { bridge.emit = emit; }
    assert.deepEqual(events.at(-1), { type:'queue_update', ...start });
    assert.deepEqual(snapshot(), start);
    assert.equal(core.messages, original);

    move('followUp', 0, 1); // Identical text still references two different image objects.
    assert.deepEqual(snapshot().followUp, start.followUp);
    assert.deepEqual(snapshot().followUpAttachments, [['二.png'], ['一.png'], [], []]);
    assert.equal(peekQueue(session, 'followUp')[0], b);
    assert.equal(bridge.queueImage({ sessionId:session.sessionId, revision:snapshot().revision,
      kind:'followUp', index:0, imageIndex:0 }), 'data:image/png;base64,BBBB');
    assert.throws(() => bridge.reorderQueued(item), /队列已变化/);
    move('followUp', 3, 0);
    move('followUp', 1, 3);
    assert.equal(editVoice('修正语音'), true, 'The original voice editor still targets its message');
    assert.equal(agent.beforeToolCall({ context:{ messages:[spoken] }, toolCall:{ name:'write' } }).block, true);
    assert.deepEqual(snapshot().followUp, ['修正语音', '同文', file, '同文']);
    assert.deepEqual(snapshot().followUpAttachments, [[], ['一.png'], [], ['二.png']]);
    assert.deepEqual(snapshot().steering, start.steering);
    move('steering', 1, 0);
    assert.deepEqual(snapshot().steeringAttachments, [['优先.png'], []]);
    assert.deepEqual(snapshot().followUp, ['修正语音', '同文', file, '同文']);

    // Exercise Pi's actual next-message selection and both drain modes.
    assert.equal(session.isStreaming, false);
    assert.equal(agent.steeringMode, 'all');
    assert.equal(agent.followUpMode, 'one-at-a-time');
    assert.equal(agent.peekQueuedMessages()[0], second);
    const steering = agent.steeringQueue.drain();
    assert.equal(steering.length, 2);
    assert.equal(steering[0], second);
    assert.equal(steering[1], first);
    assert.throws(() => bridge.reorderQueued(request('steering', 0, 1)), /消息正在执行/);
    for (const message of [spoken, a, doc, b]) {
      assert.equal(agent.peekQueuedMessages()[0], message);
      const next = core.drain();
      assert.equal(next.length, 1);
      assert.equal(next[0], message);
    }
    assert.equal(agent.hasQueuedMessages(), false);
    session.clearQueue();
    console.log('PASS real Pi queue reorder, identity, attachments, rollback, session/revision guards and drain order');
  } finally { await bridge.dispose(); }
} finally { fixture.cleanup(); }
