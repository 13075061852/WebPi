import { createOutputConnection } from './live-network.mjs';
import { liveApiKey } from './live-settings.mjs';

// https://platform.minimax.cn/docs/api-reference/speech-t2a-websocket-bidi
const endpoint = 'wss://api.minimax.cn/ws/v1/t2a_v2_bidi';
const languages = { zh: 'Chinese', en: 'English', yue: 'Chinese,Yue', ja: 'Japanese', ko: 'Korean' };
const cancelled = () => Object.assign(Error('语音已停止'), { name: 'AbortError' });

// Never propagate a provider message, an HTTP response or a WebSocket error.
function failure(code = 0) {
  if ([401, 403, 1004, 2049].includes(code)) return Error('MiniMax 鉴权失败，请检查 API Key');
  if ([429, 1002, 1039, 2205].includes(code)) return Error('MiniMax 请求过于频繁，请稍后重试');
  if ([1001, 2066, 2201].includes(code)) return Error('MiniMax 语言输出超时');
  if (code === 1008) return Error('MiniMax 账户余额不足');
  return Error('MiniMax 语言输出失败，请检查连接和模型权限');
}

function startMessage({ language, voices, rate, volume }) {
  const voice = voices?.[language];
  if (!Object.hasOwn(languages, language) || typeof voice !== 'string' || !voice.trim() ||
    !Number.isFinite(rate) || rate < .5 || rate > 2 || !Number.isInteger(volume) || volume < 0 || volume > 100) {
    throw Error('MiniMax 语音设置无效');
  }
  return {
    event: 'task_start', model: 'speech-2.8-turbo', language_boost: languages[language],
    voice_setting: { voice_id: voice, speed: rate, vol: volume / 50, pitch: 0 },
    audio_setting: { format: 'pcm', sample_rate: 24000, channel: 1 },
  };
}

// One socket per utterance. A cancelled job can never send audio into its
// successor, even when the last frame arrives after the local abort.
export function createMiniMax({ apiKey, createSocket = undefined }) {
  const key = liveApiKey(apiKey);
  const connection = createOutputConnection(() => endpoint,
    () => ({ Authorization: `Bearer ${key}` }), createSocket);
  let active, closed = false;
  function openStream({ signal = undefined, preferences, onAudio }) {
    if (closed || signal?.aborted) throw cancelled();
    if (active) throw Error('MiniMax 语言输出尚未结束');
    const start = startMessage(preferences);
    if (!start.voice_setting.vol) {
      const complete = Promise.resolve();
      return { write() {}, finish: () => complete };
    }
    const pending = [];
    let socket, timeout, complete, sentence;
    let phase = 'connecting', finishing = false, received = false, length = 0;
    const done = new Promise((resolve, reject) => {
      complete = error => error ? reject(error) : resolve();
    });
    // An interrupted turn may be abandoned before the caller invokes finish.
    done.catch(() => {});

    function settle(error = undefined) {
      if (active !== abort) return;
      active = undefined;
      pending.length = 0;
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      if (socket && socket.readyState !== 3) socket.terminate();
      complete(error);
    }
    function abort(reason = undefined) {
      if (active === abort && phase === 'speaking' && !finishing && socket.readyState === 1) {
        try { socket.send(JSON.stringify({ event: 'task_cancel' })); } catch { /* disconnect below */ }
      }
      settle(reason instanceof Error ? reason : cancelled());
    }
    function deadline() {
      clearTimeout(timeout);
      timeout = setTimeout(() => settle(failure(1001)), 20000);
    }
    function send(message) {
      if (active !== abort) return;
      try {
        deadline();
        socket.send(JSON.stringify(message));
      } catch { settle(failure()); }
    }
    function receive(raw) {
      if (active !== abort) return;
      try {
        const { event, data, base_resp: status, text } = JSON.parse(raw.toString());
        if (status?.status_code || event === 'task_failed') return settle(failure(status?.status_code));
        if (event === 'connected_success' && phase === 'connecting') {
          phase = 'starting';
          send(start);
        } else if (event === 'task_started' && phase === 'starting') {
          phase = 'speaking';
          deadline();
          for (const chunk of pending) send({ event: 'task_continue', text: chunk });
          pending.length = 0;
          if (finishing) send({ event: 'task_finish' });
        } else if (event === 'task_finished') {
          if (!finishing || phase !== 'speaking') return settle(failure());
          if (length && !received) return settle(Error('MiniMax 输出结束，未收到音频'));
          settle();
        } else if (phase === 'speaking') {
          // is_final and sentence_end only finish part of a bidirectional job.
          if (event === 'sentence_start') sentence = typeof text === 'string' ? { text } : undefined;
          if (event === 'sentence_end') sentence = undefined;
          if ((!event || event === 'task_continued') && data?.audio) {
            const hex = data.audio;
            if (typeof hex !== 'string' || hex.length % 4 || !/^[0-9a-f]+$/i.test(hex)) throw Error();
            deadline();
            received = true;
            onAudio(new Uint8Array(Buffer.from(hex, 'hex')), sentence);
          }
        }
      } catch { settle(Error('MiniMax 语音响应异常')); }
    }

    active = abort;
    signal?.addEventListener('abort', abort, { once: true });
    deadline();
    try {
      socket = connection.open(preferences);
      socket.on('message', receive);
      socket.on('error', error => settle(failure(/\b(401|403)\b/.test(error.message) ? 401 : 0)));
      socket.once('close', () => settle(Error('MiniMax 语音连接已断开')));
    } catch { settle(failure()); }

    function write(text) {
      if (active !== abort || finishing || !text) return;
      if (typeof text !== 'string' || text.length > 10000 || length + text.length > 200000) {
        return settle(Error('单次朗读内容过长'));
      }
      length += text.length;
      if (phase === 'speaking') send({ event: 'task_continue', text });
      else pending.push(text);
    }
    function finish() {
      if (active === abort && !finishing) {
        finishing = true;
        if (phase === 'speaking') send({ event: 'task_finish' });
      }
      return done;
    }
    return { write, finish };
  }
  function close(reason = undefined) {
    closed = true;
    connection.discard();
    active?.(reason);
  }
  function warmup(signal, preferences) {
    if (!closed && !active) connection.warmup(signal, preferences);
  }
  return { openStream, warmup, close, get active() { return !!active; } };
}
