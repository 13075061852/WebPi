import assert from 'node:assert/strict';
import { Socket } from './helpers/live-socket.mjs';
import { mock } from 'node:test';
import { createLiveSpeech, previewLiveVoice } from '../src/main/live/live-speech.mjs';
import { liveDefaults, liveLanguages, switchSynthesis } from '../src/shared/live-voices.mjs';

const credentials = { workspaceId: 'llm-offline', apiKey: 'sk-fixture-secret' };
function fixture(preferences = liveDefaults) {
  const sockets = [], log = [], errors = [];
  const speech = createLiveSpeech({
    credentials, preferences,
    createSocket(input) {
      assert.deepEqual(input, credentials);
      const socket = new Socket();
      sockets.push(socket);
      return socket;
    },
    onPartial: text => log.push(['partial', text]),
    onUnconfirmed: text => log.push(['draft', text]),
    onSpeechStart: () => log.push(['start']),
    onFinal: text => log.push(['final', text]),
    onError: text => errors.push(text),
  });
  const ready = speech.start();
  const asr = sockets[0];
  asr.open();
  return { speech, ready, asr, sockets, errors, log };
}

function preview(preferences = liveDefaults, signal = undefined) {
  const sockets = [];
  const result = previewLiveVoice({
    credentials, preferences, signal,
    createSocket(input) {
      assert.deepEqual(input, credentials);
      const socket = new Socket();
      sockets.push(socket);
      return socket;
    },
  });
  return { result, sockets, tts: sockets[0] };
}

