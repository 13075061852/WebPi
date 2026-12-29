// Offline by default. To exercise real weights too, pass the model directory
// and the public test_wavs directory from the pinned sherpa-onnx model repo.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createLiveInput } from '../src/main/live/live-input.mjs';
import { createLiveVad } from '../src/main/live/live-vad.mjs';
import { createSenseVoice, installSenseVoice, senseVoiceReady } from '../src/main/live/live-sensevoice.mjs';
import { resolveUtterance } from '../src/main/live/live-sensevoice-turn.mjs';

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
assert.ok(matches(unpack, 'src/main/live/live-sensevoice-worker.mjs'));
assert.ok(matches(unpack, 'src/main/live/live-sensevoice-turn.mjs'));
for (const pkg of ['sherpa-onnx-node', native]) {
  const dir = 'node_modules/' + pkg;
  const files = await readdir(dir);
  if (pkg === native) assert.ok(files.includes('sherpa-onnx.node'));
  for (const name of files.filter(file => /\.(?:node|m?js|dll|dylib|json|so(?:\.\d+)*)$/.test(file))) {
    const file = dir + '/' + name;
    assert.ok(matches(keep, file) && matches(unpack, file), 'Missing physical recognizer runtime ' + file);
  }
}

// No downloaded model is needed to exercise the exact same decision policy
// used by the native worker, including the no-command cases.
function resolveClip(readings, { partial = '打开设置。', end = 17000, weak = false, language = 'zh',
  previous, length = 24000, voiceEnd = 16000 } = {}) {
  const snapshots = [previous, partial].filter(Boolean).map(text => ({ text, end }));
  const reads = [];
  const samples = new Float32Array(length);
  const result = resolveUtterance({ samples, snapshots, voiceEnd, language, weak, decode(clip, hint) {
    assert.equal(clip.buffer, samples.buffer);
    assert.equal(clip.byteOffset, 0, 'Retries must keep the entire onset');
    assert.ok(clip.length >= voiceEnd, 'No speech may be cut to force agreement with an earlier command');
    assert.equal(hint, language);
    const reading = readings[reads.length];
    reads.push(clip.length);
    assert.ok(reading !== undefined, 'Unexpected decoding pass');
    return typeof reading === 'string' ? { text: reading } : reading;
  } });
  assert.equal(reads.length, result.attempts);
  assert.equal(new Set(reads).size, reads.length, 'Identical PCM cannot confirm itself');
  assert.ok(reads.length <= 3);
  return result;
}

assert.equal(resolveClip(['<|zh|>打开设置！']).text, '打开设置！');
assert.equal(resolveClip(['停。'], { partial: '' }).text, '停。');
assert.equal(resolveClip(['我主要是想测试一下现在的语音识别。'], {
  partial: '那主要是测他的测了他的这个语音识别和这个。',
}).text, '我主要是想测试一下现在的语音识别。', 'Normal revisions of a long caption need no extra vote');
assert.equal(resolveClip(['帮我检查现在的语音识别。', '帮我检查现在的语音识别。'], {
  partial: '那帮我检查一下现在的语音识别。', weak: true,
}).text, '帮我检查现在的语音识别。', 'A noisy, longer provisional caption cannot veto matching full passes');
assert.equal(resolveClip(['改为15分钟。'], { partial: '改为50分钟。' }).reason, 'quantity');
assert.equal(resolveClip(['这次直接运行测试。'], {
  partial: '这次不要运行测试。',
}).reason, 'negation', 'Retain a prohibition in the middle of a sentence');
assert.equal(resolveClip(['Switch to English.'], { partial: 'Switch to English' }).text, 'Switch to English.');
assert.equal(resolveClip(['。', '打开设置', '打开设置。']).text, '打开设置。');
assert.equal(resolveClip(['.', '打开设置。', '打开设计。']).text, '');
assert.equal(resolveClip(['。', '打开设计', '打开设计']).text, '', 'Two retries cannot replace a contradictory caption');
assert.equal(resolveClip(['。', '删除文件', '删除文件'], { partial: '不要删除文件' }).text, '');
assert.equal(resolveClip(['设置。', '设置。', '设置。']).text, '', 'Do not act on a collapsed suffix');
assert.equal(resolveClip(['赛임마.', '在吗？', '在吗？'], { partial: '在吗' }).text, '在吗？');
assert.equal(resolveClip(['继续', '继续', '继续'], { partial: '不要继续', previous: '不要继续' }).text, '');
assert.equal(resolveClip(['也删除原来的文件。'], {
  previous: '别删除原来的文。', partial: '也删除原来的文件。',
}).reason, 'negation', 'The final two matching transcripts must not erase an earlier prohibition');
assert.equal(resolveClip(['别删除原来的文件。', '别删除原来的文件！'], {
  previous: '别删除原来的文。', partial: '也删除原来的文件。', weak: true,
}).text, '别删除原来的文件。', 'Confirm a complete negative when two full passes restore the opening');
assert.equal(resolveClip(['Close the window.'], {
  previous: 'Do not close', partial: 'Close the window.', language: 'auto',
}).text, '');
assert.equal(resolveClip(['先不要删除。'], { partial: '先不要删除' }).text, '先不要删除。');
assert.equal(resolveClip(['换个文件。'], { partial: '换个文件', previous: '别的' }).text, '换个文件。');
assert.equal(resolveClip(['。', '请检查项目', '请检查项目。'], { partial: '请检查', end: 9500 }).text, '请检查项目。');
assert.equal(resolveClip(['。'], { partial: '', weak: true }).text, '');
assert.equal(resolveClip(['。'], { voiceEnd: 23900 }).text, '', 'A forced endpoint has no safe trailing silence');
assert.equal(resolveClip(['。'], { length: 16000 * 15 }).text, '', 'Bound retries on long utterances');
assert.equal(resolveClip(['。', '。', '。'], { previous: '打开设置' }).text, '', 'Repeated captions alone never confirm');
for (const rejected of [{ lang: '<|nospeech|>' }, { event: '<|BGM|>' }]) {
  assert.equal(resolveClip([{ ...rejected, text: '打开设置。' }]).text, '');
  assert.equal(resolveClip(['。', { ...rejected, text: '打开设置。' }]).text, '');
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
  const input = createLiveInput({ speech, createVad: createLiveVad, localRecognition: true,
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
