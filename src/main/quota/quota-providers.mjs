import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { quotaAuthError, quotaAuthExpired, quotaResponseError } from "./quota-auth.mjs";
import { platformQuotaKind, fetchPlatformQuota } from './quota-platforms.mjs';
import { fetchKimiQuota } from "./quota-kimi.mjs";
import { fetchCopilotQuota } from "./quota-copilot.mjs";
import { fetchGoogleUltraQuota } from "./quota-google-ultra.mjs";

/* ---------------- 模型剩余额度（多制度） ----------------
 * points  积分制（AutoClaw）：agent-assetmgr 钱包接口 total_balance
 * balance 按量付费或指定范围的可用额度。MiniMax 按密钥类型返回余额或套餐。
 * windows 订阅制：按时间窗或套餐项目显示剩余比例。Claude 只读取已有对话的响应。
 * 未接入的 provider 显示占位提示（不伪装百分比）
 */

export function quotaKindFor(provider) {
  const platform = platformQuotaKind(provider);
  if (platform) return platform;
  if (provider === "autoclaw") return "points";
  if (["openai-codex", "kimi-coding", "github-copilot", "anthropic", "google-ai-ultra"].includes(provider)) return "windows";
  if (provider === "openai") return "balance";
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
    if (w.used_percent == null || typeof w.used_percent === "boolean" || !String(w.used_percent).trim() || !Number.isFinite(used)) return null;
    const remaining = Math.max(0, Math.min(1, 1 - used / 100));
    return { label, remaining, resetAt: Number(w.reset_at) || 0 };
  };
  const windows = [mk(rl.primary_window, 5 * 3600), mk(rl.secondary_window, 7 * 24 * 3600)].filter(Boolean);
  if (!windows.length) throw new Error(`usage HTTP ${r.status}`);
  const count = j?.rate_limit_reset_credits?.available_count;
  const resetCredits = Number.isSafeInteger(count) && count >= 0 ? count : null;
  return { kind: "windows", windows, resetCredits };
}

async function quotaOpenaiPlatform(cred, getCredential, fetchImpl) {
  try {
    cred = cred || getCredential("openai");
    if (cred?.type === "oauth") return null;
    if (!cred?.key) throw quotaAuthError('OpenAI 未配置 API Key');
    const r = await fetchImpl("https://api.openai.com/v1/dashboard/billing/credit_grants", {
      headers: { Authorization: `Bearer ${cred.key}` },
      redirect: "error", signal: AbortSignal.timeout(10000),
    });
    const j = await r.json().catch(() => null);
    if (!r.ok) {
      const failure = quotaResponseError(r, j, 'credits');
      if (quotaAuthExpired({ status: r.status === 401 ? undefined : r.status, details: failure.details })) {
        throw quotaAuthError('OpenAI 登录凭据已失效');
      }
      return null;
    }
    if (j?.total_available == null || typeof j.total_available === "boolean" || !String(j.total_available).trim()) return null;
    const v = Number(j.total_available);
    if (!Number.isFinite(v)) return null;
    return { kind: "balance", label: "赠金", value: Math.max(0, v), currency: "USD" };
  } catch (error) {
    if (quotaAuthExpired(error)) throw error;
    return null;
  }
}

/**
 * @param {string} provider
 * @param {object|null|undefined} cred
 * @param {{getCredential?: (provider: string) => object|null, storeData?: Record<string, unknown>, fetchImpl?: typeof fetch}} [options]
 */
export async function fetchProviderQuota(provider, cred, { getCredential, storeData, fetchImpl = fetch } = {}) {
  switch (provider) {
    case "autoclaw": return quotaAutoclaw(storeData, fetchImpl);
    case "openai-codex": return quotaCodex(cred, getCredential, fetchImpl);
    case "kimi-coding": return fetchKimiQuota(cred === undefined ? getCredential?.(provider) : cred, fetchImpl);
    case "github-copilot": return fetchCopilotQuota(cred === undefined ? getCredential?.(provider) : cred, fetchImpl);
    case "google-ai-ultra": return fetchGoogleUltraQuota(cred === undefined ? getCredential?.(provider) : cred, fetchImpl);
    case "openai": return quotaOpenaiPlatform(cred, getCredential, fetchImpl);
    default: return platformQuotaKind(provider)
      ? fetchPlatformQuota(provider, cred === undefined ? getCredential?.(provider) : cred, fetchImpl) : null;
  }
}
