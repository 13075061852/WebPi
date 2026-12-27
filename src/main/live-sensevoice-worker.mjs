import { createRequire } from 'node:module';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';

// This worker is the only place the native addon loads. Neither model loading
// nor a synchronous decode can block Electron's event loop or the TTS socket.
const require = createRequire(import.meta.url);
const sherpa = require('sherpa-onnx-node');
const sampleRate = 16000;
const recognizer = new sherpa.OfflineRecognizer({
  featConfig: { sampleRate, featureDim: 80 },
  modelConfig: {
    senseVoice: { model: path.join(workerData.modelDir, 'model.int8.onnx'), language: 'auto', useInverseTextNormalization: 1 },
    tokens: path.join(workerData.modelDir, 'tokens.txt'), provider: 'cpu', numThreads: 2,
  },
});

// live-input wakes on a permissive hint. This second Silero pass, using the
// existing local weights, identifies real endpoints in the wake-up history.
const detector = new sherpa.Vad({
  sileroVad: {
    model: require.resolve('@ricky0123/vad-web/dist/silero_vad_v5.onnx'),
    threshold: .42, minSpeechDuration: .1, minSilenceDuration: .45, maxSpeechDuration: 18, windowSize: 512,
  },
  sampleRate, numThreads: 1, provider: 'cpu',
}, 32);

const frame = new Float32Array(320);
const history = new Float32Array(26 * sampleRate);
const lead = 16 * frame.length;
let size = 0, next = 0, active = false, partial = '';

function decode(samples) {
  const stream = recognizer.createStream();
  stream.acceptWaveform({ sampleRate, samples });
  recognizer.decode(stream);
  const result = recognizer.getResult(stream);
  if (result.lang === '<|nospeech|>' || (result.event && result.event !== '<|Speech|>')) return '';
  const text = result.text.replace(/<\|[^|>]*\|>/gu, '').trim();
  return /[\p{L}\p{N}]/u.test(text) ? text : '';
}

function finish() {
  // Keep the short pre-roll and trailing context. Using only the detector's
  // trimmed segment can lose a quiet initial consonant or a final syllable.
  if (!detector.isEmpty()) detector.pop();
  const text = active ? decode(history.subarray(0, size)) : '';
  parentPort.postMessage(text ? { type: 'final', text } : { type: 'unconfirmed', text: partial });
  active = false;
  partial = '';
  size = 0;
}

function standby() {
  if (active) {
    detector.flush();
    finish();
  }
  detector.reset();
  size = 0;
}

function audio(bytes, playing) {
  const pcm = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < frame.length; i++) frame[i] = pcm.getInt16(2 * i, true) / 32768;
  if (!active && size === lead) {
    history.copyWithin(0, frame.length, size);
    size -= frame.length;
  }
  history.set(frame, size);
  size += frame.length;
  detector.acceptWaveform(frame);
  if (!detector.isEmpty()) return finish();
  if (!active && detector.isDetected()) {
    active = true;
    parentPort.postMessage({ type: 'start' });
    next = size + (playing ? 10 : 18) * frame.length;
  }
  if (!active) return;
  if (size === history.length) return standby();
  // SenseVoiceSmall is an offline CTC model. Decode growing snapshots for
  // responsive captions and barge-in, then decode once at the VAD endpoint.
  // Space out long snapshots so inference cannot overtake the audio clock.
  if (size >= next) {
    next = size + Math.max(11200, size / 4);
    const text = decode(history.subarray(0, size));
    if (text && text !== partial) {
      partial = text;
      parentPort.postMessage({ type: 'partial', text });
    }
  }
}

parentPort.on('message', message => {
  if (message === 'standby') standby();
  else audio(message.bytes, message.playing);
  parentPort.postMessage('ack');
});
parentPort.postMessage('ready');
