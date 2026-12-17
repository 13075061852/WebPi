/// <reference path="./panel-bridge.d.ts" />
import { openGeminiLimits } from './quota-ui.mjs';
/* ============================================================
   Pi Halo — auth / login modal & multi-account switching
   与 pi CLI 共享 ~/.pi/agent/auth.json
   ============================================================ */

export function createAuthModal({
  $, S, esc, relTime, formatQuotaShort, toast, openModal,
  quotaRefresh, renderQuotaChip, loadQuota, loadModels, applyState,
  confirmResetMs, api = window.halo,
}) {
  let authRows = [];
  let authFilter = "all"; // all | oauth | key
  const authPending = new Map(); // providerId -> pending api key
  const accQuotaInFlight = new Set();

  function setAuthFilter(filter) {
    authFilter = filter || "all";
  }

  async function openAuthModal() {
    authFilter = "all";
    document.querySelectorAll("#authFilters .af-chip").forEach((x) =>
      x.classList.toggle("active", x.getAttribute("data-af") === "all"));
    $("#authSearch").value = "";
    openModal("authModal");
    await renderAuthList();
  }

  async function renderAuthList() {
    const list = $("#authList");
    list.innerHTML = `<div class="model-empty">加载中…</div>`;
    try {
      authRows = (await api.authProviders())?.data || [];
    } catch (e) {
      list.innerHTML = `<div class="model-empty">加载失败：${esc(String(e?.message || e))}</div>`;
      return;
    }
    renderAuthRows();
    loadAccountQuotas();
  }

  function renderAuthRows() {
    const list = $("#authList");
    const f = ($("#authSearch").value || "").trim().toLowerCase();
    const rows = authRows
      .filter((p) => authFilter === "all" || (authFilter === "oauth" ? p.canOAuth : p.canApiKey))
      .filter((p) => !f || (p.name + p.id + (p.apiKeyName || '')).toLowerCase().includes(f));
    if (!rows.length) { list.innerHTML = `<div class="model-empty">没有匹配的供应商</div>`; return; }
    list.innerHTML = rows.map((p) => {
      const status = p.configured
        ? `<span class="chat-badge auth-ok">✓ 已登录</span>`
        : `<span class="chat-badge">未登录</span>`;
      const actions = [
        p.canOAuth ? `<button class="mini-btn" data-auth-oauth="${esc(p.id)}">${p.subscription ? "订阅登录" : "OAuth 登录"}</button>` : "",
        p.canApiKey ? `<button class="mini-btn" data-auth-key="${esc(p.id)}">API Key</button>` : "",
        p.id === 'google' && (p.configured || p.accounts?.length) ? '<button class="mini-btn" data-gemini-limits title="在 Google AI Studio 选择 API Key 所属的项目">查看项目限额 ↗</button>' : "",
        p.hasStored && !p.currentId ? `<button class="mini-btn" data-acc-capture="${esc(p.id)}" title="把当前登录身份保存为一个账户，之后可一键切回">存为账户</button>` : "",
        p.configured ? `<button class="mini-btn" data-auth-logout="${esc(p.id)}">登出</button>` : "",
      ].filter(Boolean).join("");
      const curId = p.currentId || p.activeId || null;
      const acctsHtml = (p.accounts || []).length ? `<div class="auth-accts" data-acc-strip="${esc(p.id)}">
        ${(p.accounts || []).map((a) => {
          const on = a.id === curId;
          const note = p.id === 'anthropic' && a.type === 'oauth' ? '随对话更新'
            : p.id === 'github-copilot' && a.type === 'oauth' && a.quotaChecked ? '未提供个人额度' : '';
          const summary = formatQuotaShort(a.quota);
          const qt = summary && a.quota?.windows?.length ? '剩余 ' + summary : summary || note;
          const tip = [on ? "当前使用中" : "点击切换使用该账户额度",
            qt, p.id === 'anthropic' && a.type === 'oauth' ? "仅在对话响应含额度时显示" : "",
            a.plan ? `订阅 ${a.plan}` : "", "双击重命名",
            a.savedAt ? `保存于 ${relTime(new Date(a.savedAt).toISOString())}` : ""].filter(Boolean).join(" · ");
          return `<span class="acc-chip${on ? " on" : ""}" data-acc-chip="${esc(p.id)}" data-acc-id="${esc(a.id)}" title="${esc(tip)}">
            <span class="acc-main"><i class="acc-dot"></i><span class="acc-label">${esc(a.label)}</span></span>
            ${qt ? `<span class="acc-quota">${esc(qt)}</span>` : ""}
            <button class="acc-x" data-acc-x="${esc(p.id)}" data-acc-id="${esc(a.id)}" title="删除该账户（不影响其他账户）">×</button>
          </span>`;
        }).join("")}
      </div>` : "";
      return `<div class="auth-row" data-auth-row="${esc(p.id)}">
        <div class="auth-provider-head">
          <div class="auth-name"><span>${esc(p.id === 'google' && p.name === 'Google' ? 'Google · Gemini API' : p.name)}</span>${status}</div>
          <div class="auth-actions">${actions}</div>
        </div>
        ${p.quotaNotice ? `<p class="auth-quota-note">${esc(p.quotaNotice)}</p>` : ""}
        ${acctsHtml}
        <div class="auth-progress" data-auth-progress="${esc(p.id)}" hidden></div>
        <div class="auth-keyrow" data-auth-keyrow="${esc(p.id)}" hidden>
          <input type="password" placeholder="粘贴 API Key…" data-auth-input="${esc(p.id)}" />
          <button class="mini-btn" data-auth-save="${esc(p.id)}">保存</button>
        </div>
      </div>`;
    }).join("");
  }

  function onAuthListClick(e) {
    if (e.target.closest("[data-gemini-limits]")) { void openGeminiLimits(api, toast); return; }
    const sel = e.target.closest("[data-auth-select]");
    if (sel) { api.authRespond(sel.dataset.authSelect); return; }
    const sub = e.target.closest("[data-auth-prompt-submit]");
    if (sub) {
      const inp = $("[data-auth-prompt-input]", sub.closest(".auth-progress"));
      api.authRespond(inp?.value.trim() || "");
      return;
    }
    if (e.target.closest("[data-auth-prompt-cancel]")) { api.authCancel(); return; }
    const accDel = e.target.closest("[data-acc-x]");
    if (accDel) { removeAccount(accDel.dataset.accX, accDel.dataset.accId, accDel); return; }
    const accChip = e.target.closest("[data-acc-chip]");
    if (accChip) { switchAccount(accChip.dataset.accChip, accChip.dataset.accId); return; }
    const accSave = e.target.closest("[data-acc-capture]");
    if (accSave) { captureAccount(accSave.dataset.accCapture); return; }
    const oauth = e.target.closest("[data-auth-oauth]");
    if (oauth) { startAuthLogin(oauth.dataset.authOauth, "oauth"); return; }
    const key = e.target.closest("[data-auth-key]");
    if (key) {
      const row = $(`[data-auth-keyrow="${CSS.escape(key.dataset.authKey)}"]`);
      if (row) { row.hidden = !row.hidden; if (!row.hidden) $("[data-auth-input]", row)?.focus(); }
      return;
    }
    const save = e.target.closest("[data-auth-save]");
    if (save) { saveApiKey(save.dataset.authSave); return; }
    const out = e.target.closest("[data-auth-logout]");
    if (out) doLogout(out.dataset.authLogout);
  }

  async function startAuthLogin(providerId, type) {
    const prog = $(`[data-auth-progress="${CSS.escape(providerId)}"]`);
    if (prog) { prog.hidden = false; prog.dataset.phase = "start"; prog.textContent = "正在启动登录流程…"; }
    const t0 = Date.now();
    const tick = setInterval(() => {
      const p2 = $(`[data-auth-progress="${CSS.escape(providerId)}"]`);
      if (!p2 || p2.hidden || p2.dataset.phase !== "start") { clearInterval(tick); return; }
      p2.textContent = `登录流程进行中… ${Math.floor((Date.now() - t0) / 1000)}s（若长时间无变化，请查看启动终端的 [auth] 日志）`;
    }, 1000);
    try {
      await api.authLogin(providerId, type);
    } catch {
      renderAuthRows();
      updateAuthSummary();
    } finally {
      clearInterval(tick);
    }
  }

  async function saveApiKey(providerId) {
    const inp = $(`[data-auth-input="${CSS.escape(providerId)}"]`);
    const value = inp?.value.trim() || "";
    if (!value) return toast("请先粘贴 API Key", "err");
    authPending.set(providerId, value);
    await api.authLogin(providerId, "api_key").catch(() => {});
    authPending.delete(providerId);
    await renderAuthList();
    updateAuthSummary();
  }

  async function doLogout(providerId) {
    try {
      const result = await api.authLogout(providerId);
      if (!result?.ok) throw Error(result?.error || '未知错误');
      toast("已登出", "ok");
    } catch (e) {
      toast(`登出失败：${e?.message || e}`, "err");
      return;
    }
    await renderAuthList();
    updateAuthSummary();
    await loadModels();
    await ensureModelAvailable();
  }

  async function switchAccount(providerId, accountId) {
    const strip = $(`[data-acc-strip="${CSS.escape(providerId)}"]`);
    if (strip?.classList.contains("busy")) return;
    strip?.classList.add("busy");
    quotaRefresh.invalidate();
    S.quota = { provider: providerId, data: null };
    renderQuotaChip();
    try {
      const r = await api.authAccountSwitch(providerId, accountId);
      if (r?.ok) {
        toast(`已切换账户：${r.data.label}`, "ok");
        if (r.data.quota) { S.quota = { provider: providerId, data: r.data.quota }; renderQuotaChip(); }
      } else {
        toast(`切换失败：${r?.error || "未知错误"}`, "err");
        loadQuota(providerId, true);
      }
    } catch (e) {
      toast(`切换失败：${e?.message || e}`, "err");
      loadQuota(providerId, true);
    }
    strip?.classList.remove("busy");
    await renderAuthList();
    updateAuthSummary();
    await loadModels();
    await ensureModelAvailable();
  }

  async function captureAccount(providerId) {
    const r = await api.authAccountCapture(providerId)
      .catch((e) => /** @type {const} */ ({ ok: false, error: e?.message || String(e) }));
    if (r?.ok) {
      toast(`已保存账户「${r.data.label}」`, "ok");
      await renderAuthList();
    } else {
      toast(`保存失败：${r?.error || "未知错误"}`, "err");
    }
  }

  function removeAccount(providerId, accountId, btn) {
    const chip = btn.closest(".acc-chip");
    if (!chip) return;
    if (!chip.dataset.confirm) {
      chip.dataset.confirm = "1";
      chip.classList.add("confirm-del");
      btn.textContent = "确认?";
      setTimeout(() => {
        if (chip.isConnected && chip.dataset.confirm) {
          delete chip.dataset.confirm;
          chip.classList.remove("confirm-del");
          btn.textContent = "×";
        }
      }, confirmResetMs);
      return;
    }
    api.authAccountRemove(providerId, accountId).then(async (r) => {
      if (r?.ok) { toast("已删除账户", "ok"); await renderAuthList(); }
      else toast(`删除失败：${r?.error || "未知错误"}`, "err");
    });
  }

  function beginAccountRename(chip) {
    if ($(".acc-input", chip)) return;
    const labelEl = $(".acc-label", chip);
    if (!labelEl) return;
    const old = labelEl.textContent;
    const input = document.createElement("input");
    input.className = "acc-input";
    input.value = old;
    labelEl.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const commit = async (save) => {
      if (done) return;
      done = true;
      const val = input.value.trim();
      if (save && val && val !== old) {
        const r = await api.authAccountRename(chip.dataset.accChip, chip.dataset.accId, val).catch(() => null);
        if (r?.ok) {
          const acc = (authRows.find((x) => x.id === chip.dataset.accChip)?.accounts || []).find((a) => a.id === chip.dataset.accId);
          if (acc) acc.label = val;
        }
      }
      renderAuthRows();
    };
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") { ev.preventDefault(); commit(true); }
      else if (ev.key === "Escape") { ev.stopPropagation(); commit(false); }
    });
    input.addEventListener("blur", () => commit(true));
  }

  function loadAccountQuotas() {
    for (const p of authRows) {
      if (!(p.accounts || []).length || accQuotaInFlight.has(p.id)) continue;
      accQuotaInFlight.add(p.id);
      api.authAccountQuotas(p.id)
        .then((r) => {
          if (!r?.ok || !Array.isArray(r.data)) return;
          const row = authRows.find((x) => x.id === p.id);
          if (!row) return;
          let changed = false;
          for (const q of r.data) {
            const acc = (row.accounts || []).find((a) => a.id === q.id);
            if (!acc) continue;
            if (p.id === 'github-copilot' && !acc.quotaChecked && !q.quota) changed = true;
            acc.quotaChecked = true;
            if (JSON.stringify(acc.quota) !== JSON.stringify(q.quota)) { acc.quota = q.quota; changed = true; }
          }
          if (changed) renderAuthRows();
        })
        .catch(() => {})
        .finally(() => accQuotaInFlight.delete(p.id));
    }
  }

  async function ensureModelAvailable() {
    const cur = S.state?.model;
    const ok = cur && S.models.some((m) => m.provider === cur.provider && m.id === cur.id);
    if (ok) return;
    if (!S.models.length) { toast("所有模型均已登出，请先在登录配置里登录账号", "err"); return; }
    const m = S.models[0];
    try {
      const r = await api.setModel(m.provider, m.id);
      if (!r?.ok) throw Error(r?.error || '未知错误');
      applyState(r.data);
      if (cur) toast(`当前模型已不可用，已自动切换到 ${m.name}`, "ok");
    } catch (e) {
      toast(`自动切换模型失败：${e?.message || e}`, "err");
    }
  }

  async function onAuthEvent(ev) {
    console.debug("[auth] renderer event:", ev.phase, ev.providerId);
    const prog = $(`[data-auth-progress="${CSS.escape(ev.providerId)}"]`);
    const show = (html) => { if (prog) { prog.hidden = false; prog.dataset.phase = "event"; prog.innerHTML = html; } };
    if (ev.phase === "notify") {
      const n = ev.event || {};
      if (n.type === "auth_url") {
        show(`浏览器已打开，请完成授权…<br><a href="${esc(n.url)}" target="_blank">${esc(n.url)}</a>`);
        try { window.open(n.url, "_blank"); } catch { /* Popup blocked. */ }
      } else if (n.type === "device_code") {
        show(`设备码：<b>${esc(n.userCode)}</b> · 正在打开 <a href="${esc(n.verificationUri)}" target="_blank">${esc(n.verificationUri)}</a>`);
        try { window.open(n.verificationUri, "_blank"); } catch { /* Popup blocked. */ }
      } else if (n.type === "info" || n.type === "progress") {
        show(esc(n.message || "…"));
      }
    } else if (ev.phase === "prompt") {
      const p = ev.prompt || {};
      const inputHtml = `<span class="auth-inline-input"><input data-auth-prompt-input placeholder="${esc(p.placeholder || "")}" /></span> <button class="mini-btn" data-auth-prompt-submit>提交</button> <button class="mini-btn" data-auth-prompt-cancel>取消</button>`;
      if (p.type === "secret" || p.type === "text") {
        const pending = authPending.get(ev.providerId);
        if (pending !== undefined) { api.authRespond(pending); show("已提交，正在验证…"); return; }
        show(`${esc(p.message || "请输入：")}<br>${inputHtml}`);
      } else if (p.type === "manual_code") {
        show(`${esc(p.message || "请在浏览器完成登录后，粘贴授权码或回调 URL：")}<br>${inputHtml}`);
      } else if (p.type === "select") {
        show(`${esc(p.message || "请选择：")}<br>` + (p.options || []).map((o) => `<button class="mini-btn" data-auth-select="${esc(o.id)}">${esc(o.label)}</button>`).join(" "));
      }
    } else if (ev.phase === "done") {
      toast(`登录成功 ✓（${ev.providerId}）`, "ok");
      if (prog) prog.hidden = true;
      await renderAuthList();
      updateAuthSummary();
      await loadModels();
      await ensureModelAvailable();
      if (S.state?.model?.provider === ev.providerId) {
        quotaRefresh.invalidate();
        void loadQuota(ev.providerId, true);
      }
    } else if (ev.phase === "error") {
      toast(`登录失败：${ev.error}`, "err");
      if (prog) prog.hidden = true;
    }
  }

  async function updateAuthSummary() {
    try {
      const rows = ((await api.authProviders())?.data) || [];
      const n = rows.filter((r) => r.configured).length;
      $("#authBtn").title = n ? `登录配置 · 已登录 ${n} 个供应商` : "登录配置";
    } catch { /* Ignore summary error while offline or booting. */ }
  }

  return {
    setAuthFilter, openAuthModal, renderAuthList, renderAuthRows,
    onAuthListClick, saveApiKey, beginAccountRename, onAuthEvent, updateAuthSummary, ensureModelAvailable,
  };
}
