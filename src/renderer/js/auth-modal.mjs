/// <reference path="./panel-bridge.d.ts" />
import { openGeminiLimits, quotaDetails } from './quota-ui.mjs';
import { keyLinks, usageLink } from './provider-portals.mjs';
/* ============================================================
   Pi Halo — auth / login modal & multi-account switching
   与 pi CLI 共享 ~/.pi/agent/auth.json
   ============================================================ */

export function createAuthModal({
  $, S, esc, relTime, formatQuotaShort, toast, openModal,
  quotaRefresh, renderQuotaChip, loadQuota, loadModels, applyState,
  confirmResetMs, api = window.halo, onAccountChange = () => {},
}) {
  let authRows = [];
  let authFilter = "all"; // all | oauth | key
  const authPending = new Map(); // providerId -> pending api key
  const saving = new Set();
  const switching = new Set();
  let listVersion = 0;

  function setAuthFilter(filter) {
    authFilter = filter || "all";
  }

  async function openAuthModal() {
    authFilter = "all";
    document.querySelectorAll("#authFilters .af-chip").forEach((x) =>
      x.classList.toggle("active", x.getAttribute("data-af") === "all"));
    $("#authSearch").value = "";
    $("#authList").scrollTop = 0;
    openModal("authModal");
    await renderAuthList();
  }

  async function renderAuthList() {
    const version = ++listVersion;
    const list = $("#authList");
    if (!list.childElementCount) list.innerHTML = `<div class="model-empty">加载中…</div>`;
    try {
      const reply = await api.authProviders();
      if (version !== listVersion) return;
      if (!reply?.ok) throw Error(reply?.error || '登录配置不可用');
      authRows = reply.data || [];
    } catch (e) {
      if (version !== listVersion) return;
      list.innerHTML = `<div class="model-empty">加载失败：${esc(String(e?.message || e))}</div>`;
      return;
    }
    renderAuthRows();
    loadAccountQuotas(version);
  }

  const portalId = p => p.portalId === undefined ? p.id : p.portalId;

  function accountInfo(p, a) {
    const summary = formatQuotaShort(a.quota);
    const passive = p.id === 'anthropic' && a.type === 'oauth';
    const on = a.id === (p.currentId === undefined ? p.activeId : p.currentId);
    let text = summary && a.quota?.windows?.length ? '剩余 ' + summary : summary;
    const portal = usageLink(portalId(p), a.type);
    if (!text && a.credentialUnavailable && p.quotaKind !== 'context' && !p.quotaNotice) text = '凭据不可用';
    if (!text && passive) text = '随对话更新';
    if (!text && p.id === 'github-copilot' && a.type === 'oauth' && a.quotaChecked) text = '未提供个人额度';
    if (!text && p.quotaKind && p.quotaKind !== 'context' && !a.quotaChecked) text = '查询中…';
    let html = esc(text);
    if ((!text || (a.quota?.error && !a.quota.authExpired)) && portal) {
      html = `<button type="button" class="acc-portal" data-usage-link title="使用浏览器当前登录的账号查看 · ${esc(new URL(portal).hostname)}">官网用量 ↗</button>`;
    } else if (!text && p.quotaKind && p.id !== 'google' && !p.quotaNotice) {
      html = a.lookupFailed ? '查询失败' : '暂不可查';
    }
    const title = [on ? '当前使用中' : a.credentialUnavailable ? '请恢复系统加密或重新登录该账户' : '点击切换使用该账户额度',
      quotaDetails(a.quota) || text, passive ? '仅在对话响应含额度时显示' : '',
      a.quota?.error && p.id === 'huggingface' ? '请检查令牌是否允许读取 Billing' : '',
      a.plan ? `订阅 ${a.plan}` : '', '双击重命名',
      a.savedAt ? `保存于 ${relTime(new Date(a.savedAt).toISOString())}` : ''].filter(Boolean).join(' · ');
    return { html, title, on };
  }

  function updateAccount(p, a) {
    const chip = $(`[data-acc-chip="${CSS.escape(p.id)}"][data-acc-id="${CSS.escape(a.id)}"]`);
    if (!chip) return;
    const { html, title } = accountInfo(p, a);
    chip.title = title;
    const node = $('.acc-quota', chip);
    if (node.innerHTML !== html) node.innerHTML = html;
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
      const links = p.canApiKey ? keyLinks(portalId(p)) : [];
      const acctsHtml = (p.accounts || []).length ? `<div class="auth-accts" data-acc-strip="${esc(p.id)}">
        ${(p.accounts || []).map((a) => {
          const { on, title, html } = accountInfo(p, a);
          return `<span class="acc-chip${on ? " on" : ""}" data-acc-chip="${esc(p.id)}" data-acc-id="${esc(a.id)}" title="${esc(title)}">
            <span class="acc-main"><i class="acc-dot"></i><span class="acc-label">${esc(a.label)}</span></span>
            <span class="acc-quota">${html}</span>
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
          <input type="password" autocomplete="off" placeholder="粘贴 API Key…" aria-label="${esc(p.name)} API Key" data-auth-input="${esc(p.id)}" />
          <button class="mini-btn" data-auth-save="${esc(p.id)}">保存</button>
          ${links.map(({ label, url }, i) => `<button type="button" class="auth-key-link" data-key-link="${i}" title="${esc(url)}" aria-label="${esc(p.name)} · ${label} · ${esc(new URL(url).hostname)}">${label} ↗</button>`).join('')}
        </div>
      </div>`;
    }).join("");
  }

  function onAuthListClick(e) {
    const link = e.target.closest('[data-key-link], [data-usage-link]');
    if (link) {
      const id = link.closest('[data-auth-row]')?.dataset.authRow;
      const row = authRows.find(item => item.id === id);
      if (!row) return;
      const accountId = link.closest('[data-acc-chip]')?.dataset.accId;
      const url = link.hasAttribute('data-usage-link') ? usageLink(portalId(row), row.accounts?.find(a => a.id === accountId)?.type)
        : keyLinks(portalId(row))[Number(link.dataset.keyLink)]?.url;
      if (url) void api.openExternal(url).catch(() => null).then(result => {
        if (!result?.ok) toast('无法打开官网，请检查默认浏览器', 'err');
      });
      return;
    }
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
    if (accChip) {
      if (!accChip.classList.contains('on')) void switchAccount(accChip.dataset.accChip, accChip.dataset.accId);
      return;
    }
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
    if (saving.has(providerId)) return;
    const inp = $(`[data-auth-input="${CSS.escape(providerId)}"]`);
    const value = inp?.value.trim() || "";
    if (!value) return toast("请先粘贴 API Key", "err");
    authPending.set(providerId, value);
    saving.add(providerId);
    try {
      // The SDK's done event already refreshes accounts and available models.
      await api.authLogin(providerId, "api_key");
    } catch {
      toast('无法保存 API Key，请稍后重试', 'err');
    } finally {
      authPending.delete(providerId);
      saving.delete(providerId);
    }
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
    if (switching.has(providerId)) return false;
    switching.add(providerId);
    const strip = $(`[data-acc-strip="${CSS.escape(providerId)}"]`);
    strip?.classList.add("busy");
    // Discard outstanding account lookups as well as composer quota requests.
    listVersion++;
    if (S.state?.model?.provider === providerId) {
      quotaRefresh.invalidate();
      S.quota = { provider: providerId, data: null };
      renderQuotaChip();
    }
    try {
      const r = await api.authAccountSwitch(providerId, accountId).catch(() => null);
      if (!r?.ok) {
        toast(`切换失败：${r?.error || "请稍后重试"}`, "err");
        if (S.state?.model?.provider === providerId) void loadQuota(providerId, true);
        return false;
      }
      toast(`已切换账户：${r.data.label}`, "ok");
      if (S.state?.model?.provider === providerId) {
        quotaRefresh.invalidate();
        S.quota = { provider: providerId, data: r.data.quota || { kind: 'context' } };
        renderQuotaChip();
      }
      // Credential selection already succeeded even if the model list is temporarily offline.
      try { await loadModels(); await ensureModelAvailable(); }
      catch { toast('已切换账户，模型列表刷新失败', 'warn'); }
      return true;
    } finally {
      switching.delete(providerId);
      strip?.classList.remove("busy");
      if (!$("#authModal").hidden) void renderAuthList();
      onAccountChange();
      void updateAuthSummary();
    }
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

  function loadAccountQuotas(version) {
    for (const p of authRows) {
      if (!p.accounts?.length || p.quotaKind === 'context') continue;
      const before = S.quota;
      api.authAccountQuotas(p.id)
        .catch(() => null)
        .then((r) => {
          if (version !== listVersion) return;
          const results = new Map((r?.ok && Array.isArray(r.data) ? r.data : []).map(item => [item.id, item]));
          for (const acc of p.accounts) {
            const entry = results.get(acc.id);
            acc.quotaChecked = true;
            acc.lookupFailed = !entry;
            // An empty lookup cannot invalidate a known balance. Explicit
            // authentication errors still replace it, as do genuine zeroes.
            if (entry && (entry.quota || acc.quota?.kind !== 'balance')) acc.quota = entry.quota;
            updateAccount(p, acc);
            if (entry && p.currentId === acc.id && S.state?.model?.provider === p.id && before === S.quota &&
                (entry.quota || before?.data?.kind !== 'balance')) {
              S.quota = { provider: p.id, data: entry.quota || { kind: 'context' } };
              renderQuotaChip();
            }
          }
        });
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
      const inputHtml = `<span class="auth-inline-input"><input type="${p.type === 'secret' ? 'password' : 'text'}" data-auth-prompt-input placeholder="${esc(p.placeholder || "")}" /></span> <button class="mini-btn" data-auth-prompt-submit>提交</button> <button class="mini-btn" data-auth-prompt-cancel>取消</button>`;
      if (p.type === "secret" || p.type === "text") {
        const pending = authPending.get(ev.providerId);
        if (p.type === 'secret' && pending !== undefined) {
          authPending.delete(ev.providerId);
          api.authRespond(pending);
          show("已提交，正在验证…");
          return;
        }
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
    setAuthFilter, openAuthModal, renderAuthList, renderAuthRows, switchAccount,
    onAuthListClick, saveApiKey, beginAccountRename, onAuthEvent, updateAuthSummary, ensureModelAvailable,
  };
}
