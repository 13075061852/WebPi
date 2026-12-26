/* ============================================================
   Pi Halo — 模型剩余额度与聊天顶部统计渲染
   ============================================================ */

import { usageLink } from './provider-portals.mjs';

const PROVIDER_NAMES = Object.freeze({
  deepseek: "DeepSeek",
  openai: "OpenAI",
  "openai-codex": "OpenAI Codex",
  anthropic: "Claude",
  "github-copilot": "GitHub Copilot",
  "kimi-coding": "Kimi Code",
  google: "Gemini",
  "google-ai-ultra": "Google AI Ultra plan",
  openrouter: "OpenRouter",
  moonshotai: "Moonshot",
  "moonshotai-cn": "Moonshot 国内站",
  "opencode-go": "OpenCode Go",
  huggingface: "Hugging Face",
  "vercel-ai-gateway": "Vercel AI Gateway",
  xiaomi: "小米 MiMo",
  "xiaomi-token-plan-cn": "MiMo 国内",
  "xiaomi-token-plan-sgp": "MiMo 新加坡",
  "xiaomi-token-plan-ams": "MiMo 阿姆斯特丹",
  minimax: "MiniMax",
  "minimax-cn": "MiniMax 国内站",
  longcat: "LongCat",
  stepfun: "StepFun",
  zai: "Z.AI",
  "zai-coding-cn": "智谱",
});

export async function openGeminiLimits(api, toast) {
  const result = await api.openExternal("https://aistudio.google.com/rate-limit").catch(() => null);
  if (!result?.ok) toast("无法打开 Google AI Studio，请检查默认浏览器", "err");
}

export function quotaPercent(remaining) {
  if (remaining > 0 && remaining < .01) return "<1%";
  if (remaining < 1 && remaining > .99) return ">99%";
  return `${(remaining * 100).toFixed(0)}%`;
}

function money(value, currency, compact = false) {
  if (!Number.isFinite(value)) return '—';
  const symbol = currency === 'CNY' ? '¥' : currency === 'USD' ? '$' : '';
  if (value > 0 && value < .01) return '<' + symbol + '0.01';
  return symbol + value.toLocaleString(undefined, { minimumFractionDigits: compact ? 0 : 2, maximumFractionDigits: 2 });
}

function resetText(resetAt, label = '重置') {
  if (!resetAt) return '';
  const time = new Date(resetAt * 1000).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  return ` · ${time} ${label}`;
}

export function quotaDetails(q) {
  if (!q || q.error) return '';
  const parts = [];
  if (q.kind === 'balance') {
    parts.push(`${q.label} ${money(q.value, q.currency)}`);
    if (q.voucher > 0) parts.push('代金券 ' + money(q.voucher, q.currency));
    if (q.pass) parts.push('Token Pass 剩余 ' + money(q.pass.remaining, 'USD') + resetText(q.pass.resetAt));
    if (q.pass?.window) parts.push('5h 剩余 ' + money(q.pass.window.remaining, 'USD') + resetText(q.pass.window.resetAt));
  }
  for (const w of q.stepPlan ? [q.stepPlan] : q.windows || []) {
    const credits = w.total ? `（${w.credits.toLocaleString()} / ${w.total.toLocaleString()} Credits）` : '';
    parts.push(`${w.label} 剩余 ${quotaPercent(w.remaining)}${credits}${resetText(w.resetAt, w.label === '套餐' ? '周期结束' : '重置')}`);
  }
  return parts.join('，');
}

/** 账户芯片上的额度摘要：订阅制“5h 82% · 7d 41%”、余额制“$12.34”、积分制“1,234 分”；无接口返回空 */
export function formatQuotaShort(q) {
  if (q?.authExpired) return "账户过期";
  if (!q || q.kind === "context") return "";
  if (q.error) return "额度 —";
  if (q.kind === "windows" && Array.isArray(q.windows) && q.windows.length)
    return q.windows.map((w) => `${w.label} ${quotaPercent(w.remaining)}`).join(" · ");
  if (q.kind === "balance") {
    const amount = money(q.value, q.currency, true);
    const prefix = q.label === 'Key 额度' ? 'Key ' : q.label === '赠金' ? '赠金 ' : '';
    if (q.stepPlan) return amount + ' · Step Plan ' + quotaPercent(q.stepPlan.remaining);
    if (q.pass) return amount + ' · Pass ' + money(q.pass.remaining, 'USD', true);
    return prefix + amount;
  }
  if (q.kind === "points") return `${(q.value ?? 0).toLocaleString()} 分`;
  return "";
}

