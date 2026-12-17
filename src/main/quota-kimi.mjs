import { quotaAuthError, quotaAuthExpired, quotaResponseError } from './quota-auth.mjs';

// Kimi Code /usages is separate from the Moonshot platform's prepaid balance.
// https://github.com/MoonshotAI/kimi-code/blob/ad3e91fd8be745cfd8548279e8b26a82daa73874/packages/account/src/managed-usage.ts
const USAGE_URL = 'https://api.kimi.com/coding/v1/usages';

function numeric(value) {
  if (typeof value === 'string' && /^(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) value = Number(value);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

function quotaWindow(label, remaining, entry) {
  const reset = entry.reset_time ?? entry.resetTime ?? entry.reset_at ?? entry.resetAt;
  const ms = typeof reset === 'string' && /^\d{4}-\d\d-\d\dT/.test(reset) ? Date.parse(reset) : NaN;
  return {
    label,
    remaining: Math.max(0, Math.min(1, remaining)),
    resetAt: ms > 0 ? Math.floor(ms / 1000) : 0,
  };
}

// Older Kimi CLI responses report counts in usage (weekly) and limits (rolling).
// https://github.com/MoonshotAI/kimi-cli/blob/9ab1286b8fe4e6bcd116949a27ce5e0ac3389c82/src/kimi_cli/ui/shell/usage.py#L108-L195
function legacyWindows(data) {
  const windows = [];
  function add(label, entry) {
    const limit = numeric(entry?.limit);
    if (!(limit > 0)) return;
    const used = numeric(entry.used);
    const left = used === undefined ? numeric(entry.remaining) : limit - used;
    if (left !== undefined) windows.push(quotaWindow(label, left / limit, entry));
  }
  for (const row of Array.isArray(data?.limits) ? data.limits : []) {
    const detail = row?.detail ?? row;
    const duration = numeric(row?.window?.duration ?? row?.duration ?? detail?.duration);
    const unit = row?.window?.timeUnit ?? row?.timeUnit ?? detail?.timeUnit;
    if (!Number.isSafeInteger(duration) || duration <= 0 || typeof unit !== 'string') continue;
    if (unit.endsWith('MINUTE')) add(duration % 60 ? `${duration}m` : `${duration / 60}h`, detail);
    else if (unit.endsWith('HOUR')) add(`${duration}h`, detail);
    else if (unit.endsWith('DAY')) add(`${duration}d`, detail);
  }
  if (!windows.some(w => w.label === '7d')) add('7d', data?.usage);
  return windows;
}

export async function fetchKimiQuota(cred, fetchImpl) {
  const token = cred?.type === 'oauth' ? cred.access : cred?.type === 'api_key' ? cred.key : cred?.access ?? cred?.key;
  if (typeof token !== 'string' || !/^[!-~]+$/.test(token)) throw quotaAuthError('Kimi Code 登录信息缺失');
  const response = await fetchImpl(USAGE_URL, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.error) {
    const failure = quotaResponseError(response, data, 'Kimi Code usage');
    // Classify the failure before discarding any echoed authorization details.
    if (quotaAuthExpired(failure)) throw quotaAuthError('Kimi Code 登录信息已失效');
    throw quotaResponseError(response, null, 'Kimi Code usage');
  }
  // limit_month_code is a share of limit_month_total, not a separate allowance.
  const windows = [];
  for (const [key, label] of [['limit_5h', '5h'], ['limit_7d', '7d'], ['limit_month_total', '月']]) {
    const entry = data?.usages?.[key];
    const used = numeric(entry?.used_ratio);
    if (used !== undefined) windows.push(quotaWindow(label, 1 - used, entry));
  }
  if (!windows.length) windows.push(...legacyWindows(data));
  // Both booster amounts use the same fixed-point unit. The ratio is
  // independent of currency and the separate monthly spending cap.
  const booster = data?.boosterWallet?.balance;
  const total = numeric(booster?.amount), left = numeric(booster?.amountLeft);
  if (booster?.type === 'BOOSTER' && total > 0 && left !== undefined && left <= total) {
    windows.push({ label: '加量包', remaining: left / total, resetAt: 0 });
  }
  if (!windows.length) throw new Error('Kimi Code 额度数据缺失');
  return { kind: 'windows', windows };
}
