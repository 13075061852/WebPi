// Real Silero inference, entirely offline. No user recordings or OS voices.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { createLiveInput } from '../src/main/live/live-input.mjs';
import { createLocalTranscriber, localVadOptions } from '../src/main/live/live-sensevoice-turn.mjs';
import { createLiveProcessor } from '../src/renderer/js/live/live-processor.mjs';

// A synthetic voiced sound with two moving formants. The changing pitch and
// vocal tract resonances exercise the model instead of a volume threshold.
function vowel(sample) {
  const time = sample / 16000;
  const phase = 2 * Math.PI * (130 * time - 2 * Math.cos(13 * time));
  const fundamental = 130 + 26 * Math.sin(13 * time);
  const shape = Math.sin(18 * time);
  let sum = 0;
  for (let harmonic = 1; harmonic <= 24; harmonic++) {
    const f = harmonic * fundamental;
    const low = .16 / (1 + ((f - 550 - 220 * shape) / 100) ** 2);
    const high = .09 / (1 + ((f - 1700 + 500 * shape) / 130) ** 2);
    sum += Math.sin(harmonic * phase) * (low + high);
  }
  return sum * (.55 + .4 * shape);
}
function packet(index) {
  const bytes = new Uint8Array(648).subarray(3, 643);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < 320; i++) view.setInt16(2 * i, Math.round(32767 * vowel(index * 320 + i)), true);
  return bytes;
}

let seed = 209;
function staticNoise() {
  const data = new DataView(new ArrayBuffer(640));
  for (let i = 0; i < 640; i += 2) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    data.setInt16(i, (seed >>> 18) - 8192, true);
  }
  return new Uint8Array(data.buffer);
}

// Repeated quiet utterances during the same call, without resetting the
// native detector between utterances. Use the shipping renderer and gate.
// Only decoding is stubbed so CI does not need the large language weights.
{
  const require = createRequire(import.meta.url);
  const { Vad } = require('sherpa-onnx-node');
  const detector = new Vad({
    sileroVad: { model: require.resolve('@ricky0123/vad-web/dist/silero_vad_v5.onnx'), ...localVadOptions },
    sampleRate: 16000, numThreads: 1, provider: 'cpu',
  }, 32);
  const turns = [];
  const speech = createLocalTranscriber({
    detector, decode: () => ({ text: '测试。' }),
    send(event) { if (event.type !== 'partial') turns.push(event.type); },
  });
  const input = createLiveInput({
    speech, localRecognition: true,
    createVad: callbacks => ({ audio() { callbacks.onProbability(.01); }, close() {} }),
    onSpeechStart() {}, onSpeechConfirmed() {}, onStandby: assert.fail,
  });
  const processor = createLiveProcessor(({ bytes }) => input.audio(bytes), true);
  const out = new Float32Array(960), samples = new Float32Array(960);
  const sound = Array.from({ length: 35 }, (_, index) => Buffer.from(packet(index)));
  let state = 8421;
  function feed(count, gain, noise) {
    for (let n = 0; n < count; n++) {
      for (let i = 0; i < 320; i++) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        const voice = gain ? gain * sound[n].readInt16LE(2 * i) / 32768 : 0;
        samples.fill(voice + noise * (state / 2147483648 - 1), 3 * i, 3 * i + 3);
      }
      processor.process(samples, out);
    }
  }
  feed(1500, 0, .0005);
  assert.deepEqual(turns, [], 'A steady background must not start local recognition');
  for (const gain of [.005, .005, .1, .005, .01, .005, .005, .01, .005, .005]) {
    feed(sound.length, gain, .0005);
    feed(115, 0, .0005);
    assert.deepEqual(turns.splice(0), ['start', 'final'], 'One endpoint per quiet utterance, even after a louder one');
  }
  input.close();
  console.log('PASS continuous local capture and native Silero on one minute of quiet speech and noise');
}

const fixture = await mkdtemp(path.join(tmpdir(), 'halo vad 离线-'));
async function stage(folder, file) {
  const target = path.join(fixture, folder, file);
  await mkdir(path.dirname(target), { recursive: true });
  await copyFile(new URL('../' + file, import.meta.url), target);
  return pathToFileURL(target).href;
}

