import { HaloAuthVault } from '../auth-vault.mjs';

// Pi exposes these on an existing Anthropic response, including some 429s.
// Observed format: https://github.com/anthropics/claude-code/issues/12829
// Ordinary API rate limits (requests/tokens) are unrelated to subscription usage.
/** @param {Record<string, string> | Headers | null | undefined} headers */
export function parseClaudeQuotaHeaders(headers) {
  if (!headers) return null;
  const values = new Map();
  for (const [name, value] of headers instanceof Headers ? headers : Object.entries(headers)) {
    const key = name.toLowerCase();
    if (!key.startsWith('anthropic-ratelimit-unified-')) continue;
    // Ambiguous duplicate or malformed values must not imply a fresh allowance.
    values.set(key, !values.has(key) && typeof value === 'string' ? value.trim() : '');
  }

  const windows = [];
  for (const label of ['5h', '7d']) {
    const prefix = `anthropic-ratelimit-unified-${label}-`;
    const raw = values.get(prefix + 'utilization');
    if (!/^(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)) continue;
    const used = Number(raw);
    if (!Number.isFinite(used) || used > 1) continue;
    const reset = values.get(prefix + 'reset');
    // Preserve the measured fraction. reset is Unix seconds, not a millisecond timestamp.
    windows.push({ label, remaining: 1 - used, resetAt: /^\d{1,10}$/.test(reset) ? Number(reset) : 0 });
  }
  return windows.length ? { kind: 'windows', windows } : null;
}

function identity(credential) {
  return credential?.type === 'oauth' && credential.access ? HaloAuthVault.fingerprint(credential) : null;
}

// Each Pi agent runs its turns serially. Keep the in-flight identity local to
// that agent, and share only short-lived, account-specific readings across tabs.
export class ClaudeQuotaCache {
  #readings = new Map();

  read(credential) {
    const now = Date.now();
    for (const [key, value] of this.#readings) {
      if (value.expires <= now) this.#readings.delete(key);
    }
    const hit = this.#readings.get(identity(credential));
    const windows = hit?.windows.filter(w => !w.resetAt || w.resetAt * 1000 > now);
    return windows?.length ? { kind: 'windows', windows } : null;
  }

  bind(agent, getCredential) {
    const { onPayload, onResponse } = agent;
    let pending = null;
    const current = () => {
      try { return identity(getCredential()); } catch { return null; }
    };
    const official = model => model?.provider === 'anthropic' && /^https:\/\/api\.anthropic\.com\/?$/.test(model.baseUrl);
    agent.onPayload = (payload, model) => {
      pending = official(model) ? current() : null;
      return onPayload?.(payload, model);
    };
    agent.onResponse = (response, model) => {
      if (pending && official(model) && current() === pending &&
          (response.status === 401 || response.status === 429 || (response.status >= 200 && response.status < 300))) {
        const data = response.status === 401 ? null : parseClaudeQuotaHeaders(response.headers);
        if (data) this.#readings.set(pending, { windows: data.windows, expires: Date.now() + 15 * 60_000 });
        else this.#readings.delete(pending);
      }
      return onResponse?.(response, model);
    };
  }
}
