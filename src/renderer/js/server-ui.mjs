/// <reference path="./panel-bridge.d.ts" />
/* ============================================================
   Pi Halo — 远程 SSH 服务器列表、延迟探测与端口预览界面
   ============================================================ */

import { mountConversationList, mountRunningIndicator } from './conversation/conversation-list.mjs';

export const portKey = (id, item) => JSON.stringify([id, item.protocol, item.address, item.port]);

export function createServerUI({
  $, $$, S, esc, normPath, toast, openModal, closeModal, fileEditor,
  ensurePreviewWidth, setPreviewCollapsed, previewUsesTouch,
  sessionNotDeleted, addConversationFold, applyState, restoreHistory, loadSessions, loadResources,
  removeWorkspaceItem, setConversationWaiting, clearChat, loadQuota, finishSessionSwitch,
  openSession, requestDeleteSession, conversationActions, syncSessionDeleteControls,
  onServersRefreshed, stateRef, api = window.halo,
}) {
  let serverListRequest = 0;
  let draggedServer = null;
  const collapsedServers = new Set();
  try {
    const saved = JSON.parse(localStorage.getItem("halo-collapsed-servers") || "[]");
    if (Array.isArray(saved)) for (const id of saved) if (typeof id === "string" && id) collapsedServers.add(id);
  } catch { /* Ignore damaged or unavailable storage. */ }
  function saveServerFolds() {
    try { localStorage.setItem("halo-collapsed-servers", JSON.stringify([...collapsedServers])); } catch {}
  }
  let portServerId = null;
  let portRequest = 0;
  const portCache = new Map();
  const latencyCache = new Map();
  const latencyPending = new Set();
  let latencyLoading = false;
  let lastServerItems = [];
  let lastSelectedServer = null;

  const isServerTabActive = () => document.querySelector('.nav-item.active')?.getAttribute('data-tab') === "skills";

  function updatePortSelection() {
    const currentKey = stateRef.getSelectedPortKey();
    $$("#serverPorts .port-row").forEach(row => {
      const selected = row.dataset.portKey === currentKey;
      row.classList.toggle("active", selected);
      row.setAttribute("aria-pressed", String(selected));
    });
  }

  function updateBrowsingHighlight(activeId) {
    $$("#serverList .server-group").forEach(group => {
      group.classList.toggle("browsing", !!activeId && group.dataset.serverId === activeId);
    });
  }

  function syncServerPorts(selected, items) {
    const remote = isServerTabActive();
    const id = remote ? (stateRef.getBrowsingServerId() || selected) : null;
    const server = items.find(s => s.id === id);
    $("#wsPath").textContent = remote ? (server ? server.name + ' · 远程服务' : '选择服务器') : (S.treeData?.root || '');
    $("#wsPath").title = $("#wsPath").textContent;
    const next = server?.id || null;
    updateBrowsingHighlight(next);
    $("#wsTree").hidden = remote;
    $("#serverPorts").hidden = !remote;
    $("#btnNewFile").hidden = $("#btnNewDir").hidden = remote;
    $("#sideFilesTitle").textContent = next ? "监听端口 · " + server.name : remote ? "监听端口" : "文件";
    if (remote && !next) $("#serverPorts").innerHTML = '<div class="res-empty">选择服务器查看监听端口</div>';
    $("#treeRefresh").title = next ? "刷新服务器端口" : "刷新文件树";
    if (portServerId !== next) {
      stateRef.bumpPortPreviewRequest();
      portServerId = next;
      portRequest++;
      if (next) loadServerPorts();
    }
  }

  async function loadServerPorts(force = false) {
    const id = portServerId; if (!id) return;
    const seq = ++portRequest, box = $("#serverPorts");
    box.innerHTML = '<div class="res-empty">正在读取监听端口…</div>';
    const cached = portCache.get(id);
    const result = !force && cached && Date.now() - cached.updated < 15000
      ? /** @type {const} */ ({ ok: true, data: cached }) : await api.serverPorts(id);
    if (seq !== portRequest || id !== portServerId) return;
    box.replaceChildren();
    if (result.ok === false) {
      const error = document.createElement("div");
      error.className = "res-empty";
      error.textContent = result.error + "，点击刷新重试";
      box.appendChild(error);
      return;
    }
    portCache.set(id, result.data);
    const meta = document.createElement("div");
    meta.className = "port-meta";
    meta.textContent = result.data.items.length + " 个监听项 · " + new Date(result.data.updated).toLocaleTimeString();
    box.appendChild(meta);
    for (const item of result.data.items) {
      const row = document.createElement("div");
      row.className = "port-row";
      row.dataset.portKey = portKey(id, item);
      row.tabIndex = 0;
      row.setAttribute("role", "button");
      row.title = "点击预览端口 " + item.port;
      const open = async () => {
        if (window.innerWidth < 1120 && !await ensurePreviewWidth()) return;
        if (id !== portServerId) return;
        setPreviewCollapsed(false);
        const key = portKey(id, item), body = $("#pvBody");
        const curPreview = stateRef.getPreviewService();
        const sameService = stateRef.getSelectedPortKey() === key && curPreview?.kind === "service" && curPreview.serverId === id;
        if (sameService && ((curPreview.status === "opening" && curPreview.request === stateRef.getPortPreviewRequest()) ||
            (["loading", "loaded"].includes(curPreview.status) && $("webview", body)?.isConnected))) {
          updatePortSelection();
          return;
        }
        const request = stateRef.bumpPortPreviewRequest();
        stateRef.setSelectedPortKey(key);
        updatePortSelection();
        const service = { kind: "service", serverId: id, port: item.port, protocol: item.protocol, address: item.address, process: item.process, status: "opening", request };
        stateRef.setPreviewService(service);
        S.previewFile = null;
        fileEditor.detach();
        $("#btnOpenFile").hidden = true;
        $("#pvMode").hidden = true;
        const serverLabel = document.querySelector('.server-group[data-server-id="' + CSS.escape(id) + '"] .server-group-toggle span')?.textContent || "服务器";
        $("#pvName").textContent = serverLabel + " · " + item.port;
        body.innerHTML = '<div class="pv-empty"><p>正在连接网页服务…</p></div>';
        const res = await api.serverPreview(id, item);
        if (request !== stateRef.getPortPreviewRequest() || id !== portServerId) return;
        if (!res?.ok) {
          service.status = "failed";
          body.innerHTML = '<div class="pv-empty"><p>' + esc(res?.error || "预览失败") + "</p></div>";
          return;
        }
        body.innerHTML = '<div class="dev-shell"><div class="dev-screen"><webview title="服务器端口预览" partition="server-preview"></webview></div></div>';
        const guest = $("webview", body);
        const currentGuest = () => stateRef.getPreviewService() === service && $("webview", body) === guest;
        guest.addEventListener("did-fail-load", event => {
          if (currentGuest() && event.isMainFrame && event.errorCode !== -3) {
            service.status = "failed";
            body.innerHTML = '<div class="pv-empty"><p>网页加载失败：' + esc(event.errorDescription || "请重新点击端口重试") + '</p></div>';
          }
        });
        service.url = res.data;
        service.status = "loading";
        guest.addEventListener("did-start-loading", () => { if (currentGuest()) service.status = "loading"; });
        guest.addEventListener("did-finish-load", () => { if (currentGuest()) service.status = "loaded"; });
        guest.src = res.data;
        updatePortSelection();
        api.previewTouch?.(previewUsesTouch());
      };
      row.addEventListener("click", open);
      row.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
      row.innerHTML = '<div><b></b><span></span></div><small></small><small></small>';
      $("b", row).textContent = item.port;
      $("span", row).textContent = item.protocol;
      const details = row.querySelectorAll("small");
      details[0].textContent = item.process + (item.pid ? " · PID " + item.pid : "");
      details[1].textContent = item.address;
      box.appendChild(row);
    }
    updatePortSelection();
    if (!result.data.items.length) {
      box.appendChild(Object.assign(document.createElement("div"), { className: "res-empty", textContent: "暂无监听端口" }));
    }
  }

  function applyLatencyBadge(el, item) {
    if (!el || !item) return;
    if (Number(el.dataset.checkedAt || 0) > item.checkedAt) return;
    el.removeAttribute("aria-busy");
    el.dataset.checkedAt = item.checkedAt;
    el.textContent = item.status === "ok" ? item.ms + " ms" : item.status === "timeout" ? "超时" : "不可达";
    el.dataset.quality = item.status !== "ok" ? "error" : item.ms < 100 ? "fast" : item.ms < 250 ? "normal" : "slow";
  }

  function displayServerLatency(item) {
    if (!item?.id) return;
    const prev = latencyCache.get(item.id);
    if (!prev || item.checkedAt >= prev.checkedAt) latencyCache.set(item.id, item);
    const el = document.querySelector('.server-group[data-server-id="' + CSS.escape(item.id) + '"] .server-latency');
    applyLatencyBadge(el, latencyCache.get(item.id));
  }

  async function refreshServerLatencies(force = false) {
    if (latencyLoading || !lastServerItems.length) return;
    latencyLoading = true;
    try {
      const r = await api.serverLatencies(force);
      for (const item of r?.data || []) displayServerLatency(item);
    } finally {
      latencyLoading = false;
    }
  }

  function closeServerMenus() {
    $$(".server-group-menu[open]").forEach(menu => { menu.open = false; });
  }

  // The Git pane scrolls its inner list; projects and servers scroll the pane itself.
  function toggleGroupMenu(event) {
    const menu = event.target;
    if (!(menu instanceof HTMLDetailsElement) || !menu.matches('.server-group-menu')) return;
    const panel = menu.querySelector('div');
    if (!menu.open) { panel.hidePopover(); return; }
    const trigger = menu.querySelector('summary').getBoundingClientRect();
    const list = menu.closest('.git-repository-list, .side-section').getBoundingClientRect();
    panel.style.maxHeight = '';
    panel.showPopover();
    const height = panel.offsetHeight;
    // Prefer staying inside the list. A collapsed top pane may be shorter than
    // the menu itself, so allow it to overlap the divider in that case.
    const above = trigger.top - $('#sidebar').getBoundingClientRect().top - 8;
    const below = innerHeight - trigger.bottom - 8;
    const up = list.bottom - trigger.bottom < height + 8 &&
      (trigger.top - list.top >= height + 8 || above > below);
    panel.classList.toggle('above', up);
    panel.style.maxHeight = Math.max(0, up ? above : below) + 'px';
  }

  function updateServerAuthField() {
    const form = $("#serverForm"), key = form.elements.auth.value === "key";
    form.elements.secret.type = key ? "text" : "password";
    form.elements.secret.required = !form.dataset.serverId || form.elements.auth.value !== form.dataset.originalAuth;
    form.elements.secret.placeholder = form.elements.secret.required ? "" : "留空保留原凭据";
    $("#serverSecretLabel").textContent = key ? "私钥文件完整路径" : "密码";
  }

  function openServerForm(server = null) {
    closeServerMenus();
    const form = $("#serverForm"); form.reset();
    form.dataset.serverId = server?.id || ""; form.dataset.originalAuth = server?.auth || "password";
    if (server) for (const key of ["name", "host", "port", "username", "auth"]) form.elements[key].value = server[key];
    $("#serverModal h3").textContent = server ? "编辑服务器" : "添加服务器";
    $("#serverFormError").textContent = "";
    updateServerAuthField(); openModal("serverModal");
    form.elements.name?.focus();
  }

  async function connectServer(server, button) {
    if (!server?.id || S.switchingSession) return;
    S.switchingSession = true;
    setConversationWaiting(true);
    if (button) button.disabled = true;
    if (!server.connected) toast(`正在连接 ${server.name}…`, "");
    try {
      stateRef.setBrowsingServerId(server.id);
      const result = await api.serverSelect(server.id);
      if (!result?.ok) throw Error(result?.error || "连接服务器失败");
      clearChat();
      applyState(result.data);
      await Promise.all([restoreHistory(), loadResources()]);
      await loadSessions();
      collapsedServers.delete(server.id);
      saveServerFolds();
      if (!server.connected) toast(`已连接 ${server.name}`, "ok");
    } catch (e) {
      toast(e?.message || "连接服务器失败", "err");
    } finally {
      if (button) button.disabled = false;
      finishSessionSwitch();
      await refreshServers();
    }
  }

  async function disconnectServer(server) {
    if (!server?.id || typeof api.serverDisconnect !== "function") return;
    try {
      const result = await api.serverDisconnect(server.id);
      if (!result?.ok) throw Error(result?.error || "断开连接失败");
      portCache.delete(server.id);
      toast(`已断开 ${server.name}`, "");
      await refreshServers();
    } catch (e) {
      toast(e?.message || "断开连接失败", "err");
    }
  }

  async function startNewServerSession(serverId) {
    if (!serverId || S.switchingSession) return;
    S.switchingSession = true;
    setConversationWaiting(true);
    try {
      const result = await api.serverNewSession(serverId);
      if (!result.ok) throw Error(result.error);
      clearChat(); applyState(result.data);
      void loadQuota(S.state?.model?.provider, true);
      await Promise.all([restoreHistory(), loadResources()]);
      collapsedServers.delete(serverId); saveServerFolds(); await refreshServers(); await loadSessions(); $("#input").focus();
    } catch (e) { toast(e.message, "err"); }
    finally { finishSessionSwitch(); }
  }

  async function refreshServers() {
    const request = ++serverListRequest;
    const r = await api.serverList();
    if (request !== serverListRequest || draggedServer) return;
    if (!r?.ok) { toast(r?.error || "服务器列表读取失败", "err"); return; }
    const { items, selected } = r.data;
    lastServerItems = items;
    lastSelectedServer = selected;
    const activeIds = new Set(items.map(s => s.id));
    for (const id of latencyCache.keys()) if (!activeIds.has(id)) latencyCache.delete(id);
    const conversations = (r.data.conversations || []).filter(sessionNotDeleted);
    syncServerPorts(selected, items);
    const list = $("#serverList"); list.replaceChildren();
    if (!items.length) list.innerHTML = '<div class="res-empty">添加服务器，通过 SSH 远程管理</div>';
    for (const server of items) {
      const group = document.createElement("div"); group.className = "server-group" + (server.connected ? " connected" : "");
      group.innerHTML = '<div class="server-group-head"><button class="server-group-toggle"><svg viewBox="0 0 24 24" class="ic" aria-hidden="true"><rect x="3" y="3.5" width="18" height="7" rx="2"/><rect x="3" y="13.5" width="18" height="7" rx="2"/><path d="M7 7h.01M7 17h.01M11 7h6M11 17h6"/></svg><span></span></button><details class="server-group-menu" name="server-actions"><summary title="服务器操作">···</summary><div popover="manual"><button class="server-group-connect"></button><button class="server-group-edit">编辑</button><button class="server-group-remove">删除服务器</button></div></details><button class="server-group-new" title="新建服务器对话"><svg viewBox="0 0 24 24" class="ic" aria-hidden="true"><path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6"/><path d="M17.5 3.5a2 2 0 0 1 2.83 2.83L12.2 14.5l-3.2.8.8-3.2Z"/></svg></button></div><div class="server-conversations"></div>';
      group.dataset.serverId = server.id;
      const connectBtn = $(".server-group-connect", group);
      connectBtn.textContent = server.connected ? "进入对话" : "连接";
      if (server.connected && typeof api.serverDisconnect === "function") {
        const disconnectBtn = document.createElement("button");
        disconnectBtn.className = "server-group-disconnect";
        disconnectBtn.textContent = "断开连接";
        disconnectBtn.addEventListener("click", () => void disconnectServer(server));
        connectBtn.after(disconnectBtn);
      }
      const heading = $(".server-group-toggle", group); heading.draggable = true;
      heading.addEventListener("dragstart", e => { draggedServer = server.id; closeServerMenus(); e.dataTransfer.setData("text/plain", server.id); e.dataTransfer.effectAllowed = "move"; group.classList.add("dragging"); });
      heading.addEventListener("dragend", () => { draggedServer = null; $$(".server-group").forEach(g => g.classList.remove("dragging", "drop-before", "drop-after")); });
      group.addEventListener("dragover", e => {
        if (!draggedServer || draggedServer === server.id) return;
        e.preventDefault(); e.dataTransfer.dropEffect = "move";
        $$(".server-group").forEach(g => g.classList.remove("drop-before", "drop-after"));
        group.classList.add(e.clientY < group.getBoundingClientRect().top + group.offsetHeight / 2 ? "drop-before" : "drop-after");
      });
      group.addEventListener("drop", async e => {
        if (!draggedServer || draggedServer === server.id) return;
        e.preventDefault();
        const ids = items.map(s => s.id).filter(id => id !== draggedServer);
        ids.splice(ids.indexOf(server.id) + (group.classList.contains("drop-after") ? 1 : 0), 0, draggedServer);
        draggedServer = null;
        $$(".server-group").forEach(g => g.classList.remove("dragging", "drop-before", "drop-after"));
        try {
          const result = await api.serverReorder(ids);
          if (!result?.ok) toast(result?.error || "排序失败", "err");
        } finally {
          await refreshServers();
        }
      });
      $(".server-group-edit", group).addEventListener("click", () => openServerForm(server));
      $(".server-group-toggle span", group).textContent = server.name;
      const latency = document.createElement("button"); latency.className = "server-latency";
      const cachedLatency = latencyCache.get(server.id);
      if (cachedLatency) applyLatencyBadge(latency, cachedLatency);
      else latency.setAttribute("aria-busy", "true");
      latency.title = "本机到服务器 SSH 端口的 TCP 连接耗时（含域名解析），点击重新测速，自动定时刷新";
      latency.type = "button";
      latency.setAttribute("aria-label", "重新测量 " + server.name + " 的延迟");
      latency.addEventListener("click", async () => {
        if (latencyPending.has(server.id)) return;
        latencyPending.add(server.id); latency.disabled = true; latency.textContent = ""; latency.setAttribute("aria-busy", "true");
        try {
          const result = await api.serverLatency(server.id);
          if (!result?.ok) throw Error(result?.error || "测速失败");
          displayServerLatency(result.data);
        } catch (e) { latency.textContent = "重试"; toast(e.message, "err"); }
        finally { latencyPending.delete(server.id); latency.disabled = false; latency.removeAttribute("aria-busy"); }
      });
      $(".server-group-toggle", group).after(latency);
      const toggle = $(".server-group-toggle", group), children = $(".server-conversations", group);
      toggle.title = `${server.username}@${server.host}:${server.port || 22} · ${server.connected ? "已连接" : "未连接"}`;
      children.hidden = collapsedServers.has(server.id);
      addConversationFold(toggle, children, collapsedServers, server.id, server.name, saveServerFolds);
      toggle.addEventListener("click", () => { stateRef.setBrowsingServerId(server.id); syncServerPorts(selected, items); });
      connectBtn.addEventListener("click", (e) => void connectServer(server, e.currentTarget));
      $(".server-group-remove", group).addEventListener("click", async () => {
        await removeWorkspaceItem(() => api.serverRemove(server.id), server.id);
      });
      $(".server-group-new", group).addEventListener("click", () => void startNewServerSession(server.id));
      const rows = conversations.filter(c => c.serverId === server.id);
      mountRunningIndicator(toggle, rows);
      if (!rows.length) children.innerHTML = '<div class="server-conversation-empty">暂无对话，点击右上角新建</div>';
      else mountConversationList(children, rows, { scope: 'server:' + server.id, active: S.state?.sessionFile, render(conversation) {
        const button = document.createElement("button");
        button.className = "server-conversation" + (normPath(conversation.file) === normPath(S.state?.sessionFile) ? " active" : "");
        button.dataset.conversationFile = conversation.file || "";
        if (button.classList.contains("active")) button.setAttribute("aria-current", "true");
        button.textContent = conversation.name;
        button.title = conversation.name;
        if (conversation.running) {
          const indicator = document.createElement("i");
          indicator.className = "conversation-spinner";
          indicator.setAttribute("role", "img");
          indicator.setAttribute("aria-label", "正在执行");
          button.title += " · 正在执行";
          button.prepend(indicator);
        }
        button.addEventListener("click", () => { stateRef.setBrowsingServerId(server.id); openSession(conversation.file); });
        const row = document.createElement("div"); row.className = "server-conversation-row";
        const remove = document.createElement("button"); remove.className = "server-conversation-delete";
        remove.title = "删除会话"; remove.setAttribute("aria-label", "删除会话 " + conversation.name);
        remove.innerHTML = '<svg viewBox="0 0 24 24" class="ic" aria-hidden="true"><path d="M4 6h16M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6 6l.8 13a2 2 0 0 0 2 1.8h6.4a2 2 0 0 0 2-1.8L18 6M10 10.5v6M14 10.5v6"/></svg>';
        remove.addEventListener("click", () => requestDeleteSession(conversation, row, remove));
        row.append(button, conversationActions(conversation, remove));
        syncSessionDeleteControls(conversation, row, remove);
        return row;
      } });
      if (server.id === selected) group.classList.add("current");
      if (server.id === portServerId) group.classList.add("browsing");
      list.appendChild(group);
    }
    onServersRefreshed?.(conversations, items, selected);
    if (isServerTabActive()) void refreshServerLatencies();
  }

  function initServerUI() {
    const sidebar = $('#sidebar');
    sidebar.addEventListener('toggle', toggleGroupMenu, true);
    sidebar.addEventListener('scroll', event => {
      if (event.target.matches('.git-repository-list, .side-section')) closeServerMenus();
    }, true);
    window.addEventListener('resize', closeServerMenus);
    window.addEventListener('blur', closeServerMenus);
    const latencyTimer = setInterval(() => { if (!document.hidden && isServerTabActive()) refreshServerLatencies(true); }, 120_000);
    window.addEventListener("pagehide", () => clearInterval(latencyTimer), { once: true });
    document.addEventListener("visibilitychange", () => { if (!document.hidden && isServerTabActive()) refreshServerLatencies(); });
    const closeOutsideMenu = e => {
      if (!(e.target instanceof Element) || !e.target.closest(".server-group-menu")) closeServerMenus();
    };
    document.addEventListener("pointerdown", closeOutsideMenu);
    // A foreground dialog can stop focusin from bubbling. Close the old
    // sidebar menu before it gets a chance to intercept the dialog's Escape.
    document.addEventListener("focusin", closeOutsideMenu, true);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && $(".server-group-menu[open]")) {
        const trigger = $(".server-group-menu[open] summary");
        e.preventDefault(); e.stopImmediatePropagation(); closeServerMenus(); trigger?.focus();
      }
    }, true);
    $("#serverList").addEventListener("click", (e) => {
      if (e.target.closest(".server-group-menu button")) closeServerMenus();
    }, true);
    $("#serverAdd").addEventListener("click", () => openServerForm());
    const form = $("#serverForm");
    form.elements.auth.addEventListener("change", updateServerAuthField);
    form.addEventListener("submit", async (e) => {
      e.preventDefault(); const button = form.querySelector('[type="submit"]'); button.disabled = true;
      try {
        const result = await api.serverSave({ ...Object.fromEntries(new FormData(form)), id: form.dataset.serverId || undefined });
        if (!result.ok) { $("#serverFormError").textContent = result.error; return; }
        form.reset(); portCache.clear(); latencyCache.clear(); portServerId = null; closeModal($("#serverModal")); await refreshServers();
      } finally { button.disabled = false; }
    });
    document.addEventListener("projectstatechange", () => { if (S.state?.ready) void refreshServers(); });
    document.querySelectorAll('.nav-item').forEach(button => button.addEventListener("click", () => {
      if (button.getAttribute('data-tab') === "skills") void refreshServers();
      else syncServerPorts(lastSelectedServer, lastServerItems);
    }));
    $("#treeRefresh").addEventListener("click", (e) => { if (portServerId) { e.stopImmediatePropagation(); loadServerPorts(true); } }, true);
  }

  return { updatePortSelection, syncServerPorts, loadServerPorts, refreshServers, connectServer, startNewServerSession, closeServerMenus, initServerUI };
}
