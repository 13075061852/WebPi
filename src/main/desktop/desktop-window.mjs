import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { createFocusReader } from './desktop-keyboard.mjs';
import { createDesktopStatus, statusStyle } from './desktop-status.mjs';

// Load only on first desktop use. All geometry, including UIA coordinates,
// is in physical screen pixels. Never use the invisible resize margin as the
// visible border, or the visible DWM frame as the screenshot origin.
export function createDesktopWindow() {
  const koffi = createRequire(import.meta.url)('koffi');
  const user = koffi.load('user32.dll');
  const dwm = koffi.load('dwmapi.dll');
  const foreground = user.func('uintptr_t GetForegroundWindow()');
  const hung = user.func('int IsHungAppWindow(uintptr_t)');
  const setForeground = user.func('int SetForegroundWindow(uintptr_t)');
  const showAsync = user.func('int ShowWindowAsync(uintptr_t, int)');
  const enabled = user.func('int IsWindowEnabled(uintptr_t)');
  const input = user.func('int GetLastInputInfo(void*)');
  const stamp = new Uint32Array([8, 0]);
  const owner = user.func('uint GetWindowThreadProcessId(uintptr_t, void*)');
  const className = user.func('int GetClassNameW(uintptr_t, void*, int)');
  const windowText = user.func('int GetWindowTextW(uintptr_t, void*, int)');
  const visible = user.func('int IsWindowVisible(uintptr_t)');
  const minimized = user.func('int IsIconic(uintptr_t)');
  const affinity = user.func('int GetWindowDisplayAffinity(uintptr_t, void*)');
  const kernel = koffi.load('kernel32.dll');
  const lastError = kernel.func('uint GetLastError()');
  function canCapture(hwnd) {
    const flags = new Uint32Array(1);
    const ok = affinity(hwnd, flags);
    // Some window types do not support the query. A protected surface or
    // explicit access denial must never be retried via a different backend.
    return (ok || lastError() !== 5) && flags[0] === 0;
  }
  const bounds = user.func('int GetWindowRect(uintptr_t, void*)');
  const attribute = dwm.func('int DwmGetWindowAttribute(uintptr_t, uint, void*, uint)');
  const atPoint = user.func('uintptr_t WindowFromPoint(int64_t)');
  const ancestor = user.func('uintptr_t GetAncestor(uintptr_t, uint)');
  const pid = new Uint32Array(1);
  const name = Buffer.alloc(512);
  const pixels = new Int32Array(4);
  const cloaked = new Uint32Array(1);
  const toRect = () => ({ x: pixels[0], y: pixels[1], width: pixels[2] - pixels[0], height: pixels[3] - pixels[1] });

  function read(target) {
    const { hwnd } = target;
    if (!owner(hwnd, pid) || pid[0] !== target.processId || pid[0] === process.pid || !visible(hwnd)) return null;
    const length = className(hwnd, name, 256);
    if (!length || name.toString('utf16le', 0, length * 2) !== target.className || !bounds(hwnd, pixels)) return null;
    const rect = toRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const iconic = !!minimized(hwnd);
    const hidden = iconic || (attribute(hwnd, 14, cloaked, 4) === 0 && !!cloaked[0]);
    const frame = attribute(hwnd, 9, pixels, 16) === 0 ? toRect() : rect;
    return { rect, frame, hidden, minimized: iconic, isForeground: !hidden && foreground() === hwnd };
  }
  function hit(hwnd, x, y) {
    // POINT is passed by value on Windows x64. Preserve negative monitor origins.
    const point = (BigInt(y) << 32n) | BigInt(x >>> 0);
    const target = atPoint(point);
    return !!target && ancestor(target, 2 /* GA_ROOT */) === hwnd;
  }
  function title(hwnd) {
    const text = Buffer.alloc(4096);
    const length = windowText(hwnd, text, text.length / 2);
    return text.toString('utf16le', 0, length * 2);
  }
  // Keep discovery available during a helper restart. Walk top-level windows
  // only, cap the traversal and recheck each identity before returning it.
  function list(signal) {
    const first = user.func('uintptr_t GetTopWindow(uintptr_t)');
    const sibling = user.func('uintptr_t GetWindow(uintptr_t, uint)');
    const open = kernel.func('uintptr_t OpenProcess(uint, int, uint)');
    const query = kernel.func('int QueryFullProcessImageNameW(uintptr_t, uint, void*, void*)');
    const close = kernel.func('int CloseHandle(uintptr_t)');
    const seen = new Set(), rows = [], image = Buffer.alloc(65536);
    for (let hwnd = first(0); hwnd; hwnd = sibling(hwnd, 2 /* GW_HWNDNEXT */)) {
      signal.throwIfAborted();
      if (seen.has(hwnd) || seen.size >= 16384) throw Error('窗口列表发生变化，请重新 list');
      seen.add(hwnd);
      if (!visible(hwnd) || !owner(hwnd, pid) || !pid[0] || pid[0] === process.pid) continue;
      const length = className(hwnd, name, 256);
      if (!length) continue;
      const win = { hwnd, processId: pid[0], className: name.toString('utf16le', 0, length * 2) };
      if (win.className === 'Windows.Internal.Shell.TabProxyWindow') continue;
      const caption = title(hwnd);
      if (!caption) continue;
      let processName = 'unknown';
      const handle = open(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, 0, win.processId);
      if (handle) {
        const size = new Uint32Array([image.length / 2]);
        try {
          if (query(handle, 0, image, size)) processName =
            image.toString('utf16le', 0, size[0] * 2).split('\\').at(-1).replace(/\.exe$/i, '');
        } finally { close(handle); }
      }
      const current = read(win);
      if (current && (!current.hidden || current.minimized)) {
        rows.push({ ...win, ...current.rect, processName, title: caption,
          isMinimized: current.minimized, isForeground: current.isForeground });
      }
    }
    return rows;
  }
  function isGrid(child) {
    const length = className(child, name, 256);
    return !!length && name.toString('utf16le', 0, length * 2) === 'EXCEL7';
  }
  function inputStamp() {
    return input(stamp) ? stamp[1] : undefined;
  }
  function activate(win, started, launched) {
    // Ask Windows to switch applications, then verify the live HWND.
    const state = read(win);
    const { hwnd } = win;
    if (!state || state.hidden || state.isForeground || !enabled(hwnd) ||
        started === undefined || inputStamp() !== started) return;
    if (setForeground(hwnd) || !launched || foreground() === hwnd) return;
    // A new Store app can be created behind its launcher. Ask its UI thread
    // to restore it once, without changing existing windows or injecting keys.
    if (inputStamp() === started && read(win) && showAsync(hwnd, 7 /* SW_SHOWMINNOACTIVE */)) {
      showAsync(hwnd, 9 /* SW_RESTORE */);
    }
  }
  return { list, read, hit, title, activate, inputStamp, foreground, canCapture, isHung: hwnd => !!hung(hwnd),
    ...createInputReader(user, inputStamp),
    focus: createFocusReader(user), isGrid, placement: createPlacement(user, read, minimized, ancestor),
    ...createBorder(user, koffi.load('gdi32.dll')) };
}

