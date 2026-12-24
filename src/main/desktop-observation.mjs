import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pngHeader = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const maxPixels = 40_000_000;

/** @typedef {{x:number, y:number, width:number, height:number}} Rect */
/** @typedef {{rect:Rect, pixels:Buffer}} Patch */

function validRect(rect) {
  return rect && !Array.isArray(rect) &&
    [rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger) &&
    rect.width > 0 && rect.height > 0 && rect.x >= -2147483648 && rect.y >= -2147483648 &&
    rect.x + rect.width <= 2147483648 && rect.y + rect.height <= 2147483648;
}

/** Convert a window-relative crop into physical screen coordinates.
 * @param {Rect} rect
 * @param {Rect} [region]
 * @returns {Rect}
 */
export function regionRect(rect, region) {
  if (!validRect(rect)) throw Error('窗口截图范围无效');
  const { x, y, width, height } = rect;
  if (region === undefined) return { x, y, width, height };
  if (!validRect(region) || region.x < 0 || region.y < 0 ||
      region.x + region.width > width || region.y + region.height > height) {
    throw Error('局部截图区域须为窗口内的整数像素，宽高必须为正');
  }
  return { x: x + region.x, y: y + region.y, width: region.width, height: region.height };
}

function pngImage(png, { width, height }) {
  // Never scale a capture to make it match a stale window or region.
  if (!Buffer.isBuffer(png) || png.length < 24 || !png.subarray(0, 16).equals(pngHeader) ||
      png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height || width * height > maxPixels) {
    throw Error('截图 PNG 无效或尺寸与目标区域不符，请重新观察');
  }
  const sharp = require('sharp');
  return sharp(png, { limitInputPixels: maxPixels, ignoreIcc: true, failOn: 'warning' });
}

// Only used if the fast native region capture falls back to a full-window PNG.
export async function cropPng(png, rect, region) {
  const area = regionRect(rect, region);
  return pngImage(png, rect).extract({
    left: area.x - rect.x, top: area.y - rect.y, width: area.width, height: area.height,
  }).png({ compressionLevel: 1 }).toBuffer();
}

/** @param {Rect} rect @param {Buffer | Patch} png @returns {Promise<Patch>} */
export async function decodePatch(rect, png) {
  const area = regionRect(rect);
  if (png && !Buffer.isBuffer(png) && Buffer.isBuffer(png.pixels)) {
    if (!validRect(png.rect) || ['x','y','width','height'].some(k => area[k] !== png.rect[k]) ||
        area.width * area.height > maxPixels || png.pixels.length !== area.width * area.height * 3) {
      throw Error('截图像素或范围不匹配，请重新观察');
    }
    return png;
  }
  const pixels = await pngImage(png, area).toColourspace('srgb').removeAlpha().raw().toBuffer();
  if (pixels.length !== area.width * area.height * 3) throw Error('截图像素不完整，请重新观察');
  return { rect: area, pixels };
}

/** Decode once per observed frame. Every sample owns its bytes, not a view
 * into the full frame. A clip at an edge must never read outside the region.
 * @param {Buffer | Patch} png
 * @param {Rect} rect
 * @param {Rect} [region]
 */
export async function createFrameSampler(png, rect, region) {
  const { rect: area, pixels } = await decodePatch(regionRect(rect, region), png);
  return function sample(point, centerOnly = false) {
    const right = area.x + area.width, bottom = area.y + area.height;
    if (!Number.isSafeInteger(point?.x) || !Number.isSafeInteger(point?.y) ||
        point.x < area.x || point.x >= right || point.y < area.y || point.y >= bottom) {
      throw Error('操作点超出已观察的截图区域，请重新截图');
    }
    // The inner pixels remain unobstructed by the cursor ring during aiming.
    const dx = centerOnly ? 9 : 18, dy = centerOnly ? 7 : 12;
    const x = Math.max(area.x, point.x - dx), y = Math.max(area.y, point.y - dy);
    const width = Math.min(right, point.x + dx) - x, height = Math.min(bottom, point.y + dy) - y;
    const copy = Buffer.alloc(width * height * 3);
    for (let row = 0; row < height; row++) {
      const offset = ((y - area.y + row) * area.width + x - area.x) * 3;
      pixels.copy(copy, row * width * 3, offset, offset + width * 3);
    }
    return { rect: { x, y, width, height }, pixels: copy };
  };
}

