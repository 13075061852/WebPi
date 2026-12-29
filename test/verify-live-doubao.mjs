import assert from 'node:assert/strict';
import https from 'node:https';
import { PassThrough } from 'node:stream';
import { mock } from 'node:test';
import { createDoubao } from '../src/main/live/live-doubao.mjs';
import { previewLiveVoice } from '../src/main/live/live-speech.mjs';
import { liveDefaults, switchSynthesis } from '../src/shared/live-voices.mjs';
import { Socket } from './helpers/live-socket.mjs';

const apiKey = 'offline-doubao-secret';
const preferences = switchSynthesis(liveDefaults, 'doubao');
const cancelled = { name: 'AbortError' };
const sockets = [], audio = [];
const service = createDoubao({
  apiKey,
  createSocket(url, options) {
    const socket = Object.assign(new Socket(), { url, options });
    sockets.push(socket);
    return socket;
  },
});
const open = (prefs = preferences, signal = undefined) => service.openStream({
  signal, preferences: prefs, onAudio: (bytes, sentence) => audio.push({ bytes, sentence }),
});

// Decode outgoing frames independently. IDs and lengths are checked before
// any provider response is simulated, including the UTF-8 text byte count.
function requests(socket) {
  return socket.sent.map(data => {
    assert.equal(data.readUInt32BE(0), 0x11141000);
    assert.ok(!data.includes(apiKey));
    const event = data.readUInt32BE(4);
    let id, offset = 8;
    if (event >= 100) {
      const size = data.readUInt32BE(8);
      offset = 12 + size;
      id = data.toString('utf8', 12, offset);
      assert.match(id, /^[a-f0-9-]{36}$/);
    }
    assert.equal(data.readUInt32BE(offset), data.length - offset - 4);
    return { event, id, body: JSON.parse(data.toString('utf8', offset + 4)) };
  });
}
function reply(socket, event, payload = {}, id = socket.sessionId) {
  const bytes = Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload));
  const frame = Buffer.alloc(16 + id.length + bytes.length);
  frame.writeUInt32BE(event === 352 ? 0x11b40000 : 0x11941000, 0);
  frame.writeUInt32BE(event, 4);
  frame.writeUInt32BE(id.length, 8);
  frame.write(id, 12);
  frame.writeUInt32BE(bytes.length, 12 + id.length);
  bytes.copy(frame, 16 + id.length);
  socket.pcm(frame);
}
function start(socket = sockets.at(-1)) {
  assert.equal(socket.sent.length, 0);
  socket.open();
  assert.equal(socket.sent[0].toString('hex'), '1114100000000001000000027b7d');
  reply(socket, 50, {}, 'provider-connection');
  const frames = requests(socket);
  assert.deepEqual(frames.map(f => f.event), [1, 100]);
  socket.sessionId = frames[1].id;
  assert.notEqual(socket.sessionId, socket.options.headers['X-Api-Connect-Id']);
  assert.equal(frames[1].body.event, 100);
  reply(socket, 150);
  return frames[1].body.req_params;
}

// Real-time mode: receive playback before the model finishes streaming text.
{
  const controller = new AbortController();
  const stream = open({ ...preferences, language: 'yue', rate: 1.2, volume: 75,
    voices: { ...preferences.voices, yue: 'zh_male_m191_uranus_bigtts' } }, controller.signal);
  assert.equal(service.active, true);
  const socket = sockets.at(-1);
  const { url, options } = socket;
  assert.equal(url, 'wss://openspeech.bytedance.com/api/v3/tts/bidirection');
  assert.notEqual(options.agent, https.globalAgent);
  assert.deepEqual(options.agent.options.proxyEnv, {});
  assert.equal(options.followRedirects, false);
  assert.equal(options.perMessageDeflate, false);
  assert.ok(options.handshakeTimeout > 0 && options.handshakeTimeout <= 20000);
  assert.match(options.headers['X-Api-Connect-Id'], /^[a-f0-9-]{36}$/);
  assert.deepEqual(options.headers, {
    'X-Api-Key': apiKey, 'X-Api-Resource-Id': 'seed-tts-2.0',
    'X-Api-Connect-Id': options.headers['X-Api-Connect-Id'],
  });
  stream.write('你好，');
  stream.write('我係星環。');
  const params = start();
  assert.equal(params.speaker, 'zh_male_m191_uranus_bigtts');
  assert.deepEqual(params.audio_params, { format: 'pcm', sample_rate: 24000, speech_rate: 20, loudness_rate: 50 });
  assert.deepEqual(JSON.parse(params.additions), { explicit_language: 'zh-cn', explicit_dialect: 'yue' });
  reply(socket, 350, { text: '' });
  reply(socket, 352, Buffer.from([1, 2, 3, 4]));
  assert.deepEqual(audio.pop(), { bytes: new Uint8Array([1, 2, 3, 4]), sentence: undefined });
  stream.write('你想做咩？');
  const done = stream.finish();
  stream.write('不会发送');
  assert.equal(stream.finish(), done);
  const frames = requests(socket);
  assert.deepEqual(frames.map(f => f.event), [1, 100, 200, 200, 200, 102]);
  assert.ok(frames.slice(1).every(f => f.id === socket.sessionId));
  assert.deepEqual(frames.slice(2, 5).map(f => f.body),
    ['你好，', '我係星環。', '你想做咩？'].map(text => ({ event: 200, req_params: { ...params, text } })));
  reply(socket, 352, Buffer.from([5, 6]));
  reply(socket, 351, { text: '你好，我係星環。你想做咩？' });
  reply(socket, 152, { status_code: 20000000, message: 'OK' });
  await done;
  controller.abort();
  assert.equal(service.active, false);
  assert.equal(requests(socket).at(-1).event, 2);
  assert.equal(socket.readyState, 3);
  assert.deepEqual(audio.pop().bytes, new Uint8Array([5, 6]));
}

