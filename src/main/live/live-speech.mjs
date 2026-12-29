import { randomUUID } from 'node:crypto';
import { isLivePreferences, liveDefaults, liveLanguages, localRecognitionLanguage, synthesisProvider } from '../../shared/live-voices.mjs';
import { createLiveSocket } from './live-socket.mjs';
import { createBailianAlignment, recognitionSpec, synthesisSpec, voiceParameters } from './live-bailian.mjs';
import { createMiniMax } from './live-minimax.mjs';
import { createDoubao } from './live-doubao.mjs';
import { createDoubao3 } from './live-doubao3.mjs';
import { createSenseVoice } from './live-sensevoice.mjs';

const cancelled = () => Object.assign(Error('语音已停止'), { name: 'AbortError' });
const command = (id, action, input = {}, specification = {}) => JSON.stringify({
  header: { action, task_id: id, streaming: 'duplex' }, payload: { ...specification, input },
});

// Never propagate socket payloads, provider messages, URLs or auth headers.
function failure(label, code = '') {
  if (/\b(401|403)\b|Unauthorized|InvalidApiKey|AccessDenied/i.test(code)) {
    return Error('百炼鉴权失败，请检查北京业务空间、API Key 和模型权限');
  }
  if (/\b429\b|Throttling|RateLimit/i.test(code)) return Error(`${label}请求过于频繁，请稍后重试`);
  return Error(`百炼${label}失败，请检查连接和模型权限`);
}

// One task at a time per socket. Only reuse a synthesis connection after a
// successful task-finished: binary audio frames don't carry a task ID.
function channel(connect, specification, label) {
  let socket, active, idle, idleSignal;
  function clearIdle() {
    clearTimeout(idle);
    idleSignal?.removeEventListener('abort', disconnect);
    idleSignal = undefined;
  }
  function disconnect() {
    clearIdle();
    const old = socket;
    socket = undefined;
    if (old && old.readyState !== 3) old.terminate();
  }
  function settle(error = undefined) {
    const task = active;
    active = undefined;
    if (error) disconnect();
    if (!task) return;
    clearTimeout(task.timeout);
    task.signal?.removeEventListener('abort', task.abort);
    if (!error) idle = setTimeout(disconnect, 12000).unref();
    task.done(error);
  }
  function deadline(ms) {
    clearTimeout(active.timeout);
    active.timeout = setTimeout(() => settle(Error(`百炼${label}超时`)), ms);
  }
  function receive(raw, binary) {
    const task = active;
    if (!task) return;
    try {
      if (binary) {
        if (task.started && task.audio) {
          deadline(20000);
          task.audio(raw);
        }
        return;
      }
      const { header, payload } = JSON.parse(raw.toString());
      if (header.task_id && header.task_id !== task.id) return;
      if (header.event === 'task-failed') return settle(failure(label, header.error_code));
      if (header.task_id !== task.id) return;
      if (header.event === 'task-started' && !task.started) {
        task.started = true;
        clearTimeout(task.timeout);
        if (task.audio) deadline(20000);
        task.start();
      } else if (header.event === 'result-generated' && task.started) {
        task.result?.(payload?.output?.sentence, payload?.output);
      } else if (header.event === 'task-finished') {
        // Intentional ASR shutdown already detached the task in close().
        if (!task.audio) return settle(Error('百炼已结束本次语音识别，请重新连接'));
        settle();
      }
    } catch { settle(Error(`百炼${label}响应异常`)); }
  }
  function failed(error) {
    // A speculative handshake can fail just as a stream claims it. Retry once
    // on a fresh socket, but never replay a run-task or any text.
    const retry = socket?.retryable !== false && active?.retry;
    if (!retry) return settle(error);
    active.retry = undefined;
    disconnect();
    retry();
  }
  function connection() {
    if (socket?.readyState === 0 || socket?.readyState === 1) return socket;
    disconnect();
    const ws = socket = connect();
    ws.on('message', (raw, binary) => { if (ws === socket) receive(raw, binary); });
    ws.on('error', error => { if (ws === socket) failed(failure(label, error.message)); });
    ws.once('close', () => { if (ws === socket) failed(Error(`百炼${label}连接已断开`)); });
    return ws;
  }
  function warmup(signal) {
    if (active || signal?.aborted) return;
    clearIdle();
    try {
      connection();
      idleSignal = signal;
      idleSignal?.addEventListener('abort', disconnect, { once: true });
      idle = setTimeout(disconnect, 12000).unref();
    } catch { disconnect(); }
  }
  function begin(callbacks, parameters = specification.parameters) {
    clearIdle();
    const id = randomUUID();
    const task = active = { ...callbacks, id, started: false, abort: () => settle(cancelled()) };
    task.signal?.addEventListener('abort', task.abort, { once: true });
    deadline(20000);
    function launch() {
      try {
        const ws = connection();
        const run = () => {
          if (active !== task || ws !== socket) return;
          task.retry = undefined;
          try { ws.send(command(id, 'run-task', {}, { ...specification, parameters })); }
          catch { settle(failure(label)); }
        };
        if (ws.readyState === 1) run();
        else ws.once('open', run);
      } catch { settle(failure(label)); }
    }
    if (socket?.readyState === 0) task.retry = launch;
    launch();
  }
  function send(action, input = {}) {
    if (!active?.started) return;
    if (socket?.readyState !== 1) return settle(failure(label));
    if (active.audio) deadline(20000);
    try { socket.send(command(active.id, action, input)); }
    catch { settle(failure(label)); }
  }
  const finish = () => send('finish-task');
  const write = text => send('continue-task', { text });
  function close(reason = cancelled()) {
    if (!active?.started || specification.task === 'tts') return settle(reason);
    finish();
    if (!active) return;
    // Neither standby nor hang-up may submit late results to the project.
    active = undefined;
    const ws = socket;
    idle = setTimeout(disconnect, 2000).unref();
    try { ws.close(); } catch { disconnect(); }
  }
  return { warmup, begin, close, write, finish, get socket() { return socket; }, get task() { return active; } };
}

