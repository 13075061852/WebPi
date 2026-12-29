import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import { getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { WebSocketServer } from 'ws';
import { GlobalProxy } from '../src/main/global-proxy.mjs';
import { createLiveSpeech, previewLiveVoice } from '../src/main/live/live-speech.mjs';
import { liveDefaults, switchSynthesis } from '../src/shared/live-voices.mjs';

// Keep the installed ws client, including its deferred HTTP upgrade. Redirect
// every HTTPS request to a loopback fixture before DNS or TLS can run.
const saved = { env: { ...process.env }, request: https.request, dispatcher: getGlobalDispatcher(),
  http: http.globalAgent, https: https.globalAgent };
const server = http.createServer();
const relay = new WebSocketServer({ noServer: true });
const sockets = new Set(), attempts = [], spoken = [];
const pcm = Buffer.from([1, 2, 3, 4]);
const preferences = { ...switchSynthesis(liveDefaults, 'doubao3'), asr: 'sensevoice' };
const wait = (target, event) => once(target, event, { signal: AbortSignal.timeout(4000) });
let proxy, speech, upgrades = 0, resetNext = false;

server.on('connection', socket => {
  sockets.add(socket);
  socket.on('close', () => sockets.delete(socket));
});
server.on('upgrade', (req, socket, head) => {
  upgrades++;
  if (resetNext) {
    resetNext = false;
    return socket.destroy();
  }
  relay.handleUpgrade(req, socket, head, peer => {
    const send = data => peer.send(JSON.stringify(data));
    if (req.url === '/api-ws/v1/inference') {
      assert.equal(req.headers.authorization, 'Bearer bailian-fixture');
      peer.on('message', raw => {
        const { header: { task_id, action } } = JSON.parse(raw.toString());
        if (action === 'run-task') send({ header: { task_id, event: 'task-started' } });
        if (action === 'continue-task') peer.send(pcm);
        if (action === 'finish-task') send({ header: { task_id, event: 'task-finished' } });
      });
      return;
    }
    assert.equal(req.url, '/api/v3/text-to-speech/' + preferences.voices.zh + '/streaming-input');
    assert.equal(req.headers['x-api-key'], 'doubao-fixture');
    peer.on('message', raw => {
      const { event, content } = JSON.parse(raw.toString());
      if (event === 'init') send({ event: 'ready' });
      if (event === 'text') {
        spoken.push(content);
        send({ event: 'audio', audio: pcm.toString('base64') });
      }
      if (event === 'close') send({ event: 'final', is_final: true, reason: 'TTS_STREAM_FINAL_REASON_CLOSED' });
    });
  });
});

try {
  server.listen(0, '127.0.0.1');
  await wait(server, 'listening');
  const port = server.address().port;
  proxy = new GlobalProxy({ data: { globalProxy: { mode: 'proxy', port } } });
  const modelAgent = https.globalAgent;
  https.request = options => {
    assert.ok(options.agent instanceof https.Agent);
    const req = http.request({ host: '127.0.0.1', port, agent: false, path: options.path, headers: options.headers });
    attempts.push({ request: req, route: options.agent === modelAgent ? 'global' : 'direct' });
    return req;
  };
  const routes = () => attempts.splice(0).map(attempt => attempt.route);
  speech = createLiveSpeech({
    preferences, synthesisCredentials: { apiKey: 'doubao-fixture' },
    localRecognizer: () => ({ async start() {}, close() {} }), onError: assert.fail,
  });
  await speech.start();
  assert.equal(attempts.length, 0);

  async function warm() {
    const owner = new AbortController();
    const connecting = wait(server, 'connection');
    speech.warmup({ signal: owner.signal, preferences });
    const [socket] = await connecting;
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].request.headersSent, false, 'warmup must not send authorization or text');
    assert.equal(upgrades, 0);
    return { owner, socket };
  }
  const idle = await warm();
  const closed = wait(idle.socket, 'close');
  idle.owner.abort();
  await closed;
  assert.deepEqual(routes(), ['direct'], 'cancelling a preconnect must not trigger proxy fallback');

  const claimed = await warm();
  const speaker = new AbortController();
  const playback = new EventEmitter();
  const first = wait(playback, 'audio');
  const stream = speech.openStream({ signal: speaker.signal, onAudio: bytes => playback.emit('audio', bytes) });
  claimed.owner.abort(); // playback now owns the socket
  stream.write('第一句');
  assert.deepEqual(await first, [new Uint8Array(pcm)]);
  speaker.abort();
  await assert.rejects(stream.finish(), { name: 'AbortError' });
  assert.deepEqual(routes(), ['direct'], 'the stream must claim the original connection');
  assert.equal(upgrades, 1);

  resetNext = true;
  const audio = [];
  await speech.speak('第二句', { onAudio: bytes => audio.push(...bytes) });
  assert.deepEqual(routes(), ['direct', 'global'], 'one fallback after a dropped upgrade');
  assert.deepEqual(spoken, ['第一句', '第二句']);
  assert.deepEqual(audio, [...pcm]);
  speech.close();

  for (const network of ['direct', 'global']) {
    const preview = await previewLiveVoice({ credentials: { workspaceId: 'fixture', apiKey: 'bailian-fixture' },
      preferences: { ...liveDefaults, network } });
    assert.deepEqual(preview, new Uint8Array(pcm));
    assert.deepEqual(routes(), [network]);
  }
  assert.equal(https.globalAgent, modelAgent);
  assert.equal(getGlobalDispatcher(), proxy.dispatcher);
  assert.equal(process.env.HTTPS_PROXY, 'http://127.0.0.1:' + port);
  console.log('PASS loopback voice preconnect, claim, interruption, proxy fallback, preview and model isolation');
} finally {
  speech?.close();
  https.request = saved.request;
  await proxy?.dispatcher.destroy();
  setGlobalDispatcher(saved.dispatcher);
  http.globalAgent = saved.http;
  https.globalAgent = saved.https;
  for (const key of Object.keys(process.env)) if (!(key in saved.env)) delete process.env[key];
  Object.assign(process.env, saved.env);
  for (const socket of sockets) socket.destroy();
  relay.close();
  await new Promise(resolve => server.close(resolve));
}
