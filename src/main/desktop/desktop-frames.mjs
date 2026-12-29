import { spawn } from 'node:child_process';
import path from 'node:path';
import { desktopExecutable } from './desktop-engine.mjs';
import { comparePatch, regionRect } from './desktop-observation.mjs';

const MAX_POINTS = 16384;
const changed = Symbol('target changed'), blocked = Symbol('capture blocked');
function bounds(win, area) {
  const window = regionRect(win), rect = regionRect(area);
  const { hwnd, processId, className } = win;
  if (![hwnd, processId].every(n => Number.isSafeInteger(n) && n > 0) || processId > 0xffffffff ||
      window.x + window.width > 0x7fffffff || window.y + window.height > 0x7fffffff ||
      typeof className !== 'string' || !className || className.length > 256 || className.includes('\0') ||
      rect.x < window.x || rect.y < window.y || rect.x + rect.width > window.x + window.width ||
      rect.y + rect.height > window.y + window.height || rect.width > 32768 || rect.height > 32768 ||
      rect.width * rect.height > 16_777_216) throw Error('目标窗口或截图范围无效，请重新观察');
  return { hwnd, processId, className, window, rect };
}

// One observation at a time. The header is bounded separately
// from its binary RGB payload. Never decode the payload as text or log it.
export function createDesktopFrames({ file = desktopExecutable, launch = spawn, idleMs = 30000,
  timeoutMs = 1800, retryMs = 15000, now = () => performance.now(), onSample = (_sample) => {} } = {}) {
  let child, pending, timer, warmup, serial = 0, retryAfter = 0;
  function close(failed = false) {
    clearImmediate(warmup);
    warmup = undefined;
    clearTimeout(timer);
    if (failed) retryAfter = now() + retryMs;
    const proc = child;
    child = undefined;
    pending?.finish(undefined);
    if (proc) {
      proc.stdin.destroy();
      proc.stdout.destroy();
      proc.kill();
    }
  }
  function start() {
    const system = process.env.SystemRoot || 'C:\\Windows';
    const proc = launch(file, ['--frames'], {
      cwd: path.dirname(file), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
      env: { SystemRoot: system, WINDIR: system, PATH: path.join(system, 'System32') },
    });
    child = proc;
    const fail = () => { if (child === proc) close(true); };
    for (const stream of [proc, proc.stdin, proc.stdout]) stream.on('error', fail);
    proc.once('exit', fail);
    proc.stdout.once('end', fail);
    proc.stdout.on('data', chunk => {
      if (child !== proc) return;
      const row = pending;
      if (!row) return fail();
      if (!row.pixels) {
        const end = chunk.indexOf(10);
        const part = end < 0 ? chunk : chunk.subarray(0, end);
        if (row.header.length + part.length > 1024) return fail();
        row.header += part.toString('latin1');
        if (end < 0) return;
        let reply;
        try { reply = JSON.parse(row.header); } catch { return fail(); }
        if (reply?.id !== row.id) return fail();
        if (reply.ok === false) {
          if (chunk.length !== end + 1) return fail();
          if (reply.error === 'target_changed') return row.finish(changed);
          if (reply.error === 'observation_blocked') return row.finish(blocked);
          // A single provider may not implement PrintWindow. Keep the helper
          // available for the next request, including the foreground path.
          if (row.op === 'captureWindow' && reply.error === 'capture_unavailable') return row.finish(undefined);
          return fail();
        }
        if (reply.ok !== true) return fail();
        if (row.op === 'checkInk') {
          if (chunk.length !== end + 1 || typeof reply.match !== 'boolean') return fail();
          return row.finish(reply.match);
        }
        if (reply.bytes !== row.size) return fail();
        if (row.op === 'sample' && (typeof reply.changed !== 'boolean' ||
            !Number.isFinite(reply.ratio) || reply.ratio < 0 || reply.ratio > 1)) return fail();
        row.reply = reply;
        row.pixels = Buffer.allocUnsafe(row.size);
        chunk = chunk.subarray(end + 1);
      }
      if (chunk.length > row.size - row.offset) return fail();
      row.offset += chunk.copy(row.pixels, row.offset);
      if (row.offset === row.size) {
        const live = { rect: row.rect, pixels: row.pixels };
        row.finish(row.op === 'sample' ? { live, changed: row.reply.changed, ratio: row.reply.ratio } : live);
      }
    });
  }

  async function read(op, win, area, signal, before = undefined, points = undefined) {
    signal.throwIfAborted();
    const fields = bounds(win, area);
    const { rect } = fields;
    const size = rect.width * rect.height * 3;
    if ((op === 'sample' || op === 'checkInk') &&
        (!Buffer.isBuffer(before) || before.length !== size)) throw Error('目标区域缺少有效的参考像素');
    if (op === 'sample' && (rect.width > 36 || rect.height > 24)) throw Error('目标采样范围过大');
    if (op === 'checkInk') {
      if (!Array.isArray(points)) throw Error('缺少绘制位置');
      if (points.length > MAX_POINTS) return;
      if (!points.every(p => Array.isArray(p) && p.length === 2 &&
          p.every(Number.isSafeInteger) && p[0] >= rect.x && p[0] < rect.x + rect.width &&
          p[1] >= rect.y && p[1] < rect.y + rect.height)) throw Error('绘制位置超出截图范围');
    }
    if (pending || now() < retryAfter) return;
    const id = ++serial;
    const header = JSON.stringify({ id, op, ...fields, points }) + '\n';
    if (Buffer.byteLength(header) > 512 * 1024) return;
    clearTimeout(timer);
    if (!child) {
      try { start(); } catch { close(true); return; }
    }
    const data = await new Promise(resolve => {
      const abort = () => close();
      const timeout = setTimeout(() => close(true), timeoutMs);
      pending = { op, id, rect, size, header: '', offset: 0, finish(result) {
        clearTimeout(timeout);
        signal.removeEventListener('abort', abort);
        pending = undefined;
        if (child) timer = setTimeout(() => close(), idleMs).unref();
        resolve(result);
      } };
      signal.addEventListener('abort', abort, { once: true });
      try {
        child.stdin.write(header);
        if (before) child.stdin.write(before);
      } catch { close(true); }
    });
    signal.throwIfAborted();
    if (data === changed) throw Error('目标窗口已变化，请重新观察');
    if (data === blocked) throw Error('窗口不可见或受保护，已停止观察');
    onSample({ op, native: data !== undefined });
    return data;
  }
  return {
    get running() { return !!child; },
    prepare() {
      if (child || warmup || now() < retryAfter) return;
      // First return the existing in-process screenshot. Warm up only after
      // that response, and cancel the launch if the owner revokes its lease.
      warmup = setImmediate(() => {
        warmup = undefined;
        if (child || now() < retryAfter) return;
        try {
          start();
          timer = setTimeout(() => close(), idleMs).unref();
        } catch { close(true); }
      }).unref();
    },
    capture: (win, rect, signal) => read('capture', win, rect, signal),
    async captureWindow(win, signal) {
      const frame = await read('captureWindow', win, win, signal);
      // Never fall back to desktop pixels at a hidden or obscured location.
      if (!frame) throw Error('无法获取后台窗口内容，请将窗口切到前台后重试');
      return frame;
    },
    async sample(win, patch, signal) {
      const result = await read('sample', win, patch.rect, signal, patch.pixels);
      // An unchanged decision is the only one that can permit input. If the
      // bytes differ, require the existing hover/text tolerance to agree.
      if (result && !result.changed && !patch.pixels.equals(result.live.pixels)) {
        const verified = await comparePatch(patch, result.live);
        signal.throwIfAborted();
        if (verified.changed || result.ratio >= 0.005) return { ...result, changed: true };
      }
      return result;
    },
    checkInk: (win, rect, pixels, points, signal) => read('checkInk', win, rect, signal, pixels, points),
    dispose: () => close(),
  };
}
