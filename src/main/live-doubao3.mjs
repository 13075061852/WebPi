import { randomUUID } from 'node:crypto';
import { createOutputConnection } from './live-network.mjs';
import { liveApiKey } from './live-settings.mjs';

// https://docs.volcengine.com/docs/doubao-voice/seed-tts-3-0-websocket
const endpoint = 'wss://voice.cn-beijing.volces.com/api/v3/text-to-speech/';
const cancelled = () => Object.assign(Error('语音已停止'), { name: 'AbortError' });

// Never return provider messages, URLs, request IDs or headers to the renderer.
function failure(detail = '') {
  if (/voice_access_denied|voice_not_found|invalid_voice_id/i.test(detail)) {
    return Error('豆包语音 3.0 音色不可用，请更换音色或检查音色权限');
  }
  if (/authorization_error|model_access_denied|insufficient_permissions|forbidden|requested[\s_]+resource.{0,512}?not[\s_]+granted/is.test(detail)) {
    return Error('豆包语音 3.0 未获授权，请在密钥所属项目的「开通管理」中检查语音合成大模型 3.0');
  }
  if (/authentication_error|unauthorized|(?:invalid|missing|expired|disabled)[\s_-]*api[\s_-]*key|invalid_authorization_header|\b401\b/i.test(detail)) {
    return Error('豆包语音 3.0 鉴权失败（401），请核对豆包语音控制台的 API Key 和启用状态');
  }
  if (/\b403\b/.test(detail)) return Error('豆包语音 3.0 访问被拒绝（403），请检查密钥所属项目的模型权限');
  if (/payment_required|insufficient_credits|\b402\b/.test(detail)) return Error('豆包语音 3.0 账户额度不足');
  if (/rate_limit_error|(?:rate|concurrent)_limit_exceeded|\b429\b/.test(detail)) return Error('豆包语音请求过于频繁，请稍后重试');
  if (/timeout|timed out/i.test(detail)) return Error('豆包语音 3.0 输出超时');
  return Error('豆包语音 3.0 输出失败，请检查连接和模型权限');
}

