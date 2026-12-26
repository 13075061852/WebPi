import { quotaAuthError, quotaAuthExpired, quotaResponseError } from './quota-auth.mjs';

// All endpoints are provider-owned constants. Never derive one from a model
// name, custom base URL, account metadata or the contents of an API key.
const endpoints = new Map([
  ['deepseek', 'https://api.deepseek.com/user/balance'],
  ['moonshotai', 'https://api.moonshot.ai/v1/users/me/balance'],
  ['moonshotai-cn', 'https://api.moonshot.cn/v1/users/me/balance'],
  ['stepfun', 'https://api.stepfun.com/v1/accounts'],
  ['xiaomi', 'https://api.xiaomimimo.com/v1/platform/balance'],
  ['xiaomi-token-plan-cn', 'https://token-plan-cn.xiaomimimo.com/v1/platform/token_plan'],
  ['xiaomi-token-plan-sgp', 'https://token-plan-sgp.xiaomimimo.com/v1/platform/token_plan'],
  ['xiaomi-token-plan-ams', 'https://token-plan-ams.xiaomimimo.com/v1/platform/token_plan'],
  ['opencode-go', 'https://opencode.ai/inference/go/v1/usage'],
  ['huggingface', 'https://huggingface.co/api/settings/billing/credits'],
  ['vercel-ai-gateway', 'https://ai-gateway.vercel.sh/v1/credits'],
  ['openrouter', 'https://openrouter.ai/api/v1/credits'],
  ['zai', 'https://api.z.ai/api/monitor/usage/quota/limit'],
  ['zai-coding-cn', 'https://open.bigmodel.cn/api/monitor/usage/quota/limit'],
  ['minimax', 'https://api.minimax.io'],
  ['minimax-cn', 'https://api.minimax.cn'],
  ['novita', 'https://api.novita.ai/openapi/v1/billing/balance/detail'],
  ['aimlapi', 'https://api.aimlapi.com/v2/billing'],
]);

// Pi permits arbitrary providers and overrides of a built-in base URL. A key
// for a private proxy must never be forwarded to the vendor it emulates.
export function quotaRoute(id, baseUrl) {
  const custom = ['novita', 'novita-ai', 'aimlapi', 'ai-ml-api'].includes(id);
  if (!baseUrl) return custom ? null : id;
  let origin;
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    origin = url.origin;
  } catch { return null; }
  if (custom) {
    const route = id.startsWith('novita') ? 'novita' : 'aimlapi';
    return new URL(endpoints.get(route)).origin === origin ? route : null;
  }
  const endpoint = endpoints.get(id);
  if (endpoint && new URL(endpoint).origin !== origin) {
    if (id === 'minimax-cn' && origin === 'https://api.minimaxi.com') return id;
    if (id === 'huggingface' && origin === 'https://router.huggingface.co') return id;
    if (id === 'openrouter' && origin === 'https://us.openrouter.ai') return id;
    return null;
  }
  if (id === 'openai' && origin !== 'https://api.openai.com') return null;
  if (id === 'kimi-coding' && origin !== 'https://api.kimi.com') return null;
  return id;
}

export function platformQuotaKind(id) {
  if (!endpoints.has(id)) return null;
  return id.startsWith('xiaomi-token-plan-') || ['opencode-go', 'zai', 'zai-coding-cn'].includes(id)
    ? 'windows' : 'balance';
}

// Pi auth.json can contain a config template or a shell command. An optional
// background quota refresh must neither execute it nor send it verbatim.
export function indirectKey(credential) {
  return credential?.type !== 'oauth' && typeof credential?.key === 'string' && /(^!|\$)/.test(credential.key);
}

// Missing numbers must never be converted into a zero balance or a full plan.
function numeric(raw) {
  if (typeof raw === 'string' && /^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(raw.trim())) raw = Number(raw);
  return Number.isFinite(raw) ? raw : undefined;
}

function required(raw) {
  const value = numeric(raw);
  if (value === undefined) throw Error('平台未返回有效额度');
  return value;
}

function balance(raw, currency, label = '余额') {
  if (!['USD', 'CNY'].includes(currency)) throw Error('平台未返回有效币种');
  return { kind: 'balance', label, value: required(raw), currency };
}

function windows(rows) {
  if (!rows.length) throw Error('套餐额度数据缺失');
  return { kind: 'windows', windows: rows };
}

function fromMilliseconds(value) {
  const ms = numeric(value);
  return ms > 0 && ms < 1e13 ? Math.floor(ms / 1000) : 0;
}

