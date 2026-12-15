/// <reference path="./panel-bridge.d.ts" />
/**
 * @typedef {{version?:string, desc?:string, types?:string[], date?:string, author?:string, repo?:string, homepage?:string}} PackageMetadata
 * @typedef {PackageMetadata & { raw:string, kind:string, disabled:boolean, update?:boolean, latest?:string }} InstalledPackage
 * @typedef {{total:number, items:(PackageMetadata & {name:string})[], source?:'npm'|'pi'}} MarketPage
 * @typedef {{
 *   pkgSearch(options:{query:string, from:number, size:number, type:string}):PanelReply<MarketPage>,
 *   pkgInstalled():PanelReply<InstalledPackage[]>,
 *   pkgUpdateAll():PanelReply<{total:number, updated:string[], failed:{source:string, error:string}[]}>,
 *   pkgToggle(source:string, enabled:boolean):PanelReply<boolean>,
 *   pkgRemove(source:string):PanelReply<{output:string}>,
 *   pkgUpdate(source:string):PanelReply<{output:string}>,
 *   pkgInstall(source:string):PanelReply<{output:string}>,
 *   pkgReload():PanelReply<boolean>, openExternal(url:string):PanelReply<boolean>
 * }} PackageBridge
 */
const PKG_TYPE_CN = { extension: "扩展", skill: "技能", theme: "主题", prompt: "提示词", package: "综合包" };

export const marketLoadingMarkup = '<div class="pkg-loading" role="status"><span class="pkg-loading-spinner" aria-hidden="true"></span><span>加载中</span></div>';

export function createPackageState() {
  return { pkgQuery: '', pkgType: 'all', pkgPage: 1, pkgTotal: 0, pkgInstalledList: /** @type {InstalledPackage[]} */ ([]) };
}

// A disconnected IPC channel rejects instead of returning the usual reply.
/** @template T @param {()=>PanelReply<T>} call @returns {PanelReply<T>} */
async function packageReply(call) {
  try { return await call(); }
  catch (error) { return { ok: false, error: error?.message || String(error) }; }
}

/**
 * @param {{
 *   $:{ (id:'#pkgSearchInput'):HTMLInputElement, (id:'#pkgApply'|'#pkgPrev'|'#pkgNext'|'#pkgUpdateAll'):HTMLButtonElement, (id:string):HTMLElement },
 *   state:ReturnType<typeof createPackageState>, api:PackageBridge,
 *   esc:(value:string)=>string, trunc:(text:string, length:number)=>string, relTime:(date:string)=>string,
 *   toast:(text:string, kind:'ok'|'err')=>void, debounce:(fn:()=>void, delay:number)=>()=>void,
 *   renderBuiltin:()=>void, onBuiltinClick:(event:MouseEvent)=>void, loadBuiltin:()=>Promise<void>,
 *   isStreaming:()=>boolean, onReload:()=>Promise<void>
 * }} options
 */