const CTX_RING_R = 5.6;
const CTX_RING_C = 2 * Math.PI * CTX_RING_R;

export function createQuotaUI({ $, S, esc, fmtTokens, loadQuota }) {
  function renderQuotaChip() {
    const el = $("#ctxQuota");
    const textEl = $("#ctxQuotaText");
    if (!el || !textEl) return;
    const provider = S.state?.model?.provider || null;
    const providerName = PROVIDER_NAMES[provider] || provider || "";
    const providerPrefix = providerName ? `${providerName} · ` : "";
    let q = S.quota.provider === provider ? S.quota.data : null;
    // M4 and DeepSeek Flash only use the weekly pool. Keep the full
    // account snapshot so switching models doesn't require another fetch.
    if ((provider === 'minimax' || provider === 'minimax-cn') && q?.windows?.length &&
        /^(?:MiniMax-M4|DeepSeek-Flash|DeepSeek-V4\.1-Flash)$/i.test(S.state.model.id)) {
      q = { ...q, windows: q.windows.filter(w => w.label === '7d') };
    }
    el.classList.remove("low", "kind-plain");
    delete el.dataset.empty;
    delete el.dataset.windows;
    el.dataset.portal = "";
    el.style.cursor = "pointer";
    if (q?.authExpired) {
      el.classList.add("low", "kind-plain");
      textEl.textContent = "账户过期";
      el.title = `${providerPrefix}账户登录信息已失效，请在设置中重新登录`;
      return;
    }
    if (q?.kind === "points" && !q.error) {
      el.classList.add("kind-plain");
      textEl.innerHTML = `<span class="stat-item"><span class="stat-k">${esc(q.label)}</span> <span class="stat-v">${esc((q.value ?? 0).toLocaleString())}</span></span>`;
      el.title = `${providerPrefix}${q.label}余额 ${(q.value ?? 0).toLocaleString()}（每步操作后刷新）`;
      return;
    }
    if (q?.kind === "balance" && !q.error) {
      el.classList.add("kind-plain");
      const prefix = q.label === 'Key 额度' ? 'Key ' : q.label === '赠金' ? '赠金 ' : '';
      textEl.innerHTML = `<span class="stat-v">${esc(prefix + money(q.value, q.currency))}</span>` +
        (q.pass ? `<span class="stat-item stat-reset">· Pass ${esc(money(q.pass.remaining, 'USD'))}</span>` : '');
      el.title = providerPrefix + quotaDetails(q) + '（每步操作后刷新）';
      return;
    }
    if (q?.kind === "windows" && Array.isArray(q.windows) && q.windows.length) {
      // A depleted add-on or code completion allowance need not block chat.
      const chat = q.windows.filter(w => !(provider === "kimi-coding" && w.label === "加量包")
        && !(provider === "github-copilot" && w.label === "代码补全"));
      const tight = (chat.length ? chat : q.windows).reduce((a, b) => (b.remaining < a.remaining ? b : a));
      el.dataset.windows = q.windows.length > 2 ? "many" : "few";
      const parts = q.windows.map((w) => {
        const pct = quotaPercent(w.remaining);
        return {
          html: `<span class="stat-item${w === tight ? " primary" : ""}"><span class="stat-k">${esc(w.label)}</span> <span class="stat-v">${esc(pct)}</span></span>`,
        };
      });
      const hasReset = provider === "openai-codex";
      const resetValid = Number.isSafeInteger(q.resetCredits) && q.resetCredits >= 0;
      const resetHtml = hasReset
        ? `<span class="stat-item stat-reset"><span class="stat-k">重置</span> ${resetValid ? `<span class="stat-v">${q.resetCredits}</span>` : `<span class="stat-m">—</span>`}</span>`
        : "";
      const resetTip = hasReset ? `重置卡 ${resetValid ? `${q.resetCredits} 次` : "—"}` : "";
      textEl.innerHTML = '<span class="stat-k">剩余</span>' +
        [...parts.map((p) => p.html), ...(resetHtml ? [resetHtml] : [])].join(`<span class="stat-sep" aria-hidden="true">·</span>`);
      el.classList.toggle("low", tight.remaining < 0.15);
      const source = provider === "google-ai-ultra" ? "符合条件的应用与模型共享月度额度"
        : provider === "anthropic" ? "来自最近一次对话响应"
        : provider === "github-copilot" ? "账户数据可能有延迟" : "每步操作后刷新";
      el.title = `${providerPrefix}订阅额度 · ${quotaDetails(q)}（${source}）`;
      if (resetTip) el.title += ` · ${resetTip}${q.resetCredits == null ? "（暂未获取）" : "（剩余可用次数）"}`;
      return;
    }
    const portal = usageLink(provider) || "";
    el.classList.add("kind-plain");
    if (provider === "google") {
      textEl.textContent = "项目限额";
      el.title = "Gemini 按项目计算限额，点击用量明细中的 AI Studio 查看";
      return;
    }
    if (provider === "google-ai-ultra" && !q?.error) {
      textEl.textContent = "月度额度 —";
      el.title = "Google AI Ultra 订阅额度需要星环获批的应用授权，点击查看本地用量";
      return;
    }
    if (provider === "anthropic" && !q?.error) {
      textEl.textContent = "额度 —";
      el.title = "Claude 订阅额度仅在对话响应包含用量时显示";
      return;
    }
    if (provider === "github-copilot" && q?.kind === "context") {
      textEl.textContent = "额度 —";
      el.title = "GitHub Copilot 未提供可计算的个人额度";
      return;
    }
    textEl.textContent = q?.error ? "额度 —" : "—";
    if (!q?.error) el.dataset.empty = "";
    el.title = q?.error
      ? `${providerPrefix}额度接口暂不可用${provider === 'huggingface' ? '，请检查 Billing 读取权限' : ''}`
      : portal
        ? `${providerPrefix}可在用量明细中打开平台查看`
        : `${providerPrefix}点击查看本地用量`;
    el.dataset.portal = portal;
  }

  function renderStats(u = {}) {
    const st = S.state || {};
    const ctx = st.contextTokens || 0;
    const win = st.model?.contextWindow || 0;
    renderQuotaChip();
    if (st.model?.provider && S.quota.provider !== st.model.provider) loadQuota(st.model.provider, true);
    const allZero = !u.input && !u.output && !u.cacheRead && !u.cacheWrite && !u.cost;
    if (allZero) {
      $("#chatStats").innerHTML = `<span class="chat-stats-empty" title="当前会话暂无上下文统计">— tokens</span>`;
      return;
    }
    const pct = win ? (ctx / win) * 100 : null;
    const est = st.contextEstimated ? "约 " : "";
    const ctxLabel = pct != null ? `${est}${pct.toFixed(1)}%` : `${est}${fmtTokens(ctx)}`;
    const ctxDetail = pct != null ? `${est}${fmtTokens(ctx)} / ${fmtTokens(win)} (${pct.toFixed(1)}%)` : `${est}${fmtTokens(ctx)}`;
    const promptAll = (u.input || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0);
    const ch = promptAll > 0 ? ((u.cacheRead || 0) / promptAll * 100).toFixed(1) + "%" : "";
    const tip = `上下文：${ctxDetail}${ch ? ` · 缓存命中 ${ch}` : ""}\n累计输入：${fmtTokens(u.input)} · 输出：${fmtTokens(u.output)} · 缓存读取：${fmtTokens(u.cacheRead)}`;
    const levelClass = pct != null && pct >= 92 ? " is-crit" : pct != null && pct >= 80 ? " is-warn" : "";
    let ctxHtml;
    if (pct != null) {
      const clamped = Math.max(0, Math.min(100, pct));
      const shown = clamped > 0 ? Math.max(clamped, 3) : 0;
      const offset = CTX_RING_C * (1 - shown / 100);
      ctxHtml =
        `<span class="ctx-stat${levelClass}" title="${esc(tip)}">` +
        `<svg class="ctx-ring" viewBox="0 0 16 16" aria-hidden="true">` +
        `<circle class="ctx-ring-track" cx="8" cy="8" r="${CTX_RING_R}"/>` +
        `<circle class="ctx-ring-fill" cx="8" cy="8" r="${CTX_RING_R}" stroke-dasharray="${CTX_RING_C.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"/>` +
        `</svg>` +
        `<span class="stat-v">${esc(ctxLabel)}</span>` +
        `</span>`;
    } else {
      ctxHtml = `<span class="ctx-stat${levelClass}" title="${esc(tip)}"><span class="stat-k">上下文</span> <span class="stat-v">${esc(ctxLabel)}</span></span>`;
    }
    const chHtml = ch ? `<span class="ch-stat" title="${esc(tip)}"><span class="stat-k">缓存</span> <span class="stat-v">${esc(ch)}</span></span>` : "";
    $("#chatStats").innerHTML = chHtml ? `${chHtml}<span class="stat-sep" aria-hidden="true">·</span>${ctxHtml}` : ctxHtml;
  }

  return { renderQuotaChip, renderStats };
}
