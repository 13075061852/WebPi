// Offline Web Audio fixtures. No microphone, network access or browser.
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { createLiveMedia } from '../src/renderer/js/live/live-media.mjs';
import { createLiveProcessor, maxPlaybackBytes } from '../src/renderer/js/live/live-processor.mjs';

function pcm(value, samples = 480) {
  const data = new DataView(new ArrayBuffer(samples * 2));
  for (let i = 0; i < samples; i++) data.setInt16(i * 2, value, true);
  return new Uint8Array(data.buffer);
}
const silence = bytes => bytes.every(v => v === 0);

{
  const frames = [];
  const engine = createLiveProcessor(frame => frames.push(frame));
  // Worklet renders 128 samples at a time, not multiples of 3 or of 20 ms.
  for (let i = 0; i < 375; i++) {
    const out = new Float32Array(128);
    engine.process(new Float32Array(128).fill(i < 8 ? -.5 : 0), out);
    assert.ok(silence(out), 'The microphone cannot reach the speakers');
  }
  assert.equal(frames.length, 50);
  assert.deepEqual(frames[0].bytes, pcm(-16384, 320));
  assert.ok(frames.every(f => f.bytes.byteLength === 640 && f.output === 0));
  assert.ok(frames.slice(2).every(f => silence(f.bytes)), 'Keep clocking silence after speech');
  const out = new Float32Array(960);
  engine.process(undefined, out);
  assert.ok(silence(frames.at(-1).bytes), 'A temporarily missing input is silence');
  engine.play(pcm(0));
  engine.process(undefined, new Float32Array(2880));
  assert.ok(frames.slice(-3).every(f => f.output === 0));
  const first = new Uint8Array(966);
  first.set(pcm(16384), 2);
  engine.play(first.subarray(2, 962));
  engine.play(pcm(-8192));
  engine.process(undefined, new Float32Array(1920));
  engine.process(undefined, out);
  assert.equal(out[0], .5);
  assert.equal(out[958], .5);
  engine.process(undefined, out);
  assert.equal(out[0], -.25);
  assert.equal(out[959], -.25);
  engine.process(undefined, out);
  assert.ok(silence(out), 'No delayed repetition after the end of the packet');
  engine.play(pcm(400, 24000 * 6));
  engine.play(pcm(900, 24000 * 4));
  const burst = new Float32Array(1920 + 48000 * 10);
  engine.process(undefined, burst);
  assert.equal(burst[1920], 400 / 32768);
  assert.equal(burst[1920 + 48000 * 6 - 2], 400 / 32768);
  assert.equal(burst[1920 + 48000 * 6], 900 / 32768);
  assert.equal(burst.at(-1), 900 / 32768, 'Faster-than-realtime speech plays in full, in order');
}

{
  const engine = createLiveProcessor(() => {});
  // IPC may deliver a backlog in one render quantum. Silence before and after
  // speech must neither delay its onset nor overwrite the pending reply.
  engine.play(pcm(0, 24000));
  for (let i = 0; i < 12; i++) engine.play(pcm(8192));
  for (let i = 0; i < 25; i++) engine.play(pcm(0));
  engine.play(pcm(-8192));
  const out = new Float32Array(48000);
  engine.process(undefined, out);
  assert.equal(out.indexOf(.25), 1920, 'Only the initial 40 ms jitter buffer delays speech');
  assert.equal(out.lastIndexOf(.25), 1920 + 12 * 960 - 2, 'All 240 ms of speech survive');
  assert.equal(out.indexOf(-.25), 1920 + 37 * 960, 'Preserve the full 500 ms pause');
  assert.ok(silence(out.subarray(1920 + 38 * 960)));

  // The same constraint applies to zeros inside a single large packet.
  const packet = pcm(0, 36000);
  packet.set(pcm(4096, 12000));
  engine.play(packet);
  engine.process(undefined, out);
  assert.equal(out[1920], .125);
  assert.equal(out[1920 + 24000 - 2], .125);
  assert.ok(silence(out.subarray(1920 + 24000)));
}

