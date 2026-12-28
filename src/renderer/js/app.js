import { createFileEditor } from './file-editor.mjs';
import { initChatScroll } from './chat-scroll.mjs';
import { mountHistoryPager } from './history-pager.mjs';
import { initHistoryRail } from './history-rail.mjs';
import { initTooltips } from './tooltips.mjs';
import { createThemeMotion } from './theme-motion.mjs';
import { fileIconFor } from './file-icons.mjs';
import { formatFileSize } from './file-size.mjs';
import { createSessionPreviewState } from './session-preview-state.mjs';
import { createComposerDrafts } from './composer-drafts.mjs';
import { createQueueOrder } from './queue-order.mjs';
import { syncConversationSelection } from './conversation-selection.mjs';
import { mountConversationList, mountRunningIndicator } from './conversation-list.mjs';
import { createConversationMotion } from './conversation-motion.mjs';
import { resolvePreviewPath } from './preview-path.mjs';
import { mountPDFPreview } from './pdf-preview.mjs';
import { modelIcon } from './model-icon.mjs';
import { createThinkingSlider } from './thinking-slider.mjs';
import { loadPDFTextModule } from './pdf-text-layer.mjs';
import { renderDelimitedTable } from './csv-preview.mjs';
import { previewEmpty, initPreviewClock } from './preview-empty.mjs';
import { artifactPath, replyArtifacts, decorateArtifactCard, filterArtifactPlayback } from "./artifacts.mjs";
import { initAppUpdates } from './app-updates.mjs';
import { initProxySettings } from './proxy-settings.mjs';
import { initThemePreviews } from './theme-previews.mjs';
import { initReleaseHistory } from './release-history.mjs';
import { initStartupProgress, waitForStartupFrame } from './startup.mjs';
import { createLayoutMotion } from './layout-motion.mjs';
import { createModalMotion } from './modal-motion.mjs';
import { websiteURL, websiteAddress, renderWebsiteCards, mountWebsiteBrowser } from './website-preview.mjs';
import { userMessageFiles, userMessageParts } from "./user-message.mjs";
import { initEnvironmentSettings } from "./environment-settings.mjs";
import { initVideoSettings } from "./video-settings.mjs";
import { initLiveSettings } from './live-settings.mjs';
import { initLiveCall } from './live-call.mjs';
import { mountVideoConfirmation } from "./video-confirmation.mjs";
import { initVideoHistory } from './video-history.mjs';
import { initDigitalHuman } from './digital-human.mjs';
import { initSidebarHeight } from './sidebar-height.mjs';
import { initResponsiveLayout } from './responsive-layout.mjs';
import { initGitRepositories, renderGitStatusBadges } from './git-repositories.mjs';
import { createWorkspaceMemory } from './workspace-memory.mjs';
import { OutputRate } from './output-rate.mjs';
import { createQuotaRefreshQueue } from './quota-refresh.mjs';
import { toolIcon, thinkingIcon, turnChevron } from './tool-icons.mjs';
import { attachCompactionSummary, formatCompactionStats } from './compaction-summary.mjs';
import { wireToolDetails, setToolDetailsOpen, updateToolDetailsArgs, renderToolResult, MAX_TOOL_OUTPUT } from './tool-details.mjs';
import { TurnCost } from './turn-cost.mjs';
import { mountSubagentPanel } from './subagent-panel.mjs';
import { subagentUsageMessages } from '../../shared/subagent-usage.mjs';
import { mountImageProgress } from './image-progress.mjs';
import { mountVideoProgress } from './video-progress.mjs';
import { initWelcome } from './welcome.mjs';
import { initNextPrompt } from './next-prompt.mjs';
import { createServerUI } from './server-ui.mjs';
import { formatQuotaShort, createQuotaUI } from './quota-ui.mjs';
import { FOLDER_IC, createFileTree } from './file-tree.mjs';
import { createAuthModal } from './auth-modal.mjs';
import { createPackagePanel, createPackageState } from './package-panel.mjs';
import { createSettingsModels } from './settings-models.mjs';
import { createBuiltinPanel } from './builtin-panel.mjs';
import { matchesSkillQuery } from '../../shared/builtin-skill-info.mjs';
import { desktopActivity } from '../../shared/desktop-activity.mjs';
import { createUsagePanel } from './usage-panel.mjs';
import { createWorkspaceMenu } from './workspace-menu.mjs';
import { collectConversationImages, earlierConversationImages } from './image-gallery.mjs';
/* ============================================================
   Pi Halo — app orchestration (v2, hardened)
   Maps pi SDK session events onto the celestial UI.
   Event truths verified against pi 0.84.4:
   - message_start/end fire for user AND assistant messages
   - assistant message carries stopReason / errorMessage
   - agent_end carries willRetry; retry loop ends with agent_settled
   ============================================================ */
/** @template {string} K @param {K} s @param {ParentNode} [el] */
const $ = (s, el = document) => /** @type {AppElements[K]} */ (el.querySelector(s));
/** @template {string} K @param {K} s @param {ParentNode} [el] */
const $$ = (s, el = document) => /** @type {AppElements[K][]} */ ([...el.querySelectorAll(s)]);
initTooltips();
const fileEditor = createFileEditor({ api: window.halo, body: $('#pvBody'), status: $('#fileEditStatus'),
  notify: (...args) => toast(...args) });
const conversationMotion = createConversationMotion();
const themeMotion = createThemeMotion({ applyTheme });
const sessionPreviewState = createSessionPreviewState(localStorage);
let environmentSettings;
let chatScroll;
let historyRail;
let videoSettings;
// A user can open Settings before the first idle frame. Both paths must
// refresh the same controller without registering duplicate IPC listeners.
function getEnvironmentSettings() {
  return environmentSettings ??= initEnvironmentSettings();
}
function getVideoSettings() {
  return videoSettings ??= initVideoSettings();
}
let proxySettings;
let liveSettings;
let digitalHuman;
let gitRepositoriesUI;
let projectRows = [];
let repoProjects = [];
let serverItems = [];
let serverConversations = [];

/* ---- 渲染层常量（与主进程 LIMITS 对应，收敛魔法数字） ---- */
const CONFIRM_RESET_MS = 2600;        // 两步删除确认：未二次确认时恢复的毫秒数
const TRUNC_TOOL_ARG = 240;           // 工具参数展示截断长度（由 CSS text-overflow 负责视口裁剪）
const IMG_DOWNSCALE = { maxBytes: 400 * 1024, maxEdge: 1600, quality: 0.85 }; // 附件图片降采样阈值

// 预览帧触摸脚本回报滚动位置（仅接受当前活动预览 iframe 的消息）
window.addEventListener("message", (e) => {
  const frame = document.querySelector("#pvBody iframe");
  if (!(frame instanceof HTMLIFrameElement) || e.source !== frame.contentWindow) return;
  const d = e.data;
  if (!d || typeof d !== "object") return;
  if (d.__haloScroll) window.__haloTouchState = d.__haloScroll;
  if (d.__haloOs) window.__haloOs = d.__haloOs;
});

const S = {
  state: null,
  streaming: false,
  usageDays: 7,
  usageCache: new Map(),      // days -> 统计结果（切换天数避免重复扫描）
  activeTools: new Map(),     // toolCallId -> name, in start order
  retrying: false,
  files: [],                  // local file attachments [{name, path, size}]
  images: [],                 // pending attachments [{name, mediaType, data}]
  composerRevision: 0,        // protects a newer text/attachment draft from delayed send failures
  nextPrompt: null,
  models: [],
  resources: { skills: [], prompts: [], extensions: [] },
  assistant: null,            // current per-message body inside the turn container
  turn: null,                 // Claude-style turn block: one avatar, content flows downward
  assistantText: "",
  thinking: null,
  thinkStreamed: false,
  toolCards: new Map(),       // toolCallId -> {card, outEl, descEl, path, startedAt, toolName}
  queued: { steering: [], followUp: [], steeringAttachments: [], followUpAttachments: [] },
  previewMode: "render", // 预览模式：render（渲染页面）| source（源代码）
  sessions: [],
  renderQueued: false,
  pendingRestore: false,      // 核心就绪后待执行的会话恢复
  /* workspace / preview */
  activity: [],               // [{path, tool, time, diff}]
  treeData: null,
  expanded: new Set(),        // expanded folder paths
  selectedFile: null,
  previewFile: null,
  queuedPreview: null,
  treeTimer: null,
  quota: { provider: null, data: null },   // 当前模型剩余额度（每个工具步骤结束后动态刷新）
  creating: null,             // { parent: string|null, kind: "file"|"dir" } 行内新建状态
  sessionSwitchSeq: 0,        // 丢弃快速切换产生的过期恢复结果
  historyHost: null,
  historyPager: null,
  switchingSession: false,   // 切换期间由历史快照接管，避免旧会话事件串入新视图
};
const composerDrafts = createComposerDrafts({
  input: $("#input"), state: S,
  render() { renderAttachments(); autoGrow(); },
});

/* ---------- theme: 黑 / 白 ---------- */
function applyTheme(t, { persist = true } = {}) {
  const solid = window.HALO_SOLID_THEMES || {};
  const wallpapers = window.HALO_THEME_PALETTES || {};
  const selected = Object.hasOwn(solid, t) || Object.hasOwn(wallpapers, t) || t === 'light' || t === 'dark' ? t : 'light';
  document.documentElement.dataset.theme = solid[selected] || wallpapers[selected] || selected;
  document.documentElement.dataset.palette = Object.hasOwn(solid, selected) ? selected : '';
  document.documentElement.dataset.wallpaper = Object.hasOwn(wallpapers, selected) ? selected : '';
  if (persist) { try { localStorage.setItem("halo-theme", selected); } catch {} }
  document.dispatchEvent(new CustomEvent("themechange"));
}

/* ============================================================
   boot
   ============================================================ */
document.addEventListener("DOMContentLoaded", () => {
  $('#pvBody').innerHTML = previewEmpty();
  initPreviewClock($('#pvBody'));
  try {
  document.body.classList.add("enter");
  wireUI();
  chatScroll = initChatScroll();
  historyRail = initHistoryRail(S, toast);
  initResponsiveLayout({ onToggleSidebar: toggleSidebar, onChange: () => { void syncPreviewMotion(); } });
  initSidebarHeight();
  initAppUpdates({notify:toast});
  proxySettings = initProxySettings();
  initReleaseHistory();
  wirePi();
  initStartupProgress({ onRetry: restoreInitialWorkspace });
  // Install listeners before notifying main. Core loading runs behind the launch window.
  S.pendingRestore = true;
  requestAnimationFrame(() => {
    void window.halo.rendererReady?.().catch(() => {});
    // Settings/account/network work can wait until the first interactive frame.
    const background = () => {
      getEnvironmentSettings();
      updateAuthSummary();
      void gitRepositoriesUI?.loadLocal?.().catch(() => {});
    };
    if (window.requestIdleCallback) window.requestIdleCallback(background, { timeout: 2000 });
    else setTimeout(background, 0);
  });
  initServerUI();
  gitRepositoriesUI = initGitRepositories({ api: window.halo, context: () => S.state, modalMotion,
    onOpenProject: openGitProject,
    onRemoveLocal: async target => {
      if (S.switchingSession) throw Error('正在切换会话，请稍后重试');
      if (fileEditor.hasUnsavedIn(target.expectedPath)) throw Error('此仓库有文件尚未保存，请先保存再移除');
      await removeWorkspaceItem(() => window.halo.gitRepositoryRemoveLocal(target), null, true);
    },
    renderLocalProjects: (container, repositories, onManage, actions = {}) => {
      const projects = repositories.map(repository => ({
        cwd: repository.localPath, sessions: [],
        ...projectRows.find(project => normPath(project.cwd) === normPath(repository.localPath)),
        name: repository.displayName || repository.name || repository.fullName.split('/').at(-1),
        active: !S.state?.serverId && normPath(S.state?.cwd) === normPath(repository.localPath),
        repository,
      }));
      repoProjects = projects;
      renderProjectGroups(container, projects, { onManage, ...actions });
      syncWorkspaceLabel();
    },
    onChanged: async cwd => {
      await loadProjects();
      if (normPath(S.state?.cwd) === normPath(cwd)) await loadTree(true);
    },
  });
  void window.halo.getState().then(reply => {
    if (!reply?.ok) throw Error(reply?.error || '无法读取启动状态');
    if (!S.state?.ready || reply.data?.ready) applyState(reply.data);
  }).catch(reportWorkspaceFailure);
  // 对齐分割线：sidebar 登录区顶线与预览区下方设备切换条顶线在同一水平线
  const devicesBar = $(".pv-devices"), modelCard = $("#modelCard");
  if (devicesBar && modelCard && window.ResizeObserver) {
    const syncFoot = () => { modelCard.style.minHeight = devicesBar.offsetHeight + "px"; };
    new ResizeObserver(syncFoot).observe(devicesBar);
    syncFoot();
  }
  } catch (error) {
    console.error('[halo] renderer initialization failed:', error);
    void window.halo.rendererFailed?.(String(error?.message || error));
  }
});

const workspaceMemory = createWorkspaceMemory(localStorage);
let initialWorkspacePromise;
function reportWorkspaceFailure(error) {
  const message = String(error?.message || error);
  void window.halo.workspaceReady?.(message).catch(() => {});
  toast(message, 'err');
}
function restoreInitialWorkspace() {
  if (initialWorkspacePromise) return initialWorkspacePromise;
  S.pendingRestore = false;
  initialWorkspacePromise = (async () => {
    const reply = await window.halo.getState();
    if (!reply?.ok) throw Error(reply?.error || '无法读取会话状态');
    const state = S.state?.ready ? S.state : reply.data;
    if (!state?.ready) { S.pendingRestore = true; return; }
    // Restore once even if a ready event races the initial state request.
    applyState(state);
    void loadModels().catch(() => {});
    // Read the project index once, after the saved workspace is restored.
    await Promise.all([loadSessions({ refreshProjects: false }), loadResources()]);
    await restoreWorkspace();
    await Promise.all([loadTree(true), loadProjects()]);
    // Yield for layout without waiting a full throttled hidden-window frame.
    await waitForStartupFrame();
    await window.halo.workspaceReady?.();
  })().catch(reportWorkspaceFailure).finally(() => { initialWorkspacePromise = null; });
  return initialWorkspacePromise;
}

/* ============================================================
   state application
   ============================================================ */
let browsingServerId = null, portPreviewRequest = 0;
let selectedPortKey = null;
let previewService = null;
async function openWebsite(value, { reveal = true } = {}) {
  const url = websiteURL(value); if (!url) return;
  if (reveal && window.innerWidth < 1120 && !await ensurePreviewWidth()) return;
  document.querySelector('.term-open')?.classList.remove('term-open');
  $('#btnTerm').classList.remove('active');
  closePreviewAddress();
  if (reveal) setPreviewCollapsed(false);
  sessionPreviewState.rememberTarget({ kind: "website", url });
  const request = ++portPreviewRequest;
  S.previewFile = null; selectedPortKey = null; updatePortSelection();
  previewService = {kind:'website', url, status:'loading'};
  fileEditor.detach(); $('#btnOpenFile').hidden = true; $('#pvMode').hidden = true;
  $('#btnBrowser').classList.add('active');
  $('#btnBrowser').title = '退出浏览器预览';
  $('#btnBrowser').setAttribute('aria-label', '退出浏览器预览');
  $('#pvName').textContent = new URL(url).hostname;
  mountWebsiteBrowser($('#pvBody'), url, state => {
    if (request !== portPreviewRequest) return;
    Object.assign(previewService, state, {status:'loaded'});
    if (websiteURL(state.url)) sessionPreviewState.rememberTarget({ kind: 'website', url: state.url });
    $('#pvName').textContent = state.title || new URL(state.url).hostname;
  }, mediaPreviewShell);
}
window.__haloOpenWebsite = async (sessionId, value) => {
  if (S.state?.sessionId !== sessionId) throw new Error('会话已切换');
  await openWebsite(value);
  return { opened: S.state?.sessionId === sessionId && previewService?.kind === 'website' && previewService.url === websiteURL(value) };
};
document.addEventListener('click', event => {
  if (!(event.target instanceof Element)) return;
  const link = event.target.closest('.md a[href], .md-view a[href]');
  if (!(link instanceof HTMLAnchorElement)) return;
  const href = link.getAttribute('href') || '';
  if (href.startsWith('halo-preview://local/')) {
    event.preventDefault();
    let target;
    try {
      const decoded = href.slice(21).split('/').map(decodeURIComponent).join('/');
      target = resolvePreviewPath(decoded, S.state?.cwd);
    } catch { target = null; }
    if (!target) { toast('文件路径无效', 'err'); return; }
    void (async () => {
      try {
        const checked = await window.halo.artifactFiles([target]);
        if (checked?.ok && !checked.data?.length) {
          toast(`文件不存在，可能已被重命名、移动或删除：${target.split(/[\\/]/).pop() || target}`, 'err');
          return;
        }
        await setPreview(target, true);
        saveWorkspace();
      } catch (err) {
        toast(`预览失败：${err?.message || '文件无法打开'}`, 'err');
      }
    })();
    return;
  }
  if (!websiteURL(link.href)) return;
  event.preventDefault(); openWebsite(link.href);
});
function currentPreviewContext() {
  if (S.previewFile) return {kind:'file', file:S.previewFile};
  if (!previewService) return null;
  const context = {...previewService, device:currentPreviewDevice()};
  try {
    const guest = /** @type {AppWebview} */ (document.querySelector('#pvBody webview'));
    if (guest) {context.url=guest.getURL(); context.title=guest.getTitle(); context.guestId=guest.getWebContentsId();}
  } catch { /* Navigation may still be loading. */ }
  return context;
}
// Host-owned bridge: preview pages cannot provide targets or execute host code.
window.__haloPreviewTarget = () => {
  const element = /** @type {AppWebview | HTMLIFrameElement} */ (document.querySelector('#pvBody webview, #pvBody iframe'));
  if (!element) return null;
  const r = element.getBoundingClientRect();
  const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  const visible = r.width > 5 && r.height > 5 && r.x >= 0 && r.y >= 0
    && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 && top === element;
  let guestId = null, url = element.src;
  if (!(element instanceof HTMLIFrameElement)) {
    try { guestId = element.getWebContentsId(); url = element.getURL(); } catch { return null; }
  }
  return {sessionId:S.state?.sessionId, visible, guestId, url,
    rect:{x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height)}};
};
window.__haloPreviewActivity = value => {
  document.getElementById('previewAgentPointer')?.remove();
  if (!value) return;
  const pointer = document.createElement('div');
  pointer.id = 'previewAgentPointer';
  pointer.style.cssText = `position:fixed;left:${value.x}px;top:${value.y}px;z-index:9999;pointer-events:none;color:#6366f1;filter:drop-shadow(0 2px 4px #0005)`;
  pointer.innerHTML = '<svg width="28" height="32" viewBox="0 0 28 32" fill="currentColor" stroke="white" stroke-width="1.5"><path d="M3 2v24l7-6 5 10 5-3-5-9h10z"/></svg><span style="position:absolute;left:24px;top:20px;white-space:nowrap;background:#3730a3;color:white;padding:4px 8px;border-radius:6px;font-size:11px">AI 操作中 · 可点击聊天停止</span>';
  document.body.append(pointer);
};
// Run once after the retry loop settles, including background sessions on this server.
function refreshCompletedPreview({event, sessionId, serverId}) {
  if (event?.type !== "agent_settled") return;
  if (previewService) {
    const remoteServer = serverId && serverId === previewService.serverId;
    if (!remoteServer || S.switchingSession) return;
    const guest = /** @type {AppWebview} */ (document.querySelector('#pvBody webview'));
    if (!guest) return;
    try {
      guest.reloadIgnoringCache();
      previewService.status = 'loading';
    } catch { /* The preview may have been detached during navigation. */ }
    return;
  }
  if (!serverId && sessionId === S.state?.sessionId && !S.switchingSession && S.previewFile) {
    void setPreview(S.previewFile, true, { reveal: false });
  }
}
const {
  updatePortSelection,
  refreshServers,
  connectServer,
  startNewServerSession,
  closeServerMenus,
  initServerUI,
} = createServerUI({
  $, $$, S, esc, toast, openModal, closeModal, fileEditor,
  normPath: (p) => normPath(p),
  previewUsesTouch: (...args) => previewUsesTouch(...args),
  sessionNotDeleted: (session) => sessionNotDeleted(session),
  ensurePreviewWidth, setPreviewCollapsed, addConversationFold, applyState,
  restoreHistory, loadSessions, loadResources, removeWorkspaceItem, setConversationWaiting,
  clearChat, loadQuota, finishSessionSwitch, openSession, requestDeleteSession,
  conversationActions, syncSessionDeleteControls,
  onServersRefreshed: (conversations = [], items = []) => {
    serverConversations = conversations;
    if (Array.isArray(items)) serverItems = items;
    syncWorkspaceLabel();
  },
  stateRef: {
    getBrowsingServerId: () => browsingServerId,
    setBrowsingServerId: (v) => { browsingServerId = v; },
    getSelectedPortKey: () => selectedPortKey,
    setSelectedPortKey: (v) => { selectedPortKey = v; },
    getPreviewService: () => previewService,
    setPreviewService: (v) => { previewService = v; },
    getPortPreviewRequest: () => portPreviewRequest,
    bumpPortPreviewRequest: () => ++portPreviewRequest,
  },
});

function resolveWorkspaceInfo(st = S.state) {
  if (!st) return { name: "", folder: "", kind: "project" };
  const folder = st.cwd ? (st.cwd.split(/[\\/]/).filter(Boolean).pop() || st.cwd) : "";
  if (st.serverId) {
    const serverName = serverItems.find(s => s.id === st.serverId)?.name
      || document.querySelector(`.server-group[data-server-id="${CSS.escape(st.serverId)}"] .server-group-toggle span`)?.textContent;
    return { name: serverName || st.projectName || folder, folder: "", kind: "server" };
  }
  if (st.cwd) {
    const key = normPath(st.cwd);
    const repo = repoProjects.find(project => normPath(project.cwd) === key);
    if (repo?.name) return { name: repo.name, folder, kind: "repo" };
    const project = projectRows.find(item => normPath(item.cwd) === key);
    if (project?.name) return { name: project.name, folder, kind: project.kind === 'repository' ? "repo" : "project" };
  }
  return { name: st.projectName || folder, folder, kind: "project" };
}

const { renderChatSessionMenu, closeChatSessionMenu } = createWorkspaceMenu({
  $, startNewInTarget, enterTargetWorkspace, refreshServers,
  getContext: () => ({
    state: S.state, sessions: S.sessions, projectRows, repoProjects, serverItems,
    serverConversations, normPath, sessionNotDeleted,
  }),
  refreshRepositories: () => gitRepositoriesUI?.loadLocal?.(),
  refresh() {
    void refreshServers();
    void gitRepositoriesUI?.loadLocal?.();
    // loadSessions already requests the project index.
    if (S.state?.serverId) void loadProjects();
    else void loadSessions();
  },
  async onSelect(target, session) {
    if (target.category === 'server') browsingServerId = target.id;
    await openSession(session.file);
    if (target.category === 'server') void refreshServers();
  },
});

async function startNewInTarget(target) {
  closeChatSessionMenu(true);
  if (!target || target.missing) {
    if (target?.missing) toast("项目目录不存在，可能已被移动或删除", "err");
    return;
  }
  if (target.category === "server") {
    if (!target.connected && !(target.sessions?.length)) {
      await connectServer(target.server);
    } else {
      await startNewServerSession(target.id);
    }
    return;
  }
  const isRegistered = projectRows.some(p => normPath(p.cwd) === normPath(target.cwd));
  if (target.category === "repo" && !isRegistered && !(target.sessions?.length)) {
    await openGitProject(target.cwd);
    return;
  }
  collapsedProjects.delete(normPath(target.cwd));
  saveProjectFolds();
  await newSession(target.cwd);
  $("#input").focus();
}

async function enterTargetWorkspace(target) {
  closeChatSessionMenu(true);
  if (!target || S.switchingSession) return;
  if (target.missing) {
    toast("项目目录不存在，可能已被移动或删除", "err");
    return;
  }
  if (target.category === "server") {
    await connectServer(target.server);
    return;
  }
  if (target.category === "repo") {
    await openGitProject(target.cwd);
    return;
  }
  if (S.state?.serverId || normPath(S.state?.cwd) !== normPath(target.cwd)) {
    await switchProject(target.cwd);
  }
}

function syncWorkspaceLabel(st = S.state) {
  const { name, kind } = resolveWorkspaceInfo(st);
  if (!name) return;
  const title = st?.cwd || name;
  const sp = $("#sessionProjectName");
  if (sp) { sp.textContent = name; sp.title = title; }
  const group = $("#chatWorkspaceGroup");
  if (group) group.hidden = false;
  const ws = $("#chatWorkspace");
  if (ws) {
    ws.dataset.kind = kind;
    const wsName = $("#chatProjectName");
    if (wsName) wsName.textContent = name;
  }
  const addBtn = $("#btnChatNewSession");
  if (addBtn) {
    const label = `在「${name}」新建对话`;
    addBtn.title = label;
    addBtn.setAttribute("aria-label", label);
  }
  const menu = $("#chatSessionMenu");
  if (menu && !menu.hidden) renderChatSessionMenu();
}

function applyState(st) {
  document.documentElement.dataset.projectCwd = st?.cwd || "";
  if (!st) return;
  composerDrafts.activate(st);
  const previewState = sessionPreviewState.activate(st);
  if (previewState) resetPreview();
  S.state = st;
  if (!st.isCompacting) $("#messages > .compaction-observed")?.remove();
  if (previewState) {
    setPreviewCollapsed(previewState.collapsed, { remember: false });
    const target = previewState.target;
    if (target?.kind === 'file' && typeof target.file === 'string') {
      S.previewMode = target.mode === 'source' ? 'source' : 'render';
      void setPreview(target.file, true, { reveal: false }).catch(() => {});
    } else if (target?.kind === 'website' && typeof target.url === 'string') {
      void openWebsite(target.url, { reveal: false }).catch(() => {});
    }
  }
  syncConversationSelection(st.sessionFile);
  document.dispatchEvent(new Event("projectstatechange"));
  if (st.ready) saveWorkspace();
  syncWorkspaceLabel(st);
  const m = st.model;
  const modelName = m?.name && m.name !== "unknown" ? m.name : "";
  $("#modelChipName").textContent = modelName || (st.ready ? "配置模型" : "模型");
  const chip = $("#btnModel");
  const provider = modelName ? m?.provider || '' : '';
  if (provider !== (chip.dataset.provider || '')) {
    chip.dataset.provider = provider;
    chip.querySelector('.model-icon')?.remove();
    chip.querySelector('.ic').toggleAttribute('hidden', !!provider);
    if (provider) chip.prepend(modelIcon(provider));
  }
  chip.title = provider ? modelName + ' · ' + provider : modelName || "选择模型或添加账户";

  thinking.sync(st);

  renderStats(st.usage);
  if ($('#usageDetailModal').classList.contains('show')) syncUsageAccount();
  refreshTurnCosts(st.billingFx);

  const ready = !!st.ready;
  $("#btnSend").disabled = !ready;
  $("#btnSend").classList.toggle("dim", !ready);

  // 焦点会话是唯一真源。不能与旧的本地 streaming 状态取 OR，否则从运行中的
  // 会话切到空闲会话后仍会把“发送”误判成排队，导致第二个会话无法启动。
  setStreamingUI(!!st.isStreaming);

  if (st.ready && S.pendingRestore) {
    S.pendingRestore = false;
    void restoreInitialWorkspace();
  }
}

/* 当前模型的剩余额度：每分钟、新建对话、切模型及操作结束时刷新。 */
const quotaRefresh = createQuotaRefreshQueue({
  request: (provider, force) => window.halo.modelQuota(provider, force).catch(() => null),
  currentProvider: () => S.state?.model?.provider || null,
  apply: (provider, data) => { S.quota = { provider, data }; renderQuotaChip(); syncUsageAccount(true); },
});
function loadQuota(provider, force = false) {
  if (!provider) return;
  if (S.quota.provider === provider && !force) return;
  if (!window.halo?.modelQuota) return;
  return quotaRefresh.enqueue(provider, force);
}

const { renderQuotaChip, renderStats } = createQuotaUI({ $, S, esc, fmtTokens, loadQuota });

