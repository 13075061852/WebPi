import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import { mock } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { createMiniMax } from '../src/main/live/live-minimax.mjs';
import { liveDefaults, switchSynthesis } from '../src/shared/live-voices.mjs';

const apiKey = 'sk-fixture-private';
const voices = { zh: 'Chinese (Mandarin)_Warm_Bestie', en: 'English_Trustworthy_Man',
  yue: 'Cantonese_GentleLady', ja: 'Japanese_CalmLady', ko: 'Korean_SoothingLady' };
const preferences = { ...switchSynthesis(liveDefaults, 'minimax'), rate: 1.25 };
class Socket extends EventEmitter {
  readyState = 0;
  sent = [];
  send(data) {
    assert.equal(this.readyState, 1);
    this.sent.push(JSON.parse(data));
  }
  terminate() { this.readyState = 3; this.emit('close'); }
  message(event, data = {}) {
    this.emit('message', Buffer.from(JSON.stringify({ event, base_resp: { status_code: 0 }, ...data })), false);
  }
  start() {
    this.readyState = 1;
    this.emit('open');
    this.message('connected_success');
    this.message('task_started');
  }
}
const sockets = [], frames = [];
const minimax = createMiniMax({ apiKey, createSocket(url, options) {
  const socket = new Socket();
  sockets.push(Object.assign(socket, { url, options }));
  return socket;
} });
const open = (options = {}) => minimax.openStream({
  preferences, onAudio: (bytes, sentence) => frames.push({ bytes, sentence }), ...options,
});
const redacted = error => !error.message.includes(apiKey) && /MiniMax/.test(error.message);

minimax.warmup();
const muted = open({ preferences: { ...preferences, volume: 0 } });
muted.write('无声');
await muted.finish();
assert.throws(() => open({ signal: AbortSignal.abort() }), { name: 'AbortError' });
assert.throws(() => open({ preferences: { ...preferences, rate: 3 } }), /设置/);
assert.equal(sockets.length, 0);
{
  const stream = open();
  assert.throws(() => open(), /尚未结束/);
  const ws = sockets[0];
  assert.equal(ws.url, 'wss://api.minimax.cn/ws/v1/t2a_v2_bidi');
  assert.notEqual(ws.options.agent, https.globalAgent);
  assert.deepEqual(ws.options.agent.options.proxyEnv, {});
  assert.equal(ws.options.followRedirects, false);
  assert.ok(ws.options.handshakeTimeout > 0 && ws.options.handshakeTimeout <= 20000);
  assert.equal(ws.options.headers.Authorization, 'Bearer ' + apiKey);
  stream.write('你好，');
  ws.readyState = 1;
  ws.emit('open');
  assert.deepEqual(ws.sent, []);
  ws.message('connected_success');
  ws.message('connected_success');
  stream.write('一起试试吧。');
  assert.deepEqual(ws.sent, [{
    event: 'task_start', model: 'speech-2.8-turbo', language_boost: 'Chinese',
    voice_setting: { voice_id: voices.zh, speed: 1.25, vol: 1, pitch: 0 },
    audio_setting: { sample_rate: 24000, format: 'pcm', channel: 1 },
  }]);
  ws.message('task_started');
  ws.message('sentence_start', { text: '你好，一起试试吧。' });
  ws.message('task_continued', { data: { audio: '0001fF80' }, is_final: true });
  assert.deepEqual(frames[0], { bytes: new Uint8Array([0, 1, 255, 128]), sentence: { text: '你好，一起试试吧。' } });
  ws.message('sentence_end');
  stream.write('第二句');
  const complete = stream.finish();
  assert.equal(stream.finish(), complete);
  stream.write('过期');
  assert.deepEqual(ws.sent.slice(1), [
    { event: 'task_continue', text: '你好，' }, { event: 'task_continue', text: '一起试试吧。' },
    { event: 'task_continue', text: '第二句' }, { event: 'task_finish' },
  ]);
  assert.ok(!JSON.stringify(ws.sent).includes(apiKey));
  ws.message(undefined, { data: { audio: 'ABCD' } });
  assert.deepEqual(frames[1], { bytes: new Uint8Array([171, 205]), sentence: undefined });
  ws.message('task_finished');
  await complete;
  assert.equal(ws.readyState, 3);
}
{
  const voice = 'Chinese (Mandarin)_Gentleman';
  const stream = open({ preferences: { ...preferences, voices: { ...voices, zh: voice } } });
  const ws = sockets.at(-1);
  ws.start();
  assert.equal(ws.sent[0].voice_setting.voice_id, voice);
  stream.write('没有返回音频');
  const finished = stream.finish();
  ws.message('task_finished');
  await assert.rejects(finished, /未收到音频/);
}
for (const [language, boost] of [['en','English'], ['yue','Chinese,Yue'], ['ja','Japanese'], ['ko','Korean']]) {
  const stream = open({ preferences: { ...preferences, language, volume: 75 } });
  stream.write('Test');
  const complete = stream.finish();
  const ws = sockets.at(-1);
  ws.start();
  assert.deepEqual(ws.sent.map(frame => frame.event), ['task_start', 'task_continue', 'task_finish']);
  assert.equal(ws.sent[0].voice_setting.voice_id, voices[language]);
  assert.equal(ws.sent[0].voice_setting.vol, 1.5);
  assert.equal(ws.sent[0].language_boost, boost);
  ws.message('task_continued', { data: { audio: '0001' } });
  ws.message('task_finished');
  await complete;
}

