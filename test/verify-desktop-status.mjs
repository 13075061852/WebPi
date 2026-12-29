import assert from 'node:assert/strict';
import { createStatusLayer, renderStatus, statusStyle } from '../src/main/desktop/desktop-status.mjs';
import { createInputReader } from '../src/main/desktop/desktop-window.mjs';
import { desktopActivity, prepareDesktopActivity } from '../src/shared/desktop-activity.mjs';

// A value from the last step must never appear in any earlier public caption.
for (const field of ['text', 'selector', 'verifyText', 'waitFor']) {
  const steps = Array.from({ length: 90 }, () => ({ action: 'type' }));
  const args = { action: 'batch', activity: '填写 LiMing 的信息', steps };
  assert.equal(desktopActivity(args), args.activity);
  steps.at(-1)[field] = '  liming ';
  steps[0].activity = '核对 LIMING';
  const labelFor = prepareDesktopActivity(args);
  assert.equal(desktopActivity(args), '连续操作', 'renderer must not cache an earlier partial batch');
  assert.equal(labelFor(), '连续操作');
  assert.equal(labelFor(steps[0]), '输入文字');
  assert.equal(labelFor(steps.at(-1)), '输入文字');
  assert.equal(labelFor({ action: 'key', activity: '前往下一格' }), '前往下一格');
}
{
  let reads = 0;
  const steps = Array.from({ length: 1000 }, (_, i) => ({
    action: 'type', activity: '输入第 ' + i + ' 项',
    get text() { reads++; return '私有值' + i; },
  }));
  const labelFor = prepareDesktopActivity({ action: 'batch', steps });
  for (const step of steps) assert.equal(labelFor(step), step.activity);
  assert.equal(reads, steps.length, 'index each private value once for the entire batch');
}
console.log('PASS full-batch caption redaction, renderer refresh and one-pass indexing');

// Use real text measurement and rasterization, but never load user32, create
// an actual popup, or change focus while running the offline regression.
const caption = '绘制大象的轮廓';
const palettes = [0x205ad0, 0xf5f9ff];
const phases = [
  ['yield', '已让出鼠标', 0xa85205, 0x2984e9],
  ['resume', '1.5 秒后继续', 0x087a55, 0x76a413],
  ['review', '正在核对你的修改', 0x6e46ba, 0xd8628b],
];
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
  for (const [phase, label, rgb, edge] of phases) {
    assert.equal(statusStyle(phase).edge, edge);
    for (const width of [64, 100, 260]) {
      const compact = renderStatus(label, '', width, scale, phase);
      assert.ok(compact.width <= Math.ceil(width * scale));
      const accent = compact.data().readUIntBE((Math.round(6 * scale) * compact.width + Math.round(14 * scale)) * 4, 3);
      assert.equal(accent, rgb, phase);
    }
  }
}
assert.equal(statusStyle('constructor'), statusStyle(undefined));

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
show({ ...phase, index: 1000, total: 1001 });
const thousand = state.image;
show({ ...phase, index: 1001, total: 1001 });
assert.ok(!state.image.equals(thousand), 'Long sequences must still display progress');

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
const created = state.created;
let previous = state.image;
for (const [name] of phases) {
  // A changed phase alone must repaint while reusing the native window.
  const before = state.paints;
  show({ ...phase, phase: name });
  assert.ok(!previous.equals(state.image));
  previous = state.image;
  show({ ...phase, phase: name });
  assert.equal(state.paints, before + 1);
  assert.equal(state.created, created);
}
show();
assert.deepEqual(state.image, first);
layer.show(border, frame, 1, false, undefined);
assert.ok(!state.visible);
console.log('PASS Windows status rendering, progress, physical placement, hit avoidance, tracking, capture and cleanup');

let stamp = 0, down = 0, tap = 0, available = true;
const { userInput: readInput, escapeDown } = createInputReader({
  func: signature => signature.includes('GetCursorPos')
    ? cursor => { cursor.set([-180, 244]); return available; }
    : vk => vk === down ? -32768 : Number(vk === tap),
}, () => stamp);
const neutral = { point: { x: -180, y: 244 }, stamp: 0, held: false, escape: false, mousePressed: false };
assert.deepEqual(readInput(), neutral);
for (tap of [1, 2, 4, 5, 6, 16, 27, 144]) {
  assert.deepEqual(readInput(), { ...neutral, mousePressed: tap < 7 });
  assert.equal(escapeDown(), false);
}
for (down of [1, 2, 4, 5, 6, 16, 17, 18, 27, 32, 40, 46, 91, 92]) {
  stamp++;
  assert.deepEqual(readInput(), { ...neutral, stamp, held: true, escape: down === 27, mousePressed: down < 7 });
  assert.equal(escapeDown(), down === 27);
}
available = false;
assert.throws(readInput, /键鼠状态/);
available = true;
stamp = undefined;
assert.throws(readInput, /键鼠状态/);
console.log('PASS local input snapshot, negative coordinates, held buttons, Esc and inaccessible desktop');