/* "2026-08-29T08-06-20-270Z_01a04c89-…" -> "08-29 08:06 · a04c89" */
function friendlySession(file) {
  const m = file.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})/);
  const uid = (file.match(/([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i) || [])[1];
  if (m && uid) return `${m[2]}-${m[3]} ${m[4]}:${m[5]} · ${uid.slice(0, 6)}`;
  if (m) return `${m[2]}-${m[3]} ${m[4]}:${m[5]}`;
  return file.length > 28 ? file.slice(0, 25) + "…" : file;
}

function fmtTokens(n) {
  n = n || 0;
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "k";
  return String(n);
}

function setStreamingUI(v) {
  if (v) S.nextPrompt?.dismiss();
  S.streaming = v;
  syncQueueActions();
  chatScroll?.setStreaming(v);
  $("#btnSend").classList.toggle("streaming", v);
  $("#btnSend").title = v ? "中止 (Esc)" : "发送";
  if (v) startStatusTicker();
  else stopStatusTicker();
  updateTurnStatus();
}

/* 工具执行和长思考期间允许静默，通过步骤计时反映进度。 */

/* ============================================================
   pi event stream -> UI
   ============================================================ */
function wirePi() {
  // lightweight diagnostics: real-link event tracing (visible via CDP)
  window.__piDebug = { count: 0, types: [], ignored: 0 };
  window.halo.onPiEvent(({ sessionId, serverId, event, seq }) => {
    try {
      window.__piDebug.count++;
      window.__piDebug.types.push(event?.type);
      if (window.__piDebug.types.length > 200) window.__piDebug.types.shift();
    } catch {}
    refreshCompletedPreview({event, sessionId, serverId});
    handlePiEvent(event, sessionId, seq);
  });
  // debug/test hook: inject synthetic events without the main process
  window.__haloDispatch = (event, sessionId, seq) => handlePiEvent(event, sessionId, seq);
  window.__haloRestoreView = async (view) => {
    ++S.sessionSwitchSeq;
    S.switchingSession = true;
    setConversationWaiting(true);
    await restoreHistory(view);
    finishSessionSwitch();
  };
  window.__renderUserMsg = renderUserMsg;
  window.__mdRender = mdRender; // 调试/验证钩子
  window.halo.onState((st) => applyState(st));
  window.halo.onError?.((e) => toast(e?.message || "发生错误", "err"));
  window.halo.onWinState?.(({ maximized }) => {
    $("#winMax").title = maximized ? "还原" : "最大化";
    $("#winMax").classList.toggle("maxed", maximized);
  });
  // 项目内文件变化（含外部编辑器修改）→ 防抖刷新文件树与本地仓库状态
  window.halo.onTreeChanged?.(() => {
    scheduleTreeRefresh();
    gitRepositoriesUI?.notifyWorkspaceChanged();
  });
}

/* 后台会话事件刷新：仅更新左侧会话列表的运行徽标，不打扰当前视图 */
const refreshSessionsDebounced = debounce(() => { try { loadSessions(); refreshServers(); } catch {} }, 180);

let pendingSessionEvents = [];
let restoredEventSeq = 0;
const quotaRefreshedTools = new Set();
function handlePiEvent(event, sessionId, seq) {
  if (!event) return;
  // Background text deltas must not postpone another session's start/end refresh.
  const lifecycle = event.type === "agent_start" || event.type === "message_start" ||
    event.type === "message_end" || event.type === "agent_end" || event.type === "agent_settled" ||
    event.type === "compaction_start" || event.type === "compaction_end";
  if (S.switchingSession) {
    pendingSessionEvents.push({ event, sessionId, seq });
    if (lifecycle) refreshSessionsDebounced();
    return;
  }
  // 多会话并发：只渲染焦点会话的事件；其他会话事件仅刷新列表运行状态
  if (sessionId && S.state?.sessionId && sessionId !== S.state.sessionId) {
    window.__piDebug.ignored++;
    if (lifecycle) refreshSessionsDebounced();
    return;
  }
  if (seq && seq <= restoredEventSeq) return;
  // 焦点/后台会话的生命周期变化 → 刷新左侧运行徽标（message_start 时新会话落盘进列表）
  if (lifecycle) refreshSessionsDebounced();
  switch (event.type) {
      case "extension_notice": {
        const note = document.createElement("div");
        note.className = "extension-notice";
        const label = document.createElement("div");
        label.className = "extension-notice-label";
        label.textContent = event.level === "error" ? "指令错误" : "扩展通知";
        const pre = document.createElement("pre");
        pre.textContent = String(event.message || "").replace(/\x1b\[[0-9;]*m/g, "");
        note.append(label, pre);
        $("#messages").appendChild(note);
        scrollDown();
        break;
      }
      case "message_start": onMessageStart(event.message); break;
      case "message_update": onMessageUpdate(event.assistantMessageEvent, event.stepAt); break;
      case "message_end": onMessageEnd(event.message, event.outputRate, event.stepAt); break;

      case "tool_execution_start": onToolStart(event); break;
      case "tool_execution_update": onToolUpdate(event); break;
      case "desktop_progress": {
        const rec = S.toolCards.get(event.toolCallId);
        if (rec && typeof event.message === 'string' && S.turn?.contains(rec.card) &&
            setDesktopProgress(rec, event.message)) updateTurnStatus();
        break;
      }
      case "tool_execution_end":
        onToolEnd(event);
        if (!event.toolCallId || !quotaRefreshedTools.has(event.toolCallId)) {
          if (event.toolCallId) quotaRefreshedTools.add(event.toolCallId);
          loadQuota(S.state?.model?.provider, true);
        }
        break;

      case "agent_start":
        quotaRefreshedTools.clear();
        S.retrying = false;
        S.activeTools.clear();
        setStreamingUI(true);
        ensureTurn();
        updateTurnStatus();
        break;
      case "agent_end":
        S.activeTools.clear();
        finalizeMessage();
        if (event.willRetry || S.queued.steering.length) setStreamingUI(true);
        else { setStreamingUI(false); finalizeTurn(); }
        refreshState();
        break;

      case "auto_retry_start":
        S.retrying = true;
        setStreamingUI(true);
        break;
      case "auto_retry_end":
        S.retrying = false;
        if (event.finalError === 'Retry cancelled' && S.queued.steering.length) break;
        if (!event.success) {
          setStreamingUI(false);
          renderFatalError(event.finalError || "请求失败");
          loadSessions();
        }
        break;
      case "agent_settled":
        S.activeTools.clear();
        S.retrying = false;
        setStreamingUI(false);
        finalizeMessage();
        finalizeTurn();
        refreshState();
        loadSessions();
        // 没有工具步骤的回合也刷新；补齐最后一步可能尚未结算的额度。
        loadQuota(S.state?.model?.provider, true);
        quotaRefreshedTools.clear();
        gitRepositoriesUI?.notifyWorkspaceChanged();
        if (!event.aborted) S.nextPrompt?.schedule(sessionId, seq);
        break;

      case "queue_update": {
        if (event.steering?.length || event.followUp?.length) S.nextPrompt?.dismiss();
        S.queued = { steering: event.steering || [], followUp: event.followUp || [],
          steeringAttachments: event.steeringAttachments || [], followUpAttachments: event.followUpAttachments || [], revision: event.revision };
        renderQueue();
        break;
      }
      case "compaction_start": if (event.reason !== 'manual') toast("正在压缩上下文…", ""); break;
      case "compaction_end":
        $("#messages > .compaction-observed")?.remove();
        if (event.reason !== 'manual' && S.turn && event.result?.usage) {
          (S.turn.__turnCost ||= new TurnCost()).add({ provider: S.state?.model?.provider,
            model: S.state?.model?.id, timestamp: Date.now(), usage: event.result.usage, content: 'auto-compaction' });
        }
        refreshState();
        if (event.reason !== 'manual') toast(event.errorMessage || (event.aborted ? '上下文压缩已取消' : '上下文已压缩 ✓'), event.errorMessage ? 'err' : event.aborted ? '' : 'ok');
        break;
      case "auth_event": onAuthEvent(event); break;
  }
}

async function refreshState() {
  const st = await window.halo.getState();
  if (st?.data) applyState(st.data);
}

/* ---- Claude-style turn block ----
 * 一轮回答一个块：头像只出现一次，正文（无气泡）/ 思考（折叠行）/ 工具（轻量行）
 * 按时间顺序连排向下。 */
/** @typedef {Pick<typeof S, 'turn' | 'historyHost' | 'toolCards'>} TurnContext */
/** @param {TurnContext} [context] */
function ensureTurn(context = S) {
  if (context.turn) return context.turn;
  const wrap = /** @type {AppTurn} */ (document.createElement("div"));
  wrap.className = "turn";
  wrap.__texts = []; // 本轮各段原始文本
  wrap.__startedAt = Date.now();
  wrap.innerHTML = `
    <div class="turn-status" hidden>
      <span class="pi-orb" aria-hidden="true"><svg viewBox="0 0 32 32"><circle class="orbit-track" cx="16" cy="16" r="13"/><g class="orbit-outer"><path d="M16 3a13 13 0 0 1 11.26 6.5 M27.26 22.5A13 13 0 0 1 16 29 M4.74 22.5a13 13 0 0 1 0-13"/><circle class="orbit-satellite" cx="16" cy="3" r="1.5"/></g><g class="orbit-inner"><ellipse cx="16" cy="16" rx="9" ry="5.5" transform="rotate(-35 16 16)"/><path d="M16 7a9 9 0 0 1 9 9"/></g><path class="orbit-core" d="M16 9.5 18 14l4.5 2-4.5 2-2 4.5-2-4.5-4.5-2 4.5-2Z"/></svg></span>
      <span class="turn-status-copy">
        <b class="turn-status-text">正在思考…</b>
      </span>
    </div>`;
  (context.historyHost || $("#messages")).appendChild(wrap);
  context.turn = wrap;
  if (!context.historyHost) scrollDown();
  return wrap;
}

// A run of steps shares one disclosure. Keep the real cards (including their
// open details and live output) in order, and never group across reply text.
function compactToolTimeline(turn) {
  const latest = [...turn.children].findLast(node => node.matches('.tool, .think'));
  const changed = new Set();
  let archive = null;
  for (const node of Array.from(turn.children)) {
    if (node.matches('.turn-status')) continue;
    if (node.matches('.tool-history')) { archive = node; continue; }
    if (!node.matches('.tool, .think')) { archive = null; continue; }
    if (node.matches('.has-progress-card, .running[data-tool="video_generate"]') || node.querySelector('.video-confirmation')) { archive = null; continue; }
    if (node === latest && !archive && node.matches('.tool')) continue;
    if (!archive) {
      archive = document.createElement('details');
      archive.className = 'process-group tool-history';
      archive.innerHTML = `<summary><span class="step-summary"></span><span class="step-duration" hidden></span>${turnChevron}</summary><div class="process-body"></div>`;
      historyStats.set(archive, newStepStats());
      turn.insertBefore(archive, node);
    }
    archive.querySelector('.process-body').appendChild(node);
    recordStep(historyStats.get(archive), node);
    changed.add(archive);
  }
  for (const group of changed) updateToolHistory(group);
}

// Update only the affected card. Recounting every command on each output
// event makes long batches progressively slower.
const historyStats = new WeakMap();
const stepTimings = new WeakMap();
function newStepStats() {
  return { count: 0, commands: 0, photos: 0, names: new Set(), running: new Set(), start: Infinity, end: 0 };
}
function recordStep(stats, card) {
  const timing = stepTimings.get(card);
  if (timing?.start > 0) stats.start = Math.min(stats.start, timing.start);
  if (timing?.end > 0) stats.end = Math.max(stats.end, timing.end);
  if (card.classList.contains('running')) stats.running.add(card);
  if (card.matches('.think')) return;
  const name = card.dataset.tool;
  stats.count++;
  stats.names.add(name);
  if (['bash', 'powershell', 'ssh_exec'].includes(name)) stats.commands++;
  if (card.classList.contains('has-read-image')) stats.photos++;
}
function stepSummary({ count, commands, photos, names }) {
  if (!count) return { icon: thinkingIcon(), label: '已思考' };
  const name = names.size === 1 ? names.values().next().value : 'task';
  let label = `已执行 ${count} 个步骤`;
  if (commands === count) label = `已运行 ${count} 条命令`;
  else if (name === 'web_search') label = `已联网搜索 ${count} 次`;
  else if (name === 'read') label = photos === count ? `已读取 ${count} 张图片` : `已读取文件 ${count} 次`;
  return { icon: toolIcon(commands === count ? 'bash' : name), label };
}

// Measure the group's wall time once, even when multiple tools overlap.
function updateStepDuration(group, now = Date.now()) {
  const stats = historyStats.get(group);
  if (!stats) return;
  const elapsed = (stats.running.size ? now : stats.end) - stats.start;
  const label = group.querySelector('.step-duration');
  label.hidden = !Number.isFinite(elapsed) || elapsed < 0;
  if (label.hidden) return;
  const duration = elapsed < 1000 && !stats.running.size ? '不足1秒' : formatDuration(elapsed / 1000);
  const text = '用时 ' + duration;
  if (label.textContent !== text) label.textContent = text;
}

function updateToolHistory(group, finished = null) {
  const stats = historyStats.get(group);
  if (!stats) return;
  if (finished && stats.running.delete(finished)) {
    if (finished.classList.contains('has-read-image')) stats.photos++;
    stats.end = Math.max(stats.end, stepTimings.get(finished)?.end || 0);
  }
  const current = [...stats.running].at(-1);
  const summary = group.querySelector('.step-summary');
  group.classList.toggle('is-running', !!current);
  group.setAttribute('aria-busy', String(!!current));
  updateStepDuration(group);
  if (current?.matches('.tool')) {
    const name = current.querySelector('.tool-name').textContent;
    const arg = current.querySelector('.tool-arg');
    const target = arg.querySelector('.tool-file-name')?.textContent || arg.textContent;
    summary.textContent = [name, target].filter(Boolean).join(' ');
    summary.title = summary.textContent;
  } else if (current) {
    summary.textContent = stats.count ? stepSummary(stats).label : '思考中…';
    summary.removeAttribute('title');
  } else {
    const { icon, label } = stepSummary(stats);
    summary.innerHTML = icon + esc(label);
    summary.removeAttribute('title');
  }
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total % 3600 / 60);
  const secs = total % 60;
  return [hours ? hours + '小时' : '', minutes ? minutes + '分钟' : '', secs || !total ? secs + '秒' : ''].filter(Boolean).join(' ');
}

function updateVideoArtifactCard(button, file, turn, cwd, hash) {
  if (!button?.classList.contains('artifact-video')) return;
  const results = [...(turn.__videoResults?.values() || [])];
  const result = results.find(item => hash && item.sha256 === hash)
    || results.find(item => (!hash || !item.sha256) && normPath(artifactPath(item.file, cwd) || '') === normPath(file));
  if (!result) return;
  const meta = button.querySelector('.artifact-meta');
  meta.classList.add('artifact-video-details');
  let model = meta.querySelector('.artifact-video-model');
  if (!model) {
    model = document.createElement('span'); model.className = 'artifact-video-model';
    const summary = document.createElement('span'); summary.className = 'artifact-video-summary';
    summary.append(model);
    const mediaInfo = button.querySelector('.artifact-media-info');
    if (mediaInfo) summary.append(mediaInfo);
    const metrics = document.createElement('span'); metrics.className = 'artifact-video-metrics';
    meta.replaceChildren(summary, metrics);
  }
  model.textContent = `${result.provider_name || result.provider} · ${result.model}`;
  const duration = result.timing?.totalMs;
  const validDuration = value => Number.isFinite(value) && value >= 0;
  const time = validDuration(duration) ? `生成用时 ${formatDuration(duration / 1000)}`
    : validDuration(result.__toolDurationMs) ? `工具用时 ${formatDuration(result.__toolDurationMs / 1000)}` : '生成用时未记录';
  const usage = result.usage;
  const amountText = value => new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6, useGrouping: false }).format(value);
  const unitText = unit => unit === 'Credits' ? '积分' : unit || '';
  const cost = usage && Number.isFinite(usage.amount) && usage.amount >= 0
    ? `实际消耗 ${amountText(usage.amount)} ${unitText(usage.unit)}`
    : '平台未返回实际消耗';
  meta.querySelector('.artifact-video-metrics').textContent = `${time} · ${cost}`;
  const stages = [['platformMs', '平台耗时'], ['submissionMs', '提交'], ['generationMs', '生成及查询'], ['downloadMs', '下载']]
    .filter(([key]) => validDuration(result.timing?.[key]))
    .map(([key, label]) => `${label} ${formatDuration(result.timing[key] / 1000)}`);
  const source = { credits_cost: '平台结算积分', cost_usd_x10: '平台结算金额换算（1 美元 = 10 积分）' }[result.billing?.platform?.source];
  const estimate = result.billing?.estimate;
  let billingText = '';
  if (estimate?.available && Number.isFinite(estimate.total) && estimate.total >= 0) {
    billingText = `预估 ${amountText(estimate.total)} ${unitText(estimate.currency)}`;
    if (usage?.unit === estimate.currency && Number.isFinite(usage.amount) && usage.amount >= 0) {
      const delta = Number.isFinite(result.billing.delta) ? result.billing.delta : usage.amount - estimate.total;
      billingText += ` · 实际 ${amountText(usage.amount)} ${unitText(usage.unit)} · 差额 ${delta > 0 ? '+' : ''}${amountText(delta)} ${unitText(usage.unit)}`;
    }
  }
  button.title = [file, `任务 ID：${result.task_id}`, stages.join(' · '),
    source ? `计费来源：${source}` : '', billingText].filter(Boolean).join('\n');
  button.setAttribute('aria-label', `预览视频：${file.split(/[\\/]/).pop()}，${model.textContent}，${time}，${cost}`);
}

function updateImageArtifactCard(button, file, turn, cwd, hash) {
  if (!button?.classList.contains('artifact-image')) return;
  const results = [...(turn.__imageResults?.values() || [])];
  const result = results.find(item => hash && item.sha256 === hash)
    || results.find(item => (!hash || !item.sha256) && normPath(artifactPath(item.file, cwd) || '') === normPath(file));
  if (!result) return;
  const exact = Number.isFinite(result.timing?.totalMs);
  const duration = exact ? result.timing.totalMs : result.__toolDurationMs;
  if (!Number.isFinite(duration) || duration < 0) return;
  let label = button.querySelector('.artifact-image-timing');
  if (!label) {
    label = document.createElement('span'); label.className = 'artifact-image-timing';
    button.querySelector('.artifact-meta').append(label);
  }
  label.textContent = `· 生成用时 ${exact ? '' : '约 '}${formatDuration(Math.max(1, Math.round(duration / 1000)))}`;
  label.title = '从图片生成指令开始执行，到图片返回并保存完成（含请求、生成与下载）';
}

function filterTurnArtifactPlayback(turn) {
  const files = turn.__playbackFiles || [];
  // Ordinary text replies retain their incremental-rendering fast path.
  // After removing media cards, restore hidden content once before skipping.
  if (!files.length && !turn.__playbackFiltered) return;
  for (const md of turn.querySelectorAll(':scope > .md')) {
    filterArtifactPlayback(md, S.state?.cwd || '', files);
  }
  turn.__playbackFiltered = !!files.length;
}

async function showTurnArtifacts(turn, historyHost = S.historyHost) {
  renderWebsiteCards(turn, openWebsite);
  const request = turn.__artifactRequest = (turn.__artifactRequest || 0) + 1;
  const switchSeq = S.sessionSwitchSeq;
  const cwd = S.state?.cwd || '';
  let paths = replyArtifacts(turn.__texts?.at(-1) || '', cwd);
  for (const file of turn.__artifactFiles || []) {
    const p = artifactPath(file, cwd);
    if (p && !paths.some(x => normPath(x) === normPath(p))) paths.push(p);
  }
  if (!paths.length) {
    turn.querySelector(':scope > .turn-artifacts')?.remove();
    turn.__playbackFiles = []; filterTurnArtifactPlayback(turn); return;
  }
  // Resolve delivery paths after renames; never advertise vanished intermediate files.
  const checked=await window.halo.artifactFiles(paths.slice(0,100), {imageHashes:!!turn.__imageResults?.size,videoHashes:!!turn.__videoResults?.size,mediaMetadata:true,fileMetadata:true}).catch(()=>null);
  if ((!turn.isConnected && !historyHost?.contains(turn)) || request !== turn.__artifactRequest || switchSeq !== S.sessionSwitchSeq ||
      cwd !== (S.state?.cwd || '') || !checked?.ok) return;
  const mediaSizes = new Map(checked.data.filter(item => typeof item === 'object').map(item => [normPath(item.file), item.bytes]));
  const hashes = new Map(checked.data.filter(item => typeof item === 'object').map(item => [normPath(item.file), item.sha256]));
  paths = [...new Map(checked.data.map(item => { const file = typeof item === 'string' ? item : item.file; return [normPath(file), file]; })).values()];
  // Older saved tool results have no fingerprint. Match their still-existing
  // downloads before dropping duplicate paths so the final copy keeps its metadata.
  for (const result of turn.__videoResults?.values() || []) {
    if (!result.sha256) result.sha256 = hashes.get(normPath(artifactPath(result.file, cwd) || ''));
  }
  // Final-reply paths come first. Only identical media bytes are duplicates;
  // filenames, dimensions and durations cannot identify a different edit.
  const seenMedia = new Set();
  paths = paths.filter(file => {
    const hash = /\.(mp4|webm|mov|m4v|ogv|png|jpe?g|webp|gif|bmp)$/i.test(file) && hashes.get(normPath(file));
    if (!hash) return true;
    if (seenMedia.has(hash)) return false;
    seenMedia.add(hash);
    return true;
  });
  let box = turn.querySelector(':scope > .turn-artifacts');
  if (!paths.length) {
    box?.remove(); turn.__playbackFiles = []; filterTurnArtifactPlayback(turn); return;
  }
  box ||= document.createElement('div');
  box.className = 'turn-artifacts';
  box.setAttribute('aria-label','生成文件');
  // Reconcile deliveries in place: final text and repeated status results must
  // neither duplicate a file card nor reload its thumbnail.
  const existing = new Map(Array.from(box.children, node => [node.dataset.artifactPath, node]));
  const wanted = new Set(paths.map(normPath));
  for (const [key, node] of existing) if (!wanted.has(key)) node.remove();
  let index = 0;
  for (const file of paths) {
    const key = normPath(file);
    let previous = existing.get(key);
    const hash = hashes.get(key);
    if (previous?.dataset.artifactHash && hash && previous.dataset.artifactHash !== hash) {
      previous.remove();
      previous = null;
    }
    if (previous) {
      previous.dataset.artifactHash = hash || previous.dataset.artifactHash || '';
      const sizeLabel = previous.querySelector('.artifact-size');
      if (sizeLabel) sizeLabel.textContent = `· ${formatFileSize(mediaSizes.get(key))}`;
      updateVideoArtifactCard(previous.querySelector('.artifact-video'), file, turn, cwd, hash);
      updateImageArtifactCard(previous.matches('.artifact-image') ? previous : previous.querySelector('.artifact-image'), file, turn, cwd, hashes.get(key));
      if (box.children[index] !== previous) box.insertBefore(previous, box.children[index] || null);
      index++;
      continue;
    }
    const button=document.createElement('button');
    decorateArtifactCard(button, file, previewURL(file), { bytes: mediaSizes.get(key) });
    updateVideoArtifactCard(button, file, turn, cwd, hash);
    updateImageArtifactCard(button, file, turn, cwd, hashes.get(key));
    button.onclick=async()=>{
      try { await setPreview(file,true); saveWorkspace(); } catch(error){toast(error.message,'err');}
    };
    /** @type {HTMLElement} */
    let entry = button;
    {
      const image = /\.(png|jpe?g|webp|gif|bmp)$/i.test(file);
      const video = /\.(mp4|webm|mov|m4v|ogv)$/i.test(file);
      const audio = /\.(mp3|wav|m4a|aac|ogg|opus|flac)$/i.test(file);
      const label = /\.gif$/i.test(file) ? '动图' : image ? '图片' : video ? '视频' : audio ? '音频' : '文件';
      const row = document.createElement('div');
      row.className = `artifact-image-row ${video ? 'artifact-video-row artifact-row-video' : image ? 'artifact-row-image' : audio ? 'artifact-row-audio' : 'artifact-row-file'}`;
      const copy=document.createElement('button');copy.className='artifact-copy-button';copy.type='button';
      copy.title='复制'+label;copy.setAttribute('aria-label','复制'+label);
      copy.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2"/><path d="M5.5 15.5H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8.5a2 2 0 0 1 2 2v.5"/></svg>';
      copy.onclick=async()=>{
        copy.disabled=true;
        try {const r=await (image ? window.halo.copyImage(file) : window.halo.copyFile(file));if(!r?.ok)throw Error(r?.error || '复制失败');toast(label+'已复制','ok');}
        catch(error){toast(error.message,'err');}
        finally{copy.disabled=false;}
      };
      row.append(button,copy);entry = row;
    }
    entry.dataset.artifactPath = key;
    entry.dataset.artifactHash = hash || '';
    box.insertBefore(entry, box.children[index++] || null);
  }
  // Keep delivery cards in one consistent bottom slot (after prose, before website/error cards).
  const tailAnchor = turn.querySelector(':scope > .website-deliveries, :scope > .error-card');
  if (tailAnchor) turn.insertBefore(box, tailAnchor);
  else turn.appendChild(box);
  // A renamed identical copy also belongs to the delivered card. Match only
  // verified paths/hashes, never a basename or a similar-looking file.
  const deliveredMediaHashes = new Set(
    paths.filter(file => /\.(mp4|webm|mov|m4v|ogv|png|jpe?g|webp|gif|bmp)$/i.test(file))
      .map(file => hashes.get(normPath(file)))
      .filter(Boolean)
  );
  turn.__playbackFiles = checked.data.map(item => typeof item === 'string' ? item : item.file).filter(file =>
    wanted.has(normPath(file)) ||
    (/\.(mp4|webm|mov|m4v|ogv|png|jpe?g|webp|gif|bmp)$/i.test(file) && deliveredMediaHashes.has(hashes.get(normPath(file)))));
  filterTurnArtifactPlayback(turn);
  scrollDown();
}
function collectArtifactResult(turn, toolName, text, toolDurationMs, details) {
  if (!turn || !['image_generate','video_generate','video_subtitles','office_document','cloudflare_deploy'].includes(toolName)) return;
  try {
    let result;
    try { result = JSON.parse(text); } catch { result = details; }
    if (!result || typeof result !== 'object') return;
    if (toolName === 'cloudflare_deploy') {
      if (result.deployed && Array.isArray(result.urls)) {
        const urls = (turn.__websiteURLs ||= new Set());
        result.urls.forEach(url => { if (websiteURL(url)) urls.add(websiteURL(url)); });
      }
      return;
    }
    if (toolName === 'image_generate' && result.file) {
      (turn.__imageResults ||= new Map()).set(result.file, {...result,__toolDurationMs:toolDurationMs});
    }
    if (toolName === 'video_generate' && result.task_id && result.model) {
      const records = (turn.__videoResults ||= new Map());
      const key = `${result.provider}:${result.task_id}`;
      const previous = records.get(key);
      records.set(key, { ...previous, ...result, file: result.file || previous?.file,
        sha256: result.sha256 || previous?.sha256,
        usage: result.usage || previous?.usage, timing: result.timing || previous?.timing,
        __toolDurationMs: previous?.__toolDurationMs ?? toolDurationMs });
    }
    const files=['image_generate','video_generate'].includes(toolName)?[result.file]:(result.files || result.result?.files || (result.file ? [result.file] : []));
    if(Array.isArray(files)) (turn.__artifactFiles ||= []).push(...files.filter(f=>typeof f==='string'));
  } catch {}
}

function renderTurnCost(label, cost, fx) {
  const value = cost.format(fx, S.models);
  label.textContent = value.text;
  label.title = value.text + '\n' + value.title;
}

const subagentCosts = new WeakMap();
function renderSubagentCost(label, job) {
  const cost = new TurnCost();
  for (const message of subagentUsageMessages([job], job.startedAt)) cost.add(message);
  if (!cost.messages.size) {
    subagentCosts.delete(label);
    label.textContent = '';
    label.removeAttribute('title');
    return;
  }
  subagentCosts.set(label, cost);
  renderTurnCost(label, cost, S.state?.billingFx);
}

function refreshTurnCosts(fx) {
  for (const label of $$('.turn-cost')) {
    const cost = /** @type {AppTurn} */ (label.closest('.turn'))?.__turnCost;
    if (cost) renderTurnCost(label, cost, fx);
  }
  for (const label of $$('.subagent-cost')) {
    const cost = subagentCosts.get(label);
    if (cost) renderTurnCost(label, cost, fx);
  }
}

