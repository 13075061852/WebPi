import fs from 'node:fs';
import path from 'node:path';
import { estimateSubscriptionCost, isSubscriptionProvider } from '../shared/subscription-cost.mjs';

// Batch adjacent files without changing Pi's directory order. The order
// matters for tied timestamps, model groups and floating-point additions.
async function* sessionFiles(dir, engine) {
  if (engine?.disposed) return;
  let entries;
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
  let names = [];
  async function* files() {
    if (engine?.preferBatch(names.length)) {
      for await (const { start, rows } of engine.batches('usage', dir, names)) {
        for (let i = 0; i < rows.length; i++) {
          if (engine.disposed) return;
          yield { full: path.join(dir, names[start + i]), projected: rows[i]?.data };
        }
      }
    } else {
      for (const name of names) {
        if (engine?.disposed) return;
        yield { full: path.join(dir, name), projected: undefined };
      }
    }
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (names.length) { yield* files(); names = []; }
      yield* sessionFiles(path.join(dir, entry.name), engine);
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) names.push(entry.name);
  }
  if (names.length) yield* files();
}

export async function usageSummary(root, days, modelRuntime, reader) {
    const since = Date.now() - days * 86400000;
    const sessionDetails = [];
    const localDate = (value) => { const d = new Date(value); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`; };
    const todayKey = localDate(Date.now());
    const byModel = new Map();   // provider/model -> 聚合
    const byDay = new Map();     // YYYY-MM-DD -> 聚合
    const byProject = new Map(); // cwd -> 聚合
    // Resolve each subscription model once per scan. Rates may change between
    // refreshes and the price tier still depends on each individual call.
    const catalog = new Map();
    let sessions = 0;
    const emptyAgg = () => ({ calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: 0, unpriced: 0 });
    const add = (map, key, u, amount) => {
      const a = map.get(key) || emptyAgg();
      a.calls++; a.input += u.input || 0; a.output += u.output || 0;
      a.cacheRead += u.cacheRead || 0; a.cacheWrite += u.cacheWrite || 0;
      a.totalTokens += u.totalTokens || (u.input || 0) + (u.output || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0);
      if (amount == null) a.unpriced++;
      else a.cost += amount;
      map.set(key, a);
    };
    const files = new Set();
    for await (const { full, projected } of sessionFiles(root, reader.engine)) {
      let cwd = "";
      let counted = false;
      let title = "", modified = -Infinity;
      const usageBySession = new Map();
      files.add(full);
      for await (const record of reader.read(full, projected)) {
        if (record.type === 'session') { cwd = record.cwd || cwd; continue; }
        if (record.type === 'title') { title = record.title; continue; }
        if (record.type === 'user') { title ||= record.title; continue; }
        const m = record;
        // Session entries use ISO strings, individual child calls use epoch milliseconds.
        const ts = new Date(m.timestamp ?? "").getTime();
        if (!Number.isFinite(ts) || ts < since) continue;
        if (!counted) { sessions++; counted = true; }
        const key = `${m.provider || "?"}/${m.model || "?"}`;
        let amount = m.usage.cost?.total || 0;
        if (isSubscriptionProvider(m.provider)) {
          if (!catalog.has(key)) catalog.set(key, modelRuntime?.getModel(m.provider, m.model));
          amount = estimateSubscriptionCost(catalog.get(key), m.usage);
        }
        const date = localDate(ts);
        add(byModel, key, m.usage, amount);
        add(byDay, date, m.usage, amount);
        add(usageBySession, "total", m.usage, amount);
        if (date === todayKey) add(usageBySession, "today", m.usage, amount);
        modified = Math.max(modified, ts);
        add(byProject, cwd || "未知项目", m.usage, amount);
      }
      if (counted) sessionDetails.push({ file: full, cwd, name: title || "未命名会话", modified: new Date(modified).toISOString(), ...usageBySession.get("total"), today: usageBySession.get("today") || emptyAgg() });
    }
    reader.prune(files);
    const r4 = (n) => Math.round(n * 10000) / 10000;
    const models = [...byModel.entries()].map(([key, a]) => ({ key, ...a, cost: r4(a.cost) }))
      .sort((x, y) => y.totalTokens - x.totalTokens);
    const daily = [...byDay.entries()].map(([date, a]) => ({ date, ...a, cost: r4(a.cost) }))
      .sort((x, y) => x.date.localeCompare(y.date));
    const projects = [...byProject.entries()].map(([cwd, a]) => ({ cwd, ...a, cost: r4(a.cost) }))
      .sort((x, y) => y.totalTokens - x.totalTokens).slice(0, 8);
    const totals = [...byModel.values()].reduce((s, a) => ({
      calls: s.calls + a.calls, input: s.input + a.input, output: s.output + a.output,
      cacheRead: s.cacheRead + a.cacheRead, cacheWrite: s.cacheWrite + a.cacheWrite,
      totalTokens: s.totalTokens + a.totalTokens, cost: s.cost + a.cost, unpriced: s.unpriced + a.unpriced,
    }), emptyAgg());
    totals.cost = r4(totals.cost);
    sessionDetails.sort((a, b) => b.modified.localeCompare(a.modified));
    return { days, sessions, totals, models, daily, projects, sessionDetails, today: { ...(byDay.get(todayKey) || emptyAgg()), date: todayKey } };
  }

