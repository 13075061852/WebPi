import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { createLiveInput } from '../src/main/live/live-input.mjs';
import { createLiveSession } from '../src/main/live/live-session.mjs';

// One synthetic 20 ms PCM16LE packet. The first sample identifies the packet.
function frame(value = 0) {
  const bytes = Buffer.alloc(640);
  for (let i = 0; i < bytes.length; i += 2) bytes.writeInt16LE(i % 4 ? -value : value, i);
  return bytes;
}
const sample = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt16(0, true);
const quiet = frame();
const repeat = (count, send) => { for (let i = 0; i < count; i++) send(); };

function fixture(unavailable = false, localRecognition = false) {
  const f = { uploads: [], local: [], starts: 0, confirmed: 0, sleeps: 0, closed: 0, detected: [] };
  f.speech = {
    pending: false,
    audio(bytes) { f.uploads.push(sample(bytes)); },
    standby() { f.sleeps++; },
  };
  f.input = createLiveInput({
    speech: f.speech,
    localRecognition,
    createVad(callbacks) {
      if (unavailable) throw Error('No local detector');
      f.vad = callbacks;
      return { audio(bytes) { f.detected.push(sample(bytes)); }, close() { f.closed++; } };
    },
    onSpeechStart() { f.starts++; },
    onSpeechConfirmed() { f.confirmed++; },
    onStandby(local) { f.local.push(local); },
  });
  return f;
}

{
  const f = fixture(false, true);
  // Quiet, nonzero audio after a long pause must reach the local detector
  // even if neither the adaptive level check nor interruption VAD wakes.
  repeat(3000, () => {
    f.vad.onProbability(.01);
    f.input.audio(frame(13));
  });
  assert.deepEqual(f.uploads, new Array(3000).fill(13));
  f.input.audio(frame(14));
  f.input.onset();
  f.vad.onGap();
  f.vad.onProbability(.9);
  f.input.audio(frame(15));
  assert.deepEqual(f.uploads.slice(3000), [14, 15], 'No pre-roll replay on overlapping wake signals');
  assert.equal(f.sleeps, 0);
  assert.deepEqual(f.local, [], 'Local ASR does not enter cloud standby');
  assert.equal(f.starts, 1, 'Barge-in detection remains active');
  repeat(60, () => f.input.audio(frame(18000), true));
  assert.equal(f.sleeps, 1, 'Drain and suspend the local engine on mute');
  assert.deepEqual(f.uploads.slice(3002), new Array(50).fill(0));
  assert.ok(f.detected.slice(3002).every(value => value === 0));
  f.input.audio(frame(-7));
  assert.equal(f.uploads.at(-1), -7, 'Resume immediately on unmute');
  f.input.close();
}

{
  const f = fixture();
  repeat(3000, () => f.input.audio(quiet));
  assert.equal(f.detected.length, 3000, 'Local VAD stays active throughout a minute of silence');
  assert.deepEqual(f.local, [true]);
  assert.equal(f.sleeps, 1);
  assert.deepEqual(f.uploads, []);
  const fan = frame(16);
  repeat(500, () => { f.vad.onProbability(.01); f.input.audio(fan); });
  f.input.audio(frame(5000));
  f.input.audio(quiet);
  assert.deepEqual(f.uploads, [], 'A steady fan and one isolated click do not open the gate');

  // Simulate a delayed VAD event. The capture buffer may already be reused.
  for (let i = 1; i <= 40; i++) {
    f.vad.onProbability(.01);
    const bytes = frame(i);
    f.input.audio(bytes);
    bytes.fill(0);
  }
  const history = Array.from({ length: 32 }, (_, i) => i + 9);
  f.vad.onProbability(.15);
  assert.deepEqual(f.uploads, history, 'A soft word releases exactly 640 ms in order');
  assert.equal(f.starts, 0, 'An upload hint is not an interruption');
  f.vad.onSpeechStart();
  f.vad.onSpeechConfirmed();
  assert.equal(f.starts, 1);
  assert.equal(f.confirmed, 1);
  assert.deepEqual(f.uploads, history, 'An onset cannot replay the same audio');
  repeat(50, () => f.input.audio(quiet));
  assert.equal(f.uploads.length, 82);
  assert.deepEqual(f.local, [true, false]);
  f.input.audio(quiet);
  assert.equal(f.uploads.length, 82, 'Tail is one second');
  assert.deepEqual(f.local, [true, false, true]);
  f.input.close();
}

{
  const f = fixture();
  f.vad.onProbability(0);
  f.input.audio(frame(120));
  assert.deepEqual(f.uploads, []);
  f.input.audio(frame(130));
  assert.deepEqual(f.uploads, [120, 130], 'Two rising frames wake without waiting for the worker');
  f.speech.pending = true;
  repeat(75, () => f.input.audio(quiet));
  assert.equal(f.uploads.length, 77, 'Keep feeding ASR until it finalizes the sentence');
  f.speech.pending = false;
  f.input.audio(quiet);
  assert.equal(f.local.at(-1), true);
  f.input.close();
}

{
  // A late ASR partial can arrive after the tail expired but before local
  // VAD has scored the next word. Never send a new frame ahead of pre-roll.
  const f = fixture();
  f.input.onset();
  repeat(50, () => f.input.audio(quiet));
  f.vad.onProbability(.01);
  f.input.audio(frame(1));
  f.input.audio(frame(2));
  f.speech.pending = true;
  f.input.audio(frame(3));
  f.vad.onProbability(.15);
  f.input.audio(frame(4));
  assert.deepEqual(f.uploads.slice(50), [1, 2, 3, 4]);
  f.input.close();
}