function synthesisStream(tts, parameters, signal, onAudio, onAlignment) {
  const pending = [];
  const align = parameters.word_timestamp_enabled ? createBailianAlignment(onAlignment) : undefined;
  let pcmBytes = 0, finished = false, settled = false, length = 0, sentence;
  const completion = new Promise((resolve, reject) => {
    tts.begin({
      signal,
      start() {
        for (const text of pending) tts.write(text);
        pending.length = 0;
        if (finished && !settled) tts.finish();
      },
      result(_, output) {
        // The provider may split or combine our writes. Associate each PCM
        // frame with the actual spoken sentence when metadata is available.
        if (output?.type === 'sentence-begin') {
          sentence = typeof output.original_text === 'string' && output.original_text
            ? { text: output.original_text } : undefined;
        }
        align?.(output, pcmBytes);
      },
      audio(bytes) {
        if (!bytes.length || bytes.length % 2) throw Error();
        pcmBytes += bytes.length;
        onAudio(new Uint8Array(bytes), sentence);
      },
      done(error) {
        settled = true;
        pending.length = 0;
        if (error) reject(error);
        else if (!finished) reject(Error('百炼语言输出提前结束'));
        else if (length && !pcmBytes) reject(Error('百炼输出结束，未收到音频'));
        else resolve();
      },
    }, parameters);
  });
  // A barge-in can abandon the stream without the caller ever awaiting finish.
  // Keep the original promise so a later finish still observes the failure.
  completion.catch(() => {});
  function write(text) {
    if (finished || settled || !text) return;
    if (typeof text !== 'string' || text.length > 20000 || length + text.length > 200000) {
      return tts.close(Error('单次朗读内容过长'));
    }
    length += text.length;
    if (tts.task.started) tts.write(text);
    else pending.push(text);
  }
  function finish() {
    if (!finished && !settled) {
      finished = true;
      if (tts.task.started) tts.finish();
    }
    return completion;
  }
  return { write, finish };
}

// The same output path is used for a call, a menu audition and settings preview.
// Never reuse a provider socket or an API key across services.
/** @param {import('../../shared/live-voices.mjs').LivePreferences} preferences */
function outputService(preferences, credentials, createSocket, createProviderSocket) {
  const { tts = 'cosy', network = 'smart' } = preferences;
  if (synthesisProvider({ tts }) !== 'bailian') {
    if (!credentials?.apiKey || credentials.workspaceId) throw Error('请配置对应的输出服务密钥');
    const create = { minimax: createMiniMax, doubao: createDoubao, doubao3: createDoubao3 }[tts];
    return create({ apiKey: credentials.apiKey, createSocket: createProviderSocket });
  }
  const service = channel(() => createSocket(credentials, network), synthesisSpec(tts), '语言输出');
  return {
    warmup: service.warmup, close: service.close,
    get active() { return !!service.task; },
    openStream({ signal, onAudio, onAlignment = undefined, preferences }) {
      if (service.task) throw Error('语言输出尚未就绪');
      const parameters = voiceParameters(preferences, typeof onAlignment === 'function');
      return synthesisStream(service, parameters, signal, onAudio, onAlignment);
    },
  };
}