{
  const {speech, ready, asr, sockets, log, errors} = fixture();
  assert.equal(speech.start(), ready);
  assert.match(asr.id, /^[a-f0-9-]{36}$/);
  assert.deepEqual(asr.sent[0], {
    header: {action: 'run-task', task_id: asr.id, streaming: 'duplex'},
    payload: {task_group: 'audio', task: 'asr', function: 'recognition', model: 'fun-asr-realtime',
      parameters: {format: 'pcm', sample_rate: 16000, heartbeat: true, max_sentence_silence: 450}, input: {}},
  });
  speech.audio(new Uint8Array(640));
  asr.event('task-started', {}, 'another-task');
  asr.event('task-started');
  await ready;
  speech.audio(new Uint8Array(320));
  const frame = new Uint8Array(640);
  for (let i = 0; i < 4; i++) speech.audio(frame.fill(i + 1));
  assert.equal(asr.sent.length, 1);
  speech.audio(frame.fill(5));
  for (let i = 0; i < 5; i++) speech.audio(frame.fill(0));
  assert.deepEqual(asr.sent[1], Buffer.concat([1,2,3,4,5].map(n => Buffer.alloc(640,n))));
  assert.deepEqual(asr.sent[2], Buffer.alloc(3200), 'preserve pauses inside an active utterance');
  asr.sentence({heartbeat:true,sentence_id:0,text:'心跳'});
  asr.sentence({sentence_id:1,sentence_begin:true,text:''});
  for (const text of ['一', '一', '一起吃', '一起看']) asr.sentence({sentence_id:1, text, sentence_end:false});
  for (let i = 0; i < 2; i++) asr.sentence({sentence_id:1, text:'一起看。', sentence_end:true});
  asr.sentence({sentence_id:2, text:'这个'});
  asr.sentence({sentence_id:1, text:'stale'});
  asr.sentence({sentence_id:2, text:'这个项目。',sentence_end:true});
  assert.deepEqual(log, [
    ['start'], ['partial','一'], ['partial','一起吃'], ['partial','一起看'], ['final','一起看。'],
    ['start'], ['partial','这个'], ['final','这个项目。'],
  ]);

  const audio = [];
  const onAudio = chunk => audio.push(chunk);
  const first = speech.speak('测试 Hello', {onAudio});
  const tts = sockets[1];
  tts.open();
  const id = tts.id;
  assert.notEqual(id, asr.id);
  assert.equal(tts.sent.length, 1);
  assert.deepEqual(tts.sent[0].payload, {task_group: 'audio', task: 'tts', function: 'SpeechSynthesizer',
    model: 'cosyvoice-v3-flash', input: {}, parameters: {text_type: 'PlainText', voice:'longxiaochun_v3',
      format:'pcm', sample_rate:24000, rate:1, volume:50}});
  tts.event('task-started');
  assert.deepEqual(tts.sent.map(item => item.header), ['run-task','continue-task','finish-task']
    .map(action => ({action, task_id:id, streaming:'duplex'})));
  assert.deepEqual(tts.sent[1].payload.input, {text:'测试 Hello'});
  tts.pcm([1, 2]);
  tts.event('result-generated', {output:{type:'sentence-end'}});
  tts.pcm([3, 4]);
  tts.event('task-finished');
  await first;
  assert.deepEqual(audio, [new Uint8Array([1,2]), new Uint8Array([3,4])]);
  const controller = new AbortController();
  const second = speech.speak('Still speaking', {signal:controller.signal,onAudio,
    preferences:{...liveDefaults,language:'en',rate:.5,volume:100}});
  assert.equal(sockets.length, 2, 'only serial, completed synthesis tasks can share a socket');
  assert.notEqual(tts.id, id);
  assert.deepEqual(tts.sent.at(-1).payload.parameters, {...tts.sent[0].payload.parameters,
    voice:liveDefaults.voices.en, rate:.5, volume:100});
  tts.event('task-finished', {}, id);
  tts.event('task-started');
  tts.pcm([5,6]);
  controller.abort();
  await assert.rejects(second, {name:'AbortError'});
  assert.equal(tts.readyState,3);
  const preferences = {...liveDefaults, voices:{...liveDefaults.voices,zh:'longhua_v3'},rate:2,volume:1};
  const third = speech.speak('接着说', {onAudio,preferences});
  preferences.voices.zh = liveDefaults.voices.zh;
  preferences.rate = 1;
  const replacement = sockets[2];
  replacement.open();
  assert.deepEqual(replacement.sent[0].payload.parameters, {...tts.sent[0].payload.parameters,
    voice:'longhua_v3', rate:2, volume:1});
  replacement.event('task-started');
  tts.pcm([7,8]);
  tts.event('task-finished');
  replacement.pcm([9,10]);
  replacement.event('task-finished');
  await third;
  await speech.speak('静音', {onAudio,preferences:{...liveDefaults,volume:0}});
  await assert.rejects(speech.speak('不应发出', {onAudio,preferences:{...liveDefaults,rate:2.1}}), /设置/);
  assert.equal(replacement.sent.length, 3, 'invalid or muted speech must not start another task');
  assert.equal(sockets.length, 3);
  assert.deepEqual(audio.slice(2), [new Uint8Array([5,6]),new Uint8Array([9,10])]);
  assert.deepEqual(errors, []);
  speech.close();
  speech.close();
  assert.equal(asr.sent.at(-1).header.action, 'finish-task');
  assert.ok(sockets.every(ws => ws.readyState === 3));
  asr.sentence({sentence_id:3,text:'late',sentence_end:true});
  assert.equal(log.length,8);
  assert.deepEqual(errors, []);
}