// A short preview can finish writing before the connection even opens.
for (const language of ['zh', 'en', 'ja', 'ko']) {
  const stream = open({ ...preferences, language, rate: .5, volume: 10 });
  stream.write('test');
  const done = stream.finish();
  const socket = sockets.at(-1);
  const params = start(socket);
  assert.deepEqual(JSON.parse(params.additions), { explicit_language: language === 'zh' ? 'zh-cn' : language });
  assert.ok(!Object.hasOwn(params.audio_params, 'enable_subtitle'), 'Previews need no alignment');
  assert.equal(params.audio_params.speech_rate, -50);
  assert.equal(params.audio_params.loudness_rate, -50);
  assert.deepEqual(requests(socket).map(f => f.event), [1, 100, 200, 102]);
  reply(socket, 350, { text: 'test' });
  reply(socket, 352, Buffer.from([100, 0, 156, 255]));
  reply(socket, 152);
  await done;
  assert.deepEqual(audio.pop(), { bytes: new Uint8Array([40, 0, 216, 255]), sentence: { text: 'test' } });
}

// Subtitle packets are independent of sentence audio and can arrive after
// sentence end. Their word offsets use the full session clock in seconds.
for (const language of ['zh', 'en', 'ja', 'ko', 'yue']) {
  const aligned = [], enabled = ['zh', 'en'].includes(language);
  const stream = service.openStream({
    preferences: { ...preferences, language },
    onAudio: (bytes, sentence) => audio.push({ bytes, sentence }),
    onAlignment: words => aligned.push(words),
  });
  const socket = sockets.at(-1);
  const text = language === 'en' ? 'Hello' : '你好';
  stream.write(text);
  const done = stream.finish();
  const params = start(socket);
  assert.equal(params.audio_params.enable_subtitle, enabled || undefined);
  assert.deepEqual(requests(socket)[2].body.req_params, { ...params, text });
  reply(socket, 350, { text });
  reply(socket, 352, Buffer.alloc(48000));
  reply(socket, 364, Buffer.from('{malformed'));
  reply(socket, 364, { words: [null, { word: 'bad', startTime: -1, endTime: 0 }, { word: 'bad', startTime: 1, endTime: .2 }] });
  reply(socket, 352, Buffer.alloc(48000));
  reply(socket, 351);
  const cue = { word: text, startTime: 1.1, endTime: 1.9 };
  reply(socket, 364, { words: [{ ...cue, confidence: .95 }], text });
  reply(socket, 152);
  await done;
  reply(socket, 364, { words: [cue] });
  assert.deepEqual(aligned, enabled ? [[cue]] : []);
  assert.deepEqual(audio.splice(0).map(frame => frame.sentence), [{ text }, { text }]);
}

// Abort before connect, during speech and while waiting for the final audio.
assert.throws(() => open(preferences, AbortSignal.abort()), cancelled);
for (const phase of ['connecting', 'speaking', 'finishing']) {
  const controller = new AbortController();
  const stream = open(preferences, controller.signal);
  const socket = sockets.at(-1);
  stream.write('旧回复');
  if (phase !== 'connecting') start(socket);
  if (phase === 'finishing') stream.finish();
  controller.abort(Error(apiKey));
  await assert.rejects(stream.finish(), cancelled);
  assert.equal(service.active, false);
  assert.equal(socket.readyState, 3);
  assert.equal(requests(socket).some(f => f.event === 101), phase === 'speaking');
  const next = open();
  next.write('新回复');
  const current = sockets.at(-1);
  start(current);
  assert.notEqual(current.sessionId, socket.sessionId);
  reply(socket, 352, Buffer.from([1, 2]), socket.sessionId ?? 'late');
  socket.emit('error', Error(apiKey));
  assert.equal(audio.length, 0);
  const done = next.finish();
  reply(current, 352, Buffer.from([3, 4]));
  reply(current, 152);
  await done;
  assert.deepEqual(audio.pop().bytes, new Uint8Array([3, 4]));
}