// No typed characters are read or stored. GetLastInputInfo covers normal
// typing and auto-repeat. Check modifiers, navigation keys and buttons
// separately so holding one down blocks idle resumption between events.
export function createInputReader(user, inputStamp) {
  const get = user.func('int GetCursorPos(void*)');
  const state = user.func('short GetAsyncKeyState(int)');
  const cursor = new Int32Array(2);
  const buttons = [1, 2, 4, 5, 6];
  const keys = [8, 9, 13, 16, 17, 18, 32, 33, 34, 35, 36, 37, 38, 39, 40, 45, 46, 91, 92];
  const escapeDown = () => state(27) < 0;
  function userInput() {
    const stamp = inputStamp();
    if (stamp === undefined || !get(cursor)) throw Error('无法确认当前键鼠状态，已暂停桌面操作');
    const escape = escapeDown();
    let held = escape, mousePressed = false;
    for (const button of buttons) {
      const value = state(button);
      if (value < 0) held = true;
      // The low bit may reveal short clicks between samples. Its absence
      // cannot prove the user did not click, so still verify the target.
      if (value & 0x8001) mousePressed = true;
    }
    held ||= keys.some(vk => state(vk) < 0);
    return { point: { x: cursor[0], y: cursor[1] }, stamp, held, escape, mousePressed };
  }
  return { userInput, escapeDown };
}