{
  const engine = createLiveProcessor(() => {});
  const full = pcm(4096, maxPlaybackBytes / 2);
  assert.ok(engine.play(full));
  assert.ok(engine.play(pcm(0)), 'Excess silence cannot overwrite a full queue');
  assert.equal(engine.play(pcm(8192)), false, 'Overflow is reported, never silently overwrites speech');
  const out = new Float32Array(1920 + 960);
  engine.process(undefined, out);
  assert.equal(out.at(-1), .125);
  assert.ok(engine.play(pcm(8192)), 'Space released by playback is reusable');
  engine.clear();
  assert.ok(engine.play(full));
  engine.clear();
  engine.process(undefined, out);
  assert.ok(silence(out), 'Clearing a full queue drops all remaining audio and startup delay');
}

{
  const frames = [];
  const engine = createLiveProcessor(frame => frames.push(frame));
  const input = (value, blocks) => engine.process(new Float32Array(960 * blocks).fill(value), new Float32Array(960 * blocks));
  input(.001, 12); // -60 dBFS, only 240 ms
  input(.0015, 1); // a quiet voice resets the timer
  input(.001, 25);
  assert.equal(frames.length, 38);
  assert.ok(frames.slice(0, 25).every(f => !silence(f.bytes)), 'Only consecutive quiet frames count');
  assert.ok(frames.slice(25).every(f => silence(f.bytes) && f.input === 0), 'Send true silence after 260 ms');
  const onset = new Float32Array(960);
  onset.fill(.006, 954);
  engine.process(onset, new Float32Array(960));
  assert.ok(frames.at(-1).bytes.at(-2) > 0, 'Keep a brief onset despite low frame RMS');
  input(.001, 15);
  assert.ok(silence(frames.at(-1).bytes));
  input(.0015, 25);
  assert.ok(frames.slice(-25).every(f => !silence(f.bytes)), 'Quiet speech resumes immediately and remains intact');
  assert.equal(frames.length, 79);
  assert.ok(frames.every(f => f.bytes.length === 640), 'The noise gate never stops the upload clock');
}

// Load the actual worklet class into a mock AudioWorkletGlobalScope.
let Worklet;
globalThis.AudioWorkletProcessor = class {
  port = { postMessage: (data, transfer) => this.send(structuredClone(data, { transfer })) };
};
globalThis.registerProcessor = (name, ctor) => { assert.equal(name, 'halo-live-pcm'); Worklet = ctor; };
await import('../src/renderer/js/live/live-processor.mjs?worklet');
delete globalThis.registerProcessor;
delete globalThis.AudioWorkletProcessor;

{
  // A local hint can be a false positive. With no acknowledgement from
  // the renderer both queued and newly arriving samples must play in order.
  const worklet = new Worklet();
  const events = [];
  worklet.send = data => events.push(data);
  const send = (type, bytes = undefined) => worklet.port.onmessage({ data: { type, bytes } });
  const render = (value, count) => {
    const out = new Float32Array(count);
    worklet.process([[new Float32Array(count).fill(value)]], [[out]]);
    return out;
  };
  send('start');
  send('play', pcm(8192, 480 * 6));
  render(.15, 960 * 4);
  assert.equal(events.filter(f => f.speechStart).length, 1);
  assert.ok(events.at(-1).output > 0, 'An unconfirmed hint does not zero the output meter');
  send('play', pcm(4096, 24000));
  const remaining = render(0, 960 * 5);
  assert.ok(remaining.subarray(0, 960 * 4 - 1).every(n => n > .1), 'Queued speech stays audible');
  assert.ok(remaining[960 * 3] > .245, 'Recover the original volume shortly after speech ends');
  assert.ok(Math.abs(remaining[960 * 4] - .125) < .001, 'The next packet plays at the expected sample');
  send('clear');
  assert.ok(silence(render(0, 960 * 5)), 'Explicit confirmation immediately discards the rest');
  send('play', pcm(-4096));
  assert.equal(render(0, 2880).at(-1), -.125);
}

