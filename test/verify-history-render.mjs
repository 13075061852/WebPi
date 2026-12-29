import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { mountHistoryPager } from '../src/renderer/js/conversation/history-pager.mjs';

const source = fs.readFileSync('src/renderer/js/app.js', 'utf8');
const start = source.indexOf('  await new Promise((resolve, reject)', source.indexOf('async function restoreHistory('));
assert.ok(start > 0);
const block = source.slice(start, source.indexOf('\n  if (switchSeq', start));
async function run({ failAt = -1, cancel = false } = {}) {
  const callbacks = [], restored = [], historyHost = {};
  const S = { sessionSwitchSeq: 1, historyHost };
  const context = vm.createContext({
    S, historyHost, switchSeq: 1, msgs: Array.from({ length: 1203 }, (_, index) => index),
    performance: { now: () => 0 },
    requestAnimationFrame() { throw Error('Hidden renderer frames never arrive'); },
    setTimeout(callback, delay) { assert.equal(delay, 0); callbacks.push(callback); },
    restoreOne(message) {
      if (message === failAt) throw Error('Invalid historical message');
      restored.push(message);
    },
  });
  const result = vm.runInContext(`(async () => { ${block} })()`, context)
    .then(() => ({ ok: true }), error => ({ error }));
  assert.equal(restored.length, failAt === 0 ? 0 : 24, 'Initial batch stays bounded');
  if (cancel) S.sessionSwitchSeq++;
  while (callbacks.length) callbacks.shift()();
  return { ...(await result), S, restored };
}
const complete = await run();
assert.ok(complete.ok);
assert.equal(complete.restored.length, 1203, 'Full history restores without any animation frames');
for (const failAt of [0, 30]) {
  const failed = await run({ failAt });
  assert.match(failed.error.message, /Invalid historical message/);
  assert.equal(failed.S.historyHost, null, 'Both initial and later batch failures reject rather than hanging startup');
}
const cancelled = await run({ cancel: true });
assert.ok(cancelled.ok);
assert.equal(cancelled.restored.length, 24, 'Switching away cancels remaining history work');
console.log('PASS 1203-message hidden-window restoration, bounded batches, first/later error propagation and switch cancellation');

const pagerState = { state:{sessionId:'A'}, sessionSwitchSeq:1 };
const requests = [];
let btn, inserted = 0;
const handlers = new Set();
const messages = {
  prepend(button) { btn = button; button.parentElement = messages; },
  addEventListener(_name, fn) { handlers.add(fn); },
  removeEventListener(_name, fn) { handlers.delete(fn); },
};
globalThis.document = {createElement: () => ({
  addEventListener(name, handler) { this[name] = handler; }, remove() { this.parentElement = null; },
  after(...items) { inserted += items.length; }, children:[{style:{}, getBoundingClientRect: () => ({height:43})}],
})};
globalThis.window = {halo:{historyPage:()=>new Promise(resolve=>requests.push(resolve))}};
const pager = mountHistoryPager(messages,'A',12,pagerState,()=>{});
const first = btn.click();
const reply = {ok:true, data:{before:0}};
btn.remove(); pagerState.sessionSwitchSeq++;
requests.shift()(reply);
await first;
messages.prepend(btn);
assert.equal(btn.disabled,false);
assert.equal(btn.textContent,'查看更早的消息');
assert.equal(inserted,0);
const second = btn.click();
requests.shift()({ok:false});
await second;
assert.equal(handlers.size,0,'Read failure does not start a retry loop');
assert.match(btn.textContent,/重试/);
const retry = btn.click();
requests.shift()(reply);
await retry;
assert.equal(inserted,1);
assert.equal(pager.before,0);
assert.equal(handlers.size,0);
console.log('PASS detached pager rollback, stale read, recoverable failure and cleanup');
