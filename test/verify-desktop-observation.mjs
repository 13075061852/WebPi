import assert from 'node:assert/strict';
import sharp from 'sharp';
import { comparePatch, createFrameSampler, cropPng, decodePatch, regionRect } from '../src/main/desktop/desktop-observation.mjs';

const win = { x: -112, y: -26, width: 96, height: 72 };
const region = { x: 26, y: 19, width: 54, height: 38 };
const area = { x: -86, y: -7, width: 54, height: 38 };
assert.deepEqual(regionRect(win), win);
assert.deepEqual(regionRect(win, region), area);
assert.deepEqual(regionRect(win, { x: 95, y: 71, width: 1, height: 1 }), { x: -17, y: 45, width: 1, height: 1 });
for (const invalid of [null, {}, [], '10', { ...region, x: -1 }, { ...region, y: 19.1 }, { ...region, width: 0 },
  { ...region, height: -1 }, { ...region, width: '10' }, { ...region, x: NaN }, { ...region, height: Infinity },
  { ...region, x: 43 }, { ...region, y: 35 }, { ...region, width: Number.MAX_SAFE_INTEGER }]) {
  // @ts-expect-error Exercise malformed tool inputs at the JS boundary.
  assert.throws(() => regionRect(win, invalid), /局部截图/);
}
for (const invalid of [null, { ...win, y: -2147483649 }, { ...win, x: 2147483647 }, { ...win, height: 0 }]) {
  assert.throws(() => regionRect(invalid), /范围/);
}

/** @param {3|4} [channels] */
const encode = (pixels, { width, height }, channels = 3) =>
  sharp(pixels, { raw: { width, height, channels } }).png().toBuffer();
// Each pixel encodes its own original coordinates. This detects double
// application of offsets as well as row-stride and channel-order errors.
const rgba = Buffer.alloc(win.width * win.height * 4);
for (let i = 0; i < rgba.length; i += 4) {
  rgba[i] = (i / 4) % win.width;
  rgba[i + 1] = Math.floor(i / 4 / win.width);
  rgba[i + 2] = 128;
  rgba[i + 3] = 255;
}
const full = await encode(rgba, win, 4);
const cropped = await cropPng(full, win, region);
const whole = await createFrameSampler(full, win);
const sample = await createFrameSampler(cropped, win, region);
const center = { x: -59, y: 12 };
const patch = sample(center);
const raw = await decodePatch(area, cropped);
assert.deepEqual((await createFrameSampler(raw, area))(center), patch);
assert.equal((await comparePatch(patch, patch)).changed, false);
const alteredPatch = { ...patch, pixels: Buffer.from(patch.pixels) };
alteredPatch.pixels[0] ^= 255;
assert.equal((await comparePatch(patch, alteredPatch)).changed, true);
await assert.rejects(decodePatch(win, raw), /范围/);
await assert.rejects(comparePatch(patch, { ...patch, pixels: Buffer.alloc(2) }), /范围/);
assert.deepEqual(patch.rect, { x: -77, y: 0, width: 36, height: 24 });
assert.deepEqual(patch, whole(center));
assert.ok(Buffer.isBuffer(patch.pixels));
assert.deepEqual([...patch.pixels.subarray(0, 3)], [35, 26, 128]);
assert.deepEqual([...patch.pixels.subarray(-3)], [70, 49, 128]);
assert.equal(patch.pixels.length, 36 * 24 * 3);
patch.pixels.fill(0);
assert.deepEqual(sample(center), whole(center), 'samples do not alias the source frame');
const corner = sample({ x: -86, y: -7 });
assert.deepEqual(corner.rect, { x: -86, y: -7, width: 18, height: 12 });
assert.deepEqual([...corner.pixels.subarray(0, 3)], [26, 19, 128]);
const end = sample({ x: -33, y: 30 });
assert.deepEqual(end.rect, { x: -51, y: 18, width: 19, height: 13 });
assert.deepEqual([...end.pixels.subarray(-3)], [79, 56, 128]);
for (const point of [null, {}, { x: -87, y: 0 }, { x: -32, y: 0 }, { x: -86, y: -8 },
  { x: -86, y: 31 }, { x: -42.5, y: 0 }, { x: -42, y: NaN }]) assert.throws(() => sample(point), /超出/);