for (const phase of ['connecting', 'playing', 'finishing']) {
  const controller = new AbortController();
  const stream = open({ signal: controller.signal });
  const ws = sockets.at(-1);
  stream.write('中断');
  if (phase !== 'connecting') ws.start();
  if (phase === 'finishing') stream.finish();
  controller.abort();
  assert.equal(ws.readyState, 3);
  if (phase === 'playing') assert.equal(ws.sent.at(-1).event, 'task_cancel');
  await flush();
  const replacement = open();
  const before = frames.length;
  ws.message('task_continued', { data: { audio: '0000' } });
  ws.message('task_finished');
  ws.emit('error', Error(apiKey));
  assert.equal(frames.length, before);
  await assert.rejects(stream.finish(), { name: 'AbortError' });
  sockets.at(-1).terminate();
  await assert.rejects(replacement.finish(), /断开/);
}
for (const fail of [
  ws => ws.emit('error', Error('401 ' + apiKey)),
  ws => ws.message('task_failed', { base_resp: { status_code: 1004, status_msg: apiKey } }),
  ws => ws.message('task_continued', { data: { audio: 'ff' } }),
  ws => ws.message('task_continued', { data: { audio: 'gg80' } }),
  ws => ws.emit('message', Buffer.from(apiKey)),
]) {
  const stream = open();
  const ws = sockets.at(-1);
  ws.start();
  fail(ws);
  await assert.rejects(stream.finish(), redacted);
  assert.equal(ws.readyState, 3);
}
const failed = createMiniMax({ apiKey, createSocket() { throw Error(apiKey); } });
await assert.rejects(failed.openStream({ preferences, onAudio() {} }).finish(), redacted);
assert.throws(() => createMiniMax({ apiKey: apiKey + '\r\nx: bad', createSocket: assert.fail })
  .openStream({ preferences, onAudio() {} }), /API Key/);

mock.timers.enable({ apis: ['setTimeout'] });
try {
  for (const connected of [false, true]) {
    const stream = open();
    const ws = sockets.at(-1);
    stream.write('等待');
    if (connected) ws.start();
    const ready = stream.finish();
    mock.timers.tick(20001);
    await assert.rejects(ready, /超时/);
    assert.equal(ws.readyState, 3);
  }
} finally { mock.timers.reset(); }
const pending = open();
minimax.close();
await assert.rejects(pending.finish(), { name: 'AbortError' });
assert.throws(() => open(), { name: 'AbortError' });
assert.ok(sockets.every(socket => socket.readyState === 3));
console.log('PASS MiniMax Speech 2.8 Turbo duplex PCM, cancellation, error redaction and cleanup');