for (const model of ['cosy', 'qwen']) {
  const { speech, ready, asr, sockets } = fixture(switchSynthesis(liveDefaults, model));
  asr.event('task-started');
  await ready;
  const timings = [], sentences = [];
  const stream = speech.openStream({
    onAudio: (bytes, sentence) => sentences.push([bytes.length, sentence.text]),
    onAlignment: words => timings.push(words),
  });
  stream.write('你好。再见。明天。');
  const done = stream.finish(), tts = sockets[1];
  tts.open();
  assert.equal(tts.sent[0].payload.parameters.word_timestamp_enabled, true);
  tts.event('task-started');
  const word = (text, begin_index, begin_time, end_time) => ({ text, begin_index, begin_time, end_time });
  const report = (type, index, words, original_text = undefined) =>
    tts.event('result-generated', { output: { type, original_text, sentence: { index, words } } });
  const first = word('你', 0, 0, 200);
  report('sentence-begin', 0, [first], '你好。');
  assert.deepEqual(timings, [[{ word: '你', startTime: 0, endTime: .2 }]]);
  report('sentence-synthesis', 0, [first]);
  tts.pcm(Buffer.alloc(24000));
  report('sentence-end', 0, [first, word('好', 1, 250, 440)]);
  report('sentence-begin', 1, [], '再见。');
  tts.pcm(Buffer.alloc(24000));
  report('sentence-end', 1, [null, word('再', 0, 40, 200), word('见', 1, 210, 500)]);
  report('sentence-begin', 2, [word('明', 0, 1050, 1200)], '明天。');
  report('sentence-end', 1, [word('过期', 2, 240, 300)]);
  report('sentence-synthesis', 2, 'invalid');
  report('sentence-synthesis', 2, [word('明', 0, 1050, 1200), word('天', 1, 1210, 1400),
    word('无效', 2, 100, 10), word('无效', 3, '1500', 1690)]);
  tts.pcm(Buffer.alloc(24000));
  tts.event('task-finished');
  await done;
  assert.deepEqual(sentences, [[24000, '你好。'], [24000, '再见。'], [24000, '明天。']]);
  assert.deepEqual(timings.slice(1), [
    [{ word: '好', startTime: .25, endTime: .44 }],
    [{ word: '再', startTime: .54, endTime: .7 }, { word: '见', startTime: .71, endTime: 1 }],
    [{ word: '明', startTime: 1.05, endTime: 1.2 }],
    [{ word: '天', startTime: 1.21, endTime: 1.4 }],
  ]);
  speech.close();
}