function fromDate(value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value)
    ? fromMilliseconds(Date.parse(value)) : 0;
}

function creditsWindow(label, left, total, resetAt) {
  total = required(total);
  left = required(left);
  if (total <= 0 || left < 0 || left > total) throw Error('无效的套餐额度');
  return { label, remaining: left / total, resetAt, credits: left, total };
}

async function getJson(url, authorization, fetchImpl) {
  const response = await fetchImpl(url, {
    headers: { Authorization: authorization, Accept: 'application/json' },
    credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000),
  });
  const data = await response.json().catch(() => null);
  if (response.status >= 400 || !data || data.error) {
    // Only keep the classification, never service messages echoing an API key.
    if (quotaAuthExpired(quotaResponseError(response, data, 'quota'))) throw quotaAuthError('密钥已失效');
    throw quotaResponseError(response, null, 'quota');
  }
  return data;
}

// https://platform.minimax.io/docs/m-plan/usage-rules
// https://github.com/MiniMax-AI/cli/blob/95de8fee916b1f1ae1d96069b31b9d7be05ed391/src/client/endpoints.ts
async function miniMax(base, key, fetchImpl) {
  const payg = key.startsWith('sk-api-');
  const url = base + (payg ? '/account/query_balance' : '/backend/account/token_plan/remains_percent');
  const data = await getJson(url, 'Bearer ' + key, fetchImpl);
  const code = numeric(data.base_resp?.status_code);
  if (code === 1016) throw quotaAuthError('MiniMax 密钥无效');
  if (code === 1003) return null;
  if (code !== 0) throw Error('MiniMax 额度查询失败');
  if (payg) {
    const currency = base === 'https://api.minimax.cn' ? 'CNY' : 'USD';
    return { ...balance(data.available_amount, currency), voucher: numeric(data.voucher_balance) || 0 };
  }
  const general = Array.isArray(data.model_remains) && data.model_remains.find(row => row?.model_name === 'general');
  const rows = [];
  for (const [key, label, end] of [['interval', '5h', 'end_time'], ['weekly', '7d', 'weekly_end_time']]) {
    const status = numeric(general?.[`current_${key}_status`]);
    if (status !== 1 && status !== 2) continue; // 3 = no such window
    const percent = field => numeric(String(general[`current_${key}_${field}_percent`]).replace(/%$/, ''));
    const used = percent('used'), total = percent('total');
    if (status === 1 && !(total > 0 && used >= 0 && used <= total)) continue;
    rows.push({ label, remaining: status === 2 ? 0 : (total - used) / total, resetAt: fromMilliseconds(general[end]) });
  }
  return windows(rows);
}

// https://openrouter.ai/docs/api_reference/limits
async function openRouter(url, auth, fetchImpl) {
  try {
    const { data } = await getJson(url, auth, fetchImpl);
    return balance(required(data?.total_credits) - required(data?.total_usage), 'USD');
  } catch (error) {
    if (error.status !== 403) throw error;
    // Non-admin inference keys may only see their own cap. Lifetime usage
    // cannot be subtracted from a cap that resets every week/month.
    const { data } = await getJson('https://openrouter.ai/api/v1/key', auth, fetchImpl);
    if (data?.limit_remaining === null) return null;
    return balance(data?.limit_remaining, 'USD', 'Key 额度');
  }
}

// https://opencode.ai/docs/console/go#usage
function openCodeGo(data) {
  const rows = [];
  for (const [key, label] of [['rolling', '5h'], ['weekly', '7d'], ['monthly', '月']]) {
    const meter = data.usage?.[key];
    if (!['ok', 'rate-limited'].includes(meter?.status)) continue;
    const used = meter.status === 'rate-limited' ? 100 : numeric(meter.percent);
    if (used >= 0 && used <= 100) rows.push({ label, remaining: (100 - used) / 100, resetAt: fromDate(meter.resetsAt) });
  }
  return windows(rows);
}

// https://github.com/zai-org/zai-coding-plugins/tree/main/plugins/glm-plan-usage
function glmPlan(data) {
  const limits = data.data?.limits ?? data.limits;
  const rows = [];
  for (const item of Array.isArray(limits) ? limits : []) {
    if (item?.type !== 'TOKENS_LIMIT') continue;
    const used = numeric(item.percentage);
    if (!(used >= 0 && used <= 100)) continue;
    const weekly = numeric(item.unit) === 6 && numeric(item.number) === 1;
    rows.push({ label: weekly ? '周' : '5h', remaining: (100 - used) / 100, resetAt: fromMilliseconds(item.nextResetTime) });
  }
  return windows(rows);
}

