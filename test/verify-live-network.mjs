import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import { mock } from 'node:test';
import { VoiceSocket } from '../src/main/live/live-network.mjs';
import { createLiveSpeech } from '../src/main/live/live-speech.mjs';
import { liveDefaults, switchSynthesis } from '../src/shared/live-voices.mjs';
import { Socket } from './helpers/live-socket.mjs';

const savedMode = process.env.HALO_PROXY_MODE;
const globalAgent = https.globalAgent;
const reset = () => Object.assign(Error('reset'), { code: 'ECONNRESET' });
const abort = { name: 'AbortError' };
const attempts = [];
function connect(url, options) {
  const request = Object.assign(new EventEmitter(), { sent: false, end() { this.sent = true; } });
  const socket = Object.assign(new Socket(), { url, request, agent: options.agent });
  options.finishRequest(request);
  attempts.push(socket);
  return socket;
}
function secure(ws) {
  const tls = new EventEmitter();
  ws.request.emit('socket', tls);
  tls.emit('secureConnect');
}
const routes = () => attempts.map(ws => ws.agent === globalAgent ? 'global' : 'direct');
function dial(mode, errors) {
  attempts.length = 0;
  const ws = new VoiceSocket('wss://fixture.invalid', {}, mode, connect);
  ws.on('error', e => errors.push(e.message));
  return ws;
}
function local(tts) {
  attempts.length = 0;
  const preferences = { ...switchSynthesis(liveDefaults, tts), asr: 'sensevoice' };
  const speech = createLiveSpeech({
    preferences, synthesisCredentials: { apiKey: 'fixture' }, createProviderSocket: connect,
    createSocket: assert.fail, localRecognizer: () => ({ async start() {}, close() {} }),
  });
  return { preferences, speech };
}