// A hover tint usually moves the background by a few levels while the
// foreground stays put. Ignore only small, common shifts in that direction.
function backgroundShift(before, after, channel) {
  const histogram = new Uint32Array(511);
  for (let i = channel; i < before.length; i += 3) histogram[after[i] - before[i] + 255]++;
  let remaining = before.length / 6;
  for (let i = 0; i < histogram.length; i++) {
    remaining -= histogram[i];
    // Windows accent buttons lighten the darkest channel by up to 10%.
    if (remaining <= 0) return Math.abs(i - 255) <= 26 ? i - 255 : 0;
  }
  return 0;
}

// Edge can switch a focused page between subpixel and grayscale text.
// Only recognize high contrast black/white ink on a flat, unchanged field.
// Require identical masks for the background, solid ink and partial edges.
function sameTextEdges(lcd, gray, ink) {
  const bg = [...lcd.subarray(0, 3)];
  const range = bg.map(c => ink - c);
  if (range.some(v => Math.abs(v) < 64)) return false;
  const coverage = (buf, i) => bg.map((v, c) => (buf[i + c] - v) / range[c]);
  let field = 0, solid = 0, edges = 0, rising = 0, falling = 0, squaredError = 0;
  for (let i = 0; i < lcd.length; i += 3) {
    if (lcd[i] === gray[i] && lcd[i + 1] === gray[i + 1] && lcd[i + 2] === gray[i + 2]) {
      if (lcd[i] === bg[0] && lcd[i + 1] === bg[1] && lcd[i + 2] === bg[2]) field++;
      else if (lcd[i] === ink && lcd[i + 1] === ink && lcd[i + 2] === ink) solid++;
      else return false;
      continue;
    }
    const [r, g, b] = coverage(lcd, i);
    const levels = coverage(gray, i);
    const alpha = (levels[0] + levels[1] + levels[2]) / 3;
    if (Math.min(r, g, b) < 0 || Math.max(r, g, b) > 1 ||
        r + g + b === 0 || r + g + b === 3 || alpha <= 0 || alpha >= 1 ||
        Math.max(...levels) - Math.min(...levels) > 0.016) return false;
    // Collapse the three subpixel coverages in linear light. A few thin
    // strokes can deviate more, but the entire outline must match closely.
    const predicted = ((r ** 2.2 + g ** 2.2 + b ** 2.2) / 3) ** (1 / 2.2);
    const error = predicted - alpha;
    if (Math.abs(error) > 0.08) return false;
    squaredError += error * error;
    if (r - b > 0.25) falling++;
    if (b - r > 0.25) rising++;
    edges++;
  }
  return field > lcd.length / 6 && solid >= 4 && rising >= 4 && falling >= 4 &&
    squaredError <= edges * 0.012 ** 2;
}

/** @param {Patch} baseline @param {Buffer | Patch} png */
export async function comparePatch(baseline, png) {
  const area = regionRect(baseline?.rect);
  const before = baseline.pixels, size = area.width * area.height;
  if (!Buffer.isBuffer(before) || before.length !== size * 3) throw Error('目标区域缺少有效的参考像素');
  const { pixels: after } = await decodePatch(area, png);
  if (before.equals(after)) return { changed: false, ratio: 0 };
  const shift = [0, 1, 2].map(c => backgroundShift(before, after, c));
  let different = 0, strong = 0, peak = 0;
  for (let i = 0; i < before.length; i += 3) {
    let difference = 0;
    for (let c = 0; c < 3; c++) {
      const delta = after[i + c] - before[i + c];
      difference = Math.max(difference, delta - Math.max(0, shift[c]), Math.min(0, shift[c]) - delta);
    }
    if (difference > 6) different++;
    if (difference >= 18) strong++;
    peak = Math.max(peak, difference);
  }
  if (different >= 16 && size <= 36 * 24 && shift.every(v => v === 0) &&
      [255, 0].some(ink => sameTextEdges(before, after, ink) || sameTextEdges(after, before, ink))) {
    return { changed: false, ratio: 0 };
  }
  // A punctuation mark or a changed digit can occupy much less than 1%.
  const ratio = different / size;
  return { changed: peak >= 48 || strong >= 2 || ratio >= 0.005, ratio };
}
