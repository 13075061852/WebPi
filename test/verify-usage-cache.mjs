import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UsageSessionReader } from '../src/main/usage-session-reader.mjs';
import { usageSummary } from '../src/main/usage-summary.mjs';
import { nextPromptUsages, recordNextPromptUsage } from '../src/main/next-prompt-usage.mjs';
import { conversationHistory } from '../src/main/conversation/conversation-history.mjs';
import { isolatePi } from './helpers/isolated-real-pi.mjs';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-usage-cache-'));
const reader = new UsageSessionReader();
const now = new Date().toISOString();
const entry = (output = 100) => JSON.stringify({ type: 'message', timestamp: now,
  message: { role: 'assistant', provider: 'openai-codex', model: 'fixture', usage: { input: 100, output, cost: { total: 0 } } } });
const file = path.join(root, 'one.jsonl');
let price = 10;
const runtime = { getModel: () => ({ cost: { input: price, output: price, cacheRead: 0, cacheWrite: 0 } }) };
const summary = days => usageSummary(root, days ?? 30, runtime, reader);
try {
  // Include whitespace in headers and malformed/torn lines from a live append.
  fs.writeFileSync(file, [JSON.stringify({ type: 'session', cwd: root }, null, 0),
    JSON.stringify({ type: 'message', message: { role: 'user', content: 'first' } }), entry(), '{torn',
    JSON.stringify({ type: 'session_info', name: 'Renamed conversation' })].join('\n'));
  const cold = await summary();
  assert.equal(cold.sessions, 1); assert.equal(cold.totals.calls, 1); assert.equal(cold.totals.cost, .002);
  assert.equal(cold.sessionDetails[0].cwd, root); assert.equal(cold.sessionDetails[0].name, 'Renamed conversation');
  const warm = await summary();
  assert.deepEqual(warm, cold); assert.equal(reader.reads, 1, 'Unchanged files must not be reopened or parsed');
  price = 20;
  assert.equal((await summary()).totals.cost, .004, 'Model pricing is recomputed from the current catalog');
  assert.equal(reader.reads, 1);
  fs.appendFileSync(file, '\n' + entry(200));
  assert.equal((await summary()).totals.calls, 2); assert.equal(reader.reads, 2);
  const second = path.join(root, 'two.jsonl'); fs.writeFileSync(second, entry());
  assert.equal((await summary()).sessions, 2, 'New files appear without restarting');
  fs.rmSync(file);
  assert.equal((await summary()).sessions, 1); assert.equal(reader.cache.has(file), false);
  // Same-size replacement must invalidate even when a caller restores mtime.
  const stamp = fs.statSync(second); fs.writeFileSync(second, entry(200)); fs.utimesSync(second, stamp.atime, stamp.mtime);
  assert.equal((await summary()).totals.output, 200);
  assert.equal((await summary(-1)).totals.calls, 0, 'The moving date window is applied on every read');
  const small = new UsageSessionReader({ maxFiles: 1, maxRows: 1 });
  await usageSummary(root, 30, runtime, small);
  assert.ok(small.cache.size <= 1 && small.rows <= 1);
  await Promise.all([summary(), summary()]);
  assert.equal(reader.rows, [...reader.cache.values()].reduce((sum, item) => sum + item.rows.length, 0));

  // The parent owns the only session file. Ignore summaries, unrelated tools
  // and repeated delivery, including duplicate child IDs within one result.
  const result = (subagents, toolName = 'delegate_tasks') => JSON.stringify({ type:'message', timestamp:now,
    message:{ role:'toolResult', toolName, details:{subagents}, content:[{type:'text',text:'private report'}] } });
  const usage = {input:1000,output:1000,cacheRead:100,cacheWrite:200,cacheWrite1h:100,cost:{total:0}};
  const old = Date.parse(now) - 2 * 86400000;
  const retry = {id:'retry', status:'completed', attempt:2, provider:'openai-codex', modelId:'child',
    instruction:'private task', result:'private response', usage:{totalTokens:4600},
    usageCalls:[{timestamp:old,usage},{timestamp:Date.parse(now),usage}]};
  const failed = {id:'paid', status:'failed', model:'openai/vendor/model', endedAt:now,
    usage:{input:333,output:67,cost:{total:.25}}};
  const unpaid = {id:'unpriced', model:'github-copilot/missing',usage:{input:1000}};
  fs.writeFileSync(second, [JSON.stringify({type:'session',cwd:root}),entry(),
    result([{...failed,id:'unrelated'}], 'other_tool'), result([retry,retry,failed,unpaid]),
    result([retry,failed]),result([{id:'unused',usage:{totalTokens:0}}])].join('\n'));
  const prices = { getModel(provider, id) {
    if (provider !== 'openai-codex') return null;
    if (id === 'fixture') return runtime.getModel();
    assert.equal(id,'child');
    return {cost:{input:10,output:50,cacheRead:1,cacheWrite:12.5,
      tiers:[{inputTokensAbove:1500,input:20,output:100,cacheRead:2,cacheWrite:25}]}};
  } };
  const delegated = days => usageSummary(root, days, prices, reader);
  const full = await delegated(30);
  assert.equal(full.sessions, 1);
  assert.deepEqual(full.totals, { calls:5,input:3433,output:2167,cacheRead:200,cacheWrite:400,
    totalTokens:6200,cost:.3807,unpriced:1 });
  assert.equal(full.models.find(m => m.key === 'openai-codex/child').cost, .1267);
  assert.equal(full.models.find(m => m.key === 'openai/vendor/model').cost, .25);
  assert.equal(full.projects[0].totalTokens, full.totals.totalTokens);
  assert.equal(full.sessionDetails[0].calls, full.totals.calls);
  assert.equal(full.sessionDetails[0].modified, now);
  assert.equal(full.daily.length, 2);
  assert.equal(full.daily[0].totalTokens, 2300);
  assert.ok(!JSON.stringify(reader.cache.get(second)).includes('private'));
  assert.deepEqual(await delegated(30), full, 'Warm cache preserves the separate model calls');
  assert.equal((await delegated(1)).totals.totalTokens, 3900, 'Use each call date even if the tool finished later');
  assert.deepEqual(await usageSummary(root,30,prices,small),full);
  assert.equal(small.cache.size, 0, 'The row limit includes every child call');
  // Exercise the Pi fast path, a split UTF-8 title, CRLF and an unterminated
  // final record. Ordinary tools must not contribute nested usage counters.
  const chunk = 512 * 1024;
  const prefix = '{"type":"session_info","pad":"';
  const suffix = '","name":"';
  const title = prefix + 'x'.repeat(chunk - 1 - prefix.length - suffix.length) + suffix + '跨块会话"}';
  const tool = toolName => JSON.stringify({ type:'message', id:'abc', parentId:null, timestamp:now,
    message:{ role:'toolResult', toolCallId:'call', toolName, content:'x'.repeat(chunk * 2),
      details:{subagents:[{...failed, id:toolName}]} } });
  fs.writeFileSync(second, [title, tool('read'), tool('delegate_tasks'), entry(), entry()].join('\r\n'));
  let lookups = 0;
  const catalog = { getModel: () => { lookups++; return runtime.getModel(); } };
  const large = await usageSummary(root, 30, catalog, reader);
  assert.equal(large.sessionDetails[0].name, '跨块会话');
  assert.equal(large.totals.calls, 3);
  assert.equal(large.totals.output, 267);
  assert.equal(lookups, 1, 'Look up one model once per scan, not once per call');
  assert.deepEqual(await usageSummary(root, 30, catalog, reader), large);
  assert.equal(lookups, 2, 'Refresh prices even when all files hit the cache');

  // Crossing either budget must not turn a sequential rescan into all misses.
  fs.writeFileSync(file, entry());
  fs.writeFileSync(second, entry());
  fs.writeFileSync(path.join(root, 'three.jsonl'), entry());
  for (const budget of [{ maxFiles:2 }, { maxRows:2 }]) {
    const bounded = new UsageSessionReader(budget);
    const initial = await usageSummary(root, 30, runtime, bounded);
    assert.equal(initial.sessions, 3);
    assert.deepEqual(await usageSummary(root, 30, runtime, bounded), initial);
    assert.equal(bounded.reads, 4, 'Only the uncached file should be reopened');
    assert.equal(bounded.rows, 2);
  }
  console.log('PASS usage cache hits, current pricing/date window, append/new/delete/replace invalidation and bounded memory');
} finally { fs.rmSync(root, { recursive: true, force: true }); }

