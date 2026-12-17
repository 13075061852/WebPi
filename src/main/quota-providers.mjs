import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { quotaAuthError, quotaAuthExpired, quotaResponseError } from "./quota-auth.mjs";
import { fetchKimiQuota } from "./quota-kimi.mjs";
import { fetchCopilotQuota } from "./quota-copilot.mjs";
import { fetchGoogleUltraQuota } from "./quota-google-ultra.mjs";

/* ---------------- 模型剩余额度（多制度） ----------------
 * points  积分制（AutoClaw）：agent-assetmgr 钱包接口 total_balance
 * balance 余额制（DeepSeek / Moonshot / OpenRouter / MiniMax / StepFun / OpenAI 赠金）：官方余额接口，货币金额
 * windows 订阅制：按时间窗或套餐项目显示剩余比例。Claude 只读取已有对话的响应。
 * 未接入的 provider 显示占位提示（不伪装百分比）
 */

export function quotaKindFor(provider) {
  if (provider === "autoclaw") return "points";
  if (["openai-codex", "zai", "zai-coding-cn", "kimi-coding", "github-copilot", "anthropic", "google-ai-ultra"].includes(provider)) return "windows";
  if (["deepseek", "moonshotai", "moonshotai-cn", "openrouter", "minimax", "minimax-cn", "stepfun", "openai"].includes(provider)) return "balance";
  return "context";
}

function autoclawToken() {
  const file = path.join(os.homedir(), ".openclaw-autoclaw", "request-headers.json");
  const j = JSON.parse(fs.readFileSync(file, "utf8"));
  const t = String(j?.headers?.["X-Authorization"] || "").trim();
  if (!t) throw quotaAuthError("AutoClaw 令牌不存在（桌面端未登录？）");
  return t.startsWith("Bearer ") ? t : `Bearer ${t}`;
}

function autoclawHeaders(storeData) {
  const appId = process.env.HALO_AUTOCLAW_APP_ID || storeData?.autoclawAppId || "100003";
  const appKey = process.env.HALO_AUTOCLAW_APP_KEY || storeData?.autoclawAppKey || "";
  if (!appKey) {
    throw quotaAuthError("AutoClaw 未配置 APP_KEY（请设置环境变量 HALO_AUTOCLAW_APP_KEY 或在设置中配置）");
  }
  const ts = String(Math.floor(Date.now() / 1000));
  return {
    "Content-Type": "application/json",
    Accept: "*/*",
    "X-Version": "1.17.9",
    "X-Tm": "win",
    "X-Product": "autoclaw",
    "X-Channel": "official",
    "X-Lang": "zh-CN",
    "X-Auth-Appid": appId,
    "X-Auth-TimeStamp": ts,
    "X-Auth-Sign": crypto.createHash("md5").update(`${appId}&${ts}&${appKey}`).digest("hex"),
    "X-Trace-Id": crypto.randomUUID(),
    authorization: autoclawToken(),
  };
}

async function quotaAutoclaw(storeData, fetchImpl) {
  const base = "https://autoglm-acceleration-api.zhipuai.cn";
  const headers = autoclawHeaders(storeData);
  const r = await fetchImpl(`${base}/agent-assetmgr/api/v2/wallets?biz_app_id=autoclaw`, { headers, signal: AbortSignal.timeout(8000) });
  const j = await r.json().catch(() => null);
  if (r.status >= 400 || j?.code !== 0 || !j?.data) throw quotaResponseError(r, j, 'wallets');
  return { kind: "points", label: "积分", value: Number(j.data.total_balance) || 0 };
}

