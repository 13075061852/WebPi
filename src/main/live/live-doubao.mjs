import { randomUUID } from 'node:crypto';
import { createOutputConnection } from './live-network.mjs';
import { liveApiKey } from './live-settings.mjs';

// https://docs.volcengine.com/docs/doubao-voice/bidirectional-streaming-text-to-speech-websocket
const endpoint = 'wss://openspeech.bytedance.com/api/v3/tts/bidirection';
const cancelled = () => Object.assign(Error('语音已停止'), { name: 'AbortError' });
const languages = { zh: 'zh-cn', en: 'en', yue: 'zh-cn', ja: 'ja', ko: 'ko' };
const events = {
  startConnection: 1, finishConnection: 2, connected: 50,
  startSession: 100, cancelSession: 101, finishSession: 102,
  started: 150, finished: 152, text: 200, sentenceStart: 350, sentenceEnd: 351, audio: 352, subtitle: 364,
};

function parameters({ language, voices, rate, volume }, subtitles) {
  const speaker = voices?.[language];
  if (!Object.hasOwn(languages, language) || typeof speaker !== 'string' || !speaker.trim() ||
     !Number.isFinite(rate) || rate < .5 || rate > 2 || !Number.isInteger(volume) || volume < 0 || volume > 100) {
    throw Error('豆包语音设置无效');
  }
  return {
    speaker,
    audio_params: {
      format: 'pcm', sample_rate: 24000, speech_rate: Math.round((rate - 1) * 100),
      loudness_rate: Math.max(-50, 2 * volume - 100),
      ...(subtitles && { enable_subtitle: true }),
    },
    additions: JSON.stringify({
      explicit_language: languages[language], ...(language === 'yue' && { explicit_dialect: 'yue' }),
    }),
  };
}

// V3 binary protocol. Every field length counts bytes, including UTF-8 text.
function uint32(value) {
  const data = Buffer.alloc(4);
  data.writeUInt32BE(value);
  return data;
}
function request(event, id, params = undefined) {
  const payload = Buffer.from(JSON.stringify(params ? { event, req_params: params } : {}));
  const header = Buffer.from([0x11, 0x14, 0x10, 0]); // Full client request, event, JSON.
  const session = event >= 100 ? [uint32(id.length), id] : [];
  return Buffer.concat([header, uint32(event), ...session, uint32(payload.length), payload]);
}
function response(data, id) {
  // Only uncompressed server events. Error frames are never surfaced verbatim.
  if (!Buffer.isBuffer(data) || data[0] !== 0x11 || ![0, 0x10].includes(data[2])) throw Error();
  const event = data.readUInt32BE(4);
  if (data[1] !== (event === events.audio ? 0xb4 : 0x94)) throw Error();
  const offset = 12 + data.readUInt32BE(8);
  if (offset + 4 + data.readUInt32BE(offset) !== data.length) throw Error();
  // ConnectionStarted carries the server's connection ID, not the session ID.
  if (event !== events.connected && !data.subarray(12, offset).equals(id)) throw Error();
  const payload = data.subarray(offset + 4);
  if (event === events.audio || event === events.subtitle) return { event, payload };
  const body = payload.length ? JSON.parse(payload.toString()) : {};
  if (body.status_code != null && Number(body.status_code) !== 20000000) throw Error();
  return { event, payload: body };
}

// TTSSubtitle can arrive several audio packets late. Its times are already
// relative to the session start, independent of the current sentence.
function subtitle(payload, onAlignment) {
  if (payload.length > 1024 * 1024) return;
  try {
    const { words } = JSON.parse(payload.toString());
    if (!Array.isArray(words) || words.length > 1000) return;
    const cues = [];
    for (const item of words) {
      const { word, startTime, endTime } = item ?? {};
      if (typeof word !== 'string' || !word || word.length > 128 || !Number.isFinite(startTime) ||
          !Number.isFinite(endTime) || startTime < 0 || endTime < startTime) continue;
      cues.push({ word, startTime, endTime });
    }
    if (cues.length) onAlignment(cues);
  } catch { /* Bad optional metadata must never interrupt playback. */ }
}

function failure(message = '') {
  if (/\b401\b/.test(message)) return Error('豆包语音鉴权失败（401），请核对豆包语音控制台的 API Key');
  if (/\b403\b/.test(message)) return Error('豆包语音访问被拒绝（403），请检查密钥所属项目的模型权限');
  if (/\b429\b/.test(message)) return Error('豆包语音请求过于频繁，请稍后重试');
  if (/timeout|timed out/i.test(message)) return Error('豆包语言输出超时');
  return Error('豆包语言输出失败，请检查连接和模型权限');
}

// ws normally discards the handshake body. Match only known reasons and never
// return provider text, which can include account identifiers or credentials.
function handshakeFailure(status, detail) {
  if (/requested[\s_]+resource.{0,512}?not[\s_]+granted/is.test(detail)) {
    return Error('豆包语音 2.0 未获授权，请在密钥所属项目的「开通管理」中检查「豆包语音合成模型 2.0」');
  }
  if (/(?:invalid|missing|expired|disabled)[\s_-]*api[\s_-]*key|api[\s_-]*key[\s_-]+(?:is[\s_-]+)?(?:invalid|expired|disabled)/i.test(detail)) {
    return Error('豆包语音 API Key 不可用，请核对密钥及启用状态');
  }
  return failure(String(status));
}