/** @param {TurnContext} [context] */
function finalizeTurn(context = S) {
  const turn = context.turn;
  context.turn = null;
  if (!turn) return;
  for (const rec of context.toolCards.values()) if (rec.card.classList.contains('running') && turn.contains(rec.card)) {
    if (rec.subagents) {
      finishSubagents(rec, null, Date.now());
      continue;
    }
    rec.imageProgress?.finish('ended');
    rec.videoProgressCard?.finish('ended');
    if (rec.desktopProgress) {
      delete rec.desktopProgress;
      rec.out.textContent = '桌面操作已结束，未收到执行结果';
    } else if (!rec.out.dataset.has) {
      rec.out.textContent = '操作已结束，未收到执行结果';
    }
    rec.card.classList.replace('running', 'done');
    rec.card.querySelector('.video-confirmation')?.remove();
  }
  $$(".tool.has-progress-card", turn).forEach((el) => el.classList.remove("has-progress-card"));
  if (context === S) collapseThink();
  $$(".think[open]", turn).forEach((d) => { d.open = false; });
  $(".turn-status", turn)?.remove();
  // Flatten the live archive before collecting the final collapsed process.
  for (const archive of turn.querySelectorAll(':scope > .tool-history')) {
    for (const node of Array.from(archive.querySelector('.process-body').children)) turn.insertBefore(node, archive);
    archive.remove();
  }
  // 只把最后一段正文视为最终回答；此前的阶段性说明与思考、工具一起收进过程。
  const finalAnswer = $$(".md", turn).at(-1) || null;
  const processNodes = $$(".think, .tool, .md", turn).filter((node) => node !== finalAnswer);
  if (processNodes.length || turn.__outputRate?.average() || turn.__turnCost) {
    const elapsed = turn.__history
      ? (turn.__startedAt > 0 && turn.__endedAt > turn.__startedAt ? Math.max(1, Math.round((turn.__endedAt - turn.__startedAt) / 1000)) : null)
      : Math.max(1, Math.round((Date.now() - (turn.__startedAt || Date.now())) / 1000));
    const hasProcess = processNodes.length > 0;
    const avgRate = turn.__outputRate?.average() || '';
    const durationLabel = elapsed == null ? (hasProcess && !avgRate && !turn.__turnCost?.messages.size ? '查看步骤' : '') : (turn.__estimated ? '约用时 ' : '用时 ') +
      formatDuration(elapsed);
    const group = document.createElement(hasProcess ? 'details' : 'div');
    group.className = "process-group";
    const head = hasProcess ? 'summary' : 'div';
    const labelParts = [
      durationLabel && `<span class="process-duration">${durationLabel}</span>`,
      avgRate && `<span class="process-rate">${avgRate}</span>`,
    ].filter(Boolean);
    const labelHtml = labelParts.length ? `<span class="process-label">${labelParts.join('<span class="process-sep"> · </span>')}</span>` : '';
    group.innerHTML = `
      <${head} ${hasProcess ? '' : 'class="process-static"'}>
        ${labelHtml}${turn.__turnCost ? '<span class="turn-cost"></span>' : ''}
        ${hasProcess ? turnChevron : ''}
      </${head}>
      ${hasProcess ? '<div class="process-body"></div>' : ''}`;
    if (turn.__turnCost) renderTurnCost($('.turn-cost', group), turn.__turnCost, S.state?.billingFx);
    const anchor = processNodes[0] || finalAnswer;
    if (anchor) anchor.parentNode.insertBefore(group, anchor);
    else insertTurnContent(turn, group);
    const body = $(".process-body", group);
    for (const node of processNodes) body.appendChild(node);
  }
  // 最终答案保持展开，点击用时可查看完整执行过程。
  turn.classList.add("complete");
  showTurnArtifacts(turn, context.historyHost);
  // Errors belong below the completed turn's timing, answer and delivered files.
  for (const error of $$(':scope > .error-card', turn)) turn.appendChild(error);
  if (!$(".md, .think, .tool, .subagent-panel, .error-card", turn)) turn.remove();
}

/* Only show a waiting hint until the timeline can represent the current action. */
let _statusTimer = null;
function turnStatusText(toolName, rec) {
  if (S.retrying) return "自动重试中…";
  if (rec?.desktopProgress) return rec.desktopProgress;
  if (toolName === 'image_generate') {
    return `${rec?.imageProgress?.statusText || '正在生成图片'}…`;
  }
  if (toolName === 'video_generate') {
    if (rec?.videoProgressCard) return rec.videoProgressCard.statusText;
    if (rec?.videoProgress) return rec.videoProgress;
  }
  if (toolName === 'bash' || toolName === 'powershell') return '正在运行命令…';
  if (toolName === 'web_search') return '正在联网搜索…';
  if (toolName) return `正在执行 ${toolLabel(toolName)}`;
  if (S.assistant) return "";
  if (S.streaming) return "正在思考…";
  return "";
}
function updateTurnStatus() {
  const turn = S.turn;
  const row = turn && $(".turn-status", turn);
  if (!row) return;
  // A late completion must not clear the status of another, still active tool.
  const now = Date.now();
  const activeGroups = new Set();
  if (S.thinking) activeGroups.add(S.thinking.el.closest('.tool-history'));
  let toolName, current;
  for (const [id, name] of S.activeTools) {
    toolName = name;
    current = S.toolCards.get(id);
    if (current?.subagents) {
      current.subagents.tick(now);
      continue;
    }
    current?.imageProgress?.tick();
    current?.videoProgressCard?.tick();
    if (current) {
      const group = current.card.closest('.tool-history');
      if (group) activeGroups.add(group);
      if (current.startedAt > 0) {
        const elapsed = formatDuration((now - current.startedAt) / 1000);
        if (current.elapsedEl.textContent !== elapsed) current.elapsedEl.textContent = elapsed;
      }
    }
  }
  for (const group of activeGroups) updateStepDuration(group, now);
  const txt = turnStatusText(toolName, current);
  const label = $(".turn-status-text", row);
  if (label.textContent !== txt) label.textContent = txt;
  if (current?.desktopProgress) label.title = txt;
  else label.removeAttribute('title');
  const special = S.retrying || !!current?.desktopProgress;
  row.hidden = !txt || (!special && turn.childElementCount > 1);
  if (!row.hidden && special && row !== turn.lastElementChild) turn.appendChild(row);
  if (!row.hidden) scrollDown();
}
function startStatusTicker() {
  if (_statusTimer) return;
  _statusTimer = setInterval(updateTurnStatus, 500);
}
function stopStatusTicker() {
  if (_statusTimer) { clearInterval(_statusTimer); _statusTimer = null; }
}

function insertTurnContent(turn, node) {
  const tail = turn.querySelector(':scope > .turn-artifacts, :scope > .website-deliveries, :scope > .error-card');
  if (tail) turn.insertBefore(node, tail);
  else turn.appendChild(node);
}

/* Keep thinking inside a closed step disclosure, including while it streams. */
function ensureThink(t0 = Date.now()) {
  if (S.thinking) return S.thinking;
  const d = document.createElement("details");
  d.className = "think";
  if (t0) {
    d.classList.add('running');
    stepTimings.set(d, { start: t0 });
  }
  d.innerHTML = `<summary>${thinkingIcon()}<span class="think-preview">正在分析下一步…</span><span class="think-label">思考中</span></summary><div class="think-body"></div>`;
  insertTurnContent(ensureTurn(), d);
  compactToolTimeline(S.turn);
  updateTurnStatus();
  S.thinking = { el: d, body: $(".think-body", d), label: $(".think-label", d), preview: $(".think-preview", d), buf: "", t0 };
  scrollDown();
  return S.thinking;
}

const thinkPreviewText = (buf) =>
  String(buf).replace(/[*_#`>]/g, "").replace(/\s+/g, " ").trim().slice(0, 240);

function collapseThink(end = Date.now()) {
  const t = S.thinking;
  if (!t) return;
  if (t.frame) { cancelAnimationFrame(t.frame); t.frame = 0; streamRender(t.body, t.buf); }
  t.el.classList.remove('running');
  if (t.t0) stepTimings.set(t.el, { start: t.t0, end });
  t.label.textContent = t.t0 ? formatDuration(Math.max(1, (end - t.t0) / 1000)) : '思考';
  t.preview.textContent = thinkPreviewText(t.buf) || "完成阶段分析";
  updateToolHistory(t.el.closest('.tool-history'), t.el);
  S.thinking = null;
}

/* 正文块：第一条文本到达时才创建 —— 没有空气泡、没有占位符 */
function ensureTextBlock() {
  if (S.assistant) return S.assistant;
  const md = document.createElement("div");
  md.className = "md";
  insertTurnContent(ensureTurn(), md);
  S.assistant = md;
  updateTurnStatus();
  return md;
}

function finalizeMessage(stepAt = undefined) {
  collapseThink(stepAt);
  if (S.assistant) {
    // 最终渲染：去掉流式光标
    S.assistant.innerHTML = rich(S.assistantText);
    if (S.assistantText.trim() && S.turn) S.turn.__texts.push(S.assistantText);
    if (S.turn) filterTurnArtifactPlayback(S.turn);
  }
  S.assistant = null;
  updateTurnStatus();
  S.assistantText = "";
}

function onMessageStart(msg) {
  if (msg?.role === "user") {
    const { text, images } = userMessageParts(msg);
    if (!text.trim() && !images.length) return;
    finalizeMessage();
    finalizeTurn();
    renderUserMsg(text, images, S.historyHost, msg.timestamp);
    if (S.streaming) ensureTurn();
    return;
  }
  if (!msg || msg.role !== "assistant") return;
  const turn = ensureTurn();
  (turn.__outputRate ||= new OutputRate()).start();
  S.assistantText = "";
  S.thinkStreamed = false; // 本条消息是否流式收到过思考 delta（防止单尾重复恢复）
  collapseThink(); // 上一条消息残留的思考阶段收起，不能直接丢弃
}

function onMessageUpdate(ev, stepAt) {
  if (!ev) return;
  if (['text_delta', 'thinking_delta', 'toolcall_delta'].includes(ev.type)) {
    const turn = ensureTurn();
    (turn.__outputRate ||= new OutputRate()).delta(ev.delta);
  }
  if (ev.type === "text_delta") {
    collapseThink(stepAt);
    ensureTextBlock();
    S.assistantText += ev.delta || "";
    scheduleRender();
  } else if (ev.type === "thinking_delta") {
    S.thinkStreamed = true;
    const t = ensureThink(stepAt);
    t.buf += ev.delta || "";
    if (!t.frame) t.frame = requestAnimationFrame(() => {
      t.frame = 0;
      if (S.thinking !== t) return;
      streamRender(t.body, t.buf);
      t.preview.textContent = thinkPreviewText(t.buf);
      t.body.scrollTop = t.body.scrollHeight;
      scrollDown();
    });
  }
}

function onMessageEnd(msg, outputRate, stepAt) {
  if (!msg || msg.role !== "assistant") return;
  (ensureTurn().__turnCost ||= new TurnCost()).add(msg);
  S.turn?.__outputRate?.end(msg.usage);
  if (outputRate && S.turn) S.turn.__outputRate = new OutputRate(outputRate);

  // A1: surface model errors that pi reports on the message itself
  if (msg.stopReason === "error" && msg.errorMessage) {
    finalizeMessage(stepAt);
    renderModelError(msg.errorMessage, { provider: msg.provider, model: msg.model });
    refreshState();
    return;
  }

  // restore thinking from the final message when the stream never sent deltas
  // 注意：不能用 !S.thinking 判断 —— 正文开始时思考块已折叠、S.thinking 已置 null，
  // 但 DOM 里还在；再用 !S.thinkStreamed 区分“真没流式发过”和“发过但已折叠”，否则会重复
  if (!S.thinkStreamed && !S.thinking && Array.isArray(msg.content)) {
    const think = msg.content.filter((c) => c.type === "thinking").map((c) => c.thinking).join("");
    if (think.trim()) {
      const t = ensureThink(0);
      t.buf = think;
      t.body.innerHTML = rich(think);
      t.label.textContent = "思考过程";
      t.preview.textContent = thinkPreviewText(think);
      t.el.open = false;
      S.thinking = null;
    }
  }

  // A3: rebuild from final content if we never streamed
  if (!S.assistant && Array.isArray(msg.content)) {
    const text = msg.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
    if (text.trim()) { S.assistantText = text; ensureTextBlock(); }
  }
  finalizeMessage(stepAt);
}

function scheduleRender() {
  if (S.renderQueued) return;
  S.renderQueued = true;
  requestAnimationFrame(() => {
    S.renderQueued = false;
    renderAssistant();
  });
}

function renderAssistant() {
  const el = S.assistant;
  if (!el) return;
  // 增量流式渲染：已冻结段落不重渲，只有尾部随 delta 更新（长回复 O(n) 而非 O(n²)）
  streamRender(el, S.assistantText);
  if (S.turn) filterTurnArtifactPlayback(S.turn);
  scrollDown();
}

/* ---- error cards ---- */
function classifyError(msg = "") {
  const m = String(msg);
  if (/429|余额|资源包|quota|billing|insufficient/i.test(m))
    return { kind: "quota", reason: "额度不足或限流", hint: "请稍后重试，或切换到其他可用模型。" };
  if (/fetch failed|network|ECONN|timeout|socket|WebSocket/i.test(m))
    return { kind: "network", reason: "网络连接异常", hint: "请检查网络连接或代理设置后重试。" };
  if (/401|403|auth|unauthorized|api key|login/i.test(m))
    return { kind: "auth", reason: "身份验证失败", hint: "请重新登录或检查 API Key 配置。" };
  return { kind: "generic", reason: "", hint: "" };
}

/** @param {TurnContext} [context] */
function renderModelError(raw, meta = {}, context = S) {
  const parent = context.turn || context.historyHost || $("#messages");
  const identity = [String(raw).trim().replace(/\s+/g, ' '), meta.provider || '', meta.model || ''];
  const key = JSON.stringify(identity);
  const existing = $$(':scope > .error-card', parent).find(card => {
    const saved = JSON.parse(card.dataset.errorKey || '[]');
    return saved[0] === identity[0] && saved.slice(1).every((value, index) => !value || !identity[index + 1] || value === identity[index + 1]);
  });
  if (existing) {
    const saved = JSON.parse(existing.dataset.errorKey);
    saved[1] ||= identity[1]; saved[2] ||= identity[2];
    existing.dataset.errorKey = JSON.stringify(saved);
    $(".ec-meta", existing).textContent = saved.slice(1).filter(Boolean).join(' · ');
    return;
  }
  const cls = classifyError(raw);
  const n = document.createElement("details");
  n.className = "error-card";
  n.dataset.errorKey = key;
  n.innerHTML = `
    <summary><span class="ec-dot" aria-hidden="true"></span>请求失败${cls.reason ? `<span class="ec-reason"> · ${esc(cls.reason)}</span>` : ""}${turnChevron}</summary>
    <div class="ec-details">
      ${cls.hint ? `<div class="ec-hint">${esc(cls.hint)}</div>` : ""}
      <div class="ec-info">
        <span class="ec-meta">${esc(identity.slice(1).filter(Boolean).join(' · '))}</span>
        ${cls.kind === "quota" ? '<button type="button" class="ec-model">切换模型</button>' : ""}
      </div>
      <div class="ec-raw">${esc(String(raw))}</div>
    </div>`;
  const mb = $(".ec-model", n);
  if (mb) mb.addEventListener("click", () => openModal("modelModal"));
  parent.appendChild(n);
  if (!context.historyHost) scrollDown();
}

function renderFatalError(raw) {
  renderModelError(raw, {});
}

/* ---- tool timeline ---- */
const TOOL_LABELS = {
  list_agent_models: "查看协作模型",
  delegate_tasks: "子 Agent",
  image_generate: "图片生成",
  video_generate: "视频生成",
  video_subtitles: "视频字幕",
  office_document: "文档生成",
  cloudflare_deploy: "云端部署",
  ssh_exec: "远程运行",
  preview_control: "页面操作",
  preview_inspect: "查看预览",
  desktop_control: "桌面操作",
  icon_library: "图标库",
  read: "读取", write: "写入", edit: "编辑", grep: "搜索", glob: "查找",
  find: "查找", ls: "浏览", bash: "运行", powershell: "运行",
  web_search: "联网搜索", browser: "浏览器", task: "委派",
};
const AUTO_OPEN_TOOLS = new Set(["grep", "glob", "find"]);
const toolLabel = (name) => TOOL_LABELS[name] || name;
function toolDesc(toolName, args = {}) {
  const a = args || {};
  switch (toolName) {
    case "read": case "write": case "edit": return a.path || "";
    case "bash": case "powershell": case "ssh_exec": return a.command || a.cmd || "";
    case "grep": return `${a.pattern || ""}${a.path ? "  ·  " + a.path : ""}`;
    case "glob": case "find": return a.pattern || a.path || "";
    case "ls": return a.path || ".";
    case "image_generate": {
      const refs = Array.isArray(a.references) && a.references.length ? ` · ${a.references.length} 张参考图` : "";
      return `${a.prompt || ""}${refs}`.trim();
    }
    case "video_generate": return a.prompt || a.action || "";
    case "video_subtitles": return a.output || a.input || a.action || "";
    case "web_search": return a.query || (Array.isArray(a.queries) ? a.queries.join(" · ") : "") || "";
    case "office_document": return a.title || a.path || a.output || a.htmlFile || a.action || "";
    case "desktop_control": return desktopActivity(a);
    case "browser": case "preview_control": return a.url || a.action || "";
    default: return Object.entries(a).filter(([, v]) => v !== undefined && v !== null && v !== "")
      .slice(0, 2).map(([k, v]) => `${k}: ${trunc(Array.isArray(v) ? v.join(", ") : String(v), 60)}`).join("  ·  ");
  }
}
const FILE_TOOLS = new Set(["read", "write", "edit"]);
function openToolFile(rawPath) {
  const resolved = resolvePreviewPath(rawPath, S.state?.cwd);
  if (!resolved) return;
  void setPreview(resolved, true).catch((err) => toast(`预览失败：${err.message}`, "err"));
}
// Prefer what Pi actually read, even when it was a temporary file or the
// original has since changed. Older text-only records use the project sandbox.
function readImageSource(rec, content, text, message = undefined, toolCallId = undefined) {
  if (rec.toolName !== 'read') return;
  const part = content.find(item => item?.type === 'image' && /^image\/(?:png|jpe?g|gif|webp|bmp|avif)$/i.test(item.mimeType));
  const open = openImagePreview;
  if (typeof part?.data === 'string' && part.data) {
    return { open, load: async () => `data:${part.mimeType};base64,${part.data}` };
  }
  if (Number.isSafeInteger(part?.part) && toolCallId && message != null) {
    const sessionId = S.state?.sessionId;
    const ref = { message, part: part.part, toolCallId };
    return { open, load: async () => {
      const reply = await window.halo.historyImage(sessionId, ref);
      return reply?.ok && sessionId === S.state?.sessionId ? reply.data : '';
    } };
  }
  // Pi 1.11+ names the file in its note. Never use tool output as a path
  // or hide a different file's result or an image-processing error.
  const raw = rec.args.path || rec.args.file;
  const note = /^Read image file(?: (.+))? \[image\/(?:png|jpe?g|gif|webp|bmp|avif)\]$/i.exec(text.trim());
  if (!note || (note[1] && note[1] !== raw)) return;
  const path = resolvePreviewPath(raw, S.state?.cwd);
  if (path && /\.(?:png|jpe?g|gif|webp|bmp|avif)$/i.test(path)) return { open, load: async () => previewURL(path) };
}
function renderToolArg(el, toolName, args = {}) {
  const a = args || {};
  if (FILE_TOOLS.has(toolName)) {
    const raw = String(a.path || a.file || "").trim();
    if (raw) {
      const normalized = raw.replace(/\\/g, "/");
      const parts = normalized.split("/").filter(Boolean);
      const base = parts.pop() || raw;
      const dir = parts.slice(-2).join("/");
      let range = "";
      if (toolName === "read" && (a.offset != null || a.limit != null)) {
        const start = Number(a.offset) || 1;
        range = a.limit != null ? `L${start}–${start + Number(a.limit) - 1}` : `L${start}+`;
      }
      el.classList.add("is-file");
      el.removeAttribute("title");
      el.innerHTML = `<span class="tool-file-target" title="${esc(raw)}">${fileIconFor(base)}<span class="tool-file-name">${esc(base)}</span>${dir ? `<span class="tool-file-dir">${esc(dir)}</span>` : ""}${range ? `<span class="tool-file-range">${esc(range)}</span>` : ""}</span>`;
      return;
    }
  }
  el.classList.remove("is-file");
  const desc = toolDesc(toolName, a);
  el.textContent = trunc(desc, TRUNC_TOOL_ARG);
  if (desc) el.title = desc; else el.removeAttribute("title");
}
function diffLineCounts(diff, toolName, args) {
  if (diff) {
    let add = 0, del = 0;
    for (const line of String(diff).split("\n")) {
      if (line.startsWith("+") && !line.startsWith("+++")) add++;
      else if (line.startsWith("-") && !line.startsWith("---")) del++;
    }
    if (add || del) return { add, del };
  }
  if (toolName === "write" && typeof args?.content === "string" && args.content.length) {
    return { add: args.content.split(/\r?\n/).length, del: 0 };
  }
  return null;
}
function applyToolDiffStat(card, diff, toolName, args) {
  const stats = diffLineCounts(diff, toolName, args);
  const slot = $(".tool-diff-stat", card);
  if (!slot) return;
  if (!stats) { slot.hidden = true; slot.innerHTML = ""; return; }
  slot.hidden = false;
  slot.innerHTML = `<span class="diff-add">+${stats.add}</span><span class="diff-del">-${stats.del}</span>`;
}
const trunc = (s, n) => (s && s.length > n ? s.slice(0, n) + "…" : s || "");
function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

// Keep the requested activity on the tool line. The status above it and
// the expanded output describe what the local desktop controller is doing.
function setDesktopProgress(rec, message = undefined) {
  if (rec?.toolName !== 'desktop_control' || !['open', 'focus'].includes(rec.args?.action) ||
      !rec.card.classList.contains('running')) return false;
  const text = message === undefined
    ? (rec.args.action === 'open' ? '正在查找应用窗口…' : '正在确认目标窗口…')
    : trunc(message.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ').trim(), 96);
  if (!text || rec.desktopProgress === text) return false;
  rec.desktopProgress = text;
  rec.out.textContent = text;
  return true;
}

function finishToolTiming(rec, end, durationMs) {
  const duration = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs
    : rec.startedAt > 0 && end >= rec.startedAt ? end - rec.startedAt : null;
  if (duration == null) return;
  if (end > 0) stepTimings.set(rec.card, { start: rec.startedAt || end - duration, end });
  const secs = duration / 1000;
  rec.elapsedEl.textContent = secs < .1 ? '不足0.1秒' : secs < 60 ? `${secs.toFixed(1)}秒` : formatDuration(secs);
}

// A delegation has its own persistent disclosure. It must never be flattened
// into the ordinary tool timeline or counted there a second time.
function subagentRecord(toolCallId, args, startedAt, sessionId) {
  const subagents = mountSubagentPanel({
    toolCallId, tasks: args?.tasks, startedAt, formatDuration, toolLabel, renderCost: renderSubagentCost,
    control: (jobId, action, text) => {
      if (!sessionId || S.switchingSession || S.state?.sessionId !== sessionId) throw Error('会话已切换，请重新打开任务');
      return window.halo.subagentControl({ sessionId, toolCallId, jobId, action, ...(text ? { text } : {}) });
    },
  });
  return { card: subagents.card, toolName: 'delegate_tasks', startedAt, subagents };
}

function finishSubagents(rec, jobs, end, error = '', durationMs = undefined) {
  rec.subagents.finish(jobs, end, error, durationMs);
  const turn = rec.card.closest('.turn');
  if (!turn) return;
  for (const message of subagentUsageMessages(jobs, end)) {
    (turn.__turnCost ||= new TurnCost()).add(message);
  }
}

function onToolStart(ev) {
  const { toolCallId, toolName, args } = ev;
  if (S.activeTools.has(toolCallId) && S.toolCards.has(toolCallId)) return;
  collapseThink(ev.stepAt);
  S.activeTools.set(toolCallId, toolName);
  setStreamingUI(true);
  const turn = ensureTurn();
  const startedAt = ev.stepAt || Date.now();
  if (toolName === 'delegate_tasks') {
    const rec = subagentRecord(toolCallId, args, startedAt, S.state?.sessionId);
    S.toolCards.set(toolCallId, rec);
    insertTurnContent(turn, rec.card);
    updateTurnStatus();
    scrollDown();
    return;
  }

  // 时间线工具步骤：动作 + 目标；输出按需展开，搜索类结果默认展示。
  const card = document.createElement("div");
  card.className = "tool running" + (FILE_TOOLS.has(toolName) ? " is-file-tool" : "");
  card.dataset.tool = toolName;
  card.innerHTML = `
    <div class="tool-line" title="${esc(toolName)}">
      ${toolIcon(toolName)}
      <span class="tool-name">${esc(toolLabel(toolName))}</span>
      <span class="tool-arg"></span>
      <span class="tool-diff-stat" hidden></span>
      <span class="tool-elapsed"></span>
      <svg class="tool-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg>
    </div>
    <div class="tool-out" hidden></div>`;
  renderToolArg($(".tool-arg", card), toolName, args);
  wireToolDetails(card, args, { toolName, onOpenFile: openToolFile });
  if (toolName === 'image_generate' || (toolName === 'video_generate' && args?.action === 'status')) {
    card.classList.add('has-progress-card');
  }
  stepTimings.set(card, { start: startedAt });
  S.toolCards.set(toolCallId, {
    card,
    out: $(".tool-out", card),
    arg: $(".tool-arg", card),
    elapsedEl: $(".tool-elapsed", card),
    path: (args && (args.path || args.file)) || "",
    command: (args && (args.command || args.cmd)) || "",
    args: args || {},
    toolName,
    startedAt,
  });
  insertTurnContent(turn, card);
  compactToolTimeline(turn);
  updateTurnStatus();
  if (toolName === 'desktop_control') {
    if (setDesktopProgress(S.toolCards.get(toolCallId))) updateTurnStatus();
  } else if (toolName === 'image_generate') {
    const rec = S.toolCards.get(toolCallId);
    rec.imageProgress = mountImageProgress(turn, {
      startedAt: rec.startedAt,
      prompt: args?.prompt || '',
      referenceCount: Array.isArray(args?.references) ? args.references.length : 0,
    });
    insertTurnContent(turn, rec.imageProgress.card);
    updateTurnStatus();
  } else if (toolName === 'video_generate' && args?.action === 'status') {
    const rec = S.toolCards.get(toolCallId);
    ensureVideoProgress(rec, {
      status: 'running',
      provider: args?.provider || '',
      task_id: args?.task_id || '',
    });
    updateTurnStatus();
  }
  scrollDown();
}

function ensureVideoProgress(rec, details = {}) {
  const ownerTurn = rec?.card?.closest('.turn');
  if (!ownerTurn) return null;
  if (!rec.videoProgressCard) {
    rec.card.classList.add('has-progress-card');
    rec.videoProgressCard = mountVideoProgress(ownerTurn, {
      startedAt: details.startedAt || rec.startedAt || Date.now(),
      prompt: details.prompt || rec.args?.prompt || rec.prompt || '',
      hasFirstFrame: Boolean(details.hasFirstFrame || rec.args?.first_frame),
      ...details,
    });
    insertTurnContent(ownerTurn, rec.videoProgressCard.card);
  } else {
    rec.videoProgressCard.update(details);
  }
  return rec.videoProgressCard;
}

function onToolUpdate(ev) {
  const rec = S.toolCards.get(ev.toolCallId);
  if (!rec) return;
  const partialOutput = ev.partialResult || ev.partial || ev.result;
  if (rec.subagents) {
    rec.subagents.update(partialOutput?.details?.subagents);
    return;
  }
  if (rec.imageProgress && partialOutput?.details?.imageProgress) {
    rec.imageProgress.update(partialOutput.details.imageProgress);
  }
  const outputText = partialOutput?.content?.filter(c => c.type === 'text').map(c => c.text).join('\n');
  if (outputText) rec.out.textContent = trunc(outputText, MAX_TOOL_OUTPUT);
  if (rec.toolName === 'video_generate') {
    const partial = ev.partialResult || ev.partial || ev.result;
    const details = partial?.details;
    if (details?.confirmation) {
      if (rec.videoProgressCard) {
        rec.videoProgressCard.remove();
        rec.videoProgressCard = null;
        rec.card.classList.remove('has-progress-card');
      }
      mountVideoConfirmation(rec.card, details.confirmation);
      rec.card.classList.remove('has-progress-card');
      const archive = rec.card.closest('details.tool-history');
      if (archive) archive.open = true;
      scrollDown();
    }
    else rec.card.querySelector('.video-confirmation')?.remove();
    if (details?.model && details?.provider) {
      const status = { awaiting_confirmation: '等待确认', preparing: '提交中', queued: '排队中', running: '正在生成', succeeded: '正在下载', failed: '生成失败', cancelled: '已取消' }[details.status] || '正在生成';
      rec.videoProgress = `${details.provider_name || details.provider} · ${details.model} · ${status}`;
      rec.arg.textContent = rec.videoProgress;
      updateToolHistory(rec.card.closest('.tool-history'));
      if (!details.confirmation && details.status !== 'awaiting_confirmation') {
        ensureVideoProgress(rec, { ...details, prompt: details.prompt || rec.args?.prompt || rec.prompt || '' });
      }
      updateTurnStatus();
      scrollDown();
      return;
    }
  }
  const args = ev.partial?.args || ev.args;
  if (args) {
    rec.args = args;
    renderToolArg(rec.arg, rec.toolName, args);
    updateToolHistory(rec.card.closest('.tool-history'));
    updateToolDetailsArgs(rec.card, args, { toolName: rec.toolName, onOpenFile: openToolFile });
    if (rec.imageProgress) {
      rec.imageProgress.update({
        prompt: args.prompt || '',
        referenceCount: Array.isArray(args.references) ? args.references.length : 0,
      });
    }
  }
}

function toolOutcome(isError, text) {
  if (!isError) return 'done';
  // Pi keeps prior command output and appends the cancellation on its own line.
  return /(?:^|\n)(?:(?:Command|Operation|Request) (?:aborted|cancelled)|AbortError: This operation was aborted)[.!]?$/i.test(text.trim())
    ? 'cancelled' : 'error';
}

function onToolEnd(ev) {
  const { toolCallId, isError, result } = ev;
  const rec = S.toolCards.get(toolCallId);
  if (!S.activeTools.delete(toolCallId)) return;
  if (rec) delete rec.desktopProgress;
  updateTurnStatus();

  if (!rec) return;
  // elapsed + 状态点
  const end = ev.stepAt || Date.now();
  if (rec.subagents) {
    const error = isError ? result?.content?.find(c => c.type === 'text')?.text || '委派失败' : '';
    finishSubagents(rec, result?.details?.subagents, end, error, ev.durationMs);
    return;
  }
  rec.card.querySelector('.video-confirmation')?.remove();
  finishToolTiming(rec, end, ev.durationMs);
  rec.card.classList.remove("running");

  let text = "";
  const contents = result?.content || [];
  for (const c of contents) if (c.type === "text") text += (text ? "\n" : "") + c.text;
  rec.card.classList.add(toolOutcome(isError, text));
  if (rec.imageProgress) {
    const cancelled = isError && /abort|cancel|取消/i.test(text);
    rec.imageProgress.finish(isError ? cancelled ? 'cancelled' : 'failed' : 'succeeded');
  }
  if (rec.videoProgressCard) {
    const details = result?.details || {};
    if (details.model || details.usage || details.task_id) rec.videoProgressCard.update(details);
    const hasFile = !isError && Boolean(details.file);
    const isCancelled = details.status === 'cancelled' || (isError && /abort|cancel|取消/i.test(text));
    const isFailed = isError || details.status === 'failed' || Boolean(details.error);
    if (hasFile) rec.videoProgressCard.finish('succeeded');
    else if (isCancelled) rec.videoProgressCard.finish('cancelled', details.error || '');
    else if (isFailed) rec.videoProgressCard.finish('failed', details.error || (isError ? trunc(text, 160) : ''));
    else rec.videoProgressCard.finish('ended', details.message || '');
  }
  const turn = rec.card.closest('.turn');
  if (!isError) {
    collectArtifactResult(turn, rec.toolName, text, rec.startedAt ? end - rec.startedAt : ev.durationMs, result?.details);
    // The completed file is deliverable now, even if the assistant continues
    // thinking or running unrelated tools before its final response.
    if (turn?.isConnected && ['video_generate','image_generate'].includes(rec.toolName)) {
      const artifactsReady = showTurnArtifacts(turn);
      if (rec.imageProgress) {
        const cleanupProgress = () => {
          rec.imageProgress.remove();
          rec.card.classList.remove('has-progress-card');
        };
        void artifactsReady.then(cleanupProgress, cleanupProgress);
      }
      if (rec.videoProgressCard && result?.details?.file) {
        const cleanupVideoProgress = () => {
          rec.videoProgressCard.remove();
          rec.card.classList.remove('has-progress-card');
        };
        void artifactsReady.then(cleanupVideoProgress, cleanupVideoProgress);
      }
      scheduleTreeRefresh();
    }
  }
  const diff = result?.details?.diff || result?.details?.patch;
  if (diff && !text) text = diff;
  if (!isError && FILE_TOOLS.has(rec.toolName)) applyToolDiffStat(rec.card, diff, rec.toolName, rec.args);

  // Background writes refresh the current page without selecting or revealing another preview.
  if (!isError && (rec.toolName === "write" || rec.toolName === "edit") && rec.path) {
    recordActivity({ path: rec.path, tool: rec.toolName, time: Date.now(), diff: diff ? String(diff).slice(0, 120000) : null });
    scheduleTreeRefresh();
    const ext = rec.path.split(".").pop().toLowerCase();
    if ((ext === "html" || ext === "htm") && S.previewFile &&
        normPath(resolvePreviewPath(rec.path, S.state?.cwd)) === normPath(S.previewFile)) {
      void setPreview(S.previewFile, true, { reveal: false });
    }
  }

  const out = rec.out;
  out.dataset.has = "1";
  renderToolResult(rec.card, {
    toolName: rec.toolName,
    args: rec.args,
    text,
    details: result?.details,
    isError,
    readImage: readImageSource(rec, contents, text),
    onOpenFile: openToolFile,
  });
  updateToolHistory(rec.card.closest('.tool-history'), rec.card);
  if (!isError && AUTO_OPEN_TOOLS.has(rec.toolName) && text.trim()) setToolDetailsOpen(rec.card, true);
  scrollDown();
}

/* ---- queue ---- */

let renderedQueueSession;
const queueOrder = createQueueOrder($('#queueRow'), async (kind, index, toIndex) => {
  const sessionId = renderedQueueSession, revision = S.queued.revision;
  if (S.switchingSession || !sessionId || S.state?.sessionId !== sessionId) return false;
  try {
    const result = await window.halo.reorderQueued({ sessionId, revision, kind, index, toIndex, queue: S.queued[kind] });
    if (!result.ok) throw Error(result.error || '调整顺序失败');
    return S.state?.sessionId === sessionId && S.queued.revision === revision + 1;
  } catch (error) {
    if (S.state?.sessionId === sessionId) toast(error.message || '调整顺序失败', 'err');
    return false;
  }
});

function syncQueueActions() {
  if (!S.queued.followUp.length) return;
  const active = S.streaming || S.state?.isCompacting || compactingSessions.has(S.state?.sessionId);
  for (const button of $$('.queue-promote', $('#queueRow'))) button.hidden = !active;
}

/** @type {IntersectionObserver | undefined} */
let queueThumbnails;
const queueTextLayout = new ResizeObserver(entries => {
  for (const { target } of entries) {
    if (!target.isConnected || target.getAttribute('aria-expanded') === 'true') continue;
    const text = target.querySelector('.queue-text');
    if (text.scrollWidth > text.clientWidth || text.textContent.includes('\n')) {
      target.setAttribute('aria-expanded', 'false');
    } else {
      target.removeAttribute('aria-expanded');
    }
    target.toggleAttribute('disabled', !target.hasAttribute('aria-expanded'));
  }
});

function renderQueue() {
  const row = $("#queueRow");
  queueOrder.cancel();
  const sessionId = S.state?.sessionId, revision = S.queued.revision;
  renderedQueueSession = sessionId;
  const items = [
    ...S.queued.steering.map((t, index) => ({ t, kind: /** @type {const} */ ('steering'), index, names: S.queued.steeringAttachments?.[index] || [] })),
    ...S.queued.followUp.map((t, index) => ({ t, kind: /** @type {const} */ ('followUp'), index, names: S.queued.followUpAttachments?.[index] || [] })),
  ].map(item => ({ ...item, ...userMessageFiles(item.t) }));
  const preview = S.queuedPreview;
  if (preview && !items.some(item => item.files.some(file => resolvePreviewPath(file.path, S.state?.cwd) === preview.path))) {
    S.queuedPreview = null;
    if (preview.request === portPreviewRequest) resetPreview();
  }
  queueThumbnails?.disconnect();
  queueTextLayout.disconnect();
  row.replaceChildren();
  row.hidden = items.length === 0;
  row.setAttribute("aria-label", `等待消息，共 ${items.length} 条`);
  if (!items.length) return;

  // Only fetch small previews for visible attachments, never full images on queue updates.
  const previews = new WeakMap();
  queueThumbnails = new IntersectionObserver((entries, observer) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting || !target.isConnected) continue;
      observer.unobserve(target);
      const queued = previews.get(target);
      window.halo.queueImage({ ...queued, thumbnail: true }).then(reply => {
        if (!reply?.ok || !reply.data || !target.isConnected) return;
        const image = new Image();
        image.alt = '';
        image.onload = () => target.replaceChildren(image);
        image.src = reply.data;
      }).catch(() => {}); // Keep the image icon when no thumbnail is available.
    }
  }, { root: row });

  for (const { text, files, kind, index, names } of items) {
    const steering = kind === 'steering';
    const counts = [names.length && `${names.length} 张图片`, files.length && `${files.length} 个文件`].filter(Boolean);
    const chip = document.createElement('div');
    chip.className = 'queue-chip';
    chip.dataset.queueKind = kind;
    chip.innerHTML = `
      <button type="button" class="queue-summary" aria-expanded="false">
        <svg class="queue-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M5 4v8a2 2 0 0 0 2 2h8m-3-3 3 3-3 3M9 5h6M9 8h4"/></svg>
        ${steering ? '<small>调整方向</small>' : ''}
        <span class="queue-text">${esc(text || counts.join(' · ') || '消息')}</span>
        <svg class="queue-caret" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>
      </button>
      <div class="queue-actions"><button class="queue-edit" data-kind="${kind}" data-index="${index}">重新编辑</button>${steering ? '' : `<button class="queue-promote" data-index="${index}">介入当前任务</button>`}<button class="queue-remove" data-kind="${kind}" data-index="${index}">撤回</button></div>`;
    if (S.queued[kind].length > 1 && Number.isSafeInteger(revision)) {
      queueOrder.addGrip(chip, index, S.queued[kind].length, text || counts.join('，'));
    }
    const summary = $('.queue-summary', chip);
    if (counts.length) summary.title = trunc([text, ...names, ...files.map(file => file.name)].filter(Boolean).join('\n'), 260);
    queueTextLayout.observe(summary);
    summary.addEventListener('click', () => {
      summary.setAttribute('aria-expanded', String(summary.getAttribute('aria-expanded') !== 'true'));
    });
    row.append(chip);
    if (!counts.length) continue;
    const attachments = document.createElement('div');
    attachments.className = 'queue-attachments';
    attachments.setAttribute('role', 'group');
    attachments.setAttribute('aria-label', counts.join('，'));
    const gallery = names.map((name, imageIndex) => ({ name, queued: { sessionId, kind, index, revision, imageIndex } }));
    for (const { name, queued } of gallery) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'queue-image';
      button.title = name;
      button.setAttribute('aria-label', `查看图片 ${name}`);
      button.innerHTML = '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="9" cy="9" r="2"/><path d="m4 18 5-5 3 3 4-5 5 6"/></svg>';
      button.addEventListener('click', () => {
        if (S.switchingSession || S.state?.sessionId !== sessionId) return;
        openImagePreview('', name, gallery, queued.imageIndex);
      });
      attachments.append(button);
      if (names.length === 1 && !files.length) {
        chip.classList.add('queue-single-image');
        const caption = document.createElement('button');
        caption.type = 'button';
        caption.className = 'queue-image-name';
        caption.title = `查看图片 ${name}`;
        caption.textContent = name;
        caption.tabIndex = -1;
        caption.addEventListener('click', () => button.click());
        chip.append(caption);
      }
      if (sessionId && Number.isSafeInteger(revision)) {
        previews.set(button, queued);
        queueThumbnails.observe(button);
      }
    }
    for (const file of files) {
      const card = attachmentCard(file, true);
      card.classList.add('queue-file');
      card.title = file.path;
      attachments.append(card);
    }
    const extra = Array.from(attachments.querySelectorAll('button')).slice(3);
    if (extra.length) {
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'queue-more';
      const expand = (open) => {
        for (const card of extra) card.hidden = !open;
        more.setAttribute('aria-expanded', String(open));
        more.textContent = open ? '收起' : `+${extra.length}`;
        more.title = open ? '收起附件' : `查看全部附件（${counts.join('，')}）`;
      };
      expand(false);
      more.addEventListener('click', () => expand(more.getAttribute('aria-expanded') !== 'true'));
      attachments.append(more);
    }
    chip.append(attachments);
  }
  syncQueueActions();
  const queues = { steering: [...S.queued.steering], followUp: [...S.queued.followUp] };
  for (const button of $$('.queue-promote', row)) button.addEventListener('click', async () => {
    const actions = $$('button', button.parentElement);
    actions.forEach(action => { action.disabled = true; });
    button.textContent = '正在介入…';
    try {
      if (S.switchingSession || S.state?.sessionId !== sessionId) throw Error('会话正在切换，请稍后再试');
      const result = await window.halo.promoteQueued({ sessionId, index: Number(button.dataset.index), queue: queues.followUp, revision });
      if (!result?.ok) throw new Error(result?.error || '无法介入当前任务');
    } catch (error) {
      toast(error.message || '无法介入当前任务', 'err');
      button.textContent = '介入当前任务';
      actions.forEach(action => { action.disabled = false; });
    }
  });
  for (const button of $$('.queue-remove, .queue-edit', row)) button.addEventListener('click', async () => {
    const actions = $$('button', button.parentElement);
    actions.forEach(action => { action.disabled = true; });
    const edit = button.classList.contains('queue-edit');
    const kind = button.dataset.kind;
    try {
      if (kind !== 'steering' && kind !== 'followUp') throw Error('队列类型无效');
      if (S.switchingSession || S.state?.sessionId !== sessionId) throw Error('会话正在切换，请稍后再试');
      const remove = async owner => {
        const result = await window.halo.removeQueued({ sessionId, kind, index: Number(button.dataset.index), queue: queues[kind], revision, edit });
        if (!result?.ok) throw new Error(result?.error || '无法撤回等待消息');
        const draft = result.data?.queuedDraft;
        if (!owner || !draft) return;
        composerDrafts.edit(owner, target => {
          target.text = [target.text, draft.text].filter(Boolean).join('\n');
          target.images.push(...draft.images);
          target.start = target.end = target.text.length;
        });
        if (composerDrafts.visible(owner)) $('#input').focus();
      };
      if (edit) await composerDrafts.prepare(remove);
      else await remove();
    } catch (error) {
      toast(error.message || '无法撤回等待消息', 'err');
      actions.forEach(action => { action.disabled = false; });
    }
  });
}

