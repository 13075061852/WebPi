import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync('src/renderer/live-captions.html', 'utf8');
const css = readFileSync('src/renderer/css/live-captions.css', 'utf8');
assert.doesNotMatch(css, /gradient\(/);
assert.match(html, /default-src 'none'/);
assert.doesNotMatch(html, /<script/);
const edges = new Set(Array.from(html.matchAll(/data-edge="([^"]+)"/g), m => m[1]));
const actions = Array.from(html.matchAll(/<button[^>]*data-action="([^"]+)"[^>]*title="[^"]+"[^>]*aria-label="[^"]+"/g), m => m[1]);
assert.deepEqual([...edges].sort(), ['e', 'move', 'n', 'ne', 'nw', 's', 'se', 'sw', 'w']);
assert.deepEqual(actions, ['smaller', 'larger', 'reset', 'taskbar', 'minimize', 'switch-side', 'restore']);
assert.match(html, /data-action="taskbar" title="固定到任务栏"/);
assert.match(css, /\[data-docked\] div:not\(\[hidden\]\) span\s*{[^}]*white-space: nowrap/);
assert.match(css, /\[data-docked\] div:has\(\+ div:not\(\[hidden\]\)\)\s*{ display: none/);
assert.match(css, /\[data-docked\] main\s*{[^}]*justify-content: center;[^}]*padding: 0 8px;[^}]*background: transparent;/);
for (const id of ['microphone', 'waveform']) {
  assert.ok(html.includes('id="' + id + '"'));
  assert.equal(html.split('href="#' + id + '"').length - 1, 2);
}

const messages = [], flags = new Set(), frames = new Map();
const ipcRenderer = Object.assign(new EventEmitter(), {
  send(channel, data) {
    assert.equal(channel, 'halo:caption-control');
    messages.push(structuredClone(data));
  },
});
const lines = Array.from({ length: 2 }, () => ({
  strong: {}, span: { scrollHeight: 100, scrollWidth: 300, clientWidth: 150 }, querySelector(tag) { return this[tag]; },
  setAttribute(key, value) { this[key] = value; }, toggleAttribute(key, value) { this[key] = value; },
}));
const surface = () => Object.assign(new EventEmitter(), { addEventListener: EventEmitter.prototype.on });
const window = surface(), document = surface();
function element(dataset) {
  return {
    dataset,
    closest(selector) { return selector === 'main' || dataset.edge || dataset.action ? this : null; },
    setPointerCapture(id) { this.captured = id; },
    hasPointerCapture(id) { return this.captured === id; },
    releasePointerCapture(id) { assert.equal(id, this.captured); delete this.captured; },
  };
}
const text = element({});
document.body = { toggleAttribute(name, enabled) { if (enabled) flags.add(name); else flags.delete(name); } };
document.querySelectorAll = selector => selector === 'main > div' ? lines : lines.filter(line => !line.hidden).map(row => row.span);
let revealed;
document.elementFromPoint = () => revealed ?? text;
let frame = 0;
vm.runInNewContext(readFileSync('src/preload/live-captions.cjs', 'utf8'), {
  require(name) { assert.equal(name, 'electron'); return { ipcRenderer }; }, document, window,
  requestAnimationFrame(fn) { frames.set(++frame, fn); return frame; },
  cancelAnimationFrame(id) { frames.delete(id); },
});
const event = (type, target, extra) => {
  revealed = type === 'mousemove' ? extra?.revealed ?? target : undefined;
  document.emit(type, {
    type, target, button: 0, pointerId: 8, isTrusted: true, preventDefault() {}, ...extra,
  });
};
const move = element({ edge: 'move' });
const rows = (value, layout = undefined) => ipcRenderer.emit('halo:caption-rows', {}, value, layout);
const transcript = [{ speaker: 'user', text: '请问' }, { speaker: 'assistant', text: '<b>回复</b>' }];
const on = { action: 'interactive', value: true }, off = { action: 'interactive', value: false };
event('mousemove', move);
event('pointerdown', move);
assert.deepEqual(messages, []);
rows(transcript);
assert.deepEqual(lines.map(line => line.strong.textContent), ['我', '星环']);
assert.equal(lines[1].span.textContent, '<b>回复</b>');
lines[1].span.scrollHeight = 240;
window.emit('resize');
assert.equal(lines[1].span.scrollTop, 240);
assert.equal(lines[1].span.scrollLeft, 300);

event('mousemove', text);
assert.ok(flags.has('data-hover'));
event('mousemove', move);
event('mousemove', move);
event('mousemove', text);
event('pointerdown', text);
event('mouseleave', null);
assert.deepEqual(messages.splice(0), [on, off]);
assert.equal(flags.size, 0);
function clickButton(action, available = true) {
  const button = element({ action });
  event('mousemove', button);
  event('pointerdown', button);
  event('click', button, { button: 2 });
  event('click', button, { isTrusted: false });
  event('click', button);
  event('mouseleave', null);
  assert.deepEqual(messages.splice(0), available ? [on, { action }, off] : []);
}
for (const action of actions) clickButton(action, ['smaller', 'larger', 'reset', 'minimize'].includes(action));
rows(transcript, { canDock: true });
assert.ok(flags.has('data-can-dock'));
clickButton('taskbar');
rows(transcript);
event('click', element({ action: 'arbitrary' }));
event('pointerdown', move, { button: 1 });
event('pointerdown', move, { isTrusted: false });
assert.deepEqual(messages, []);
for (const edge of edges) {
  const handle = element({ edge });
  event('mousemove', handle);
  event('pointerdown', handle);
  assert.equal(handle.captured, 8);
  assert.ok(flags.has('data-dragging'));
  event('pointermove', handle, { pointerId: 1 });
  event('pointerup', handle, { pointerId: 1 });
  assert.equal(frames.size, 0);
  event('mousemove', text);
  event('mouseleave', null);
  event('pointermove', handle);
  event('pointermove', handle);
  assert.equal(frames.size, 1);
  const tick = frames.get(frame);
  frames.delete(frame);
  tick();
  event('pointermove', handle);
  event('pointerup', handle);
  event('lostpointercapture', handle);
  assert.equal(frames.size, 0);
  assert.equal(handle.captured, undefined);
  assert.ok(!flags.has('data-dragging'));
  assert.deepEqual(messages.splice(0), [on, { action: 'begin', edge }, { action: 'drag' }, { action: 'end' }, off]);
}
for (const reason of ['pointercancel', 'lostpointercapture', 'hidden']) {
  event('pointerdown', move);
  event('pointermove', move);
  if (reason === 'hidden') rows([]);
  else event(reason, move);
  assert.equal(frames.size, 0);
  assert.equal(flags.size, 0);
  assert.equal(move.captured, undefined);
  assert.deepEqual(messages.splice(0), [on, { action: 'begin', edge: 'move' }, { action: 'end' }, off]);
}
assert.ok(lines.every(line => line.hidden && !line.span.textContent));
event('click', element({ action: 'taskbar' }));
assert.deepEqual(messages, []);

// Docking has its own two actions. A pin via voice during a drag must end
// capture, cancel stale paint frames and return mouse handling to the shell.
rows(transcript, { dock: null, canDock: true });
event('pointerdown', move);
event('pointermove', move);
rows(transcript, { dock: 'left', canDock: true });
assert.equal(frames.size, 0);
assert.equal(move.captured, undefined);
assert.deepEqual(messages.splice(0), [on, { action: 'begin', edge: 'move' }, { action: 'end' }, off]);
assert.ok(flags.has('data-docked'));
assert.ok(!flags.has('data-dragging') && !flags.has('data-hover'));
assert.equal(lines[1].span.scrollLeft, 300);
lines[1].span.scrollWidth = 330;
event('mousemove', text);
assert.equal(lines[1].span.scrollLeft, 330);
for (const edge of edges) {
  const handle = element({ edge });
  event('mousemove', handle);
  event('pointerdown', handle);
  assert.equal(handle.captured, undefined);
}
assert.deepEqual(messages, []);
for (const action of actions) clickButton(action, ['switch-side', 'restore'].includes(action));
event('mousemove', text, { revealed: element({ action: 'switch-side' }) });
rows(transcript, { dock: 'right', canDock: true, light: true });
assert.deepEqual(messages.splice(0), [on, off]);
assert.ok(flags.has('data-docked') && !flags.has('data-hover'));
assert.ok(flags.has('data-light'));
assert.deepEqual(lines.map(line => line.strong.textContent), ['我', '星环']);
lines[1].span.scrollWidth = 520;
rows([transcript[0], { speaker: 'assistant', text: '正在播放的最新一句。' }], { dock: 'right', canDock: true });
assert.equal(lines[1].span.scrollLeft, 520);
assert.equal(lines[1].span.textContent, '正在播放的最新一句。');
assert.ok(!flags.has('data-light'));
lines[1].span.clientWidth = 600;
rows(transcript, { dock: null, canDock: true });
assert.equal(lines[1].span.scrollLeft, 0);
assert.ok(!flags.has('data-docked'));
clickButton('minimize');
rows([], { dock: 'left', canDock: true });
assert.equal(flags.size, 0);
console.log('PASS compact floating and docked captions, tail tracking, side switching, pointer capture and pass-through');