try {
  const { createLiveVad } = await import(await stage('app.asar', 'src/main/live/live-vad.mjs'));
  const errors = [], scores = [];
  let starts = 0, confirmed = 0, gaps = 0;
  const callbacks = {
    onSpeechStart: () => starts++, onSpeechConfirmed: () => confirmed++, onError: error => errors.push(error),
    onProbability: probability => scores.push(probability), onGap: () => gaps++,
  };
  const missing = createLiveVad(callbacks);
  await assert.rejects(missing.ready);
  missing.audio(packet(0));
  missing.close();
  assert.equal(errors.length, 1, 'Missing runtime degrades once and accepts no more audio');
  errors.length = 0;

  // Reproduce the minimal unpacked runtime without access to repo node_modules.
  for (const file of [
    'src/main/live/live-vad-worker.mjs',
    'node_modules/onnxruntime-web/package.json',
    'node_modules/onnxruntime-web/dist/ort.wasm.bundle.min.mjs',
    'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm',
    'node_modules/@ricky0123/vad-web/package.json',
    'node_modules/@ricky0123/vad-web/dist/logging.js',
    'node_modules/@ricky0123/vad-web/dist/models/silero.js',
    'node_modules/@ricky0123/vad-web/dist/silero_vad_v5.onnx',
  ]) await stage('app.asar.unpacked', file);

  const cancelled = createLiveVad(callbacks);
  cancelled.close();
  await assert.rejects(cancelled.ready, /取消/);
  const silence = new Uint8Array(640);
  const vad = createLiveVad(callbacks);
  let submitted = 16; // The startup overflow retains the newest 16 packets.
  async function feed(count, create) {
    for (let i = 0; i < count; i++) {
      vad.audio(create(i));
      submitted++;
      await wait(20);
      // A slower CI worker may still be compiling WASM. Keep normal audio
      // below the queue limit and wait for inference before checking onset.
      if (submitted % 8 === 0 || i === count - 1) await expectScores(Math.floor(submitted * 320 / 512));
    }
  }
  async function expectScores(count) {
    for (let i = 0; i < 500 && scores.length < count && !errors.length; i++) await wait(10);
    assert.deepEqual(errors, []);
    assert.equal(scores.length, count, 'One score per complete 512-sample window');
  }
  try {
    for (let i = 0; i < 12; i++) vad.audio(packet(i));
    for (let i = 0; i < 100; i++) vad.audio(silence);
    const click = new Uint8Array(640);
    click[1] = 127;
    vad.audio(click);
    assert.equal(gaps, 1, 'One synchronous warning for a continuous startup overflow');
    assert.equal(scores.length, 0);
    await vad.ready;
    await expectScores(10); // Ready means model loaded, not startup queue drained.
    // Align the first vowel with a model boundary (16 pending + 16 silent packets).
    await feed(16, () => silence);
    await expectScores(20);
    assert.ok(scores.every(score => score < .35), 'Silence is reported too');
    assert.equal(starts, 0, 'Drop stale startup audio and ignore an isolated click');
    assert.equal(confirmed, 0);
    const first = packet(0), original = first.slice();
    vad.audio(first);
    submitted++;
    assert.deepEqual(first, original, 'The main call retains its PCM packet');
    await feed(2, i => packet(i + 1));
    assert.equal(starts, 0, '960 samples are less than two 512-sample windows');
    await feed(6, i => packet(i + 3));
    assert.equal(starts, 1, 'Sustained voice triggers a single onset');
    assert.equal(confirmed, 0, 'Five strong windows are only a hint');
    await feed(7, i => packet(i + 9));
    await expectScores(30);
    assert.ok(scores.slice(20).some(score => score >= .7), 'Real speech scores reach the caller');
    assert.equal(confirmed, 1, 'Sustained voice confirmed');
    await feed(20, () => silence);
    await feed(20, packet);
    assert.equal(starts, 1, 'A brief pause stays within the same utterance');
    assert.equal(confirmed, 1, 'A pause does not cause duplicate confirmations');
    await feed(40, () => silence);
    await feed(24, packet);
    assert.equal(starts, 2, 'A second speaker turn can interrupt again');
    assert.equal(confirmed, 2);
    await feed(32, () => silence);
    await feed(7, packet);
    await feed(33, () => silence);
    assert.equal(starts, 3, 'A 140 ms sound still gives an early hint');
    assert.equal(confirmed, 2, 'A short sound must not interrupt playback');
    await feed(40, staticNoise);
    assert.equal(starts, 3);
    assert.equal(confirmed, 2, 'Steady broadband noise is not voice');
    await expectScores(165);
    assert.equal(gaps, 1, 'Normal inference causes no gaps');

    // Leave one score in flight and overflow again before its reply. Only the
    // newest 16 silent packets should contribute after the model state reset.
    await feed(1, packet);
    vad.audio(packet(1));
    for (let i = 0; i < 24; i++) vad.audio(silence);
    assert.equal(gaps, 2);
    await expectScores(175);
    assert.ok(scores.slice(165).every(score => score < .35), 'No stale in-flight scores after a gap');
    assert.ok(scores.every(score => Number.isFinite(score) && score >= 0 && score <= 1));
  } finally {
    vad.close();
  }
  vad.close();
  vad.audio(packet(0));
  assert.equal(scores.length, 175);
  assert.equal(gaps, 2);
  assert.equal(starts, 3);
  assert.equal(confirmed, 2);
  assert.deepEqual(errors, []);
  console.log('PASS offline Silero V5 WASM, minimal worker files, degradation, cancellation, onset, confirmation, noise, rearming, scores and gaps');
} finally {
  await rm(fixture, { recursive: true, force: true, maxRetries: 3 });
}