{
  const tts = new Socket();
  let attempts = 0;
  const speech = createLiveSpeech({credentials,createSocket() {
    if (++attempts === 1) throw Error(credentials.apiKey);
    return tts;
  }});
  speech.warmup();
  speech.warmup();
  tts.open();
  speech.close();
  speech.warmup();
  assert.equal(attempts,2);
  assert.deepEqual(tts.sent,[]);
  assert.equal(tts.readyState,3);
}
{
  const {speech, ready, asr, sockets, errors} = fixture();
  const idle = new AbortController();
  speech.warmup();
  speech.warmup({signal:idle.signal});
  assert.equal(sockets.length,2);
  const tts = sockets[1];
  tts.open();
  assert.deepEqual(tts.sent, [], 'a warm connection must not request synthesis');
  asr.event('task-started');
  await ready;
  const audio = [];
  const stream = speech.openStream({onAudio:bytes => audio.push(...bytes),
    preferences:{...liveDefaults,language:'ja',rate:1.5}});
  idle.abort();
  assert.equal(tts.sent[0].header.action,'run-task');
  assert.equal(tts.sent[0].payload.parameters.voice,liveDefaults.voices.ja);
  assert.equal(tts.sent[0].payload.parameters.rate,1.5);
  stream.write('こんにちは、');
  stream.write('今日は');
  speech.warmup();
  assert.throws(() => speech.openStream({onAudio:()=>{}}), /尚未就绪/);
  assert.equal(tts.sent.length,1);
  tts.event('task-started');
  tts.event('task-started');
  tts.pcm([1,2]);
  assert.deepEqual(audio,[1,2], 'play audio while the next text is still being generated');
  stream.write('何をしましょうか？');
  const complete = stream.finish();
  assert.equal(stream.finish(),complete);
  stream.write('late');
  assert.deepEqual(tts.sent.map(frame => frame.header.action),
    ['run-task','continue-task','continue-task','continue-task','finish-task']);
  assert.equal(new Set(tts.sent.map(frame => frame.header.task_id)).size,1);
  assert.deepEqual(tts.sent.slice(1,4).map(frame => frame.payload.input.text),['こんにちは、','今日は','何をしましょうか？']);
  tts.pcm([3,4]);
  tts.event('task-finished');
  await complete;
  assert.deepEqual(audio,[1,2,3,4]);
  assert.equal(sockets.length,2);
  assert.deepEqual(errors,[]);
  speech.close();
  assert.equal(tts.readyState,3);
}
{
  const {speech, ready, asr, sockets, errors} = fixture();
  asr.event('task-started');
  await ready;
  speech.warmup();
  const pending = sockets[1];
  const stream = speech.openStream({onAudio:()=>{}});
  assert.equal(sockets.length,2, 'claim the pending handshake');
  stream.write('在连接前');
  stream.write('就说完了。');
  const complete = stream.finish();
  pending.emit('error',Error('socket failure ' + credentials.apiKey));
  assert.equal(pending.readyState,3);
  assert.equal(sockets.length,3);
  pending.emit('open');
  assert.deepEqual(pending.sent,[]);
  const fresh = sockets[2];
  fresh.open();
  assert.equal(fresh.sent.length,1);
  fresh.event('task-started');
  assert.deepEqual(fresh.sent.map(frame => frame.header.action),['run-task','continue-task','continue-task','finish-task']);
  fresh.pcm([0,1]);
  fresh.event('task-finished');
  await complete;
  const failed = speech.openStream({onAudio:()=>{}});
  failed.write('不得重发');
  fresh.emit('error', Error('401 ' + credentials.apiKey));
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(failed.finish(), error => /鉴权/.test(error.message) && !error.message.includes(credentials.apiKey));
  assert.equal(sockets.length,3, 'never replay a task that might already have been accepted');
  assert.deepEqual(errors,[]);
  speech.close();
}
{
  const {speech, ready, asr, sockets, errors} = fixture();
  asr.event('task-started');
  await ready;
  const audio = [];
  const onAudio = bytes => audio.push(...bytes);
  const muted = speech.openStream({onAudio,preferences:{...liveDefaults,volume:0}});
  muted.write('无声');
  await muted.finish();
  assert.equal(sockets.length,1);
  const controller = new AbortController();
  const abandoned = speech.openStream({signal:controller.signal,onAudio});
  abandoned.write('不再朗读');
  controller.abort();
  assert.equal(sockets[1].readyState,3);
  await new Promise(resolve => setImmediate(resolve));
  const next = speech.openStream({onAudio});
  next.write('继续');
  const tts = sockets[2];
  tts.open();
  tts.event('task-started');
  sockets[1].emit('open');
  sockets[1].pcm([5,6]);
  abandoned.write('旧连接');
  await assert.rejects(abandoned.finish(),{name:'AbortError'});
  assert.deepEqual(sockets[1].sent,[]);
  assert.equal(tts.sent.length,2);
  assert.deepEqual(tts.sent[1].payload.input,{text:'继续'});
  tts.pcm([7,8]);
  speech.close();
  await assert.rejects(next.finish(),{name:'AbortError'});
  tts.pcm([9,10]);
  assert.deepEqual(audio,[7,8]);
  assert.deepEqual(errors,[]);
  assert.ok(sockets.every(ws => ws.readyState === 3));
}
{
  const {speech, ready, asr, sockets, errors} = fixture();
  const controller = new AbortController();
  speech.warmup({signal:controller.signal});
  controller.abort();
  assert.equal(sockets[1].readyState,3);
  speech.warmup({signal:controller.signal});
  assert.equal(sockets.length,2);
  speech.warmup();
  sockets[2].emit('error',Error(credentials.apiKey));
  assert.equal(sockets[2].readyState,3);
  assert.equal(asr.readyState,1);
  speech.warmup();
  asr.close();
  await assert.rejects(ready,/断开/);
  assert.deepEqual(errors,[]);
  assert.ok(sockets.slice(1).every(ws => !ws.sent.length && ws.readyState === 3));
}

