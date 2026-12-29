import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { createLiveSpeech, previewLiveVoice } from '../src/main/live/live-speech.mjs';
import { createLiveSession } from '../src/main/live/live-session.mjs';
import { isLivePreferences, liveDefaults, liveReady, recognitionModels, synthesisModels,
  switchSynthesis, synthesisProvider, allLiveVoices } from '../src/shared/live-voices.mjs';
import { Socket } from './helpers/live-socket.mjs';

const bailian = { workspaceId: 'fixture', apiKey: 'bailian-only' };
const asrIds = { fun: 'fun-asr-realtime', qwen: 'qwen-audio-3.1-asr-flash-streaming', paraformer: 'paraformer-realtime-v2' };
const ttsIds = { cosy: 'cosyvoice-v3-flash', qwen: 'qwen-audio-3.1-tts-flash' };
let count = 0;
for (const asr of Object.keys(recognitionModels)) {
  for (const tts of Object.keys(synthesisModels)) {
    const preferences = { ...switchSynthesis(liveDefaults, tts), asr, language: 'yue' };
    const provider = synthesisProvider(preferences);
    const local = asr === 'sensevoice', external = provider !== 'bailian';
    const status = { preferences, configured: !local || !external, senseVoiceReady: local,
      providers: external ? { [provider]: { hasKey: true } } : {} };
    assert.equal(isLivePreferences(preferences), true);
    assert.equal(liveReady(status), true);
    assert.equal(liveReady({ ...status, configured: false, providers: {} }), false);
    if (local) assert.equal(liveReady({ ...status, senseVoiceReady: false }), false);
    const cloud = [], calls = [], transcripts = [], frames = [];
    let localInput, stopped = false;
    const mock = {
      createSocket(credentials) {
        assert.deepEqual(credentials, bailian);
        const socket = new Socket();
        cloud.push(socket);
        return socket;
      },
      createProviderSocket(url, { headers }) {
        const socket = new Socket();
        calls.push({ url, headers, socket });
        return socket;
      },
      localRecognizer(input) {
        assert.equal('credentials' in input, false);
        localInput = input;
        return { async start() {}, audio: chunk => frames.push(chunk), standby() {}, close() { stopped = true; } };
      },
      onFinal: text => transcripts.push(text), onPartial: assert.fail, onSpeechStart() {}, onError: assert.fail,
    };
    const synthesisCredentials = external ? { apiKey: 'only-' + provider } : bailian;
    const speech = createLiveSpeech({ ...mock, credentials: local ? undefined : bailian, synthesisCredentials, preferences });
    try {
      const start = speech.start();
      if (!local) {
        cloud[0].open();
        assert.equal(cloud[0].sent[0].payload.model, asrIds[asr]);
        cloud[0].event('task-started');
      }
      await start;
      for (let i = 0; i < 5; i++) speech.audio(new Uint8Array(640));
      if (local) {
        assert.equal(frames.length, 5);
        assert.equal(localInput.getLanguage(), 'auto', 'Cantonese replies default to multilingual recognition');
        localInput.onFinal('测试');
      } else {
        assert.equal(cloud[0].sent[1].length, 3200);
        cloud[0].sentence({ sentence_id: 0, sentence_end: true, text: '测试' });
      }
      assert.deepEqual(transcripts, ['测试']);
      const ctrl = new AbortController();
      const stream = speech.openStream({ signal: ctrl.signal, preferences, onAudio: assert.fail });
      stream.write('第一句话。');
      assert.equal(cloud.length, Number(!local) + Number(!external));
      assert.equal(calls.length, Number(external));
      const output = external ? calls[0].socket : cloud.at(-1);
      if (external) {
        const { url, headers } = calls[0];
        const hosts = { minimax: 'api.minimax.cn', doubao: 'openspeech.bytedance.com', doubao3: 'voice.cn-beijing.volces.com' };
        assert.equal(new URL(url).host, hosts[tts]);
        if (tts === 'doubao3') {
          assert.equal(provider, 'doubao');
          assert.equal(new URL(url).pathname, '/api/v3/text-to-speech/' + preferences.voices.yue + '/streaming-input');
          assert.equal(headers['X-Api-Resource-Id'], undefined);
        }
        assert.equal(headers.Authorization ?? headers['X-Api-Key'], tts === 'minimax' ? 'Bearer only-minimax' : 'only-doubao');
        assert.doesNotMatch(JSON.stringify(headers), /bailian-only|fixture/);
      } else {
        output.open();
        const { model, parameters } = output.sent[0].payload;
        assert.equal(model, ttsIds[tts]);
        assert.equal(parameters.voice, preferences.voices.yue);
        if (tts === 'qwen') assert.deepEqual(parameters.language_hints, ['zh-yue']);
        output.event('task-started');
      }
      ctrl.abort();
      await assert.rejects(stream.finish(), { name: 'AbortError' });
      assert.equal(output.readyState, 3);
      output.pcm([0, 0]);
      if (external) {
        assert.throws(() => createLiveSpeech({ ...mock, credentials: bailian, preferences }), /密钥/);
        await assert.rejects(previewLiveVoice({ ...mock, credentials: bailian, preferences }), /密钥/);
        assert.equal(calls.length, 1);
      }
    } finally { speech.close(); }
    assert.equal(stopped, local);
    assert.ok(cloud.every(s => s.readyState === 3));

    // The model can keep working while the user changes the voice pipeline.
    const requested = [], events = [];
    const session = Object.freeze({ sessionId: 'project', model: { id: 'fixture' }, thinkingLevel: 'high', isStreaming: true });
    let closed = false, currentPreferences;
    const live = createLiveSession({
      bridge: { session, assertCurrentSession(id) { assert.equal(id, session.sessionId); }, abort: assert.fail, prompt: assert.fail },
      settings: {
        preferences: () => preferences, savePreferences: input => input,
        async credentials(id) {
          requested.push(id);
          return id === 'bailian' ? bailian : { apiKey: 'only-' + id };
        },
      },
      createSpeech(options) {
        currentPreferences = options.getPreferences;
        assert.deepEqual(options.credentials, local ? undefined : bailian);
        assert.deepEqual(options.synthesisCredentials, synthesisCredentials);
        return { async start() {}, close() { closed = true; } };
      },
      createVad: () => ({ close() {} }), notify: event => events.push(event),
    });
    try {
      await live.start({ callId: 'voice', sessionId: session.sessionId });
      assert.deepEqual(requested, local ? [provider] : external ? ['bailian', provider] : ['bailian']);
      live.savePreferences({ ...preferences, rate: 1.2 });
      if (local) {
        live.savePreferences({ ...preferences, localLanguage: 'zh' });
        assert.equal(currentPreferences().localLanguage, 'zh');
        live.savePreferences({ ...preferences, localLanguage: 'auto' });
        assert.equal(currentPreferences().localLanguage, 'auto');
      }
      assert.equal(closed, false);
      const changed = tts === 'doubao3' ? 'doubao' : external ? 'cosy' : 'minimax';
      live.savePreferences(local ? { ...preferences, asr: 'fun' } : switchSynthesis(preferences, changed));
      assert.equal(closed, true);
      assert.equal(events.at(-1).type, 'closed');
      assert.match(events.at(-1).error, /重新连接/);
    } finally { live.stop(); }
    count++;
  }
}
assert.equal(count, 20);
const v2 = switchSynthesis(liveDefaults, 'doubao'), v3 = switchSynthesis(v2, 'doubao3');
assert.equal(v3.voices.zh, 'multi_female_tuanzi_v3_uranus_bigtts');
assert.equal(v3.voices.yue, 'multi_female_cantonesefemalevoicedb_4_v3_uranus_bigtts');
assert.equal(v3.voices.en, 'multi_female_sarah_v3_uranus_bigtts');
assert.equal(isLivePreferences({ ...v3, voices: v2.voices }), false);
assert.equal(isLivePreferences({ ...v2, voices: v3.voices }), false);
for (const invalid of [{ asr: 'other' }, { tts: 'constructor' }, { voiceSets: { cosy: liveDefaults.voices } },
  { voiceSets: { doubao: liveDefaults.voices } }, { tts: 'minimax' }]) {
  assert.equal(isLivePreferences({ ...liveDefaults, ...invalid }), false);
}
assert.equal(new Set(allLiveVoices.map(v => v.id)).size, 48);
for (let i = 1; i <= 4; i++) {
  const path = new URL('../src/renderer/assets/live/' + (i === 4 ? 'doubao3/' : '') + 'voices-' + i + '.jpg', import.meta.url);
  const { width, height, format } = await sharp(fileURLToPath(path)).metadata();
  assert.equal(format, 'jpeg');
  assert.ok((i === 4 ? width === height : width / 4 === height / 3) && width >= 512);
}
console.log('PASS 20 voice routes, credential isolation, reconnect, background task, cancellation and portrait sheets');
