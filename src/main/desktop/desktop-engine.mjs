import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const executable = path.basename(root).endsWith('.asar')
  ? path.join(process.resourcesPath, 'desktop-tools', 'halo-desktop.exe')
  : path.join(root, 'build', 'generated', 'halo-desktop.exe');
const targetChanged = Symbol('target changed');

function windowRow(row) {
  return row && Number.isSafeInteger(row.hwnd) && row.hwnd > 0 &&
    Number.isSafeInteger(row.processId) && row.processId > 0 &&
    ['className', 'title', 'processName'].every(k => typeof row[k] === 'string') &&
    ['x', 'y', 'width', 'height'].every(k => Number.isSafeInteger(row[k])) &&
    typeof row.isMinimized === 'boolean' && typeof row.isForeground === 'boolean';
}

function taskbarRect(rect) {
  return rect && ['x', 'y', 'width', 'height'].every(key => Number.isSafeInteger(rect[key])) &&
    rect.width > 0 && rect.height > 0;
}

// One private pipe per active controller. No socket, shell or caller-supplied
// executable. Only observations may fall back to the CLI, never inputs.
export function createDesktopEngine({ launch = spawn, file = executable, idleMs = 30000,
  timeoutMs = 850, retryMs = 15000, now = () => performance.now() } = {}) {
  let child, pending, idle;
  let sequence = 0, retryAfter = 0, retryUiaAfter = 0;

  function close(failed = false) {
    clearTimeout(idle);
    if (failed) retryAfter = now() + retryMs;
    const old = child;
    child = undefined;
    pending?.finish(undefined);
    if (old) {
      old.stdin.destroy();
      old.stdout.destroy();
      old.kill();
    }
  }

  function start() {
    const system = process.env.SystemRoot || 'C:\\Windows';
    const proc = launch(file, [], {
      cwd: path.dirname(file), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
      env: { SystemRoot: system, WINDIR: system, PATH: path.join(system, 'System32') },
    });
    child = proc;
    const fail = () => { if (child === proc) close(true); };
    for (const stream of [proc, proc.stdin, proc.stdout]) stream.on('error', fail);
    proc.once('exit', fail);
    proc.stdout.once('end', fail);
    let data = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', chunk => {
      if (proc !== child) return;
      if (!pending || (data += chunk).length > 4 * 1024 * 1024 + 2) return fail();
      if (!data.endsWith('\n')) return;
      try {
        const reply = JSON.parse(data);
        data = '';
        if (reply.id !== pending.id) return fail();
        if (reply.ok === false && (pending.op === 'hasText' || pending.op === 'focusedText')) {
          // A foreground or identity change invalidates the sequence. A
          // broken accessibility provider need not slow down enumeration.
          if (reply.error === 'target_changed') return pending.finish(targetChanged);
          // An unreadable editor is not evidence of a mismatch, and must
          // not disable waitFor probes in the rest of the same batch.
          if (reply.error === 'focus_unavailable' && pending.op === 'focusedText') return pending.finish(undefined);
          if (reply.error === 'uia_unavailable') {
            retryUiaAfter = now() + retryMs;
            return pending.finish(undefined);
          }
        }
        if (reply.ok !== true || !pending.accept(reply.data)) return fail();
        pending.finish(reply.data);
      } catch { fail(); }
    });
  }

  async function request(fields, signal, accept) {
    signal.throwIfAborted();
    if (now() < retryAfter || (fields.op !== 'list' && now() < retryUiaAfter) || pending) return;
    const id = ++sequence;
    const line = JSON.stringify({ id, ...fields }) + '\n';
    if (Buffer.byteLength(line) > 8192) return;
    clearTimeout(idle);
    if (!child) {
      try { start(); } catch { close(true); return; }
    }
    const data = await new Promise(resolve => {
      const timeout = setTimeout(() => close(true), timeoutMs);
      const cancel = () => close();
      pending = { id, op: fields.op, accept, finish(value) {
        clearTimeout(timeout);
        signal.removeEventListener('abort', cancel);
        pending = undefined;
        if (child) idle = setTimeout(() => close(), idleMs).unref();
        resolve(value);
      } };
      signal.addEventListener('abort', cancel, { once: true });
      try { child.stdin.write(line); } catch { close(true); }
    });
    signal.throwIfAborted();
    if (data === targetChanged) throw Error('目标窗口在等待期间发生变化，请重新观察');
    return data;
  }
  return {
    list: signal => request({ op: 'list' }, signal, rows => Array.isArray(rows) &&
      rows.length > 0 && rows.every(windowRow)),
    taskbars: signal => request({ op: 'taskbars' }, signal, rows => Array.isArray(rows) &&
      rows.length <= 64 && rows.every(bar => taskbarRect(bar) && Array.isArray(bar.occupied) &&
        bar.occupied.length <= 4096 && bar.occupied.every(taskbarRect))),
    hasText: ({ hwnd, processId, className }, text, signal) =>
      request({ op: 'hasText', hwnd, processId, className, text }, signal, value => typeof value === 'boolean'),
    async focusedText({ hwnd, processId, className }, text, signal) {
      signal.throwIfAborted();
      if (typeof text !== 'string' || !text.length || text.length > 4000 || text.includes('\0') || /\p{Cs}/u.test(text)) return;
      return request({ op: 'focusedText', hwnd, processId, className, text }, signal, value => typeof value === 'boolean');
    },
    dispose: () => close(),
  };
}
