import { EventEmitter } from 'node:events';
import https from 'node:https';
import WebSocket from 'ws';

// Never change the agent, dispatcher or environment used by the foreground
// model and project tasks. A blank proxyEnv also ignores inherited proxies.
const direct = new https.Agent({ keepAlive: true, proxyEnv: {} });
const connect = (url, options) => new WebSocket(url, options);
const networkErrors = new Set(['EAI_AGAIN', 'ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET',
  'ENETUNREACH', 'EHOSTUNREACH', 'ETIMEDOUT', 'EPIPE', 'ENETDOWN', 'EHOSTDOWN']);

// Only the handshake can change route. Once open, the provider owns the
// connection: never replay a task, microphone packet or synthesis request.
export class VoiceSocket extends EventEmitter {
  constructor(url, options, network = 'smart', createSocket = connect, warm = false) {
    super();
    this.claimed = !warm;
    this.connecting = true;
    this.retryable = true;
    const dial = agent => {
      const fallback = network === 'smart' && agent === direct && process.env.HALO_PROXY_MODE === 'proxy';
      let warmConnected = false;
      const retry = () => {
        if (!fallback || !this.connecting || this.socket !== ws || process.env.HALO_PROXY_MODE !== 'proxy') return false;
        // An idle peer may close while the model is still thinking. The
        // direct path worked, so drop that reservation instead of rerouting.
        if (warmConnected && !this.claimed) return false;
        this.retryable = false;
        this.socket = undefined;
        this.pending = undefined;
        clearTimeout(this.timer);
        ws.terminate();
        try { dial(https.globalAgent); }
        catch { this.emit('error', Error('语音代理连接失败')); }
        return true;
      };
      // ws calls finishRequest synchronously. During preconnect, let Node
      // negotiate TCP/TLS but withhold the authenticated HTTP upgrade.
      const ws = this.socket = createSocket(url, {
        ...options, agent, followRedirects: false, perMessageDeflate: false, handshakeTimeout: 15000,
        finishRequest: req => {
          if (this.claimed) return req.end();
          this.pending = req;
          req.once('socket', socket => {
            const secure = () => {
              if (this.pending !== req) return;
              warmConnected = true;
              clearTimeout(this.timer);
            };
            if (socket.authorized && !socket.secureConnecting) secure();
            else socket.once('secureConnect', secure);
          });
        },
      });
      this.arm = () => {
        clearTimeout(this.timer);
        if (fallback) this.timer = setTimeout(retry, 1800).unref();
      };
      this.arm();
      ws.on('error', error => {
        if (this.socket !== ws || this.stopped) return;
        if (!networkErrors.has(error.code)) this.retryable = false;
        else if (retry()) return;
        this.endHandshake();
        this.emit('error', error);
      });
      ws.once('close', () => {
        if (this.socket !== ws) return;
        this.endHandshake();
        this.emit('close');
      });
      ws.once('unexpected-response', (req, response) => {
        if (this.socket !== ws || this.stopped) return response.destroy();
        this.retryable = false;
        this.endHandshake();
        if (!this.emit('unexpected-response', req, response)) {
          response.destroy();
          this.emit('error', Error('Unexpected server response: ' + response.statusCode));
        }
      });
      ws.once('open', () => {
        if (this.socket !== ws || this.stopped) return;
        this.endHandshake();
        this.emit('open');
      });
      for (const name of ['message', 'pong']) ws.on(name, (...args) => {
        if (this.socket === ws && !this.stopped) this.emit(name, ...args);
      });
    };
    dial(network === 'global' ? https.globalAgent : direct);
  }

  endHandshake() {
    this.connecting = false;
    this.pending = undefined;
    clearTimeout(this.timer);
  }
  claim() {
    this.claimed = true;
    const req = this.pending;
    this.pending = undefined;
    if (req) {
      this.arm();
      req.end();
    }
    return this;
  }
  get readyState() { return this.socket?.readyState ?? 3; }
  get bufferedAmount() { return this.socket.bufferedAmount; }
  send(data) { this.socket.send(data); }
  ping() { this.socket.ping(); }
  close() { this.endHandshake(); this.socket?.close(); }
  terminate() {
    this.stopped = true;
    this.endHandshake();
    this.socket?.terminate();
  }
}

// One speculative connection per output service. Voice-specific URLs (Doubao
// 3.0) must still match when the model has finished choosing a reply.
export function createOutputConnection(urlFor, headers, createSocket) {
  let idle;
  function dial(url, network, warm) {
    return new VoiceSocket(url, { headers: headers(), maxPayload: 4 * 1024 * 1024 }, network, createSocket, warm);
  }
  function detach() {
    if (!idle) return;
    clearTimeout(idle.timer);
    idle.signal?.removeEventListener('abort', discard);
    idle.socket.off('error', discard);
    idle.socket.off('close', discard);
    idle = undefined;
  }
  function discard() {
    const socket = idle?.socket;
    detach();
    socket?.terminate();
  }
  function warmup(signal, preferences) {
    if (!preferences?.volume || signal?.aborted) return;
    try {
      const url = urlFor(preferences);
      const network = preferences.network ?? 'smart';
      if (idle && idle.url === url && idle.network === network && idle.signal === signal) return;
      discard();
      const socket = dial(url, network, true);
      idle = { url, network, signal, socket, timer: setTimeout(discard, 10000).unref() };
      socket.once('error', discard);
      socket.once('close', discard);
      signal?.addEventListener('abort', discard, { once: true });
    } catch { discard(); }
  }
  function open(preferences) {
    const url = urlFor(preferences);
    const network = preferences.network ?? 'smart';
    if (idle && idle.url === url && idle.network === network && idle.socket.readyState === 0) {
      const { socket } = idle;
      detach();
      try { return socket.claim(); } catch { socket.terminate(); }
    }
    discard();
    return dial(url, network, false);
  }
  return { warmup, open, discard };
}