for (const fail of [
  s => s.pcm(Buffer.from('11f0100000000001', 'hex')),
  s => s.pcm(Buffer.from('1194100000000098ffffffff', 'hex')),
  s => reply(s, 352, Buffer.from([1])),
  s => reply(s, 352, Buffer.from([1, 2]), 'foreign'),
  s => reply(s, 153, { message: apiKey }),
  s => reply(s, 152, { status_code: 55000001, message: apiKey }),
  s => reply(s, 152), // no audio
  s => s.close(),
]) {
  const stream = open();
  stream.write('测试');
  const socket = sockets.at(-1);
  start(socket);
  const done = stream.finish();
  fail(socket);
  await assert.rejects(done, error => error.message.startsWith('豆包') && !error.message.includes(apiKey));
  assert.equal(socket.readyState, 3);
  assert.equal(audio.length, 0);
}
for (const [message, expected] of [['HTTP 401', /鉴权/], ['HTTP 429', /频繁/], ['handshake timeout', /超时/]]) {
  const stream = open();
  sockets.at(-1).emit('error', Error(message + ' ' + apiKey));
  await assert.rejects(stream.finish(), error => expected.test(error.message) && !error.message.includes(apiKey));
}
// The handshake can report an entitlement failure before any text is sent.
for (const [statusCode, message, expected] of [
  [403, 'requested resource seed-tts-2.0 not granted', /未获授权.*密钥所属项目.*开通管理/],
  [401, 'requested resource not granted', /未获授权/],
  [403, 'invalid_api_key', /API Key 不可用/],
  [401, 'api key is disabled', /启用状态/],
  [401, 'unauthorized', /401.*API Key/],
  [403, 'permission denied', /403.*模型权限/],
  [429, 'too many requests', /频繁/],
  [403, 'x'.repeat(4096) + 'invalid_api_key', /403.*模型权限/],
]) {
  const stream = open();
  const socket = sockets.at(-1);
  const res = Object.assign(new PassThrough(), { statusCode });
  socket.emit('unexpected-response', {}, res);
  if (!res.destroyed) {
    const body = JSON.stringify({ error: { message, secret: apiKey } });
    res.write(body.slice(0, 29));
    res.end(body.slice(29));
  }
  await assert.rejects(stream.finish(), error => expected.test(error.message) && !error.message.includes(apiKey));
  assert.equal(socket.readyState, 3);
  assert.equal(res.destroyed, true);
  assert.equal(socket.sent.length, 0);
}
{
  const controller = new AbortController();
  const stream = open(preferences, controller.signal);
  const res = Object.assign(new PassThrough(), { statusCode: 403 });
  sockets.at(-1).emit('unexpected-response', {}, res);
  controller.abort();
  await assert.rejects(stream.finish(), cancelled);
  const next = open();
  res.end('requested resource not granted');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(service.active, true);
  sockets.at(-1).close();
  await assert.rejects(next.finish(), /断开/);
}
const broken = createDoubao({ apiKey, createSocket() { throw Error(apiKey); } });
await assert.rejects(broken.openStream({ preferences }).finish(), error => !error.message.includes(apiKey));
mock.timers.enable({ apis: ['setTimeout'] });
try {
  const stream = open();
  const response = Object.assign(new PassThrough(), { statusCode: 403 });
  sockets.at(-1).emit('unexpected-response', {}, response);
  mock.timers.tick(2100);
  await assert.rejects(stream.finish(), /403/);
  assert.equal(response.destroyed, true);
  for (const running of [false, true]) {
    const stream = open();
    stream.write('超时');
    if (running) start();
    mock.timers.tick(60000);
    await assert.rejects(stream.finish(), /超时/);
    assert.equal(sockets.at(-1).readyState, 3);
  }
  // An active connection can outlive its idle deadline. The independent
  // preview deadline must remain a visible timeout, not a user cancellation.
  const previewSocket = new Socket();
  const preview = previewLiveVoice({
    credentials: { apiKey }, preferences, createSocket() { throw Error('Unexpected ASR connection'); },
    createProviderSocket: (url, options) => Object.assign(previewSocket, { url, options }),
  });
  start(previewSocket);
  mock.timers.tick(15000);
  reply(previewSocket, 352, Buffer.from([1, 2]));
  mock.timers.tick(15000);
  await assert.rejects(preview, /语音试听超时/);
  assert.equal(previewSocket.readyState, 3);
} finally { mock.timers.reset(); }
const count = sockets.length;
await open({ ...preferences, volume: 0 }).finish();
assert.throws(() => open({ ...preferences, rate: 3 }), /设置无效/);
assert.equal(sockets.length, count);
const last = open();
assert.throws(() => open(), /尚未结束/);
service.close();
await assert.rejects(last.finish(), cancelled);
assert.throws(() => open(), cancelled);
console.log('Doubao TTS 2.0 offline streaming, playback, interruption and failure handling passed');
