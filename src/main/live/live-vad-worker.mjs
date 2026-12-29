import { on } from 'node:events';
import { readFile } from 'node:fs/promises';
import { parentPort } from 'node:worker_threads';
import * as ort from 'onnxruntime-web/wasm';
import { Silero } from '@ricky0123/vad-web/dist/models/silero.js';

// The bundled WASM loader gets its bytes directly from disk. No browser,
// remote scripts, external model downloads or secondary worker pool.
ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
ort.env.wasm.wasmBinary = await readFile(new URL(import.meta.resolve('onnxruntime-web/ort-wasm-simd-threaded.wasm')));
const weights = new URL(import.meta.resolve('@ricky0123/vad-web/dist/silero_vad_v5.onnx'));
const model = await Silero.new(ort, async () => new Uint8Array(await readFile(weights)).buffer);
ort.env.wasm.wasmBinary = undefined;

// Silero carries the recurrent state and the preceding 64 context samples.
// Pack 320-sample PCM packets into 512-sample (32 ms) inference windows.
const frame = new Float32Array(512);
let used = 0;

try {
  await model.process(frame); // Compile and verify the model before accepting audio.
  model.reset_state();
  parentPort.postMessage('ready');
  for await (const [message] of on(parentPort, 'message')) {
    if (!message) break;
    const { packet, gap } = message;
    if (gap) {
      model.reset_state();
      used = 0;
    }
    const pcm = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
    let probability = null;
    for (let offset = 0; offset < pcm.byteLength; offset += 2) {
      frame[used++] = pcm.getInt16(offset, true) / 32768;
      if (used === frame.length) {
        probability = (await model.process(frame)).isSpeech;
        if (!Number.isFinite(probability)) throw Error('本地语音检测结果无效');
        used = 0;
      }
    }
    parentPort.postMessage(probability);
  }
} finally {
  await model.release();
  parentPort.close();
}