for (const {id, sample} of liveLanguages) {
  const preferences = {...liveDefaults, language:id, rate:1.25, volume:76};
  const {result, sockets, tts} = preview(preferences);
  tts.open();
  tts.event('task-started');
  assert.deepEqual(tts.sent.map(frame => frame.payload), [
    {task_group:'audio', task:'tts', function:'SpeechSynthesizer', model:'cosyvoice-v3-flash', input:{},
      parameters:{voice:preferences.voices[id], rate:1.25, volume:76, text_type:'PlainText', format:'pcm', sample_rate:24000}},
    {input:{text:sample}}, {input:{}},
  ]);
  assert.ok(!Object.values(credentials).some(value => JSON.stringify(tts.sent).includes(value)));
  tts.pcm([0,1]);
  tts.pcm([2,3]);
  tts.event('task-finished');
  assert.deepEqual(await result, new Uint8Array([0,1,2,3]));
  assert.equal(sockets.length,1, 'a preview must not start recognition or open a second connection');
  assert.equal(tts.readyState,3);
}
{
  const muted = preview({...liveDefaults,volume:0});
  assert.deepEqual(await muted.result, new Uint8Array());
  assert.equal(muted.sockets.length, 0);
  const invalid = preview({...liveDefaults, voices:{...liveDefaults.voices,zh:credentials.apiKey}});
  await assert.rejects(invalid.result, error => /设置/.test(error.message) && !error.message.includes(credentials.apiKey));
  assert.equal(invalid.sockets.length, 0);
  const controller = new AbortController();
  const current = preview(liveDefaults,controller.signal);
  current.tts.open();
  current.tts.event('task-started');
  current.tts.pcm([0,1]);
  controller.abort();
  assert.equal(current.tts.readyState,3);
  current.tts.pcm([2,3]);
  current.tts.event('task-finished');
  await assert.rejects(current.result, {name:'AbortError'});
  const aborted = preview(liveDefaults,controller.signal);
  await assert.rejects(aborted.result, {name:'AbortError'});
  assert.equal(aborted.sockets.length,0);
}
{
  const controller = new AbortController();
  const {result, tts} = preview(liveDefaults,controller.signal);
  tts.open();
  tts.event('task-started');
  tts.pcm([0,1]);
  tts.event('task-finished');
  controller.abort();
  await assert.rejects(result, {name:'AbortError'}, 'do not hand off a superseded preview');
  assert.equal(tts.readyState,3);
  const failed = preview();
  failed.tts.emit('error',Error('401 ' + credentials.apiKey));
  await assert.rejects(failed.result, error => /鉴权/.test(error.message) && !error.message.includes(credentials.apiKey));
  assert.equal(failed.tts.readyState,3);
}
for (const extra of [0, 2]) {
  const {result, tts} = preview();
  tts.open();
  tts.event('task-started');
  tts.pcm(Buffer.alloc(720000));
  tts.pcm(Buffer.alloc(720000 + extra));
  tts.event('task-finished');
  if (extra) await assert.rejects(result, /响应异常/);
  else assert.equal((await result).byteLength, 1440000);
  assert.equal(tts.readyState,3);
}

{
  const {speech, ready, asr, sockets, errors} = fixture();
  asr.event('task-started');
  await ready;
  const secret = credentials.apiKey;
  const synthesis = speech.speak('测试', {onAudio:()=>{}});
  const tts = sockets[1];
  tts.open();
  tts.event('task-failed', {message:secret});
  await assert.rejects(synthesis, error => !error.message.includes(secret) && /语言输出/.test(error.message));
  assert.deepEqual(errors, [], 'TTS failure must not end recognition');
  const interrupted = speech.speak('还没连接', {onAudio:()=>{}});
  asr.emit('error', Error('401 ' + secret));
  await assert.rejects(interrupted, {name:'AbortError'});
  assert.equal(errors.length,1);
  assert.match(errors[0], /鉴权/);
  assert.ok(!errors[0].includes(secret));
  assert.ok(sockets.every(ws => ws.readyState === 3));
}