const isolated = isolatePi('next-prompt-usage');
try {
  const { SessionManager } = await import('@earendil-works/pi-coding-agent');
  const dir = path.join(isolated.fixture, 'sessions');
  const manager = SessionManager.create(isolated.project, dir);
  const session = { sessionManager: manager };
  const model = { provider:'openai-codex', id:'fixture', config:'private metadata' };
  const userId = manager.appendMessage({ role:'user', content:'任务', timestamp:Date.now() });
  const replyId = manager.appendMessage({ role:'assistant', content:[{type:'text', text:'结果'}], timestamp:Date.now(),
    provider:'fixture', model:'lead', usage:{input:21,output:4,cost:{total:.03}} });
  const before = manager.buildSessionContext();
  const current = () => usageSummary(dir, 30, runtime, reader);
  const initial = await current();
  assert.equal(initial.totals.calls, 1);
  const raw = { input:100, output:25, cacheRead:10, cacheWrite:5, cacheWrite1h:99, content:'private result',
    cost:{total:0, other:'private trace'} };
  const saved = recordNextPromptUsage(session, model, raw);
  assert.deepEqual(saved, {input:100,output:25,cacheRead:10,cacheWrite:5,cacheWrite1h:5,totalTokens:140,cost:{total:0}});
  assert.deepEqual(manager.buildSessionContext(), before, 'Usage metadata cannot enter model context');
  assert.deepEqual(conversationHistory(session), before.messages, 'Usage cannot add a visible turn');
  const sessionFile = manager.getSessionFile();
  assert.ok(!fs.readFileSync(sessionFile, 'utf8').includes('private'));
  const after = await current();
  assert.equal(after.sessions, 1);
  assert.equal(after.totals.calls, 2);
  assert.equal(after.totals.totalTokens, 165);
  assert.equal(after.models.find(m => m.key === 'openai-codex/fixture').cost, .0027);
  assert.equal(after.sessionDetails[0].name, initial.sessionDetails[0].name);
  assert.deepEqual(await current(), after, 'A new custom entry invalidates the cache only once');
  manager.appendCustomEntry('unrelated', { provider:model.provider, model:model.id, usage:raw });
  manager.appendCustomEntry('halo.next-prompt.usage', { provider:model.provider, model:model.id, usage:{input:'private'} });
  const compacted = manager.appendCompaction('压缩摘要', userId, 300);
  assert.equal(recordNextPromptUsage({ ...session, isCompacting:true }, model, raw), undefined);
  assert.equal(recordNextPromptUsage(session, model, {input:-1, output:Infinity, cost:{total:NaN}}), undefined);
  assert.equal(manager.getLeafId(), compacted, 'Compaction and empty usage must not move the active leaf');
  const reopened = SessionManager.open(sessionFile, dir);
  assert.deepEqual(nextPromptUsages({ sessionManager:reopened }), [saved]);
  assert.deepEqual(await current(), after, 'Ignore unrelated metadata and malformed counters');
  assert.ok(!JSON.stringify(reader.cache.get(sessionFile)).includes('private'));
  reopened.branch(replyId);
  assert.deepEqual(nextPromptUsages({ sessionManager:reopened }), [], 'Only restore usage on the current path');
  fs.unlinkSync(sessionFile);
  assert.equal(recordNextPromptUsage(session, model, raw), undefined);
  assert.equal(fs.existsSync(sessionFile), false, 'Late suggestions cannot recreate deleted sessions');
  isolated.assertOffline();
  console.log('PASS next-prompt usage, cache refresh, real Pi metadata, compaction, restored branch and deleted session');
} finally { isolated.restore(); }
