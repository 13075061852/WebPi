import assert from 'node:assert/strict';
import { createLocalTranscriber } from '../src/main/live/live-sensevoice-turn.mjs';

// Drive the actual frame, pre-roll and endpoint code with a scripted Silero
// clock. As in the SDK, a segment's start is relative to the last reset,
// and its samples exclude the trailing pause.
function fixture() {
  let elapsed = 0, onset, pending;
  const events = [], reads = [], peaks = [];
  const detector = {
    acceptWaveform(frame) {
      assert.ok(frame instanceof Float32Array);
      assert.equal(frame.length, 320);
      peaks.push(Math.max(...frame.map(Math.abs)));
      elapsed += frame.length;
    },
    isEmpty: () => !pending,
    isDetected: () => onset !== undefined,
    front: () => pending,
    pop() { pending = undefined; },
    reset() { elapsed = 0; onset = pending = undefined; },
  };
  const transcriber = createLocalTranscriber({
    detector,
    decode(samples, language) {
      // The recognizer's input is a view into a reusable history buffer.
      reads.push({ samples: samples.slice(), language });
      return f.result;
    },
    send(event) { events.push(event); },
  });
  function feed(ms, level = 0) {
    // Test little-endian signed PCM and a nonzero byte offset.
    const bytes = Buffer.alloc(648, 0xff).subarray(8);
    for (let i = 0; i < bytes.length; i += 2) bytes.writeInt16LE(typeof level === 'function' ? level() : level, i);
    for (let i = 0; i < ms; i += 20) transcriber.audio(bytes, false, f.language);
  }
  const f = {
    events, reads, feed, peaks, language: 'auto', result: { text: '听得到。' },
    start(ms, level) {
      onset = elapsed;
      feed(ms, level);
    },
    end(background = 0) {
      const segment = { start: onset, samples: new Float32Array(elapsed - onset) };
      onset = undefined;
      feed(440, background);
      pending = segment;
      feed(20, background);
      assert.equal(pending, undefined);
    },
    standby: transcriber.standby,
    types: () => events.map(e => e.type).filter(type => type !== 'partial'),
    lastAudio: () => reads.at(-1).samples,
  };
  return f;
}

{
  const f = fixture();
  f.start(600, 120);
  const gain = f.peaks.at(-1) / (120 / 32768);
  assert.ok(gain > 1 && gain <= 24, 'Quiet input receives bounded VAD gain');
  f.feed(400, 12);
  assert.ok(f.peaks.at(-1) <= gain * 12 / 32768 + 1e-8, 'Do not amplify a pause as the voice fades');
  f.feed(20, -32768);
  assert.equal(f.peaks.at(-1), 1, 'A loud packet after quiet speech cannot clip');
  // Simulate a detector that never emits its segment.
  f.feed(2000);
  assert.deepEqual(f.types(), ['start', 'final']);
  assert.equal(f.lastAudio()[0], 120 / 32768, 'Detection gain must not change the retained clip');
  f.start(500, 150);
  f.end();
  assert.deepEqual(f.types(), ['start', 'final', 'start', 'final']);
}

{
  const f = fixture();
  f.start(800, 26000);
  f.end();
  f.start(400, 60);
  assert.ok(f.peaks.at(-1) > 60 / 32768, 'Loud speech cannot mask a quiet follow-up');
  f.end();
  assert.deepEqual(f.types(), ['start', 'final', 'start', 'final']);
}

{
  const f = fixture();
  f.feed(120);
  f.feed(20, -1);
  f.start(400, 4096);
  f.end();
  const first = f.lastAudio();
  assert.equal(first[0], -1 / 32768, 'Trim digital padding, never the quietest nonzero sample');
  f.standby();
  f.feed(20, -1);
  f.start(400, 4096);
  f.end();
  assert.deepEqual(f.lastAudio(), first, 'Standby padding must not shift recognition windows');
  assert.equal(first.at(-1), 0, 'Keep the trailing silence for endpointing');
}

{
  const f = fixture();
  f.feed(3200);
  assert.deepEqual(f.events, []);
  assert.equal(f.reads.length, 0, 'Silence needs no decode');
  f.feed(20, -2048);
  f.feed(640, 100);
  f.result = { text: '停。' };
  f.start(180, 8192);
  f.end();
  assert.deepEqual(f.types(), ['start', 'final'], 'Clean short speech finishes at the endpoint');
  assert.equal(f.events.at(-1).text, '停。');
  const first = f.lastAudio();
  assert.ok(first.includes(-2048 / 32768), 'Preserve a quiet syllable before a delayed onset');
  assert.equal(first.indexOf(8192 / 32768) - first.indexOf(-2048 / 32768), 660 * 16);
  f.result = { text: '下一句。' };
  f.start(400, 4096);
  f.end();
  assert.deepEqual(f.types(), ['start', 'final', 'start', 'final']);
  assert.ok(f.lastAudio().includes(4096 / 32768));
  assert.ok(!f.lastAudio().includes(8192 / 32768), 'Do not replay the previous command');
}