// Separate account and pass credits. A null pass balance is unknown, not $0.
// https://vercel.com/docs/ai-gateway/sdks-and-apis/rest-api
function vercel(data) {
  const account = balance(data.balance, 'USD', '团队余额');
  const pass = data.token_pass, remaining = numeric(pass?.remaining);
  if (remaining === undefined || remaining < 0) return account;
  const limit = numeric(pass.window?.limit), used = numeric(pass.window?.used);
  const window = limit > 0 && used >= 0 && used <= limit
    ? { remaining: limit - used, resetAt: fromDate(pass.window.resets_at) } : null;
  return { ...account, pass: { remaining, resetAt: fromDate(pass.resets_at), window } };
}

// A Step Plan uses a different inference route. Fetch this extra, independent
// allowance only in the account list, not after every pay-as-you-go tool call.
// https://platform.stepfun.com/docs/zh/step-plan/usage
export async function stepPlanQuota(credential, fetchImpl) {
  if (!credential?.key || credential.type === 'oauth' || indirectKey(credential)) return null;
  const data = await getJson('https://api.stepfun.com/step_plan/v1/usage', 'Bearer ' + credential.key, fetchImpl);
  if (data.plan?.state !== 'known' || data.quota?.state !== 'known' || !Array.isArray(data.quota.credit_buckets)) return null;
  const rows = data.quota.credit_buckets.filter(row => row?.type === 'subscription');
  if (rows.length !== 1) return null;
  const bucket = rows[0];
  return creditsWindow('Step Plan', bucket.remaining, bucket.total, fromMilliseconds(bucket.resets_at_ms));
}

export async function fetchPlatformQuota(provider, credential, fetchImpl) {
  const url = endpoints.get(provider);
  if (!url || indirectKey(credential)) return null;
  if (credential?.type === 'oauth' && provider !== 'openrouter') return null;
  const key = credential?.type === 'oauth' ? credential.access : credential?.key;
  if (typeof key !== 'string' || !/^[!-~]+$/.test(key)) throw quotaAuthError('未配置有效密钥');
  const auth = 'Bearer ' + key;
  if (provider === 'minimax' || provider === 'minimax-cn') return miniMax(url, key, fetchImpl);
  if (provider === 'openrouter') return openRouter(url, auth, fetchImpl);
  if (provider === 'zai' || provider === 'zai-coding-cn') return glmPlan(await getJson(url, key, fetchImpl));
  // https://mimo.mi.com/docs/zh-CN/api/asset/credits-get — personal plans only.
  if (provider.startsWith('xiaomi-token-plan-') && !key.startsWith('tp-')) return null;
  const data = await getJson(url, auth, fetchImpl);
  switch (provider) {
    case 'opencode-go': return openCodeGo(data);
    case 'vercel-ai-gateway': return vercel(data);
    case 'novita': return balance(required(data.availableBalance) / 10000, 'USD', '可用额度');
    case 'aimlapi': return balance(data.current_balance, 'USD');
    // https://huggingface.co/docs/huggingface_hub/en/package_reference/hf_api#huggingface_hub.HfApi.get_credits
    case 'huggingface': return balance(data.balanceUsd, 'USD', '个人余额');
    case 'xiaomi': {
      const item = data.balance_infos?.[0];
      return balance(required(item?.total_available) - required(item?.frozen_balance), item.currency, '可用额度');
    }
    case 'deepseek': return balance(data.balance_infos?.[0]?.total_balance, data.balance_infos?.[0]?.currency);
    case 'moonshotai':
    case 'moonshotai-cn': return {
      ...balance(data.data?.available_balance, provider === 'moonshotai-cn' ? 'CNY' : 'USD'),
      voucher: numeric(data.data?.voucher_balance) || 0,
    };
    case 'stepfun': return { ...balance(data.balance, 'CNY'), voucher: numeric(data.total_voucher_balance) || 0 };
    case 'xiaomi-token-plan-cn':
    case 'xiaomi-token-plan-ams':
    case 'xiaomi-token-plan-sgp': {
      const end = data.period?.end_at;
      const resetAt = typeof end === 'string' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(end)
        ? fromDate(end.replace(' ', 'T') + 'Z') : 0;
      return windows([creditsWindow('套餐', data.quota?.remaining_credits, data.quota?.total_credits, resetAt)]);
    }
    default: return null;
  }
}
