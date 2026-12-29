import assert from 'node:assert/strict';
import https from 'node:https';
import { PassThrough } from 'node:stream';
import { mock } from 'node:test';
import { createDoubao3 } from '../src/main/live/live-doubao3.mjs';
import { createLiveSpeech, previewLiveVoice } from '../src/main/live/live-speech.mjs';
import { liveDefaults, liveLanguages, switchSynthesis } from '../src/shared/live-voices.mjs';
import { Socket } from './helpers/live-socket.mjs';

const apiKey = 'offline-doubao3-secret';
const preferences = switchSynthesis(liveDefaults, 'doubao3');
const abortError = { name: 'AbortError' };
const audio = [];
let socket;
function connect(url, options) {
  socket = Object.assign(new Socket(), { url, options });
  return socket;
}
const service = createDoubao3({ apiKey, createSocket: connect });
const onAudio = bytes => audio.push(bytes);
const open = (signal = undefined) => service.openStream({ signal, preferences, onAudio });
const reply = (body, target = socket) => target.emit('message', Buffer.from(JSON.stringify(body)), false);
const ready = () => reply({ event: 'ready', session_id: 'remote' });
const play = (bytes, target = socket) => reply({ event: 'audio', audio: Buffer.from(bytes).toString('base64') }, target);
const final = (reason = 'CLOSED') => reply({ event: 'final', is_final: true, reason: 'TTS_STREAM_FINAL_REASON_' + reason });
const safe = expected => error => expected.test(error.message) && !error.message.includes(apiKey);
const noCloud = () => assert.fail('Unexpected recognition connection');

// A stable phrase can play before the next phrase is even written. Neither a
// batch boundary nor a late boundary after close ends the output stream.
{
  const speech = createLiveSpeech({
    preferences: { ...preferences, asr: 'sensevoice', language: 'en', rate: 1.25, volume: 75 },
    synthesisCredentials: { apiKey }, createProviderSocket: connect, createSocket: noCloud,
    localRecognizer: () => ({ async start() {}, close() {} }),
  });
  await speech.start();
  const stream = speech.openStream({ onAudio });
  const { url, options } = socket;
  assert.equal(url, 'wss://voice.cn-beijing.volces.com/api/v3/text-to-speech/' + preferences.voices.en + '/streaming-input');
  assert.notEqual(options.agent, https.globalAgent);
  assert.deepEqual(options.agent.options.proxyEnv, {});
  assert.equal(options.followRedirects, false);
  assert.equal(options.perMessageDeflate, false);
  assert.ok(options.handshakeTimeout > 0 && options.handshakeTimeout <= 15000);
  assert.match(options.headers['X-Request-Id'], /^[a-f0-9-]{36}$/);
  assert.deepEqual(options.headers, { 'X-Api-Key': apiKey, 'X-Request-Id': options.headers['X-Request-Id'] });
  stream.write('First sentence. ');
  assert.equal(socket.sent.length, 0);
  socket.open();
  assert.deepEqual(socket.sent, [{
    event: 'init', model_id: 'doubao-seed-tts-3.0', language_code: 'en',
    output_format: { format: 'pcm', sample_rate: 24000 }, voice_settings: { speed: 1.25, volume: 1.5 },
    enable_inline_tag: false,
  }]);
  ready();
  assert.deepEqual(socket.sent.slice(1), [{ event: 'text', content: 'First sentence. ' }, { event: 'flush' }]);
  play([1, 2, 3]);
  play([4]);
  assert.deepEqual(audio.splice(0), [new Uint8Array([1, 2]), new Uint8Array([3, 4])]);
  final('FLUSHED');
  stream.write('Second sentence.');
  const done = stream.finish();
  assert.equal(stream.finish(), done);
  stream.write('ignored');
  assert.deepEqual(socket.sent.slice(3), [{ event: 'text', content: 'Second sentence.' }, { event: 'flush' }, { event: 'close' }]);
  play([5, 6]);
  final('FLUSHED');
  assert.equal(socket.readyState, 1);
  final();
  await done;
  assert.deepEqual(audio.splice(0), [new Uint8Array([5, 6])]);
  assert.equal(socket.readyState, 3);
  assert.ok(!JSON.stringify(socket.sent).includes(apiKey));
  speech.close();
}

