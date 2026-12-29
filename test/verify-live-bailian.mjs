import assert from 'node:assert/strict';
import { recognitionSpec, synthesisSpec, voiceParameters } from '../src/main/live/live-bailian.mjs';
import { liveDefaults, switchSynthesis, voicesFor } from '../src/shared/live-voices.mjs';

const input = { format: 'pcm', sample_rate: 16000, heartbeat: true, max_sentence_silence: 450 };
const output = { text_type: 'PlainText', format: 'pcm', sample_rate: 24000 };
assert.deepEqual(recognitionSpec(), recognitionSpec('fun'));
assert.deepEqual(synthesisSpec(), synthesisSpec('cosy'));
for (const [asr, model, extra] of [
  ['fun', 'fun-asr-realtime', {}],
  ['paraformer', 'paraformer-realtime-v2', { semantic_punctuation_enabled: false }],
  ['qwen', 'qwen-audio-3.1-asr-flash-streaming', { keep_dialect: true }],
]) {
  assert.deepEqual(recognitionSpec(asr), {
    task_group: 'audio', task: 'asr', function: 'recognition', model, parameters: { ...input, ...extra },
  });
}
for (const [tts, model] of [['cosy', 'cosyvoice-v3-flash'], ['qwen', 'qwen-audio-3.1-tts-flash']]) {
  assert.deepEqual(synthesisSpec(tts), {
    task_group: 'audio', task: 'tts', function: 'SpeechSynthesizer', model, parameters: output,
  });
  const profile = switchSynthesis(liveDefaults, tts);
  for (const { id, languages } of voicesFor(profile)) {
    for (const language of languages) {
      const values = { ...profile, language, voices: { ...profile.voices, [language]: id } };
      assert.equal(voiceParameters(values).word_timestamp_enabled, undefined, 'Preview keeps the audio-only protocol');
      const supported = !id.startsWith('loong');
      assert.equal(voiceParameters(values, true).word_timestamp_enabled, supported ? true : undefined, id);
    }
  }
  for (const [language, hint] of [['zh'], ['en'], ['yue', 'zh-yue'], ['ja', 'ja'], ['ko', 'ko']]) {
    const values = Object.freeze({ ...profile, language, rate: .5, volume: 100 });
    const voice = values.voices[language];
    assert.ok(voice);
    assert.deepEqual(voiceParameters(values), { ...output, voice, rate: .5, volume: 100,
      ...(tts === 'qwen' && hint ? { language_hints: [hint] } : {}) });
  }
  const muted = voiceParameters({ ...profile, rate: 2, volume: 0 });
  assert.equal(muted.volume, 0);
  assert.equal(muted.rate, 2);
  for (const invalid of [{ rate: 2.01 }, { volume: 100.1 }, { language: 'xx' },
    { voices: { ...profile.voices, zh: 'invalid-voice' } }]) {
    assert.throws(() => voiceParameters({ ...profile, ...invalid }), /无效/);
  }
}
for (const key of [null, '', 'constructor', '__proto__', 'unknown', ['qwen']]) {
  assert.throws(() => recognitionSpec(key), /不支持/);
  assert.throws(() => synthesisSpec(key), /不支持/);
}
const qwen = switchSynthesis(liveDefaults, 'qwen');
const cosy = switchSynthesis(liveDefaults, 'cosy');
assert.throws(() => voiceParameters({ ...qwen, voices: cosy.voices }), /无效/);
for (const tts of ['minimax', 'doubao', 'doubao3']) {
  assert.throws(() => voiceParameters(switchSynthesis(liveDefaults, tts)), /不支持/);
}
assert.throws(() => recognitionSpec('sensevoice'), /不支持/);
assert.deepEqual(voiceParameters({ ...cosy, asr: 'sensevoice' }), voiceParameters(cosy),
  'A local recognizer must not affect Bailian synthesis');
const cantonese = { ...qwen, language: 'yue' };
for (const yue of ['longanhuan_v3.1', 'longanlingxin_v3.1', 'longanfengyue_v3.1', 'xunanchuan_v3.1']) {
  assert.equal(voiceParameters({ ...cantonese, voices: { ...qwen.voices, yue } }).voice, yue);
}
const first = voiceParameters(cantonese);
first.language_hints[0] = 'en';
assert.deepEqual(voiceParameters(cantonese).language_hints, ['zh-yue'], 'Per-task parameters must not leak');
console.log('PASS Bailian streaming ASR/TTS specs, language hints, voice isolation and parameter validation');