const tiny = { x: 95, y: 71, width: 1, height: 1 };
const pixel = await createFrameSampler(await cropPng(full, win, tiny), win, tiny);
assert.deepEqual([...pixel({ x: -17, y: 45 }).pixels], [95, 71, 128]);

await assert.rejects(cropPng(cropped, win, region), /尺寸/);
await assert.rejects(createFrameSampler(full, win, region), /尺寸/);
await assert.rejects(createFrameSampler(full.subarray(0, 24), win));
await assert.rejects(createFrameSampler(Buffer.alloc(128), win), /PNG/);
await assert.rejects(cropPng(full, win, { ...region, width: 1000 }), /局部截图/);
await assert.rejects(comparePatch(corner, cropped), /尺寸/);
await assert.rejects(comparePatch({ rect: area, pixels: Buffer.alloc(1) }, cropped), /参考像素/);

// Preserve stationary text while tinting the background. Then change only a
// few glyph pixels or the whole target, including a change in one channel.
const rect = patch.rect;
const rgb = Buffer.alloc(36 * 24 * 3, 236);
for (let row = 5; row <= 18; row++) rgb.fill(21, (row * 36 + 12) * 3, (row * 36 + 14) * 3);
const png = await encode(rgb, rect);
const original = await decodePatch(rect, png);
const unchanged = { changed: false, ratio: 0 };
assert.deepEqual(await comparePatch(original, png), unchanged);
const noise = rgb.map((v, i) => v + (i % 11) - 5);
assert.deepEqual(await comparePatch(original, await encode(noise, rect)), unchanged);
const hover = rgb.map((v, i) => v === 21 ? v : v + [-19, -8, 11][i % 3]);
assert.deepEqual(await comparePatch(original, await encode(hover, rect)), unchanged);
const accentHover = rgb.map((v, i) => v === 21 ? v : v - [24, 14, 5][i % 3]);
assert.deepEqual(await comparePatch(original, await encode(accentHover, rect)), unchanged);
const changed = Buffer.from(hover);
changed.fill(21, 0, 12);
const result = await comparePatch(original, await encode(changed, rect));
assert.ok(result.changed);
assert.equal(result.ratio, 4 / (36 * 24));
const single = Buffer.from(rgb);
single[3 * 210 + 1] = 80;
assert.ok((await comparePatch(original, await encode(single, rect))).changed);
const dim = rgb.map(v => v === 21 ? v : v - 33);
assert.ok((await comparePatch(original, await encode(dim, rect))).changed);
assert.deepEqual(original.pixels, rgb);

// Simulate a focused Edge button. Both versions have the same solid stems,
// but one has red/blue subpixel fringes and the other has scalar coverage.
const blue = [52, 80, 178], white = [255, 255, 255];
function button(lcd, { offset = 0, height = 12, last = 26, background = blue } = {}) {
  const data = Buffer.alloc(36 * 24 * 3, Buffer.from(background));
  for (const x of [8, 16, last]) {
    for (let y = 6; y < 6 + height; y++) {
      const i = (y * 36 + x + offset) * 3;
      data.set(lcd ? [52, 188, 243] : [176, 187, 225], i - 3);
      data.set(white, i);
      data.set(lcd ? [222, 188, 178] : [176, 187, 225], i + 3);
    }
  }
  return data;
}
const lcd = button(true), gray = button(false);
for (const [first, second] of [[lcd, gray], [gray, lcd], [lcd.map(v => 255 - v), gray.map(v => 255 - v)]]) {
  assert.deepEqual(await comparePatch({ rect, pixels: Buffer.from(first) }, await encode(second, rect)), unchanged);
}
const edit = (x, y, color) => {
  const data = Buffer.from(gray);
  data.set(color, (y * 36 + x) * 3);
  return data;
};
for (const [why, data] of Object.entries({
  moved: button(false, { offset: 1 }),
  resized: button(false, { height: 13 }),
  'different glyph': button(false, { last: 24 }),
  'background tinted during redraw': button(false, { background: [53, 80, 178] }),
  'new punctuation': edit(2, 2, white),
  'missing ink': edit(8, 8, blue),
  'changed edge coverage': edit(7, 8, [105, 125, 198]),
  'unrelated colored pixel': edit(7, 8, [176, 187, 100]),
})) {
  assert.ok((await comparePatch({ rect, pixels: lcd }, await encode(data, rect))).changed, why);
}
console.log('PASS desktop PNG region validation, absolute target sampling, boundary clipping and visual change detection');