{
  const {ready, asr, errors} = fixture();
  asr.close();
  await assert.rejects(ready, /断开/);
  assert.deepEqual(errors, []);
}
{
  const {ready, asr, speech, errors} = fixture();
  asr.event('task-started');
  await ready;
  asr.bufferedAmount = 70000;
  for (let i = 0; i < 10; i++) speech.audio(new Uint8Array(640));
  assert.equal(errors.length, 1);
  assert.match(errors[0], /拥堵/);
  assert.equal(asr.readyState, 3);
}
mock.timers.enable({apis:['setInterval','setTimeout']});
try {
  {
    const {speech, ready, asr, sockets, errors, log} = fixture();
    asr.event('task-started');
    await ready;
    speech.standby();
    mock.timers.tick(4500);
    assert.equal(asr.sent.length, 1, 'Short pauses keep ASR ready without uploading idle PCM');
    for (let i = 1; i <= 7; i++) speech.audio(Buffer.alloc(640, i));
    mock.timers.tick(800);
    assert.equal(asr.readyState, 1, 'Wake cancels the old standby timer');
    asr.sentence({ sentence_id: 5, text: '上一句', sentence_end: true });
    speech.standby();
    assert.deepEqual(asr.sent.at(-1), Buffer.concat([Buffer.alloc(640,6),Buffer.alloc(640,7),Buffer.alloc(1920)]));
    mock.timers.tick(60000);
    assert.equal(asr.sent.at(-1).header.action, 'finish-task');
    assert.equal(asr.readyState, 3);
    assert.equal(sockets.length, 1, 'Sleeping does not periodically reconnect');
    assert.deepEqual(errors, []);

    const expected = [];
    for (let i = 0; i < 145; i++) {
      const frame = Buffer.alloc(640, i);
      expected.push(frame);
      speech.audio(frame);
    }
    const next = sockets[1];
    assert.equal(next.sent.length, 0, 'Buffer microphone data during the handshake');
    next.open();
    assert.notEqual(asr.id, next.id);
    asr.sentence({ sentence_id: 6, text: '旧连接指令', sentence_end: true });
    next.event('task-started');
    assert.equal(next.sent.length, 3, 'Do not flood the new socket with the whole backlog');
    // Frames captured after reconnect must not overtake older ones.
    for (let i = 145; i < 165; i++) {
      const frame = Buffer.alloc(640, i);
      expected.push(frame);
      speech.audio(frame);
      mock.timers.tick(20);
    }
    assert.deepEqual(Buffer.concat(next.sent.slice(1)), Buffer.concat(expected));
    const sentence = (text, sentence_end) => next.event('result-generated', {
      output: { sentence: { sentence_id: 0, text, sentence_end } },
    }, next.sent[0].header.task_id);
    sentence('等一下', false);
    assert.equal(speech.pending, true);
    speech.standby();
    mock.timers.tick(5100);
    assert.equal(next.readyState, 1, 'Do not lose a delayed final, even on mute');
    sentence('等一下。', true);
    assert.equal(speech.pending, false);
    mock.timers.tick(5000);
    assert.equal(next.readyState, 3);
    assert.deepEqual(log.filter(e => e[0] === 'final'), [['final','上一句'], ['final','等一下。']]);

    const clip = speech.speak('任务完成', { onAudio() {} });
    const [warmAsr, tts] = sockets.slice(2);
    warmAsr.open();
    assert.deepEqual(warmAsr.sent, [], 'Barge-in preconnect must not start or feed ASR');
    tts.open();
    tts.event('task-started');
    tts.pcm([1,2]);
    speech.audio(Buffer.alloc(640, 4));
    assert.equal(warmAsr.sent[0].header.action, 'run-task');
    tts.event('task-finished');
    await clip;
    speech.close();
    warmAsr.event('task-started');
    assert.equal(warmAsr.readyState, 3);
    assert.equal(warmAsr.sent.length, 1, 'Do not upload buffered speech after hangup');
    assert.deepEqual(errors, []);
  }
  {
    const {speech, ready, asr, log} = fixture();
    asr.event('task-started');
    await ready;
    asr.sentence({sentence_id: 0, sentence_begin: true, text: ''});
    assert.equal(speech.pending, true);
    speech.standby();
    mock.timers.tick(5100);
    asr.sentence({sentence_id: 0, sentence_end: true, text: '停'});
    assert.deepEqual(log.at(-1), ['final', '停']);
    asr.sentence({sentence_id: 1, sentence_begin: true, text: ''});
    mock.timers.tick(8010);
    assert.equal(speech.pending, false, 'An empty speech onset cannot hold recognition open indefinitely');
    asr.sentence({sentence_id: 1, sentence_end: true, text: '过期的指令'});
    assert.equal(log.filter(e => e[0] === 'final').length, 1);
    speech.close();
  }
  {
    const {speech, ready, asr, sockets, errors} = fixture();
    asr.event('task-started');
    await ready;
    speech.standby();
    asr.close();
    assert.deepEqual(errors, [], 'Idle socket expiry must not end the call');
    for (let i = 0; i < 410; i++) speech.audio(Buffer.alloc(640, 7));
    assert.equal(sockets[1].readyState, 3);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /重说/, 'Reject an overlong handshake rather than transcribing only the tail');
  }
  const warm = fixture();
  warm.asr.event('task-started');
  await warm.ready;
  warm.speech.warmup();
  warm.sockets[1].open();
  mock.timers.tick(12001);
  assert.equal(warm.sockets[1].readyState,3);
  assert.deepEqual(warm.sockets[1].sent,[]);
  assert.equal(warm.asr.readyState,1);
  warm.speech.close();
  const delayed = preview();
  delayed.tts.open();
  delayed.tts.event('task-started');
  mock.timers.tick(16000);
  delayed.tts.pcm([0,1]);
  mock.timers.tick(14001);
  await assert.rejects(delayed.result, /试听超时/);
  assert.equal(delayed.tts.readyState,3);
  const provisional = fixture();
  provisional.asr.event('task-started');
  await provisional.ready;
  provisional.asr.sentence({ sentence_id: 4, text: '确认前不能执行' });
  mock.timers.tick(8001);
  assert.deepEqual(provisional.log.at(-1), ['draft', '确认前不能执行']);
  provisional.asr.sentence({ sentence_id: 4, text: '迟到指令', sentence_end: true });
  provisional.asr.sentence({ sentence_id: 5, text: '第二句' });
  provisional.asr.sentence({ sentence_id: 5, text: '', sentence_end: true });
  provisional.asr.sentence({ sentence_id: 6, text: '第三句' });
  provisional.asr.sentence({ sentence_id: 7, text: '第四句', sentence_end: true });
  assert.deepEqual(provisional.log.filter(([event]) => event === 'final' || event === 'draft'),
    [['draft', '确认前不能执行'], ['draft', '第二句'], ['draft', '第三句'], ['final', '第四句']]);
  provisional.speech.close();
  const pending = fixture();
  mock.timers.tick(20001);
  await assert.rejects(pending.ready, /超时/);
  assert.equal(pending.asr.readyState, 3);
  const {ready, asr, speech, sockets, errors} = fixture();
  asr.event('task-started');
  await ready;
  const failed = speech.speak('连接超时', {onAudio:()=>{}});
  sockets[1].open();
  sockets[1].event('task-started');
  const silence = new Uint8Array(640);
  // Simulate a continuous stream bypassing the microphone gate to test the
  // active network watchdog and an independent TTS failure.
  for (let i = 0; i < 3000; i++) { speech.audio(silence); mock.timers.tick(20); }
  await assert.rejects(failed, /超时/);
  assert.equal(sockets[1].readyState, 3);
  assert.equal(asr.readyState, 1);
  assert.equal(asr.sent.length, 601);
  asr.offline = true;
  for (let i = 0; i < 1500; i++) { speech.audio(silence); mock.timers.tick(20); }
  assert.equal(errors.length, 1);
  assert.match(errors[0], /超时/);
  assert.equal(asr.readyState, 3);
} finally {
  mock.timers.reset();
}
console.log('PASS Fun-ASR framing, speech boundaries, CosyVoice streaming, warmup, preview, barge-in and redaction');
