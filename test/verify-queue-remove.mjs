import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isolatePi } from './helpers/isolated-pi.mjs';
import { peekQueue } from '../src/main/queue-promotion.mjs';

const fixture = isolatePi('halo-queue-remove-');
delete process.env.PI_HALO_PI_PATH;
try {
  const { PiBridge, HaloStore } = await import('../src/main/pi-bridge.mjs');
  const project = path.join(fixture.dir, 'project'); fs.mkdirSync(project);
  const bridge = new PiBridge(new HaloStore(path.join(fixture.dir, 'settings.json')), {},
    { sessionDir: path.join(fixture.dir, 'sessions') });
  try {
    await bridge.start(project);
    const session = bridge.session, events = [];
    bridge.onEvent((channel, payload) => { if (channel === 'pi:event' && payload.event.type === 'queue_update') events.push(payload.event); });
    const imageA = { type:'image', mimeType:'image/png', data:'AAAA' };
    const imageB = { type:'image', mimeType:'image/png', data:'BBBB' };
    await bridge.steer('方向', { images:[imageA], names:['方向.png'] });
    await bridge.followUp('相同', { images:[imageA], names:['第一张.png'] });
    await bridge.followUp('相同', { images:[imageB], names:['第二张.png'] });
    await bridge.followUp('第三条 @"C:/file.pdf"');
    const snapshot = bridge.snapshotView();
    assert.deepEqual(snapshot.queued.followUp, ['相同', '相同', '第三条 @"C:/file.pdf"']);
    assert.deepEqual(snapshot.queued.followUpAttachments, [['第一张.png'], ['第二张.png'], []]);
    const request = { sessionId:session.sessionId, kind:'followUp', index:1,
      queue:snapshot.queued.followUp, revision:snapshot.queued.revision };
    const preview = { sessionId:session.sessionId, kind:'followUp', index:1, revision:request.revision, imageIndex:0 };
    const beforePreview = peekQueue(session, 'followUp'), eventCount = events.length;
    assert.equal(bridge.queueImage(preview), 'data:image/png;base64,BBBB');
    assert.equal(bridge.queueImage({ ...preview, index:0 }), 'data:image/png;base64,AAAA');
    assert.equal(bridge.queueImage({ ...preview, index:0, kind:'steering' }), 'data:image/png;base64,AAAA');
    assert.throws(() => bridge.queueImage({ ...preview, sessionId:'other' }), /会话已切换/);
    assert.throws(() => bridge.queueImage({ ...preview, kind:'other' }), /无效/);
    assert.throws(() => bridge.queueImage({ ...preview, index:3 }), /队列已变化/);
    assert.throws(() => bridge.queueImage({ ...preview, index:2 }), /图片已不可用/);
    assert.throws(() => bridge.queueImage({ ...preview, imageIndex:1 }), /图片已不可用/);
    assert.equal(events.length, eventCount);
    assert.deepEqual(bridge.snapshotView().queued, snapshot.queued);
    assert.equal(session.followUpMode, 'one-at-a-time');
    peekQueue(session, 'followUp').forEach((message, i) => assert.equal(message, beforePreview[i]));
    assert.deepEqual(beforePreview[1].content[1], imageB);
    assert.throws(() => bridge.removeQueued({ ...request, sessionId:'other' }), /会话已切换/);
    assert.throws(() => bridge.removeQueued({ ...request, kind:'other' }), /无效/);
    const edited = bridge.removeQueued({ ...request, edit:true });
    assert.throws(() => bridge.queueImage(preview), /队列已变化/);
    assert.equal(edited.queuedDraft.text, '相同');
    assert.deepEqual(edited.queuedDraft.images, [{ name:'第二张.png', mediaType:'image/png', data:'BBBB' }]);
    assert.deepEqual(session.getFollowUpMessages(), ['相同', '第三条 @"C:/file.pdf"']);
    assert.deepEqual(session.getSteeringMessages(), ['方向']);
    assert.deepEqual(events.at(-1).followUpAttachments, [['第一张.png'], []]);
    assert.deepEqual(events.at(-1).steeringAttachments, [['方向.png']]);
    // A pending input hook must block mutations without reserving metadata.
    const followUp = session.followUp.bind(session);
    const hook = Promise.withResolvers();
    session.followUp = (...args) => args[0] === '等待接管' ? hook.promise : followUp(...args);
    const submitting = bridge.followUp('等待接管', { images:[imageA], names:['接管.png'] });
    let updating = bridge.snapshotView().queued;
    assert.deepEqual(updating.followUpAttachments, [['第一张.png'], []]);
    assert.equal(bridge.queueImage({ ...preview, index:0, revision:updating.revision }), 'data:image/png;base64,AAAA');
    assert.throws(() => bridge.queueImage({ ...preview, index:2, revision:updating.revision }), /队列已变化/);
    await bridge.followUp('正在接收', { images:[imageB], names:['新接收.png'] });
    updating = bridge.snapshotView().queued;
    assert.deepEqual(updating.followUpAttachments, [['第一张.png'], [], ['新接收.png']]);
    assert.equal(bridge.queueImage({ ...preview, index:2, revision:updating.revision }), 'data:image/png;base64,BBBB');
    assert.throws(() => bridge.removeQueued({ sessionId:session.sessionId, kind:'followUp', index:0,
      queue:updating.followUp, revision:updating.revision }), /队列正在更新/);
    hook.resolve('handled'); await submitting;
    session.followUp = followUp;
    assert.deepEqual(bridge.snapshotView().queued, updating, 'A handled input leaves no follow-up event to refresh accepted images');
    bridge.removeQueued({ sessionId:session.sessionId, kind:'followUp', index:2, queue:updating.followUp, revision:updating.revision });
    assert.deepEqual(events.at(-1).followUpAttachments, [['第一张.png'], []]);
    // Peek the follow-ups after temporarily hiding steering, preserving payloads.
    const steering = session.agent.peekQueuedMessages();
    session.agent.clearSteeringQueue();
    assert.throws(() => bridge.queueImage({ ...preview, kind:'steering', index:0, revision:bridge.snapshotView().queued.revision }), /消息正在执行/);
    assert.deepEqual(session.agent.peekQueuedMessages()[0].content[1], imageA);
    steering.forEach(message => session.agent.steer(message));
    assert.throws(() => bridge.removeQueued(request), /队列已变化/);

    // Identical text does not make an old action valid after a dequeue/enqueue.
    const stale = bridge.snapshotView().queued;
    bridge.removeQueued({ sessionId:session.sessionId, kind:'followUp', index:0, queue:stale.followUp, revision:stale.revision });
    await bridge.followUp('相同', { images:[imageB], names:['新图.png'] });
    assert.throws(() => bridge.removeQueued({ sessionId:session.sessionId, kind:'followUp', index:0,
      queue:stale.followUp, revision:stale.revision }), /队列已变化/);
    let current = bridge.snapshotView().queued;
    const steeringDraft = bridge.removeQueued({ sessionId:session.sessionId, kind:'steering', index:0, queue:current.steering, revision:current.revision, edit:true });
    assert.equal(steeringDraft.queuedDraft.text, '方向');
    assert.equal(steeringDraft.queuedDraft.images[0].data, 'AAAA');
    current = bridge.snapshotView().queued;
    assert.deepEqual(current.steering, []);
    assert.deepEqual(current.followUp, ['第三条 @"C:/file.pdf"', '相同']);
    assert.deepEqual(current.followUpAttachments, [[], ['新图.png']]);
    assert.equal(session.agent.peekQueuedMessages()[0].content[0].text, '第三条 @"C:/file.pdf"');
    session.clearQueue();

    // A queue update only transports labels. Read bytes separately by revision and image offset.
    await bridge.followUp('多图', { images:[imageA, imageB] });
    current = bridge.snapshotView().queued;
    assert.deepEqual(current.followUpAttachments, [['图片 1', '图片 2']]);
    assert.deepEqual(events.at(-1).followUpAttachments, current.followUpAttachments);
    assert.doesNotMatch(JSON.stringify([events.at(-1), current]), /AAAA|BBBB|mimeType/);
    const multi = { ...preview, index:0, revision:current.revision, imageIndex:1 };
    const thumb = { ...multi, thumbnail:true };
    let resized;
    const nativeImage = { createFromBuffer: bytes => ({
      isEmpty: () => false, getSize: () => ({ width:400, height:800 }),
      resize(size) {
        resized = { bytes, size };
        return { isEmpty: () => false, getSize: () => size, toPNG: () => Buffer.from('thumbnail') };
      },
    }) };
    assert.equal(bridge.queueImage(thumb, { createFromBuffer: () => ({ isEmpty: () => true }) }), '');
    assert.equal(bridge.queueImage(thumb, { createFromBuffer() { throw Error('decode failure'); } }), '');
    const expectedThumb = 'data:image/png;base64,' + Buffer.from('thumbnail').toString('base64');
    assert.equal(bridge.queueImage(thumb, nativeImage), expectedThumb);
    assert.deepEqual(resized, { bytes:Buffer.from('BBBB', 'base64'), size:{ width:48, height:96 } });
    assert.equal(bridge.queueImage(thumb), expectedThumb, 'A re-render can reuse the same thumbnail without decoding');
    assert.throws(() => bridge.queueImage({ ...thumb, revision: thumb.revision - 1 }), /队列已变化/);
    assert.equal(bridge.queueImage(multi), 'data:image/png;base64,BBBB');
    session.clearQueue();

    // An item removed while manual compaction is running must never start.
    let finish, started = 0;
    session.compact = () => new Promise(resolve => { finish = resolve; });
    session._startRun = async () => { started++; };
    const compacting = bridge.compact();
    await bridge.followUp('撤回后不执行');
    current = bridge.snapshotView().queued;
    bridge.removeQueued({ sessionId:session.sessionId, kind:'followUp', index:0, queue:current.followUp, revision:current.revision });
    finish({}); await compacting;
    assert.equal(started, 0);
    assert.equal(session.pendingMessageCount, 0);

    // Switching away and back restores the actual pending queue and revision.
    const background = bridge.compact();
    await bridge.prompt('后台消息', { images:[imageB], names:['后台.png'] }, session.sessionId);
    const originalFile = session.sessionFile;
    const queuedBackground = { ...preview, index:0, revision:bridge.snapshotView().queued.revision };
    await bridge.newSession();
    assert.notEqual(bridge.session.sessionId, session.sessionId);
    assert.throws(() => bridge.queueImage(queuedBackground), /会话已切换/);
    await bridge.openSession(originalFile);
    assert.equal(bridge.queueImage(queuedBackground), 'data:image/png;base64,BBBB');
    current = bridge.snapshotView().queued;
    assert.deepEqual(current.followUp, ['后台消息']);
    assert.deepEqual(current.followUpAttachments, [['后台.png']]);
    bridge.removeQueued({ sessionId:session.sessionId, kind:'followUp', index:0, queue:current.followUp, revision:current.revision });
    assert.deepEqual(bridge.snapshotView().queued.followUp, []);
    finish({}); await background;
    console.log('PASS queue removal, duplicates, images, session changes, stale actions and compaction');
  } finally { await bridge.dispose(); }
} finally { fixture.cleanup(); }
