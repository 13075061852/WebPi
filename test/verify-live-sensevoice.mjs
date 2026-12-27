// Offline by default. To exercise real weights too, pass the model directory
// and the public test_wavs directory from the pinned sherpa-onnx model repo.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createLiveInput } from '../src/main/live-input.mjs';
import { createLiveVad } from '../src/main/live-vad.mjs';
import { createSenseVoice, installSenseVoice, senseVoiceReady } from '../src/main/live-sensevoice.mjs';

const require = createRequire(import.meta.url);
const sherpa = require('sherpa-onnx-node');
assert.equal(typeof sherpa.OfflineRecognizer, 'function');
assert.equal(typeof sherpa.Vad, 'function');
const platform = process.platform === 'win32' ? 'win' : process.platform;
const native = 'sherpa-onnx-' + platform + '-' + process.arch;
const { FileMatcher, getNodeModuleFileMatcher } = require('app-builder-lib/out/fileMatcher');
const { runtimeUnpackPatterns } = require('../build/prepare-package.cjs');
const root = process.cwd(), config = require('../package.json').build;
const unpack = new FileMatcher(root, root, value => value, runtimeUnpackPatterns(root)).createFilter();
const keep = getNodeModuleFileMatcher(root, root, value => value, {}, { config, debugLogger: {} }).createFilter();
const matches = (filter, file) => filter(path.resolve(file), { moduleFullFilePath: path.normalize(file), isDirectory: () => false });
assert.ok(matches(unpack, 'src/main/live-sensevoice-worker.mjs'));
for (const pkg of ['sherpa-onnx-node', native]) {
  const dir = 'node_modules/' + pkg;
  const files = await readdir(dir);
  if (pkg === native) assert.ok(files.includes('sherpa-onnx.node'));
  for (const name of files.filter(file => /\.(?:node|m?js|dll|dylib|json|so(?:\.\d+)*)$/.test(file))) {
    const file = dir + '/' + name;
    assert.ok(matches(keep, file) && matches(unpack, file), 'Missing physical recognizer runtime ' + file);
  }
}

const scratch = await mkdtemp(path.join(tmpdir(), 'halo-sensevoice-'));
try {
  assert.equal(senseVoiceReady(scratch), false);
  const unused = () => assert.fail('No callbacks may escape a failed or cancelled startup');
  const options = { modelDir: scratch, onPartial: unused, onFinal: unused, onSpeechStart: unused, onError: unused };
  const failed = createSenseVoice(options);
  await assert.rejects(failed.start(), /SenseVoiceSmall/);
  failed.close();
  const cancelled = createSenseVoice(options);
  const opening = cancelled.start();
  cancelled.close();
  await assert.rejects(opening, { name: 'AbortError' });
  cancelled.audio(new Uint8Array(640));
  assert.equal(cancelled.pending || cancelled.recovering, false);

  // Wrong-sized and wrong-digest files must never become visible to the SDK.
  for (const size of [5, 315894, 315895]) {
    let downloads = 0;
    await assert.rejects(installSenseVoice({
      modelDir: scratch,
      fetcher: async url => {
        downloads++;
        assert.match(url, /^https:\/\/huggingface\.co\/csukuangfj\/[^/]+\/resolve\/[0-9a-f]{40}\/tokens\.txt$/);
        return new Response(new Uint8Array(size));
      },
    }), /安装失败/);
    assert.equal(downloads, 1);
    assert.equal(senseVoiceReady(scratch), false);
    assert.deepEqual(await readdir(scratch), ['NOTICE.txt']);
  }
  await assert.rejects(installSenseVoice({
    modelDir: scratch, signal: AbortSignal.abort(), fetcher: unused,
  }), { name: 'AbortError' });
} finally { await rm(scratch, { recursive: true, force: true }); }

async function exercise(modelDir, wavDir) {
  const final = [], events = [], errors = [];
  let caughtUp = 0;
  const speech = createSenseVoice({
    modelDir, isPlaying: () => true, onSpeechStart: () => events.push('start'),
    onPartial: text => events.push(['partial', text]),
    onFinal: text => { final.push(text); events.push('final'); },
    onCaughtUp: () => caughtUp++, onUnconfirmed: text => errors.push(text), onError: message => errors.push(message),
  });
  const input = createLiveInput({ speech, createVad: createLiveVad,
    onSpeechStart() {}, onSpeechConfirmed() {}, onStandby() {} });
  const silence = new Uint8Array(640);
  async function until(predicate) {
    const deadline = performance.now() + 15000;
    while (!predicate()) {
      assert.deepEqual(errors, []);
      assert.ok(performance.now() < deadline, 'Timed out waiting for local ASR');
      await wait(10);
    }
  }
  try {
    const opening = speech.start();
    assert.equal(speech.start(), opening);
    await opening;
    for (let i = 0; i < 60; i++) speech.audio(silence);
    await until(() => !speech.recovering);
    assert.ok(caughtUp > 0);
    assert.deepEqual(events, [], 'Silence must not produce a command');
    for (const [lang, expected] of [
      ['zh', /时间早上.*下午/], ['en', /chieftain.*boy/i], ['yue', /表达.*意思/],
      ['ja', /中学.*学校/], ['ko', /생각.*편할/],
    ]) {
      const previous = final.length;
      const wave = await readFile(path.join(wavDir, lang + '.wav'));
      assert.equal(wave.readUInt32LE(24), 16000);
      assert.equal(wave.readUInt16LE(22), 1);
      assert.equal(wave.readUInt16LE(34), 16);
      const offset = wave.indexOf('data') + 8;
      const samples = wave.subarray(offset, offset + wave.readUInt32LE(offset - 4));
      for (let i = 0; i < samples.length; i += 640) {
        const frame = new Uint8Array(640);
        frame.set(samples.subarray(i, i + 640));
        input.audio(frame);
        // Accelerate the public fixtures without overflowing the worker.
        if (i % (640 * 8) === 0) await wait(3);
        if (i % (640 * 120) === 0) await until(() => !speech.recovering);
      }
      for (let i = 0; i < 75; i++) input.audio(silence);
      await until(() => final.length > previous && !speech.recovering);
      assert.equal(final.length, previous + 1);
      assert.match(final.at(-1), expected);
      assert.equal(events[0], 'start');
      assert.equal(events.at(-1), 'final');
      assert.ok(events.some(event => event[0] === 'partial'));
      assert.equal(speech.pending, false);
      console.log('PASS SenseVoiceSmall', lang, final.at(-1));
      events.length = 0;
    }
    assert.deepEqual(errors, []);
  } finally {
    input.close();
    speech.close();
    speech.close();
  }
}
if (process.argv[2]) await exercise(path.resolve(process.argv[2]), path.resolve(process.argv[3] || path.join(process.argv[2], 'test_wavs')));
console.log('PASS SenseVoiceSmall SDK, packaging, download integrity, cancellation and lifecycle');