function createPlacement(user, read, minimized, ancestor) {
  const maximized = user.func('int IsZoomed(uintptr_t)');
  const show = user.func('int ShowWindowAsync(uintptr_t, int)');
  const position = user.func('int SetWindowPos(uintptr_t, intptr_t, int, int, int, int, uint)');
  const monitor = user.func('uintptr_t MonitorFromRect(void*, uint)');
  const monitorInfo = user.func('int GetMonitorInfoW(uintptr_t, void*)');
  const shell = new Set(['Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd', '#32769']);

  function checkBounds({ x, y, width, height }) {
    if (![x, y, width, height].every(Number.isSafeInteger) || Math.abs(x) > 0x3fffffff || Math.abs(y) > 0x3fffffff ||
        width < 10 || height < 10 || width > 65535 || height > 65535 || width * height > 40_000_000) {
      throw Error('请提供有效的窗口屏幕坐标和尺寸（整数像素）');
    }
    // Keep a grabbable part of the title bar on a real monitor's work area.
    // A virtual desktop bounding box alone would also allow gaps between displays.
    const header = new Int32Array([x, y, x + width, y + Math.min(40, height)]);
    const display = monitor(header, 0 /* MONITOR_DEFAULTTONULL */);
    const info = new Int32Array(10); // MONITORINFO: cbSize, rcMonitor, rcWork, dwFlags
    info[0] = info.byteLength;
    if (!display || !monitorInfo(display, info) ||
        Math.min(header[2], info[7]) - Math.max(x, info[5]) < Math.min(width, 120) ||
        Math.min(header[3], info[8]) - Math.max(y, info[6]) < Math.min(height, 24)) {
      throw Error('目标位置会让窗口标题栏移出屏幕工作区，请调整位置');
    }
  }

  return async function placement(target, args, signal) {
    const { hwnd } = target;
    if (shell.has(target.className) || ancestor(hwnd, 2 /* GA_ROOT */) !== hwnd) throw Error('仅可调整应用主窗口或对话框');
    const snapshot = (transition = false) => {
      if (signal?.aborted) throw Error('窗口操作已停止');
      const state = read(target);
      if (!state) throw Error('目标窗口已关闭或身份已变化，请重新 list');
      const iconic = !!minimized(hwnd);
      if (state.hidden && !iconic) {
        if (transition) return null; // DWM can briefly cloak a restoring window.
        throw Error('目标窗口不在当前桌面');
      }
      return { rect: state.rect, minimized: iconic, maximized: !iconic && !!maximized(hwnd) };
    };
    const action = args.windowAction;
    const before = snapshot();
    const move = action === 'move';
    let done;
    if (move || action === 'resize') {
      if (before.minimized || before.maximized) throw Error('请先用 restore 还原窗口，再移动或调整大小');
      const requested = move ? { ...before.rect, x: args.left, y: args.top } :
        { ...before.rect, width: args.width, height: args.height };
      checkBounds(requested);
      done = ({ rect }) => move ? rect.x === requested.x && rect.y === requested.y :
        rect.width === requested.width && rect.height === requested.height;
      // ASYNCWINDOWPOS | NOOWNERZORDER | NOACTIVATE | NOZORDER | NOSIZE or NOMOVE.
      const flags = 0x4214 | (move ? 1 : 2);
      if (!done(before) && !position(hwnd, 0, requested.x, requested.y, requested.width, requested.height, flags)) {
        throw Error('Windows 无法调整目标窗口的位置或尺寸');
      }
    } else {
      const command = action === 'maximize' ? 3 : action === 'minimize' ? 6 : action === 'restore' ? 1 : 0;
      if (!command) throw Error('未知窗口操作');
      done = state => state.maximized === (action === 'maximize') && state.minimized === (action === 'minimize');
      if (!done(before) && !show(hwnd, command)) throw Error('Windows 无法切换目标窗口状态');
    }
    // Async Windows APIs only confirm dispatch. Report the observed result.
    for (let attempt = 0; attempt < 50; attempt++) {
      const state = snapshot(true);
      if (state && done(state)) return { performed: true, ...state };
      await sleep(40, undefined, { signal });
    }
    throw Error('未能确认窗口达到指定状态或尺寸，应用可能限制了此操作，请重新观察');
  };
}