// Isolate each utterance. Late frames and socket errors from an interrupted
// session must never settle a new turn or reach its playback queue.
export function createDoubao({ apiKey, createSocket = undefined }) {
  const key = liveApiKey(apiKey);
  const connection = createOutputConnection(() => endpoint, () => ({
    'X-Api-Key': key, 'X-Api-Resource-Id': 'seed-tts-2.0', 'X-Api-Connect-Id': randomUUID(),
  }), createSocket);
  let active, closed = false;
  function openStream({ signal = undefined, preferences, onAudio, onAlignment = undefined }) {
    if (closed || signal?.aborted) throw cancelled();
    if (active) throw Error('豆包语言输出尚未结束');
    const subtitles = typeof onAlignment === 'function' && ['zh', 'en'].includes(preferences.language);
    const params = parameters(preferences, subtitles);
    const { volume } = preferences;
    if (!volume) {
      const done = Promise.resolve();
      return { write() {}, finish: () => done };
    }
    const id = Buffer.from(randomUUID());
    const pending = [];
    let socket, timeout, complete, sentence;
    let phase = 'connecting', finishing = false, received = false, length = 0;
    const done = new Promise((resolve, reject) => {
      complete = error => error ? reject(error) : resolve();
    });
    // Barge-in may abandon the stream before finish().
    done.catch(() => {});

    function settle(error = undefined) {
      if (active !== settle) return;
      active = undefined;
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      pending.length = 0;
      complete(error);
      if (socket?.readyState === 1) {
        try {
          if (!error) {
            socket.send(request(events.finishConnection, id));
            return socket.close();
          }
          if (phase === 'speaking' && !finishing) socket.send(request(events.cancelSession, id));
        } catch { /* Disconnect even when the peer has gone away. */ }
      }
      if (socket && socket.readyState !== 3) socket.terminate();
    }
    function abort() { settle(cancelled()); }
    function rejected(_, res) {
      const status = res.statusCode;
      if (active !== settle || (status !== 401 && status !== 403)) {
        settle(failure(String(status)));
        return res.destroy();
      }
      let body = '';
      const finish = () => {
        if (active === settle) settle(handshakeFailure(status, body));
        res.destroy();
      };
      clearTimeout(timeout);
      timeout = setTimeout(finish, 2000);
      res.once('error', finish);
      res.once('end', finish);
      res.once('aborted', finish);
      res.setEncoding('utf8');
      res.on('data', chunk => {
        body += chunk.slice(0, 4096 - body.length);
        if (body.length >= 4096) finish();
      });
    }
    function deadline() {
      clearTimeout(timeout);
      timeout = setTimeout(() => settle(failure('timeout')), 20000);
    }
    function send(event, body = undefined) {
      if (active !== settle) return;
      try {
        deadline();
        socket.send(request(event, id, body));
      } catch { settle(failure()); }
    }
    function receive(data) {
      if (active !== settle) return;
      try {
        const { event, payload } = response(data, id);
        if (event === events.connected && phase === 'opening') {
          phase = 'starting';
          send(events.startSession, params);
        } else if (event === events.started && phase === 'starting') {
          phase = 'speaking';
          deadline();
          for (const text of pending) send(events.text, { ...params, text });
          pending.length = 0;
          if (finishing) send(events.finishSession);
        } else if (phase !== 'speaking') {
          settle(failure());
        } else if (event === events.sentenceStart) {
          sentence = typeof payload.text === 'string' && payload.text ? { text: payload.text } : undefined;
        } else if (event === events.sentenceEnd) {
          sentence = undefined;
        } else if (event === events.subtitle) {
          if (subtitles) subtitle(payload, onAlignment);
        } else if (event === events.audio) {
          if (!payload.length || payload.length % 2) throw Error();
          deadline();
          received = true;
          // Provider gain bottoms out at 50%. Preserve the full slider range.
          if (volume < 25) {
            for (let i = 0; i < payload.length; i += 2) {
              payload.writeInt16LE(Math.round(payload.readInt16LE(i) * volume / 25), i);
            }
          }
          onAudio(new Uint8Array(payload), sentence);
        } else if (event === events.finished && finishing) {
          if (length && !received) return settle(Error('豆包输出结束，未收到音频'));
          settle();
        } else settle(failure());
      } catch { settle(failure()); }
    }

    active = settle;
    signal?.addEventListener('abort', abort, { once: true });
    deadline();
    try {
      socket = connection.open(preferences);
      socket.once('unexpected-response', rejected);
      socket.on('error', error => settle(failure(error.message)));
      socket.once('close', () => settle(Error('豆包语音连接已断开')));
      socket.on('message', receive);
      socket.once('open', () => {
        phase = 'opening';
        send(events.startConnection);
      });
    } catch { settle(failure()); }

    function write(text) {
      if (active !== settle || finishing || !text) return;
      if (typeof text !== 'string' || text.length > 20000 || length + text.length > 200000) {
        return settle(Error('单次朗读内容过长'));
      }
      length += text.length;
      if (phase === 'speaking') send(events.text, { ...params, text });
      else pending.push(text);
    }
    function finish() {
      if (active === settle && !finishing) {
        finishing = true;
        if (phase === 'speaking') send(events.finishSession);
      }
      return done;
    }
    return { write, finish };
  }
  function close(reason = cancelled()) {
    closed = true;
    connection.discard();
    active?.(reason);
  }
  function warmup(signal, preferences) {
    if (!closed && !active) connection.warmup(signal, preferences);
  }
  return { openStream, warmup, close, get active() { return !!active; } };
}
