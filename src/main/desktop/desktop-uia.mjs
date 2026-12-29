import { spawn } from 'node:child_process';
import path from 'node:path';
import { desktopExecutable, PaintDialogError } from './desktop-engine.mjs';

const patterns = new Map([
  ['invoke', ['InvokePattern', 'invoke']], ['select', ['SelectionItemPattern', 'select']],
  ['toggle-on', ['TogglePattern', 'toggle', 'none']], ['toggle-off', ['TogglePattern', 'toggle', 'none']],
  ['expand', ['ExpandCollapsePattern', 'expand', 'none']], ['collapse', ['ExpandCollapsePattern', 'collapse', 'none']],
]);

function validTree(data, request) {
  const root = data?.windows?.[0];
  if (data?.depth !== request.depth || !Array.isArray(data.windows) || data.windows.length !== 1 ||
      root?.hwnd !== request.hwnd || root.coordinateSpace !== 'physical-screen-pixels') return false;
  let count = 0;
  const valid = (nodes, depth) => depth >= 0 && Array.isArray(nodes) && nodes.every(node =>
    ++count <= 4096 && typeof node?.type === 'string' && typeof node.isEnabled === 'boolean' &&
    ['x','y','width','height'].every(k => Number.isSafeInteger(node[k])) &&
    ['name','selector','value','automationId','className'].every(k => !(k in node) || typeof node[k] === 'string') &&
    (!('children' in node) || valid(node.children, depth - 1)));
  return valid(root.elements, request.depth) && count > 0 && count === root.elementCount;
}

function validResult(data, request) {
  if (request.op === 'inspectFull') return validTree(data, request);
  if (request.op !== 'invoke') return data?.performed === true && Object.keys(data).length === 1;
  const [pattern, ...performed] = patterns.get(request.pattern);
  return data?.hwnd === request.hwnd && data.elementId === request.selector &&
    data.requestedAction === request.pattern && data.pattern === pattern &&
    performed.includes(data.performedAction) && Object.keys(data).length === 5;
}

const unavailable = new Set(['unsupported', 'uia_unavailable', 'invalid_request', 'response_limit']);
const review = Object.freeze({ needsReview: true, mayHaveExecuted: true });