/* ============================================================
   user input / sending
   ============================================================ */
/** @param {AppImage} i @returns {AppPiImage} */
const toPiImage = (i) => ({
  // pi SDK 的规范图片形状是扁平的 {type, mimeType, data}（与 CLI 附件一致）。
  // 千万不能用 {source:{mediaType,data}} 嵌套形状 —— 适配器读 item.mimeType 会拿到 undefined。
  type: "image",
  mimeType: normImageMime(i.mediaType) || sniffImageMime(i.data) || "image/png",
  data: i.data,
});

let mentionItems = [], mentionIndex = 0, mentionStart = 0;
let mentionSearch = 0;
function closeMentions() {
  mentionSearch++;
  $("#mentionMenu").hidden = true;
  $("#input").setAttribute("aria-expanded", "false");
  $("#input").removeAttribute("aria-activedescendant");
}
function updateMentions() {
  const search = ++mentionSearch;
  const input = $("#input"), before = input.value.slice(0, input.selectionStart);
  if (/^\/[^\s]*$/.test(before) && input.selectionStart === input.selectionEnd) return updateCommandSuggestions(before.slice(1));
  // A closing quote completes a file reference; following prose is not a query.
  const match = before.match(/(?:^|\s)@("[^"\n]*|[^\s@"\n]*)$/);
  if (!match || input.selectionStart !== input.selectionEnd) return closeMentions();
  mentionStart = before.length - match[1].length - 1;
  const query = match[1].replace(/^"/, "").toLowerCase();
  const cwd = S.state?.cwd || "";
  const all = cwd ? [{ name: cwd.split(/[\\/]/).filter(Boolean).pop(), path: cwd, dir: true, root: true }] : [];
  const walk = (nodes) => { for (const node of nodes || []) { all.push(node); if (node.children) walk(node.children); } };
  walk(S.treeData?.tree);
  mentionItems = all.filter((n) => (n.name + " " + n.path).toLowerCase().includes(query)).slice(0, 40);
  mentionIndex = 0;
  showFileMentions(input, all[0]?.name);
  if (S.treeData && mentionItems.length < 40) {
    setTimeout(async () => {
      if (search !== mentionSearch || cwd !== S.state?.cwd) return;
      const result = await window.halo.readTree({ query }).catch(() => null);
      if (search !== mentionSearch || cwd !== S.state?.cwd || !result?.data) return;
      const seen = new Set(mentionItems.map(item => item.path));
      const extra = result.data.tree.filter(item => !seen.has(item.path));
      if (!extra.length) return;
      mentionItems = mentionItems.concat(extra).slice(0, 40);
      showFileMentions(input, all[0]?.name);
    }, 180);
  }
}
function showFileMentions(input, projectName) {
  $(".mention-heading").textContent = "文件与文件夹 · " + (projectName || "当前项目");
  const options = $("#mentionOptions"); options.replaceChildren();
  for (const [i, item] of mentionItems.entries()) {
    const button = document.createElement("button");
    button.type = "button"; button.id = "mention-option-" + i;
    button.className = "mention-option"; button.setAttribute("role", "option");
    button.innerHTML = (item.dir ? FOLDER_IC : fileIconFor(item.name)) + '<span><b></b><small></small></span>';
    $("b", button).textContent = item.root ? "当前项目 · " + item.name : item.name;
    $("small", button).textContent = item.path;
    button.title = item.path;
    button.addEventListener("pointerdown", (e) => e.preventDefault());
    button.addEventListener("click", () => insertMention(i));
    options.appendChild(button);
  }
  if (!mentionItems.length) options.innerHTML = '<div class="mention-empty">未找到匹配的文件或文件夹</div>';
  $("#mentionMenu").hidden = false;
  input.setAttribute("aria-controls", "mentionOptions"); input.setAttribute("aria-expanded", "true");
  highlightMention();
}
function updateCommandSuggestions(query) {
  const builtins = [['new','新建会话'],['model','选择模型'],['thinking','设置思考强度'],['compact','压缩当前上下文'],['help','查看帮助']].map(([name,description]) => ({name,description}));
  const commands = [...builtins, ...(S.resources.commands || []), ...(S.resources.prompts || []), ...(S.resources.skills || []).map(s => ({...s,name:'skill:' + s.name}))];
  const unique = new Map();
  for (const c of commands) if (c.name && !unique.has(c.name)) unique.set(c.name,c);
  mentionItems = [...unique.values()].filter(c =>
    c.name.toLowerCase().includes(query.toLowerCase()) ||
    (c.name.startsWith('skill:') && matchesSkillQuery({ name: c.name.slice(6), description: c.description }, query))
  ).map(c => ({...c,command:true}));
  mentionIndex = 0;
  $('.mention-heading').textContent = '系统与插件指令';
  const options = $('#mentionOptions'); options.replaceChildren();
  for (const [i,c] of mentionItems.entries()) {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'mention-option'; button.id = 'mention-option-' + i;
    button.setAttribute('role','option');
    button.innerHTML = '<span><b></b><small></small></span>';
    $('b',button).textContent = '/' + c.name;
    $('small',button).textContent = c.description || '指令';
    button.addEventListener('pointerdown',e => e.preventDefault());
    button.addEventListener('click',() => insertMention(i));
    options.append(button);
  }
  if (!mentionItems.length) { closeMentions(); return; }
  $('#mentionMenu').hidden = false;
  $('#input').setAttribute('aria-controls','mentionOptions');
  $('#input').setAttribute('aria-expanded','true');
  highlightMention();
}
function highlightMention() {
  $$(".mention-option").forEach((b, i) => { b.classList.toggle("active", i === mentionIndex); b.setAttribute("aria-selected", String(i === mentionIndex)); });
  const option = $("#mention-option-" + mentionIndex);
  if (option) { $("#input").setAttribute("aria-activedescendant", option.id); option.scrollIntoView({ block: "nearest" }); }
}
function insertMention(index) {
  const item = mentionItems[index]; if (!item) return;
  const input = $("#input");
  if (item.command) {
    input.setRangeText('/' + item.name + ' ', 0, input.selectionStart, 'end');
    closeMentions(); autoGrow(); input.focus(); return;
  }
  const path = item.path.replace(/\\/g, "/");
  input.setRangeText('@"' + path + '" ', mentionStart, input.selectionStart, "end");
  closeMentions(); autoGrow(); input.focus();
}
function handleMentionKey(e) {
  if ($("#mentionMenu").hidden || e.isComposing) return false;
  if (!["ArrowUp", "ArrowDown", "Enter", "Tab", "Escape"].includes(e.key)) return false;
  if ((e.key === "Enter" || e.key === "Tab") && (!mentionItems.length || e.shiftKey)) {
    closeMentions();
    return false;
  }
  e.preventDefault(); e.stopPropagation();
  if (e.key === "Escape") closeMentions();
  else if (e.key === "Enter" || e.key === "Tab") insertMention(mentionIndex);
  else if (mentionItems.length) { mentionIndex = (mentionIndex + (e.key === "ArrowUp" ? -1 : 1) + mentionItems.length) % mentionItems.length; highlightMention(); }
  return true;
}

// A pending notice belongs to its session even when the message list is rebuilt.
const compactingSessions = new Map();
function createCompactionNotice(result = null) {
  const note = document.createElement('div'); note.className = 'compaction-notice';
  const status = document.createElement('span');
  note.append(status);
  if (result) {
    showCompactionResult(note, status, result);
  } else {
    note.setAttribute('role', 'status');
    note.setAttribute('aria-busy', 'true');
    note.classList.add('is-compacting');
    status.textContent = '正在生成上下文摘要，请稍候…';
  }
  return { note, status };
}
function showCompactionResult(note, status, result) {
  status.textContent = '上下文压缩完成';
  const stats = formatCompactionStats(result.tokensBefore, result.estimatedTokensAfter);
  if (stats) {
    const tokens = document.createElement('span');
    tokens.className = 'compaction-tokens';
    tokens.textContent = ` · ${stats.tokens}`;
    status.append(tokens);
    if (stats.reduction) {
      const reduction = document.createElement('span');
      reduction.className = 'compaction-reduction';
      reduction.textContent = ` · ${stats.reduction}`;
      status.append(reduction);
    }
  }
  if (result.summary?.trim()) attachCompactionSummary(note, status, result.summary);
}
async function compactConversation(instructions) {
  const sessionId = S.state?.sessionId;
  if (compactingSessions.has(sessionId) || S.state?.isCompacting) return toast('上下文正在压缩，请稍候', '');
  const { note, status } = createCompactionNotice();
  compactingSessions.set(sessionId, note);
  $('#messages').append(note); scrollDown();
  try {
    const reply = await window.halo.compact(instructions, sessionId);
    if (!reply?.ok || reply.data?.ok === false) throw Error(reply?.error || reply.data?.error || '压缩失败');
    showCompactionResult(note, status, reply.data || {});
  } catch (error) {
    const message = String(error?.message || error);
    status.textContent = /Nothing to compact|session too small/i.test(message) ? '当前上下文较短，无需压缩。'
      : /Already compacted/i.test(message) ? '当前上下文已压缩，无需重复执行。'
      : /cancelled|AbortError/i.test(message) ? '上下文压缩已取消。'
      : '压缩失败：' + message;
    if (note.isConnected && !S.switchingSession && S.state?.sessionId === sessionId && !/cancelled|AbortError/i.test(message)) toast(status.textContent, 'err');
  } finally {
    note.classList.remove('is-compacting');
    note.removeAttribute('aria-busy');
    compactingSessions.delete(sessionId);
    // Also refresh when the SDK reports "Already compacted" (e.g. after auto compaction).
    if (S.state?.sessionId === sessionId) {
      try {
        const state = await window.halo.getState();
        if (state?.ok && S.state?.sessionId === sessionId && state.data?.sessionId === sessionId) applyState(state.data);
      } catch {}
    }
  }
}
async function send() {
  const input = $("#input");
  const text = input.value.trim();
  if (composerDrafts.current().preparing) return toast("正在准备消息，请稍候再发送", "");
  if (!text && S.images.length === 0 && S.files.length === 0) return;
  if (S.switchingSession) return toast("正在切换会话，请稍候再发送", "");
  const queued = S.streaming || compactingSessions.has(S.state?.sessionId) || S.state?.isCompacting;
  if (queued) {
    if (text.startsWith("/")) return toast("任务进行中，命令暂不可用", "err");
  }

  if (!S.state?.ready) return toast("核心尚未就绪，请稍候", "err");

  // local commands (pi-side commands pass through)
  const lc = text.toLowerCase();
  if (lc === "/new") { input.value = ""; return newSession(); }
  if (lc === "/model") { input.value = ""; return openModal("modelModal"); }
  if (lc === "/thinking") { input.value = ""; return thinking.open(); }
  if (lc === "/compact" || lc.startsWith("/compact ")) {
    input.value = "";
    closeMentions(); autoGrow();
    await compactConversation(text.slice(8).trim() || undefined);
    return;
  }
  if (lc === "/help") { input.value = ""; return openModal("helpModal"); }

  // Accepted user messages are rendered only by message_start, including queued
  // messages. Do not deduplicate by text: identical consecutive prompts are valid.
  const focus = { seq: S.sessionSwitchSeq, sessionId: S.state.sessionId, serverId: S.state.serverId, cwd: S.state.cwd };
  if (!focus.sessionId) return toast("会话尚未就绪，请稍候再发送", "err");
  const sent = composerDrafts.take();
  const sentImages = sent.images;

  try {
    const messageText = [text, ...sent.files.map(file => `@"${file.path.replace(/\\/g, "/")}"`)].filter(Boolean).join("\n");
    const attachments = sentImages.length ? { images: sentImages.map(toPiImage), names: sentImages.map(image => image.name) } : undefined;
    const result = queued
      ? await window.halo.followUp(messageText, attachments, focus.sessionId)
      : await window.halo.prompt(messageText, { preview: currentPreviewContext(), ...attachments }, focus.sessionId);
    if (result?.ok === false) throw new Error(result.error || "指令执行失败");
  } catch (e) {
    toast(`发送失败：${e?.message || e}`, "err");
    // The old draft still owns the input until a switch actually takes effect.
    // A failed switch must keep a rejection received while waiting for IPC.
    sent.rollback((S.switchingSession || focus.seq === S.sessionSwitchSeq) && focus.serverId === S.state?.serverId &&
      focus.sessionId === S.state?.sessionId && focus.cwd === S.state?.cwd);
  } finally { sent.finish(); }
}

const pendingAttachmentSizes = new Map();
let attachmentSizeTimer = null;
function requestAttachmentSize(file, label, type) {
  const entries = pendingAttachmentSizes.get(file) || [];
  entries.push({ label, type }); pendingAttachmentSizes.set(file, entries);
  if (attachmentSizeTimer !== null) return;
  attachmentSizeTimer = setTimeout(async () => {
    attachmentSizeTimer = null;
    const pending = [...pendingAttachmentSizes]; pendingAttachmentSizes.clear();
    for (let offset = 0; offset < pending.length; offset += 100) {
      const batch = pending.slice(offset, offset + 100);
      const result = await window.halo.attachmentFiles(batch.map(([path]) => path)).catch(() => null);
      const metadata = new Map((result?.ok ? result.data : []).map(item => [item.file, item]));
      for (const [path, targets] of batch) {
        const info = metadata.get(path);
        for (const { label, type } of targets) label.textContent = `${type} · ${info?.missing ? '文件不可用' : formatFileSize(info?.bytes)}`;
      }
    }
  }, 0);
}

/** @param {{name:string, path:string}} file */
function attachmentCard(file, queued = false) {
  const card = document.createElement("button");
  card.type = "button";
  card.className = "message-file";
  const extLabel = file.name.includes('.') ? file.name.split('.').pop().toUpperCase() : '文件';
  card.innerHTML = `<span class="message-file-icon" aria-hidden="true">${fileIconFor(file.name)}</span><span class="message-file-info"><span class="message-file-name">${esc(file.name)}</span><span class="message-file-type">${esc(extLabel)}</span></span><svg class="message-file-open" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>`;
  card.title = `预览 ${file.name}`;
  card.setAttribute('aria-label', `预览 ${file.name}`);
  const typeLabel = card.querySelector('.message-file-type');
  requestAttachmentSize(file.path, typeLabel, typeLabel.textContent);
  card.addEventListener('click', () => {
    if (queued && S.switchingSession) return;
    void setPreview(file.path, true, { attachment: true, queueCard: queued ? card : undefined })
      .catch(error => toast(`预览失败：${error.message}`, 'err'));
  });
  return card;
}

function renderUserMsg(text, images, historyHost = S.historyHost, timestamp = null) {
  const display = userMessageFiles(text);
  text = display.text;
  // 对话开始后清掉遗留的系统提示，保持对话流只包含当前对话内容
  if (!historyHost) $$("#messages > .notice").forEach((n) => n.remove());
  const wrap = document.createElement("div");
  wrap.className = "msg user";
  if (Number.isFinite(timestamp)) wrap.dataset.historyTime = String(timestamp);
  const imgs = (images || []).map((i) =>
    `<img src="data:${i.mediaType};base64,${i.data}" title="${esc(i.name)}" />`).join("");
  wrap.innerHTML = `
    ${imgs ? `<div class="imgs">${imgs}</div>` : ""}
    ${text ? `<div class="bubble">${rich(text)}</div>` : ""}`;
  if (display.files.length) {
    const files = document.createElement("div");
    files.className = "message-files";
    files.setAttribute("aria-label", "上传的文件");
    for (const file of display.files) files.appendChild(attachmentCard(file));
    wrap.appendChild(files);
  }
  $$(".imgs img", wrap).forEach((img) => {
    img.tabIndex = 0; img.setAttribute("role", "button"); img.setAttribute("aria-label", "放大查看截图");
    img.addEventListener("click", () => openConversationImagePreview(img));
    img.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openConversationImagePreview(img); } });
  });
  (historyHost || $("#messages")).appendChild(wrap);
  if (!historyHost) {
    scrollDown(true);
    historyRail?.refresh();
  }
  return wrap;
}

function abort() {
  if (S.switchingSession || !S.state?.sessionId) return;
  window.halo.abort(S.state.sessionId).then(result => {
    if (!result?.ok) toast(result?.error || "中止失败", "err");
  }).catch(error => toast(error.message || "中止失败", "err"));
  S.retrying = false;
  toast("已请求中止");
}

/* ============================================================
   history restore
   ============================================================ */
async function restoreHistory(viewOverride) {
  // An explicit new-conversation action owns the empty view until it settles.
  if (S.newSessionPending) return;
  const switchSeq = S.sessionSwitchSeq;
  const r = viewOverride ? { ok: true, data: viewOverride, error: undefined } : await window.halo.snapshotView(true);
  if (switchSeq !== S.sessionSwitchSeq) return;
  if (!r?.ok) throw new Error(r?.error || "无法恢复会话");
  const view = r.data;
  clearChat(true);
  const historyHost = document.createElement("div");
  historyHost.className = "restoring";
  S.historyHost = historyHost;
  applyState(view.state);
  if (view.queued) {
    S.queued = view.queued;
    renderQueue();
  }
  restoredEventSeq = view.seq;
  await renderHistoryPage(view, switchSeq, historyHost);
}

