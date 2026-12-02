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

export function createQuotaUI({ $, S, esc, fmtTokens, loadQuota }) {
  function renderQuotaChip() {
    const el = $("#ctxQuota");
    if (!el) return;
    const provider = S.state?.model?.provider || null;
    $("#ctxQuotaProvider").textContent = PROVIDER_NAMES[provider] || provider || "—";
    const q = S.quota.provider === provider ? S.quota.data : null;
    el.classList.remove("low", "kind-plain");
    el.dataset.portal = "";
    el.style.cursor = "default";
    if (q?.authExpired) {
      el.classList.add("low", "kind-plain");
      $("#ctxQuotaBar").style.width = "0%";
      $("#ctxQuotaText").textContent = "账户过期";
      el.title = "账户登录信息已失效，请在设置中重新登录";
      return;
    }
    if (q?.kind === "points" && !q.error) {
      el.classList.add("kind-plain");
      $("#ctxQuotaBar").style.width = "100%";
      $("#ctxQuotaText").textContent = `${q.label} ${(q.value ?? 0).toLocaleString()}`;
      el.title = `${q.label}余额（每步操作后刷新）`;
      return;
    }
    if (q?.kind === "balance" && !q.error) {
      el.classList.add("kind-plain");
      const sym = q.currency === "CNY" ? "¥" : q.currency === "USD" ? "$" : "";
      $("#ctxQuotaBar").style.width = "100%";
      $("#ctxQuotaText").textContent = `${sym}${(q.value ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      el.title = `${q.label}（每步操作后刷新）${q.voucher > 0 ? ` · 代金券 ${sym}${q.voucher.toLocaleString()}` : ""}`;
      return;
    }
    if (q?.kind === "windows" && Array.isArray(q.windows) && q.windows.length) {
      const parts = q.windows.map((w) => {
        const reset = w.resetAt ? new Date(w.resetAt * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
        return { text: `${w.label} ${(w.remaining * 100).toFixed(0)}%`, remaining: w.remaining, title: `${w.label}窗 剩 ${(w.remaining * 100).toFixed(1)}%${reset ? ` · ${reset} 重置` : ""}` };
      });
      const tight = parts.reduce((a, b) => (b.remaining < a.remaining ? b : a));
      $("#ctxQuotaBar").style.width = (tight.remaining * 100).toFixed(1) + "%";
      const resetLabel = provider === "openai-codex"
        ? `重置卡 ${Number.isSafeInteger(q.resetCredits) && q.resetCredits >= 0 ? `${q.resetCredits} 次` : "—"}`
        : "";
      $("#ctxQuotaText").textContent = [...parts.map((p) => p.text), ...(resetLabel ? [resetLabel] : [])].join(" · ");
      el.classList.toggle("low", tight.remaining < 0.15);
      el.title = `订阅额度 · ${parts.map((p) => p.title).join("，")}（每步操作后刷新）`;
      if (resetLabel) el.title += ` · ${resetLabel}${q.resetCredits == null ? "（暂未获取）" : "（剩余可用次数）"}`;
      return;
    }
    const portal = PROVIDER_PORTALS[provider] || "";
    el.classList.add("kind-plain");
    $("#ctxQuotaBar").style.width = "0%";
    $("#ctxQuotaText").textContent = q?.error ? "额度 —" : "—";
    el.title = q?.error
      ? "该模型的额度接口暂不可用"
      : portal
        ? "该模型为 Token 资源包制（网页登录态鉴权，本地无法读取）· 点击打开官网用量页"
        : "该模型暂无额度接口";
    el.dataset.portal = portal;
    el.style.cursor = "pointer";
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
    $("#chatStats").innerHTML =
      `<span class="ctx-stat${levelClass}" title="${esc(tip)}">上下文 ${esc(ctxLabel)}</span>` +
      (ch ? `<span class="ch-stat" title="${esc(tip)}">缓存 ${esc(ch)}</span>` : "");
  }

  return { renderQuotaChip, renderStats };
}