// Separate from the observation pipe. The first message cannot send input.
// Once the commit write starts, even an EPIPE or timeout is an uncertain
// result. The caller must observe the target before any further input.
export function createDesktopUia({ launch = spawn, file = desktopExecutable, timeoutMs = 2500,
  idleMs = 30000, onSample = undefined } = {}) {
  let child, pending, idle;
  let sequence = 0;

  function close(error = 'unavailable', cause = undefined) {
    clearTimeout(idle);
    const proc = child;
    child = undefined;
    pending?.finish(undefined, error, cause);
    if (proc) {
      proc.stdin.destroy();
      proc.stdout.destroy();
      proc.kill();
    }
  }

  function start() {
    const system = process.env.SystemRoot || 'C:\\Windows';
    const proc = launch(file, ['--uia'], {
      cwd: path.dirname(file), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
      env: { SystemRoot: system, WINDIR: system, PATH: path.join(system, 'System32') },
    });
    child = proc;
    const fail = () => { if (proc === child) close(); };
    for (const stream of [proc, proc.stdin, proc.stdout]) stream.on('error', fail);
    proc.once('exit', fail);
    proc.stdout.once('end', fail);
    proc.stdout.setEncoding('utf8');
    let buffer = '';
    proc.stdout.on('data', chunk => {
      if (child !== proc) return;
      buffer += chunk;
      if (!pending || buffer.length > 4 * 1024 * 1024 + 2) return close('protocol');
      if (!buffer.includes('\n')) return;
      const line = buffer;
      buffer = '';
      if (line.indexOf('\n') !== line.length - 1) return close('protocol');
      try { pending.receive(JSON.parse(line)); }
      catch { close('protocol'); }
    });
  }

  async function request({ hwnd, processId, className }, fields, signal, guard = undefined) {
    signal.throwIfAborted();
    if (pending) throw Error('控件操作正在执行');
    const id = ++sequence;
    const payload = { id, hwnd, processId, className, ...fields };
    const line = JSON.stringify(payload) + '\n';
    if (Buffer.byteLength(line) > 200 * 1024 || fields.text?.length > 32767 ||
        [fields.text, fields.selector].some(s => s && /\p{Cs}/u.test(s))) {
      throw Error('控件参数过长或包含无效的 Unicode 字符');
    }
    clearTimeout(idle);
    if (!child) {
      try { start(); } catch { close(); return; }
    }
    const proc = child;
    const write = fields.op !== 'inspectFull';
    let committed = false;
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => close('timeout'), timeoutMs);
      const cancel = () => close('cancelled');
      function finish(data, error = undefined, cause = undefined) {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        pending = undefined;
        if (child) idle = setTimeout(() => close(), idleMs).unref();
        try { onSample?.({ op: fields.op, committed, ok: error === undefined, error }); } catch { /* diagnostic only */ }
        if (committed && data === undefined) return resolve(review);
        if (cause) return reject(cause);
        if (error === 'paint_dialog') return reject(new PaintDialogError());
        if (error === 'target_changed') return reject(Error('目标窗口发生变化，请重新观察'));
        if (error === 'ambiguous') return reject(Error('多个控件匹配同一标识，请重新观察'));
        if (error === 'unsupported') return reject(Error(fields.op === 'type'
          ? '此控件不支持定向输入。请重新确认焦点，需要时明确使用 keyboard 模式'
          : '未找到支持此操作的控件，请重新观察并使用当前控件标识'));
        if (error === 'invalid_request') return reject(Error('桌面组件与请求不匹配，请检查组件版本和参数'));
        if (error === 'blocked') return reject(Error('控件不可用、不可见或受保护，请重新观察'));
        if (error === 'protocol' && write) return reject(Error('控件操作响应异常，已停止，请重新观察'));
        resolve(data);
      }
      function receive(reply) {
        if (reply?.id !== id || Object.keys(reply).length !== 3) return close('protocol');
        if (reply.ok === false && typeof reply.error === 'string') {
          if (unavailable.has(reply.error) || ['blocked','target_changed','ambiguous','action_uncertain','paint_dialog'].includes(reply.error)) {
            if (!committed && reply.error === 'action_uncertain') return close('protocol');
            return finish(undefined, reply.error);
          }
          return close('protocol');
        }
        if (reply.ok !== true) return close('protocol');
        if (reply.ready === true && write && !committed) {
          try {
            guard();
            signal.throwIfAborted();
          } catch (error) { return close('cancelled', error); }
          if (child !== proc) return;
          committed = true;
          proc.stdin.write(JSON.stringify({ id, op: 'commit' }) + '\n');
          return;
        }
        if (write !== committed || !validResult(reply.data, payload)) return close('protocol');
        finish(reply.data);
      }
      pending = { finish, receive };
      signal.addEventListener('abort', cancel, { once: true });
      try { proc.stdin.write(line); } catch { close(); }
    });
    signal.throwIfAborted();
    return result;
  }

  return {
    inspect(win, depth, selector, signal) {
      return request(win, { op: 'inspectFull', depth, selector }, signal);
    },
    perform(win, { op, selector, pattern, text, background }, signal, guard) {
      if (typeof guard !== 'function' || !['type','invoke','fill'].includes(op) ||
          (op === 'invoke' && !patterns.has(pattern))) throw Error('不支持此控件操作');
      if (background !== undefined && (background !== true || op === 'type')) throw Error('后台窗口不支持定向输入');
      return request(win, { op, selector, pattern, text, background }, signal, guard);
    },
    dispose: () => close('cancelled', Error('控件操作已停止')),
  };
}
