import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { createCaptionTiming } from '../src/main/live/live-caption-timing.mjs';
import { createLiveSession } from '../src/main/live/live-session.mjs';
import { createLiveSpeech } from '../src/main/live/live-speech.mjs';
import { createCaptionPlayback } from '../src/renderer/js/live/live-caption-playback.mjs';
import { createLiveProcessor } from '../src/renderer/js/live/live-processor.mjs';
import { liveDefaults, switchSynthesis } from '../src/shared/live-voices.mjs';
import { Socket } from './helpers/live-socket.mjs';

// Exercise the full Doubao 3 flow from a streamed model reply through a
// fixture socket and the actual 48 kHz playback engine. No wall-clock timer.
{
  const shown = [], events = [];
  const cues = createCaptionPlayback((type, text) => shown.push([type, text]));
  const processor = createLiveProcessor(frame => cues.playback(frame.playedBytes));
  const block = new Float32Array(960);
  function advance(ms) {
    for (let i = 0; i < ms; i += 20) processor.process(undefined, block);
  }
  const preferences = { ...switchSynthesis(liveDefaults, 'doubao3'), asr: 'sensevoice' };
  let socket, mic;
  const live = createLiveSession({
    bridge: { session: { sessionId: 's', model: { id: 'model' } }, assertCurrentSession() {} },
    settings: { preferences: () => preferences, credentials: () => ({ apiKey: 'offline' }) },
    turnDelayMs: 0, createVad: () => ({ close() {} }),
    createSpeech(opts) {
      return createLiveSpeech({ ...opts, createSocket: assert.fail, createProviderSocket: () => socket = new Socket(),
        localRecognizer(callbacks) { mic = callbacks; return { async start() {}, close() {} }; } });
    },
    async decide({ onText }) {
      onText('你好，星环。');
      return { action: 'reply', reply: '你好，星环。' };
    },
    notify(event) {
      events.push(event);
      if (event.type === 'clear') {
        cues.clear(event.keepCaption);
        processor.clear();
      } else {
        cues.accept(event);
        if (event.type === 'audio') assert.ok(processor.play(event.bytes));
      }
    },
  });
  const send = data => socket.emit('message', Buffer.from(JSON.stringify(data)), false);
  try {
    await live.start({ sessionId: 's', callId: 'voice' });
    mic.onFinal('打个招呼');
    await flush();
    socket.open();
    assert.equal(socket.sent[0].enable_subtitle, true);
    send({ event: 'ready' });
    assert.deepEqual(socket.sent.slice(1), [{ event: 'text', content: '你好，星环。' }, { event: 'close' }]);
    send({ event: 'audio', audio: Buffer.alloc(48000, 1).toString('base64') });
    send({ event: 'alignment', text: '你好，星环。', words: [
      { word: '你', startTime: .1, endTime: .21 },
      { word: '好', startTime: .25, endTime: .3 },
      { word: '星环', startTime: .75, endTime: .95 },
    ] });
    send({ event: 'final', is_final: true, reason: 'TTS_STREAM_FINAL_REASON_CLOSED' });
    await flush();
    const audio = events.find(e => e.type === 'audio');
    assert.equal(audio.sentenceEnd, 6);
    assert.equal(events.at(-1).type, 'audio-end');
    assert.ok(events.filter(e => ['output-partial', 'output', 'alignment', 'audio-end'].includes(e.type))
      .every(e => e.speechId === audio.speechId));
    assert.deepEqual(shown, []);
    advance(120); // Includes the PCM engine's 40 ms jitter buffer.
    assert.deepEqual(shown, []);
    advance(40);
    assert.deepEqual(shown.at(-1), ['output-partial', '你']);
    advance(160);
    assert.deepEqual(shown.at(-1), ['output-partial', '你好，']);
    advance(440);
    assert.equal(shown.length, 2, 'Honor a pause in the spoken audio');
    advance(60);
    assert.deepEqual(shown.at(-1), ['output-partial', '你好，星环。']);
    advance(220);
    assert.deepEqual(shown.at(-1), ['output', '你好，星环。']);
    assert.equal(cues.pending(), false);
  } finally { live.stop(); }
}