// Keep the border immediately above the target. The much smaller status
// strip can then update independently without repainting the full desktop.
function createBorder(user, gdi) {
  const create = user.func('uintptr_t CreateWindowExW(uint, str16, str16, uint, int, int, int, int, uintptr_t, uintptr_t, uintptr_t, uintptr_t)');
  const destroy = user.func('int DestroyWindow(uintptr_t)');
  const above = user.func('uintptr_t GetWindow(uintptr_t, uint)');
  const style = user.func('int GetWindowLongW(uintptr_t, int)');
  const topmost = hwnd => !!(style(hwnd, -20 /* GWL_EXSTYLE */) & 8);
  const position = user.func('int SetWindowPos(uintptr_t, intptr_t, int, int, int, int, uint)');
  const dpi = user.func('uint GetDpiForWindow(uintptr_t)');
  const update = user.func('int UpdateLayeredWindow(uintptr_t, uintptr_t, void*, void*, uintptr_t, void*, uint, void*, uint)');
  const createDC = gdi.func('uintptr_t CreateCompatibleDC(uintptr_t)');
  const bitmap = gdi.func('uintptr_t CreateBitmap(int, int, uint, uint, void*)');
  const select = gdi.func('uintptr_t SelectObject(uintptr_t, uintptr_t)');
  const free = gdi.func('int DeleteObject(uintptr_t)');
  const deleteDC = gdi.func('int DeleteDC(uintptr_t)');
  const stock = gdi.func('uintptr_t GetStockObject(int)');
  const color = gdi.func('uint SetDCBrushColor(uintptr_t, uint)');
  const fill = user.func('int FillRect(uintptr_t, void*, uintptr_t)');
  const outline = user.func('int FrameRect(uintptr_t, void*, uintptr_t)');
  const strip = createDesktopStatus({ user, gdi, create, destroy, above, topmost, position, update,
    createDC, select, free, deleteDC });
  let handle = 0, last;

  function hide() {
    strip.hide();
    if (handle) destroy(handle);
    handle = 0;
    last = undefined;
  }

  function paint(width, height, stroke, style) {
    // Repaint only on resize or phase change. Avoid allocating and copying
    // a full-screen JS pixel array on every tick during a resize.
    const dc = createDC(0);
    const image = bitmap(width, height, 1, 32, null);
    const old = dc && image && select(dc, image);
    try {
      const edge = i => new Int32Array([i, i, width - i, height - i]);
      // Black is the transparent color key. COLORREF uses 0x00bbggrr.
      if (!old || !fill(dc, edge(0), stock(4 /* BLACK_BRUSH */))) throw Error('无法初始化桌面操作边框');
      const brush = stock(18 /* DC_BRUSH */);
      for (let i = 0; i <= stroke; i++) {
        color(dc, i === stroke ? style.seam : style.edge);
        if (!outline(dc, edge(i), brush)) throw Error('无法绘制桌面操作边框');
      }
      if (!update(handle, 0, null, new Int32Array([width, height]), dc, new Int32Array(2), 0, null, 1 /* ULW_COLORKEY */)) {
        throw Error('无法绘制桌面操作边框');
      }
    } finally {
      if (old) select(dc, old);
      if (image) free(image);
      if (dc) deleteDC(dc);
    }
  }

  function show(hwnd, frame, status = undefined) {
    const { x, y, width, height } = frame;
    if (width < 10 || height < 10 || width * height > 40_000_000) throw Error('目标窗口尺寸异常');
    const scale = Math.max(1, Math.min(4, (dpi(hwnd) || 96) / 96));
    const stroke = Math.min(4, Math.round(2 * scale));
    const palette = statusStyle(status?.phase);
    if (!handle) {
      // WS_EX_NOACTIVATE | LAYERED | TOOLWINDOW | TRANSPARENT, WS_POPUP
      handle = create(0x080800a0, 'STATIC', '', 0x80000000, x, y, width, height, 0, 0, 0, 0);
      if (!handle) throw Error('无法创建桌面操作边框');
    }
    const pinned = topmost(hwnd);
    if (pinned !== topmost(handle) && !position(handle, pinned ? -1 : -2, 0, 0, 0, 0, 0x213)) {
      throw Error('无法同步目标窗口的置顶状态');
    }
    const previous = above(hwnd, 3 /* GW_HWNDPREV */);
    const resize = last?.width !== width || last?.height !== height || last?.stroke !== stroke;
    if (resize || last.palette !== palette) paint(width, height, stroke, palette);
    if (resize || last.x !== x || last.y !== y || previous !== handle) {
      // SWP_NOACTIVATE | SHOWWINDOW | NOOWNERZORDER, optionally NOZORDER.
      const insertAfter = previous && !pinned && topmost(previous) ? 0 : previous;
      if (!position(handle, insertAfter, x, y, width, height, 0x250 | (previous === handle ? 4 : 0))) {
        throw Error('无法定位桌面操作边框');
      }
      last = { ...frame, stroke, palette };
    } else last.palette = palette;
    strip.show(handle, frame, scale, pinned, status);
  }
  return { show, hide, suspendStatus: strip.suspend };
}
