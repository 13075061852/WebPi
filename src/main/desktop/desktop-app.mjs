import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { win32 } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

// The model only selects an identifier. No caller-controlled paths, arguments,
// shell interpolation, working directory, or PATH search.
const apps = {
  paint: { exe: 'mspaint.exe', process: /^mspaint(?:\.exe)?$/i },
  notepad: { exe: 'notepad.exe', process: /^notepad(?:\.exe)?$/i },
  calculator: { exe: 'calc.exe', process: /^(?:calculatorapp|calculator|calc)(?:\.exe)?$/i },
};
export const desktopApps = Object.freeze(Object.keys(apps));

function systemDirectory() {
  const kernel = createRequire(import.meta.url)('koffi').load('kernel32.dll');
  const read = kernel.func('uint GetSystemDirectoryW(void*, uint)');
  const buffer = Buffer.alloc(1024);
  const count = read(buffer, buffer.length / 2);
  if (!count || count >= buffer.length / 2) throw Error('无法定位 Windows 系统目录');
  return buffer.toString('utf16le', 0, count * 2);
}

async function startWindowsApp(exe, args) {
  // Do not wait for the launched GUI to close or kill it on cancellation.
  const child = spawn(exe, args, { shell: false, cwd: win32.dirname(exe), stdio: 'ignore' });
  await once(child, 'spawn');
  child.unref();
}

function matches(win, app) {
  if (!Number.isSafeInteger(win?.hwnd) || win.hwnd <= 0 ||
      !Number.isSafeInteger(win.processId) || win.processId <= 0 || win.processId === process.pid ||
      typeof win.className !== 'string' || !win.className || !win.title?.trim() ||
      ['Windows.Internal.Shell.TabProxyWindow', '#32770', 'tooltips_class32'].includes(win.className)) return false;
  // A minimized window may have no useful geometry until it is restored.
  if (!win.isMinimized && !(win.width > 0 && win.height > 0)) return false;
  if (apps[app].process.test(win.processName)) return true;
  // ApplicationFrameHost is shared by unrelated UWP apps. In particular,
  // never select the first host, or a document merely containing "Calculator".
  return app === 'calculator' && /^ApplicationFrameHost(?:\.exe)?$/i.test(win.processName) &&
    win.className === 'ApplicationFrameWindow' && /^(?:计算器|計算機|Calculator)$/i.test(win.title.trim());
}

function select(rows, app) {
  if (!Array.isArray(rows)) throw Error('无法确认已打开的应用窗口，已停止启动');
  const candidates = [...new Map(rows.filter(win => matches(win, app)).map(win => [win.hwnd, win])).values()];
  if (!candidates.length) return;
  const foreground = candidates.filter(win => win.isForeground);
  if (foreground.length === 1) return { win: foreground[0] };
  if (candidates.length === 1) return { win: candidates[0] };
  return { candidates, message: '已有多个同类窗口。请先核对候选窗口，再使用对应的 hwnd，不要重复打开。' };
}

// Keep only short-lived launch markers, not window titles or handles. A
// launcher can exit before a different process creates the actual UI.
export function createDesktopAppOpener({ getSystemDirectory = systemDirectory, start = startWindowsApp,
  now = () => performance.now(), wait = sleep } = {}) {
  const pending = new Map();
  return async function open({ app, list, signal, canStart = () => true, settle = undefined, notify = undefined }) {
    if (typeof app !== 'string' || !desktopApps.includes(app)) throw Error('仅支持打开画图、记事本和计算器');
    const check = () => {
      if (signal?.aborted) throw Error('已停止打开应用');
    };
    async function find(listSignal = signal) {
      check();
      const rows = await list(listSignal);
      check();
      const result = select(rows, app);
      if (result) pending.delete(app);
      return result;
    }
    const existing = await find();
    if (existing) return { ...existing, launched: false };
    const waiting = { candidates: [], pending: true, message: '已请求启动，尚未找到可用窗口。请稍后观察，不要重复启动。' };
    check();
    if (pending.get(app) > now()) return { ...waiting, launched: false };
    const directory = getSystemDirectory();
    const interrupted = { candidates: [], launched: false, message: '检测到用户接管，已停止打开应用。请勿自动重试。' };
    if (!canStart() && settle) {
      // The user may have launched the same app while we were yielding.
      await settle();
      const opened = await find();
      if (opened) return { ...opened, launched: false };
    }
    if (!canStart()) return interrupted;
    check();
    notify?.('launch');
    check();
    pending.set(app, now() + 30_000);
    try {
      try {
        await start(win32.join(directory, apps[app].exe), []);
      } catch (error) {
        // Store Paint on Windows 11 can lack the System32 launcher. Use its
        // fixed Microsoft package ID instead of a user-writable app alias.
        if (app !== 'paint' || error.code !== 'ENOENT') throw error;
        check();
        if (!canStart()) {
          pending.delete(app);
          return interrupted;
        }
        await start(win32.join(directory, '../explorer.exe'), ['shell:AppsFolder\\Microsoft.Paint_8wekyb3d8bbwe!App']);
      }
    } catch {
      pending.delete(app);
      check();
      throw Error('未能启动应用，请检查系统是否已安装或允许打开此应用');
    }
    check();
    notify?.('discover');
    const deadline = now() + 5000;
    const timeout = AbortSignal.timeout(5000);
    const probe = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let interval = 60;
    do {
      let found;
      // A failed query after launch must not make the model launch again.
      // Pre-launch enumeration, above, must still succeed before we start.
      try { found = await find(probe); }
      catch { check(); if (timeout.aborted) break; }
      if (found) return { ...found, launched: true };
      const left = deadline - now();
      if (left <= 0) break;
      await wait(Math.min(left, interval), undefined, { signal });
      interval = Math.min(200, interval + 40);
    } while (now() < deadline);
    check();
    return { ...waiting, launched: true };
  };
}
