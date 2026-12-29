import { Worker } from 'node:worker_threads';

// Keep one inference in flight. Drop old audio instead of interrupting a later
// response with a stale detection after a slow startup or a suspended machine.
const MAX_PENDING = 16; // 320 ms of 20 ms microphone packets

/**
 * @param {{onSpeechStart: () => void, onSpeechConfirmed?: () => void,
 *   onProbability?: (probability: number) => void, onGap?: () => void, onError?: (error: Error) => void}} callbacks
 */
export function createLiveVad({ onSpeechStart, onSpeechConfirmed, onProbability, onGap, onError }) {
  const pending = [], recent = [];
  let worker, timer, loaded = false, closed = false, busy = false, gap = false;
  let voiced = 0, quiet = 0, speaking = false, confirmed = false;
  let resolveReady, rejectReady;
  /** @type {Promise<void>} */
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  // Live calls can use the server's turn detection without awaiting local VAD.
  ready.catch(() => {});

  // Require two positive windows (64 ms) to start. A comma can leave a
  // 400 ms pause, so wait for 512 ms of silence before arming again.
  function detect(probability) {
    if (speaking) {
      quiet = probability < .35 ? quiet + 1 : 0;
      if (quiet >= 16) {
        speaking = confirmed = false;
        recent.length = 0;
        return;
      }
    } else {
      voiced = probability >= .65 ? voiced + 1 : 0;
      if (voiced >= 2) {
        speaking = true;
        quiet = voiced = 0;
        onSpeechStart();
      }
    }
    // Include the onset itself. Six strong 32 ms windows out of seven
    // tolerate one weak syllable without combining separate brief sounds.
    if (closed || confirmed || !onSpeechConfirmed) return;
    recent.push(probability >= .7);
    if (recent.length > 7) recent.shift();
    if (speaking && recent.filter(Boolean).length >= 6) {
      confirmed = true;
      onSpeechConfirmed();
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    pending.length = 0;
    clearTimeout(timer);
    if (!loaded) rejectReady(Error('本地语音检测已取消'));
    if (worker) {
      if (loaded && !busy) worker.postMessage(null);
      else void worker.terminate();
    }
  }
  function fail(error) {
    if (closed) return;
    rejectReady(error);
    close();
    onError?.(error);
  }
  function pump() {
    if (!loaded || busy || closed || !pending.length) return;
    const packet = pending.shift();
    busy = true;
    worker.postMessage({ packet, gap }, [packet.buffer]);
    gap = false;
  }
  function audio(bytes) {
    if (closed || !(bytes instanceof Uint8Array) || bytes.byteLength !== 640) return;
    if (pending.length === MAX_PENDING) {
      pending.shift();
      // Dropped samples prove neither continued speech nor a new utterance.
      quiet = voiced = 0;
      recent.length = 0;
      if (!gap) {
        gap = true;
        onGap?.();
        if (closed) return;
      }
    }
    // A private copy lets the caller send or reuse its original buffer.
    pending.push(new Uint8Array(bytes));
    pump();
  }

  try {
    const entry = new URL('./live-vad-worker.mjs', import.meta.url);
    entry.pathname = entry.pathname.replace('/app.asar/', '/app.asar.unpacked/');
    worker = new Worker(entry, { execArgv: [] });
    timer = setTimeout(() => fail(Error('本地语音检测加载超时')), 10000);
    worker.once('error', fail);
    worker.once('exit', () => fail(Error('本地语音检测已退出')));
    worker.on('message', message => {
      if (closed) return;
      if (message === 'ready') {
        clearTimeout(timer);
        loaded = true;
        resolveReady();
      } else {
        busy = false;
        // A model score covers 32 ms. Partial packets return null, and a
        // queue overflow invalidates even an already running inference.
        if (!gap && Number.isFinite(message) && message >= 0 && message <= 1) {
          onProbability?.(message);
          if (!closed) detect(message);
        }
      }
      pump();
    });
  } catch (error) { queueMicrotask(() => fail(error)); }
  return { audio, close, ready };
}