// Matching works against the text already handed to TTS, with punctuation,
// repeated words, and full-width characters. Never display server text.
{
  let source = '好，好。';
  const timings = [];
  const track = createCaptionTiming(() => source, next => timings.push(...next));
  const first = { text: '好，好' };
  assert.deepEqual(track.packet(first), { sentenceStart: 0, sentenceEnd: 4, spokenLength: 4 });
  assert.deepEqual(track.packet(first), { spokenLength: 4 });
  track.alignment([null, { word: 'secret', startTime: 0, endTime: 1 },
    { word: '好', startTime: 0, endTime: .2 }, { word: '好', startTime: .4, endTime: .6 }]);
  source += 'Ｐi。';
  assert.deepEqual(track.packet({ text: 'pi' }), { sentenceStart: 4, sentenceEnd: 7, spokenLength: 7 });
  track.alignment([{ word: 'pi', startTime: .1, endTime: .2 }, { word: 'PI', startTime: 1, endTime: 1.5 }]);
  assert.deepEqual(timings, [
    { from: 0, until: 2, start: 0, end: 9600 }, { from: 2, until: 4, start: 19200, end: 28800 },
    { from: 4, until: 7, start: 48000, end: 72000 },
  ]);
}

const shown = [];
const cues = createCaptionPlayback((type, text) => shown.push([type, text]));
const output = (speechId, text, rate = 1) => cues.accept({ type: 'output', speechId, text, spokenText: text, rate });
const audio = (speechId, bytes, sentenceEnd) => cues.accept({ type: 'audio', speechId, bytes: new Uint8Array(bytes), sentenceEnd });
const finish = speechId => cues.accept({ type: 'audio-end', speechId });
const current = () => shown.at(-1)?.[1];
// Untimed fallback uses actual sentence durations. Queued announcements
// have separate clocks and wait for previous speech and any menu samples.
audio(undefined, 12000);
output(1, '甲乙丙丁戊己');
audio(1, 48000, 4);
audio(1, 96000, 6);
finish(1);
output(2, 'Next word');
audio(2, 48000);
finish(2);
cues.playback(12000);
assert.deepEqual(shown, []);
cues.playback(26000);
assert.equal(current(), '甲乙');
cues.playback(59000);
assert.equal(current(), '甲乙丙丁');
cues.playback(74000);
assert.equal(current(), '甲乙丙丁戊');
cues.playback(156000);
assert.deepEqual(shown.at(-1), ['output', '甲乙丙丁戊己']);
cues.playback(160000);
assert.equal(current().trim(), 'Next');
cues.playback(204000);
assert.deepEqual(shown.at(-1), ['output', 'Next word']);

// Partial PCM, delayed word timings, changing speed and interruptions.
for (const rate of [.5, 2]) {
  cues.clear(false);
  output(3, '甲乙丙丁', rate);
  audio(3, 12000);
  cues.playback(11000);
  assert.equal(current(), rate === .5 ? '甲' : '甲乙丙');
  const before = shown.length;
  cues.accept({ type: 'alignment', speechId: 3, timings: [{ start: 22000, end: 25000, from: 0, until: 1 }] });
  cues.playback(11000);
  assert.equal(shown.length, before, 'A late timestamp cannot erase already spoken words');
  cues.clear(false);
  finish(3);
  cues.playback(100000);
  assert.equal(shown.length, before, 'Interruptions freeze the last spoken prefix');
}
cues.clear(false);
output(4, '完整的文字');
audio(4, 48000);
cues.playback(12000);
cues.clear(true);
assert.deepEqual(shown.at(-1), ['output', '完整的文字'], 'Muting output keeps readable text');
output(5, '无音频回复');
cues.accept({ type: 'warning', speechId: 5 });
assert.deepEqual(shown.at(-1), ['output', '无音频回复']);
assert.ok(!cues.pending());
cues.clear(false);
cues.accept({ type: 'output-partial', speechId: 6, spokenText: '未确认', text: '未确认' });
cues.accept({ type: 'answered', speechId: 6 });
assert.ok(!cues.pending(), 'A quiet action with no spoken text leaves no queued caption');
output(7, '看12页');
audio(7, 48000);
cues.accept({ type: 'alignment', speechId: 7, timings: [
  { from: 0, until: 1, start: 0, end: 5000 }, { from: 3, until: 4, start: 42000, end: 47000 },
] });
finish(7);
cues.accept({ type: 'output', speechId: 8, text: '只显示文字的任务结果' });
cues.playback(15000);
assert.equal(current(), '看1');
cues.playback(35000);
assert.equal(current(), '看12');
cues.playback(48000);
assert.deepEqual(shown.slice(-2), [['output', '看12页'], ['output', '只显示文字的任务结果']]);
console.log('PASS end-to-end offline voice timing, PCM progress, sentence fallback, queuing, mute and interruption');
