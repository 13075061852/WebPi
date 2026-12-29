import { WORKSPACE_CATEGORIES, buildWorkspaceSwitcherData, resolveSwitcherSelection } from './workspace-switcher.mjs';
import { editingComposition, mountConversationList, navigationIndex } from './conversation/conversation-list.mjs';

const WS_CATEGORY_ICONS = {
  project: '<svg viewBox="0 0 24 24" class="ic" aria-hidden="true"><path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>',
  server: '<svg viewBox="0 0 24 24" class="ic" aria-hidden="true"><rect x="3" y="3.5" width="18" height="7" rx="2"/><rect x="3" y="13.5" width="18" height="7" rx="2"/><path d="M7 7h.01M7 17h.01M11 7h6M11 17h6"/></svg>',
  repo: '<svg viewBox="0 0 24 24" class="ic" aria-hidden="true"><circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="6" r="2"/><path d="M6 7v10M18 8v2a5 5 0 0 1-5 5H6"/></svg>',
};

const WS_EMPTY_LABELS = {
  project: "暂无项目",
  server: "暂无服务器",
  repo: "暂无本地仓库",
};

export function workspaceMenuBounds({ left, top, width }, viewportWidth, viewportHeight) {
  const margin = 10;
  const x = Math.max(margin, Math.min(left, viewportWidth - margin - width));
  return { shift: x - left, maxHeight: Math.max(0, viewportHeight - top - margin) };
}

export function categoryIndex(key, current, count) {
  if (!count) return -1;
  if (key === 'ArrowRight') return (current + 1) % count;
  if (key === 'ArrowLeft') return (current - 1 + count) % count;
  return key === 'Home' || key === 'End' ? navigationIndex(key, current, count) : -1;
}