export async function previewLiveVoice({ credentials, preferences, signal, createSocket = createLiveSocket,
  createProviderSocket = undefined }) {
  if (signal?.aborted) throw cancelled();
  if (!isLivePreferences(preferences)) throw Error('语音设置无效');
  if (!preferences.volume) return new Uint8Array();
  const { sample } = liveLanguages.find(language => language.id === preferences.language);
  const tts = outputService(preferences, credentials, createSocket, createProviderSocket);
  const pcm = new Uint8Array(24000 * 2 * 30);
  let size = 0;
  // A stream of small frames resets the idle timeout. Cap total time as well.
  const timer = setTimeout(() => tts.close(Error('语音试听超时')), 30000);
  try {
    const stream = tts.openStream({ signal, preferences, onAudio(bytes) {
      if (size + bytes.length > pcm.length) throw Error();
      pcm.set(bytes, size);
      size += bytes.length;
    } });
    stream.write(sample);
    await stream.finish();
    if (signal?.aborted) throw cancelled();
    return pcm.slice(0, size);
  } finally {
    clearTimeout(timer);
    tts.close();
  }
}

function cloudRecognition({ credentials, createSocket, preferences, onPartial, onFinal,
  onUnconfirmed, onSpeechStart, onError, isPlaying = () => false, onCaughtUp = () => {} }) {
  const connect = () => createSocket(credentials, preferences.network ?? 'smart');
  const recognizer = () => channel(connect, recognitionSpec(preferences.asr), '语音识别');
  let asr = recognizer();
  let opening, ready = false, closed = false, watchdog, alive = true, listening = false;
  let finalId = -1, sentenceId = -1, partial = '', confirmation;
  let packet = Buffer.alloc(3200), offset = 0;
  let sleeping = false, recovering = false, parkTimer, pumpTimer;
  const queue = [];
  const pending = () => sentenceId > finalId;

  function close() {
    if (closed) return;
    closed = true;
    clearInterval(watchdog);
    clearTimeout(confirmation);
    clearTimeout(parkTimer);
    clearTimeout(pumpTimer);
    queue.length = 0;
    asr.close();
  }
  function fail(message) {
    if (closed) return;
    close();
    onError(message);
  }
  // A provisional transcript can still be corrected. Retire its ID before
  // offering a draft so a late final cannot execute after a manual submission.
  function retire() {
    clearTimeout(confirmation);
    if (!pending() || closed) return;
    finalId = sentenceId;
    const text = partial;
    partial = '';
    if (text) onUnconfirmed?.(text);
  }
  function result(sentence) {
    alive = true;
    if (!sentence || sentence.heartbeat || closed) return;
    const id = sentence.sentence_id ?? sentence.begin_time;
    if (!Number.isInteger(id) || id <= finalId || id < sentenceId) return;
    const text = typeof sentence.text === 'string' ? sentence.text.trim() : '';
    if (id !== sentenceId && (sentence.sentence_begin || sentence.sentence_end || text)) {
      retire();
      sentenceId = id;
      // The provider may announce speech before it has any words. Do not
      // park or silently discard a disconnect while awaiting this sentence.
      if (!text && !sentence.sentence_end) confirmation = setTimeout(retire, 8000);
      if (sentence.sentence_begin || text) onSpeechStart();
    }
    if (closed) return;
    if (sentence.sentence_end) {
      if (!text && id === sentenceId) retire();
      finalId = id;
      clearTimeout(confirmation);
      partial = '';
      if (text) onFinal(text);
    } else if (text && text !== partial) {
      partial = text;
      clearTimeout(confirmation);
      confirmation = setTimeout(retire, 8000);
      onPartial(text);
    }
  }
  // Keep a short conversational pause hot without transmitting silence. For
  // longer gaps retire only the ASR task; TTS and the model can still run.
  function park() {
    clearTimeout(parkTimer);
    clearInterval(watchdog);
    const previous = asr;
    asr = recognizer();
    previous.close();
    finalId = sentenceId = -1;
    // A reply can outlast the ASR task. Prepare only the WebSocket for a
    // potential interruption, with no run-task or audio until local onset.
    if (isPlaying()) asr.warmup();
  }
  function schedulePark() {
    if (!sleeping || closed || !asr.task?.started || queue.length) return;
    clearTimeout(parkTimer);
    parkTimer = setTimeout(() => {
      if (pending()) schedulePark();
      else park();
    }, 5000).unref();
  }
  // Never push an entire slow handshake's backlog into ws at once. Drain at
  // most two 100 ms packets per 20 ms while preserving microphone order.
  function pump() {
    if (closed || pumpTimer || !asr.task?.started) return;
    for (let i = 0; i < 2 && queue.length; i++) {
      if (asr.socket.bufferedAmount > 64000) return fail('语音网络拥堵，请重新连接');
      try { asr.socket.send(queue.shift()); }
      catch { return fail('百炼语音上传失败'); }
    }
    if (queue.length) pumpTimer = setTimeout(() => { pumpTimer = undefined; pump(); }, 20);
    else {
      if (recovering) {
        recovering = false;
        onCaughtUp();
      }
      schedulePark();
    }
  }
  function recognize(initial = undefined) {
    const current = asr;
    current.begin({
      start() {
        ready = alive = true;
        const ws = current.socket;
        ws.on('pong', () => { if (current === asr) alive = true; });
        watchdog = setInterval(() => {
          if (sleeping) return;
          if (!listening) return fail('未收到麦克风音频，请重新连接');
          if (!alive) return fail('百炼语音识别连接超时');
          listening = alive = false;
          try { ws.ping(); } catch { fail('百炼语音识别连接已断开'); }
        }, 15000).unref();
        initial?.resolve();
        pump();
      },
      result,
      done(error) {
        if (!ready) { close(); initial?.reject(error); }
        else if (current === asr && !closed) {
          if (sleeping && !queue.length && !pending()) park();
          else fail(error.message);
        }
      },
    });
  }
  function start() {
    if (closed) return Promise.reject(cancelled());
    return opening ??= new Promise((resolve, reject) => recognize({ resolve, reject }));
  }
  function enqueue() {
    if (queue.length >= 80) return fail('语音连接过慢，请重新连接后重说');
    queue.push(packet);
    packet = Buffer.alloc(3200);
    offset = 0;
    pump();
  }
  function standby() {
    if (closed || !ready || sleeping) return;
    sleeping = true;
    // Pad only the last incomplete 100 ms packet, never join two utterances.
    if (offset) enqueue();
    else schedulePark();
  }
  function audio(bytes) {
    if (!ready || closed || !(bytes instanceof Uint8Array) || bytes.length !== 640) return;
    if (sleeping) {
      sleeping = false;
      clearTimeout(parkTimer);
      if (!asr.task) {
        recovering = true;
        recognize();
      }
      if (closed) return;
    }
    listening = true;
    packet.set(bytes, offset);
    offset += bytes.length;
    if (offset === packet.length) enqueue();
  }
  return { start, audio, standby, close, warmup() { if (sleeping && !asr.task) asr.warmup(); },
    get pending() { return pending(); }, get recovering() { return recovering; } };
}

