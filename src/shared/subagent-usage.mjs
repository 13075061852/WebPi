/** @param {unknown} value */
const name = value => typeof value === 'string' ? value.trim() : '';
/** @param {unknown} value */
const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
/** @param {unknown} value */
const time = value => typeof value === 'number' || typeof value === 'string' ? new Date(value).getTime() : NaN;

// Only final delegate_tasks results are billable. Keep each model call separate:
// context-price tiers apply to a single request, not the sum across retries.
// The optional set belongs to one session, never to a global cache.
/**
 * @param {unknown} jobs
 * @param {unknown} timestamp
 * @param {Set<string>} [seen]
 */
export function subagentUsageMessages(jobs, timestamp, seen = new Set()) {
  if (!Array.isArray(jobs)) return [];
  const messages = [];
  for (const job of jobs) {
    const id = name(job?.id);
    if (!id || seen.has(id)) continue;
    const path = name(job.model);
    const provider = name(job.provider) || (path.includes('/') ? path.split('/', 1)[0] : '');
    const model = name(job.modelId) || (path.startsWith(provider + '/') ? path.slice(provider.length + 1) : path);
    const calls = Array.isArray(job.usageCalls) && job.usageCalls.length ? job.usageCalls : [{ usage: job.usage }];
    const fallback = time(job.endedAt) || time(timestamp) || time(job.startedAt);
    for (const [index, call] of calls.entries()) {
      const u = call?.usage;
      if (!u) continue;
      const input = positive(u.input), output = positive(u.output);
      const cacheRead = positive(u.cacheRead), cacheWrite = positive(u.cacheWrite);
      const totalTokens = positive(u.totalTokens) || input + output + cacheRead + cacheWrite;
      const total = positive(u.cost?.total);
      if (!totalTokens && !total) continue; // Cancelled before the first model call.
      seen.add(id);
      messages.push({
        role: 'assistant', timestamp: time(call.timestamp) || fallback, provider, model,
        subagentId: id, subagentCall: index, content: [],
        usage: { input, output, cacheRead, cacheWrite, totalTokens,
          ...(positive(u.cacheWrite1h) && { cacheWrite1h: Math.min(u.cacheWrite1h, cacheWrite) }),
          cost: { total, ...(u.cost?.currency === 'CNY' && { currency: 'CNY' }) } },
      });
    }
  }
  return messages;
}
