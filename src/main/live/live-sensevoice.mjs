import { Worker } from 'node:worker_threads';
import { createLogger } from '../logger.mjs';
import { verifySenseVoice } from './live-sensevoice-model.mjs';
export { installSenseVoice, senseVoiceReady } from './live-sensevoice-model.mjs';

const cancelled = () => Object.assign(Error('本地语音识别已停止'), { name: 'AbortError' });
const log = createLogger('sensevoice');
const inputLog = createLogger('sensevoice-input');

/** @param {{modelDir:string, onPartial:(text:string)=>void, onFinal:(text:string)=>void,
 * onUnconfirmed?:(text:string)=>void, onSpeechStart:()=>void, onError:(message:string)=>void,
 * language?:'auto'|'zh', getLanguage?:()=>('auto'|'zh'), onCaughtUp?:()=>void, isPlaying?:()=>boolean}} options */
export function createSenseVoice({ modelDir, onPartial, onFinal, onUnconfirmed, onSpeechStart,
  onError, onCaughtUp, isPlaying = () => false, language = 'auto', getLanguage = () => language }) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let worker, opening, timer, ready = false, sleeping = false, pending = false, recovering = false, queued = 0;
  let frames = 0, nonzero = 0, starts = 0, backlog = 0;

  function close(reason = cancelled()) {
    if (signal.aborted) return;
    lifetime.abort();
    clearTimeout(timer);
    if (!ready) opening?.reject(reason);
    pending = recovering = ready = false;
    void worker?.terminate();
  }
  function fail(message) {
    if (signal.aborted) return;
    const running = ready;
    close(Error(message));
    if (running) onError(message);
  }
  function receive(event) {
    if (signal.aborted) return;
    if (event.reason) {
      // Only counters, timing and fixed reason codes belong in the diagnostic ring.
      log.debug('本地语音识别', { outcome: event.type, reason: event.reason,
        attempts: event.attempts, audioMs: event.audioMs, decodeMs: event.decodeMs });
    }
    if (event === 'ready') {
      ready = true;
      clearTimeout(timer);
      opening.resolve();
    } else if (event === 'ack') {
      if (--queued === 0 && recovering) {
        recovering = false;
        onCaughtUp?.();
      }
    } else if (event.type === 'start') {
      starts++;
      pending = true;
      onSpeechStart();
    } else if (event.type === 'partial') {
      onPartial(event.text);
    } else if (event.type === 'final') {
      pending = false;
      onFinal(event.text);
    } else if (event.type === 'unconfirmed') {
      pending = false;
      if (event.text) onUnconfirmed?.(event.text);
    }
  }
  async function open() {
    await verifySenseVoice(modelDir, signal);
    if (signal.aborted) return;
    const entry = new URL('./live-sensevoice-worker.mjs', import.meta.url);
    entry.pathname = entry.pathname.replace('/app.asar/', '/app.asar.unpacked/');
    worker = new Worker(entry, { workerData: { modelDir, language: getLanguage() }, execArgv: [] });
    worker.on('message', receive);
    worker.once('error', () => fail('无法运行 SenseVoiceSmall，请检查本地语音组件'));
    worker.once('exit', () => fail('本地识别已中断，请重新连接'));
  }
  function start() {
    if (signal.aborted) return Promise.reject(cancelled());
    if (!opening) {
      let resolve, reject;
      const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
      opening = { promise, resolve, reject };
      timer = setTimeout(() => fail('本地语音识别加载超时'), 25000);
      void open().catch(() => fail('请在实时语音设置中安装或修复 SenseVoiceSmall'));
    }
    return opening.promise;
  }
  function audio(bytes) {
    if (!ready || !(bytes instanceof Uint8Array) || bytes.byteLength !== 640) return;
    // Never drop the beginning of a command or submit a stale tail as a new
    // command if this device cannot sustain real-time recognition.
    if (queued >= 400) return fail('本地识别处理过慢，请重新连接后重说');
    sleeping = false;
    if (++queued >= 25) recovering = true;
    // Endpoint logs alone cannot distinguish missing PCM from missed speech.
    // Keep only aggregate counters for each ten seconds of local input.
    if (bytes.some(Boolean)) nonzero++;
    backlog = Math.max(backlog, queued);
    if (++frames === 500) {
      inputLog.debug('本地语音输入', { frames, nonzero, starts, backlog });
      frames = nonzero = starts = backlog = 0;
    }
    const packet = new Uint8Array(bytes);
    worker.postMessage({ bytes: packet, playing: isPlaying(), language: getLanguage() }, [packet.buffer]);
  }
  function standby() {
    if (!ready || sleeping) return;
    sleeping = true;
    queued++;
    worker.postMessage('standby');
  }
  return { start, audio, standby, close, get pending() { return pending; }, get recovering() { return recovering; } };
}
