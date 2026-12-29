import assert from 'node:assert/strict';
import { createTargetCache } from '../src/main/desktop/desktop-targets.mjs';

const win = { hwnd: 120, processId: 450, className: 'Editor' };
const rect = { x: -800, y: -20, width: 640, height: 480 };
const button = { type: 'Button', x: -780, y: -16, width: 41, height: 23, isEnabled: true, isOffscreen: false };
const tree = (...elements) => ({ windows: [{ ...win, elements }] });
const first = result => result.windows[0].elements[0].ref;
const stale = /控件引用已失效.*inspect/;

// Absolute desktop pixels, selective annotation, no mutation or duplicate
// result list. Mutating either side of the call cannot move a cached target.
{
  const cache = createTargetCache();
  const input = tree({ type: 'Group', children: [
    { ...button, name: 'Apply', selector: 'ApplyButton' },
    { ...button, type: 'Edit', x: -610, width: 100, value: 'Draft' },
    { ...button, type: 'MenuItem', x: -450 },
    { ...button, type: 'Custom', isInvokable: true },
    { ...button, type: 'Text', name: 'Label' },
  ] });
  input.windows.unshift({ ...win, hwnd: 121, elements: [{ ...button }] });
  const before = structuredClone(input);
  const annotated = cache.store(win, rect, input);
  assert.deepEqual(input, before);
  assert.equal(first(annotated), undefined);
  const group = annotated.windows[1].elements[0];
  assert.equal(group.ref, undefined);
  const refs = group.children.slice(0, 4).map(node => node.ref);
  assert.ok(refs.every(ref => typeof ref === 'string' && ref.length && ref.length <= 16));
  assert.equal(new Set(refs).size, refs.length);
  assert.equal(group.children[4].ref, undefined);
  const stripped = JSON.parse(JSON.stringify(annotated, (key, value) => key === 'ref' ? undefined : value));
  assert.deepEqual(stripped, input);
  group.children[0].x = 10;
  input.windows[1].elements.length = 0;
  const point = cache.resolve(win, rect, refs[0]);
  assert.deepEqual(point, { x: -760, y: -5 });
  point.x = 0;
  assert.deepEqual(cache.resolve({ ...win }, { ...rect }, refs[0]), { x: -760, y: -5 });
  assert.deepEqual(cache.resolve(win, rect, refs[1]), { x: -560, y: -5 });
}

// Filter unusable controls and their descendants even when the provider
// reports Invoke. No name, selector or entered value is part of a resolved point.
{
  const cache = createTargetCache();
  const blocked = [
    { isOffscreen: true }, { isVisible: false }, { isEnabled: false }, { isDisabled: true },
    { isPassword: true }, { inputType: 'password' }, { className: 'PasswordBox' },
    { isSensitive: true }, { isProtected: true }, { name: '输入密码' }, { automationId: 'ApiKeyInput' },
  ].map(flags => ({ ...button, type: 'Edit', ...flags, isInvokable: true, children: [button] }));
  const hidden = cache.store(win, rect, tree(...blocked)).windows[0].elements;
  assert.ok(hidden.every(node => !node.ref && !node.children[0].ref));
  const bad = [
    { x: NaN }, { y: Infinity }, { x: '-720' }, { width: null }, { height: 0 }, { width: -1 },
    { width: 0.1 }, { x: -Number.MAX_VALUE, width: Number.MAX_VALUE }, { y: -32 }, { x: -821 },
    { x: -180 }, { y: 449 }, { x: -2147483649 }, { type: 'Text' },
  ].map(data => ({ ...button, ...data, ref: 'stale' }));
  assert.ok(cache.store(win, rect, tree(...bad)).windows[0].elements.every(node => !node.ref));
  const edges = cache.store(win, rect, tree(
    { ...button, x: -820, y: -31 }, { ...button, x: -181, y: 448 },
  )).windows[0].elements;
  assert.deepEqual(cache.resolve(win, rect, edges[0].ref), { x: -800, y: -20 });
  assert.deepEqual(cache.resolve(win, rect, edges[1].ref), { x: -161, y: 459 });
  for (const bounds of [null, { ...rect, width: 0 }, { ...rect, y: 1.5 }, { ...rect, x: Number.MAX_SAFE_INTEGER }]) {
    assert.equal(first(cache.store(win, bounds, tree(button))), undefined);
  }
}

