import assert from 'node:assert/strict';
import { createStatusLayer, renderStatus } from '../src/main/desktop-status.mjs';

// Use real text measurement and rasterization, but never load user32, create
// an actual popup, or change focus while running the offline regression.
const caption = '绘制大象的轮廓';
const palettes = [0x205ad0, 0xf5f9ff];
for (const scale of [1, 1.25, 1.5, 2, 3, 4]) {
  const image = renderStatus(caption, '1/3', 430, scale);
  assert.equal(image.height, Math.round(28 * scale));
  assert.ok(image.width <= 430 * scale);
  const bytes = image.data();
  assert.equal(bytes[3], 0, 'corners are transparent');
  const colors = new Map(palettes.map(rgb => [rgb, 0]));
  for (let i = 0; i < bytes.length; i += 4) {
    const color = bytes.readUIntBE(i, 3);
    if (colors.has(color)) colors.set(color, colors.get(color) + 1);
  }
  for (const count of colors.values()) assert.ok(count > 300 * scale * scale);
  const next = renderStatus(caption, '2/3', 430, scale);
  assert.ok(!bytes.equals(next.data()), 'the step number is visible');
  for (const width of [70, 110, 186, 240]) {
    const small = renderStatus('详细说明 👩‍💻 '.repeat(14), '11/12', width, scale);
    assert.ok(small.width <= Math.ceil(width * scale));
  }
}

const border = 204, badge = 206;
const frame = { x: -1010, y: 130, width: 900, height: 550 };
const phase = { label: caption, index: 1, total: 3 };
const state = { visible: false, z: 50, pinned: false, paints: 0, moves: 0, flushes: 0, created: 0 };
const layer = createStatusLayer({
  create(flags, type, title, style) {
    assert.equal(flags, 0x080800a0, 'NOACTIVATE | LAYERED | TOOLWINDOW | TRANSPARENT');
    assert.equal(style, 0x80000000, 'WS_POPUP');
    assert.equal(title, '', 'never assign the visible label to a window title');
    state.created++;
    return badge;
  },
  destroy(h) {
    assert.equal(h, badge);
    state.z = 50;
    state.visible = false;
  },
  screen: () => ({ left: -1920, top: 0, right: 0, bottom: 1080 }),
  above: (h, cmd) => {
    assert.equal(h, border);
    assert.equal(cmd, 3);
    return state.z;
  },
  topmost: h => h === badge && state.pinned,
  position(h, after, x, y, width, height, flags) {
    assert.equal(h, badge);
    assert.equal(flags & 0x210, 0x210, 'no activating or reordering owner windows');
    state.moves++;
    if (after === -1 || after === -2) state.pinned = after === -1;
    if (flags & 0x40) {
      if (!(flags & 4)) assert.equal(after, state.z);
      state.z = h;
      state.visible = true;
      state.rect = { x, y, width, height };
    }
    if (flags & 0x80) state.visible = false;
    return true;
  },
  paint(h, canvas) {
    assert.equal(h, badge);
    state.image = canvas.data();
    state.paints++;
  },
  flush() {
    assert.equal(state.visible, false);
    state.flushes++;
  },
});

const show = (s = phase, f = frame, scale = 1, pinned = false) => layer.show(border, f, scale, pinned, s);
show();
assert.ok(state.visible);
const first = state.image;
assert.equal(state.rect.x, frame.x + Math.floor((frame.width - state.rect.width) / 2));
assert.equal(state.rect.y, frame.y + 4);
for (let i = 0; i < 20; i++) show({ ...phase });
assert.deepEqual([state.paints, state.moves, state.created], [1, 1, 1], 'no new draws on a tracking tick');
const point = { x: state.rect.x + 12, y: state.rect.y + 10 };
show({ ...phase, point });
assert.ok(state.rect.y > point.y + 25, 'keeps the click target clear');
const end = { x: point.x, y: state.rect.y + 10 };
show({ ...phase, end: point });
assert.ok(state.visible && state.rect.y > point.y + 25, 'keeps the drop target clear on its own');
for (const drag of [{ point, end }, { point: end, end: point }]) {
  show({ ...phase, ...drag });
  assert.ok(state.visible && state.rect.y > point.y + 25, 'avoids the upper drag endpoint');
  assert.ok(state.rect.x + state.rect.width <= end.x - 25 || state.rect.x >= end.x + 25,
    'moves sideways to avoid the lower endpoint as well');
}
show({ ...phase, point });
assert.equal(state.paints, 1);
layer.suspend({ ...point, width: 36, height: 24 })();
assert.equal(state.flushes, 0, 'unrelated pixel probes do not flicker');

const restore = layer.suspend(frame);
assert.ok(!state.visible);
show({ ...phase, label: '给大象上色', index: 3 });
assert.ok(!state.visible, 'tracking refresh cannot reintroduce the caption during a capture');
restore();
assert.ok(state.visible && !state.image.equals(first));
assert.deepEqual([state.paints, state.flushes], [2, 1]);

const short = { ...frame, width: 420, height: 240 };
show({ label: '核对细节并给大象上色'.repeat(10), index: 12, total: 12 }, short, 1, true);
assert.ok(state.rect.x >= short.x && state.rect.x + state.rect.width <= short.x + short.width - 142);
assert.ok(state.pinned);
show(phase, short, 1.5);
assert.ok(!state.pinned);
assert.ok(state.rect.y >= short.y + 32 * 1.5, 'very narrow title bars remain accessible');
show(phase, { ...short, x: -250, y: -200 });
assert.ok(state.rect.x >= -250 && state.rect.x + state.rect.width <= 0);
assert.ok(state.rect.y >= 0 && state.rect.y + state.rect.height <= 40);
const narrow = { ...frame, width: 140, height: 110 };
const x = narrow.x + 70;
show({ ...phase, point: { x, y: narrow.y + 45 }, end: { x, y: narrow.y + 90 } }, narrow);
assert.ok(!state.visible, 'hides if neither edge leaves both endpoints clear');
show(phase, narrow);
assert.ok(state.visible, 'returns as soon as the drag finishes');
show(phase, { ...short, width: 20, height: 20 });
assert.ok(!state.visible);
show();
const stale = layer.suspend();
layer.hide();
stale();
assert.ok(!state.visible, 'late frame callback must not restore a revoked status');
show();
layer.show(border, frame, 1, false, undefined);
assert.ok(!state.visible);
console.log('PASS Windows status rendering, progress, physical placement, hit avoidance, tracking, capture and cleanup');
