import { createRequire } from 'node:module';
import { quotaAuthError, quotaAuthExpired, quotaResponseError } from './quota-auth.mjs';

// Google gives eligible agents one shared allowance, separate from API-key projects.
// https://aistudio.google.com/docs/google-ai-plan-in-other-apps#plan-limits
// Wire format: https://github.com/NousResearch/hermes-official-plugins/blob/b39209a8450d8c67adcc25a6f988574574681da1/google/usage.py#L40-L85
const USAGE_URL = 'https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota';
const { version } = createRequire(import.meta.url)('../../../package.json');
const userAgent = 'Pi-Halo/' + version;

export function ultraClientId() {
  return process.env.PI_HALO_GOOGLE_ULTRA_CLIENT_SECRET?.trim()
    ? process.env.PI_HALO_GOOGLE_ULTRA_CLIENT_ID?.trim() : undefined;
}

// Google approves each app separately. A shared Pi CLI auth.json may contain
// a grant issued to a different OAuth client. Never poll it in the background.
export function ownsUltraGrant(credential) {
  const id = ultraClientId();
  return !!id && credential?.type === 'oauth' && credential.haloUltraClientId === id;
}

// https://github.com/earendil-works/pi#forks-and-the-google-ai-ultra-plan-sign-in
export async function registerGoogleUltra(runtime) {
  const clientId = ultraClientId();
  const clientSecret = process.env.PI_HALO_GOOGLE_ULTRA_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret || !runtime?.registerNativeProvider) return;
  const entry = import.meta.resolve('@earendil-works/pi-ai/providers/google-ai-ultra');
  const { googleAiUltraProvider } = await import(entry);
  const provider = googleAiUltraProvider({ clientId, clientSecret });
  const oauth = provider.auth.oauth;
  const check = credential => {
    if (!ownsUltraGrant(credential)) throw quotaAuthError('请在星环中重新授权 Google AI Ultra plan');
  };
  runtime.registerNativeProvider({
    ...provider,
    auth: { oauth: {
      ...oauth,
      async login(interaction, options) {
        const grant = await oauth.login(interaction, options);
        return { ...grant, haloUltraClientId: clientId };
      },
      async refresh(credential, signal) {
        check(credential);
        const fresh = await oauth.refresh(credential, signal);
        return { ...fresh, haloUltraClientId: clientId };
      },
      async toAuth(credential) {
        check(credential);
        const auth = await oauth.toAuth(credential);
        return { ...auth, headers: { ...auth.headers, 'User-Agent': userAgent } };
      },
    } },
  });
}

function percentage(value) {
  return Number.isFinite(value) && value >= 0 && value <= 100;
}

function resetSeconds(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return 0;
  const ms = Date.parse(value);
  return ms > 0 ? Math.floor(ms / 1000) : 0;
}

export async function fetchGoogleUltraQuota(cred, fetchImpl) {
  if (cred?.type !== 'oauth') return null;
  const token = cred.access;
  if (typeof token !== 'string' || !/^[!-~]+$/.test(token)) throw quotaAuthError('Google AI Ultra 登录信息不完整');
  if (token.startsWith('AIza')) return null; // A Google API key cannot identify the subscription.
  if (Number.isFinite(cred.expires) && cred.expires <= Date.now()) throw quotaAuthError('Google AI Ultra 访问令牌已过期');

  let response;
  try {
    response = await fetchImpl(USAGE_URL, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json', 'User-Agent': userAgent },
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // Transports can include request headers in their errors.
    throw new Error('Google AI Ultra 额度查询请求失败');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.error) {
    // Inspect only for credential classification. Never retain a server's echoed token.
    const error = quotaResponseError(response, data, 'Google AI Ultra');
    if (quotaAuthExpired(error)) throw quotaAuthError('Google AI Ultra 登录信息已失效');
    throw quotaResponseError(response, null, 'Google AI Ultra');
  }

  if (!percentage(data?.remainingPercentage)) throw new Error('Google AI Ultra 额度数据缺失');
  const remaining = data.remainingPercentage / 100;
  const windows = [{ label: '月度', remaining, resetAt: resetSeconds(data.resetTime) }];
  // These are shares of usage so far, never additional windows or limits.
  const modelUsages = [];
  if (remaining < 1 && Array.isArray(data.modelUsages)) {
    for (const entry of data.modelUsages) {
      const { modelId, usedPercentage } = entry ?? {};
      if (typeof modelId !== 'string' || !/^[A-Za-z0-9._/-]{1,160}$/.test(modelId) || modelId === token) continue;
      if (percentage(usedPercentage) && usedPercentage > 0) modelUsages.push({ modelId, usedPercentage });
    }
    modelUsages.sort((a, b) => b.usedPercentage - a.usedPercentage);
  }
  return { kind: 'windows', windows, ...(modelUsages.length ? { modelUsages } : {}) };
}