{
  const hints = [];
  const engine = createLiveProcessor(frame => { if (frame.speechStart) hints.push(frame); });
  engine.play(pcm(8192, 24000 * 6));
  engine.process(undefined, new Float32Array(1920));
  const render = input => {
    const output = new Float32Array(input.length);
    engine.process(input, output);
    return output;
  };
  // Repeated clicks can have high RMS even when each impulse lasts just 1 ms.
  const clicks = Float32Array.from({ length: 48000 }, (_, i) => i % 960 < 48 ? .8 : 0);
  assert.ok(render(clicks).every(n => n === .25), 'Keyboard impulses do not lower the volume');
  for (const hz of [50, 440]) {
    const tone = Float32Array.from({ length: 48000 }, (_, i) => .2 * Math.sin(2 * Math.PI * hz * i / 48000));
    const output = render(tone);
    assert.ok(output.every(n => n > .1));
    assert.ok(output.subarray(960 * 8).every(n => n > .249), 'A steady tone cannot hold down the volume');
  }
  assert.equal(hints.length, 0, 'Do not signal speech for clicks or steady tones');
  const speech = Float32Array.from({ length: 48000 }, (_, i) =>
    (.18 + .08 * Math.sin(2 * Math.PI * 6 * i / 48000)) * Math.sin(2 * Math.PI * 180 * i / 48000));
  const output = render(speech);
  assert.equal(hints.length, 1);
  assert.ok(output[960 * 4] < .18 && output.every(n => n > .1), 'A plausible voice causes only reversible ducking');
  assert.ok(output.at(-1) > .249, 'Unconfirmed sustained input cannot keep TTS quiet indefinitely');
}

function fixture({ script = false, grant, resume, localRecognition = false } = {}) {
  const track = Object.assign(new EventTarget(), { enabled: true, stops: 0, stop() { this.stops++; } });
  const mediaDevices = { async getUserMedia(options) {
    assert.equal(options.video, false);
    assert.equal(options.audio.echoCancellation && options.audio.noiseSuppression, true);
    await grant?.();
    return { getTracks: () => [track], getAudioTracks: () => [track] };
  } };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices } });
  class Node extends EventTarget {
    connect(output) { this.output = output; }
    disconnect() { this.output = null; }
  }
  const source = new Node();
  let node;
  const context = {
    sampleRate: 48000, destination: {}, async resume() { await resume?.(); },
    async close() { this.closed = true; },
    createMediaStreamSource() { return source; },
    audioWorklet: { async addModule(url) {
      assert.ok(url.pathname.endsWith('/live-processor.mjs'));
      if (script) throw Error('file access denied');
    } },
    createScriptProcessor(size, input, output) {
      assert.deepEqual([size, input, output], [512, 1, 1]);
      node = new Node();
      node.process = (samples, out) => node.onaudioprocess({
        inputBuffer: { getChannelData: () => samples }, outputBuffer: { getChannelData: () => out },
      });
      return node;
    },
  };
  globalThis.AudioContext = class {
    constructor(options) { assert.equal(options.sampleRate, 48000); return context; }
  };
  globalThis.AudioWorkletNode = class extends Node {
    constructor(ctx, name, options) {
      super();
      assert.equal(ctx, context);
      assert.equal(name, 'halo-live-pcm');
      const processor = new Worklet(options);
      this.port = { postMessage: data => processor.port.onmessage({ data }), close() { this.closed = true; } };
      processor.send = data => this.port.onmessage({ data });
      this.process = (input, out) => processor.process([[input]], [[out]]);
      node = this;
    }
  };
  function audio(value, count = 960) {
    const out = new Float32Array(count);
    node.process(new Float32Array(count).fill(value), out);
    return out;
  }
  const states = [], errors = [], levels = [], frames = [], starts = [], playback = [];
  const call = createLiveMedia({
    localRecognition,
    onLevel: (...args) => levels.push(args), onState: state => states.push(state),
    onPlayback: bytes => playback.push(bytes),
    onSpeechStart: () => starts.push(frames.length),
    onError: error => errors.push(error), onAudio: bytes => frames.push(bytes),
  });
  return { call, source, context, track, states, errors, levels, frames, starts, playback, audio, get node() { return node; } };
}

mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
try {
  for (const script of [false, true]) {
    const f = fixture({ script });
    const { call, playback, audio } = f;
    await call.prepare();
    call.start();
    const start = pcm(500);
    call.play(start.subarray(0, 23));
    call.play(start.subarray(23));
    call.play(pcm(0));
    call.play(pcm(-500, 3));
    audio(0, 1920);
    assert.deepEqual(playback, [], 'Buffering alone does not move captions');
    call.mute(true);
    audio(0, 960 * 8);
    assert.deepEqual(playback, [960, 1920, 1926], 'Include pauses and the short tail, then freeze on underrun');
    call.play(pcm(0));
    audio(0);
    assert.equal(playback.at(-1), 2886, 'Skipped leading silence advances the original PCM offset');

    let delayed;
    if (!script) {
      const receive = f.node.port.onmessage;
      f.node.port.onmessage = event => { delayed = () => receive(event); };
      call.play(pcm(3000));
      audio(0, 2880);
      f.node.port.onmessage = receive;
    }
    call.clear();
    playback.length = 0;
    delayed?.();
    assert.deepEqual(playback, [], 'Ignore worklet progress posted before clear');
    call.play(pcm(1000, 960));
    const gap = maxPlaybackBytes + 2;
    call.play(new Uint8Array(gap));
    call.play(pcm(900));
    audio(0, 960 * 5);
    assert.deepEqual(playback, [960, 1920 + gap, 2880 + gap], 'Skipped silence cannot jump ahead of buffered speech');
    call.clear();
    call.play(pcm(600));
    call.play(new Uint8Array(maxPlaybackBytes));
    call.clear();
    call.play(pcm(300, 1));
    audio(0, 2880);
    assert.equal(playback.at(-1), 2, 'Clear drops deferred skips and resets the playhead');
    call.close();
  }
  for (const script of [false, true]) {
    const f = fixture({ script, localRecognition: true });
    await f.call.prepare();
    f.call.start();
    f.audio(.0005, 960 * 40);
    assert.equal(f.frames.length, 40);
    assert.ok(f.frames.every(bytes => !silence(bytes)), 'Keep very quiet local PCM for the recognizer');
    f.call.mute(true);
    f.audio(.4);
    assert.ok(silence(f.frames.at(-1)));
    f.call.close();
  }
  for (const script of [false, true]) {
    const f = fixture({ script });
    const { call, track, states, levels, frames, errors, source, context, audio } = f;
    await call.prepare();
    assert.equal(!!f.node.port, !script, 'Both worklet and fallback paths must run');
    assert.equal(track.enabled, false);
    assert.equal(source.output, undefined);
    audio(.5);
    assert.equal(frames.length, 0, 'No upload before server acceptance');
    call.start();
    assert.deepEqual(states, ['connecting', 'connected']);
    assert.ok(track.enabled && source.output === f.node && f.node.output === context.destination);
    call.play(pcm(16384, 4800));
    audio(0, 1920);
    const response = audio(.125);
    assert.equal(response[0], .5);
    assert.deepEqual(frames.at(-1), pcm(4096, 320));
    assert.deepEqual(levels.at(-1), [.625, 1], 'Simultaneous capture and playback');
    assert.equal(audio(0)[0], .5, 'One short sound cannot cut off a reply');
    audio(.1, 1920);
    const ducked = audio(.1).at(-1);
    assert.ok(ducked > .2 && ducked < .3, 'Keep speech audible while checking a possible interruption');
    audio(.5, 300);
    call.mute(true);
    assert.equal(track.enabled, false);
    audio(.5, 660);
    assert.ok(silence(frames.at(-1)), 'Clear partial blocks immediately on mute');
    assert.equal(levels.at(-1)[0], 0);
    assert.ok(levels.at(-1)[1] > 0);
    const before = frames.length;
    audio(.5, 2880);
    assert.equal(frames.length, before + 3);
    assert.ok(frames.slice(-3).every(silence));
    assert.deepEqual(f.starts, [], 'Neither a short noise nor the muted microphone can interrupt');
    call.mute(false);
    assert.equal(track.enabled, true);
    audio(.1);
    assert.ok(!silence(frames.at(-1)));
    call.close(); call.close();
    assert.equal(track.stops, 1);
    assert.ok(context.closed && !source.output && !f.node.output);
    assert.ok(script ? f.node.onaudioprocess === null : f.node.port.closed);
    mock.timers.tick(60000);
    assert.deepEqual(errors, []);
  }
  for (const script of [false, true]) {
    const f = fixture({ script });
    const { call, audio, starts, frames, levels, errors } = f;
    call.clear();
    await call.prepare();
    call.start();
    call.play(pcm(16384, 24000 * 8));
    audio(0, 1920);
    assert.equal(audio(.041, 960 * 8).at(-1), .5, 'Moderate residual echo does not interrupt');
    audio(.25);
    audio(0, 960 * 3);
    const hiss = Float32Array.from({ length: 960 * 6 }, (_, i) => i % 6 < 3 ? .2 : -.2);
    f.node.process(hiss, new Float32Array(hiss.length));
    assert.deepEqual(starts, [], 'A transient and high-frequency noise cannot interrupt');

    const before = frames.length;
    audio(.14, 960 * 3);
    assert.equal(starts.length, 0);
    audio(.14);
    assert.equal(starts.length, 1, 'Signal a possible interruption after 80 ms');
    const continued = audio(.14, 960 * 20);
    assert.ok(continued.every(n => n > .2), 'The media layer cannot cancel TTS on a local hint');
    assert.ok(continued.at(-1) > .49, 'Sustained unconfirmed input cannot hold down the volume');
    assert.ok(levels.at(-1)[1] > 0);
    assert.equal(frames.length, before + 24);
    assert.ok(frames.slice(before).every(bytes => !silence(bytes)), 'Keep uploading during interruption');
    audio(0, 960 * 10);
    audio(.1, 960 * 8);
    assert.equal(starts.length, 1, 'Do not repeat interruptions on a short pause');
    audio(0, 960 * 25);
    audio(.1, 960 * 5);
    assert.equal(starts.length, 2, 'A new utterance can signal again');
    call.clear();
    assert.ok(silence(audio(0, 960 * 5)), 'Only a confirmed interruption clears queued speech');

    call.mute(true);
    call.play(pcm(-8192, 24000));
    const fresh = audio(.2, 1920 + 961);
    assert.equal(fresh.at(-1), -.25, 'New TTS after an interruption is accepted');
    call.clear(); call.clear();
    assert.ok(silence(audio(.2, 960 * 10)), 'Manual clear stops mid-sample while the microphone is muted');
    assert.equal(starts.length, 2);
    call.play(Uint8Array.of(37));
    call.clear();
    const split = pcm(4096);
    call.play(split.subarray(0, 381));
    call.play(split.subarray(381));
    const restarted = audio(0, 1920 + 960);
    assert.equal(restarted[1920], .125);
    assert.equal(restarted.at(-1), .125);
    assert.ok(restarted.subarray(1920).every(n => n === .125), 'Reassemble PCM split mid-sample without mixing turns');
    call.close(); call.clear();
    assert.deepEqual(errors, []);
  }
  for (const script of [false, true]) {
    const { call, track, errors } = fixture({ script });
    await call.prepare(); call.start();
    call.play(pcm(800, maxPlaybackBytes / 2));
    call.play(pcm(900));
    assert.match(errors[0], /播放队列已满/);
    assert.equal(track.stops, 1);
  }
  {
    const permission = Promise.withResolvers();
    const { call, track } = fixture({ grant: () => permission.promise });
    const opening = call.prepare();
    call.close();
    await assert.rejects(opening, { name: 'AbortError' });
    permission.resolve();
    await flush();
    assert.equal(track.stops, 1, 'Late permission grant must release the microphone');
  }
  {
    const { call } = fixture({ grant() { throw new DOMException('denied', 'NotAllowedError'); } });
    await assert.rejects(call.prepare(), /麦克风访问被拒绝/);
  }
  {
    const { call, track, context } = fixture({ resume: () => new Promise(() => {}) });
    const opening = call.prepare();
    await flush();
    mock.timers.tick(8000);
    await assert.rejects(opening, /播放/);
    assert.ok(context.closed && track.stops);
  }
  for (const mode of ['device', 'processor', 'timeout']) {
    const f = fixture();
    await f.call.prepare();
    f.call.start();
    if (mode === 'device') f.track.dispatchEvent(new Event('ended'));
    if (mode === 'processor') f.node.dispatchEvent(new Event('processorerror'));
    mock.timers.tick(10000);
    assert.equal(f.errors.length, 1);
    assert.ok(f.context.closed && f.track.stops);
  }
} finally {
  mock.timers.reset();
}
console.log('PASS offline Live PCM clocks, worklet, fallback, speech interruption, mute, startup cancellation and cleanup');