// The first two writes share a flush. Two more batches can be in flight
// before the first audio packet, and alignment need not precede FLUSHED.
for (const { id } of liveLanguages) {
  const sentences = [], aligned = [];
  const speech = createLiveSpeech({
    preferences: { ...preferences, asr: 'sensevoice', language: id },
    synthesisCredentials: { apiKey }, createProviderSocket: connect, createSocket: noCloud,
    localRecognizer: () => ({ async start() {}, close() {} }),
  });
  await speech.start();
  const stream = speech.openStream({
    onAudio: (_, sentence) => sentences.push(sentence),
    onAlignment: words => aligned.push(words),
  });
  stream.write('你好。');
  stream.write('早安。');
  socket.open();
  assert.equal(socket.sent[0].enable_subtitle, true);
  ready();
  stream.write('谢谢。');
  stream.write('再见。');
  const done = stream.finish();
  assert.equal(socket.sent.filter(m => m.event === 'flush').length, 3);
  const align = (word, startTime, endTime) => reply({
    event: 'alignment', text: word, words: [{ word, startTime, endTime, extra: apiKey }],
  });
  play(Buffer.alloc(24000));
  play(Buffer.alloc(24000));
  final('FLUSHED');
  play(Buffer.alloc(48000));
  assert.deepEqual(sentences[0], { text: '你好。早安。' });
  assert.equal(sentences[0], sentences[1]);
  assert.deepEqual(sentences[2], { text: '谢谢。' });
  assert.notEqual(sentences[1], sentences[2]);
  align('你好。', .05, .4);
  align('早安。', .5, .9);
  for (const invalid of [undefined, {}, [], [null], [{ word: '谢谢。', startTime: -1, endTime: 1 }],
    [{ word: '谢谢。', startTime: 1, endTime: 0 }], [{ word: '谢谢。', startTime: 0, endTime: '1' }]]) {
    reply({ event: 'alignment', text: '谢谢。', words: invalid });
  }
  final('FLUSHED');
  play(Buffer.alloc(48000));
  final('FLUSHED');
  align('谢谢。', .1, .8);
  align('再见。', 2.1, 2.9);
  final();
  await done;
  align('上一次回复。', 3, 4);
  assert.deepEqual(sentences[3], { text: '再见。' });
  assert.deepEqual(aligned, [
    [{ word: '你好。', startTime: .05, endTime: .4 }],
    [{ word: '早安。', startTime: .5, endTime: .9 }],
    [{ word: '谢谢。', startTime: 1.1, endTime: 1.8 }],
    [{ word: '再见。', startTime: 2.1, endTime: 2.9 }],
  ]);
  speech.close();
}

// Settings preview submits all text before ready and preserves quiet volume.
for (const { id, sample } of liveLanguages) {
  const done = previewLiveVoice({
    preferences: { ...preferences, language: id, volume: 10, rate: .5 },
    credentials: { apiKey }, createProviderSocket: connect, createSocket: noCloud,
  });
  socket.open();
  ready();
  assert.ok(socket.url.endsWith('/' + preferences.voices[id] + '/streaming-input'));
  assert.equal(socket.sent[0].language_code, id);
  assert.equal(socket.sent[0].enable_subtitle, undefined);
  assert.deepEqual(socket.sent[0].voice_settings, { speed: .5, volume: .5 });
  assert.deepEqual(socket.sent.slice(1), [{ event: 'text', content: sample }, { event: 'close' }]);
  play([100, 0, 156, 255]);
  final();
  assert.deepEqual(await done, new Uint8Array([40, 0, 216, 255]));
}