// Earlier pages can be built while a reply is streaming. Keep their detached
// turns and tool records separate from the live renderer across every yield.
async function renderHistoryPage(view, switchSeq, historyHost, earlier = false) {
  const context = earlier ? { turn: null, historyHost, toolCards: new Map() } : S;
  // Keep the same node if the request settles while the history chunks render.
  const compactionNotice = !earlier && !view.compactionSaved && compactingSessions.get(view.state?.sessionId);
  // A direct history jump can trim the start of a page. Use absolute offsets
  // and keep notices between turns so they never split a tool call or answer.
  const start = view.before || 0;
  const compactions = (view.compactions || []).filter(item => !start || item.offset > start);
  let nextCompaction = 0;
  const appendCompactions = through => {
    while (nextCompaction < compactions.length && compactions[nextCompaction].offset <= through) {
      historyHost.appendChild(createCompactionNotice(compactions[nextCompaction++]).note);
    }
  };
  const msgs = [...(view.messages || [])];
  if (view.partial) msgs.push({ ...view.partial, __partial: true });
  const live = !earlier && !!view.state?.isStreaming;
  const liveAfter = live ? msgs.findLastIndex(m => m.role === 'user') : msgs.length;
  // 历史回放不播入场动效（切换会话/启动时保持安静）
  // Build off-screen so intermediate chunks never paint or change scroll position.
  const toolCards = new Map(); // toolCallId -> 卡片引用，用于回填 toolResult
  /* 逐条恢复：离屏分块，避免隐藏窗口的动画帧限速拖住启动。 */
  let turnStart = null, savedTiming = null;
  const restoreOne = (m, index) => {
    const timestamp = m.timestamp ? new Date(m.timestamp).getTime() : null;
    if (m.role !== 'user' && context.turn && timestamp) context.turn.__endedAt = savedTiming?.end || timestamp;
    if (m.role === "user") {
      const { text, images } = userMessageParts(m);
      if (text.trim() || images.length) {
        finalizeTurn(context);
        appendCompactions(start + index);
        const prompt = renderUserMsg(text, images, historyHost, m.timestamp);
        prompt.dataset.historyOffset = String((view.before || 0) + index);
        savedTiming = view.turnTimings?.[String(m.timestamp)] || null;
        turnStart = savedTiming?.start || timestamp;
      }
      return;
    }
    if (m.role === "toolResult") {
      // 回填到对应工具卡片：状态点/耗时/输出
      const rec = toolCards.get(m.toolCallId);
      if (rec) {
        const text = (m.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
        if (rec.subagents) {
          finishSubagents(rec, m.subagents ?? m.details?.subagents, stepTimings.get(rec.card)?.end || timestamp,
            m.isError ? text || '委派失败' : '', m.durationMs);
          return;
        }
        if (!m.isError) collectArtifactResult(context.turn, rec.toolName, text,
          m.timestamp && rec.startedAt ? timestamp - rec.startedAt : undefined, m.details);
        rec.out.dataset.has = "1";
        const diff = m.details?.diff || m.details?.patch;
        if (!m.isError && FILE_TOOLS.has(rec.toolName)) applyToolDiffStat(rec.card, diff, rec.toolName, rec.args);
        renderToolResult(rec.card, {
          toolName: rec.toolName,
          args: rec.args,
          text,
          details: m.details,
          isError: m.isError,
          readImage: readImageSource(rec, m.content || [], text, m.imageMessage ?? (start + index), m.toolCallId),
          onOpenFile: openToolFile,
        });
        if (!m.isError && AUTO_OPEN_TOOLS.has(rec.toolName) && text.trim()) setToolDetailsOpen(rec.card, true);
        rec.card.classList.remove("running");
        rec.card.classList.add(toolOutcome(m.isError, text));
        const timing = stepTimings.get(rec.card);
        finishToolTiming(rec, timing?.end || timestamp, m.durationMs);
      }
      return;
    }
    if (m.role !== "assistant") return;
    const turn = ensureTurn(context);
    turn.__history = true;
    turn.__outputRate ||= new OutputRate(savedTiming?.outputRate);
    if (!savedTiming?.outputRate && !m.__partial) turn.__outputRate.addHistorical(m);
    if (!m.__partial) (turn.__turnCost ||= new TurnCost()).add(m);
    turn.__startedAt = turnStart;
    turn.__endedAt = savedTiming?.end || timestamp;
    turn.__estimated = !savedTiming;
    // The SDK may already be streaming tool arguments while the thinking
    // interval is still open. Only resume the newest unfinished block.
    const liveThought = m.__partial && m.content?.findLast(c => c.type === 'thinking' &&
      (c.stepTiming?.start ? !c.stepTiming.end : c === m.content.at(-1)));
    for (const c of m.content || []) {
      if (c.type === "thinking") {
        if (!c.thinking || !c.thinking.trim()) continue;
        // 与实时渲染一致：折叠的思考块，点开看全文
        const d = document.createElement("details");
        d.className = "think";
        d.innerHTML = `<summary>${thinkingIcon()}<span class="think-preview"></span><span class="think-label">思考</span></summary><div class="think-body"></div>`;
        turn.appendChild(d);
        $(".think-body", d).innerHTML = rich(c.thinking);
        $(".think-preview", d).textContent = thinkPreviewText(c.thinking);
        if (m.__partial) S.thinkStreamed = true;
        const timing = index > liveAfter && c.stepTiming;
        if (timing?.start) stepTimings.set(d, timing);
        if (c === liveThought) {
          const t0 = timing?.start || timestamp || 0;
          d.classList.add('running');
          if (t0) stepTimings.set(d, { start: t0 });
          S.thinking = { el: d, body: $(".think-body", d), label: $(".think-label", d), preview: $(".think-preview", d), buf: c.thinking, t0 };
        } else if (timing?.end) {
          $(".think-label", d).textContent = formatDuration(Math.max(1, (timing.end - timing.start) / 1000));
        }
      } else if (c.type === "toolCall") {
        // 与实时渲染一致的工具时间线，输出区待对应 toolResult 回填
        const timing = index > liveAfter && view.toolTimings?.[c.id];
        if (c.name === 'delegate_tasks') {
          const rec = subagentRecord(c.id, c.arguments, timing?.start || timestamp, view.state?.sessionId || S.state?.sessionId);
          if (timing?.start) stepTimings.set(rec.card, timing);
          toolCards.set(c.id, rec);
          turn.appendChild(rec.card);
          continue;
        }
        const card = document.createElement("div");
        card.className = "tool running" + (FILE_TOOLS.has(c.name) ? " is-file-tool" : "");
        card.dataset.tool = c.name;
        card.innerHTML = `
          <div class="tool-line" title="${esc(c.name)}">
            ${toolIcon(c.name)}
            <span class="tool-name">${esc(toolLabel(c.name))}</span>
            <span class="tool-arg"></span>
            <span class="tool-diff-stat" hidden></span>
            <span class="tool-elapsed"></span>
            <svg class="tool-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg>
          </div>
          <div class="tool-out" hidden></div>`;
        renderToolArg($(".tool-arg", card), c.name, c.arguments);
        const out = $(".tool-out", card);
        wireToolDetails(card, c.arguments, { toolName: c.name, onOpenFile: openToolFile });
        turn.appendChild(card);
        if (timing?.start) stepTimings.set(card, timing);
        toolCards.set(c.id, {
          card, out, arg: $(".tool-arg", card), elapsedEl: $(".tool-elapsed", card), toolName: c.name,
          args: c.arguments || {},
          prompt: c.arguments?.prompt || '',
          referenceCount: Array.isArray(c.arguments?.references) ? c.arguments.references.length : 0,
          startedAt: timing?.start || timestamp || 0,
        });
      } else if (c.type === "text") {
        if (!c.text || !c.text.trim()) continue;
        const md = document.createElement("div");
        md.className = "md";
        md.innerHTML = rich(c.text);
        turn.appendChild(md);
        turn.__texts.push(c.text);
        if (m.__partial) { S.assistant = md; S.assistantText = c.text; }
      }
    }
    if (!m.__partial && m.stopReason === 'error' && m.errorMessage) {
      renderModelError(m.errorMessage, { provider: m.provider, model: m.model }, context);
    }
  };
  await new Promise((resolve, reject) => {
    let i = 0;
    const CHUNK = 24;
    const step = () => {
      try {
        if (switchSeq !== S.sessionSwitchSeq) { resolve(); return; }
        const end = Math.min(i + CHUNK, msgs.length);
        const deadline = performance.now() + 6;
        for (; i < end; i++) {
          restoreOne(msgs[i], i);
          if (performance.now() >= deadline) { i++; break; }
        }
        // The history is built off-screen. It need not wait for paint frames,
        // which can arrive only once per second while the launch window is up.
        if (i < msgs.length) setTimeout(step, 0);
        else resolve();
      } catch (error) {
        if (S.historyHost === historyHost) S.historyHost = null;
        reject(error);
      }
    };
    step();
  });
  if (switchSeq !== S.sessionSwitchSeq) return;
  // 没等到结果的工具调用：会话仍在执行则交给实时事件流续接（同步到 S.toolCards），否则标成完成
  for (const [id, rec] of toolCards) {
    if (rec.card.classList.contains("running") && live && context.turn?.contains(rec.card)) {
      // The SDK may already have streamed the next call's arguments. Its
      // real tool_execution_start event will create the row once it starts.
      if (view.activeTools && !Object.hasOwn(view.activeTools, id)) {
        rec.card.remove();
        continue;
      }
      if (!stepTimings.has(rec.card) && rec.startedAt) stepTimings.set(rec.card, { start: rec.startedAt });
      if (rec.subagents) {
        rec.subagents.update(view.subagentProgress?.[id]);
      } else if (rec.toolName === 'image_generate') {
        rec.card.classList.add('has-progress-card');
        const ownerTurn = rec.card.closest('.turn');
        rec.imageProgress = mountImageProgress(ownerTurn,
          { startedAt: rec.startedAt || view.startedAt || Date.now(), stage: 'generating', prompt: rec.prompt, referenceCount: rec.referenceCount, ...view.imageProgress?.[id] });
        insertTurnContent(ownerTurn, rec.imageProgress.card);
      } else if (rec.toolName === 'video_generate' && view.videoProgress?.[id] && view.videoProgress[id].status !== 'awaiting_confirmation') {
        ensureVideoProgress(rec, {
          startedAt: rec.startedAt || view.startedAt || Date.now(),
          prompt: rec.prompt,
          ...view.videoProgress[id],
        });
      }
      S.toolCards.set(id, rec);
      setDesktopProgress(rec);
      continue;
    }
    if (rec.card.classList.contains("running")) {
      if (rec.subagents) {
        finishSubagents(rec, null, stepTimings.get(rec.card)?.end);
        continue;
      }
      rec.card.classList.remove("running");
      rec.card.classList.add("done");
      rec.out.dataset.has = "1";
      rec.out.textContent = "（无结果记录）";
    }
  }
  if (live) {
    const turn = ensureTurn();
    turn.__history = false;
    turn.__estimated = false;
    turn.__startedAt = view.startedAt || turnStart || Date.now();
    compactToolTimeline(turn);
    S.activeTools = view.activeTools ? new Map(Object.entries(view.activeTools))
      : new Map([...S.toolCards].map(([id, rec]) => [id, rec.toolName]));
    setStreamingUI(true);
    updateTurnStatus();
    showTurnArtifacts(turn);
  } else finalizeTurn(context);
  appendCompactions(start + msgs.length);
  for (const node of historyHost.children) node.classList.add("history-message");
  if (earlier) return;
  if (compactionNotice) {
    historyHost.appendChild(compactionNotice);
  } else if (!view.compactionSaved && view.state?.isCompacting && S.state?.isCompacting) {
    // Automatic compaction has no local request to update the notice on completion.
    const { note } = createCompactionNotice();
    note.classList.add('compaction-observed');
    historyHost.appendChild(note);
  }
  $("#messages").replaceChildren(...historyHost.childNodes);
  S.historyHost = null;
  if (view.before) {
    S.historyPager = mountHistoryPager($("#messages"), view.state.sessionId, view.before, S, renderHistoryPage, historyRail?.refresh);
  }
  scrollDown(true);
  historyRail?.reset(view.state?.sessionId, view.before || 0);
  conversationMotion.reveal($("#messages").childElementCount ? $("#messages") : ($("#chatStage") || $("#chatWelcome")));
  if (live && window.halo.videoConfirmations) {
    const pending = await window.halo.videoConfirmations().catch(() => null);
    if (switchSeq !== S.sessionSwitchSeq) return;
    for (const request of pending?.ok ? pending.data : []) {
      const rec = S.toolCards.get(request.callId);
      if (rec?.toolName === 'video_generate' && rec.card.classList.contains('running') && normPath(request.cwd) === normPath(S.state?.cwd || '')) {
        if (rec.videoProgressCard) {
          rec.videoProgressCard.remove();
          rec.videoProgressCard = null;
          rec.card.classList.remove('has-progress-card');
        }
        mountVideoConfirmation(rec.card, request);
        const archive = rec.card.closest('details.tool-history');
        if (archive) archive.open = true;
        rec.videoProgress = `${request.providerName} · ${request.model} · 等待确认`;
        rec.arg.textContent = rec.videoProgress;
        updateToolHistory(archive);
        updateTurnStatus();
        scrollDown();
      }
    }
  }
}

/* ============================================================
   sessions / resources / models
   ============================================================ */
let sessionListRequest = 0;
async function loadSessions({ refreshProjects = true } = {}) {
  const request = ++sessionListRequest, cwd = S.state?.cwd;
  if (refreshProjects) void loadProjects();
  const r = await window.halo.listSessions();
  if (request !== sessionListRequest || cwd !== S.state?.cwd) return;
  S.sessions = (r?.data || []).filter(sessionNotDeleted);
  if (!$("#chatSessionMenu")?.hidden) renderChatSessionMenu();
  const cur = normPath(S.state?.sessionFile || "");
  const list = $("#sessionList");
  if (!S.sessions.length) {
    list.innerHTML = `<div class="res-empty">当前项目还没有会话</div>`;
    return;
  }
  list.innerHTML = "";
  mountConversationList(list, S.sessions, { scope: "sessions:" + normPath(cwd || ""), active: cur, render(s) {
    const item = document.createElement("div");
    item.className = "session-item";
    // 右侧正在显示的会话在左侧高亮标记，避免分不清当前处于哪个对话
    const isCur = cur && normPath(s.file || "") === cur;
    if (isCur) item.classList.add("active");
    const file = (s.file || "").split(/[\\/]/).pop().replace(/\.jsonl$/, "");
    const main = document.createElement("button");
    main.className = "s-main";
    main.dataset.conversationFile = s.file || "";
    main.innerHTML = `<span class="s-head"><span class="s-name">${esc(s.name || friendlySession(file))}</span>
      ${s.running ? `<span class="s-run"><i class="s-busy"></i>运行中</span>` : ""}</span>
      <span class="s-meta">${s.modified ? new Date(s.modified).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : ""}${s.messageCount != null ? " · " + s.messageCount + "条" : ""}</span>`;
    main.addEventListener("click", () => {
      // 多会话并发：执行中也可切换会话，后台任务继续运行
      openSession(s.file);
    });
    const del = document.createElement("button");
    del.className = "s-del";
    del.title = "删除会话";
    del.innerHTML = `<svg viewBox="0 0 24 24" class="ic" aria-hidden="true"><path d="M4 6h16M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6 6l.8 13a2 2 0 0 0 2 1.8h6.4a2 2 0 0 0 2-1.8L18 6M10 10.5v6M14 10.5v6"/></svg>`;
    del.addEventListener("click", (e) => {
      e.stopPropagation();
      requestDeleteSession(s, item, del);
    });
    item.append(main, del);
    syncSessionDeleteControls(s, item, del);
    return item;
  } });
}

// Keep confirmation/pending state by file, since background updates rebuild rows.
const sessionDeletions = new Map();
const sessionNotDeleted = session => !sessionDeletions.get(normPath(session.file))?.deleted;
function syncSessionDeleteControls(session, item, del) {
  const state = sessionDeletions.get(normPath(session.file));
  item.classList.toggle("confirm", !!state && !state.pending && !state.deleted);
  if (state?.pending) item.setAttribute("aria-busy", "true");
  else item.removeAttribute("aria-busy");
  for (const button of item.querySelectorAll("button")) button.disabled = !!state?.pending;
  del.title = state?.pending ? "正在删除会话" : state ? "再次点击确认删除" : "删除会话";
}
function syncSessionDeleteRows(file) {
  const buttons = /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-conversation-file]'));
  for (const button of buttons) {
    if (normPath(button.dataset.conversationFile) !== normPath(file)) continue;
    const row = button.closest('.server-conversation-row, .session-item');
    if (!row) continue;
    if (sessionDeletions.get(normPath(file))?.deleted) { row.remove(); continue; }
    syncSessionDeleteControls({ file }, row, row.querySelector('.server-conversation-delete:not(.server-conversation-rename), .s-del'));
  }
}
/* Two clicks confirm deletion, including across background list refreshes. */
async function requestDeleteSession(s, item, del) {
  const key = normPath(s.file), previous = sessionDeletions.get(key);
  if (previous?.pending || previous?.deleted) return;
  if (!previous) {
    const state = { timer: setTimeout(() => {
      if (sessionDeletions.get(key) !== state) return;
      sessionDeletions.delete(key);
      syncSessionDeleteRows(s.file);
    }, CONFIRM_RESET_MS) };
    sessionDeletions.set(key, state);
    syncSessionDeleteControls(s, item, del);
    syncSessionDeleteRows(s.file);
    return;
  }
  clearTimeout(previous.timer);
  const isCurrent = normPath(S.state?.sessionFile) === key;
  if (isCurrent && S.streaming) {
    sessionDeletions.delete(key); syncSessionDeleteRows(s.file);
    return toast("任务进行中，先按 Esc 中止再删除", "err");
  }
  sessionDeletions.set(key, { pending: true });
  syncSessionDeleteRows(s.file);
  const switchSeq = S.sessionSwitchSeq;
  try {
    const r = await window.halo.deleteSession(s.file);
    if (!r?.ok) throw new Error(r?.error || "删除失败");
    // Remove immediately, before restoring another conversation. Retain a
    // tombstone so older list replies cannot resurrect a deleted row.
    sessionDeletions.set(key, { deleted: true });
    composerDrafts.forgetSession(s.file);
    S.sessions = S.sessions.filter(sessionNotDeleted);
    syncSessionDeleteRows(s.file);
    toast("会话已删除", "ok");
    void Promise.all([loadSessions(), refreshServers()]).catch(() => {});
    if (r.data?.switched && switchSeq === S.sessionSwitchSeq) {
      clearChat();
      await restoreHistory();
    }
  } catch (error) {
    // A history reload failure must not undo a successful deletion.
    if (!sessionDeletions.get(key)?.deleted) {
      sessionDeletions.delete(key);
      syncSessionDeleteRows(s.file);
      void Promise.all([loadSessions(), refreshServers()]).catch(() => {});
    }
    toast(error.message || "删除失败", "err");
  }
}

const normPath = (p) => String(p || "").replace(/\\/g, "/").replace(/\/$/, "").toLowerCase();

/* ---- 工作区记忆：关闭时记住项目 + 当前会话，下次启动恢复到关闭时状态 ---- */
function saveWorkspace() {
  workspaceMemory.remember(S.state, document.querySelector('.nav-item.active')?.getAttribute('data-tab'));
}
async function restoreWorkspace() {
  const saved = workspaceMemory.initial();
  if (!saved || !saved.cwd) { await restoreHistory(); workspaceMemory.finish(); saveWorkspace(); return; }
  // 恢复项目目录
  if (normPath(saved.cwd) !== normPath(S.state?.cwd || "")) {
    const r = await window.halo.useProject(saved.cwd);
    if (r?.ok) {
      const state = await window.halo.getState();
      if (state?.ok && state.data) applyState(state.data);
      await applyProjectReset();
      await loadTree(true);
      await loadSessions({ refreshProjects: false });
      await loadResources();
    }
  }
  // 恢复上次会话
  if (normPath(saved.cwd) === normPath(S.state?.cwd)) {
    if (saved.draft && (S.state?.messageCount || (S.state?.serverId || null) !== (saved.serverId || null))) {
      const reply = saved.serverId ? await window.halo.serverNewSession(saved.serverId) : await window.halo.newSession(saved.cwd);
      if (reply?.ok && reply.data) applyState(reply.data);
    } else if (!saved.draft && saved.session && normPath(saved.session) !== normPath(S.state?.sessionFile)) {
      // Main validates file ownership/existence; deleted conversations fall back
      // to the project's available session instead of blocking startup.
      const reply = await window.halo.openSession(saved.session);
      if (reply?.ok && reply.data) applyState(reply.data);
    }
  }
  await restoreHistory();
  if (['chat', 'skills', 'git'].includes(saved.tab)) {
    const tab = /** @type {HTMLElement} */ (document.querySelector(`.nav-item[data-tab="${saved.tab}"]`));
    tab?.click();
  }
  workspaceMemory.finish();
  saveWorkspace();
}

function setConversationWaiting(waiting) {
  if (waiting) S.nextPrompt?.dismiss();
  $("#conversationWaiting").hidden = !waiting;
  if (waiting) $("#chat").setAttribute("aria-busy", "true");
  else $("#chat").removeAttribute("aria-busy");
}

async function openSession(file) {
  conversationMotion.cancel();
  const seq = ++S.sessionSwitchSeq;
  const previousCwd = S.state?.cwd;
  S.switchingSession = true;
  setConversationWaiting(true);
  try {
    const r = await window.halo.openSession(file);
    if (seq !== S.sessionSwitchSeq) return;
    if (!r?.ok) throw Error(r?.error || '打开对话失败');
    const projectChanged = normPath(previousCwd || '') !== normPath(r.data?.cwd || '');
    if (projectChanged) await applyProjectReset(true);
    if (r?.data) applyState(r.data); // 同步焦点流状态；历史就绪后再替换可见消息
    await restoreHistory();
    if (seq !== S.sessionSwitchSeq) return;
    // Sidebar/file refreshes must not keep conversation actions locked.
    void Promise.all([loadSessions(), loadResources(), ...(projectChanged ? [loadTree(true)] : [])]).catch(() => {});
  } catch (e) {
    if (seq === S.sessionSwitchSeq) toast(`打开失败：${e?.message || e}`, "err");
  } finally {
    if (seq === S.sessionSwitchSeq) finishSessionSwitch();
  }
}

async function newSession(projectCwd) {
  if (S.newSessionPending) return;
  const targetCwd = typeof projectCwd === "string" ? projectCwd : undefined;
  const previousCwd = S.state?.cwd;
  // 多会话并发：执行中也可开新会话，原任务后台继续
  const seq = ++S.sessionSwitchSeq;
  S.switchingSession = true;
  setConversationWaiting(true);
  S.newSessionPending = true;
  S.historyHost = null;
  const messages = $("#messages");
  const previousMessages = [...messages.childNodes];
  const previousScroll = messages.scrollTop;
  messages.replaceChildren();
  conversationMotion.reveal($("#chatStage") || $("#chatWelcome"));
  $("#chat").setAttribute("aria-busy", "true");
  try {
    const r = await window.halo.newSession(targetCwd);
    if (seq !== S.sessionSwitchSeq) return;
    if (!r?.ok) throw Error(r?.error || '新建对话失败');
    const projectChanged = normPath(previousCwd) !== normPath(r.data?.cwd);
    if (projectChanged) applyProjectReset();
    else clearChat();
    if (r?.data) applyState(r.data);
    void loadQuota(S.state?.model?.provider, true);
    toast("新会话已开启", "ok");
    void Promise.all([loadSessions(), loadResources(), ...(projectChanged ? [loadTree(true)] : [])]).catch(() => {});
  } catch (e) {
    if (seq === S.sessionSwitchSeq) {
      messages.replaceChildren(...previousMessages);
      messages.scrollTop = previousScroll;
      conversationMotion.reveal(messages);
      toast(`新建失败：${e?.message || e}`, "err");
    }
  } finally {
    S.newSessionPending = false;
    if (seq === S.sessionSwitchSeq) finishSessionSwitch();
  }
}

function finishSessionSwitch() {
  S.switchingSession = false;
  setConversationWaiting(false);
  const events = pendingSessionEvents;
  pendingSessionEvents = [];
  for (const item of events) handlePiEvent(item.event, item.sessionId, item.seq);
}

function clearChat(preserveMessages = false) {
  historyRail?.clear();
  S.historyPager?.stop();
  S.historyPager = null;
  restoredEventSeq = 0;
  S.historyHost = null;
  if (!preserveMessages) $("#messages").innerHTML = "";
  S.toolCards.clear();
  S.assistant = null;
  S.turn = null;
  S.assistantText = "";
  S.thinking = null;
  S.thinkStreamed = false;
  S.activeTools.clear();
  S.retrying = false;
  S.activity = [];
  S.queued = { steering: [], followUp: [], steeringAttachments: [], followUpAttachments: [] };
  renderQueue();
  setStreamingUI(false);
}

let resourceRequest = 0;
async function loadResources() {
  const request = ++resourceRequest;
  const sessionId = S.state?.sessionId;
  const r = await window.halo.listResources();
  if (request !== resourceRequest || sessionId !== S.state?.sessionId) return;
  S.resources = r?.data || { skills: [], prompts: [], extensions: [] };
  if (!$("#mentionMenu").hidden && $("#input").value.startsWith('/')) updateMentions();
}

/* ---- models ---- */
let modelsRefreshing = false;
async function loadModels() {
  const [r, dr] = await Promise.all([window.halo.listModels(), window.halo.defaultModelGet().catch(() => null)]);
  S.models = (r?.data || []).filter((m) => !m.error);
  S.defaultModel = dr?.data || "";
  renderModelList($("#modelSearch")?.value || "");
  refreshTurnCosts(S.state?.billingFx);
}
function setModelSyncStatus(text, tone = "") {
  const el = $("#modelSyncStatus");
  if (!el) return;
  el.textContent = text || "";
  el.classList.toggle("is-warn", tone === "warn");
  el.classList.toggle("is-err", tone === "err");
  el.hidden = !text;
}
async function refreshModelsList({ force = true, silent = false } = {}) {
  if (modelsRefreshing || typeof window.halo.refreshModels !== "function") return;
  modelsRefreshing = true;
  const btn = $("#modelRefresh");
  if (btn && !silent) {
    btn.disabled = true;
    btn.classList.add("is-spinning");
    setModelSyncStatus("正在从已登录供应商同步最新模型…");
  }
  try {
    const r = await window.halo.refreshModels({ force });
    if (!r?.ok) {
      const msg = `刷新模型失败：${r?.error || ""}`;
      if (!silent) { setModelSyncStatus(msg, "err"); toast(msg, "err"); }
      return;
    }
    const payload = r.data || {};
    if (Array.isArray(payload.models)) {
      const prevIds = new Set(S.models.map((m) => `${m.provider}/${m.id}`));
      S.models = payload.models.filter((m) => !m.error);
      const changed = S.models.length !== prevIds.size || S.models.some((m) => !prevIds.has(`${m.provider}/${m.id}`));
      if (!silent || changed) {
        renderModelList($("#modelSearch")?.value || "");
        if ($("#setPane-login")?.classList.contains("active")) void loadDefaultModels();
      }
    }
    if (!silent) {
      const added = Array.isArray(payload.addedIds) ? payload.addedIds : [];
      const refreshed = Array.isArray(payload.refreshedProviders) ? payload.refreshedProviders : [];
      const errorEntries = Object.entries(payload.errors || {});
      const parts = [];
      if (added.length) {
        const preview = added.slice(0, 3).map((x) => x.split("/").slice(1).join("/")).join("、");
        parts.push(`新增 ${added.length} 个模型：${preview}${added.length > 3 ? " 等" : ""}`);
      } else if (refreshed.length) {
        parts.push(`已同步 ${refreshed.join("、")}（已是最新）`);
      }
      if (errorEntries.length) {
        const errSummary = errorEntries.map(([p, msg]) => `${p}：${msg}`).join("；");
        parts.push(errSummary);
        const full = parts.join("；");
        setModelSyncStatus(full, "warn");
        toast(errSummary, "warn");
      } else {
        const full = parts.join("；") || "模型列表已是最新";
        setModelSyncStatus(full);
        toast(full, "ok");
      }
    }
  } catch (error) {
    const msg = `刷新模型失败：${error?.message || error}`;
    if (!silent) { setModelSyncStatus(msg, "err"); toast(msg, "err"); }
  } finally {
    modelsRefreshing = false;
    if (btn) { btn.disabled = false; btn.classList.remove("is-spinning"); }
  }
}
function renderModelList(q) {
  const list = $("#modelList");
  const models = S.models.filter((m) =>
    !q || (m.name + m.id + m.provider).toLowerCase().includes(q.toLowerCase()));
  if (!models.length) {
    list.innerHTML = S.models.length ? '<div class="model-empty">没有匹配的模型</div>' :
      '<div class="model-empty">尚未发现可用模型。登录账户或添加 API Key 后即可选择模型。<p><button type="button" class="mini-btn accent">配置模型账户</button></p></div>';
    list.querySelector("button")?.addEventListener("click", () => {
      closeModal($("#modelModal"));
      openAuthModal();
    });
    return;
  }
  const groups = new Map();
  for (const m of models) {
    if (!groups.has(m.provider)) groups.set(m.provider, []);
    groups.get(m.provider).push(m);
  }
  list.innerHTML = "";
  for (const [prov, ms] of groups) {
    const g = document.createElement("div");
    g.className = "model-group-label";
    g.textContent = prov;
    list.appendChild(g);
    for (const m of ms) {
      const cur = S.state?.model;
      const key = m.provider + "/" + m.id;
      const isCur = cur && cur.provider === m.provider && cur.id === m.id;
      const isDef = S.defaultModel === key;
      const b = document.createElement("button");
      b.className = "model-item" + (isCur ? " current" : "");
      b.innerHTML = `
        <span class="mi-info"><div class="mi-name">${esc(m.name)}</div><div class="mi-id">${esc(m.provider)}/${esc(m.id)}</div></span>
        <span class="mi-meta">${m.reasoning ? "reasoning · " : ""}${fmtTokens(m.contextWindow)}
          <button class="mi-def${isDef ? " on" : ""}" data-key="${esc(key)}" title="设为默认模型（新会话自动使用）">${isDef ? "★ 默认" : "☆ 设默认"}</button>
        </span>`;
      b.prepend(modelIcon(m.provider));
      b.setAttribute('aria-pressed', String(!!isCur));
      b.querySelector(".mi-def").addEventListener("click", async (e) => {
        e.stopPropagation();
        if (!(e.currentTarget instanceof HTMLButtonElement)) return;
        const key = e.currentTarget.dataset.key; // await 前同步取值（await 后 currentTarget 为 null）
        const r = await window.halo.defaultModelSet(key);
        if (r?.ok) {
          S.defaultModel = key;
          renderModelList($("#modelSearch").value || "");
          toast(`默认模型已设置：${m.name}`, "ok");
        } else toast(`设置失败：${r?.error || ""}`, "err");
      });
      b.addEventListener("click", async () => {
        const r = await window.halo.setModel(m.provider, m.id);
        if (r?.ok) { applyState(r.data); closeModal(); toast(`已切换到 ${m.name}`, "ok"); }
        else toast(r?.error || "切换失败", "err");
      });
      list.appendChild(b);
    }
  }
}

