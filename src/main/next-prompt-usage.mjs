import { existsSync } from 'node:fs';

const customType = 'halo.next-prompt.usage';
const tokens = n => Number.isSafeInteger(n) && n > 0 ? n : 0;

// Whitelist counters both on write and on replay. Provider replies can carry
// prompts and other details that do not belong in session metadata or the cache.
function counters(raw) {
  if (!raw) return;
  const input = tokens(raw.input), output = tokens(raw.output);
  const cacheRead = tokens(raw.cacheRead), cacheWrite = tokens(raw.cacheWrite);
  const cacheWrite1h = Math.min(cacheWrite, tokens(raw.cacheWrite1h));
  const totalTokens = tokens(raw.totalTokens) || input + output + cacheRead + cacheWrite;
  const total = Number.isFinite(raw.cost?.total) && raw.cost.total > 0 ? raw.cost.total : 0;
  if (!totalTokens && !total) return;
  return { input, output, cacheRead, cacheWrite, cacheWrite1h, totalTokens, cost: { total } };
}

const valid = value => typeof value === 'string' && value.trim();

export function recordNextPromptUsage(session, model, raw) {
  const manager = session?.sessionManager;
  if (!manager?.appendCustomEntry || session.isCompacting || !valid(model?.provider) || !valid(model.id)) return;
  const usage = counters(raw);
  if (!usage) return;
  // The SDK appends synchronously and would recreate a deleted session file.
  const file = manager.getSessionFile?.() || session.sessionFile;
  if (file && !existsSync(file)) return;
  // A custom *message* would enter the next LLM request. A custom entry only
  // advances the branch leaf, so callers must also exclude pending compaction.
  manager.appendCustomEntry(customType, { provider: model.provider, model: model.id, usage });
  return usage;
}

export function nextPromptUsageRecord(entry) {
  if (entry?.type !== 'custom' || entry.customType !== customType) return;
  const data = entry.data;
  if (!valid(data?.provider) || !valid(data.model)) return;
  const usage = counters(data.usage);
  if (usage) return { provider: data.provider, model: data.model, usage };
}

export function nextPromptUsages(session, branch = session?.sessionManager?.getBranch?.()) {
  const calls = [];
  for (const entry of branch || []) {
    const record = nextPromptUsageRecord(entry);
    if (record) calls.push(record.usage);
  }
  return calls;
}