export function createLiveSpeech({ credentials, synthesisCredentials = undefined, preferences: initial = liveDefaults,
  getPreferences = () => initial,
  createSocket = createLiveSocket, createProviderSocket = undefined, localRecognizer = createSenseVoice,
  modelDir = undefined, onPartial, onFinal, onUnconfirmed = undefined, onSpeechStart, onError,
  isPlaying = () => false, onCaughtUp = () => {} }) {
  if (!isLivePreferences(initial)) throw Error('语音设置无效');
  if (synthesisProvider(initial) === 'bailian') synthesisCredentials ??= credentials;
  const callbacks = { onPartial, onFinal, onUnconfirmed, onSpeechStart, isPlaying, onCaughtUp,
    onError(message) { close(); onError(message); } };
  const tts = outputService(initial, synthesisCredentials, createSocket, createProviderSocket);
  let ready = false, closed = false, opening;
  const asr = initial.asr === 'sensevoice'
    ? localRecognizer({ ...callbacks, modelDir, getLanguage: () => localRecognitionLanguage(getPreferences()) })
    : cloudRecognition({ ...callbacks, credentials, preferences: initial, createSocket,
      isPlaying: () => isPlaying() || tts.active });
  function start() {
    if (closed) return Promise.reject(cancelled());
    return opening ??= asr.start().then(() => { ready = true; }, error => { close(); throw error; });
  }
  function close() {
    if (closed) return;
    closed = true;
    tts.close();
    asr.close();
  }
  function warmup({ signal = undefined, preferences = initial } = {}) {
    if (!closed && preferences.volume && !signal?.aborted) tts.warmup?.(signal, preferences);
  }
  function openStream({ signal = undefined, onAudio, onAlignment = undefined, preferences = initial }) {
    if (closed || signal?.aborted) throw cancelled();
    if (!ready || tts.active) throw Error('语言输出尚未就绪');
    if (!isLivePreferences(preferences)) throw Error('语音设置无效');
    if ((preferences.tts ?? 'cosy') !== (initial.tts ?? 'cosy')) {
      throw Error('语音服务已更改，请重新连接');
    }
    if ((preferences.network ?? 'smart') !== (initial.network ?? 'smart')) {
      throw Error('语音网络已更改，请重新连接');
    }
    if (!preferences.volume) {
      const complete = Promise.resolve();
      return { write() {}, finish: () => complete };
    }
    asr.warmup?.();
    return tts.openStream({ preferences, signal, onAudio, onAlignment });
  }
  async function speak(text, options) {
    if (!text.trim()) return;
    if (text.length > 20000) throw Error('单次朗读内容过长');
    const stream = openStream(options);
    stream.write(text);
    return stream.finish();
  }
  return { start, audio: asr.audio, standby: asr.standby, speak, warmup, openStream, close,
    get pending() { return asr.pending; }, get recovering() { return asr.recovering; } };
}
