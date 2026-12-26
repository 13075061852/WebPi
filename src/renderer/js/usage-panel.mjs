/// <reference path="./panel-bridge.d.ts" />
import { quotaPercent, openGeminiLimits } from './quota-ui.mjs';
import { usageLink } from './provider-portals.mjs';
/* ============================================================
   Pi Halo — 用量统计面板与明细弹窗
   ============================================================ */

export function fmtCost(n) {
  if (!n) return "$0";
  if (n >= 100) return "$" + n.toFixed(0);
  if (n >= 1) return "$" + n.toFixed(2);
  return "$" + n.toFixed(4);
}

export function fmtUsageCost(usage) {
  const priced = fmtCost(usage?.cost || 0);
  if (!usage?.unpriced) return priced;
  return usage.cost > 0 ? `${priced} · 部分未定价` : '价格未提供';
}

export function createUsagePanel({ $, S, esc, fmtTokens, toast, openModal, initVideoHistory, api = window.halo }) {
  let videoUsage = null;
  let usageDetailRequest = 0;
  let usageRequest = 0;

  async function openVideoUsage() {
    videoUsage ||= initVideoHistory({ body: $('#videoUsageBody'), api, open: () => openModal('videoUsageModal') });
    await videoUsage.open();
  }

  function closeVideoUsage() {
    videoUsage?.close();
  }

  async function openUsageDetails() {
    openModal("usageDetailModal");
    const seq = ++usageDetailRequest;
    const body = $("#usageDetailBody");
    body.innerHTML = '<div class="model-empty">正在统计本地会话…</div>';
    const result = await api.usageSummary(36500).catch(() => null);
    if (seq !== usageDetailRequest) return;
    if (!result?.ok) { body.innerHTML = '<div class="model-empty">统计失败，请点击刷新重试</div>'; return; }
    const d = result.data, today = d.today || {}, rows = d.sessionDetails || [];
    body.innerHTML = '<div class="usage-summary-heading"><b>今日用量</b><span>' + esc(today.date || '') + '</span></div><div class="usage-cards">' +
      '<div class="usage-card"><small>Token</small><b>' + fmtTokens(today.totalTokens || 0) + '</b></div>' +
      '<div class="usage-card" title="按当前模型单价估算；订阅模型显示等效价格，并非实际扣款"><small>预估费用 · USD</small><b>' + fmtUsageCost(today) + '</b></div></div>' +
      '<div class="usage-history-heading"><b>历史记录 <span>' + rows.length + '</span></b><span>累计预估 <strong>' + fmtUsageCost(d.totals) + '</strong></span></div><div id="usageSessionRows"></div>';
    const list = $("#usageSessionRows");
    const ultra = S.state?.model?.provider === 'google-ai-ultra' && S.quota?.provider === 'google-ai-ultra'
      ? S.quota.data : null;
    if (ultra?.windows?.length) {
      const summary = document.createElement('section');
      summary.className = 'ultra-usage';
      const heading = document.createElement('b');
      heading.textContent = 'Google AI Ultra · 月度剩余 ' + quotaPercent(ultra.windows[0].remaining);
      summary.append(heading);
      const reset = ultra.windows[0].resetAt;
      if (reset) {
        const date = document.createElement('span');
        date.textContent = new Date(reset * 1000).toLocaleDateString() + ' 重置';
        summary.append(date);
      }
      if (ultra.modelUsages?.length) {
        const shares = document.createElement('div');
        shares.textContent = '已用额度构成 · ' + ultra.modelUsages.map(item =>
          item.modelId + ' ' + item.usedPercentage + '%').join('　');
        summary.append(shares);
      }
      body.prepend(summary);
    }
    const provider = S.state?.model?.provider;
    const portal = usageLink(provider);
    if (provider === 'google' || portal) {
      const limits = document.createElement('button');
      limits.className = 'mini-btn';
      limits.textContent = portal ? '官网查看用量 ↗' : 'AI Studio 查看项目限额 ↗';
      limits.addEventListener('click', async () => {
        if (!portal) return openGeminiLimits(api, toast);
        const result = await api.openExternal(portal).catch(() => null);
        if (!result?.ok) toast('无法打开官网，请检查默认浏览器', 'err');
      });
      body.querySelector('.usage-summary-heading').append(limits);
    }
    if (!rows.length) list.textContent = "暂无用量记录";
    for (const r of rows) {
      const row = document.createElement("div");
      row.className = "usage-session-row";
      row.innerHTML = '<div><b></b><small></small></div><div class="usage-session-numbers"><strong>' + fmtUsageCost(r) + '</strong><small>' + fmtTokens(r.totalTokens || 0) + ' Token</small></div>';
      $("b", row).textContent = r.name;
      $("b", row).title = r.name;
      $("small", row).textContent = (r.cwd.split(/[\\/]/).pop() || "未知项目") + " · " + new Date(r.modified).toLocaleDateString();
      row.title = "输入 " + r.input + " · 输出 " + r.output + " · 缓存 " + (r.cacheRead + r.cacheWrite);
      list.appendChild(row);
    }
  }

  function renderUsage(d) {
    const box = $("#usageContent");
    if (!box) return;
    const t = d.totals || {};
    const range = S.usageDays;

    const dayMap = new Map((d.daily || []).map((x) => [x.date, x]));
    const days = [];
    // The main process groups usage by local calendar day, including DST changes.
    const today = new Date(Date.now());
    for (let i = range - 1; i >= 0; i--) {
      const dt = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
      const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
      days.push({ key, label: `${dt.getMonth() + 1}/${dt.getDate()}`, ...(dayMap.get(key) || { calls: 0, tokens: 0, cost: 0, totalTokens: 0 }) });
    }
    const maxDay = Math.max(...days.map((x) => x.totalTokens || 0), 1);
    const chart = days.map((x) => {
      const label = `${x.label} · ${fmtTokens(x.totalTokens)} Token · ${fmtUsageCost(x)} · ${x.calls} 次`;
      return `<div class="usage-day" tabindex="0" aria-label="${esc(label)}" data-tip="${esc(label)}"><i style="height:${(x.totalTokens / maxDay) * 100}%" class="${x.totalTokens ? "" : "zero"}"></i></div>`;
    }).join("");
    const parts = [["输入", t.input, "input"], ["输出", t.output, "output"], ["缓存读取", t.cacheRead, "read"], ["缓存写入", t.cacheWrite, "write"]];
    const partTotal = parts.reduce((sum, [, value]) => sum + (value || 0), 0);
    const composition = parts.map(([label, value, type]) => `<div class="usage-token-part"><span><i class="usage-swatch ${type}"></i>${label}</span><b>${fmtTokens(value)}</b></div>`).join("");
    const compositionBar = parts.map(([label, value, type]) => `<i class="${type}" style="width:${partTotal ? (value || 0) / partTotal * 100 : 0}%" title="${label} ${fmtTokens(value)}"></i>`).join("");

    const models = [...(d.models || [])].sort((a, b) => (b.totalTokens || 0) - (a.totalTokens || 0));
    const modelTotal = models.reduce((sum, m) => sum + (m.totalTokens || 0), 0);
    const modelRows = models.map((m) => {
      const share = modelTotal ? (m.totalTokens || 0) / modelTotal * 100 : 0;
      return `<tr><td><b title="${esc(m.key)}">${esc(m.key.split("/").slice(1).join("/") || m.key)}</b><small>${esc(m.key.split("/")[0])}</small></td>
        <td>${(m.calls || 0).toLocaleString()}</td><td title="输入 ${fmtTokens(m.input)} · 输出 ${fmtTokens(m.output)} · 缓存 ${fmtTokens((m.cacheRead || 0) + (m.cacheWrite || 0))}">${fmtTokens(m.totalTokens)}</td>
        <td><span class="usage-share">${share.toFixed(1)}%<i><em style="width:${share}%"></em></i></span></td><td>${fmtUsageCost(m)}</td></tr>`;
    }).join("");

    const projRows = (d.projects || []).map((p) => {
      const name = p.cwd.split(/[\\/]/).filter(Boolean).pop() || p.cwd;
      return `<div class="usage-project"><span title="${esc(p.cwd)}">${esc(name)}</span>
        <b>${fmtTokens(p.totalTokens)} <small>Token</small></b><b>${fmtUsageCost(p)}</b></div>`;
    }).join("");

    box.innerHTML = `
      <div class="usage-overview">
        <div class="usage-metric" title="按当前模型单价估算；订阅模型显示等效价格，并非实际扣款"><span>预估费用 <small>USD</small></span><b>${fmtUsageCost(t)}</b></div>
        <div class="usage-metric"><span>总 Token</span><b>${fmtTokens(t.totalTokens)}</b></div>
        <div class="usage-metric"><span>调用次数</span><b>${(t.calls || 0).toLocaleString()}</b></div>
        <div class="usage-metric"><span>会话数</span><b>${(d.sessions || 0).toLocaleString()}</b></div>
      </div>
      <section class="usage-section">
        <div class="usage-section-head"><h4>用量趋势</h4><span>每日 Token · 近 ${range} 天</span></div>
        <div class="usage-plot"><div class="usage-scale"><span>${fmtTokens(maxDay === 1 ? 0 : maxDay)}</span><span>${fmtTokens(maxDay === 1 ? 0 : maxDay / 2)}</span><span>0</span></div><div class="usage-bars">${chart}</div></div>
        <div class="usage-dates"><span>${days[0]?.label || ""}</span><span>${days[Math.floor(range / 2)]?.label || ""}</span><span>${days[range - 1]?.label || ""}</span></div>
        ${t.totalTokens ? "" : '<p class="usage-empty-note">此时间范围暂无用量记录</p>'}
        <div class="usage-composition"><div class="usage-composition-bar">${compositionBar}</div><div class="usage-token-parts">${composition}</div></div>
      </section>
      <section class="usage-section usage-models">
        <div class="usage-section-head"><h4>模型用量 <small>${models.length}</small></h4><span>按 Token 排序</span></div>
        ${modelRows ? `<div class="usage-table-scroll"><table class="usage-table"><thead><tr><th>模型</th><th>调用</th><th>Token</th><th>占比</th><th>预估费用</th></tr></thead><tbody>${modelRows}</tbody></table></div>` : '<p class="usage-empty-note">此时间范围暂无模型调用</p>'}
      </section>
      ${projRows ? `<section class="usage-section"><div class="usage-section-head"><h4>项目分布</h4><span>${d.projects.length} 个项目</span></div>${projRows}</section>` : ""}
      `;
  }

  async function loadUsage(force = false) {
    const box = $("#usageContent");
    if (!box) return;
    const request = ++usageRequest, days = S.usageDays;
    const cached = S.usageCache.has(days);
    box.classList.remove("refreshing");
    if (cached && !force) { renderUsage(S.usageCache.get(days)); return; }
    if (!cached) {
      box.innerHTML = `<div class="set-soon">正在扫描会话记录…</div>`;
    } else {
      box.classList.add("refreshing");
    }
    const r = await api.usageSummary(days).catch(() => null);
    if (request !== usageRequest || days !== S.usageDays) return;
    box.classList.remove("refreshing");
    if (!r?.ok) {
      if (cached) { toast(`用量刷新失败：${r?.error || "未知错误"}`, "err"); renderUsage(S.usageCache.get(days)); }
      else box.innerHTML = `<div class="set-soon">统计失败：${esc(r?.error || "未知错误")}</div>`;
      return;
    }
    S.usageCache.set(days, r.data);
    renderUsage(r.data);
  }

  return { openVideoUsage, closeVideoUsage, openUsageDetails, loadUsage, renderUsage };
}