/** @param {HTMLElement} element */
function focusItem(element) {
  element?.focus({ preventScroll: true });
  element?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

export function createWorkspaceMenu({
  $, getContext, onSelect, startNewInTarget, enterTargetWorkspace, refresh, refreshServers, refreshRepositories,
}) {
  let chatSessionMenuCloseTimer = null;
  let chatMenuState = { category: null, targetKey: null };
  let hoverOnly = false;
  const wsWrap = $("#chatWorkspaceWrap"), wsBtn = $("#chatWorkspace"), wsMenu = $("#chatSessionMenu");

  function positionChatSessionMenu() {
    if (!wsMenu || wsMenu.hidden) return;
    wsMenu.style.left = "";
    const bounds = workspaceMenuBounds(wsMenu.getBoundingClientRect(), window.innerWidth, window.innerHeight);
    wsMenu.style.left = `${bounds.shift}px`;
    wsMenu.style.maxHeight = `${bounds.maxHeight}px`;
  }

  function closeChatSessionMenu(immediate = false) {
    clearTimeout(chatSessionMenuCloseTimer);
    const hide = () => {
      if (!wsMenu || wsMenu.hidden) return;
      const focused = wsMenu.contains(document.activeElement);
      if (!immediate && focused) return;
      wsMenu.hidden = true;
      wsBtn.setAttribute("aria-expanded", "false");
      wsWrap.classList.remove("is-open");
      if (focused) wsBtn.focus({ preventScroll: true });
    };
    if (immediate) hide();
    else chatSessionMenuCloseTimer = setTimeout(hide, 160);
  }

  function renderChatSessionMenu() {
    const menu = wsMenu;
    if (!menu || menu.hidden) return;
    const context = getContext();
    const { state: st, normPath, repoProjects, serverItems } = context;
    const data = buildWorkspaceSwitcherData(context);
    const { category, items, selectedTarget, sessions } = resolveSwitcherSelection({
      data,
      category: chatMenuState.category,
      targetKey: chatMenuState.targetKey,
    });
    chatMenuState = { category, targetKey: selectedTarget?.key || null };

    const curFile = normPath(st?.sessionFile || "");
    const focused = menu.contains(document.activeElement) ? document.activeElement : null;
    const oldTabs = menu.querySelector(".chat-ws-tabs");
    const columns = menu.querySelector(".chat-ws-columns") || document.createElement("div");
    const oldTargets = columns.querySelector(".chat-ws-targets");
    const targetScroll = oldTargets?.scrollTop || 0;
    const sessionsCol = columns.querySelector(".chat-ws-sessions") || document.createElement("div");

    // 第一层：分类切换（项目 / 服务器 / 仓库）
    const tabs = document.createElement("div");
    tabs.className = "chat-ws-tabs";
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", "工作区分类");
    for (const cat of WORKSPACE_CATEGORIES) {
      const count = data.categories[cat.id]?.length || 0;
      const tab = document.createElement("button");
      tab.type = "button";
      tab.className = "chat-ws-tab" + (cat.id === category ? " is-active" : "");
      tab.setAttribute("role", "tab");
      tab.id = "workspaceTab-" + cat.id;
      tab.setAttribute("aria-controls", "workspaceTabPanel");
      tab.setAttribute("aria-selected", String(cat.id === category));
      tab.tabIndex = cat.id === category ? 0 : -1;
      tab.dataset.category = cat.id;
      tab.innerHTML = WS_CATEGORY_ICONS[cat.id] || "";
      const labelEl = document.createElement("span");
      labelEl.textContent = cat.label;
      tab.append(labelEl);
      if (count > 0) {
        const countEl = document.createElement("span");
        countEl.className = "chat-ws-tab-count";
        countEl.textContent = String(count);
        tab.append(countEl);
      }
      tab.addEventListener("click", () => {
        chatMenuState = { category: cat.id, targetKey: null };
        renderChatSessionMenu();
        focusItem(menu.querySelector(".chat-ws-tab.is-active"));
        if (cat.id === "repo" && !repoProjects.length) void refreshRepositories();
        if (cat.id === "server" && !serverItems.length) void refreshServers();
      });
      tabs.append(tab);
    }
    if (oldTabs) oldTabs.replaceWith(tabs);
    else menu.append(tabs);

    // 第二层 + 第三层分栏
    columns.className = "chat-ws-columns";
    columns.id = "workspaceTabPanel";
    columns.setAttribute("role", "tabpanel");
    columns.setAttribute("aria-labelledby", "workspaceTab-" + category);

    // 第二层：当前分类下的工作区列表
    const targetsCol = document.createElement("div");
    targetsCol.className = "chat-ws-targets";
    targetsCol.setAttribute("role", "listbox");
    targetsCol.setAttribute("aria-label", "选择工作区，按右方向键浏览对话，回车进入工作区");
    targetsCol.tabIndex = -1;
    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "chat-ws-targets-empty";
      empty.textContent = WS_EMPTY_LABELS[category] || "暂无内容";
      targetsCol.append(empty);
    } else {
      for (const item of items) {
        const selected = selectedTarget?.key === item.key;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "chat-ws-target"
          + (selected ? " is-selected" : "")
          + (item.active ? " is-current" : "")
          + (item.missing ? " is-missing" : "");
        btn.setAttribute("role", "option");
        btn.tabIndex = selected ? 0 : -1;
        btn.setAttribute("aria-selected", String(selected));
        if (item.active) btn.setAttribute("aria-current", "true");
        btn.dataset.targetKey = item.key;
        btn.title = `${item.subtitle || item.name}\n按 → 浏览对话，双击或按回车进入此工作区`;

        const iconWrap = document.createElement("span");
        iconWrap.className = "chat-ws-target-icon";
        iconWrap.setAttribute("aria-hidden", "true");
        if (item.category === "server") {
          const dot = document.createElement("i");
          dot.className = "chat-ws-server-dot" + (item.connected ? " is-online" : "");
          iconWrap.append(dot);
        } else {
          iconWrap.innerHTML = WS_CATEGORY_ICONS[item.category] || "";
        }

        const nameEl = document.createElement("span");
        nameEl.className = "chat-ws-target-name";
        nameEl.textContent = item.name;
        btn.append(iconWrap, nameEl);

        if (item.active) {
          const curDot = document.createElement("i");
          curDot.className = "chat-ws-target-current";
          curDot.title = "当前工作区";
          curDot.setAttribute("aria-hidden", "true");
          btn.append(curDot);
        }

        if (item.missing || item.sessions.length > 0) {
          const badge = document.createElement("span");
          badge.className = "chat-ws-target-count";
          badge.textContent = item.missing ? "缺失" : String(item.sessions.length);
          btn.append(badge);
        }

        const arrow = document.createElement("span");
        arrow.className = "chat-ws-target-arrow";
        arrow.setAttribute("aria-hidden", "true");
        arrow.innerHTML = '<svg viewBox="0 0 16 16" class="ic"><path d="m6 4 4 4-4 4"/></svg>';
        btn.append(arrow);

        btn.addEventListener("click", () => {
          // Keep this button attached between the two clicks of a double-click.
          if (chatMenuState.targetKey !== item.key) {
            chatMenuState.targetKey = item.key;
            for (const target of targetsCol.querySelectorAll(".chat-ws-target")) {
              target.classList.toggle("is-selected", target === btn);
              target.setAttribute("aria-selected", String(target === btn));
              target.setAttribute("tabindex", target === btn ? "0" : "-1");
            }
            renderSessions(sessionsCol, category, item, item.sessions, curFile, normPath);
          }
          focusItem(btn);
        });
        btn.addEventListener("keydown", event => {
          if (event.key !== "Enter" || editingComposition(event) || event.altKey || event.ctrlKey || event.metaKey) return;
          event.preventDefault();
          if (!event.repeat) void enterTargetWorkspace(item);
        });
        btn.addEventListener("dblclick", () => void enterTargetWorkspace(item));
        targetsCol.append(btn);
      }
    }
    if (oldTargets) oldTargets.replaceWith(targetsCol);
    else columns.append(targetsCol);
    if (!sessionsCol.parentNode) columns.append(sessionsCol);
    if (!columns.parentNode) menu.append(columns);
    renderSessions(sessionsCol, category, selectedTarget, sessions, curFile, normPath);
    positionChatSessionMenu();
    if (oldTabs?.querySelector(".is-active")?.dataset.category === category) targetsCol.scrollTop = targetScroll;
    if (focused && !menu.contains(document.activeElement)) {
      const fallback = targetsCol.querySelector(".is-selected") || tabs.querySelector(".is-active");
      const replacement = focused.matches(".chat-ws-tab") ? tabs.querySelector(".is-active")
        : focused.matches(".chat-session-new-btn") ? sessionsCol.querySelector(".chat-session-new-btn")
        : focused.matches(".mini-btn") ? sessionsCol.querySelector(".mini-btn") : null;
      focusItem(replacement || fallback);
    }
  }

  // 更新右栏时保留同一工作区的输入节点，避免后台刷新中断输入法、光标或选区。
  function renderSessions(sessionsCol, category, selectedTarget, sessions, curFile, normPath) {
    const scope = category + ":" + selectedTarget?.key;
    if (sessionsCol.dataset.scope !== scope || !sessions.length) sessionsCol.replaceChildren();
    sessionsCol.dataset.scope = scope;
    sessionsCol.className = "chat-ws-sessions";
    sessionsCol.querySelector(":scope > .chat-session-empty")?.remove();

    const head = document.createElement("div");
    head.className = "chat-session-menu-head";
    const pathText = document.createElement("span");
    pathText.className = "chat-session-menu-path";
    pathText.textContent = selectedTarget ? selectedTarget.subtitle : (WS_EMPTY_LABELS[category] || "");
    pathText.title = pathText.textContent;
    head.append(pathText);

    const actions = document.createElement("span");
    actions.className = "chat-session-menu-actions";
    const count = document.createElement("span");
    if (selectedTarget) {
      count.className = "chat-session-menu-count";
      count.setAttribute("role", "status");
      count.textContent = `${sessions.length} 条`;
      actions.append(count);

      if (!selectedTarget.missing) {
        const addBtn = document.createElement("button");
        addBtn.type = "button";
        addBtn.className = "chat-session-new-btn";
        addBtn.title = `在「${selectedTarget.name}」新建对话`;
        addBtn.setAttribute("aria-label", addBtn.title);
        addBtn.innerHTML = '<svg viewBox="0 0 24 24" class="ic" aria-hidden="true"><path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6"/><path d="M17.5 3.5a2 2 0 0 1 2.83 2.83L12.2 14.5l-3.2.8.8-3.2Z"/></svg>';
        addBtn.addEventListener("click", () => void startNewInTarget(selectedTarget));
        actions.append(addBtn);
      }
    }
    head.append(actions);
    const previousHead = sessionsCol.querySelector(".chat-session-menu-head");
    if (previousHead) previousHead.replaceWith(head);
    else sessionsCol.prepend(head);

    if (!selectedTarget) {
      const empty = document.createElement("div");
      empty.className = "chat-session-empty";
      empty.textContent = category === "server"
        ? "可在左侧「服务器」中添加并连接主机"
        : category === "repo"
          ? "可在左侧「仓库」中克隆或新建本地仓库"
          : "可在左侧「项目」中点击「＋ 添加」导入文件夹";
      sessionsCol.append(empty);
    } else if (!sessions.length) {
      const empty = document.createElement("div");
      empty.className = "chat-session-empty";
      if (selectedTarget.missing) {
        empty.textContent = "原目录不存在，可能已被移动或删除";
      } else {
        const label = document.createElement("span");
        label.textContent = "暂无对话";
        const startBtn = document.createElement("button");
        startBtn.type = "button";
        startBtn.className = "mini-btn";
        startBtn.textContent = selectedTarget.category === "server" && !selectedTarget.connected
          ? "连接并进入"
          : "新建对话";
        startBtn.addEventListener("click", () => void startNewInTarget(selectedTarget));
        empty.append(label, startBtn);
      }
      sessionsCol.append(empty);
    } else {
      const list = sessionsCol.querySelector(".chat-session-menu-list") || document.createElement("div");
      list.id = "workspaceConversations";
      list.className = "chat-session-menu-list";
      list.tabIndex = -1;
      list.setAttribute("role", "group");
      list.setAttribute("aria-label", "对话列表，按上下方向键移动");
      let search = sessionsCol.querySelector(".conversation-search");
      if (!search && sessions.length > 8) {
        search = document.createElement("input");
        search.type = "search";
        search.className = "conversation-search";
        search.dataset.scope = scope;
        search.placeholder = "搜索对话标题";
        search.setAttribute("aria-label", search.placeholder);
        search.setAttribute("aria-controls", list.id);
        head.after(search);
      }
      if (!list.parentNode) sessionsCol.append(list);
      mountConversationList(list, sessions, { scope, active: curFile, search, roving: true, status: count, render(session) {
        const active = curFile && normPath(session.file) === curFile;
        const item = document.createElement("button");
        item.type = "button";
        if (active) item.setAttribute("aria-current", "true");
        item.className = "chat-session-item" + (active ? " is-active" : "");
        item.dataset.conversationFile = session.file || "";
        const label = session.name || "新会话";
        item.title = session.running ? `${label} · 正在执行` : label;
        item.setAttribute("aria-label", item.title);

        const status = document.createElement("span");
        status.className = "chat-session-item-status";
        status.setAttribute("aria-hidden", "true");
        if (session.running) {
          const spin = document.createElement("i");
          spin.className = "conversation-spinner";
          status.append(spin);
        } else if (active) {
          status.innerHTML = '<svg viewBox="0 0 16 16" class="ic"><path d="m3.5 8.5 3 3 6-6.5"/></svg>';
        }

        const text = document.createElement("span");
        text.className = "chat-session-item-name";
        text.textContent = label;
        item.append(status, text);

        item.addEventListener("click", async () => {
          closeChatSessionMenu(true);
          if (active) return;
          await onSelect(selectedTarget, session);
        });
        return item;
      } });
    }
  }

  let lastChatMenuRefresh = 0;
  function openChatSessionMenu(hover = false) {
    clearTimeout(chatSessionMenuCloseTimer);
    if (wsMenu.hidden) {
      hoverOnly = hover;
      wsMenu.replaceChildren();
      chatMenuState = { category: null, targetKey: null };
      wsMenu.hidden = false;
      wsBtn.setAttribute("aria-expanded", "true");
      wsWrap.classList.add("is-open");
      renderChatSessionMenu();
    }
    if (!hover) {
      hoverOnly = false;
      focusItem(wsMenu.querySelector(".chat-ws-tab.is-active"));
    }
    if (Date.now() - lastChatMenuRefresh > 2000) {
      lastChatMenuRefresh = Date.now();
      refresh();
    }
  }

  /** @param {KeyboardEvent} event */
  function onMenuKey(event) {
    if (event.defaultPrevented || editingComposition(event) || event.altKey || event.ctrlKey || event.metaKey) return;
    const { target, key } = event;
    if (!(target instanceof HTMLElement)) return;
    const tab = wsMenu.querySelector(".chat-ws-tab.is-active");
    const option = wsMenu.querySelector(".chat-ws-target.is-selected");
    const search = wsMenu.querySelector(".conversation-search");
    const first = wsMenu.querySelector(".chat-session-item");
    const add = wsMenu.querySelector(".chat-session-new-btn");
    if (event.shiftKey) {
      if (key === "Tab" && target === tab) {
        event.preventDefault();
        closeChatSessionMenu(true);
      }
      return;
    }
    if (target === tab) {
      const tabs = Array.from(wsMenu.querySelectorAll(".chat-ws-tab"));
      const index = categoryIndex(key, tabs.indexOf(target), tabs.length);
      if (index >= 0) { event.preventDefault(); tabs[index].click(); }
      else if (key === "ArrowDown" && option) { event.preventDefault(); focusItem(option); }
    } else if (target.matches(".chat-ws-target")) {
      const targets = Array.from(wsMenu.querySelectorAll(".chat-ws-target"));
      const current = targets.indexOf(target);
      if (key === "ArrowLeft" || (key === "ArrowUp" && current === 0)) {
        event.preventDefault();
        focusItem(tab);
      } else if (key === "ArrowRight") {
        event.preventDefault();
        focusItem(search || first || add);
      } else {
        const index = navigationIndex(key, current, targets.length);
        if (index >= 0) { event.preventDefault(); targets[index].click(); }
      }
    } else if (target !== search && key === "ArrowLeft") {
      event.preventDefault();
      focusItem(option || tab);
    } else if (target === add && (key === "ArrowDown" || key === "ArrowUp")) {
      event.preventDefault();
      focusItem(key === "ArrowDown" ? search || first || wsMenu.querySelector(".mini-btn") : option || tab);
    }
  }

  if (wsWrap && wsBtn && wsMenu) {
    wsWrap.addEventListener("pointerenter", () => openChatSessionMenu(true));
    wsWrap.addEventListener("pointerleave", () => closeChatSessionMenu(false));
    wsMenu.addEventListener("keydown", onMenuKey);
    wsMenu.addEventListener("focusin", () => { hoverOnly = false; });
    wsBtn.addEventListener("keydown", event => {
      if (editingComposition(event) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (!["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) return;
      event.preventDefault();
      if (!event.repeat) openChatSessionMenu();
    });
    wsBtn.addEventListener("click", () => {
      if (wsMenu.hidden || hoverOnly) openChatSessionMenu();
      else closeChatSessionMenu(true);
    });
    document.addEventListener("focusin", event => {
      if (!wsMenu.hidden && !wsWrap.contains(event.target)) closeChatSessionMenu(true);
    });
    document.addEventListener("pointerdown", event => {
      if (!wsWrap.contains(event.target)) closeChatSessionMenu(true);
    });
    window.addEventListener("resize", positionChatSessionMenu);
  }
  return { renderChatSessionMenu, closeChatSessionMenu };
}
