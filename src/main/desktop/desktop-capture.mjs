import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export function encodeCapture({ pixels, rect: { width, height } }) {
  const sharp = require('sharp');
  return sharp(pixels, { raw: { width, height, channels: 3 } }).png({ compressionLevel: 1 }).toBuffer();
}

// Only for an identity-checked, foreground window. Coordinates are physical
// screen pixels, including negative origins on multi-monitor desktops.
export function createDesktopCapture() {
  const koffi = require('koffi');
  const user = koffi.load('user32.dll'), gdi = koffi.load('gdi32.dll');
  const metric = user.func('int GetSystemMetrics(int)');
  const get = user.func('uintptr_t GetDC(uintptr_t)');
  const release = user.func('int ReleaseDC(uintptr_t, uintptr_t)');
  const dc = gdi.func('uintptr_t CreateCompatibleDC(uintptr_t)');
  const bitmap = gdi.func('uintptr_t CreateCompatibleBitmap(uintptr_t, int, int)');
  const select = gdi.func('uintptr_t SelectObject(uintptr_t, uintptr_t)');
  const clear = gdi.func('int PatBlt(uintptr_t, int, int, int, int, uint)');
  const copy = gdi.func('int BitBlt(uintptr_t, int, int, int, int, uintptr_t, int, int, uint)');
  const read = gdi.func('int GetDIBits(uintptr_t, uintptr_t, uint, uint, void*, void*, uint)');
  const free = gdi.func('int DeleteObject(uintptr_t)');
  const close = gdi.func('int DeleteDC(uintptr_t)');

  /** @param {{x: number, y: number, width: number, height: number}} rect */
  function raw({ x, y, width, height }) {
    // Bound the raw pixel buffer to 64 MiB, before allocating GDI resources.
    if (![x, y, width, height].every(Number.isSafeInteger) || width < 1 || height < 1 ||
        width > 32768 || height > 32768 || width * height > 16_777_216) throw Error('截图尺寸无效或过大');
    const left = metric(76), top = metric(77);
    const sx = Math.max(left, x), sy = Math.max(top, y);
    const w = Math.min(left + metric(78), x + width) - sx;
    const h = Math.min(top + metric(79), y + height) - sy;
    if (w <= 0 || h <= 0) throw Error('截图区域不在屏幕内');

    const pixels = new Uint32Array(width * height);
    const screen = get(0);
    let dest = 0, image = 0, old = 0;
    try {
      if (!screen || !(dest = dc(screen)) || !(image = bitmap(screen, width, height)) || !(old = select(dest, image))) {
        throw Error('无法初始化 Windows 截图');
      }
      // Maximized windows can have invisible resize margins outside the
      // desktop. Preserve their offsets so the model's click origin is stable.
      if ((w !== width || h !== height) && !clear(dest, 0, 0, width, height, 0x42 /* BLACKNESS */)) {
        throw Error('无法初始化截图边缘');
      }
      if (!copy(dest, sx - x, sy - y, w, h, screen, sx, sy, 0x40cc0020 /* CAPTUREBLT | SRCCOPY */)) {
        throw Error('无法读取屏幕图像');
      }
      // GetDIBits requires a deselected bitmap. Negative height gives top-down rows.
      if (!select(dest, old)) throw Error('无法释放截图位图');
      old = 0;
      const info = new Int32Array(10);
      info.set([40, width, -height, 1 | (32 << 16)]);
      if (read(dest, image, 0, height, pixels, info, 0) !== height) throw Error('屏幕图像不完整');
    } finally {
      if (old) select(dest, old);
      if (dest) close(dest);
      if (image) free(image);
      if (screen) release(0, screen);
    }

    // Pack BGRX into RGB in place. The unused high byte is not alpha.
    const rgb = Buffer.from(pixels.buffer, 0, pixels.length * 3);
    for (let i = 0, j = 0; i < pixels.length; i++) {
      const color = pixels[i];
      rgb[j++] = color >>> 16;
      rgb[j++] = color >>> 8;
      rgb[j++] = color;
    }
    return { rect: { x, y, width, height }, pixels: rgb };
  }
  // Only screenshots sent to the model need PNG. Local guards compare RGB
  // directly, including the second, smaller sample taken before mouse-down.
  return Object.assign(async rect => encodeCapture(raw(rect)), { raw });
}