// Reordering, removing controls and changing windows must never rebind a ref.
{
  const cache = createTargetCache();
  const next = { ...button, x: -700 };
  const result = cache.store(win, rect, tree(button, next));
  const old = first(result);
  const current = first(cache.store(win, rect, tree(next, button)));
  assert.notEqual(current, old);
  for (const ref of [old, undefined, 1, null, {}, '__proto__', 'x'.repeat(10000)]) {
    assert.throws(() => cache.resolve(win, rect, ref), stale);
  }
  assert.deepEqual(cache.resolve(win, rect, current), { x: -680, y: -5 });
  cache.store(win, rect, tree());
  assert.throws(() => cache.resolve(win, rect, current), stale);
  const replay = first(cache.store(win, rect, result));
  assert.notEqual(replay, old);
  const other = { ...win, hwnd: 130 };
  const otherRef = first(cache.store(other, rect, { windows: [{ ...other, elements: [button] }] }));
  assert.throws(() => cache.resolve(other, rect, replay), stale);
  assert.deepEqual(cache.resolve(other, rect, otherRef), { x: -760, y: -5 });
  cache.clear();
  cache.clear();
  assert.throws(() => cache.resolve(other, rect, otherRef), stale);
  assert.notEqual(first(cache.store(win, rect, tree(button))), old);
}

// Compare the original primitive values, not object identity. Once invalidated
// a ref stays invalid even if the window returns to its previous position.
for (const field of ['hwnd', 'processId', 'className', 'x', 'y', 'width', 'height']) {
  const cache = createTargetCache();
  const identity = { ...win }, bounds = { ...rect };
  const ref = first(cache.store(identity, bounds, tree(button)));
  const target = field in identity ? identity : bounds;
  target[field] += 1;
  assert.throws(() => cache.resolve(identity, bounds, ref), stale, field);
  assert.throws(() => cache.resolve(win, rect, ref), stale);
  if (field in identity) assert.equal(first(cache.store(identity, bounds, tree(button))), undefined);
}

// Expiry is measured from inspection, not the most recent successful lookup.
for (const elapsed of [30_000, 30_001, -1, NaN]) {
  let time = 100;
  const cache = createTargetCache({ now: () => time });
  const ref = first(cache.store(win, rect, tree(button)));
  time += 29_999;
  assert.ok(cache.resolve(win, rect, ref));
  time = 100 + elapsed;
  assert.throws(() => cache.resolve(win, rect, ref), stale);
  time = 100;
  assert.throws(() => cache.resolve(win, rect, ref), stale);
}

// Limit retained coordinates, preserving all the provider's original nodes.
{
  const cache = createTargetCache();
  const broad = cache.store(win, rect, tree(...Array(2_000).fill(button))).windows[0].elements;
  assert.equal(broad.length, 2_000);
  assert.equal(broad.filter(node => node.ref).length, 512);
  let nested = button;
  for (let i = 0; i < 12_000; i++) nested = { type: 'Group', children: [nested] };
  let node = cache.store(win, rect, tree(nested)).windows[0].elements[0];
  while (node.children) node = node.children[0];
  assert.deepEqual(cache.resolve(win, rect, node.ref), { x: -760, y: -5 });
  assert.throws(() => cache.resolve(win, rect, broad[0].ref), stale);
  const cyclic = [];
  cyclic.push({ type: 'Group', children: cyclic });
  const truncated = cache.store(win, rect, { windows: [{ ...win, elements: cyclic }] });
  assert.deepEqual(truncated.windows[0].elements[0].children, []);
  assert.throws(() => cache.resolve(win, rect, node.ref), stale);
}

console.log('PASS desktop target refs, filtering, physical coordinates, invalidation, expiry and bounds');
