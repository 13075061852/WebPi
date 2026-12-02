/* ============================================================
   Pi Halo — 远程 SSH 服务器列表、延迟探测与端口预览界面
   ============================================================ */

export const portKey = (id, item) => JSON.stringify([id, item.protocol, item.address, item.port]);

export function createServerUI({
  $, $$, S, esc, normPath, toast, openModal, closeModal, fileEditor,
  ensurePreviewWidth, setPreviewCollapsed, previewUsesTouch,
  sessionNotDeleted, addConversationFold, applyState, restoreHistory, loadSessions,
  removeWorkspaceItem, setConversationWaiting, clearChat, loadQuota, finishSessionSwitch,
  openSession, requestDeleteSession, conversationActions, syncSessionDeleteControls,
  onServersRefreshed, stateRef, api = window.halo,
}) {
  let serverListRequest = 0;
  let draggedServer = null;
  const collapsedServers = new Set();
  let portServerId = null;
  let portRequest = 0;
  const portCache = new Map();
  const latencyPending = new Set();
  let latencyLoading = false;

  function updatePortSelection() {
    const currentKey = stateRef.getSelectedPortKey();
    $$("#serverPorts .port-row").forEach(row => {
      const selected = row.dataset.portKey === currentKey;
      row.classList.toggle("active", selected);
      row.setAttribute("aria-pressed", String(selected));
    });
  }

  function syncServerPorts(selected, items) {
    const remote = document.querySelector('.nav-item.active')?.dataset.tab === "skills";
    const id = remote ? (stateRef.getBrowsingServerId() || selected) : null;
    const server = items.find(s => s.id === id);
    $("#wsPath").textContent = remote ? (server ? server.name + ' · 远程服务' : '选择服务器') : (S.treeData?.root || '');
    $("#wsPath").title = $("#wsPath").textContent;
    const next = server?.id || null;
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
    const result = !force && cached && Date.now() - cached.updated < 15000 ? { ok: true, data: cached } : await api.serverPorts(id);
    if (seq !== portRequest || id !== portServerId) return;
    box.replaceChildren();
    if (!result.ok) {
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

  function displayServerLatency(item) {
    const el = document.querySelector('.server-group[data-server-id="' + CSS.escape(item.id) + '"] .server-latency');
    if (!el || Number(el.dataset.checkedAt || 0) > item.checkedAt) return;
    el.removeAttribute("aria-busy");
    el.dataset.checkedAt = item.checkedAt;
    el.textContent = item.status === "ok" ? item.ms + " ms" : item.status === "timeout" ? "超时" : "不可达";
    el.dataset.quality = item.status !== "ok" ? "error" : item.ms < 100 ? "fast" : item.ms < 250 ? "normal" : "slow";
  }

  async function refreshServerLatencies(force = false) {
    if (latencyLoading) return;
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

  function updateServerAuthField() {
    const form = $("#serverForm"), key = form.elements.auth.value === "key";
    form.elements.secret.type = key ? "text" : "password";
    form.elements.secret.required = !form.dataset.serverId || form.elements.auth.value !== form.dataset.originalAuth;
    form.elements.secret.placeholder = form.elements.secret.required ? "" : "留空保留原凭据";
    $("#serverSecretLabel").textContent = key ? "私钥文件完整路径" : "密码";
  }

  function openServerForm(server = null) {
    const form = $("#serverForm"); form.reset();
    form.dataset.serverId = server?.id || ""; form.dataset.originalAuth = server?.auth || "password";
    if (server) for (const key of ["name", "host", "port", "username", "auth"]) form.elements[key].value = server[key];
    $("#serverModal h3").textContent = server ? "编辑服务器" : "添加服务器";
    $("#serverFormError").textContent = "";
    updateServerAuthField(); openModal("serverModal");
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
      await restoreHistory();
      collapsedServers.delete(serverId); await refreshServers(); await loadSessions(); $("#input").focus();
    } catch (e) { toast(e.message, "err"); }
    finally { finishSessionSwitch(); }
  }

  async function refreshServers() {
    const request = ++serverListRequest;
    const r = await api.serverList();
    if (request !== serverListRequest || draggedServer) return;
    if (!r?.ok) { toast(r?.error || "服务器列表读取失败", "err"); return; }
    const { items, selected } = r.data;
    const conversations = (r.data.conversations || []).filter(sessionNotDeleted);
    syncServerPorts(selected, items);
    const list = $("#serverList"); list.replaceChildren();
    if (!items.length) list.innerHTML = '<div class="res-empty">添加服务器，通过 SSH 远程管理</div>';
    for (const server of items) {
      const group = document.createElement("div"); group.className = "server-group" + (server.connected ? " connected" : "");
      group.innerHTML = '<div class="server-group-head"><button class="server-group-toggle"><svg viewBox="0 0 24 24" class="ic" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M12 17v4M8 21h8"/></svg><span></span></button><details class="server-group-menu" name="server-actions"><summary title="服务器操作">···</summary><div><button class="server-group-connect">连接</button><button class="server-group-edit">编辑</button><button class="server-group-remove">删除服务器</button></div></details><button class="server-group-new" title="新建服务器对话"><svg viewBox="0 0 24 24" class="ic"><path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6M14 5l5 5M10 14l1-5 7-7 5 5-7 7Z"/></svg></button></div><div class="server-conversations"></div>';
      group.dataset.serverId = server.id;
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
        const result = await api.serverReorder(ids);
        if (!result.ok) toast(result.error, "err");
        await refreshServers();
      });
      $(".server-group-edit", group).addEventListener("click", () => openServerForm(server));
      $(".server-group-toggle span", group).textContent = server.name;
      const latency = document.createElement("button"); latency.className = "server-latency"; latency.setAttribute("aria-busy", "true");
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
      toggle.title = server.username + "@" + server.host + " · " + (server.connected ? "已连接" : "未连接");
      children.hidden = collapsedServers.has(server.id);
      addConversationFold(toggle, children, collapsedServers, server.id, server.name);
      toggle.addEventListener("click", () => { stateRef.setBrowsingServerId(server.id); syncServerPorts(selected, items); });
      $(".server-group-connect", group).addEventListener("click", async (e) => {
        e.currentTarget.disabled = true;
        stateRef.setBrowsingServerId(server.id);
        const result = await api.serverSelect(server.id);
        if (!result.ok) toast(result.error, "err");
        else { applyState(result.data); await restoreHistory(); await loadSessions(); }
        await refreshServers();
      });
      $(".server-group-remove", group).addEventListener("click", async () => {
        await removeWorkspaceItem(() => api.serverRemove(server.id), server.id);
      });
      $(".server-group-new", group).addEventListener("click", () => void startNewServerSession(server.id));
      const rows = conversations.filter(c => c.serverId === server.id);
      if (!rows.length) children.innerHTML = '<div class="server-conversation-empty">暂无对话，点击右上角新建</div>';
      for (const conversation of rows) {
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
        remove.innerHTML = '<svg viewBox="0 0 24 24" class="ic"><path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13M10 11v6M14 11v6"/></svg>';
        remove.addEventListener("click", () => requestDeleteSession(conversation, row, remove));
        row.append(button, conversationActions(conversation, remove));
        syncSessionDeleteControls(conversation, row, remove); children.appendChild(row);
      }
      if (server.id === selected) group.classList.add("current");
      list.appendChild(group);
    }
    onServersRefreshed?.(conversations);
    refreshServerLatencies();
  }

  function initServerUI() {
    const latencyTimer = setInterval(() => { if (!document.hidden) refreshServerLatencies(true); }, 120_000);
    window.addEventListener("pagehide", () => clearInterval(latencyTimer), { once: true });
    document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshServerLatencies(); });
    document.addEventListener("pointerdown", (e) => { if (!e.target.closest(".server-group-menu")) closeServerMenus(); });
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
        form.reset(); portCache.clear(); portServerId = null; closeModal($("#serverModal")); await refreshServers();
      } finally { button.disabled = false; }
    });
    document.addEventListener("projectstatechange", () => { if (S.state?.ready) void refreshServers(); });
    document.querySelectorAll('.nav-item').forEach(button => button.addEventListener("click", refreshServers));
    $("#treeRefresh").addEventListener("click", (e) => { if (portServerId) { e.stopImmediatePropagation(); loadServerPorts(true); } }, true);
  }

  return { updatePortSelection, syncServerPorts, loadServerPorts, refreshServers, startNewServerSession, closeServerMenus, initServerUI };
}
