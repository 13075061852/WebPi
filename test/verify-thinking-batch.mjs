import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { OutputRate } from '../src/renderer/js/output-rate.mjs';
const source = fs.readFileSync('src/renderer/js/app.js', 'utf8');
const updateStart = source.indexOf('function onMessageUpdate(');
const updateEnd = source.indexOf('\nfunction onMessageEnd(', updateStart);
assert.ok(updateStart >= 0 && updateEnd > updateStart, 'Thinking fixture must isolate the current message-update handler');
const updates = source.slice(updateStart, updateEnd);
const thinkStart = source.indexOf('function ensureThink(');
const thinkEnd = source.indexOf('\nfunction ensureTextBlock(', thinkStart);
assert.ok(thinkStart >= 0 && thinkEnd > thinkStart, 'Thinking fixture must isolate creation and completion');
const thinking = source.slice(thinkStart, thinkEnd);
const frames = new Map(); let seq = 0, renders = 0;
const turn = {}, group = {}, stepTimings = new WeakMap(), classes = new Set();
const el = { open:false, classList:{add: name => classes.add(name),remove: name => classes.delete(name)}, closest: () => group };
const fields = { '.think-body':{scrollHeight:10}, '.think-preview':{}, '.think-label':{} };
let refreshed = false;
const context = vm.createContext({
  S: { turn }, document:{ createElement(tag) { assert.equal(tag,'details'); return el; } },
  $: selector => fields[selector], thinkingIcon: () => '', stepTimings, formatDuration: n => n + '秒',
  insertTurnContent(parent, item) { assert.equal(parent, turn); assert.equal(item, el); },
  compactToolTimeline() {}, updateTurnStatus() {},
  updateToolHistory(parent, item) { assert.equal(parent,group); assert.equal(item,el); refreshed = true; },
  ensureTurn: () => turn, OutputRate,
  requestAnimationFrame: callback => { frames.set(++seq, callback); return seq; },
  cancelAnimationFrame: id => frames.delete(id),
  streamRender: (body, text) => { renders++; body.text = text; },
  scrollDown() {},
});
vm.runInContext(thinking + updates, context);
for (let i = 0; i < 100; i++) context.onMessageUpdate({ type: 'thinking_delta', delta: 'x' }, 1000 + i);
const t = context.S.thinking;
assert.equal(t.el.open, false);
assert.equal(classes.has('running'), true);
assert.equal(frames.size, 1);
assert.equal(renders, 0);
const callback = [...frames.values()][0]; frames.clear(); callback();
assert.equal(renders, 1);
assert.equal(t.body.text.length, 100);
context.onMessageUpdate({ type: 'thinking_delta', delta: 'final' });
context.collapseThink(6000);
assert.equal(frames.size, 0);
assert.equal(t.body.text, 'x'.repeat(100) + 'final');
assert.equal(context.S.thinking, null);
assert.equal(t.el.open, false);
assert.equal(classes.has('running'), false);
assert.equal(stepTimings.get(el).start, 1000);
assert.equal(stepTimings.get(el).end, 6000);
assert.equal(t.label.textContent, '5秒');
assert.equal(refreshed, true);
console.log('PASS 100 thinking deltas coalesce into one render, and collapse flushes final text');
