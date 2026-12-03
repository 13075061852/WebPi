/* ============================================================
   Pi Halo — 模型剩余额度与聊天顶部统计渲染
   ============================================================ */

const PROVIDER_NAMES = Object.freeze({
  deepseek: "DeepSeek",
  openai: "OpenAI",
  "openai-codex": "OpenAI Codex",
  anthropic: "Anthropic",
  google: "Google",
  openrouter: "OpenRouter",
  moonshot: "Moonshot",
  minimax: "MiniMax",
  "minimax-cn": "MiniMax",
  longcat: "LongCat",
  stepfun: "StepFun",
  zai: "Z.AI",
  "zai-coding-cn": "智谱",
});

const PROVIDER_PORTALS = Object.freeze({
  longcat: "https://longcat.chat/platform/usage?tab=token",
});

/** 账户芯片上的额度摘要：订阅制“5h 82% · 7d 41%”、余额制“$12.34”、积分制“1,234 分”；无接口返回空 */
export function formatQuotaShort(q) {
  if (q?.authExpired) return "账户过期";
  if (!q || q.kind === "context") return "";
  if (q.error) return "额度 —";
  if (q.kind === "windows" && Array.isArray(q.windows) && q.windows.length)
    return q.windows.map((w) => `${w.label} ${(w.remaining * 100).toFixed(0)}%`).join(" · ");
  if (q.kind === "balance") {
    const sym = q.currency === "CNY" ? "¥" : q.currency === "USD" ? "$" : "";
    return `${sym}${(q.value ?? 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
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
    const q = S.quota.provider === provider ? S.quota.data : null;
    el.classList.remove("low", "kind-plain");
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
      el.title = `${providerPrefix}${q.label}余额（每步操作后刷新）`;
      return;
    }
    if (q?.kind === "balance" && !q.error) {
      el.classList.add("kind-plain");
      const sym = q.currency === "CNY" ? "¥" : q.currency === "USD" ? "$" : "";
      const amount = (q.value ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      textEl.innerHTML = `<span class="stat-v">${esc(sym + amount)}</span>`;
      el.title = `${providerPrefix}${q.label}（每步操作后刷新）${q.voucher > 0 ? ` · 代金券 ${sym}${q.voucher.toLocaleString()}` : ""}`;
      return;
    }
    if (q?.kind === "windows" && Array.isArray(q.windows) && q.windows.length) {
      const parts = q.windows.map((w) => {
        const pct = `${(w.remaining * 100).toFixed(0)}%`;
        const reset = w.resetAt ? new Date(w.resetAt * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
        return {
          html: `<span class="stat-item"><span class="stat-k">${esc(w.label)}</span> <span class="stat-v">${esc(pct)}</span></span>`,
          remaining: w.remaining,
          title: `${w.label}窗 剩 ${(w.remaining * 100).toFixed(1)}%${reset ? ` · ${reset} 重置` : ""}`,
        };
      });
      const tight = parts.reduce((a, b) => (b.remaining < a.remaining ? b : a));
      const hasReset = provider === "openai-codex";
      const resetValid = Number.isSafeInteger(q.resetCredits) && q.resetCredits >= 0;
      const resetHtml = hasReset
        ? `<span class="stat-item"><span class="stat-k">重置卡</span> ${resetValid ? `<span class="stat-v">${q.resetCredits}<span class="stat-u">次</span></span>` : `<span class="stat-m">—</span>`}</span>`
        : "";
      const resetTip = hasReset ? `重置卡 ${resetValid ? `${q.resetCredits} 次` : "—"}` : "";
      textEl.innerHTML = [...parts.map((p) => p.html), ...(resetHtml ? [resetHtml] : [])].join(`<span class="stat-sep" aria-hidden="true">·</span>`);
      el.classList.toggle("low", tight.remaining < 0.15);
      el.title = `${providerPrefix}订阅额度 · ${parts.map((p) => p.title).join("，")}（每步操作后刷新）`;
      if (resetTip) el.title += ` · ${resetTip}${q.resetCredits == null ? "（暂未获取）" : "（剩余可用次数）"}`;
      return;
    }
    const portal = PROVIDER_PORTALS[provider] || "";
    el.classList.add("kind-plain");
    textEl.textContent = q?.error ? "额度 —" : "—";
    el.title = q?.error
      ? `${providerPrefix}额度接口暂不可用`
      : portal
        ? `${providerPrefix}Token 资源包制（网页登录态鉴权，本地无法读取）· 点击打开官网用量页`
        : `${providerPrefix}暂无额度接口`;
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