export function createPackagePanel({
  $, state, api, esc, trunc, relTime, toast, debounce,
  renderBuiltin, onBuiltinClick, loadBuiltin, isStreaming, onReload,
}) {
  function wire() {
    $("#pkgSearchInput").addEventListener("input", debounce(() => {
      state.pkgQuery = $("#pkgSearchInput").value.trim();
      if (state.pkgType === 'builtin') renderBuiltin();
      else if (state.pkgType === "installed") renderInstalled(); // 已安装列表本地过滤
      else loadMarket(1); // 搜索重回第一页
    }, 350));
    $("#pkgTabs").addEventListener("click", (e) => {
      if (!(e.target instanceof Element)) return;
      const b = e.target.closest(".ptab");
      if (!(b instanceof HTMLElement) || !b.dataset.t) return;
      state.pkgType = b.dataset.t;
      $("#pkgTabs").querySelectorAll(".ptab").forEach((x) => x.classList.toggle("active", x === b));
      syncPkgTab();
    });
    $("#pkgPrev").addEventListener("click", () => loadMarket(Math.max(1, (state.pkgPage || 1) - 1)));
    $("#pkgNext").addEventListener("click", () => loadMarket((state.pkgPage || 1) + 1));
    $("#pkgUpdateAll").addEventListener("click", updateAllPkgs);
    $("#pkgApply").addEventListener("click", applyPkgChanges);
    $("#pkgInstalled").addEventListener("click", onInstalledClick);
    $("#pkgMarket").addEventListener("click", onMarketClick);
    $('#pkgBuiltin').addEventListener('click', onBuiltinClick);
  }

  function open() {
    syncPkgTab(true);
  }

  function syncPkgTab(reopen = false) {
    const inst = state.pkgType === "installed";
    const builtin = state.pkgType === 'builtin';
    const mSec = $("#pkgMarketSec"), iSec = $("#pkgInstalledSec");
    if (!mSec || !iSec) return;
    $('#pkgBuiltinSec').hidden = !builtin;
    mSec.hidden = inst || builtin;
    iSec.hidden = !inst;
    const pager = $("#pkgPager");
    if (pager) pager.hidden = inst || builtin; // 翻页器只在市场 tab 显示
    if (builtin) return void loadBuiltin();
    if (reopen || !installedRequest || installedError) void loadInstalled();
    if (!inst) void loadMarket(1);
    else renderInstalled();
  }
  let installedRequest = 0, installedError = "", loadingInstalled = false, updating = false;
  async function loadInstalled() {
    const request = ++installedRequest;
    loadingInstalled = true;
    renderInstalled();
    const r = await packageReply(() => api.pkgInstalled());
    if (request !== installedRequest) return;
    loadingInstalled = false;
    installedError = r.ok ? "" : r.error || "未知错误";
    if (r.ok) state.pkgInstalledList = r.data;
    renderInstalled();
    // The marketplace can finish before the installed index. Refilter its current
    // results without another network request or changing the selected page.
    if (r.ok && currentItems && !['builtin', 'installed'].includes(state.pkgType)) renderMarket(currentItems);
  }
  function renderUpdateButton() {
    const upd = state.pkgInstalledList.filter((p) => p.update).length;
    const updBtn = $("#pkgUpdateAll");
    updBtn.hidden = loadingInstalled || !!installedError || !upd;
    updBtn.textContent = updating ? "更新中…" : `一键更新 (${upd})`;
    updBtn.disabled = updating || loadingInstalled;
  }
  function packageIntroUrl(p) {
    const npmName = p.name || (p.kind === "npm" ? p.raw.replace(/^npm:/, "").replace(/@[^/]+$/, "") : "");
    for (const raw of [p.homepage, p.repo, npmName ? "https://www.npmjs.com/package/" + npmName : ""]) {
      try {
        const url = new URL(String(raw || "").replace(/^git\+/, "").replace(/^git:\/\//, "https://").replace(/\.git$/, ""));
        if (["https:", "http:"].includes(url.protocol)) return url.href;
      } catch {}
    }
    return "";
  }
  function introButton(p) {
    const url = packageIntroUrl(p);
    return url ? '<button class="mini-btn pkg-intro" data-pkg-url="'+esc(url)+'" title="打开插件介绍">查看介绍 ↗</button>' : '<span class="pkg-kind">未提供介绍链接</span>';
  }
  function openPackageIntro(e) {
    const button = e.target.closest("[data-pkg-url]");
    if (!button) return false;
    void packageReply(() => api.openExternal(button.dataset.pkgUrl)).then(r => {
      if (!r.ok) toast("无法打开介绍链接", "err");
    });
    return true;
  }

  function renderInstalled() {
    const box = $("#pkgInstalled");
    if (!box) return;
    renderUpdateButton();
    if (loadingInstalled || installedError) {
      box.innerHTML = `<div class="pkg-empty" role="status">${loadingInstalled ? "读取中…" : "读取失败：" + esc(installedError)}</div>`;
      return;
    }
    const list = state.pkgInstalledList || [];
    if (!list.length) {
      box.innerHTML = `<div class="pkg-empty">尚未安装任何包，可在“插件与技能”的市场中安装</div>`;
      return;
    }
    const q = (state.pkgQuery || "").toLowerCase();
    const rows = list.map((p, i) => ({ p, i })).filter(({ p }) => !q || (p.raw || "").replace(/^npm:/, "").toLowerCase().includes(q));
    if (!rows.length) {
      box.innerHTML = `<div class="pkg-empty">没有匹配“${esc(state.pkgQuery)}”的已安装包</div>`;
      return;
    }
    box.innerHTML = rows.map(({ p, i }) => {
      const name = esc(p.raw.replace(/^npm:/, ""));
      const ver = p.update ? `<span class="pkg-ver upd" title="${esc(p.version)} → ${esc(p.latest)}">${esc(p.version)} → ${esc(p.latest)}</span>` : p.version ? `<span>v${esc(p.version)}</span>` : "";
      const badges = (p.types?.length ? p.types : ['package']).map(t => `<span class="pkg-type t-${esc(t)}">${PKG_TYPE_CN[t] || esc(t)}</span>`).join('');
      return `<div class="pkg-row${p.disabled ? " off" : ""}" data-i="${i}">
        <div class="pkg-main">
          <div class="pkg-c-head"><span class="pkg-name">${name}</span>${badges}
            ${p.disabled ? `<span class="pkg-off-badge">已停用</span>` : ""}</div>
          <div class="pkg-desc">${esc(trunc(p.desc || "暂未提供简短说明，可打开介绍页面查看功能与用法。", 120))}</div>
          <div class="pkg-meta">${ver}${p.date ? `<span>${relTime(p.date)}</span>` : ''}${p.author ? `<span>@${esc(p.author)}</span>` : ''}${introButton(p)}</div>
        </div>
        <div class="pkg-ops">
          <button class="ext-switch${p.disabled ? "" : " on"}" data-act="toggle" title="${p.disabled ? "启用" : "停用"}"></button>
          ${p.update ? `<button class="mini-btn accent" data-act="update">更新</button>` : ""}
          <button class="mini-btn danger" data-act="remove">卸载</button>
        </div>
      </div>`;
    }).join("");
  }
  async function updateAllPkgs() {
    if (updating || loadingInstalled) return;
    updating = true;
    renderUpdateButton();
    try {
      const r = await api.pkgUpdateAll();
      if (!r.ok) throw new Error(r.error);
      const d = r.data;
      if (d.total) {
        if (d.updated.length) showPending();
        if (d.failed?.length) toast(`已更新 ${d.updated.length} 个，${d.failed.length} 个失败`, "err");
        else toast(`已更新 ${d.updated.length} 个包（新会话生效）`, "ok");
      } else {
        toast("所有包均已是最新", "ok");
      }
    } catch (e) {
      toast(`一键更新失败：${e?.message || e}`, "err");
    } finally {
      updating = false;
    }
    await loadInstalled();
    void loadMarket(1);
  }
  const PAGE_SIZE = 20;
  let marketRequest = 0;
  /** @type {MarketPage['items'] | null} */
  let currentItems = null;
  /** @type {Map<string, {at:number, result:Awaited<PanelReply<MarketPage>>}>} */
  const marketPages = new Map();
  /** @type {Map<string, PanelReply<MarketPage>>} */
  const marketPending = new Map();
  const marketKey = (query, type, page) => JSON.stringify([query || '', type, page]);
  function cachedMarketPage(key) {
    const entry = marketPages.get(key);
    if (!entry) return null;
    if (Date.now() - entry.at > 300000) { marketPages.delete(key); return null; }
    marketPages.delete(key); marketPages.set(key, entry);
    return entry.result;
  }
  async function fetchMarketPage(query, type, page) {
    const key = marketKey(query, type, page), cached = cachedMarketPage(key);
    if (cached) return cached;
    if (marketPending.has(key)) return marketPending.get(key);
    const promise = packageReply(() => api.pkgSearch({
      query: query || '', from: (page - 1) * PAGE_SIZE, size: PAGE_SIZE,
      type: ['extension', 'skill', 'theme', 'prompt'].includes(type) ? type : '',
    }));
    marketPending.set(key, promise);
    try {
      const result = await promise;
      if (result?.ok) {
        marketPages.set(key, { result, at: Date.now() });
        while (marketPages.size > 60) marketPages.delete(marketPages.keys().next().value);
      }
      return result;
    } finally { marketPending.delete(key); }
  }
  async function preloadMarketPages(query, type, page, total, request) {
    const last = Math.min(page + 5, Math.ceil(total / PAGE_SIZE));
    for (let next = page + 1; next <= last; next++) {
      if (request !== marketRequest || query !== state.pkgQuery || type !== state.pkgType) return;
      // One background request at a time; foreground navigation shares in-flight work.
      const result = await fetchMarketPage(query, type, next);
      if (!result?.ok || result.data?.source === 'npm') return; // Do not fan out on a catalog outage.
    }
  }
  async function loadMarket(page) {
    if (['builtin', 'installed'].includes(state.pkgType)) return;
    if (page) state.pkgPage = page;
    state.pkgPage = state.pkgPage || 1;
    const request = ++marketRequest, query = state.pkgQuery, type = state.pkgType, currentPage = state.pkgPage;
    const box = $("#pkgMarket");
    const cached = cachedMarketPage(marketKey(query, type, currentPage));
    if (!cached) {
      currentItems = null;
      box.innerHTML = marketLoadingMarkup;
      state.pkgTotal = 0;
      renderPager();
    }
    const r = cached || await fetchMarketPage(query, type, currentPage);
    if (request !== marketRequest || query !== state.pkgQuery || type !== state.pkgType) return;
    if (!r?.ok) {
      box.innerHTML = `<div class="pkg-empty" role="status">加载失败：${esc(r?.error || "")}
        <button type="button" class="mini-btn" data-act="retry">重新加载</button></div>`;
      renderPager();
      return;
    }
    currentItems = r.data?.items || [];
    state.pkgTotal = r.data?.total || 0;
    renderMarket(currentItems);
    const viaNpm = r.data?.source === 'npm';
    renderPager(viaNpm);
    // The registry fallback only loads pages explicitly requested by the user.
    if (!viaNpm) void preloadMarketPages(query, type, currentPage, state.pkgTotal, request);
  }
  /** @param {MarketPage['items']} items */
  function renderMarket(items) {
    const box = $("#pkgMarket");
    const installedNorm = new Set((state.pkgInstalledList || []).map((p) => normPkgSource(p.raw)));
    const list = items.filter((p) => !installedNorm.has(normPkgSource("npm:" + p.name)));
    if (!list.length) {
      box.innerHTML = `<div class="pkg-empty">${items.length ? "本页的包都已安装，可翻下一页" : "当前分类下没有匹配的搜索结果"}</div>`;
    } else {
      box.innerHTML = list.map((p) => {
        const badges = (p.types || []).map((t) => `<span class="pkg-type t-${esc(t)}">${PKG_TYPE_CN[t] || esc(t)}</span>`).join("");
        const repo = introButton(p);
        return `<div class="pkg-card">
        <div class="pkg-c-head">
          <span class="pkg-name">${esc(p.name.replace(/^npm:/, ""))}</span>
          ${badges}
        </div>
        <div class="pkg-desc">${esc(trunc(p.desc || "（无描述）", 120))}</div>
        <div class="pkg-meta">
          <span>v${esc(p.version || "?")}</span>
          <span>${relTime(p.date)}</span>
          ${p.author ? `<span>@${esc(p.author)}</span>` : ""}
          ${repo}
        </div>
        <div class="pkg-ops"><button class="mini-btn accent" data-act="install" data-name="${esc(p.name)}">安装</button></div>
      </div>`;
      }).join("");
    }
  }
  /** 翻页器：页码指示 + 上一/下一页按钮状态 */
  function renderPager(viaNpm = false) {
    const total = state.pkgTotal || 0;
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const cur = Math.min(state.pkgPage || 1, pages);
    const info = $("#pkgPageInfo");
    if (info) {
      const counts = total ? `第 ${cur} / ${pages} 页 · 共 ${total} 个` : "";
      info.textContent = viaNpm ? ["npm 目录", counts].filter(Boolean).join(" · ") : counts;
      info.title = viaNpm ? "Pi 官网暂不可用，正在显示 npm 目录。分类和排序可能略有不同。" : "";
    }
    const prev = $("#pkgPrev"), next = $("#pkgNext");
    if (prev) prev.disabled = cur <= 1;
    if (next) next.disabled = !total || cur >= pages;
  }
  const normPkgSource = (s) => {
    let v = String(s || "").trim();
    if (v.startsWith("npm:")) {
      v = v.replace(/^(npm:(?:@[^/]+\/)?[^@]+)@[^@]+$/, "$1");
    }
    return v.toLowerCase();
  };
  const pendingChanges = new Set();
  /** @param {string|null} [skillName] @param {BuiltinSkill[]} [skills] */
  function showPending(skillName = '', skills = []) {
    // A second conversation may have started between two clicks. Compare each
    // switch with all live sessions without clearing independent package edits.
    if (skillName === '') pendingChanges.add('packages');
    for (const skill of skills) {
      if (skill.pending === true) pendingChanges.add(skill.name);
      else if (skill.pending === false) pendingChanges.delete(skill.name);
      else if (skill.name === skillName) {
        if (pendingChanges.has(skillName)) pendingChanges.delete(skillName);
        else pendingChanges.add(skillName);
      }
    }
    $("#pkgPendingBar").hidden = !pendingChanges.size;
  }
  async function onInstalledClick(e) {
    if (openPackageIntro(e)) return;
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    const row = btn.closest(".pkg-row");
    const p = state.pkgInstalledList?.[+row.dataset.i];
    if (!p) return;
    const act = btn.dataset.act;
    if (act === "toggle") {
      btn.disabled = true;
      // on 参数 = 目标启用态：当前停用中 → on=true 启用；当前启用中 → on=false 停用
      const r = await packageReply(() => api.pkgToggle(p.raw, p.disabled));
      if (r?.ok) {
        p.disabled = !p.disabled;
        showPending();
        // 就地更新该行，不重载列表（避免闪烁）
        row.classList.toggle("off", p.disabled);
        btn.classList.toggle("on", !p.disabled);
        btn.title = p.disabled ? "启用" : "停用";
        const main = row.querySelector(".pkg-main");
        let badge = main.querySelector(".pkg-off-badge");
        if (p.disabled && !badge) {
          badge = main.ownerDocument.createElement("span");
          badge.className = "pkg-off-badge";
          badge.textContent = "已停用";
          (main.querySelector('.pkg-c-head') || main).appendChild(badge);
        } else if (!p.disabled && badge) badge.remove();
        toast(p.disabled ? "已停用（新会话生效）" : "已启用（新会话生效）", "ok");
      } else {
        toast(`操作失败：${r?.error || ""}`, "err");
      }
      btn.disabled = false;
    } else if (act === "remove") {
      if (!row.classList.contains("confirm")) {
        row.classList.add("confirm");
        btn.textContent = "确认卸载？";
        setTimeout(() => { row.classList.remove("confirm"); btn.textContent = "卸载"; }, 2600);
        return;
      }
      btn.disabled = true;
      btn.textContent = "卸载中…";
      const r = await packageReply(() => api.pkgRemove(p.raw));
      if (r?.ok) {
        toast("已卸载（新会话生效）", "ok");
        showPending();
        // 筛选后只显示部分行，data-i 必须仍然指向未筛选列表中的包。
        state.pkgInstalledList = state.pkgInstalledList.filter(entry => entry.raw !== p.raw);
        renderInstalled();
        void loadMarket(1);
      } else {
        btn.disabled = false;
        btn.textContent = "卸载";
        toast(`卸载失败：${r?.error || ""}`, "err");
      }
    } else if (act === "update") {
      btn.disabled = true;
      btn.textContent = "更新中…";
      const r = await packageReply(() => api.pkgUpdate(p.raw));
      btn.disabled = false;
      btn.textContent = "更新";
      toast(r?.ok ? "已是最新 / 更新完成" : `更新失败：${r?.error || ""}`, r?.ok ? "ok" : "err");
      if (r?.ok) showPending();
    }
  }
  async function onMarketClick(e) {
    if (e.target.closest('[data-act="retry"]')) return loadMarket(state.pkgPage);
    if (openPackageIntro(e)) return;
    const btn = e.target.closest('[data-act="install"]');
    if (!btn) return;
    const name = btn.dataset.name;
    const source = "npm:" + name;
    btn.disabled = true;
    btn.textContent = "安装中…";
    const r = await packageReply(() => api.pkgInstall(source));
    if (r?.ok) {
      toast(`已安装 ${name}（新会话生效）`, "ok");
      showPending();
      await loadInstalled();
      loadMarket(1);
    } else {
      btn.disabled = false;
      btn.textContent = "安装";
      toast(`安装失败：${r?.error || ""}`, "err");
    }
  }
  async function applyPkgChanges() {
    const btn = $("#pkgApply");
    if (isStreaming()) return toast("任务进行中，无法重载", "err");
    btn.disabled = true;
    btn.textContent = "重载中…";
    const r = await packageReply(() => api.pkgReload());
    btn.disabled = false;
    btn.textContent = "立即重载";
    if (r?.ok) {
      pendingChanges.clear();
      $("#pkgPendingBar").hidden = true;
      await onReload();
      toast("已重载插件和技能，当前对话已保留", "ok");
    } else {
      toast(`重载失败：${r?.error || ""}`, "err");
    }
  }

  return { open, wire, loadMarket, loadInstalled, showPending };
}
