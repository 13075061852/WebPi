import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const font = '13px "Microsoft YaHei UI", "Microsoft YaHei", sans-serif';
const noop = () => {};
const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width &&
  a.y < b.y + b.height && b.y < a.y + a.height;

// Canvas colors are RGB. The two native outline colors use GDI's BGR order.
const active = { title: 'AI 操控中', compact: 'AI', accent: '#205ad0', ring: '#5488e9',
  paper: '#f5f9ff', ink: '#172c52', line: '#95b8f6', edge: 0xec6627, seam: 0xfff2e0 };
const phases = {
  yield: { title: 'AI 等待', compact: '等待', accent: '#a85205', ring: '#dc8a3e',
    paper: '#fff9f2', ink: '#573315', line: '#edb879', edge: 0x2984e9, seam: 0xc6ebff },
  resume: { title: 'AI 恢复', compact: '恢复', accent: '#087a55', ring: '#3aa986',
    paper: '#f2fcf8', ink: '#164335', line: '#80cdb5', edge: 0x76a413, seam: 0xe4f9ce },
  review: { title: 'AI 核对', compact: '核对', accent: '#6e46ba', ring: '#9b7ada',
    paper: '#faf7ff', ink: '#352554', line: '#c2a8ee', edge: 0xd8628b, seam: 0xffe9eb },
};
export function statusStyle(phase) {
  return Object.hasOwn(phases, phase) ? phases[phase] : active;
}

function shorten(ctx, text, width) {
  if (ctx.measureText(text).width <= width) return text;
  let prefix = '';
  for (const { segment } of new Intl.Segmenter('zh').segment(text)) {
    if (ctx.measureText(prefix + segment + '…').width > width) break;
    prefix += segment;
  }
  return prefix ? prefix + '…' : '';
}

// Only the action caption and counters cross this boundary. Never paint an
// input value, selector, window title or arbitrary tool arguments.
export function renderStatus(label, count, available, scale, phase = undefined) {
  const { createCanvas } = require('@napi-rs/canvas');
  const ctx = createCanvas(1, 1).getContext('2d');
  ctx.font = 'bold ' + font;
  const style = statusStyle(phase);
  const title = available >= 100 ? style.title : style.compact;
  const header = Math.ceil(ctx.measureText(title).width) + 32;
  const counter = count && available >= header + 110 ? Math.ceil(ctx.measureText(count).width) + 16 : 0;
  ctx.font = font;
  const text = shorten(ctx, label, available - header - counter - 22);
  const width = text ? header + 22 + Math.ceil(ctx.measureText(text).width) + counter : header;
  const canvas = createCanvas(Math.ceil(width * scale), Math.round(28 * scale));
  const c = canvas.getContext('2d');
  c.scale(scale, scale);
  c.beginPath();
  c.roundRect(0.5, 0.5, width - 1, 27, 10);
  c.fillStyle = style.paper;
  c.fill();
  c.strokeStyle = style.line;
  c.stroke();
  c.clip();
  c.fillStyle = style.accent;
  c.fillRect(0, 0, header, 28);
  c.beginPath();
  c.arc(12, 14, 5.5, 0, 2 * Math.PI);
  c.fillStyle = style.ring;
  c.fill();
  c.beginPath();
  c.arc(12, 14, 3, 0, 2 * Math.PI);
  c.fillStyle = '#fff';
  c.fill();
  c.font = 'bold ' + font;
  c.fillText(title, 22, 19);
  if (text) {
    if (counter) {
      c.fillStyle = style.accent;
      c.fillText(count, width - counter + 4, 19);
    }
    c.font = font;
    c.fillStyle = style.ink;
    c.fillText(text, header + 10, 19);
  }
  return canvas;
}

// Fit inside the visible part of the frame, on the same physical monitor.
// Keep the caption buttons clear. If the target is near the strip, move
// it to the opposite edge before the cursor arrives.
function locate(frame, screen, scale, { point, end }) {
  const inset = Math.ceil(4 * scale);
  const left = Math.max(frame.x, screen.left) + inset;
  const right = Math.min(frame.x + frame.width, screen.right) - inset;
  const top = Math.max(frame.y, screen.top) + inset;
  const bottom = Math.min(frame.y + frame.height, screen.bottom) - inset;
  const height = Math.round(28 * scale);
  if (right - left < 64 * scale || bottom - top < height) return;
  const below = right - left < 340 * scale && top + 32 * scale + height <= bottom;
  const limit = below ? right : Math.min(right, frame.x + frame.width - Math.ceil(142 * scale));
  const available = Math.min(430, Math.floor((limit - left) / scale));
  if (available < 64) return;
  const place = width => {
    const x = Math.min(Math.floor((left + right - width) / 2), limit - width);
    const rect = { x, y: below ? top + Math.ceil(32 * scale) : top, width, height };
    if (point || end) {
      const gap = Math.ceil(25 * scale);
      const covers = p => p && p.x > rect.x - gap && p.x < rect.x + width + gap &&
        p.y > rect.y - gap && p.y < rect.y + height + gap;
      const blocked = () => covers(point) || covers(end);
      if (blocked()) rect.y = bottom - height;
      // A drag can occupy both edges. Try the lower corners, staying
      // clear of the caption buttons on very short windows.
      if (point && end && blocked()) {
        rect.x = left;
        if (blocked() && rect.y >= top + 32 * scale) rect.x = right - width;
      }
      if (blocked()) return;
    }
    return rect;
  };
  return { available, place };
}

