/// <reference path="./panel-bridge.d.ts" />
import { createUsageAccounts } from './usage-accounts.mjs';
/* ============================================================
   Pi Halo — 用量统计面板与明细弹窗
   ============================================================ */

const localDay = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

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

export function createUsagePanel({ $, S, esc, fmtTokens, toast, openModal, initVideoHistory,
  switchAccount, manageAccounts, loadQuota, api = window.halo }) {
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

  let accounts, summary, range = 'all';
  let pendingSummary, matches = [], rendered = 0;
  const batchSize = 24;
  const rowFiles = new WeakMap();

  function appendSessions(limit = batchSize, expanded = new Set()) {
    const list = $('#usageSessionRows');
    const fragment = document.createDocumentFragment();
    const end = Math.min(rendered + limit, matches.length);
    while (rendered < end) {
      const { session, usage, project, name } = matches[rendered++];
      const date = new Date(session.modified).toLocaleDateString('zh-CN');
      const row = document.createElement('details');
      rowFiles.set(row, session.file);
      row.className = 'usage-session-row';
      row.innerHTML = `<summary tabindex="0">
        <span class="usage-session-title"><b>${esc(name)}</b><small>${esc(project)} · ${esc(date)}</small></span>
        <span>${esc(fmtTokens(usage.totalTokens || 0))}</span>
        <span>${fmtUsageCost(usage)}</span>
        <svg class="ic chev" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg>
      </summary>`;
      // Long titles and per-call details are available without hovering.
      row.addEventListener('toggle', () => {
        if (!row.open || row.childElementCount > 1) return;
        const detail = document.createElement('div');
        detail.className = 'usage-breakdown';
        const fields = [['输入', usage.input], ['输出', usage.output], ['缓存读取', usage.cacheRead],
          ['缓存写入', usage.cacheWrite], ['调用次数', usage.calls]];
        detail.innerHTML = `<p>${esc(name)}</p>` + fields.map(([label, value]) =>
          `<span>${label} <b>${esc((value || 0).toLocaleString())}</b></span>`).join('');
        row.append(detail);
      });
      if (expanded.has(session.file)) row.open = true;
      fragment.append(row);
    }
    list.append(fragment);
  }

  function renderSessions(preserve = false) {
    for (const button of $('#usageDetailModal').querySelectorAll('[data-usage-range]')) {
      button.setAttribute('aria-pressed', String(button.getAttribute('data-usage-range') === range));
    }
    if (!summary) return;
    const list = $('#usageSessionRows'), today = range === 'today';
    const query = $('#usageSearch').value.trim().toLocaleLowerCase();
    const scroll = preserve ? list.scrollTop : 0;
    const expanded = new Set(preserve ? [...list.querySelectorAll('details[open]')].map(row => rowFiles.get(row)) : []);
    const limit = preserve ? Math.max(rendered, batchSize) : batchSize;
    let cost = 0, unpriced = 0;
    matches = [];
    rendered = 0;
    // Search and totals cover all sessions, but only mount rows as needed.
    for (const session of summary.sessionDetails || []) {
      const usage = today ? session.today : session;
      if (!usage?.calls && today) continue;
      const project = session.cwd?.split(/[\\/]/).filter(Boolean).pop() || '未知项目';
      const name = session.name || '未命名会话';
      if (query && ![name, project].some(text => text.toLocaleLowerCase().includes(query))) continue;
      cost += usage.cost || 0;
      unpriced += usage.unpriced || 0;
      matches.push({ session, usage, project, name });
    }
    list.replaceChildren();
    if (matches.length) appendSessions(limit, expanded);
    else {
      const empty = document.createElement('div');
      empty.className = 'usage-no-results';
      empty.textContent = query ? '没有匹配的会话或项目' : today ? '今天暂无用量记录' : '暂无用量记录';
      list.append(empty);
    }
    list.scrollTop = scroll;
    $('#usageCount').textContent = matches.length;
    const totals = query ? { cost, unpriced } : today ? summary.today : summary.totals;
    $('#usageTotal').textContent = (query ? '筛选合计 ' : today ? '今日预估 ' : '累计预估 ') + fmtUsageCost(totals);
  }

  function renderMetrics(t) {
    $('#usageDate').textContent = t?.date || localDay(new Date());
    $('#usageMetrics').innerHTML = `
      <div><span>Token</span><b>${t ? esc(fmtTokens(t.totalTokens || 0)) : '—'}</b></div>
      <div><span>模型调用</span><b>${t ? esc((t.calls || 0).toLocaleString()) : '—'}<small> 次</small></b></div>
      <div><span>预估费用 · USD</span><b>${!t ? '—' : t.unpriced && !t.cost ? '价格未提供' : fmtCost(t.cost)}</b>${t?.cost && t.unpriced ? '<small>部分未定价</small>' : ''}</div>`;
  }

  function requestSummary() {
    // A fast close/reopen should share the in-flight disk scan.
    pendingSummary ||= api.usageSummary(36500).catch(() => null).finally(() => { pendingSummary = null; });
    return pendingSummary;
  }

  async function readSummary(seq) {
    const loading = $('#usageLoading');
    if (!summary) {
      renderMetrics(null);
      matches = [];
      rendered = 0;
      $('#usageCount').textContent = '';
      $('#usageTotal').textContent = '';
      $('#usageSessionRows').replaceChildren();
      $('#usageSessionRows').hidden = true;
      loading.hidden = false;
      loading.textContent = '正在统计本机会话…';
    }
    let result = await requestSummary();
    if (seq !== usageDetailRequest) return;
    // A scan started just before midnight can finish after the date changes.
    if (result?.ok && result.data.today.date !== localDay(new Date())) {
      result = await requestSummary();
      if (seq !== usageDetailRequest) return;
    }
    if (!result?.ok || result.data.today.date !== localDay(new Date())) {
      if (summary) toast('统计刷新失败，已保留上次结果', 'err');
      else loading.textContent = '本机用量统计失败，请点击刷新重试';
      return;
    }
    const previous = summary;
    if (previous && JSON.stringify(previous.sessionDetails) === JSON.stringify(result.data.sessionDetails) &&
        previous.today.date === result.data.today.date) return;
    summary = result.data;
    renderMetrics(summary.today);
    loading.hidden = true;
    $('#usageSessionRows').hidden = false;
    renderSessions(!!previous);
  }

  async function refreshUsageDetails(force = true) {
    const refresh = $('#refreshUsageDetail');
    if (force && refresh.disabled) return;
    const seq = ++usageDetailRequest;
    refresh.disabled = force;
    refresh.setAttribute('aria-busy', 'true');
    try { await Promise.all([accounts.open(force), readSummary(seq)]); }
    finally {
      if (seq === usageDetailRequest) {
        refresh.disabled = false;
        refresh.removeAttribute('aria-busy');
      }
    }
  }

  function openUsageDetails() {
    if (!accounts) {
      accounts = createUsageAccounts({ $, S, api, esc, toast, switchAccount, manageAccounts, loadQuota });
      $('#usageSearch').addEventListener('input', () => renderSessions());
      const list = $('#usageSessionRows');
      list.addEventListener('scroll', () => {
        if (rendered < matches.length && list.scrollHeight - list.scrollTop - list.clientHeight < 400) appendSessions();
      }, { passive: true });
      for (const button of $('#usageDetailModal').querySelectorAll('[data-usage-range]')) {
        button.addEventListener('click', () => {
          range = button.getAttribute('data-usage-range');
          renderSessions();
        });
      }
    }
    // Only reuse today's machine-wide snapshot. The active account and its
    // quota are revalidated independently every time the dialog opens.
    if (summary?.today.date !== localDay(new Date())) summary = null;
    range = 'all';
    $('#usageSearch').value = '';
    renderSessions();
    openModal('usageDetailModal');
    return refreshUsageDetails(false);
  }

  function closeUsageDetails() {
    usageDetailRequest++;
    accounts?.close();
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
      const key = localDay(dt);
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

  return { openVideoUsage, closeVideoUsage, openUsageDetails, closeUsageDetails, refreshUsageDetails,
    syncUsageAccount: (recheck = false) => accounts?.sync(recheck), loadUsage, renderUsage };
}