// Each stream owns its connection. An interrupted utterance cannot feed a
// later turn, even if the server has already queued audio for delivery.
export function createDoubao3({ apiKey, createSocket = undefined }) {
  const key = liveApiKey(apiKey);
  const connection = createOutputConnection(
    ({ voices, language }) => endpoint + encodeURIComponent(voices[language]) + '/streaming-input',
    () => ({ 'X-Api-Key': key, 'X-Request-Id': randomUUID() }), createSocket);
  let active, closed = false;
  function openStream({ signal = undefined, preferences, onAudio }) {
    if (closed || signal?.aborted) throw cancelled();
    if (active) throw Error('豆包语音 3.0 输出尚未结束');
    const { language, voices, rate, volume } = preferences;
    const voice = voices?.[language];
    if (preferences.tts !== 'doubao3' || !['zh', 'en', 'yue', 'ja', 'ko'].includes(language) || typeof voice !== 'string' ||
        !/^[a-z0-9_-]+$/i.test(voice) || !Number.isFinite(rate) || rate < .5 || rate > 2 ||
        !Number.isInteger(volume) || volume < 0 || volume > 100) throw Error('豆包语音 3.0 设置无效');
    if (!volume) {
      const done = Promise.resolve();
      return { write() {}, finish: () => done };
    }
    const pending = [];
    let socket, timeout, complete, response, tail;
    let phase = 'connecting', finishing = false, received = false, length = 0;
    const done = new Promise((resolve, reject) => {
      complete = error => error ? reject(error) : resolve();
    });
    // A barge-in may discard this stream before finish() is called.
    done.catch(() => {});

    function settle(error = undefined) {
      if (active !== settle) return;
      active = undefined;
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      pending.length = 0;
      complete(error);
      response?.destroy();
      if (socket?.readyState === 1) {
        try {
          if (!error) return socket.close();
          if (phase === 'ready') socket.send(JSON.stringify({ event: 'interrupt' }));
        } catch { /* Always disconnect below. */ }
      }
      if (socket && socket.readyState !== 3) socket.terminate();
    }
    function abort() { settle(cancelled()); }
    function deadline() {
      clearTimeout(timeout);
      timeout = setTimeout(() => settle(failure('timeout')), 20000);
    }
    function rejected(_, res) {
      if (active !== settle) return res.destroy();
      response = res;
      const status = String(res.statusCode);
      if (status !== '401' && status !== '403') return settle(failure(status));
      let body = '';
      const end = () => settle(failure(status + ' ' + body));
      clearTimeout(timeout);
      timeout = setTimeout(end, 2000);
      res.once('error', end);
      res.once('aborted', end);
      res.once('end', end);
      res.setEncoding('utf8');
      res.on('data', chunk => {
        body += chunk.slice(0, 4096 - body.length);
        if (body.length === 4096) end();
      });
    }
    function send(event, fields = {}) {
      if (active !== settle) return;
      try {
        deadline();
        socket.send(JSON.stringify({ event, ...fields }));
      } catch { settle(failure()); }
    }
    function play(audio) {
      if (!length || typeof audio !== 'string' || !audio) throw Error();
      let pcm = Buffer.from(audio, 'base64');
      if (pcm.toString('base64') !== audio) throw Error();
      // A WebSocket message need not end on a PCM16 sample boundary.
      if (tail) pcm = Buffer.concat([tail, pcm]);
      tail = pcm.length % 2 ? pcm.subarray(-1) : undefined;
      if (tail) pcm = pcm.subarray(0, -1);
      if (!pcm.length) return;
      // The service only accepts volume >= 0.5. Apply the rest locally.
      if (volume < 25) {
        for (let i = 0; i < pcm.length; i += 2) {
          pcm.writeInt16LE(Math.round(pcm.readInt16LE(i) * volume / 25), i);
        }
      }
      received = true;
      onAudio(new Uint8Array(pcm));
    }
    function receive(raw, binary) {
      if (active !== settle) return;
      try {
        if (binary) throw Error();
        const { event, audio, error, reason, is_final } = JSON.parse(raw.toString());
        if (event === 'error') return settle(failure([error?.type, error?.code].join(' ')));
        deadline();
        if (event === 'ready' && phase === 'starting') {
          phase = 'ready';
          for (const content of pending) send('text', { content });
          if (finishing) send('close');
          else if (pending.length) send('flush');
          pending.length = 0;
        } else if (phase !== 'ready') throw Error();
        else if (event === 'audio') play(audio);
        else if (event === 'final' && is_final === true) {
          if (reason === 'TTS_STREAM_FINAL_REASON_FLUSHED') return;
          if (!finishing || reason !== 'TTS_STREAM_FINAL_REASON_CLOSED' || tail) throw Error();
          if (length && !received) return settle(Error('豆包语音 3.0 输出结束，未收到音频'));
          settle();
        } else if (event !== 'alignment') throw Error();
      } catch { settle(failure()); }
    }

    active = settle;
    signal?.addEventListener('abort', abort, { once: true });
    deadline();
    try {
      socket = connection.open(preferences);
      socket.on('error', error => settle(failure(error.message)));
      socket.once('unexpected-response', rejected);
      socket.once('close', () => settle(Error('豆包语音 3.0 连接已断开')));
      socket.on('message', receive);
      socket.once('open', () => {
        phase = 'starting';
        send('init', {
          model_id: 'doubao-seed-tts-3.0', language_code: language,
          output_format: { format: 'pcm', sample_rate: 24000 },
          voice_settings: { speed: rate, volume: Math.max(.5, volume / 50) },
          enable_inline_tag: false,
        });
      });
    } catch { settle(failure()); }

    function write(content) {
      if (active !== settle || finishing || !content) return;
      if (typeof content !== 'string' || content.length > 20000 || length + content.length > 200000) {
        return settle(Error('单次朗读内容过长'));
      }
      length += content.length;
      if (phase !== 'ready') {
        pending.push(content);
        return;
      }
      // live-stream hands off stable phrases. Commit them immediately, while
      // the foreground model continues generating the rest of its answer.
      send('text', { content });
      send('flush');
    }
    function finish() {
      if (active === settle && !finishing) {
        finishing = true;
        if (phase === 'ready') send('close');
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