async function quotaDeepSeek(cred, getCredential, fetchImpl) {
  cred = cred || getCredential("deepseek");
  if (!cred?.key) throw quotaAuthError("DeepSeek 未配置 API Key");
  const r = await fetchImpl("https://api.deepseek.com/user/balance", {
    headers: { Authorization: `Bearer ${cred.key}`, Accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });
  const j = await r.json().catch(() => null);
  const info = j?.balance_infos?.[0];
  if (r.status >= 400 || !info) throw quotaResponseError(r, j, 'balance');
  return { kind: "balance", label: "余额", value: Number(info.total_balance) || 0, currency: info.currency || "CNY" };
}

async function quotaCodex(cred, getCredential, fetchImpl) {
  cred = cred || getCredential("openai-codex");
  if (!cred?.access || !cred?.accountId) throw quotaAuthError("OpenAI Codex 登录信息不完整");
  const r = await fetchImpl("https://chatgpt.com/backend-api/wham/usage", {
    headers: {
      Authorization: `Bearer ${cred.access}`,
      "ChatGPT-Account-Id": cred.accountId,
      Accept: "application/json",
      Origin: "https://chatgpt.com",
      Referer: "https://chatgpt.com/",
      "User-Agent": "Mozilla/5.0",
    },
    signal: AbortSignal.timeout(12000),
  });
  const j = await r.json().catch(() => null);
  if (r.status >= 400 || j?.error) throw quotaResponseError(r, j, 'usage');
  const rl = j?.rate_limit || j?.rate_limits || {};
  const mk = (w, fallbackSeconds) => {
    if (!w) return null;
    const seconds = Number(w.limit_window_seconds) || fallbackSeconds;
    const hours = Math.round(seconds / 3600);
    const label = hours % 24 === 0 ? `${hours / 24}d` : `${hours}h`;
    const used = Number(w.used_percent);
    const remaining = Number.isFinite(used) ? Math.max(0, Math.min(1, 1 - used / 100)) : 1;
    return { label, remaining, resetAt: Number(w.reset_at) || 0 };
  };
  const windows = [mk(rl.primary_window, 5 * 3600), mk(rl.secondary_window, 7 * 24 * 3600)].filter(Boolean);
  if (!windows.length) throw new Error(`usage HTTP ${r.status}`);
  const count = j?.rate_limit_reset_credits?.available_count;
  const resetCredits = Number.isSafeInteger(count) && count >= 0 ? count : null;
  return { kind: "windows", windows, resetCredits };
}

async function quotaZai(provider, cred, getCredential, fetchImpl) {
  cred = cred || getCredential(provider);
  if (!cred?.key) throw quotaAuthError(provider === "zai" ? "Z.AI 未配置 API Key" : "智谱 GLM Coding 未配置 API Key");
  const base = provider === "zai" ? "https://api.z.ai" : "https://open.bigmodel.cn";
  const r = await fetchImpl(`${base}/api/monitor/usage/quota/limit`, {
    headers: { Authorization: cred.key, "Content-Type": "application/json", "Accept-Language": "en-US,en" },
    signal: AbortSignal.timeout(10000),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw quotaResponseError(r, j, 'quota');
  const rows = Array.isArray(j?.limits) ? j.limits : [];
  const windows = [];
  for (const lim of rows) {
    if (lim?.type !== "TOKENS_LIMIT") continue;
    const used = Number(lim.percentage);
    if (!Number.isFinite(used)) continue;
    const isWeek = Number(lim.unit) === 6 && Number(lim.number) === 1;
    windows.push({
      label: isWeek ? "周" : "5h",
      remaining: Math.max(0, Math.min(1, 1 - used / 100)),
      resetAt: Number(lim.nextResetTime) ? Number(lim.nextResetTime) / 1000 : 0,
    });
  }
  if (!windows.length) throw new Error("quota 数据缺失");
  return { kind: "windows", windows };
}

async function quotaMoonshot(provider, base, currency, cred, getCredential, fetchImpl) {
  cred = cred || getCredential(provider);
  if (!cred?.key) throw quotaAuthError("Moonshot 未配置 API Key");
  const r = await fetchImpl(`${base}/v1/users/me/balance`, {
    headers: { Authorization: `Bearer ${cred.key}`, Accept: "application/json" },
    signal: AbortSignal.timeout(10000),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw quotaResponseError(r, j, 'balance');
  const d = j?.data;
  const v = Number(d?.available_balance ?? d?.cash_balance);
  if (!d || !Number.isFinite(v)) throw new Error("balance 数据缺失");
  return { kind: "balance", label: "余额", value: Math.max(0, v), currency, voucher: Number(d?.voucher_balance) || 0 };
}

async function quotaOpenrouter(cred, getCredential, fetchImpl) {
  cred = cred || getCredential("openrouter");
  if (!cred?.key) throw quotaAuthError("OpenRouter 未配置 API Key");
  const r = await fetchImpl("https://openrouter.ai/api/v1/credits", {
    headers: { Authorization: `Bearer ${cred.key}` },
    signal: AbortSignal.timeout(12000),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw quotaResponseError(r, j, 'credits');
  const total = Number(j?.data?.total_credits);
  if (!Number.isFinite(total)) throw new Error("credits 数据缺失");
  const used = Number(j?.data?.total_usage);
  return { kind: "balance", label: "余额", value: Math.max(0, total - (Number.isFinite(used) ? used : 0)), currency: "USD" };
}

async function quotaOpenaiPlatform(cred, getCredential, fetchImpl) {
  try {
    cred = cred || getCredential("openai");
    if (!cred?.key) throw quotaAuthError('OpenAI 未配置 API Key');
    const r = await fetchImpl("https://api.openai.com/v1/dashboard/billing/credit_grants", {
      headers: { Authorization: `Bearer ${cred.key}` },
      signal: AbortSignal.timeout(10000),
    });
    const j = await r.json().catch(() => null);
    if (!r.ok) {
      const failure = quotaResponseError(r, j, 'credits');
      if (quotaAuthExpired({ status: r.status === 401 ? undefined : r.status, details: failure.details })) {
        throw quotaAuthError('OpenAI 登录凭据已失效');
      }
      return null;
    }
    const v = Number(j?.total_available);
    if (!Number.isFinite(v)) return null;
    return { kind: "balance", label: "赠金", value: Math.max(0, v), currency: "USD" };
  } catch (error) {
    if (quotaAuthExpired(error)) throw error;
    return null;
  }
}

async function quotaMinimax(provider, cred, getCredential, fetchImpl) {
  try {
    cred = cred || getCredential(provider);
    if (!cred?.key) throw quotaAuthError('MiniMax 未配置 API Key');
    const base = provider === "minimax-cn" ? "https://api.minimaxi.com" : "https://api.minimax.io";
    const r = await fetchImpl(`${base}/v1/get_balance?key=${encodeURIComponent(cred.key)}`, { signal: AbortSignal.timeout(8000) });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw quotaResponseError(r, j, 'balance');
    if (j?.base_resp?.status_code !== 0) return null;
    const v = Number(j?.balance);
    if (!Number.isFinite(v)) return null;
    return { kind: "balance", label: "余额", value: Math.max(0, v), currency: j?.currency || (provider === "minimax-cn" ? "CNY" : "USD") };
  } catch (error) {
    if (quotaAuthExpired(error)) throw error;
    return null;
  }
}

async function quotaStepfun(cred, getCredential, fetchImpl) {
  cred = cred || getCredential("stepfun");
  if (!cred?.key) throw quotaAuthError("StepFun 未配置 API Key");
  const r = await fetchImpl("https://api.stepfun.com/v1/accounts", {
    headers: { Authorization: `Bearer ${cred.key}`, Accept: "application/json" },
    signal: AbortSignal.timeout(10000),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw quotaResponseError(r, j, "accounts");
  const v = Number(j?.balance);
  if (!Number.isFinite(v)) throw new Error("balance 数据缺失");
  const voucher = Number(j?.total_voucher_balance);
  return { kind: "balance", label: "余额", value: Math.max(0, v), currency: "CNY", voucher: Number.isFinite(voucher) && voucher > 0 ? voucher : 0 };
}

/**
 * @param {string} provider
 * @param {object|null|undefined} cred
 * @param {{getCredential?: (provider: string) => object|null, storeData?: Record<string, unknown>, fetchImpl?: typeof fetch}} [options]
 */
export async function fetchProviderQuota(provider, cred, { getCredential, storeData, fetchImpl = fetch } = {}) {
  switch (provider) {
    case "autoclaw": return quotaAutoclaw(storeData, fetchImpl);
    case "deepseek": return quotaDeepSeek(cred, getCredential, fetchImpl);
    case "openai-codex": return quotaCodex(cred, getCredential, fetchImpl);
    case "kimi-coding": return fetchKimiQuota(cred === undefined ? getCredential?.(provider) : cred, fetchImpl);
    case "github-copilot": return fetchCopilotQuota(cred === undefined ? getCredential?.(provider) : cred, fetchImpl);
    case "google-ai-ultra": return fetchGoogleUltraQuota(cred === undefined ? getCredential?.(provider) : cred, fetchImpl);
    case "zai":
    case "zai-coding-cn": return quotaZai(provider, cred, getCredential, fetchImpl);
    case "moonshotai": return quotaMoonshot(provider, "https://api.moonshot.ai", "USD", cred, getCredential, fetchImpl);
    case "moonshotai-cn": return quotaMoonshot(provider, "https://api.moonshot.cn", "CNY", cred, getCredential, fetchImpl);
    case "openrouter": return quotaOpenrouter(cred, getCredential, fetchImpl);
    case "minimax":
    case "minimax-cn": return quotaMinimax(provider, cred, getCredential, fetchImpl);
    case "stepfun": return quotaStepfun(cred, getCredential, fetchImpl);
    case "openai": return quotaOpenaiPlatform(cred, getCredential, fetchImpl);
    default: return null;
  }
}
