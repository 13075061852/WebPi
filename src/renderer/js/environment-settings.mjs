import { initGitHubSettings } from './github-settings.mjs';
import { initCloudflareSettings } from './cloudflare-settings.mjs';
import { redactDiagnostics } from '../../shared/environment-diagnostics.mjs';
const TOOL_INFO = [
  { id: "python", name: "Python" },
  { id: "node", name: "Node.js" },
  { id: "git", name: "Git" },
];
const ACTIVE_STATES = new Set(["queued", "checking", "installing", "downloading", "detecting", "verifying"]);
const ERROR_STATES = new Set(["error", "failed"]);
const REPAIR_LABELS = {
  running: '正在检测环境…', skipped: 'Python、Node.js、Git 均已就绪，无需修复',
  success: '复检通过，Python、Node.js、Git 均已就绪', partial: '复检仍有未解决项',
  failed: 'AI 修复失败', cancelled: '已停止 AI 修复', blocked: '当前无法进行 AI 修复',
};
const LOCAL_REPAIR = -1;
/** @param {EnvironmentTool[]} detected */
const missingTools = detected => TOOL_INFO.filter(({ id }) => !detected.find(tool => tool.id === id)?.installed);

/** Own the environment pane without mixing its asynchronous state with chat state. */
export function initEnvironmentSettings({ root = document, api = window.halo } = {}) {
  /** @returns {HTMLElement} */
  const get = (id) => root.querySelector(`#${id}`);
  /** @returns {HTMLButtonElement} */
  const button = (id) => root.querySelector(`#${id}`);
  const pane = get("setPane-environment");
  if (!pane) return { refresh: async () => {} };
  const doc = pane.ownerDocument;
  const github = initGitHubSettings({ root, api });
  const cloudflare = initCloudflareSettings({ root, api });
  const tools = get("environmentTools");
  const refreshButton = button("environmentRefresh");
  const installButton = button("environmentInstall");
  const repairButton = button("environmentRepair");
  const stopButton = button("environmentRepairStop");
  const repairPanel = get('environmentRepairPanel'), repairStatus = get('environmentRepairStatus'), repairOutput = get('environmentRepairOutput');
  /** @type {EnvironmentRepair | null} */
  let repair = null;
  let dismissedRepairId = LOCAL_REPAIR;
  let stopping = false, stopRequest = 0, stopError = '', legacyFailure = '';
  const issue = get("environmentIssue");
  const errorMessage = get("environmentError");
  const helpButton = button("environmentHelp");
  const copyButton = button("environmentCopyDiagnostics");
  const progressSection = get("environmentProgressSection");
  const progressList = get("environmentProgress");
  /** @type {EnvironmentSnapshot | null} */
  let snapshot = null;
  let pending = false;
  let operation = "";
  let error = "";
  let eventRevision = 0;
  let requestId = 0;
  let progressSignature = "";

  const brief = value => {
    const line = redactDiagnostics(value || "").trim().split(/\r?\n/, 1)[0];
    return line.length > 220 ? `${line.slice(0, 220)}…` : line;
  };

  const repairing = () => repair?.status === 'running';
  const busy = () => pending || snapshot?.installing || repairing();
  const repairError = () => ['failed', 'blocked', 'partial'].includes(repair?.status) ? repair.message : '';

  /** @param {EnvironmentProgress[]} history @param {EnvironmentTool[]} detected */
  function failedRun(history, detected) {
    if (busy()) return false;
    if (error || repairError() || detected.some(tool => tool.problem === 'conflict')) return true;
    if (TOOL_INFO.every(({ id }) => detected.find(tool => tool.id === id)?.installed)) return false;
    return [null, ...TOOL_INFO.map(tool => tool.id)].some(id => {
      const last = history.findLast(entry => (entry.id || null) === id);
      return ERROR_STATES.has(last?.state) && (!id || !detected.find(tool => tool.id === id)?.installed);
    });
  }

  function diagnostics() {
    // Export only environment diagnostics; authorization cards use separate state.
    return JSON.stringify({
      platform: snapshot?.platform, arch: snapshot?.arch, osRelease: snapshot?.osRelease,
      installer: snapshot?.installer, tools: snapshot?.tools || [],
      progress: snapshot?.progress || [], error: error || repairError() || undefined,
    }, (key, value) => /^(?:password|token|accessToken|refreshToken|apiKey|clientSecret|authorization|proxyAuthorization)$/i.test(key)
      ? '[redacted]' : typeof value === 'string' ? redactDiagnostics(value) : value, 2);
  }

  /** @template {keyof HTMLElementTagNameMap} T @param {T} tag */
  function element(tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  const cards = new Map(TOOL_INFO.map((info) => {
    const card = element("article", "environment-tool");
    card.dataset.tool = info.id;
    const icon = element("span", "environment-tool-icon");
    icon.setAttribute("aria-hidden", "true");
    const logo = element("img");
    logo.src = new URL(`../assets/environment/${info.id}.svg`, import.meta.url).href;
    logo.alt = "";
    logo.draggable = false;
    icon.append(logo);
    const content = element("div", "environment-tool-content");
    const heading = element("div", "environment-tool-heading");
    const name = element("h4", "", info.name);
    const status = element("span", "environment-status", "待检测");
    status.setAttribute("role", "status");
    heading.append(name);
    const version = element("p", "environment-tool-version");
    const path = element("p", "environment-tool-path");
    const detail = element("p", "environment-tool-detail");
    content.append(heading, version, path, detail);
    card.append(icon, content, status);
    tools.append(card);
    return [info.id, { card, status, version, path, detail }];
  }));

  function safeHelpUrl() {
    try {
      const url = new URL(snapshot?.installer?.helpUrl);
      return url.protocol === "https:" ? url.href : null;
    } catch { return null; }
  }

  /** @param {EnvironmentRepair | null} next */
  function setRepair(next) {
    // A stop reply may arrive after the terminal snapshot or even the next repair.
    if (next?.status !== 'running' || (repair && repair.id !== LOCAL_REPAIR && next.id !== repair.id)) {
      stopRequest++;
      stopping = false;
      stopError = '';
    }
    repair = next;
  }

  function dismissRepair() {
    dismissedRepairId = Math.max(dismissedRepairId, repair?.id ?? LOCAL_REPAIR);
    setRepair(null);
    legacyFailure = '';
  }

  function renderRepair() {
    repairPanel.hidden = !repair;
    repairPanel.dataset.state = repair?.status || '';
    const wait = snapshot?.installing ? '正在停止，等待当前安装程序安全结束…' : '正在停止…';
    const message = repair ? repair.message || REPAIR_LABELS[repair.status] : '';
    const status = redactDiagnostics(stopError || (stopping ? wait : message));
    const output = redactDiagnostics(repair?.output || '').slice(-40000);
    if (repairStatus.textContent !== status) repairStatus.textContent = status;
    if (repairOutput.textContent !== output) repairOutput.textContent = output;
  }

  /** @param {EnvironmentSnapshot} update */
  function acceptSnapshot(update) {
    if (!update || !Array.isArray(update.tools)) return false;
    if (Number.isFinite(update.revision) && Number.isFinite(snapshot?.revision) && update.revision < snapshot.revision) return false;
    const next = update.repair;
    if (next && repair && (next.id < repair.id || (next.id === repair.id && !repairing() && next.status === 'running'))) return false;
    snapshot = update;
    if (next && next.id > dismissedRepairId) {
      setRepair(next);
      error = '';
    } else if (operation !== 'repair' && !repairing()) {
      setRepair(null);
    }
    return true;
  }

  function render() {
    const installing = Boolean(snapshot?.installing || (pending && operation === "install"));
    const detected = snapshot?.tools || [];
    const missing = missingTools(detected);
    const onlyConflicts = missing.length > 0 && missing.every(({ id }) => detected.find(tool => tool.id === id)?.problem === 'conflict');
    const automaticAvailable = snapshot?.installer?.automaticAvailable ?? snapshot?.installer?.available;
    const history = (snapshot?.progress || []).slice(-40);
    pane.setAttribute("aria-busy", String(busy()));
    refreshButton.disabled = busy();
    if (repairButton) {
      repairButton.disabled = busy() || !api?.environmentRepair;
      repairButton.hidden = repairing();
    }
    if (stopButton) {
      stopButton.hidden = !repairing();
      stopButton.disabled = !repairing() || stopping || !api?.environmentRepairStop;
    }
    renderRepair();
    refreshButton.textContent = pending && operation === "refresh" ? "检测中…" : "重新检测";
    installButton.disabled = busy() || !snapshot || !missing.length || onlyConflicts || !automaticAvailable;
    installButton.textContent = installing ? "正在配置…" : snapshot && !missing.length ? "环境已就绪" : onlyConflicts ? "请检查 PATH" : "一键配置环境";

    for (const info of TOOL_INFO) {
      const view = cards.get(info.id);
      const tool = detected.find((entry) => entry.id === info.id);
      const last = history.findLast((entry) => entry.id === info.id);
      const active = installing && ACTIVE_STATES.has(last?.state);
      const conflict = !tool?.installed && tool?.problem === 'conflict';
      const failed = !tool?.installed && (conflict || tool?.problem === "broken" || ERROR_STATES.has(last?.state));
      const needsPath = !tool?.installed && tool?.problem === "path";
      const state = active ? "busy" : tool?.installed ? "ready" : failed ? "error" : snapshot ? "missing" : "unknown";
      view.card.dataset.state = state;
      view.status.textContent = active ? last.state === "queued" ? "等待配置" : "配置中" : tool?.installed ? "已安装" : conflict ? "PATH 冲突" : needsPath ? "待配置 PATH" : failed ? "需要处理" : snapshot ? "未安装" : pending ? "检测中" : "待检测";
      view.version.textContent = tool?.installed || needsPath || conflict ? `版本 ${tool.version || "未知"}` : "";
      view.version.hidden = !tool?.installed && !needsPath && !conflict;
      view.path.textContent = tool?.path || "";
      view.path.title = tool?.path || "";
      view.path.hidden = !tool?.path;
      let detail = '';
      if (active) detail = last.message;
      else if (conflict) {
        detail = tool.error || '请检查 PATH 中同名命令的优先顺序。';
        if (tool.conflictPath) detail += ' 优先命中 ' + tool.conflictPath;
      } else if (needsPath) detail = tool.error;
      else if (failed) detail = ERROR_STATES.has(last?.state) ? last.message : tool.error;
      view.detail.textContent = brief(detail);
      view.detail.hidden = !view.detail.textContent;
    }

    const unavailable = snapshot && missing.length && !onlyConflicts && !automaticAvailable;
    errorMessage.textContent = brief(error || (unavailable ? snapshot.installer?.error || "此电脑暂时无法自动安装环境，请查看安装说明后重新检测。" : ""));
    issue.hidden = !errorMessage.textContent;
    helpButton.hidden = !safeHelpUrl() || issue.hidden;
    if (copyButton) copyButton.hidden = !failedRun(history, detected);
    progressSection.hidden = !history.length;
    const signature = JSON.stringify(history);
    if (signature !== progressSignature) {
      const atBottom = progressList.scrollHeight - progressList.scrollTop - progressList.clientHeight < 32;
      progressList.replaceChildren(...history.map((entry) => {
        const message = brief(entry.message);
        const item = element("li", ERROR_STATES.has(entry.state) ? "error" : "");
        item.append(element("span", "", message));
        const details = entry.details || (message !== String(entry.message || "").trim() ? entry.message : "");
        if (details) {
          const disclosure = element("details", "environment-progress-details");
          disclosure.append(element("summary", "", "查看详细日志"), element("pre", "", redactDiagnostics(details)));
          item.append(disclosure);
        }
        return item;
      }));
      if (atBottom) progressList.scrollTop = progressList.scrollHeight;
      progressSignature = signature;
    }
  }

  async function run(kind) {
    if (busy()) return;
    const action = kind === "install" ? api?.environmentInstall : api?.environmentStatus;
    if (typeof action !== "function") {
      error = "此版本不支持环境检测，请重新启动最新版本的 Halo。";
      render();
      return;
    }
    if (kind === "install" && installButton.disabled) return;
    if (kind === 'install') dismissRepair();
    pending = true;
    operation = kind;
    error = "";
    const id = ++requestId;
    const startedRevision = eventRevision;
    render();
    try {
      const result = await action();
      if (id !== requestId) return;
      if (!result?.ok) throw new Error(result?.error || (kind === "install" ? "环境配置失败，请重试。" : "无法检测本地环境，请重试。"));
      // Backend revisions prevent a late status response from replacing live progress.
      if (Number.isFinite(result.data?.revision) || eventRevision === startedRevision) acceptSnapshot(result.data);
    } catch (cause) {
      if (id === requestId) error = cause?.message || String(cause);
    } finally {
      if (id === requestId) {
        pending = false;
        operation = "";
        render();
      }
    }
  }

  refreshButton.addEventListener("click", () => { void run("refresh"); void github.refresh(); void cloudflare.refresh(); });
  installButton.addEventListener("click", () => { void run("install"); });
  copyButton?.addEventListener("click", async () => {
    copyButton.disabled = true;
    try {
      await doc.defaultView.navigator.clipboard.writeText(diagnostics());
      copyButton.textContent = "已复制";
    } catch { copyButton.textContent = "复制失败，请重试"; }
    finally { copyButton.disabled = false; }
    setTimeout(() => { copyButton.textContent = "复制诊断"; }, 1800);
  });
  // Earlier bridges return just the post-repair detection and stream assistant errors separately.
  /** @param {EnvironmentSnapshot & { repairSkipped?: boolean }} result */
  function finishLegacyRepair(result) {
    const missing = missingTools(result.tools);
    const status = stopping ? 'cancelled' : legacyFailure ? 'failed' : missing.length ? 'partial' : result.repairSkipped ? 'skipped' : 'success';
    const reason = status === 'failed' ? legacyFailure : REPAIR_LABELS[status];
    const remaining = missing.length ? '，仍需处理 ' + missing.map(tool => tool.name).join('、') : '';
    setRepair({ ...repair, status, message: reason + remaining });
  }

  repairButton?.addEventListener('click', async () => {
    if (busy() || !api?.environmentRepair) return;
    pending = true;
    operation = 'repair';
    error = '';
    dismissRepair();
    setRepair({ id: LOCAL_REPAIR, status: 'running', message: REPAIR_LABELS.running, output: '' });
    render();
    repairStatus.scrollIntoView({ block: 'nearest' });
    try {
      const result = await api.environmentRepair();
      if (!result?.ok) throw Error(result?.error || 'AI 修复失败');
      if (!Array.isArray(result.data?.tools)) throw Error('未收到环境复检结果，请重新检测。');
      const accepted = acceptSnapshot(result.data);
      if (repair?.id === LOCAL_REPAIR) finishLegacyRepair(accepted ? result.data : snapshot);
    } catch (cause) {
      if (repairing()) {
        const status = stopping ? 'cancelled' : 'failed';
        setRepair({ ...repair, status, message: stopping ? REPAIR_LABELS.cancelled : cause?.message || REPAIR_LABELS.failed });
      }
    } finally {
      pending = false;
      operation = '';
      render();
      if (pane.classList.contains('active') && !repairPanel.hidden) repairStatus.scrollIntoView({ block: 'nearest' });
    }
  });
  stopButton?.addEventListener('click', async () => {
    if (!repairing() || stopping || !api?.environmentRepairStop) return;
    const id = ++stopRequest;
    stopping = true;
    stopError = '';
    render();
    try {
      const result = await api.environmentRepairStop();
      if (!result?.ok) throw Error(result?.error || '未收到停止确认');
    } catch (cause) {
      if (id !== stopRequest || !repairing()) return;
      stopping = false;
      stopError = '停止失败，请重试。' + (cause?.message || '');
      render();
    }
  });
  api?.onEnvironmentRepairProgress?.(event => {
    // A versioned snapshot already includes the full text. Never append its delta twice.
    if (!repairing() || repair.id !== LOCAL_REPAIR) return;
    if (event.type === 'tool_execution_start') repair.message = `正在执行 ${event.toolName}`;
    if (event.type === 'agent_start') repair.message = '正在分析环境…';
    if (event.type === 'message_update' && event.assistantMessageEvent?.type === 'text_delta') {
      repair.output = (repair.output + event.assistantMessageEvent.delta).slice(-40000);
    }
    if (event.type === 'message_end' && event.message?.role === 'assistant' && event.message.errorMessage) {
      repair.message = legacyFailure = event.message.errorMessage;
    }
    renderRepair();
  });
  helpButton.addEventListener("click", async () => {
    const url = safeHelpUrl();
    if (!url) return;
    try {
      const result = await api.openExternal(url);
      if (result?.ok === false) throw new Error(result.error || "无法打开安装说明");
    } catch (cause) {
      error = cause?.message || "无法打开安装说明";
      render();
    }
  });
  api?.onEnvironmentProgress?.((update) => {
    if (!acceptSnapshot(update)) return;
    eventRevision++;
    render();
  });
  render();
  return { refresh: async () => { await Promise.all([run('refresh'), github.refresh(), cloudflare.refresh()]); } };
}
