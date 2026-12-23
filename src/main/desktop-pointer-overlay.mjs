import { createRequire } from 'node:module';

/** @typedef {{x: number, y: number}} Point */
/** @typedef {{point: Point, trail?: Point[], start?: Point, end?: Point, phase: string, label: string}} PointerFrame */

// Render only the area around the pointer. The two optional stationary markers
// have their own surfaces, even if a drag spans several physical monitors.
export function createPointerOverlay() {
  let native, cursor, origin, destination;

  // Between batch steps keep just the cursor surface, never a visible window.
  // Fall back to destruction if hiding fails.
  function hide(reuse = false) {
    if (!reuse || !cursor?.hide()) {
      cursor?.dispose();
      cursor = undefined;
    }
    origin?.dispose();
    destination?.dispose();
    origin = destination = undefined;
  }

  function marker(layer, point, here, scale, isStart) {
    if (!point || Math.hypot(here.x - point.x, here.y - point.y) < 36 * scale) {
      layer?.dispose();
      return;
    }
    if (layer?.x === point.x && layer.y === point.y) return layer;
    layer?.dispose();
    const display = native.monitor(point);
    const next = native.surface(point, 80, display.scale);
    try {
      drawMarker(next.ctx, isStart, point.y - 38 * display.scale < display.top);
      next.show(point);
      return next;
    } catch (error) {
      next.dispose();
      throw error;
    }
  }

  /** @param {PointerFrame} frame */
  function draw(frame) {
    try {
      native ??= createNative();
      const { point, start, end } = frame;
      const display = native.monitor(point);
      origin = marker(origin, start, point, display.scale, true);
      destination = marker(destination, end, point, display.scale, false);
      if (cursor?.scale !== display.scale) {
        cursor?.dispose();
        cursor = native.surface(point, 256, display.scale);
      }
      const { ctx, scale } = cursor;
      ctx.clearRect(-128, -128, 256, 256);
      // Place the badge behind the drag direction so it does not cover the destination.
      const left = point.x + 124 * scale > display.right ||
        (end && start && end.x > start.x && point.x - 124 * scale >= display.left);
      drawCursor(ctx, frame, scale, left, point.y + 52 * scale > display.bottom);
      cursor.show(point);
    } catch (error) {
      hide();
      throw error;
    }
  }
  return { draw, hide };
}

function ring(ctx, radius, color, thickness = 3) {
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(255,255,255,.94)';
  ctx.lineWidth = thickness + 2;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = thickness;
  ctx.stroke();
}