{
  const f = fixture();
  // Stationary uncorrelated noise is expendable only before the first
  // change of level. Retain the quiet, correlated opening of a long phrase.
  let seed = 42;
  f.feed(500, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed < 0x80000000 ? 300 : -300;
  });
  f.feed(400, -330);
  f.start(1300, 5000);
  f.end();
  const sample = f.lastAudio();
  assert.ok(sample.indexOf(-330 / 32768) >= 120 * 16);
  assert.ok(sample.indexOf(-330 / 32768) < 500 * 16);
  assert.equal(sample.indexOf(5000 / 32768) - sample.indexOf(-330 / 32768), 400 * 16);
  assert.equal(f.events.at(-1).attempts, 1);
  assert.equal(f.events.at(-1).type, 'final');
}

{
  const f = fixture();
  f.feed(640);
  f.start(560, 900);
  f.end(650);
  f.feed(60, 650);
  assert.deepEqual(f.types(), ['start'], 'A low-contrast pause allows a continuation');
  f.start(460, 1100);
  f.end(650);
  f.feed(600, 650);
  assert.deepEqual(f.types(), ['start', 'final'], 'A continuation belongs to the same turn');
  const samples = f.lastAudio();
  assert.ok(samples.includes(900 / 32768) && samples.includes(1100 / 32768));
  assert.ok(samples.indexOf(900 / 32768) < samples.indexOf(1100 / 32768));
}

{
  const f = fixture();
  f.start(600, 1100);
  f.end(750);
  assert.deepEqual(f.types(), ['start']);
  f.feed(20, -1800);
  f.feed(460);
  assert.deepEqual(f.types(), ['start', 'final']);
  assert.ok(!f.lastAudio().includes(-1800 / 32768), 'Late pre-roll stays out of a finished sentence');
  f.start(400, 8000);
  f.end();
  assert.deepEqual(f.types(), ['start', 'final', 'start', 'final']);
  assert.ok(f.lastAudio().includes(-1800 / 32768), 'Keep frames heard while waiting for a continuation');
  assert.ok(!f.lastAudio().includes(1100 / 32768));
}

{
  const f = fixture();
  f.language = 'zh';
  f.start(660, 6000);
  assert.ok(f.events.some(e => e.type === 'partial'));
  f.language = 'auto';
  f.result = { text: '。' };
  f.end();
  assert.ok(f.reads.some(r => r.language === 'zh'), 'Keep the onset preference throughout a retry');
  const mark = f.reads.length;
  f.result = { text: '第二句。' };
  f.start(660, 6000);
  f.language = 'zh';
  f.result = { text: '。' };
  f.end();
  const next = f.reads.slice(mark);
  assert.ok(next.length > 0 && next.every(r => r.language === 'auto'),
    'Adopt the new preference on the next onset and clear the preceding Chinese hint');
}

{
  const f = fixture();
  f.feed(320, -3100);
  f.standby();
  f.standby();
  assert.deepEqual(f.events, []);
  f.start(680, 6000);
  f.standby();
  f.standby();
  assert.deepEqual(f.types(), ['start', 'final'], 'Repeated standby drains active speech only once');
  assert.ok(!f.lastAudio().includes(-3100 / 32768), 'Standby clears stale pre-roll');
  f.result = { text: '打开设置。', event: '<|BGM|>' };
  const mark = f.events.length;
  f.start(700, 2500);
  f.end();
  f.standby();
  assert.ok(!f.lastAudio().includes(6000 / 32768));
  assert.deepEqual(f.types().slice(2), ['start', 'unconfirmed']);
  assert.ok(!f.events.slice(mark).some(e => e.text), 'Reject non-speech without leaking an earlier caption');
  f.result = { text: '继续。' };
  f.start(600, 5000);
  f.result = { text: '继续。', lang: '<|nospeech|>' };
  f.end();
  assert.equal(f.events.at(-1).type, 'unconfirmed', 'A provisional caption cannot override a no-speech endpoint');
  assert.equal(f.events.filter(e => e.type === 'final').length, 1);
}

console.log('PASS SenseVoice PCM, pre-roll, endpoint pauses, turn isolation, language, standby and non-speech');