assert.throws(() => open(AbortSignal.abort()), abortError);
for (const phase of ['connecting', 'starting', 'speaking', 'finishing']) {
  const controller = new AbortController();
  const stream = open(controller.signal);
  const old = socket;
  stream.write('旧回复');
  if (phase !== 'connecting') old.open();
  if (phase === 'speaking' || phase === 'finishing') ready();
  if (phase === 'finishing') stream.finish();
  controller.abort(Error(apiKey));
  await assert.rejects(stream.finish(), abortError);
  assert.equal(service.active, false);
  assert.equal(old.readyState, 3);
  assert.equal(old.sent.at(-1)?.event === 'interrupt', phase === 'speaking' || phase === 'finishing');
  const next = open();
  assert.notEqual(old.options.headers['X-Request-Id'], socket.options.headers['X-Request-Id']);
  next.write('新回复');
  const done = next.finish();
  socket.open();
  ready();
  play([1, 2], old);
  old.emit('error', Error(apiKey));
  play([3, 4]);
  final();
  await done;
  assert.deepEqual(audio.splice(0), [new Uint8Array([3, 4])]);
}

for (const [statusCode, code, expected] of [
  [401, 'invalid_api_key', /401.*API Key/], [403, '', /403.*模型权限/],
  [401, 'requested resource not granted', /未获授权/], [403, 'voice_access_denied', /音色/],
  [402, '', /额度/], [429, '', /频繁/],
]) {
  const stream = open();
  const response = Object.assign(new PassThrough(), { statusCode });
  socket.emit('unexpected-response', {}, response);
  if (!response.destroyed) response.end(JSON.stringify({ error: { code, message: apiKey } }));
  await assert.rejects(stream.finish(), safe(expected));
  assert.ok(response.destroyed);
  assert.equal(socket.sent.length, 0);
}
for (const [type, code, expected] of [
  ['authentication_error', 'unauthorized', /API Key/],
  ['authorization_error', 'model_access_denied', /未获授权/],
  ['authorization_error', 'voice_access_denied', /音色/],
  ['rate_limit_error', 'concurrent_limit_exceeded', /频繁/],
  ['payment_required', 'insufficient_credits', /额度/],
  ['internal_error', 'internal_error', /失败/],
]) {
  const stream = open();
  socket.open();
  reply({ event: 'error', error: { type, code, message: apiKey, request_id: apiKey } });
  await assert.rejects(stream.finish(), safe(expected));
}
for (const fail of [
  () => socket.emit('error', Error(apiKey)), () => socket.close(), () => socket.pcm([1, 2]),
  () => reply({ event: 'audio', audio: 'invalid!' }), () => final('unknown'),
  () => { play([1]); final(); }, () => final(),
]) {
  const stream = open();
  stream.write('测试');
  const done = stream.finish();
  socket.open();
  ready();
  fail();
  await assert.rejects(done, safe(/豆包语音/));
  assert.equal(socket.readyState, 3);
  assert.equal(audio.length, 0);
}
mock.timers.enable({ apis: ['setTimeout'] });
try {
  for (const phase of ['handshake', 'ready', 'audio', 'rejected']) {
    const stream = open();
    stream.write('测试');
    if (phase === 'ready' || phase === 'audio') socket.open();
    if (phase === 'audio') ready();
    if (phase === 'rejected') socket.emit('unexpected-response', {}, Object.assign(new PassThrough(), { statusCode: 403 }));
    mock.timers.tick(60000);
    await assert.rejects(stream.finish(), phase === 'rejected' ? /403/ : /超时/);
    assert.equal(socket.readyState, 3);
  }
} finally { mock.timers.reset(); }
const previous = socket;
await service.openStream({ preferences: { ...preferences, volume: 0 }, onAudio }).finish();
assert.throws(() => service.openStream({ preferences: switchSynthesis(liveDefaults, 'doubao'), onAudio }), /设置无效/);
assert.throws(() => service.openStream({ preferences: { ...preferences, voices: { zh: '../invalid' } }, onAudio }), /设置无效/);
assert.equal(socket, previous);
const last = open();
assert.throws(() => open(), /尚未结束/);
service.close();
await assert.rejects(last.finish(), abortError);
assert.throws(() => open(), abortError);
console.log('Doubao TTS 3.0 offline streaming, alignment, preview, interruption and authentication passed');