/* ============================================================
   UI wiring
   ============================================================ */
async function openFileExternally(file) {
  if (!file) return toast("请先选择文件", "err");
  try {
    const result = await window.halo.openPath(file);
    if (!result?.ok) throw new Error(result?.error || "无法打开文件");
  } catch (error) { toast("外部打开失败：" + (error?.message || error), "err"); }
}

function handleEscape(event) {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat) return;
  if (document.querySelector('select:open, .image-viewer[open]')) return;
  const modal = modalMotion.top();
  if (modal?.id === 'gitRepositoryDialog') return; // Native cancel keeps running operations visible.
  const consume = () => { event.preventDefault(); event.stopImmediatePropagation(); };
  if (modal) { consume(); closeModal(modal); return; }
  if ($('.modal:not([hidden])')) return; // A closing animation still owns the keyboard.
  if (!$('#chatSessionMenu').hidden) {
    consume(); closeChatSessionMenu(true); $('#chatWorkspace').focus(); return;
  }
  if (!$('#previewAddressForm').hidden) {
    consume(); closePreviewAddress(); $('#btnBrowser').focus(); return;
  }
  if (document.body.classList.contains('sb-drawer-open') || event.target?.closest?.('#termHost, #wsTree input')) return;
  if (historyRail?.closePreview()) { consume(); return; }
  if (S.streaming && !S.switchingSession) { consume(); abort(); }
}