function drawMarker(ctx, isStart, below) {
  const color = isStart ? '#3266dc' : '#7344dd';
  if (isStart) ctx.setLineDash([4, 3]);
  ring(ctx, isStart ? 11 : 14, color, 2);
  ctx.beginPath();
  const y = below ? 26 : -26;
  ctx.arc(0, y, 10, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.font = 'bold 12px "Microsoft YaHei", sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(isStart ? '起' : '落', 0, y);
}

function drawCursor(ctx, { point, trail = [], phase, label }, scale, left, above) {
  const done = phase === 'click' || phase === 'drop';
  const pressed = phase === 'drag' || phase === 'down' || phase === 'draw';
  const color = done ? '#008771' : pressed ? '#733bdd' : '#305de6';
  const radius = done ? 19 : pressed ? 12 : 16;

  // Follow actual samples, fading the stroke to zero over the last 110 DIP.
  ctx.lineCap = 'round';
  let x = 0, y = 0, distance = 0;
  for (let i = trail.length - 1; i >= 0 && distance < 110; i--) {
    const dx = (trail[i].x - point.x) / scale - x;
    const dy = (trail[i].y - point.y) / scale - y;
    const length = Math.hypot(dx, dy);
    if (length < 1) continue;
    const part = Math.min(1, (110 - distance) / length);
    const nx = x + dx * part, ny = y + dy * part;
    const fade = ctx.createLinearGradient(x, y, nx, ny);
    fade.addColorStop(0, 'rgba(103,73,232,' + 0.85 * (1 - distance / 110) + ')');
    ctx.lineWidth = 5 - 3 * distance / 110;
    distance += length * part;
    fade.addColorStop(1, 'rgba(103,73,232,' + Math.max(0, 0.85 * (1 - distance / 110)) + ')');
    ctx.strokeStyle = fade;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(nx, ny);
    ctx.stroke();
    x = nx;
    y = ny;
  }
  // Leave the hit point clear, even when the cursor has doubled back.
  ctx.globalCompositeOperation = 'destination-out';
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.fillStyle = '#000000';
  ctx.fill();
  ctx.globalCompositeOperation = 'source-over';
  ring(ctx, radius, color);
  if (phase === 'aim' || done) ring(ctx, radius + 5, color, 1);

  const action = String(label || '').slice(0, 4);
  const width = action ? 44 + 13 * action.length : 30;
  const bx = left ? -width - 18 : 18, by = above ? -44 : 18;
  ctx.beginPath();
  ctx.roundRect(bx, by, width, 24, 12);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'bold 13px "Segoe UI", sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.fillText('AI', bx + 15, by + 12);
  if (action) {
    ctx.fillStyle = 'rgba(255,255,255,.5)';
    ctx.fillRect(bx + 29, by + 6, 1, 12);
    ctx.font = 'bold 12px "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(action, bx + 34 + (width - 40) / 2, by + 12);
  }
}

function createNative() {
  const require = createRequire(import.meta.url);
  const koffi = require('koffi');
  const { createCanvas } = require('@napi-rs/canvas');
  const user = koffi.load('user32.dll'), gdi = koffi.load('gdi32.dll');
  const create = user.func('uintptr_t CreateWindowExW(uint, str16, str16, uint, int, int, int, int, uintptr_t, uintptr_t, uintptr_t, uintptr_t)');
  const destroy = user.func('int DestroyWindow(uintptr_t)');
  const position = user.func('int SetWindowPos(uintptr_t, intptr_t, int, int, int, int, uint)');
  const update = user.func('int UpdateLayeredWindow(uintptr_t, uintptr_t, void*, void*, uintptr_t, void*, uint, void*, uint)');
  const monitorAt = user.func('uintptr_t MonitorFromPoint(int64_t, uint)');
  const info = user.func('int GetMonitorInfoW(uintptr_t, void*)');
  const dpi = koffi.load('shcore.dll').func('int GetDpiForMonitor(uintptr_t, int, void*, void*)');
  const createDC = gdi.func('uintptr_t CreateCompatibleDC(uintptr_t)');
  const bitmap = gdi.func('uintptr_t CreateDIBSection(uintptr_t, void*, uint, void*, uintptr_t, uint)');
  const select = gdi.func('uintptr_t SelectObject(uintptr_t, uintptr_t)');
  const free = gdi.func('int DeleteObject(uintptr_t)');
  const deleteDC = gdi.func('int DeleteDC(uintptr_t)');
  const monitorInfo = new Int32Array(10), dpiX = new Uint32Array(1), dpiY = new Uint32Array(1);
  const zero = new Int32Array(2), blend = new Uint8Array([0, 0, 255, 1]); // AC_SRC_OVER + AC_SRC_ALPHA

  function monitor(point) {
    const handle = monitorAt((BigInt(Math.round(point.y)) << 32n) | BigInt(Math.round(point.x) >>> 0), 2);
    monitorInfo[0] = monitorInfo.byteLength;
    if (!info(handle, monitorInfo)) throw Error('无法取得鼠标所在显示器范围');
    const scale = dpi(handle, 0, dpiX, dpiY) === 0 ? Math.max(1, Math.min(3, dpiX[0] / 96)) : 1;
    return { scale, left: monitorInfo[1], top: monitorInfo[2], right: monitorInfo[3], bottom: monitorInfo[4] };
  }

  function surface(point, size, scale) {
    const half = Math.ceil(size * scale / 2), side = 2 * half;
    const canvas = createCanvas(side, side), ctx = canvas.getContext('2d');
    ctx.translate(half, half);
    ctx.scale(scale, scale);
    const dest = new Int32Array(2), dims = new Int32Array([side, side]);
    const header = new Int32Array(10); // BITMAPINFOHEADER, top down, 1 plane, 32 bpp
    header.set([40, side, -side, 1 | (32 << 16)]);
    const bits = new BigUint64Array(1), bgra = Buffer.alloc(side * side * 4);
    let handle = 0, dc = 0, image = 0, previous = 0;
    function dispose() {
      if (handle) destroy(handle);
      if (previous) select(dc, previous);
      if (image) free(image);
      if (dc) deleteDC(dc);
      handle = dc = image = previous = 0;
    }
    try {
      // NOACTIVATE | LAYERED | TOOLWINDOW | TRANSPARENT, WS_POPUP
      handle = create(0x080800a0, 'STATIC', '', 0x80000000, point.x - half, point.y - half, side, side, 0, 0, 0, 0);
      dc = createDC(0);
      image = bitmap(dc, header, 0, bits, 0, 0);
      previous = dc && image && select(dc, image);
      if (!handle || !previous || !bits[0]) throw Error('无法初始化桌面鼠标提示');
    } catch (error) {
      dispose();
      throw error;
    }

    let shown = false;
    function hide() {
      // NOSIZE | NOMOVE | NOZORDER | NOACTIVATE | HIDEWINDOW | NOOWNERZORDER
      if (shown && !position(handle, 0, 0, 0, 0, 0, 0x297)) return false;
      shown = false;
      return true;
    }
    function show(at) {
      // Canvas.data() and ULW_ALPHA both use premultiplied alpha, but Windows
      // expects BGRA. Reuse the DIB and scratch buffer for the entire gesture.
      const rgba = canvas.data();
      for (let i = 0; i < bgra.length; i += 4) {
        bgra[i] = rgba[i + 2];
        bgra[i + 1] = rgba[i + 1];
        bgra[i + 2] = rgba[i];
        bgra[i + 3] = rgba[i + 3];
      }
      koffi.encode(bits[0], 'uint8_t', bgra, bgra.length);
      dest[0] = Math.round(at.x) - half;
      dest[1] = Math.round(at.y) - half;
      // HWND_TOPMOST, SWP_NOSIZE | NOMOVE | NOACTIVATE | SHOWWINDOW | NOOWNERZORDER
      if (!update(handle, 0, dest, dims, dc, zero, 0, blend, 2) || (!shown && !position(handle, -1, 0, 0, 0, 0, 0x253))) {
        throw Error('无法显示桌面鼠标提示');
      }
      shown = true;
    }
    return { ctx, scale, x: point.x, y: point.y, show, hide, dispose };
  }
  return { surface, monitor };
}