// The border stays at GW_HWNDPREV(target). The caption occupies the next
// slot, under any occluding application, with no focus or hit testing.
export function createStatusLayer(io) {
  let handle = 0, last, suspended;

  function hide() {
    if (handle) io.destroy(handle);
    handle = 0;
    last = suspended = undefined;
  }

  function show(border, frame, scale, pinned, status) {
    if (!status) return hide();
    if (suspended) {
      suspended.resume = () => show(border, frame, scale, pinned, status);
      return;
    }
    const layout = locate(frame, io.screen(border), scale, status);
    if (!layout) return hide();
    const { index, total, phase } = status;
    const count = Number.isInteger(index) && Number.isInteger(total) &&
      index > 0 && index <= total && total > 1 && total <= 999 ? index + '/' + total : '';
    const label = typeof status.label === 'string'
      ? status.label.slice(0, 160).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim() : '';
    const redraw = !last || last.scale !== scale || last.available !== layout.available ||
      last.label !== label || last.count !== count || last.phase !== phase;
    const image = redraw && renderStatus(label, count, layout.available, scale, phase);
    const rect = layout.place(redraw ? image.width : last.rect.width);
    if (!rect) return hide();
    if (!handle) {
      handle = io.create(0x080800a0, 'STATIC', '', 0x80000000, rect.x, rect.y, rect.width, rect.height, 0, 0, 0, 0);
      if (!handle) throw Error('无法创建 AI 操作提示');
    }
    if (pinned !== io.topmost(handle) && !io.position(handle, pinned ? -1 : -2, 0, 0, 0, 0, 0x213)) {
      throw Error('无法同步 AI 操作提示的置顶状态');
    }
    const previous = io.above(border, 3);
    if (!redraw && last.visible && rect.x === last.rect.x && rect.y === last.rect.y && previous === handle) return;
    if (image) io.paint(handle, image);
    const after = previous && !pinned && io.topmost(previous) ? 0 : previous;
    if (!io.position(handle, after, rect.x, rect.y, rect.width, rect.height, 0x250 | (previous === handle ? 4 : 0))) {
      throw Error('无法定位 AI 操作提示');
    }
    last = { rect, label, count, phase, scale, available: layout.available, visible: true,
      resume: () => show(border, frame, scale, pinned, status) };
  }

  function suspend(area) {
    if (!last?.visible || (area && !overlaps(last.rect, area))) return noop;
    if (!io.position(handle, 0, 0, 0, 0, 0, 0x297)) throw Error('无法暂时隐藏 AI 操作提示');
    const token = { resume: last.resume };
    suspended = token;
    last.visible = false;
    io.flush();
    return () => {
      // A revocation or a target switch can occur while awaiting PNG data.
      if (suspended !== token) return;
      suspended = undefined;
      token.resume();
    };
  }
  return { show, hide, suspend };
}

export function createDesktopStatus(io) {
  const { user, gdi, createDC, select, update, free, deleteDC } = io;
  const koffi = require('koffi');
  const flush = koffi.load('dwmapi.dll').func('int DwmFlush()');
  const monitor = user.func('uintptr_t MonitorFromWindow(uintptr_t, uint)');
  const info = user.func('int GetMonitorInfoW(uintptr_t, void*)');
  const display = new Int32Array(10);
  display[0] = display.byteLength;
  const dib = gdi.func('uintptr_t CreateDIBSection(uintptr_t, void*, uint, void*, uintptr_t, uint)');
  const origin = new Int32Array(2), blend = new Uint8Array([0, 0, 255, 1]);

  function screen(hwnd) {
    if (!info(monitor(hwnd, 2), display)) throw Error('无法取得 AI 操作提示的显示范围');
    return { left: display[1], top: display[2], right: display[3], bottom: display[4] };
  }

  function paint(hwnd, canvas) {
    const { width, height } = canvas;
    const header = new Int32Array(10), bits = new BigUint64Array(1);
    header.set([40, width, -height, 1 | (32 << 16)]);
    const dc = createDC(0);
    const image = dc && dib(dc, header, 0, bits, 0, 0);
    const old = image && select(dc, image);
    try {
      if (!old || !bits[0]) throw Error('无法初始化 AI 操作提示位图');
      const rgba = canvas.data();
      // The layered window expects premultiplied BGRA.
      for (let i = 0; i < rgba.length; i += 4) {
        const red = rgba[i];
        rgba[i] = rgba[i + 2];
        rgba[i + 2] = red;
      }
      koffi.encode(bits[0], 'uint8_t', rgba, rgba.length);
      if (!update(hwnd, 0, null, new Int32Array([width, height]), dc, origin, 0, blend, 2)) {
        throw Error('无法绘制 AI 操作提示');
      }
    } finally {
      if (old) select(dc, old);
      if (image) free(image);
      if (dc) deleteDC(dc);
    }
  }
  return createStatusLayer({ ...io, flush, screen, paint });
}
