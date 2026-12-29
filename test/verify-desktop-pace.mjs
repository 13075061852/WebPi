import assert from 'node:assert/strict';
import { createDesktopPointer } from '../src/main/desktop/desktop-pointer.mjs';

// All devices are virtual. Do not load user32 or send real input.
const keys = new Set(), presses = [], hides = [], frames = [];
const interval = 300;
let cursor = { x: -5, y: 11 }, timerReads = 0;
const pointer = createDesktopPointer({
  point: () => cursor,
  down: key => keys.has(key),
  move: point => { cursor = point; },
  mouse: flags => {
    if (flags === 2) { presses.push(performance.now()); keys.add(1); }
    if (flags === 4) keys.delete(1);
  },
  escape: () => assert.fail('unexpected escape'),
  precision: () => undefined,
  getDoubleClickTime: () => { timerReads++; return interval; },
  doubleClickSize: () => ({ width: 8, height: 6 }),
}, {
  draw: frame => frames.push(frame.phase),
  hide: (reuse = false) => hides.push(reuse),
});
const start = pointer.checkpoint();
const click = (args = {}) => pointer.perform({ args: { action: 'click' }, from: cursor, to: undefined,
  signal: new AbortController().signal, validate: () => {}, ...args });
for (const key of [1, 2, 4, 5, 6, 16, 17, 18, 27, 91, 92]) {
  keys.add(key);
  assert.throws(() => pointer.checkpoint(), /介入/);
  assert.ok(keys.delete(key), 'user button was not released');
}
cursor = { x: 0, y: 11 };
assert.throws(() => pointer.checkpoint(start), /介入/);
await assert.rejects(click({ expectedPoint: start, pace: 'fast' }), /介入/);
await assert.rejects(click({ pace: 'invalid' }), /速度/);
assert.deepEqual(frames, []);
const batch = { pace: 'fast', reuseOverlay: true };
await click({ ...batch, expectedPoint: cursor, from: start });
assert.ok(frames.includes('move'));
assert.deepEqual(frames.slice(-3), ['aim', 'down', 'click']);
await click({ ...batch, expectedPoint: start, from: { x: -2, y: 12 } });
assert.ok(presses[1] - presses[0] >= interval, 'two distinct clicks must not become a double-click');
await click({ ...batch, args: { action: 'double_click' }, from: { x: 300, y: 12 } });
assert.deepEqual(hides.slice(-3), [true, true, true]);
pointer.clear();
assert.equal(hides.at(-1), false);
await click();
await click({ pace: 'careful' });
assert.equal(timerReads, 1, 'only adjacent batch clicks check the double-click delay');
assert.equal(presses.length, 6);
assert.equal(keys.size, 0);
console.log('PASS virtual pointer checkpoints, pacing, independent clicks and overlay cleanup');