try {
  mock.timers.enable({ apis: ['setTimeout'] });
  for (const [global, mode, expected] of [
    ['proxy', 'smart', ['direct', 'global']], ['proxy', 'direct', ['direct']],
    ['proxy', 'global', ['global']], ['direct', 'smart', ['direct']],
  ]) {
    process.env.HALO_PROXY_MODE = global;
    const errors = [];
    const ws = dial(mode, errors);
    attempts[0].emit('error', reset());
    if (attempts.length === 2) attempts[1].emit('error', reset());
    assert.deepEqual(routes(), expected);
    assert.deepEqual(errors, ['reset']);
    ws.terminate();
  }
  process.env.HALO_PROXY_MODE = 'proxy';
  for (const statusCode of [401, 402, 403, 429, 500]) {
    const errors = [];
    const ws = dial('smart', errors);
    attempts[0].emit('unexpected-response', {}, { statusCode, destroy() {} });
    assert.deepEqual(routes(), ['direct']);
    assert.match(errors[0], new RegExp(String(statusCode)));
    assert.equal(ws.retryable, false);
    ws.terminate();
  }
  for (const phase of ['open', 'certificate', 'aborted']) {
    const errors = [];
    const ws = dial('smart', errors);
    if (phase === 'open') attempts[0].open();
    if (phase === 'aborted') ws.terminate();
    attempts[0].emit('error', phase === 'certificate'
      ? Object.assign(Error('untrusted'), { code: 'CERT_HAS_EXPIRED' }) : reset());
    mock.timers.tick(2000);
    assert.deepEqual(routes(), ['direct']);
    assert.equal(errors.length, phase === 'aborted' ? 0 : 1);
    ws.terminate();
  }
  {
    const ws = dial('smart', []);
    let opens = 0;
    ws.on('open', () => opens++);
    mock.timers.tick(1801);
    assert.deepEqual(routes(), ['direct', 'global']);
    assert.equal(attempts[0].readyState, 3);
    attempts[0].open();
    attempts[0].emit('error', reset());
    attempts[1].open();
    assert.equal(opens, 1);
    ws.terminate();
  }
  {
    const ws = dial('smart', []);
    process.env.HALO_PROXY_MODE = 'direct';
    mock.timers.tick(1801);
    assert.equal(attempts[0].readyState, 0, 'do not cancel a valid connection when the proxy is turned off');
    ws.terminate();
    process.env.HALO_PROXY_MODE = 'proxy';
  }
  {
    const { speech } = local('doubao3');
    await speech.start();
    speech.warmup();
    secure(attempts[0]);
    attempts[0].emit('error', reset());
    assert.deepEqual(routes(), ['direct'], 'a peer closing an idle connection is not a direct route failure');
    const stream = speech.openStream({ onAudio: assert.fail });
    assert.deepEqual(routes(), ['direct', 'direct']);
    speech.close();
    await assert.rejects(stream.finish(), abort);
  }
  for (const tts of ['doubao3', 'doubao', 'minimax']) {
    const { speech, preferences } = local(tts);
    await speech.start();
    const owner = new AbortController();
    speech.warmup({ preferences: { ...preferences, volume: 0 } });
    speech.warmup({ signal: AbortSignal.abort() });
    assert.equal(attempts.length, 0);
    speech.warmup({ signal: owner.signal });
    speech.warmup({ signal: owner.signal });
    secure(attempts[0]);
    mock.timers.tick(3000);
    assert.deepEqual(routes(), ['direct'], 'model thinking time must not trigger proxy fallback');
    assert.equal(attempts[0].request.sent, false);
    const speaker = new AbortController();
    const stream = speech.openStream({ signal: speaker.signal, onAudio: assert.fail });
    assert.equal(attempts[0].request.sent, true);
    owner.abort();
    stream.write('未能播出的片段');
    attempts[0].emit('error', reset());
    assert.deepEqual(routes(), ['direct', 'global']);
    assert.equal(attempts[1].request.sent, true);
    speaker.abort();
    await assert.rejects(stream.finish(), abort);
    assert.ok(attempts.every(s => s.readyState === 3 && !s.sent.length));
    speech.warmup();
    attempts[2].emit('error', reset());
    assert.equal(attempts[3].request.sent, false, 'fallback must also defer the upgrade');
    mock.timers.tick(10001);
    assert.equal(attempts[3].readyState, 3);
    speech.warmup();
    speech.close();
    assert.equal(attempts.at(-1).readyState, 3);
    assert.equal(https.globalAgent, globalAgent);
  }
  // Sleeping ASR stays idle during model inference. If the wakeup handshake
  // fails, keep the waiting microphone frames in order on the alternate route.
  for (const network of ['smart', 'direct', 'global']) {
    attempts.length = 0;
    const speech = createLiveSpeech({
      credentials: {}, preferences: { ...liveDefaults, network, asr: 'qwen' },
      createSocket(_, selected) {
        assert.equal(selected, network);
        return new VoiceSocket('wss://fixture.invalid', {}, selected, connect);
      },
      onError: assert.fail,
    });
    const started = speech.start();
    attempts[0].open();
    attempts[0].event('task-started');
    await started;
    speech.standby();
    mock.timers.tick(60000);
    assert.equal(attempts[0].readyState, 3);
    assert.equal(attempts.length, 1);
    speech.warmup();
    assert.equal(attempts.length, 2);
    attempts[1].open();
    assert.deepEqual(attempts[1].sent, []);
    const owner = new AbortController();
    const stream = speech.openStream({ signal: owner.signal, onAudio: assert.fail });
    assert.equal(attempts.length, 3);
    assert.deepEqual(attempts[2].sent, []);
    const frames = Array.from({ length: 5 }, (_, i) => Buffer.alloc(640, i + 1));
    frames.forEach(frame => speech.audio(frame));
    assert.equal(speech.recovering, true);
    if (network === 'smart') attempts[2].emit('error', reset());
    const wake = attempts.at(-1);
    wake.open();
    wake.event('task-started');
    assert.deepEqual(wake.sent[1], Buffer.concat(frames));
    assert.equal(speech.recovering, false);
    assert.deepEqual(routes(), network === 'smart' ? ['direct', 'direct', 'direct', 'global'] : Array(3).fill(network));
    owner.abort();
    await assert.rejects(stream.finish(), abort);
    assert.equal(wake.readyState, 1);
    speech.close();
    assert.ok(attempts.every(ws => ws.readyState === 3));
  }
  {
    const { speech, preferences } = local('doubao3');
    await speech.start();
    speech.warmup();
    const stream = speech.openStream({ preferences: { ...preferences, language: 'en' }, onAudio: assert.fail });
    assert.equal(attempts[0].readyState, 3, 'discard the previous voice URL');
    assert.equal(attempts[0].request.sent, false);
    assert.ok(attempts[1].url.includes(preferences.voices.en));
    speech.close();
    await assert.rejects(stream.finish(), abort);
  }
} finally {
  mock.timers.reset();
  if (savedMode === undefined) delete process.env.HALO_PROXY_MODE;
  else process.env.HALO_PROXY_MODE = savedMode;
}
console.log('PASS voice routing, bounded fallback, provider failures, preconnect ownership, cancellation and expiry');