function wireUI() {
  const liveCall = initLiveCall({ getSessionId: () => S.state?.ready && !S.switchingSession ? S.state.sessionId : null,
    configure: () => liveSettings.open(), showError: message => toast(message, 'err') });
  liveSettings = initLiveSettings({ openSettings, onPreviewChange: liveCall.preview });
  const restorePlaceholder = initWelcome({ input: $("#input"), drafts: composerDrafts, isReady: () => S.state?.ready, resizeComposer });
  S.nextPrompt = initNextPrompt({ input: $("#input"), state: S, drafts: composerDrafts, restorePlaceholder, resizeComposer });
  $("#btnOpenFile").addEventListener("click", () => openFileExternally(S.previewFile));
  // window controls
  $("#winMin").addEventListener("click", () => window.halo.minimize());
  $("#winMax").addEventListener("click", () => window.halo.maximize());
  $("#winClose").addEventListener("click", () => window.halo.close());
  $('#themeToggle').addEventListener('click', event => {
    const current = themeMotion.target || document.documentElement.dataset.theme;
    themeMotion.switchTo(current === 'light' ? 'dark' : 'light', event.currentTarget);
  });

  // sidebar tabs
  syncThemeChoices();
  $$(".nav-item").forEach((btn) => btn.addEventListener("click", () => {
    $$(".nav-item").forEach((b) => b.classList.toggle("active", b === btn));
    const tab = btn.dataset.tab;
    $$(".side-section").forEach((p) => p.classList.toggle("active", p.dataset.pane === tab));
    saveWorkspace();
  }));
  window.addEventListener('pagehide', saveWorkspace);

  // quick actions（快捷操作已移除，功能入口：新会话在会话页 / 模型在输入框旁 / compact、help 走斜杠命令）
  $("#btnNewSession").addEventListener("click", newSession);

  // auth card
  $("#authBtn").addEventListener("click", openAuthModal);

  // settings
  $("#btnSettings").addEventListener("click", openSettings);

  // 侧栏展开/收起（彻底收起；状态记忆）
  try { if (localStorage.getItem("halo.sbCollapsed") === "1") document.body.classList.add("sb-collapsed"); } catch {}
  $$("#settingsModal .set-nav").forEach((b) => b.addEventListener("click", () => {
    if (b.dataset.pane !== 'digital-human') digitalHuman?.closeProfile();
    document.querySelectorAll("#settingsModal .set-nav").forEach((x) => x.classList.toggle("active", x === b));
    document.querySelectorAll("#settingsModal .set-pane").forEach((p) => p.classList.toggle("active", p.id === "setPane-" + b.dataset.pane));
    if (b.dataset.pane === "usage") loadUsage(); // 打开面板时刷新统计
    if (b.dataset.pane === "environment") void getEnvironmentSettings().refresh();
    if (b.dataset.pane === "proxy") void proxySettings?.refresh();
    if (b.dataset.pane === "video") void getVideoSettings().refresh();
    if (b.dataset.pane === 'live') void liveSettings.refresh();
    else liveSettings.close();
    if (b.dataset.pane === 'digital-human') void getDigitalHuman().openProfile();
    if (b.dataset.pane === 'pkgs') packagePanel.open();
    if (b.dataset.pane === "login") void loadDefaultModels().then(() => refreshModelsList({ force: false, silent: true }));
  }));
  $("#usageRange").addEventListener("click", (e) => {
    if (!(e.target instanceof Element)) return;
    const b = e.target.closest("[data-d]");
    if (!(b instanceof HTMLElement)) return;
    $$("#usageRange .ptab").forEach((x) => x.classList.toggle("active", x === b));
    S.usageDays = Number(b.dataset.d) || 30;
    loadUsage(); // 有缓存立即渲染，无缓存才出占位符
  });
  packagePanel.wire();
  $("#authSearch").addEventListener("input", () => renderAuthRows());
  $("#authFilters").addEventListener("click", (e) => {
    if (!(e.target instanceof Element)) return;
    const b = e.target.closest("[data-af]");
    if (!(b instanceof HTMLElement)) return;
    setAuthFilter(b.dataset.af);
    document.querySelectorAll("#authFilters .af-chip").forEach((x) => x.classList.toggle("active", x === b));
    renderAuthRows();
  });
  $("#authList").addEventListener("click", onAuthListClick);
  $("#authList").addEventListener("dblclick", (e) => {
    if (!(e.target instanceof Element)) return;
    if (e.target.closest("button")) return;
    const chip = e.target.closest("[data-acc-chip]");
    if (chip) beginAccountRename(chip);
  });
  $("#authList").addEventListener("keydown", (e) => {
    if (!(e.target instanceof HTMLInputElement)) return;
    if (e.key === "Enter" && e.target.matches("[data-auth-prompt-input]")) window.halo.authRespond(e.target.value.trim());
    if (e.key === "Enter" && e.target.matches("[data-auth-input]")) saveApiKey(e.target.dataset.authInput);
  });

  const modelSearch = $("#modelSearch");
  modelSearch.addEventListener("input", () => renderModelList(modelSearch.value));
  $("#modelRefresh")?.addEventListener("click", () => void refreshModelsList({ force: true, silent: false }));
  $("#defModelRefresh")?.addEventListener("click", async () => {
    const btn = $("#defModelRefresh");
    if (!btn || btn.disabled) return;
    btn.disabled = true;
    const prev = btn.textContent;
    btn.textContent = "同步中…";
    try {
      await refreshModelsList({ force: true, silent: false });
      await loadDefaultModels();
    } finally {
      btn.disabled = false;
      btn.textContent = prev;
    }
  });

  // attachments & project
  const DIGITAL_HUMAN_VISIBLE_KEY = 'halo.showDigitalHuman';
  const isDigitalHumanVisible = () => {
    try { return localStorage.getItem(DIGITAL_HUMAN_VISIBLE_KEY) === '1'; } catch { return false; }
  };
  const syncDigitalHumanEntry = (visible = isDigitalHumanVisible()) => {
    const btn = $('#btnDigitalHuman');
    if (btn) btn.hidden = !visible;
    const toggle = $('#digitalHumanEntryToggle');
    if (toggle) toggle.checked = !!visible;
  };
  syncDigitalHumanEntry();
  $('#digitalHumanEntryToggle')?.addEventListener('change', event => {
    if (!(event.currentTarget instanceof HTMLInputElement)) return;
    const visible = !!event.currentTarget.checked;
    try { localStorage.setItem(DIGITAL_HUMAN_VISIBLE_KEY, visible ? '1' : '0'); } catch {}
    syncDigitalHumanEntry(visible);
  });
  $('#btnDigitalHuman').addEventListener('click', () => {
    void getDigitalHuman().open();
  });
  $("#btnAttach").addEventListener("click", attachFiles);
  $("#projAdd").addEventListener("click", pickProject);

  // chat header
  $("#messages")?.addEventListener("click", (e) => {
    if (!(e.target instanceof Element)) return;
    const img = e.target.closest(".md img");
    if (!(img instanceof HTMLImageElement) || !img.src || img.closest("a[href]")) return;
    openConversationImagePreview(img);
  });
  $("#btnChatNewSession")?.addEventListener("click", async () => {
    closeChatSessionMenu(true);
    if (S.state?.serverId) {
      await startNewServerSession(S.state.serverId);
      return;
    }
    const cwd = S.state?.cwd;
    if (cwd) {
      collapsedProjects.delete(normPath(cwd));
      saveProjectFolds();
    }
    await newSession(cwd);
    await loadProjects();
    $("#input").focus();
  });
  let expandingPreviewWindow = false;
  $("#btnPreviewToggle").addEventListener("click", async () => {
    if (expandingPreviewWindow) return;
    if (matchMedia('(max-width: 1119px)').matches) {
      expandingPreviewWindow = true;
      try {
        if (!await ensurePreviewWidth()) return;
        setPreviewCollapsed(false);
      } catch (error) { toast(error.message, 'err'); }
      finally { expandingPreviewWindow = false; }
    } else setPreviewCollapsed(!previewPaneCollapsed);
  });
  $('#btnPreviewExclusive').addEventListener('click', () => applyPreviewLayout(() => {
    document.body.classList.remove('focus-mode');
    document.body.classList.toggle('preview-exclusive');
  }, { maskPreview: true }));
  $("#btnFocus").addEventListener("click", () => applyPreviewLayout(() => {
    document.body.classList.remove('preview-exclusive');
    const on = document.body.classList.toggle("focus-mode");
    $("#btnFocus").title = on ? "退出专注模式（恢复侧栏与工作区）" : "专注模式 · 对话全屏（隐藏侧栏与工作区）";
  }));

  window.initTerminals(() => S.state?.cwd || "", toast, openWebsite);

  // composer
  const input = $("#input");
  input.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (handleMentionKey(e)) return;
    if (S.nextPrompt.handleKey(e)) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (e.altKey) {
        const t = input.value.trim();
        if (t && S.streaming) send();
      } else {
        send();
      }
    }
  });
  input.addEventListener("input", autoGrow);
  input.addEventListener("input", updateMentions);
  input.addEventListener("click", updateMentions);
  input.addEventListener("keyup", (e) => { if (["ArrowLeft", "ArrowRight"].includes(e.key)) updateMentions(); });
  document.addEventListener("pointerdown", (e) => { if (!(e.target instanceof Element && e.target.closest(".input-shell"))) closeMentions(); });
  let mentionContext = "";
  document.addEventListener("projectstatechange", () => {
    const context = (S.state?.cwd || "") + "|" + (S.state?.sessionId || "");
    if (context !== mentionContext) { mentionContext = context; closeMentions(); }
  });
  $("#btnSend").addEventListener("click", () => {
    // streaming + text -> follow-up queue; streaming + empty -> abort
    if (S.streaming) {
      const t = input.value.trim();
      if (t || S.images.length || S.files.length) send();
      else abort();
      return;
    }
    input.focus({ preventScroll: true });
    send();
  });

  // modals: close on backdrop / X / Esc; bare Esc aborts task
  $$(".modal:not(#gitRepositoryDialog)").forEach((m) => {
    m.addEventListener("click", (e) => { if (e.target === m) closeModal(m); });
    $$("[data-close]", m).forEach((b) => b.addEventListener("click", () => closeModal(m)));
  });
  document.addEventListener("keydown", handleEscape);

  $("#btnModel").addEventListener("click", () => openModal("modelModal"));
  $("#ctxQuota").addEventListener("click", openUsageDetails);
  $('#openVideoUsage').addEventListener('click', openVideoUsage);
  $('#refreshVideoUsage').addEventListener('click', openVideoUsage);
  $("#refreshUsageDetail").addEventListener("click", () => refreshUsageDetails());

  // Paste images or native files into the composer.
  input.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (!files.length) return;
    e.preventDefault();
    void attachNativeFiles(files);
  });

  // Project folders from the OS: resolve native File paths in the isolated preload.
  const projectDropZone = $('[data-pane="chat"]');
  let projectDropBusy = false;
  let projectDragDepth = 0;
  const clearProjectDrag = () => {
    projectDragDepth = 0;
    projectDropZone.classList.remove('project-drop-active');
  };
  const hasFiles = e => Array.from(e.dataTransfer?.types || []).includes('Files');
  projectDropZone.addEventListener('dragenter', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    projectDragDepth++;
    projectDropZone.classList.add('project-drop-active');
  });
  projectDropZone.addEventListener('dragover', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = projectDropBusy ? 'none' : 'link';
  });
  projectDropZone.addEventListener('dragleave', () => {
    if (--projectDragDepth <= 0) clearProjectDrag();
  });
  projectDropZone.addEventListener('drop', async e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    clearProjectDrag();
    if (projectDropBusy) return toast('正在添加项目，请稍候', 'err');
    // Read DataTransfer before the first await; browsers clear it after dispatch.
    const dropped = Array.from(e.dataTransfer.files);
    projectDropBusy = true;
    try {
      const dirs = await composerDrafts.prepare(async owner => {
        const entries = (await Promise.all(dropped.map(async file => ({ file,
          info: (await window.halo.droppedFileInfo(file).catch(() => null))?.data || null })))).filter(entry => entry.info);
        if (!entries.length) throw Error('无法读取拖入的文件或文件夹');
        for (const { file, info } of entries) {
          if (info.directory) continue;
          if (file.type.startsWith('image/')) await addImageFile(file, owner);
          else addFileAttachment({ path: info.path, name: file.name, size: file.size }, owner);
        }
        if (!composerDrafts.visible(owner) || S.switchingSession) return [];
        return [...new Set(entries.filter(entry => entry.info.directory).map(entry => entry.info.path))];
      });
      for (const dir of dirs) await switchProjectViaAdd(dir);
    } catch (error) {
      toast('添加失败：' + error.message, 'err');
    } finally {
      projectDropBusy = false;
      $('#projList').style.opacity = '';
    }
  });
  document.addEventListener('dragend', clearProjectDrag);
  document.addEventListener('drop', clearProjectDrag);
  window.addEventListener('blur', clearProjectDrag);

  // Tree drops copy into the project; stop before the global chat attachment handler.
  const fileTree = $("#wsTree");
  fileTree.tabIndex = 0;
  fileTree.addEventListener("keydown", e => {
    if (e.key !== "Delete" || e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    if (!(e.target instanceof Element)) return;
    if (e.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
    const button = fileTree.querySelector(".trow.selected .trow-del");
    if (!(button instanceof HTMLButtonElement) || button.disabled) return;
    e.preventDefault(); e.stopPropagation();
    const confirmed = button.classList.contains("confirm");
    button.click();
    if (!confirmed) toast("再按 Delete 确认删除", "");
  });
  let importingFiles = false;
  const clearFileDrop = () => {
    fileTree.classList.remove("file-drop-active");
    $$(".file-drop-target", fileTree).forEach(row => row.classList.remove("file-drop-target"));
  };
  fileTree.addEventListener("dragover", e => {
    if (!hasFiles(e)) return;
    e.preventDefault(); e.stopPropagation();
    clearFileDrop();
    fileTree.classList.add("file-drop-active");
    if (e.target instanceof Element) e.target.closest(".trow.dir")?.classList.add("file-drop-target");
    e.dataTransfer.dropEffect = importingFiles ? "none" : "copy";
  });
  fileTree.addEventListener("dragleave", e => {
    if (!(e.relatedTarget instanceof Node) || !fileTree.contains(e.relatedTarget)) clearFileDrop();
  });
  document.addEventListener("dragend", clearFileDrop);
  window.addEventListener("blur", clearFileDrop);
  fileTree.addEventListener("drop", async e => {
    if (!hasFiles(e)) return;
    e.preventDefault(); e.stopPropagation(); clearFileDrop();
    if (importingFiles) return toast("文件正在导入", "");
    const root = S.treeData?.root;
    if (!root) return toast("请先打开项目", "err");
    const folder = e.target instanceof Element && e.target.closest(".trow.dir");
    const target = (folder instanceof HTMLElement && folder.dataset.path) || root;
    const files = Array.from(e.dataTransfer.files);
    if (!files.length) return;
    const seq = S.sessionSwitchSeq;
    importingFiles = true;
    fileTree.setAttribute("aria-busy", "true");
    try {
      const reply = await window.halo.importFiles(files, root, target);
      if (!reply?.ok) throw Error(reply?.error || "导入失败");
      const { imported, failed } = reply.data;
      if (imported.length) toast(`已导入 ${imported.length} 个文件`, "ok");
      if (failed.length) toast(failed.map(item => `${item.name}：${item.error}`).join("；"), "err");
      if (seq === S.sessionSwitchSeq) { S.expanded.add(target); await loadTree(true, imported.at(-1)); }
    } catch (error) { toast(error.message, "err"); }
    finally { importingFiles = false; fileTree.removeAttribute("aria-busy"); }
  });

  // Files dropped in the chat must use the same attachment pipeline as the picker.
  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("drop", (e) => {
    e.preventDefault();
    const files = [...(e.dataTransfer?.files || [])];
    void attachNativeFiles(files);
  });

  wireCenter();

  // Keep the existing event refreshes and also query idle conversations every minute.
  if (S.state?.model?.provider) loadQuota(S.state.model.provider, true);
  let lastQuotaPollAt = Date.now();
  const pollQuota = () => {
    if (document.hidden || !S.state?.model?.provider) return;
    lastQuotaPollAt = Date.now();
    void loadQuota(S.state.model.provider, true);
  };
  const quotaTimer = setInterval(pollQuota, 120_000);
  const onQuotaVisible = () => {
    if (!document.hidden && Date.now() - lastQuotaPollAt >= 60_000) pollQuota();
  };
  document.addEventListener('visibilitychange', onQuotaVisible);
  window.addEventListener('pagehide', () => {
    clearInterval(quotaTimer);
    document.removeEventListener('visibilitychange', onQuotaVisible);
  }, { once: true });
}

/* ============================================================
   center: preview（唯一面板，文件列表已移至侧栏底部）
   ============================================================ */
function closePreviewAddress() {
  $('#previewAddressForm').hidden = true;
  $('#btnBrowser').setAttribute('aria-expanded', 'false');
  $('#previewAddress').setCustomValidity('');
}
function wireCenter() {
  const addressForm = $('#previewAddressForm'), address = $('#previewAddress');
  const closeAddress = closePreviewAddress;
  $('#btnBrowser').addEventListener('click', () => {
    document.querySelector('.term-open')?.classList.remove('term-open');
    $('#btnTerm').classList.remove('active');
    const existingAddress = $('#pvBody .website-toolbar input');
    if (existingAddress) {
      const previous = sessionPreviewState.target()?.previousFile;
      resetPreview();
      sessionPreviewState.rememberTarget(previous || null);
      if (previous?.kind === 'file') {
        S.previewMode = previous.mode === 'source' ? 'source' : 'render';
        void setPreview(previous.file, true, { reveal: false }).catch(error => toast(error.message, 'err'));
      }
      return;
    }
    if (!addressForm.hidden) { closeAddress(); return; }
    const remembered = websiteURL(sessionPreviewState.website()?.url);
    if (remembered) {
      void openWebsite(remembered).catch(error => toast(error.message, 'err'));
      return;
    }
    addressForm.hidden = false;
    $('#btnBrowser').setAttribute('aria-expanded', 'true');
    address.focus(); address.select();
  });
  $('#previewAddressClose').addEventListener('click', () => { closeAddress(); $('#btnBrowser').focus(); });
  address.addEventListener('input', () => address.setCustomValidity(''));
  addressForm.addEventListener('submit', event => {
    event.preventDefault();
    const url = websiteAddress(address.value);
    if (!url) { address.setCustomValidity('请输入有效的 HTTP 或 HTTPS 网址'); address.reportValidity(); return; }
    closeAddress(); openWebsite(url);
  });
  $("#treeRefresh").addEventListener("click", () => loadTree(true));
  $("#btnNewFile").addEventListener("click", () => startCreate("file"));
  $("#btnNewDir").addEventListener("click", () => startCreate("dir"));
  // 预览模式切换：渲染 / 源码
  $("#pvMode").addEventListener("click", () => {
    if (!S.previewFile || $("#pvMode").hidden) return;
    S.previewMode = S.previewMode === "render" ? "source" : "render";
    setPreview(S.previewFile, true);
  });

  // 预览模式：普通无外壳 / 电脑 / 平板 / 手机
  const devSize = { normal: "100%", desktop: "100%", tablet: "768px", mobile: "390px" };
  let requestedDevice = currentPreviewDevice();
  let landscape = false;
  const syncOrientation = () => {
    const mobile = currentPreviewDevice() === 'mobile';
    const button = $('.pvdev[data-dev="mobile"]');
    button.dataset.orientation = landscape ? 'landscape' : 'portrait';
    button.title = button.ariaLabel = mobile ? (landscape ? '手机横屏 · 点击切换竖屏' : '手机竖屏 · 点击切换横屏') : '手机视图';
    $('#pvBody').classList.toggle('dev-landscape', landscape);
    $('#pvDevSize').textContent = mobile && landscape ? '横屏' : devSize[currentPreviewDevice()];
  };
  $$(".pvdev").forEach((b) => b.addEventListener("click", () => {
    const body = $("#pvBody");
    if (requestedDevice === b.dataset.dev && body.classList.contains('dev-' + b.dataset.dev)) {
      if (b.dataset.dev === 'mobile') {
        landscape = !landscape;
        applyPreviewLayout(syncOrientation, { maskPreview: true, device: true });
      }
      return;
    }
    requestedDevice = b.dataset.dev;
    applyPreviewLayout(() => {
      $$(".pvdev").forEach((x) => {
        x.classList.toggle("active", x === b);
        x.setAttribute("aria-pressed", String(x === b));
      });
      body.classList.remove("dev-normal", "dev-desktop", "dev-tablet", "dev-mobile");
      body.classList.add("dev-" + b.dataset.dev);
      window.halo.previewTouch?.(previewUsesTouch(b.dataset.dev)); // 与最终模式同步，避免排队切换时保留旧触摸状态
      syncOrientation();
    }, { maskPreview: true, device: true });
  }));
}

function toggleSidebar() {
  applyPreviewLayout(() => {
    const collapsed = document.body.classList.toggle('sb-collapsed');
    try { localStorage.setItem('halo.sbCollapsed', collapsed ? '1' : '0'); } catch {}
  }, { maskPreview: true });
}

let layoutMotionPaused = false;
function syncPreviewMotion(settle = false) {
  const paused = layoutMotionPaused || !!$('.modal:not([hidden]), .image-viewer[open]') ||
    (!document.body.classList.contains('preview-exclusive') && (document.body.classList.contains('preview-collapsed') || document.body.classList.contains('preview-auto-collapsed'))) || document.body.classList.contains('focus-mode');
  return window.halo.previewMotion?.(paused, settle).catch(() => {});
}
const applyPreviewLayout = createLayoutMotion({ setPaused: paused => { layoutMotionPaused = paused; return syncPreviewMotion(paused); } });

let previewPaneCollapsed = document.body.classList.contains('preview-collapsed');
let previewVisibilityRequest = 0;
let previewProjectRevision = 0;
async function ensurePreviewWidth() {
  const request = ++previewVisibilityRequest;
  const project = previewProjectRevision;
  try {
    const reply = await window.halo.expandForPreview();
    // A project switch, another selection or a manual fold cancels the reveal.
    if (request !== previewVisibilityRequest || project !== previewProjectRevision) return false;
    if (!reply?.ok || !reply.data) {
      toast(reply?.error || '当前屏幕可用宽度不足以展开预览区', 'err');
      return false;
    }
    return true;
  } catch (error) { toast(error.message, 'err'); return false; }
}
function setPreviewCollapsed(collapsed, { remember = true } = {}) {
  if (remember) sessionPreviewState.remember(collapsed);
  previewPaneCollapsed = collapsed;
  const request = ++previewVisibilityRequest;
  const update = () => {
    // A queued reveal must not win over a later project switch or manual fold.
    if (request !== previewVisibilityRequest) return;
    document.body.classList.remove('focus-mode');
    if (collapsed) document.body.classList.remove('preview-exclusive');
    document.body.classList.toggle('preview-collapsed', collapsed);
    $('#center').inert = collapsed;
    const button = $('#btnPreviewToggle');
    button.title = collapsed ? '展开预览区' : '收起预览区';
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-expanded', String(!collapsed));
    $('#btnFocus').title = '专注模式 · 对话全屏（隐藏侧栏与工作区）';
  };
  if (!layoutMotionPaused && !document.body.classList.contains('focus-mode') &&
      document.body.classList.contains('preview-collapsed') === collapsed) {
    update();
    void syncPreviewMotion();
  } else {
    applyPreviewLayout(update, { previewFold: true, maskPreview: true });
  }
}
function resetPreview() {
  closePreviewAddress();
  $('#btnBrowser').classList.remove('active');
  $('#btnBrowser').title = '浏览器预览';
  $('#btnBrowser').setAttribute('aria-label', '浏览器预览');
  $('#previewAddress').value = '';
  previewProjectRevision++;
  previewVisibilityRequest++;
  portPreviewRequest++;
  previewService = null; selectedPortKey = null; updatePortSelection();
  S.previewFile = null;
  S.queuedPreview = null;
  fileEditor.detach(); $('#btnOpenFile').hidden = true; $('#pvMode').hidden = true;
  $('#pvBody').innerHTML = previewEmpty();
  $('#pvName').textContent = '未选择文件';
  // Visibility belongs to the conversation, even when its workspace is reset.
}

/* ---- file tree ---- */
const { loadTree, scheduleTreeRefresh, startCreate } = createFileTree({
  $, $$, S, esc, fileIconFor, previewEmpty, fileEditor, toast,
  setPreview, addFileAttachment, closeMentions, openFileExternally,
  getPreviewProjectRevision: () => previewProjectRevision,
  getPreviewVisibilityRequest: () => previewVisibilityRequest,
});

/* 预览支持的类型由 setPreview 内联判断（html/图片/md/文本） */

function recordActivity(rec) {
  // 仅记录：文件树用 .changed 标记新改动文件
  S.activity.unshift(rec);
  if (S.activity.length > 60) S.activity.pop();
}

/* ---- preview ---- */
/* ---- 预览 URL（定义在 markdown.js，函数声明挂全局，供两处使用） ---- */
const currentPreviewDevice = () => {
  const c = $("#pvBody").classList;
  return c.contains("dev-normal") ? "normal" : c.contains("dev-tablet") ? "tablet" : c.contains("dev-mobile") ? "mobile" : "desktop";
};
const previewUsesTouch = (device = currentPreviewDevice()) => device === "tablet" || device === "mobile";

function previewDeviceStatusbar() {
  const now = new Date();
  const time = now.getHours() + ":" + String(now.getMinutes()).padStart(2, "0");
  return `<div class="dev-statusbar" aria-hidden="true"><span class="dsb-time">${time}</span><span class="dsb-cam"></span><span class="dsb-icons">` +
    `<svg viewBox="0 0 16 12"><rect x="0" y="7" width="2.5" height="5" rx="0.8"/><rect x="4" y="5" width="2.5" height="7" rx="0.8"/><rect x="8" y="3" width="2.5" height="9" rx="0.8"/><rect x="12" y="1" width="2.5" height="11" rx="0.8" opacity="0.4"/></svg>` +
    `<svg viewBox="0 0 16 12"><path d="M8 10.8a1.4 1.4 0 1 0 0-2.8 1.4 1.4 0 0 0 0 2.8Z"/><path d="M3.6 7.2a6.2 6.2 0 0 1 8.8 0l-1.4 1.4a4.2 4.2 0 0 0-6 0Z"/><path d="M1.2 4.8a9.6 9.6 0 0 1 13.6 0l-1.4 1.4a7.6 7.6 0 0 0-10.8 0Z"/></svg>` +
    `<svg viewBox="0 0 22 12"><rect x="0.5" y="1.5" width="18" height="9" rx="2.5" fill="none" stroke="currentColor" stroke-width="1"/><rect x="2.2" y="3.2" width="11" height="5.6" rx="1.2"/><rect x="19.8" y="4" width="2" height="4" rx="1"/></svg>` +
    `</span></div>`;
}

function mediaPreviewShell(media) {
  const shell = document.createElement('div');
  shell.className = 'dev-shell dev-media-shell';
  shell.innerHTML = `${previewDeviceStatusbar()}<div class="dev-screen"></div>`;
  shell.querySelector('.dev-screen').appendChild(media);
  return shell;
}

function documentPreviewShell(content) {
  const shell = document.createElement('div');
  shell.className = 'dev-shell dev-document-shell';
  shell.innerHTML = `${previewDeviceStatusbar()}<div class="dev-screen"></div>`;
  shell.querySelector('.dev-screen').appendChild(content);
  return shell;
}

function mountDocumentResult(body, data, loadPage, request) {
  if (data.ext === 'pdf') {
    body.innerHTML = '<div class="document-preview"><div class="document-canvas" aria-label="PDF 连续阅读"></div></div>';
    body.replaceChildren(documentPreviewShell(body.querySelector('.document-preview')));
    mountPDFPreview(body.querySelector('.document-canvas'), data, loadPage);
  } else {
    const frame = document.createElement('iframe');
    frame.className = 'office-frame'; frame.sandbox = 'allow-scripts allow-same-origin';
    frame.src = 'document-viewer.html';
    const ready = event => {
      if (event.source !== frame.contentWindow || event.data?.type !== 'office-ready') return;
      window.removeEventListener('message', ready);
      if (request === portPreviewRequest) frame.contentWindow.postMessage({ type: 'office-document', ...data }, '*');
    };
    window.addEventListener('message', ready);
    frame.addEventListener('load', () => setTimeout(() => window.removeEventListener('message', ready), 10000), { once: true });
    body.replaceChildren(documentPreviewShell(frame));
  }
}

/** @param {string} p @param {boolean} [force] @param {{ reveal?: boolean, attachment?: boolean, queueCard?: HTMLElement }} [options] */
async function setPreview(p, force, { reveal = true, attachment, queueCard } = {}) {
  const DOC_PREVIEW_EXTS = new Set(['pdf', 'docx', 'xlsx', 'pptx', 'doc', 'xls', 'ppt']);
  const IMAGE_PREVIEW_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif']);
  const VIDEO_PREVIEW_EXTS = new Set(['mp4', 'webm', 'mov', 'm4v', 'ogv']);
  const AUDIO_PREVIEW_EXTS = new Set(['mp3', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'flac']);
  const BINARY_UNPREVIEWABLE_EXTS = new Set([
    'exe', 'dll', 'so', 'dylib', 'bin', 'zip', '7z', 'gz', 'tgz', 'tar', 'rar', 'bz2', 'xz',
    'wasm', 'mkv', 'avi', 'ttf', 'otf', 'woff', 'woff2', 'sqlite', 'db', 'sqlite3', 'psd', 'ai',
  ]);
  p = resolvePreviewPath(p, S.state?.cwd);
  if (!p) return;
  const remembered = sessionPreviewState.target();
  attachment ??= remembered?.attachment === true && normPath(remembered.file || '') === normPath(p);
  const sessionSeq = S.sessionSwitchSeq;
  if (reveal && window.innerWidth < 1120 && !await ensurePreviewWidth()) return;
  if (attachment && sessionSeq !== S.sessionSwitchSeq) return;
  if (queueCard) {
    if (!queueCard.isConnected) return;
    document.querySelector('.term-open')?.classList.remove('term-open');
    $('#btnTerm').classList.remove('active');
    closePreviewAddress();
  }
  if (reveal) setPreviewCollapsed(false, { remember: !queueCard });
  if (!force && S.previewFile === p) return;
  const request = ++portPreviewRequest;
  previewService = null; selectedPortKey = null; updatePortSelection();
  $('#btnBrowser').classList.remove('active');
  $('#btnBrowser').title = '浏览器预览';
  $('#btnBrowser').setAttribute('aria-label', '浏览器预览');
  // A pending attachment is temporary. Never persist its path or pass it on
  // as the workspace file in the next prompt's preview context.
  S.queuedPreview = queueCard ? { path: p, request } : null;
  S.previewFile = queueCard ? null : p;
  if (!queueCard) sessionPreviewState.rememberTarget({ kind: "file", file: p, mode: S.previewMode, ...(attachment ? { attachment: true } : {}) });
  $("#btnOpenFile").hidden = !p;
  const baseName = p.split(/[\\/]/).pop() || "";
  const dotIdx = baseName.lastIndexOf(".");
  const ext = dotIdx > 0 ? baseName.slice(dotIdx + 1).toLowerCase() : "";
  const isNonEditable = DOC_PREVIEW_EXTS.has(ext) || AUDIO_PREVIEW_EXTS.has(ext) || VIDEO_PREVIEW_EXTS.has(ext)
    || IMAGE_PREVIEW_EXTS.has(ext) || BINARY_UNPREVIEWABLE_EXTS.has(ext);
  fileEditor.select(p, !isNonEditable);
  $("#pvName").textContent = baseName;
  const body = $("#pvBody");
  const isHtml = ext === "html" || ext === "htm";
  const isMarkdown = ext === "md" || ext === "markdown";
  const isSvg = ext === "svg";
  const isCsv = ext === "csv" || ext === "tsv";
  const hasDualMode = isHtml || isMarkdown || isSvg || isCsv;
  const modeCtl = $("#pvMode");
  if (ext === 'pdf') void loadPDFTextModule().catch(() => {});
  if (attachment) {
    fileEditor.select(p, false);
    $("#btnOpenFile").hidden = true;
    if (modeCtl) modeCtl.hidden = true;
    body.innerHTML = '<div class="fv-note">正在加载附件…</div>';
    const r = await window.halo.attachmentPreview(p);
    if (request !== portPreviewRequest) return;
    if (!r?.ok) { body.innerHTML = `<div class="fv-note">${esc(r?.error || '预览失败')}</div>`; return; }
    const data = r.data;
    if (['pdf', 'docx', 'xlsx', 'pptx'].includes(data.ext)) {
      mountDocumentResult(body, data, page => window.halo.attachmentPreview(p, page), request);
    } else if (data.mediaType) {
      const tag = data.mediaType.startsWith('image/') ? 'img' : data.mediaType.startsWith('audio/') ? 'audio' : 'video';
      const media = document.createElement(tag);
      media.setAttribute('aria-label', '附件预览');
      if (media instanceof HTMLImageElement) {
        media.className = data.mediaType === 'image/svg+xml' ? 'pv-img pv-svg' : 'pv-img';
        media.alt = baseName;
        media.onerror = () => { if (request === portPreviewRequest) body.innerHTML = '<div class="fv-note">图片附件无法解析或已失效。</div>'; };
      } else {
        media.controls = true; media.preload = 'metadata';
        if (tag === 'video') media.className = 'pv-video';
        media.onerror = () => {
          if (request === portPreviewRequest) body.innerHTML = `<div class="fv-note">该${tag === 'video' ? '视频' : '音频'}格式或编码暂不支持内置播放。</div>`;
        };
      }
      media.src = data.url;
      body.replaceChildren(mediaPreviewShell(media));
    } else if (data.ext === 'md' || data.ext === 'markdown') {
      body.innerHTML = `<div class="md-view">${data.truncated ? '<div class="fv-note">文件较大，仅显示前 512 KB</div>' : ''}${mdRender(data.content, p)}</div>`;
    } else if (data.ext === 'csv' || data.ext === 'tsv') {
      body.innerHTML = renderDelimitedTable(data.content, { ext: data.ext, truncated: data.truncated });
    } else {
      body.innerHTML = `<div class="file-view">${data.truncated ? '<div class="fv-note">文件较大，仅显示前 512 KB</div>' : ''}<pre class="attachment-text"></pre></div>`;
      body.querySelector('pre').textContent = data.content;
    }
    return;
  }
  if (modeCtl) {
    modeCtl.hidden = !hasDualMode;
    modeCtl.textContent = S.previewMode === "source" ? "预览" : "源码";
    modeCtl.title = S.previewMode === "source" ? "预览文件" : "编辑源代码";
    modeCtl.ariaLabel = modeCtl.title;
  }
  if (!hasDualMode || S.previewMode === 'source' || (isHtml && fileEditor.hasDraft(p))) {
    body.innerHTML = '<div class="fv-note">加载中…</div>';
    const opened = await fileEditor.open({ quiet: true });
    if (request !== portPreviewRequest || opened) return;
  }
  if (DOC_PREVIEW_EXTS.has(ext)) {
    body.innerHTML = '<div class="fv-note">正在加载文档…</div>';
    const load = async () => {
      const r = await window.halo.documentPreview(p);
      if (request !== portPreviewRequest) return;
      if (!r?.ok) { body.innerHTML = '<div class="fv-note">' + esc(r?.error || '预览失败') + '</div>'; return; }
      mountDocumentResult(body, r.data, page => window.halo.documentPreview(p, page), request);
    };
    await load();
  } else if (AUDIO_PREVIEW_EXTS.has(ext)) {
    const player = document.createElement('audio'); player.controls = true; player.preload = 'metadata';
    player.setAttribute('aria-label', '音频预览');
    player.onerror = () => {
      if (request === portPreviewRequest) body.innerHTML = '<div class="fv-note">该音频格式或编码暂不支持内置播放，可点击右上角「在外部打开」查看。</div>';
    };
    player.src = previewURL(p);
    const panel = document.createElement('div'); panel.className = 'pv-empty'; panel.append(player); body.replaceChildren(panel);
  } else if (VIDEO_PREVIEW_EXTS.has(ext)) {
    const player = document.createElement('video'); player.className = 'pv-video'; player.controls = true; player.preload = 'metadata';
    player.setAttribute('aria-label', '视频预览');
    player.onerror = () => {
      if (request === portPreviewRequest) body.innerHTML = '<div class="fv-note">该视频格式或编码暂不支持内置播放，可点击右上角「在外部打开」查看。</div>';
    };
    player.src = previewURL(p); body.replaceChildren(mediaPreviewShell(player));
  } else if (isSvg) {
    const draft = fileEditor.draftContent(p);
    const img = document.createElement('img');
    img.className = 'pv-img pv-svg';
    img.alt = baseName || 'SVG 预览';
    img.onerror = () => {
      if (request === portPreviewRequest) {
        body.innerHTML = `<div class="fv-note">${draft !== undefined ? 'SVG 内容暂无法渲染，请切换「源码」检查标签语法。' : 'SVG 图片已移动、删除或无法解析，可切换「源码」查看。'}</div>`;
      }
    };
    img.src = draft !== undefined ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(draft)}` : previewURL(p);
    body.replaceChildren(mediaPreviewShell(img));
  } else if (IMAGE_PREVIEW_EXTS.has(ext)) {
    const img = document.createElement('img'); img.className = 'pv-img'; img.alt = baseName || '图片预览';
    img.onerror = () => { if (request === portPreviewRequest) body.innerHTML = '<div class="fv-note">图片已移动、删除或无法读取，请从文件列表重新选择。</div>'; };
    img.src = previewURL(p); body.replaceChildren(mediaPreviewShell(img));
  } else if (isCsv) {
    body.innerHTML = '<div class="fv-note">正在加载表格…</div>';
    const draft = fileEditor.draftContent(p);
    const r = draft === undefined ? await window.halo.readFile(p) : { data: { content: draft, truncated: false }, error: undefined };
    if (request !== portPreviewRequest) return;
    body.innerHTML = r?.data
      ? renderDelimitedTable(r.data.content, { ext, truncated: r.data.truncated })
      : `<div class="pv-empty"><p>无法读取：${esc(r?.error || "")}</p></div>`;
  } else if (isMarkdown) {
    body.innerHTML = `<div class="md-view">加载中…</div>`;
    const draft = fileEditor.draftContent(p);
    const r = draft === undefined ? await window.halo.readFile(p) : { data: { content: draft, path: p }, error: undefined };
    if (request !== portPreviewRequest) return;
    body.innerHTML = r?.data
      ? `<div class="md-view">${mdRender(r.data.content, r.data.path || p)}</div>`
      : `<div class="pv-empty"><p>无法读取：${esc(r?.error || "")}</p></div>`;
  } else if (isHtml) {
    if (S.previewMode === "source") {
      // 源码模式：语法高亮 + 行号（HTML 源码可读）
      body.innerHTML = `<div class="file-view"><div class="fv-note">加载中…</div></div>`;
      const r = await window.halo.readFile(p);
      if (request !== portPreviewRequest) return;
      if (!r?.data) {
        body.innerHTML = `<div class="file-view"><div class="fv-note">无法读取：${esc(r?.error || "")}</div></div>`;
        return;
      }
      const content = r.data.truncated ? r.data.content.slice(0, 300000) : r.data.content;
      const lineCount = content.split("\n").length;
      const nums = Array.from({ length: lineCount }, (_, i) => i + 1).join("\n");
      body.innerHTML = `<div class="file-view"><div class="fv-code"><div class="fvc-ln">${nums}</div><pre class="fvc-body">${hlFile(content, "html")}</pre></div></div>`;
    } else {
      body.innerHTML = `<div class="dev-shell dev-html-shell">${previewDeviceStatusbar()}<div class="dev-screen"><iframe src="${previewURL(p)}"></iframe></div></div>`;
      window.halo.previewTouch?.(previewUsesTouch());
    }
  } else if (BINARY_UNPREVIEWABLE_EXTS.has(ext)) {
    body.innerHTML = `<div class="pv-empty"><div class="pv-unsupported"><p class="pv-unsupported-title">暂不支持内置预览 .${esc(ext.toUpperCase())} 文件</p><p class="pv-unsupported-desc">可点击右上角「在外部打开」使用系统默认应用查看。</p></div></div>`;
  } else {
    // 文本文件：代码类 → 语法高亮行号视图；纯文本类 → 阅读视图
    body.innerHTML = `<div class="file-view"><div class="fv-note">加载中…</div></div>`;
    const r = await window.halo.readFile(p);
    if (request !== portPreviewRequest) return;
    const fv = $(".file-view", body);
    if (!r?.data) {
      fv.innerHTML = `<div class="fv-note">无法读取：${esc(r?.error || "")}（二进制或超出大小限制），可用右上角「打开」在外部查看</div>`;
      return;
    }
    const content = r.data.content;
    const lang = langOf(ext);
    if (!lang) {
      // 纯文本阅读视图：pre-wrap 自动换行，无行号干扰
      fv.innerHTML = `<div class="fv-read">${escFile(content) || "&nbsp;"}${r.data.truncated ? `<div class="fv-note">文件过长，内容已截断</div>` : ""}</div>`;
      return;
    }
    const shown = r.data.truncated ? content.slice(0, 200000) : content;
    const lineCount = shown.split("\n").length;
    const nums = Array.from({ length: lineCount }, (_, i) => i + 1).join("\n");
    fv.innerHTML =
      `<div class="fv-code"><div class="fvc-ln">${nums}</div><pre class="fvc-body">${hlFile(shown, lang)}</pre></div>` +
      (r.data.truncated || lineCount > 2000 ? `<div class="fv-note">文件过长，仅显示部分内容${r.data.truncated ? "（且已截断）" : ""}</div>` : "");
  }
}

/* ---- attachments ---- */
/* 图片 MIME 三重兑底：dataURL 头 → file.type → base64 魔数；永不让 undefined 出门 */
const IMAGE_SNIFF = [
  ["iVBORw0KGgo", "image/png"],
  ["/9j/", "image/jpeg"],
  ["R0lGOD", "image/gif"],
  ["UklGR", "image/webp"],
];
function sniffImageMime(b64 = "") {
  for (const [p, m] of IMAGE_SNIFF) if (b64.startsWith(p)) return m;
  return "";
}
const normImageMime = (m) => (m === "image/jpg" ? "image/jpeg" : m);

async function attachFiles() {
  try {
    await composerDrafts.prepare(async owner => {
      const r = await window.halo.pickAttachments();
      if (r?.ok === false) throw new Error(r.error);
      const d = r?.data || { files: [], skipped: [] };
      for (const item of d.files || []) {
        if (item.kind === "file") addFileAttachment(item, owner);
        else await attachPrepared({ ...item, mediaType: normImageMime(item.mediaType) || sniffImageMime(item.data) || "image/png" }, owner);
      }
      if (d.skipped?.length) toast(`无法添加：${d.skipped.join("、")}（图片上限 25MB）`, "err");
    });
  } catch (error) { toast(`添加失败：${error.message}`, "err"); }
}

async function attachNativeFiles(files) {
  await composerDrafts.prepare(async owner => {
    for (const file of files) {
      try {
        if (file.type.startsWith("image/")) { await addImageFile(file, owner); continue; }
        const info = (await window.halo.droppedFileInfo(file))?.data;
        if (!info?.path || info.directory) {
          toast(info?.directory ? "请将文件夹拖到项目栏" : `无法读取文件：${file.name}`, "err");
          continue;
        }
        addFileAttachment({ name: file.name, path: info.path, size: file.size }, owner);
      } catch { toast(`无法添加文件：${file.name}`, "err"); }
    }
  });
}

function addFileAttachment(file, owner = composerDrafts.current()) {
  if (!file.path) return;
  const key = value => value.replace(/\\/g, "/");
  composerDrafts.edit(owner, draft => {
    if (draft.files.some(existing => key(existing.path) === key(file.path))) return false;
    draft.files.push({ name: file.name, path: file.path, size: file.size });
  });
}

function addImageFile(file, owner) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onabort = reader.onerror = () => reject(Error('无法读取图片'));
    reader.readAsDataURL(file);
  }).then(url => {
    const data = url.split(",")[1] || "";
    const fromUrl = (url.match(/^data:([^;,]+)/) || [])[1] || "";
    const mediaType = normImageMime(fromUrl || file.type || sniffImageMime(data));
    if (!mediaType.startsWith("image/")) return toast(`不支持的图片：${trunc(file.name, 24)}`, "err");
    return attachPrepared({ name: file.name, mediaType, data }, owner);
  });
}

/* 入队前准备：超大图自动压缩（限制最大边长 + 转 JPEG），避免多图历史撑爆请求体 */
async function attachPrepared(img, owner) {
  const enqueue = prepared => {
    // Check at insertion time as compression of two rapid pastes can overlap.
    // Names are deliberately ignored: clipboard images commonly share image.png.
    return composerDrafts.edit(owner, draft => {
      if (draft.images.some(existing => existing.data === prepared.data)) {
        if (composerDrafts.visible(owner)) toast("已跳过重复图片", "");
        return false;
      }
      draft.images.push(prepared);
    });
  };
  if (owner.images.some(existing => existing.data === img.data)) {
    if (composerDrafts.visible(owner)) toast("已跳过重复图片", "");
    return;
  }
  try {
    const bytes = Math.floor((img.data.length * 3) / 4);
    if (bytes > IMG_DOWNSCALE.maxBytes) {
      const small = await downscaleImage(img.data, img.mediaType, IMG_DOWNSCALE.maxEdge, IMG_DOWNSCALE.quality);
      if (small && small.data.length < img.data.length) {
        if (enqueue({ name: img.name.replace(/\.png$/i, ".jpg"), mediaType: small.mediaType, data: small.data }) && composerDrafts.visible(owner)) toast("大图已自动压缩", "ok");
        return;
      }
    }
  } catch {}
  enqueue(img);
}

function downscaleImage(b64, srcMime, maxSide, quality) {
  return new Promise((resolve) => {
    const im = new Image();
    im.onload = () => {
      const scale = Math.min(1, maxSide / Math.max(im.width, im.height));
      if (scale >= 1) return resolve(null);
      const c = document.createElement("canvas");
      c.width = Math.round(im.width * scale);
      c.height = Math.round(im.height * scale);
      c.getContext("2d").drawImage(im, 0, 0, c.width, c.height);
      resolve({ mediaType: "image/jpeg", data: c.toDataURL("image/jpeg", quality).split(",")[1] });
    };
    im.onerror = () => resolve(null);
    im.src = `data:${srcMime};base64,${b64}`;
  });
}

async function openConversationImagePreview(img) {
  if (!img?.src) return;
  const { gallery, initialIndex, nodes } = collectConversationImages(img, $("#messages"));
  if (!gallery.length) return;
  const current = gallery[initialIndex] || gallery[0];
  const prepend = openImagePreview(current.src, current.name, gallery, initialIndex);
  const before = S.historyPager?.before;
  if (!before) return;
  // Snapshot the holes in this gallery before another page can be mounted.
  const missing = S.historyPager.gaps.map(({ start, end, button }) => ({
    start, end, position: nodes.filter(node => node.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).length,
  }));
  const seq = S.sessionSwitchSeq, sessionId = S.state.sessionId;
  const reply = await window.halo.historyImages(sessionId, before).catch(() => null);
  if (reply?.ok && seq === S.sessionSwitchSeq && S.state?.sessionId === sessionId) {
    for (const { start, end, position } of missing.reverse()) {
      prepend(reply.data.filter(part => part.message >= start && part.message < end), position);
    }
  }
}

/** @param {{src?:string, name:string, ref?:{message:number,part:number,inline?:number}, queued?:AppQueueImage}[]} [gallery] */
function openImagePreview(src, name = "截图", gallery = [{ src, name }], initialIndex = 0) {
  /** @type {typeof gallery} */
  const items = Array.isArray(gallery) && gallery.length ? gallery : [{ src, name }];
  let index = Math.max(0, Math.min(items.length - 1, Number(initialIndex) || 0));
  let displayed = index, request = 0;
  const seq = S.sessionSwitchSeq, sessionId = S.state?.sessionId;
  const dialog = document.createElement("dialog");
  dialog.className = "image-viewer";
  dialog.setAttribute("aria-label", "截图预览");
  dialog.innerHTML = '<header><span></span><button type="button" autofocus aria-label="关闭预览">×</button></header><div class="image-viewer-body"><div class="image-viewer-stage"><img alt="" /></div><button class="image-side-nav image-side-prev" type="button" aria-label="上一张" title="上一张 (←)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 7-5 5 5 5"/></svg></button><button class="image-side-nav image-side-next" type="button" aria-label="下一张" title="下一张 (→)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m10 7 5 5-5 5"/></svg></button></div><footer><button class="image-prev" type="button" aria-label="上一张" title="上一张 (←)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 7-5 5 5 5"/></svg></button><span class="image-counter" aria-live="polite"></span><button class="image-next" type="button" aria-label="下一张" title="下一张 (→)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m10 7 5 5-5 5"/></svg></button></footer>';
  $("header span", dialog).textContent = name || "截图";
  const image = $("img", dialog);
  const show = async (next) => {
    const ticket = ++request;
    index = (next + items.length) % items.length;
    const item = items[index];
    let source = item.src;
    if (item.ref || item.queued) {
      if (seq !== S.sessionSwitchSeq || sessionId !== S.state?.sessionId) return;
      const reply = await (item.queued ? window.halo.queueImage(item.queued)
        : window.halo.historyImage(sessionId, item.ref)).catch(() => null);
      if (ticket !== request || !dialog.isConnected || seq !== S.sessionSwitchSeq || sessionId !== S.state?.sessionId) return;
      if (!reply?.ok || !reply.data) {
        index = displayed;
        if (item.queued && !image.hasAttribute('src')) modalMotion.close(dialog);
        toast(item.queued ? "图片暂不可用，请重新查看队列" : "读取历史图片失败，请重试", "err");
        return;
      }
      // Don't cache the bytes in the gallery. Only the visible image owns them.
      source = reply.data;
    }
    image.src = source;
    displayed = index;
    image.alt = item.name || "截图";
    $("header span", dialog).textContent = item.name || "截图";
    $(".image-counter", dialog).textContent = (index + 1) + " / " + items.length;
    dialog.classList.remove("actual-size");
    $(".image-viewer-stage", dialog).scrollTo(0, 0);
  };
  $(".image-prev", dialog).addEventListener("click", () => show(index - 1));
  $(".image-next", dialog).addEventListener("click", () => show(index + 1));
  $(".image-side-prev", dialog).addEventListener("click", (e) => { e.stopPropagation(); show(index - 1); });
  $(".image-side-next", dialog).addEventListener("click", (e) => { e.stopPropagation(); show(index + 1); });
  const updateControls = () => {
    const single = items.length < 2;
    $(".image-prev", dialog).disabled = $(".image-next", dialog).disabled = single;
    $(".image-side-prev", dialog).hidden = $(".image-side-next", dialog).hidden = single;
  };
  updateControls();
  show(index);
  image.addEventListener("click", () => dialog.classList.toggle("actual-size"));
  const closeImagePreview = () => modalMotion.close(dialog);
  $("header button", dialog).addEventListener("click", closeImagePreview);
  dialog.addEventListener("click", (e) => {
    if (!(e.target instanceof Element)) return;
    if (e.target === dialog || e.target.classList.contains("image-viewer-stage") || e.target.classList.contains("image-viewer-body")) {
      closeImagePreview();
    }
  });
  dialog.addEventListener('cancel', e => { e.preventDefault(); closeImagePreview(); });
  dialog.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeImagePreview(); }
    if (items.length >= 2 && ["ArrowUp", "ArrowLeft", "ArrowDown", "ArrowRight"].includes(e.key)) {
      e.preventDefault(); e.stopPropagation();
      show(index + (["ArrowUp", "ArrowLeft"].includes(e.key) ? -1 : 1));
    }
  });
  dialog.addEventListener("close", () => { dialog.remove(); syncPreviewMotion(); }, { once: true });
  document.body.appendChild(dialog);
  modalMotion.open(dialog);
  return (parts, position = 0) => {
    if (!dialog.isConnected || !parts.length) return;
    const earlier = earlierConversationImages(parts, rich);
    items.splice(position, 0, ...earlier);
    if (index >= position) index += earlier.length;
    if (displayed >= position) displayed += earlier.length;
    updateControls();
    $(".image-counter", dialog).textContent = (index + 1) + " / " + items.length;
  };
}

function renderAttachments() {
  S.nextPrompt?.dismiss();
  S.composerRevision++;
  const row = $("#attachRow");
  row.hidden = S.images.length === 0 && S.files.length === 0;
  row.innerHTML = "";
  S.images.forEach((img, i) => {
    const chip = document.createElement("div");
    chip.className = "attach-chip";
    chip.innerHTML = `<button class="attach-preview" type="button" title="放大查看截图"><img src="data:${img.mediaType};base64,${img.data}" alt="" /><span>${esc(trunc(img.name, 18))}</span></button><button class="attach-remove" title="移除">×</button>`;
    $(".attach-preview", chip).addEventListener("click", () => openImagePreview(`data:${img.mediaType};base64,${img.data}`, img.name, S.images.map((item) => ({ src: `data:${item.mediaType};base64,${item.data}`, name: item.name })), i));
    $(".attach-remove", chip).addEventListener("click", () => { S.images.splice(i, 1); renderAttachments(); });
    row.appendChild(chip);
  });
  S.files.forEach((file, i) => {
    const chip = document.createElement("div");
    chip.className = "attach-chip";
    chip.title = file.path;
    chip.innerHTML = `${fileIconFor(file.name)}<span>${esc(trunc(file.name, 24))}</span><span class="attach-file-size">${formatFileSize(file.size)}</span><button class="attach-remove" type="button" title="移除文件" aria-label="移除文件">×</button>`;
    $(".attach-remove", chip).addEventListener("click", () => { S.files.splice(i, 1); renderAttachments(); });
    row.appendChild(chip);
  });
}

/* ---- project (A9: no-op when unchanged) ---- */
async function applyProjectReset(preserveMessages = false) {
  // applyState owns preview reset/restore; a late project reply must not erase it.
  clearChat(preserveMessages);
  S.expanded.clear();
  S.creating = null;
}

async function pickProject() {
  const prev = S.state?.cwd || "";
  const r = await window.halo.pickProject(prev);
  const dir = r?.data;
  if (!dir) return;
  const alreadyProject = projectRows.some(p => p.kind !== 'repository' && normPath(p.cwd) === normPath(dir));
  if (!S.state?.serverId && alreadyProject && normPath(dir) === normPath(S.state?.cwd || "")) return;
  // The picker only selects a directory. projectAdd registers it and switches
  // through the main process's serialized session transition.
  await switchProjectViaAdd(dir);
}
async function switchProjectViaAdd(dir) {
  const seq = ++S.sessionSwitchSeq;
  S.switchingSession = true;
  setConversationWaiting(true);
  const norm = typeof normPath === "function" ? normPath : (p => String(p || "").replace(/[\\/]+$/g, "").replace(/\\/g, "/").toLowerCase());
  const existing = typeof projectRows !== "undefined" ? projectRows.find(p => norm(p.cwd) === norm(dir)) : null;
  const isKnownRepo = existing?.kind === 'repository' || (typeof repoProjects !== "undefined" && repoProjects.some(p => norm(p.cwd) === norm(dir)));
  const label = String(dir).split(/[\\/]/).pop();
  toast(`${existing ? '正在切换项目' : '正在添加项目'} · ${label}…`, "");
  const box = $("#projList");
  if (box) box.style.opacity = "0.5";
  try {
    const r = await window.halo.projectAdd(dir);
    if (seq !== S.sessionSwitchSeq) return;
    if (!r?.ok) return toast(`添加失败：${r?.error || ""}`, "err");
    applyProjectReset();
    if (r.data) applyState(r.data);
    await restoreHistory();
    if (seq !== S.sessionSwitchSeq) return;
    await Promise.all([loadTree(true), loadSessions({ refreshProjects: false }), loadResources(), loadProjects()]);
    if (seq !== S.sessionSwitchSeq) return;
    saveWorkspace();
    if (isKnownRepo) toast(`该目录已在「仓库」列表中，已为您切换 · ${label}`, "ok");
    else toast(`${existing ? '已切换至项目' : '已添加项目'} · ${label}`, "ok");
  } finally {
    if (seq === S.sessionSwitchSeq) {
      if (box) box.style.opacity = "";
      finishSessionSwitch();
    }
  }
}
async function openGitProject(cwd) {
  if (normPath(S.state?.cwd) !== normPath(cwd) || S.state?.serverId) {
    if (projectRows.some(project => normPath(project.cwd) === normPath(cwd))) await switchProject(cwd);
    else await switchProjectViaAdd(cwd);
  }
  if (S.state?.serverId || normPath(S.state?.cwd) !== normPath(cwd)) throw Error('项目未打开，请重试');
  $('#input').focus();
}

/* ---- 项目：一个项目 = 一个文件夹，各自记住上一个对话 ---- */
function addConversationFold(toggle, children, collapsed, key, name, onChange = () => {}) {
  const fold = document.createElement('button');
  fold.className = 'conversation-fold';
  fold.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg>';
  let animation = null;
  const sync = () => {
    const expanded = !collapsed.has(key);
    fold.setAttribute('aria-expanded', String(expanded));
    toggle.setAttribute('aria-expanded', String(expanded));
    fold.setAttribute('aria-label', (expanded ? '收起' : '展开') + name + '的会话');
    fold.title = expanded ? '收起会话' : '展开会话';
  };
  sync();
  const toggleExpanded = e => {
    e.stopPropagation();
    const expand = collapsed.has(key);
    const fromHeight = children.getBoundingClientRect().height;
    const style = getComputedStyle(children);
    const fromOpacity = children.hidden ? 0 : Number(style.opacity);
    const fromMargin = children.hidden ? '0px' : style.marginTop;
    animation?.cancel();
    if (expand) collapsed.delete(key); else collapsed.add(key);
    onChange();
    sync();
    children.hidden = false;
    children.inert = !expand;
    const finish = () => {
      children.hidden = !expand;
      children.style.overflow = '';
      animation = null;
    };
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { finish(); return; }
    const targetHeight = expand ? children.scrollHeight : 0;
    const targetMargin = expand ? getComputedStyle(children).marginTop : '0px';
    children.style.overflow = 'hidden';
    animation = children.animate([
      { height: fromHeight + 'px', opacity: fromOpacity, marginTop: fromMargin },
      { height: targetHeight + 'px', opacity: expand ? 1 : 0, marginTop: targetMargin },
    ], { duration: 200, easing: 'cubic-bezier(.2,.7,.2,1)' });
    animation.onfinish = finish;
  };
  fold.addEventListener('click', toggleExpanded);
  toggle.addEventListener('click', toggleExpanded);
  toggle.before(fold);
  return sync;
}

const collapsedProjects = new Set();
try {
  const saved = JSON.parse(localStorage.getItem('halo-collapsed-projects') || '[]');
  if (Array.isArray(saved)) for (const cwd of saved) {
    if (typeof cwd === 'string' && cwd) collapsedProjects.add(normPath(cwd));
  }
} catch { /* A damaged or unavailable preference must not prevent startup. */ }
function saveProjectFolds() {
  try { localStorage.setItem('halo-collapsed-projects', JSON.stringify([...collapsedProjects])); } catch {}
}
let projectListRequest = 0;
async function loadProjects() {
  const request = ++projectListRequest;
  const box = $("#projList");
  if (!box) return;
  const r = await window.halo.projectsList({ includeRepositories: true });
  if (request !== projectListRequest) return;
  if (!r?.ok) { toast(r?.error || "项目列表读取失败", "err"); return; }
  const list = (r?.data || []).map(project => ({ ...project, sessions: (project.sessions || []).filter(sessionNotDeleted) }));
  projectRows = list;
  renderProjectGroups(box, list.filter(project => project.kind !== 'repository'));
  gitRepositoriesUI?.updateProjects();
  syncWorkspaceLabel();
}
let draggedProjectCwd = null;
/** @param {HTMLElement} box @param {AppProject[]} list @param {ProjectActions} [actions] */
function renderProjectGroups(box, list, { onManage, getStatus, onRefresh, onOpenFolder, onRemove } = {}) {
  box.replaceChildren();
  if (!list.length) {
    const empty = document.createElement('div'); empty.className = onManage ? 'res-empty git-empty-local' : 'res-empty';
    empty.textContent = onManage ? '暂无本地仓库' : '还没有项目，点上方“＋ 添加”';
    box.append(empty); return;
  }
  for (const p of list) {
    const group = document.createElement("div"); group.className = "project-group server-group" + (p.active ? " current" : "") + (p.missing ? " missing" : "");
    group.innerHTML = '<div class="project-group-head server-group-head"><button class="project-toggle server-group-toggle"><svg viewBox="0 0 24 24" class="ic" aria-hidden="true"><path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg><span></span></button><details class="server-group-menu" name="server-actions"><summary title="项目操作">···</summary><div popover="manual"><button class="project-remove server-group-remove" title="移除项目（不删除文件）">移除项目</button></div></details><button class="project-new server-group-new" title="新建对话"><svg viewBox="0 0 24 24" class="ic" aria-hidden="true"><path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6"/><path d="M17.5 3.5a2 2 0 0 1 2.83 2.83L12.2 14.5l-3.2.8.8-3.2Z"/></svg></button></div><div class="project-conversations server-conversations"></div>';
    $(".project-toggle span", group).textContent = p.name;
    const toggle = $(".project-toggle", group), children = $(".project-conversations", group);
    toggle.title = p.cwd;
    children.hidden = collapsedProjects.has(normPath(p.cwd));
    addConversationFold(toggle, children, collapsedProjects, normPath(p.cwd), p.name, saveProjectFolds);
    if (p.repository) {
      group.dataset.repository = p.repository.fullName;
      group.dataset.account = p.repository.account || '';
      toggle.title = [p.name, p.repository.fullName, p.cwd].join('\n');
      const badges = document.createElement('button');
      badges.type = 'button';
      badges.className = 'git-local-badges';
      badges.dataset.gitBadges = '';
      badges.hidden = true;
      renderGitStatusBadges(badges, getStatus?.(p.repository));
      badges.addEventListener('click', event => { event.stopPropagation(); closeServerMenus(); onManage?.(p.repository); });
      toggle.after(badges);
      const manage = $(".project-remove", group);
      manage.classList.remove('project-remove', 'server-group-remove'); manage.classList.add('git-repository-manage');
      manage.textContent = '仓库操作'; manage.title = '同步或推送仓库';
      manage.addEventListener('click', () => { closeServerMenus(); onManage?.(p.repository); });
      const menuList = $('.server-group-menu > div', group);
      if (onRefresh) {
        const refreshBtn = document.createElement('button');
        refreshBtn.className = 'git-repository-refresh'; refreshBtn.textContent = '刷新状态'; refreshBtn.title = '立即检查本地和远端提交状态';
        refreshBtn.addEventListener('click', () => { closeServerMenus(); onRefresh(p.repository); });
        menuList.append(refreshBtn);
      }
      if (onOpenFolder) {
        const folderBtn = document.createElement('button');
        folderBtn.className = 'git-repository-open-folder'; folderBtn.textContent = '打开文件夹'; folderBtn.title = '在系统文件管理器中打开';
        folderBtn.addEventListener('click', () => { closeServerMenus(); onOpenFolder(p.repository); });
        menuList.append(folderBtn);
      }
      if (onRemove) {
        const removeBtn = document.createElement('button');
        removeBtn.className = 'git-repository-remove server-group-remove'; removeBtn.textContent = '移除仓库…'; removeBtn.title = '移除仓库并将本地文件夹移到回收站';
        removeBtn.addEventListener('click', () => { closeServerMenus(); onRemove(p.repository); });
        menuList.append(removeBtn);
      }
      $('summary', group).title = '仓库操作';
    } else {
      group.dataset.cwd = p.cwd;
      if (p.missing) {
        const missingRow = document.createElement('div');
        missingRow.className = 'proj-missing-row';
        const pill = document.createElement('span');
        pill.className = 'git-badge is-conflict';
        pill.textContent = '目录不存在';
        pill.title = `原目录不存在：${p.cwd}`;
        missingRow.append(pill);
        $('.project-group-head', group).after(missingRow);
      }
      toggle.draggable = true;
      toggle.addEventListener('dragstart', e => {
        draggedProjectCwd = normPath(p.cwd); closeServerMenus();
        e.dataTransfer.setData('text/plain', p.cwd); e.dataTransfer.effectAllowed = 'move';
        group.classList.add('dragging');
      });
      toggle.addEventListener('dragend', () => {
        draggedProjectCwd = null;
        $$('#projList .project-group').forEach(g => g.classList.remove('dragging', 'drop-before', 'drop-after'));
      });
      group.addEventListener('dragover', e => {
        if (!draggedProjectCwd || draggedProjectCwd === normPath(p.cwd)) return;
        e.preventDefault(); e.dataTransfer.dropEffect = 'move';
        $$('#projList .project-group').forEach(g => g.classList.remove('drop-before', 'drop-after'));
        group.classList.add(e.clientY < group.getBoundingClientRect().top + group.offsetHeight / 2 ? 'drop-before' : 'drop-after');
      });
      group.addEventListener('drop', async e => {
        if (!draggedProjectCwd || draggedProjectCwd === normPath(p.cwd)) return;
        e.preventDefault();
        const draggedItem = list.find(item => normPath(item.cwd) === draggedProjectCwd);
        const ordered = list.filter(item => normPath(item.cwd) !== draggedProjectCwd);
        if (draggedItem) {
          const targetIdx = ordered.findIndex(item => normPath(item.cwd) === normPath(p.cwd));
          ordered.splice(targetIdx + (group.classList.contains('drop-after') ? 1 : 0), 0, draggedItem);
        }
        draggedProjectCwd = null;
        $$('#projList .project-group').forEach(g => g.classList.remove('dragging', 'drop-before', 'drop-after'));
        try {
          const result = await window.halo.projectReorder?.(ordered.map(item => item.cwd));
          if (result && !result.ok) toast(result.error || '排序失败', 'err');
        } finally { await loadProjects(); }
      });
      if (!p.missing) {
        const openFolderBtn = document.createElement('button');
        openFolderBtn.className = 'project-open-folder'; openFolderBtn.textContent = '打开文件夹'; openFolderBtn.title = '在系统文件管理器中打开';
        openFolderBtn.addEventListener('click', async () => {
          closeServerMenus();
          const res = await window.halo.openPath(p.cwd);
          if (res && !res.ok) toast(res.error || '打开文件夹失败', 'err');
        });
        $('.server-group-menu > div', group).prepend(openFolderBtn);
      }
      $(".project-remove", group).addEventListener("click", () => removeWorkspaceItem(() => window.halo.projectRemove(p.cwd)));
    }
    const rename = document.createElement('button');
    rename.className = 'project-rename'; rename.textContent = '重命名';
    rename.addEventListener('click', () => {
      closeServerMenus(); projectRenameTarget = { cwd: p.cwd, repository: p.repository };
      $('#projectRenameTitle').textContent = p.repository ? '重命名本地显示名称' : '重命名项目';
      $('#projectName').parentElement.firstChild.textContent = p.repository ? '显示名称' : '项目名称';
      $('#projectName').value = p.name; $('#projectRenameError').textContent = '';
      openModal('projectRenameModal'); $('#projectName').focus(); $('#projectName').select();
    });
    $('.server-group-menu > div', group).prepend(rename);
    if (p.missing) { const nb = $(".project-new", group); nb.disabled = true; nb.title = '项目目录不存在'; }
    $(".project-new", group).addEventListener("click", async () => {
      if (S.switchingSession || p.missing) return;
      try {
        collapsedProjects.delete(normPath(p.cwd)); saveProjectFolds();
        await newSession(p.cwd); $("#input").focus();
      } catch (error) { toast(error?.message || '新建对话失败', 'err'); }
    });
    const conversations = (p.sessions || []).filter(sessionNotDeleted);
    mountRunningIndicator(toggle, conversations);
    if (!conversations.length) children.innerHTML = '<div class="server-conversation-empty">暂无对话，点击右上角新建</div>';
    else mountConversationList(children, conversations, {
      scope: "project:" + normPath(p.cwd), active: S.state?.sessionFile, render(session) {
      const row = document.createElement("div"); row.className = "project-conversation server-conversation-row";
      const button = document.createElement("button"); button.className = "project-conversation-name server-conversation";
      button.dataset.conversationFile = session.file || "";
      button.textContent = session.name || "新会话"; button.title = session.name || "新会话";
      if (normPath(session.file) === normPath(S.state?.sessionFile)) {
        button.classList.add("active");
        button.setAttribute("aria-current", "true");
      }
      if (session.running) { const indicator = document.createElement("i"); indicator.className = "conversation-spinner"; indicator.setAttribute("role", "img"); indicator.setAttribute("aria-label", "正在执行"); button.title += " · 正在执行"; button.prepend(indicator); }
      button.addEventListener("click", async () => {
        await openSession(session.file);
      });
      const remove = document.createElement("button"); remove.className = "project-conversation-remove server-conversation-delete"; remove.title = "删除会话"; remove.setAttribute("aria-label", "删除会话 " + (session.name || "新会话"));
      remove.innerHTML = '<svg viewBox="0 0 24 24" class="ic" aria-hidden="true"><path d="M4 6h16M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6 6l.8 13a2 2 0 0 0 2 1.8h6.4a2 2 0 0 0 2-1.8L18 6M10 10.5v6M14 10.5v6"/></svg>';
      remove.addEventListener("click", () => requestDeleteSession(session, row, remove));
      row.append(button, conversationActions(session, remove));
      syncSessionDeleteControls(session, row, remove);
      return row;
    } });
    box.appendChild(group);
  }
}
async function removeWorkspaceItem(remove, serverId = null, reportInDialog = false) {
  if (S.switchingSession) return;
  closeServerMenus();
  const seq = ++S.sessionSwitchSeq;
  S.switchingSession = true;
  setConversationWaiting(true);
  let removed = false;
  try {
    const r = await remove();
    removed = r?.ok;
    if (seq !== S.sessionSwitchSeq) return;
    if (!r?.ok) throw Error(r?.error || "移除失败");
    if (serverId && browsingServerId === serverId) browsingServerId = null;
    const reset = r.data.switched || (serverId && previewService?.serverId === serverId);
    if (reset) await applyProjectReset();
    applyState(r.data.state);
    if (reset) await restoreHistory();
    if (seq !== S.sessionSwitchSeq) return;
    await Promise.all([loadTree(true), loadSessions({ refreshProjects: false }), loadResources(), loadProjects(), refreshServers()]);
    saveWorkspace();
  } catch (e) {
    if (reportInDialog && !removed) throw e;
    if (seq === S.sessionSwitchSeq) toast(e?.message || "移除失败", "err");
  } finally {
    if (seq === S.sessionSwitchSeq) finishSessionSwitch();
  }
}
async function switchProject(cwd) {
  const seq = ++S.sessionSwitchSeq;
  S.switchingSession = true;
  setConversationWaiting(true);
  try {
    const r = await window.halo.projectSwitch(cwd);
    if (seq !== S.sessionSwitchSeq) return;
    if (!r?.ok) throw new Error(r?.error || "切换失败");
    applyProjectReset(true);
    if (r.data) applyState(r.data);
    await restoreHistory();
    if (seq !== S.sessionSwitchSeq) return;
    await Promise.all([loadTree(true), loadSessions({ refreshProjects: false }), loadResources(), loadProjects()]);
    saveWorkspace();
  } catch (e) {
    if (seq === S.sessionSwitchSeq) toast(e?.message || "切换失败", "err");
  } finally {
    if (seq === S.sessionSwitchSeq) finishSessionSwitch();
  }
}

/* ============================================================
   modals / toast / misc
   ============================================================ */
const modalMotion = createModalMotion({ syncPreview: syncPreviewMotion });
const thinking = createThinkingSlider({ openModal, closeModal, applyState, toast });
let renameTarget = null;
let projectRenameTarget = null;
$('#projectRenameForm').addEventListener('submit', async event => {
  event.preventDefault();
  const save = $('#projectRenameSave'), target = projectRenameTarget;
  if (save.disabled) return;
  save.disabled = true;
  try {
    const name = $('#projectName').value;
    const result = target.repository
      ? await window.halo.gitRepositoryRenameLocal({ account: target.repository.account, fullName: target.repository.fullName, name })
      : await window.halo.projectRename(target.cwd, name);
    if (!result?.ok) throw Error(result?.error || '重命名失败');
    closeModal($('#projectRenameModal'));
    await loadProjects();
    if (target.repository) await gitRepositoriesUI.refresh();
  } catch (error) { $('#projectRenameError').textContent = error.message; }
  finally { save.disabled = false; }
});
function conversationActions(conversation, remove) {
  const group = document.createElement('div');
  group.className = 'conversation-actions';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', '对话操作');
  group.append(conversationRenameButton(conversation), remove);
  return group;
}
function conversationRenameButton(conversation) {
  const button = document.createElement('button');
  button.className = 'server-conversation-rename';
  button.title = '重命名对话';
  button.setAttribute('aria-label', '重命名对话 ' + (conversation.name || '新会话'));
  button.innerHTML = '<svg viewBox="0 0 24 24" class="ic" aria-hidden="true"><path d="M17.2 3.8a2 2 0 0 1 2.83 2.83L8.5 18.2l-4 1 1-4Z"/><path d="m14.7 6.3 2.83 2.83"/></svg>';
  button.addEventListener('click', () => {
    renameTarget = conversation.file;
    $('#conversationName').value = conversation.name || '';
    $('#conversationRenameError').textContent = '';
    openModal('conversationRenameModal');
    $('#conversationName').focus(); $('#conversationName').select();
  });
  return button;
}
$('#conversationRenameForm').addEventListener('submit', async event => {
  event.preventDefault();
  const save = $('#conversationRenameSave'), file = renameTarget;
  if (save.disabled) return;
  save.disabled = true;
  try {
    const result = await window.halo.renameSession(file, $('#conversationName').value);
    if (!result?.ok) throw Error(result?.error || '重命名失败');
    closeModal($('#conversationRenameModal'));
    await Promise.all([refreshServers(), loadProjects(), loadSessions({ refreshProjects: false })]);
  } catch (error) { $('#conversationRenameError').textContent = error.message; }
  finally { save.disabled = false; }
});
function openModal(id) {
  const m = document.getElementById(id);
  modalMotion.open(m);
  if (id === "modelModal") { $("#modelSearch").value = ""; setModelSyncStatus(""); void loadModels().then(() => refreshModelsList({ force: false, silent: true })); }
}
function closeModal(m) {
  const el = m || modalMotion.top();
  if (!el) return;
  if (el.id === 'videoUsageModal') closeVideoUsage();
  if (el.id === 'usageDetailModal') closeUsageDetails();
  if (el.id === 'digitalHumanModal') digitalHuman?.close();
  if (el.id === 'settingsModal') {
    digitalHuman?.closeProfile();
    liveSettings.close();
  }
  modalMotion.close(el);
}

/* 提示气泡：错误/警告始终显示（静默失败 = 用户无感知，属缺陷）；
 * 成功/信息提示默认静音（尊重“不弹提示”的偏好），localStorage "halo.toasts"="all" 时恢复全部 */
function toast(text, kind = "") {
  if (!text) return;
  try {
    if (kind !== "err" && kind !== "warn" && localStorage.getItem("halo.toasts") !== "all") return;
  } catch {}
  const wrap = $("#toasts");
  if (!wrap) return;
  const el = document.createElement("div");
  el.className = "toast" + (kind ? " " + kind : "");
  el.textContent = text;
  wrap.appendChild(el);
  setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 450); }, 3600);
}

function autoGrow() {
  S.composerRevision++;
  resizeComposer();
}

function resizeComposer() {
  const input = $("#input");
  input.style.height = "auto";
  if (input.value) input.style.height = Math.min(input.scrollHeight, 180) + "px";
}

function scrollDown(force = false) {
  if (S.historyHost) return;
  chatScroll?.scrollDown(force);
}

/* ============================================================
   auth / login modal（与 pi CLI 共享 ~/.pi/agent/auth.json）
   ============================================================ */
const {
  setAuthFilter, openAuthModal, renderAuthRows, switchAccount,
  onAuthListClick, saveApiKey, beginAccountRename, onAuthEvent, updateAuthSummary,
} = createAuthModal({
  $, S, esc, formatQuotaShort, toast, openModal,
  relTime: (iso) => relTime(iso),
  quotaRefresh, renderQuotaChip, loadQuota, loadModels, applyState,
  onAccountChange: () => { S.nextPrompt?.dismiss(); return syncUsageAccount(true); },
  confirmResetMs: CONFIRM_RESET_MS,
});

/* ============================================================
   settings · 插件与技能（pi 包生态：搜索 / 安装 / 卸载 / 启用停用）
   ============================================================ */
const relTime = (iso) => {
  if (!iso) return "";
  const d = (Date.now() - new Date(iso).getTime()) / 1000;
  if (d < 3600) return Math.max(1, Math.floor(d / 60)) + " 分钟前";
  if (d < 86400) return Math.floor(d / 3600) + " 小时前";
  if (d < 86400 * 30) return Math.floor(d / 86400) + " 天前";
  if (d < 86400 * 365) return Math.floor(d / 86400 / 30) + " 个月前";
  return Math.floor(d / 86400 / 365) + " 年前";
};
const wallpaperQuick = $('#wallpaperQuick');
const wallpaperRange = $('#wallpaperTransparency');
function syncWallpaperTransparency() {
  const cover = parseFloat(document.documentElement.style.getPropertyValue('--wallpaper-cover'));
  const value = Math.round(100 * (1 - (Number.isFinite(cover) ? cover : .65)));
  wallpaperQuick.hidden = !document.documentElement.dataset.wallpaper;
  wallpaperRange.value = String(value);
  $('#wallpaperTransparencyValue').value = value + '%';
  $('#wallpaperQuickValue').textContent = String(value);
  wallpaperQuick.setAttribute('aria-valuenow', String(value));
  wallpaperQuick.setAttribute('aria-valuetext', value + '%');
}
function saveWallpaperTransparency() {
  const value = wallpaperRange.valueAsNumber;
  document.documentElement.style.setProperty('--wallpaper-cover', String(1 - value / 100));
  try { localStorage.setItem('halo-wallpaper-transparency', String(value)); } catch {}
  syncWallpaperTransparency();
}
wallpaperRange.addEventListener('input', saveWallpaperTransparency);
function adjustWallpaperTransparency(change) {
  const previous = wallpaperRange.value;
  wallpaperRange.stepUp(change);
  if (wallpaperRange.value !== previous) saveWallpaperTransparency();
}
// A wheel notch adjusts five points. Accumulate smaller trackpad deltas for fine control.
let wheelPixels = 0;
wallpaperQuick.addEventListener('pointerleave', () => { wheelPixels = 0; });
wallpaperQuick.addEventListener('wheel', event => {
  if (wallpaperQuick.hidden || event.ctrlKey || event.metaKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
  event.preventDefault();
  const delta = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL
    ? Math.max(-100, Math.min(100, event.deltaY)) : Math.sign(event.deltaY) * 100;
  if (wheelPixels * delta < 0) wheelPixels = 0;
  wheelPixels += delta;
  const change = Math.trunc(wheelPixels / 20);
  wheelPixels %= 20;
  if (change) adjustWallpaperTransparency(-change);
}, { passive: false });
wallpaperQuick.addEventListener('keydown', event => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const change = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1,
    PageUp: 10, PageDown: -10, Home: -100, End: 100 }[event.key];
  if (change == null) return;
  event.preventDefault();
  adjustWallpaperTransparency(change);
});
function syncThemeChoices() {
  syncWallpaperTransparency();
  const current = document.documentElement.dataset.theme;
  const next = { light: 'dark', dark: 'light' }[current] || 'light';
  const toggle = $('#themeToggle');
  toggle.dataset.nextTheme = next;
  toggle.title = `切换为${{ light: '浅色', dark: '深色' }[next]}主题`;
  toggle.setAttribute('aria-label', toggle.title);
  const activeChoice = document.documentElement.dataset.palette || document.documentElement.dataset.wallpaper || document.documentElement.dataset.theme;
  $$("[data-theme-choice]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.themeChoice === activeChoice)));
}
document.addEventListener("themechange", syncThemeChoices);
initThemePreviews();
$("#settingsAuth").addEventListener("click", () => { closeModal($("#settingsModal")); openAuthModal(); });
$$("[data-theme-choice]").forEach((b) => b.addEventListener("click", () => {
  themeMotion.cancel();
  applyTheme(b.dataset.themeChoice);
}));

function getDigitalHuman() {
  digitalHuman ||= initDigitalHuman({
    open: () => openModal('digitalHumanModal'),
    configure: () => { closeModal($('#digitalHumanModal')); openSettings('digital-human'); },
  });
  return digitalHuman;
}
function openSettings(pane) {
  if (typeof pane === 'string') {
    $$('#settingsModal .set-nav').forEach(button => button.classList.toggle('active', button.dataset.pane === pane));
    $$('#settingsModal .set-pane').forEach(panel => panel.classList.toggle('active', panel.id === `setPane-${pane}`));
  }
  syncThemeChoices();
  openModal("settingsModal");
  if ($("#setPane-environment").classList.contains("active")) void getEnvironmentSettings().refresh();
  if ($("#setPane-proxy").classList.contains("active")) void proxySettings?.refresh();
  if ($("#setPane-video").classList.contains("active")) void getVideoSettings().refresh();
  if ($('#setPane-live').classList.contains('active')) void liveSettings.refresh();
  else liveSettings.close();
  if ($('#setPane-digital-human').classList.contains('active')) void getDigitalHuman().openProfile();
  if ($("#setPane-login").classList.contains("active")) void loadDefaultModels().then(() => refreshModelsList({ force: false, silent: true }));
  if ($('#setPane-pkgs').classList.contains('active')) packagePanel.open();
}
/** 内置 / 已安装 / 市场分区共用搜索框。 */
const packageState = createPackageState();
const { loadDefaultModels } = createSettingsModels({ $, esc, fmtTokens, toast });
const { renderBuiltin, onBuiltinClick, loadBuiltin } = createBuiltinPanel({
  $, state: packageState, esc, toast, showPending: (name, skills) => packagePanel.showPending(name, skills),
});
const packagePanel = createPackagePanel({
  $: /** @type {Parameters<typeof createPackagePanel>[0]['$']} */ ($),
  state: packageState, api: window.halo, esc, trunc, relTime, toast, debounce,
  renderBuiltin, onBuiltinClick, loadBuiltin, isStreaming: () => S.streaming,
  async onReload() { await loadResources(); },
});

/* ---- 用量统计 ---- */
const {
  openVideoUsage, closeVideoUsage, openUsageDetails, closeUsageDetails, refreshUsageDetails, syncUsageAccount, loadUsage,
} = createUsagePanel({
  $, S, esc, fmtTokens, toast, openModal, initVideoHistory, switchAccount,
  loadQuota: (provider, force) => quotaRefresh.enqueue(provider, force),
  manageAccounts() { closeModal($('#usageDetailModal')); void openAuthModal(); },
});

/* ============================================================
   tiny rich text (safe markdown-lite)
   ============================================================ */
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* markdown 渲染（rich/mdRender/hlFile/langOf 等）已移至 js/markdown.js（经典脚本，全局函数） */

function selectThemeCategory(id, focus = false) {
  $$('[data-theme-tab]').forEach(button => {
    const active = button.dataset.themeTab === id;
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
    if (active && focus) button.focus();
  });
  $$('[data-theme-panel]').forEach(panel => { panel.hidden = panel.dataset.themePanel !== id; });
}
$$('[data-theme-tab]').forEach((button, index, tabs) => {
  button.addEventListener('click', () => selectThemeCategory(button.dataset.themeTab));
  button.addEventListener('keydown', event => {
    const offsets = {ArrowRight: 1, ArrowLeft: -1};
    if (!(event.key in offsets) && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + offsets[event.key] + tabs.length) % tabs.length;
    selectThemeCategory(tabs[next].dataset.themeTab, true);
  });
});
const selectedThemeCard = $('[data-theme-choice="' + (document.documentElement.dataset.palette || document.documentElement.dataset.wallpaper || document.documentElement.dataset.theme) + '"]');
selectThemeCategory(selectedThemeCard?.closest('[data-theme-panel]')?.getAttribute('data-theme-panel') || 'solid');
