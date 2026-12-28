import { createRequire } from 'node:module';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { createLocalTranscriber, localVadOptions } from './live-sensevoice-turn.mjs';

// This worker is the only place the native addon loads. Neither model loading
// nor a synchronous decode can block Electron's event loop or the TTS socket.
const require = createRequire(import.meta.url);
const sherpa = require('sherpa-onnx-node');
const sampleRate = 16000;
const config = {
  featConfig: { sampleRate, featureDim: 80 },
  modelConfig: {
    senseVoice: { model: path.join(workerData.modelDir, 'model.int8.onnx'),
      language: workerData.language, useInverseTextNormalization: 1 },
    tokens: path.join(workerData.modelDir, 'tokens.txt'), provider: 'cpu', numThreads: 2,
  },
};
const recognizer = new sherpa.OfflineRecognizer(config);

// Only this detector segments local microphone audio. The faster interruption
// detector may duck playback, but its scores never gate the local stream.
const detector = new sherpa.Vad({
  sileroVad: {
    model: require.resolve('@ricky0123/vad-web/dist/silero_vad_v5.onnx'),
    ...localVadOptions,
  },
  sampleRate, numThreads: 1, provider: 'cpu',
}, 32);

// This is a hint, not a language filter. Configure it once at load and only
// change it between turns. Per-pass reconfiguration can change the decoding
// of subsequent utterances, even after switching the native model back.
function decode(samples, language) {
  const senseVoice = config.modelConfig.senseVoice;
  if (senseVoice.language !== language) {
    senseVoice.language = language;
    recognizer.setConfig(config);
  }
  // Quiet recordings need one uniform gain for the entire clip. Never
  // normalize syllables individually or modify the retained PCM on a retry.
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  if (peak > 0 && peak < .08) {
    const gain = Math.min(32, .16 / peak);
    samples = samples.map(value => value * gain);
  }
  const stream = recognizer.createStream();
  stream.acceptWaveform({ sampleRate, samples });
  recognizer.decode(stream);
  return recognizer.getResult(stream);
}

const transcriber = createLocalTranscriber({ detector, decode, send: event => parentPort.postMessage(event) });
parentPort.on('message', message => {
  if (message === 'standby') transcriber.standby();
  else transcriber.audio(message.bytes, message.playing, message.language);
  parentPort.postMessage('ack');
});
parentPort.postMessage('ready');