{
  // Both microphone mute and voice preview set the same transport flag.
  const f = fixture();
  f.vad.onProbability(0);
  f.input.audio(frame(8));
  f.input.audio(frame(19000), true);
  f.input.onset();
  f.vad.onProbability(.99);
  f.vad.onSpeechConfirmed();
  assert.deepEqual(f.uploads, []);
  assert.equal(f.starts + f.confirmed, 0);
  f.input.audio(frame(9));
  f.input.onset();
  assert.deepEqual(f.uploads, [9], 'Mute discards pre-mute history and preview audio');
  f.speech.pending = true;
  const preview = frame(21000);
  repeat(100, () => f.input.audio(preview, true));
  assert.ok(f.detected.slice(3).every(value => !value));
  assert.ok(f.uploads.slice(1).every(value => !value), 'Only silence may drain an active tail');
  assert.ok(f.uploads.length <= 51);
  assert.equal(f.local.at(-1), true);
  f.input.close();
}

for (const failure of ['loading', 'unavailable', 'stalled', 'gap', 'error']) {
  const f = fixture(failure === 'unavailable');
  if (failure === 'stalled') f.vad.onProbability(0);
  repeat(100, () => f.input.audio(quiet));
  assert.equal(f.uploads.length, 0);
  const notified = failure === 'gap' || failure === 'error';
  if (notified) f.vad.onProbability(0);
  f.input.audio(frame(-1));
  if (notified) {
    assert.equal(f.uploads.length, 0);
    if (failure === 'gap') f.vad.onGap();
    else f.vad.onError(Error('worker stopped'));
  }
  assert.equal(f.uploads.at(-1), -1, 'Preserve quiet speech during VAD ' + failure);
  f.input.close();
  assert.equal(f.closed, failure === 'unavailable' ? 0 : 1);
}

{
  const events = [], uploaded = [], spoken = [], questions = [];
  const callId = 'call', sessionId = 'session';
  let speech, detector, speechClosed = false, detectorClosed = false;
  const live = createLiveSession({
    bridge: {
      session: { sessionId, isStreaming: true, messages: [], model: { provider: 'fixture', id: 'offline' } },
      assertCurrentSession(id) { assert.equal(id, sessionId); },
      abort() { assert.fail('Speech must not cancel the project'); },
    },
    settings: { credentials: async () => ({}) }, turnDelayMs: 0, notify: event => events.push(event),
    createVad(callbacks) {
      detector = callbacks;
      return { audio() {}, close() { detectorClosed = true; } };
    },
    createSpeech(callbacks) {
      speech = callbacks;
      return {
        pending: false, async start() {}, standby() {}, close() { speechClosed = true; },
        audio(bytes) { uploaded.push(sample(bytes)); },
        async speak(text, { signal, onAudio }) {
          spoken.push({ text, signal, onAudio });
          onAudio(new Uint8Array(96000));
        },
      };
    },
    async decide({ text }) {
      questions.push(text);
      return { action: 'reply', reply: '我在听，你可以随时补充。' };
    },
  });
  try {
    await live.start({ callId, sessionId });
    live.audio('old', frame(9000));
    live.audio(callId, new Uint8Array(42));
    live.audio(callId, frame(9000), 'true');
    repeat(100, () => live.audio(callId, quiet));
    live.audio(callId, frame(9000), true);
    live.interrupt(callId);
    detector.onSpeechStart();
    assert.deepEqual(uploaded, []);
    detector.onProbability(.01);
    live.audio(callId, frame(7));
    live.interrupt(callId);
    assert.deepEqual(uploaded, [7]);
    speech.onFinal('能听见我吗');
    await flush();
    const first = spoken[0];
    repeat(100, () => live.audio(callId, quiet));
    assert.deepEqual(events.filter(e => e.type === 'standby').map(e => e.local), [true, false, true]);
    const before = uploaded.length;
    detector.onProbability(.15);
    detector.onSpeechStart();
    assert.equal(uploaded.length, before + 6, 'Wake during playback trims only leading zeros to 120 ms');
    assert.equal(first.signal.aborted, false);
    speech.onPartial('等一下');
    assert.equal(first.signal.aborted, false, 'A provisional fragment alone cannot cut playback');
    detector.onSpeechConfirmed();
    assert.equal(first.signal.aborted, true);
    assert.deepEqual(events.slice(-2).map(e => e.type), ['clear', 'partial']);
    first.onAudio(new Uint8Array(960));
    assert.equal(events.at(-1).type, 'partial', 'Discard late audio after barge-in');
    speech.onFinal('等一下，我想补充');
    await flush();
    assert.deepEqual(questions, ['能听见我吗', '等一下，我想补充']);
    live.stop(callId);
    assert.ok(speechClosed && detectorClosed && spoken[1].signal.aborted);
    const mark = [uploaded.length, events.length];
    live.audio(callId, frame(9000));
    live.interrupt(callId);
    detector.onProbability(1);
    detector.onSpeechStart();
    detector.onSpeechConfirmed();
    speech.onFinal('迟到的命令');
    await flush();
    assert.deepEqual([uploaded.length, events.length], mark);
    assert.equal(questions.length, 2);
    assert.equal(events.at(-1).type, 'closed');
  } finally { live.stop(); }
}
console.log('PASS local microphone gate, pre-roll, tail, mute and preview, VAD fallback, barge-in and hang-up');
