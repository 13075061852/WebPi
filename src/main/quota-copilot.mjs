import { quotaAuthError, quotaAuthExpired, quotaResponseError } from './quota-auth.mjs';

// Pi's GitHub device flow stores the GitHub OAuth token as refresh. Its access
// token is for the Copilot inference endpoint, not the GitHub user endpoint.
function copilotEndpoint(enterpriseUrl) {
  if (enterpriseUrl == null) return 'https://api.github.com/copilot_internal/user';
  if (typeof enterpriseUrl !== 'string') return null;
  // GitHub Enterprise Cloud uses api.<tenant>.ghe.com. Never send a private
  // tenant's token to github.com, an arbitrary host, or a redirected URL.
  const match = /^(?:https:\/\/)?(github\.com|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ghe\.com)\/?$/i.exec(enterpriseUrl);
  return match ? 'https://api.' + match[1].toLowerCase() + '/copilot_internal/user' : null;
}

function numeric(value) {
  if (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value)) value = Number(value);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

function resetDate(data) {
  for (const value of [data.quota_reset_date_utc, data.quota_reset_date, data.limited_user_reset_date]) {
    if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d(?:T|$)/.test(value)) continue;
    const time = Date.parse(value);
    if (time > 0) return Math.floor(time / 1000);
  }
  return 0;
}

// /copilot_internal/user is not a stable public REST contract. See VS Code's parseQuotas:
// https://github.com/microsoft/vscode/blob/main/src/vs/workbench/services/chat/common/chatEntitlementService.ts
function parseCopilotQuota(data) {
  if (data?.access_type_sku === 'subscription_ended') return null;
  if (!data?.quota_snapshots && !data?.limited_user_quotas && !data?.copilot_plan) {
    throw new Error('GitHub Copilot 额度数据缺失');
  }
  const windows = [];
  const cycleReset = resetDate(data);
  const managed = data.copilot_plan === 'business' || data.copilot_plan === 'enterprise';
  for (const key of ['premium_interactions', 'chat', 'completions']) {
    const snapshot = data.quota_snapshots?.[key];
    if (!snapshot && key === 'premium_interactions') continue;
    const legacy = !snapshot;
    const limit = numeric(legacy ? data.monthly_quotas?.[key] : snapshot?.entitlement);
    // Business plans can have pooled credits with no user limit. Zero is
    // also a placeholder on Free. has_quota can be false on valid AI quotas.
    if (snapshot?.unlimited || limit === 0) continue;
    if (limit === undefined && (managed || snapshot?.entitlement !== undefined)) continue;
    const pct = numeric(snapshot?.percent_remaining);
    const left = numeric(legacy ? data.limited_user_quotas?.[key] : snapshot?.quota_remaining ?? snapshot?.remaining);
    const remaining = pct !== undefined ? pct / 100 : limit && left !== undefined ? left / limit : undefined;
    if (remaining === undefined || remaining > 1) continue;

    const credits = snapshot?.token_based_billing ?? data.token_based_billing;
    // Some token-billed seats report full credit despite recording overages.
    // There is no reliable percentage to show for a contradictory response.
    if (credits && remaining === 1 && numeric(snapshot?.overage_count) > 0 && numeric(snapshot?.credits_used) === 0) continue;
    const label = key === 'completions' ? '代码补全' : key === 'chat' ? '对话' : credits ? 'AI 积分' : '高级请求';
    const reset = numeric(snapshot?.quota_reset_at);
    const resetAt = Number.isSafeInteger(reset) && reset > 0 && reset < 1e10 ? reset : cycleReset;
    windows.push({ label, remaining, resetAt });
  }
  return windows.length ? { kind: 'windows', windows } : null;
}

export async function fetchCopilotQuota(cred, fetchImpl) {
  if (cred?.type === 'api_key' || (!cred?.refresh && cred?.key)) return null;
  const url = copilotEndpoint(cred?.enterpriseUrl);
  if (!url) return null;
  const token = cred?.refresh;
  if (typeof token !== 'string' || !/^[!-~]+$/.test(token)) throw quotaAuthError('GitHub Copilot 登录信息不完整');
  const response = await fetchImpl(url, {
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/json', 'User-Agent': 'Pi-Halo' },
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.error) {
    // Never retain remote error details that could echo the authorization header.
    const error = quotaResponseError(response, data, 'GitHub Copilot');
    if (quotaAuthExpired(error)) throw quotaAuthError('GitHub Copilot 登录信息已失效');
    throw quotaResponseError(response, null, 'GitHub Copilot');
  }
  return parseCopilotQuota(data);
}
