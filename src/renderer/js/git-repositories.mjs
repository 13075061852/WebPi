// Repository operations are explicit; choosing an account or a repository only reads state.
function defaultSelectedFile(path, status = '') {
  if (/U|AA|DD/.test(status)) return false;
  const parts = String(path).replaceAll('\\', '/').toLocaleLowerCase().split('/');
  const filename = parts.at(-1);
  return !parts.some(part => ['node_modules', '.venv', 'venv', 'dist', 'build', '__pycache__'].includes(part)) &&
    !(/^\.env(?:\.|$)/.test(filename) && !/^\.env\.(?:example|sample|template)$/.test(filename)) &&
    !/\.(?:pem|key|p12|pfx)$/.test(filename) &&
    !/^(?:auth|credentials?|secrets?)\.json$/.test(filename);
}

export function gitStatusKey(account, fullName) {
  return `${String(account || '').toLowerCase()}:${String(fullName || '').toLowerCase()}`;
}

export function normalizeGitStatusSummary(state, fallback = {}) {
  if (!state || typeof state !== 'object') return null;
  const filesCount = Number.isFinite(state.filesCount) ? state.filesCount : Array.isArray(state.files) ? state.files.length : 0;
  const conflicts = Number.isFinite(state.conflicts) ? state.conflicts : Array.isArray(state.files) ? state.files.filter(f => /U|AA|DD/.test(f.status || '')).length : 0;
  return {
    account: state.account || fallback.account || '',
    fullName: state.fullName || fallback.fullName || '',
    localPath: state.localPath ?? fallback.localPath ?? '',
    branch: state.branch || '',
    detached: !!state.detached,
    ahead: Number(state.ahead) || 0,
    behind: Number(state.behind) || 0,
    dirty: !!state.dirty || filesCount > 0,
    filesCount,
    conflicts,
    hasRepository: state.hasRepository !== false,
    hasCommits: !!state.hasCommits,
    hasUpstream: !!state.hasUpstream,
    remoteBranchMissing: !!state.remoteBranchMissing,
    remoteCheckedAt: state.remoteCheckedAt || 0,
    remoteError: state.remoteError || '',
    error: state.error || '',
  };
}

export function renderGitStatusBadges(container, summary) {
  if (!container) return;
  const doc = container.ownerDocument;
  container.replaceChildren();
  container.removeAttribute('aria-label');
  if (!summary || summary.error || !summary.hasRepository) {
    container.hidden = true;
    container.title = summary?.error ? `仓库状态异常：${summary.error}` : '';
    return;
  }
  const filesCount = Number(summary.filesCount) || 0;
  const ahead = Number(summary.ahead) || 0;
  const behind = Number(summary.behind) || 0;
  const conflicts = Number(summary.conflicts) || 0;
  // A local change or push can coexist with an incoming update. Keep the
  // exact counts and all status details in the tooltip and accessible name.
  const paired = behind > 0 && (conflicts > 0 || filesCount > 0 || ahead > 0);
  const makePill = (cls, label, short, count) => {
    const span = doc.createElement('span');
    span.className = `git-badge ${cls}`;
    const value = count > 999 ? '1k+' : count;
    span.textContent = (paired ? short : label + ' ') + value;
    return span;
  };
  if (conflicts > 0) container.append(makePill('is-conflict', '冲突', '! ', conflicts));
  else if (filesCount > 0) container.append(makePill('is-dirty', '待提交', '改 ', filesCount));
  else if (ahead > 0) container.append(makePill('is-ahead', '待推送', '↑', ahead));
  if (behind > 0) container.append(makePill('is-behind', '待更新', '↓', behind));

  if (!container.childNodes.length) {
    container.hidden = true;
    container.title = '';
    return;
  }
  const parts = [];
  if (summary.detached) parts.push('分离 HEAD');
  else if (summary.branch) parts.push(`分支 ${summary.branch}`);
  if (conflicts > 0) parts.push(`冲突 ${conflicts} 个文件`);
  if (filesCount > 0) parts.push(`待提交 ${filesCount} 个改动`);
  if (ahead > 0) parts.push(`待推送 ${ahead} 个提交`);
  if (behind > 0) parts.push(`待更新 ${behind} 个云端提交`);
  if (summary.remoteBranchMissing) parts.push('远端尚无此分支');
  const label = `${parts.join(' · ')}（点击打开仓库管理）`;
  container.hidden = false;
  container.title = label;
  container.setAttribute('aria-label', label);
}

const LOCAL_STATUS_POLL_MS = 8000;
const REMOTE_STATUS_POLL_MS = 60000;

// Keep the live controls (including an IME composition) when the background
// check confirms the same review. The preview has its own content refresh.
function sameReview(previous, current) {
  if (!previous?.localPath || !current.localPath) return false;
  const keys = ['localPath', 'branch', 'detached', 'ahead', 'behind', 'dirty', 'conflicts', 'hasCommits', 'hasUpstream', 'canPush'];
  if (keys.some(key => previous[key] !== current[key]) || (previous.remoteMatches === false) !== (current.remoteMatches === false)) return false;
  const before = previous.pendingFiles || [], after = current.pendingFiles || [];
  return before.length === after.length && before.every((path, i) => path === after[i]) &&
    previous.files.length === current.files.length && previous.files.every((file, i) =>
      file.path === current.files[i].path && file.status === current.files[i].status && file.oldPath === current.files[i].oldPath);
}

/** @param {RepositoryPanelOptions} [options] */
export function initGitRepositories({ root = document, api = window.halo, onOpenProject, onClone, onChanged, onRemoveLocal, renderLocalProjects, modalMotion } = {}) {
  /** @returns {HTMLElement} */
  const get = id => root.querySelector(`#${id}`);
  /** @returns {HTMLButtonElement} */
  const getButton = id => root.querySelector(`#${id}`);
  const pane = root.querySelector('[data-pane="git"]');
  if (!pane) return { refresh: async () => {}, activate: async () => {}, updateProjects: () => {}, notifyWorkspaceChanged: () => {}, destroy: () => {} };
  const doc = pane.ownerDocument;
  const win = doc.defaultView;
  const elements = { refresh: getButton('gitLocalRefresh'), browse: getButton('gitBrowse'), create: getButton('gitCreate'), message: get('gitRepositoryMessage'), list: get('gitRepositoryList') };
  /** @type {string[]} */
  let accounts = [];
  /** @type {GitRepository[]} */
  let repositories = [];
  /** @type {LocalRepository[]} */
  let localRepositories = [];
  /** @type {GitRepository | null} */
  let selected = null;
  /** @type {GitStatus | null} */
  let status = null;
  let account = '', loading = false, authenticating = false, mutating = false;
  let localSeq = 0, localLoading = false;
  let listSeq = 0, authSeq = 0, dialogSeq = 0, alive = true, refreshPending = null, refreshPendingForce = false;
  let view = 'closed', origin = 'local', loadedAccount = '';
  let pickerScroll = 0;
  const localStatuses = new Map();
  // First diff only, in memory. Never use a cached diff for commit or push.
  const firstDiffs = new Map();
  let signedIn = null;
  let lastRemoteCheckAt = 0, statusRefreshing = false, localPollTimer = null, remotePollTimer = null, workspaceChangeTimer = null;
  const listeners = [];
  const listen = (element, event, action) => { element.addEventListener(event, action); listeners.push(() => element.removeEventListener(event, action)); };
  /** @template {keyof HTMLElementTagNameMap} T @param {T} tag */
  const node = (tag, className, text) => {
    const result = doc.createElement(tag);
    if (className) result.className = className;
    if (text !== undefined) result.textContent = text;
    return result;
  };
  const button = (id, text, action, className = 'mini-btn') => {
    const result = node('button', className, text); result.type = 'button'; result.id = id;
    result.addEventListener('click', action); return result;
  };
  const icon = (paths, className = 'ic') => {
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('class', className); svg.setAttribute('aria-hidden', 'true');
    for (const value of paths) { const child = doc.createElementNS('http://www.w3.org/2000/svg', 'path'); child.setAttribute('d', value); svg.append(child); }
    return svg;
  };
  const remote = { account: node('div', 'git-account-info'),
    search: node('input'), message: node('p', 'git-message'), list: node('div', 'git-remote-repository-list'),
    create: button('gitRemoteCreate', '新建仓库', createRepository), toolbar: node('div', 'git-account-row git-picker-toolbar') };
  remote.account.id = 'gitAccount'; remote.account.setAttribute('aria-label', 'GitHub 账号');
  remote.search.id = 'gitSearch'; remote.search.type = 'search'; remote.search.placeholder = '搜索仓库…'; remote.search.autocomplete = 'off'; remote.search.setAttribute('aria-label', '搜索 GitHub 仓库');
  remote.message.id = 'gitRemoteRepositoryMessage'; remote.message.classList.add('git-picker-status'); remote.message.setAttribute('role', 'status'); remote.message.setAttribute('aria-live', 'polite');
  remote.list.id = 'gitRemoteRepositoryList'; remote.list.setAttribute('aria-label', '远程 GitHub 仓库');
  const searchShell = node('div', 'git-picker-search-field');
  searchShell.append(icon(['M10.5 3a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15', 'm16 16 5 5']), remote.search);
  remote.toolbar.append(searchShell, remote.create);
  /**
   * @template {keyof RepositoryApi} M
   * @overload
   * @param {M} method
   * @param {Parameters<RepositoryApi[M]>[0]} [values]
   * @returns {Promise<Awaited<ReturnType<RepositoryApi[M]>>['data']>}
   */
  async function call(method, values) {
    if (typeof api[method] !== 'function') throw Error('当前版本不支持仓库管理');
    const reply = await api[method](values);
    if (!reply?.ok) throw Error(reply?.error || '操作失败，请重试');
    return reply.data;
  }
  function message(text = '', error = false) {
    remote.message.textContent = text; remote.message.title = text; remote.message.classList.toggle('error', error);
    remote.message.hidden = !text || !hasPickerData();
  }
  function controls() {
    remote.create.disabled = !account || authenticating || mutating;
    elements.create.disabled = authenticating || mutating;
    elements.browse.disabled = authenticating || mutating;
    if (elements.refresh) {
      elements.refresh.disabled = authenticating || mutating || statusRefreshing;
      elements.refresh.classList.toggle('is-spinning', statusRefreshing);
    }
    remote.list.setAttribute('aria-busy', String(loading));
    elements.list.setAttribute('aria-busy', String(localLoading));
  }
  function getLocalStatus(repo) {
    if (!repo) return null;
    return localStatuses.get(gitStatusKey(repo.account, repo.fullName)) || null;
  }
  function applyLocalStatusBadges() {
    if (!alive) return;
    /** @type {NodeListOf<HTMLElement>} */
    const rows = elements.list.querySelectorAll('[data-repository]');
    rows.forEach(row => {
      const badgeHost = row.querySelector('[data-git-badges]');
      if (!badgeHost) return;
      const summary = localStatuses.get(gitStatusKey(row.dataset.account, row.dataset.repository)) || null;
      renderGitStatusBadges(badgeHost, summary);
    });
  }
  function rememberStatus(state, repo) {
    const summary = normalizeGitStatusSummary(state, repo);
    if (!summary || summary.localPath !== repo.localPath) return;
    const key = gitStatusKey(repo.account, repo.fullName);
    const entry = localStatuses.get(key);
    const previous = entry?.folderId === repo.folderId && entry?.localPath === repo.localPath ? entry.snapshot : null;
    const sameBranch = previous && previous.branch === summary.branch && previous.ahead === summary.ahead;
    const files = state.files ?? (sameBranch && previous.files.length === summary.filesCount ? previous.files : null);
    const snapshot = summary.hasRepository && !summary.error && files && files.length === summary.filesCount
      ? { ...summary, files, pendingFiles: state.pendingFiles ?? (sameBranch ? previous.pendingFiles : undefined),
          canPush: state.canPush ?? (repo.archived ? false : repo.canPush), remoteMatches: state.remoteMatches }
      : null;
    const first = snapshot?.pendingFiles?.[0] || snapshot?.files[0]?.path;
    if (!first || !sameBranch || first !== firstDiffs.get(key)?.path ||
        previous.files[0]?.status !== snapshot.files[0]?.status) firstDiffs.delete(key);
    localStatuses.set(key, { ...summary, folderId: repo.folderId, snapshot });
  }
  function recordLocalStatus(state, fallback = {}, keepPreview = false) {
    const summary = normalizeGitStatusSummary(state, fallback);
    if (!summary?.fullName) return;
    const key = gitStatusKey(summary.account, summary.fullName);
    if (!keepPreview) firstDiffs.delete(key);
    const repo = localRepositories.find(item => gitStatusKey(item.account, item.fullName) === key);
    if (repo) rememberStatus(state, repo);
    applyLocalStatusBadges();
  }
  const isPaneActive = () => pane.classList.contains('active') && !doc.hidden;
  async function syncLocalStatuses({ refreshRemote = false, forceRemote = false, manual = false } = {}) {
    if (!alive || typeof api.gitLocalStatuses !== 'function' || !localRepositories.length) return;
    if (refreshRemote && !forceRemote && Date.now() - lastRemoteCheckAt < REMOTE_STATUS_POLL_MS) return;
    if (refreshRemote) lastRemoteCheckAt = Date.now();
    if (manual) { statusRefreshing = true; controls(); }
    try {
      const before = new Map(localStatuses);
      const data = await call('gitLocalStatuses', { refreshRemote });
      if (!alive || !data?.statuses) return;
      for (const repo of localRepositories) {
        const key = gitStatusKey(repo.account, repo.fullName), summary = data.statuses[key];
        // A slow poll may finish after an explicit refresh, push or re-clone.
        if (!summary || (summary.folderId && summary.folderId !== repo.folderId) || before.get(key) !== localStatuses.get(key)) continue;
        rememberStatus(summary, repo);
      }
      applyLocalStatusBadges();
      if (manual) { elements.message.textContent = ''; elements.message.classList.remove('error'); }
    } catch (error) {
      if (alive && manual) { elements.message.textContent = error.message; elements.message.classList.add('error'); }
    } finally {
      if (alive && manual) { statusRefreshing = false; controls(); }
    }
  }
  function ensurePolling() {
    if (!localPollTimer) {
      localPollTimer = setInterval(() => {
        if (alive && isPaneActive() && !mutating && localRepositories.length) void syncLocalStatuses({ refreshRemote: false });
      }, LOCAL_STATUS_POLL_MS);
    }
    if (!remotePollTimer) {
      remotePollTimer = setInterval(() => {
        if (alive && isPaneActive() && !mutating && localRepositories.length) void syncLocalStatuses({ refreshRemote: true });
      }, REMOTE_STATUS_POLL_MS);
    }
  }
  function notifyWorkspaceChanged({ includeRemote = false } = {}) {
    if (!alive || !localRepositories.length) return;
    clearTimeout(workspaceChangeTimer);
    workspaceChangeTimer = setTimeout(() => {
      workspaceChangeTimer = null;
      if (!alive || doc.hidden || mutating || !localRepositories.length) return;
      void syncLocalStatuses({ refreshRemote: false });
      if (includeRemote && isPaneActive()) void syncLocalStatuses({ refreshRemote: true });
    }, 800);
  }
  async function refreshSingleRepository(repo) {
    if (!repo || mutating) return;
    elements.message.textContent = ''; elements.message.classList.remove('error');
    try {
      const result = await call('gitRepositoryRefreshStatus', { account: repo.account || account, fullName: repo.fullName });
      if (!alive) return;
      recordLocalStatus(result, repo);
    } catch (error) {
      if (alive) { elements.message.textContent = error.message; elements.message.classList.add('error'); }
    }
  }
  async function openFolderSilent(repo) {
    if (!repo || mutating) return;
    try { await call('gitRepositoryOpenFolder', { account: repo.account || account, fullName: repo.fullName }); }
    catch (error) { if (alive) { elements.message.textContent = error.message; elements.message.classList.add('error'); } }
  }
  /** @param {LocalRepository} repo */
  function confirmRemoval(repo) {
    if (mutating || dialog.open || !onRemoveLocal) return;
    const { account, fullName, localPath, folderId } = repo;
    const request = ++dialogSeq;
    view = dialog.dataset.view = 'remove';
    back.hidden = true;
    title.textContent = '移除本地仓库？';
    const details = summary([['仓库', fullName], ['本地目录', localPath]]);
    const note = node('p', 'git-remove-note', '整个文件夹将移到回收站，包括未提交的文件和未推送的提交。GitHub 上的仓库不受影响。');
    const actions = node('div', 'git-repo-actions');
    const cancel = button('gitRemoveCancel', '取消', closeDialog);
    const confirm = button('gitRemoveConfirm', '移到回收站', async () => {
      if (mutating || request !== dialogSeq) return;
      operationControls(true); dialogMessage(); confirm.textContent = '正在移除…';
      try {
        await onRemoveLocal({ account, fullName, expectedPath: localPath, expectedId: folderId });
        if (!alive) return;
        localStatuses.delete(gitStatusKey(account, fullName));
        firstDiffs.delete(gitStatusKey(account, fullName));
        if (loadedAccount === account) {
          const row = repositories.find(item => item.fullName === fullName);
          if (row) { row.localPath = ''; renderRepositories(); }
        }
        await loadLocalRepositories();
      } catch (error) {
        dialogMessage(error.message, true);
        return;
      } finally {
        operationControls(false); confirm.textContent = '移到回收站';
      }
      closeDialog();
    }, 'mini-btn danger');
    actions.append(cancel, confirm);
    body.replaceChildren(details, note, actions);
    dialogMessage(); openDialog(); cancel.focus();
  }
  function renderAccounts() {
    remote.account.textContent = account || (loading ? '' : '未登录');
    remote.account.title = account ? `GitHub · ${account}` : remote.account.textContent;
    controls();
  }
  function resetPicker() {
    loadedAccount = '';
    repositories = [];
    remote.search.value = '';
    pickerScroll = 0;
    remote.list.replaceChildren();
  }
  function syncAccounts(names) {
    signedIn = new Set(names);
    if (loadedAccount && !signedIn.has(loadedAccount)) resetPicker();
    for (const [key, state] of localStatuses) {
      if (!signedIn.has(state.account)) firstDiffs.delete(key);
    }
  }
  function hasPickerData() {
    return !!account && loadedAccount === account;
  }
  function renderRepositories({ keepAnchor = false } = {}) {
    if (loading && !hasPickerData()) {
      if (remote.list.firstElementChild?.classList.contains('git-picker-placeholder')) return;
      const placeholder = node('div', 'git-picker-placeholder');
      placeholder.setAttribute('aria-hidden', 'true');
      for (const width of [24, 32, 18, 26, 22, 30, 20, 28]) {
        const row = node('div');
        row.style.setProperty('--name-width', width + '%');
        row.append(node('span'), node('span'), node('span'));
        placeholder.append(row);
      }
      remote.list.replaceChildren(placeholder);
      return;
    }
    const query = remote.search.value.trim().toLocaleLowerCase();
    const filtered = repositories.filter(repo => `${repo.fullName} ${repo.description || ''}`.toLocaleLowerCase().includes(query));
    const fragment = doc.createDocumentFragment();
    // GitHub orders results by recent activity. Keep the first visible repo in
    // place if rows were inserted or moved above it during a background read.
    const anchor = keepAnchor && pickerScroll > 0
      ? Array.from(remote.list.querySelectorAll('button')).find(item => item.offsetTop + item.offsetHeight > pickerScroll)
      : null;
    const offset = anchor ? pickerScroll - anchor.offsetTop : 0;
    const focused = remote.list.contains(doc.activeElement) ? doc.activeElement.closest('.git-repo-row')?.getAttribute('data-repository') : '';
    let nextFocus, nextAnchor;
    for (const repo of filtered) {
      const row = button('', '', () => void openRepository(repo), 'git-repo-row');
      row.removeAttribute('id'); row.dataset.repository = repo.fullName; row.title = repo.description ? `${repo.fullName}\n${repo.description}` : repo.fullName;
      const heading = node('span', 'git-repo-heading');
      heading.append(node('strong', 'git-repo-name', repo.name || repo.fullName.split('/').at(-1)), node('span', 'git-repo-visibility', repo.private ? '私有' : '公开'));
      const owner = repo.fullName.includes('/') ? repo.fullName.slice(0, repo.fullName.lastIndexOf('/')) : '';
      const content = node('span', 'git-repo-content'); content.append(heading);
      const secondary = node('span', 'git-repo-secondary');
      if (owner && owner.toLocaleLowerCase() !== account.toLocaleLowerCase()) secondary.append(node('span', 'git-repo-owner', owner));
      if (repo.description) secondary.append(node('span', 'git-repo-description', repo.description));
      if (secondary.childNodes.length) content.append(secondary);
      const trailing = node('span', 'git-repo-trailing');
      if (repo.localPath) trailing.append(node('span', 'git-repo-local', '已克隆'));
      else trailing.append(icon(['m9 5 7 7-7 7'], 'ic git-repo-arrow'));
      row.append(icon(['M5 3h13a1 1 0 0 1 1 1v16H7a3 3 0 0 1-3-3V5a2 2 0 0 1 1-2', 'M4 17a3 3 0 0 1 3-3h12M8 3v11'], 'ic git-repo-icon'), content, trailing);
      if (focused === repo.fullName) nextFocus = row;
      if (anchor?.dataset.repository === repo.fullName) nextAnchor = row;
      fragment.append(row);
    }
    if (!filtered.length) {
      const empty = !account ? '请在设置的环境配置中登录 GitHub' : query ? '没有匹配的仓库' : '暂无可访问的仓库';
      fragment.append(node('p', 'git-repo-empty', !hasPickerData() && remote.message.textContent ? remote.message.textContent : empty));
    }
    remote.list.replaceChildren(fragment);
    if (view === 'picker' && dialog.open) {
      if (nextAnchor) pickerScroll = nextAnchor.offsetTop + offset;
      remote.list.scrollTop = pickerScroll;
      if (focused) (nextFocus || remote.search).focus({ preventScroll: true });
    }
  }
  function updateProjects() {
    if (!alive) return;
    if (renderLocalProjects) {
      const failed = error => { if (alive) { elements.message.textContent = error.message; elements.message.classList.add('error'); } };
      try {
        const result = renderLocalProjects(elements.list, localRepositories, repo => void openRepository(repo, { from: 'local' }), {
          getStatus: getLocalStatus,
          onRefresh: repo => void refreshSingleRepository(repo),
          onOpenFolder: repo => void openFolderSilent(repo),
          onRemove: onRemoveLocal && confirmRemoval,
        });
        Promise.resolve(result).catch(failed);
      } catch (error) { failed(error); }
      return;
    }
    elements.list.replaceChildren();
    for (const repo of localRepositories) {
      const row = node('div', 'git-local-row'); row.dataset.repository = repo.fullName; row.dataset.account = repo.account || '';
      const open = button('', repo.name || repo.fullName, async () => {
        try { await onOpenProject?.(repo.localPath); }
        catch (error) { elements.message.textContent = error.message; elements.message.classList.add('error'); }
      }, 'git-local-open'); open.textContent = repo.displayName || repo.name || repo.fullName; open.removeAttribute('id'); open.title = repo.localPath;
      const badges = button('', '', event => { event.stopPropagation(); void openRepository(repo, { from: 'local' }); }, 'git-local-badges');
      badges.removeAttribute('id'); badges.dataset.gitBadges = ''; badges.hidden = true;
      renderGitStatusBadges(badges, getLocalStatus(repo));
      const manage = button('', '⋯', () => void openRepository(repo, { from: 'local' }), 'mini-btn'); manage.removeAttribute('id'); manage.setAttribute('aria-label', `管理 ${repo.fullName}`);
      row.append(open, badges, manage); elements.list.append(row);
    }
    if (!localRepositories.length && !localLoading) elements.list.append(node('p', 'git-repo-empty', '尚未克隆仓库'));
  }
  async function loadLocalRepositories() {
    const request = ++localSeq; localLoading = true; controls();
    try {
      const result = await call('gitLocalRepositories');
      if (!alive || request !== localSeq) return;
      localRepositories = result.repositories || [];
      const active = new Map(localRepositories.map(repo => [gitStatusKey(repo.account, repo.fullName), repo]));
      for (const [key, entry] of localStatuses) {
        const repo = active.get(key);
        if (!repo || repo.folderId !== entry.folderId || repo.localPath !== entry.localPath) {
          localStatuses.delete(key); firstDiffs.delete(key);
        }
      }
      elements.message.textContent = ''; elements.message.classList.remove('error');
    } catch (error) {
      if (alive && request === localSeq) { elements.message.textContent = error.message; elements.message.classList.add('error'); }
    } finally {
      if (alive && request === localSeq) { localLoading = false; controls(); updateProjects(); }
    }
  }
  async function loadRepositories({ force = false } = {}) {
    const request = ++listSeq, requestedAccount = account;
    if (loadedAccount && loadedAccount !== requestedAccount) resetPicker();
    loading = !!requestedAccount;
    message(); renderAccounts();
    if (!hasPickerData()) renderRepositories();
    if (!requestedAccount) return;
    try {
      const result = await call('gitRepositories', { account: requestedAccount, force });
      if (!alive || request !== listSeq || requestedAccount !== account || view !== 'picker') return;
      const rows = result.repositories || [];
      // The cached rows are already interactive. An unchanged response must
      // not replace their DOM, interrupt keyboard focus or reset scrolling.
      if (hasPickerData() && rows.length === repositories.length && rows.every((row, i) =>
        ['fullName', 'name', 'description', 'private', 'localPath', 'defaultBranch', 'canPush', 'archived']
          .every(field => row[field] === repositories[i][field]))) return;
      pickerScroll = remote.list.scrollTop;
      repositories = rows;
      loadedAccount = requestedAccount;
      renderRepositories({ keepAnchor: true });
    } catch (error) {
      if (!alive || request !== listSeq || view !== 'picker') return;
      if (/授权|登录|权限不足/.test(error.message)) resetPicker();
      message(error.message, true);
    } finally {
      if (alive && request === listSeq && view === 'picker') {
        loading = false; controls();
        if (!hasPickerData()) renderRepositories();
      }
    }
  }
  async function refreshState({ force = false } = {}) {
    if (authenticating || mutating) return;
    const request = ++authSeq;
    try {
      const result = await call('githubStatus');
      if (!alive || request !== authSeq || view !== 'picker') return;
      accounts = result.accounts || [];
      syncAccounts(accounts);
      account = accounts.includes(result.selectedAccount) ? result.selectedAccount : accounts.includes(account) ? account : accounts[0] || '';
      await loadRepositories({ force });
    } catch (error) {
      if (!alive || request !== authSeq || view !== 'picker') return;
      loading = false; resetPicker(); account = '';
      message(error.message, true); renderAccounts(); renderRepositories();
    }
  }
  function refreshRemote(options = {}) {
    const wantForce = !!options.force;
    if (refreshPending && (!wantForce || refreshPendingForce)) return refreshPending;
    refreshPendingForce = wantForce;
    const pending = refreshState(options).finally(() => {
      if (refreshPending === pending) { refreshPending = null; refreshPendingForce = false; }
    });
    refreshPending = pending;
    return pending;
  }
  const dialog = node('dialog', 'modal git-dialog'); dialog.id = 'gitRepositoryDialog'; dialog.hidden = true;
  const panel = node('section', 'modal-panel git-repository-panel');
  const header = node('header', 'modal-head');
  const title = node('h3'); title.id = 'gitRepoTitle';
  const close = button('gitRepoClose', '×', closeDialog, 'modal-x'); close.setAttribute('aria-label', '关闭仓库管理');
  const heading = node('div', 'git-dialog-heading');
  const back = button('gitRepoPickerBack', '', () => void openPicker({ refresh: false }), 'git-heading-back');
  back.append(icon(['m14 6-6 6 6 6']));
  back.title = '返回仓库列表'; back.setAttribute('aria-label', '返回仓库列表'); back.hidden = true;
  heading.append(back, title);
  header.append(heading, close);
  const body = node('div', 'git-dialog-body');
  const feedback = node('p', 'git-dialog-feedback'); feedback.id = 'gitRepoMessage'; feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite');
  panel.append(header, body, feedback); dialog.append(panel); dialog.setAttribute('aria-labelledby', title.id);
  doc.body.append(dialog);
  function openDialog() {
    if (dialog.open) return;
    if (modalMotion) modalMotion.open(dialog);
    else { dialog.hidden = false; dialog.classList.add('show'); dialog.showModal(); }
  }
  function closeDialog() {
    if (mutating) return;
    if (view === 'picker') pickerScroll = remote.list.scrollTop;
    body.removeAttribute('aria-busy');
    dialogSeq++; authSeq++; listSeq++; loading = false; view = 'closed'; selected = null; status = null;
    if (modalMotion) modalMotion.close(dialog);
    else { dialog.close(); dialog.hidden = true; dialog.classList.remove('show'); }
  }
  dialog.addEventListener('cancel', event => { event.preventDefault(); closeDialog(); });
  dialog.addEventListener('click', event => { if (event.target === dialog) closeDialog(); });
  function placeDialogFeedback() {
    const footer = body.querySelector('.git-commit-footer');
    if (footer) body.insertBefore(feedback, footer);
    else panel.append(feedback);
  }
  function dialogMessage(text = '', error = false) { feedback.textContent = text; feedback.classList.toggle('error', error); placeDialogFeedback(); }
  function renderPicker() {
    view = 'picker'; origin = 'picker'; selected = null; status = null;
    dialog.dataset.view = 'picker';
    back.hidden = true;
    title.textContent = '克隆 GitHub 仓库';
    heading.append(remote.account, remote.message);
    body.replaceChildren(remote.toolbar, remote.list);
    dialogMessage(); message(); renderAccounts();
    if (!hasPickerData() || !remote.list.childElementCount) renderRepositories();
  }
  async function openPicker({ create = false, refresh = true } = {}) {
    if (mutating || authenticating) return;
    body.removeAttribute('aria-busy');
    dialogSeq++; authSeq++; listSeq++; refreshPending = null; refreshPendingForce = false;
    if (create) {
      const request = dialogSeq;
      view = 'create-loading'; dialog.dataset.view = 'create';
      back.hidden = false;
      title.textContent = '新建 GitHub 仓库';
      body.replaceChildren(node('p', 'git-loading', '正在读取账号…')); dialogMessage();
      try {
        const result = await call('githubStatus');
        if (!alive || request !== dialogSeq || view !== 'create-loading') return;
        accounts = result.accounts || [];
        syncAccounts(accounts);
        account = accounts.includes(result.selectedAccount) ? result.selectedAccount : accounts[0] || '';
        renderAccounts();
        if (account) createRepository();
        else { body.replaceChildren(node('p', 'git-repo-empty', '请在设置的环境配置中登录 GitHub')); openDialog(); }
      } catch (error) {
        if (alive && request === dialogSeq) { body.replaceChildren(); dialogMessage(error.message, true); openDialog(); }
      }
      return;
    }
    // Local management may have temporarily selected a different repo owner.
    if (refresh) account = loadedAccount;
    if (loadedAccount && loadedAccount !== account) resetPicker();
    loading = refresh || !hasPickerData();
    renderPicker(); openDialog();
    remote.list.scrollTop = pickerScroll;
    if (refresh) await refreshRemote();
    else if (!hasPickerData()) await loadRepositories();
  }
  function summary(items) {
    const list = node('dl', 'git-repo-summary');
    for (const [label, value] of items) {
      list.append(node('dt', '', label), node('dd', '', value || '—'));
    }
    return list;
  }
  async function openFolder(repo) {
    if (!repo || mutating) return;
    operationControls(true);
    dialogMessage();
    try { await call('gitRepositoryOpenFolder', { account: repo.account || account, fullName: repo.fullName }); }
    catch (error) { dialogMessage(error.message, true); }
    finally { if (alive) operationControls(false); }
  }
  /** @returns {HTMLInputElement | null} */
  const commitInput = () => body.querySelector('#gitCommitMessage');
  function uploadPaths(checkedOnly = false) {
    /** @type {NodeListOf<HTMLInputElement>} */
    const inputs = body.querySelectorAll(checkedOnly ? '#gitUploadFiles input:checked' : '#gitUploadFiles input');
    return Array.from(inputs, input => input.value);
  }
  function captureUploadDraft() {
    if (!body.querySelector('#gitUploadFiles')) return null;
    return {
      paths: new Set(uploadPaths()),
      selected: new Set(uploadPaths(true)),
      message: commitInput()?.value || '',
    };
  }
  function renderManagement(draft = null, { opening = false, restore = null } = {}) {
    if (!selected || !status) return;
    view = 'manage';
    dialog.dataset.view = 'manage';
    back.hidden = origin !== 'picker';
    title.textContent = selected.fullName;
    const conflictCount = Number(status.conflicts) || (status.files || []).filter(file => /U|AA|DD/.test(file.status || '')).length;
    if (status.localPath) {
      const overview = node('div', 'git-overview');
      const meta = node('div', 'git-overview-meta');
      const localPath = node('span', 'git-overview-path', status.localPath); localPath.title = status.localPath;
      const syncInfo = node('span', 'git-sync-info');
      const aheadEl = node('span', status.ahead > 0 ? 'git-sync-num is-ahead' : 'git-sync-num', `待推送 ${status.ahead || 0}`);
      const behindEl = node('span', status.behind > 0 ? 'git-sync-num is-behind' : 'git-sync-num', `待同步 ${status.behind || 0}`);
      syncInfo.append(aheadEl, node('span', 'git-sync-sep', ' · '), behindEl);
      if (conflictCount > 0) syncInfo.append(node('span', 'git-sync-sep', ' · '), node('span', 'git-sync-num is-conflict', `冲突 ${conflictCount}`));
      const branchLabel = status.detached ? '分离 HEAD' : (status.branch || selected.defaultBranch || '—');
      meta.append(node('span', 'git-branch-badge', branchLabel), localPath, syncInfo);
      overview.append(meta);
      const warning = conflictCount > 0
        ? `当前有 ${conflictCount} 个文件存在合并冲突，请先解决冲突后再同步或推送`
        : status.detached
          ? '当前处于分离 HEAD 状态，请先切换到分支后再同步或推送'
          : status.remoteMatches === false
            ? '本地仓库的 origin 地址与当前 GitHub 仓库不一致，请检查远程配置'
            : status.dirty && status.behind > 0
              ? `远端已有 ${status.behind} 个待同步提交，且本地有未提交改动；请先提交或处理本地改动后再同步`
              : '';
      if (warning) overview.append(node('p', 'git-overview-warning', warning));
      body.replaceChildren(overview);
    } else {
      const rows = [
        ['账号', selected.account || account],
        ['本地', status.missingLocalPath ? `原目录已不存在（${status.missingLocalPath}）` : '尚未克隆'],
        ['分支', status.branch || selected.defaultBranch],
        ['同步', '尚未关联本地项目'],
      ];
      body.replaceChildren(summary(rows));
    }
    const actions = node('div', 'git-repo-actions');
    if (status.localPath) {
      actions.append(button('gitRepoOpen', '打开文件夹', () => void openFolder(selected)));
      const update = button('gitRepoUpdate', '同步', () => void updateRepository());
      update.disabled = !!status.dirty || conflictCount > 0 || !!status.detached;
      if (conflictCount > 0) update.title = '存在合并冲突，请先解决冲突后再同步';
      else if (status.detached) update.title = '分离 HEAD 状态无法直接同步';
      else if (status.dirty) update.title = '请先提交或处理本地改动';
      actions.append(update);
      const upload = button('gitRepoUpload', '推送', () => submitUpload(), 'mini-btn accent');
      upload.disabled = (status.canPush ?? selected.canPush) === false || !!status.detached;
      if (status.detached) upload.title = '分离 HEAD 状态无法推送';
      else if (upload.disabled) upload.title = '当前账号没有此仓库的写入权限';
      actions.append(upload);
    } else {
      const directory = node('input'); directory.id = 'gitCloneDirectory'; directory.type = 'text'; directory.value = status.cloneDirectory || ''; directory.spellcheck = false;
      directory.setAttribute('aria-label', '默认克隆目录');
      const directoryRow = node('div', 'git-clone-directory');
      const saveDirectory = async browse => {
        if (mutating) return;
        const requestedDirectory = directory.value, request = dialogSeq;
        if (browse) operationControls(true);
        dialogMessage();
        try {
          const saved = await call('gitCloneDirectory', { directory: requestedDirectory, browse });
          if (alive && request === dialogSeq && saved && directory.value === requestedDirectory) { directory.value = saved; status.cloneDirectory = saved; }
        } catch (error) { if (alive && request === dialogSeq && directory.value === requestedDirectory) dialogMessage(error.message, true); }
        finally { if (alive && browse) operationControls(false); }
      };
      directory.addEventListener('change', () => void saveDirectory(false));
      directoryRow.append(directory, button('gitCloneBrowse', '浏览…', () => void saveDirectory(true)));
      body.append(directoryRow);
      actions.append(button('gitRepoClone', '克隆', () => void runOperation('正在克隆…', () => call('gitRepositoryClone', { ...target(), parent: directory.value }), '克隆完成', true), 'mini-btn accent'));
    }
    actions.append(button('gitRepoRefresh', '刷新状态', () => void refreshRepositoryStatus()));
    body.append(actions);
    if (status.localPath) {
      const fileStatusByPath = new Map((status.files || []).map(file => [file.path, file.status || '']));
      const files = new Map((status.pendingFiles || []).map(path => [path, '待推送']));
      for (const file of status.files || []) {
        const code = file.status || '';
        const label = /U|AA|DD/.test(code) ? '冲突' : code.includes('?') ? '新增' : code.includes('D') ? '删除' : code.includes('R') ? '重命名' : code.includes('A') ? '新增' : '修改';
        files.set(file.path, label);
      }
      const list = node('div', 'git-pending-files'); list.id = 'gitPendingFiles';
      const headingEl = node('div', 'git-pending-heading', `待推送文件 · ${files.size}`);
      list.append(headingEl);
      const split = node('div', 'git-pending-split'), navigation = node('div', 'git-pending-list');
      navigation.id = 'gitUploadFiles';
      const fileColumn = node('section', 'git-file-column'), fileHeader = node('div', 'git-file-header');
      const uncommittedCount = (status.files || []).length;
      const canPush = (status.canPush ?? selected.canPush) !== false;
      let selectAll = null;
      if (uncommittedCount > 0 && canPush) {
        selectAll = node('input', 'git-select-all');
        selectAll.id = 'gitSelectAll';
        selectAll.type = 'checkbox';
        selectAll.title = '全选或取消全选待提交文件';
        selectAll.setAttribute('aria-label', '全选待提交文件');
        fileHeader.append(selectAll);
      }
      fileHeader.append(node('span', '', '文件'), node('span', 'git-file-header-status', '状态'));
      fileColumn.append(fileHeader, navigation);
      const detail = node('section', 'git-pending-detail'), detailTitle = node('div', 'git-pending-detail-title');
      const detailPath = node('span', 'git-detail-path');
      const previewLabel = node('span', 'git-detail-label', '改动预览');
      detailTitle.append(previewLabel, detailPath);
      const content = node('pre', 'git-pending-content', files.size ? '请选择文件查看改动' : '暂无内容');
      const showPreview = result => {
        content.replaceChildren();
        content.classList.remove('is-loading');
        const empty = !result.text;
        content.classList.toggle('is-empty', empty);
        if (empty) {
          content.append(icon(['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z', 'M14 2v6h6', 'M8 13h8M8 17h5']), node('span', '', '文件内容为空'));
          return;
        }
        const text = result.text;
        const lines = text.split('\n');
        for (const line of lines.slice(0, 4000)) {
          const kind = line.startsWith('@@') ? 'hunk' : line.startsWith('+') && !line.startsWith('+++') ? 'added' : line.startsWith('-') && !line.startsWith('---') ? 'removed' : '';
          content.append(node('span', `git-diff-line ${kind}`, line || ' '));
        }
        if (result.truncated || lines.length > 4000) content.append(node('span', 'git-diff-line', '… 内容过长，已截断'));
      };
      detail.append(detailTitle, content); split.append(fileColumn, detail); list.append(split);
      let previewSeq = 0;
      const previewCache = new Map(), pendingPreviews = new Map();
      let activePreview = '', firstPreview = null;
      const request = dialogSeq, repositoryTarget = target();
      const key = gitStatusKey(repositoryTarget.account, repositoryTarget.fullName);
      const folderId = localStatuses.get(key)?.folderId;
      const firstPath = files.keys().next().value;
      const savedDiff = opening && firstDiffs.get(key);
      const firstResult = savedDiff?.path === firstPath && savedDiff?.branch === status.branch &&
        savedDiff.localPath === status.localPath ? savedDiff.result : null;
      const branch = status.branch, cwd = status.localPath;
      const checkboxes = [];
      const syncSelectionMeta = () => {
        if (!uncommittedCount) return;
        const selectable = checkboxes.filter(box => !box.disabled);
        const checkedCount = selectable.filter(box => box.checked).length;
        headingEl.textContent = `待推送文件 · ${files.size}（已选 ${checkedCount}/${uncommittedCount}）`;
        if (selectAll) {
          selectAll.checked = selectable.length > 0 && checkedCount === selectable.length;
          selectAll.indeterminate = checkedCount > 0 && checkedCount < selectable.length;
        }
      };
      if (selectAll) {
        selectAll.addEventListener('change', () => {
          const targetChecked = selectAll.checked;
          for (const box of checkboxes) {
            if (!box.disabled && !/U|AA|DD/.test(fileStatusByPath.get(box.value) || '')) box.checked = targetChecked;
          }
          syncSelectionMeta();
        });
      }
      if (!files.size) {
        const empty = node('div', 'git-pending-empty');
        empty.append(icon(['M9 12l2 2 4-4', 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0']), node('span', '', status.ahead || (status.hasCommits && status.hasUpstream === false) ? '有本地提交待推送' : '暂无待推送文件'));
        list.replaceChildren(empty);
      }
      for (const [path, label] of files) {
        let checkbox;
        const loadPreview = async () => {
          if (activePreview === path) return;
          activePreview = path;
          const preview = ++previewSeq;
          navigation.querySelectorAll('button').forEach(item => item.setAttribute('aria-pressed', String(item === row)));
          detailPath.textContent = path; detailPath.title = path;
          content.classList.remove('is-empty', 'is-loading'); content.replaceChildren();
          content.scrollTop = 0; content.scrollLeft = 0;
          if (previewCache.has(path)) {
            content.removeAttribute('aria-busy'); previewLabel.textContent = '改动预览';
            showPreview(previewCache.get(path)); return;
          }
          const isCurrent = () => alive && request === dialogSeq && preview === previewSeq && list.isConnected;
          const previous = path === firstPath && firstResult;
          content.setAttribute('aria-busy', 'true');
          previewLabel.textContent = previous ? '改动预览 · 更新中' : '改动预览';
          if (previous) showPreview(previous);
          const loadingTimer = setTimeout(() => {
            if (!previous && isCurrent()) { content.classList.add('is-loading'); content.textContent = '正在读取…'; }
          }, 150);
          try {
            if (!pendingPreviews.has(path)) {
              const pending = call('gitFilePreview', { ...repositoryTarget, file: path }).then(result => {
                previewCache.set(path, result);
                if (previewCache.size > 20) previewCache.delete(previewCache.keys().next().value);
                if (path === firstPath && alive && request === dialogSeq && list.isConnected &&
                    folderId && localStatuses.get(key)?.folderId === folderId && localStatuses.get(key)?.localPath === cwd &&
                    (!signedIn || signedIn.has(repositoryTarget.account))) {
                  firstDiffs.delete(key);
                  firstDiffs.set(key, { path, branch, localPath: cwd, result });
                  if (firstDiffs.size > 8) firstDiffs.delete(firstDiffs.keys().next().value);
                }
                return result;
              }).finally(() => pendingPreviews.delete(path));
              pendingPreviews.set(path, pending);
            }
            const result = await pendingPreviews.get(path);
            if (isCurrent() && (!previous || previous.text !== result.text || previous.truncated !== result.truncated)) showPreview(result);
            if (isCurrent() && restore?.path === path) {
              content.scrollTop = restore.top; content.scrollLeft = restore.left;
            }
          } catch (error) {
            if (isCurrent()) {
              if (path === firstPath) firstDiffs.delete(key);
              activePreview = ''; content.classList.remove('is-loading', 'is-empty'); content.textContent = error.message;
            }
          } finally {
            clearTimeout(loadingTimer);
            if (isCurrent()) { content.removeAttribute('aria-busy'); previewLabel.textContent = '改动预览'; }
          }
        };
        const row = button('', '', () => {
          if (mutating) return;
          if (checkbox && !checkbox.disabled) { checkbox.checked = !checkbox.checked; checkbox.dispatchEvent(new Event('change', { bubbles: true })); }
          else void loadPreview();
        }, 'git-pending-row');
        if (!firstPreview || restore?.path === path) firstPreview = loadPreview;
        row.removeAttribute('id'); row.setAttribute('aria-pressed', 'false'); row.title = path;
        const badge = node('span', 'git-pending-status', label); badge.dataset.kind = label;
        row.append(icon(['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z', 'M14 2v6h6']), node('span', 'git-pending-path', path), badge);
        const entry = node('div', 'git-pending-entry');
        if (fileStatusByPath.has(path)) {
          const code = fileStatusByPath.get(path) || '';
          checkbox = node('input'); checkbox.type = 'checkbox'; checkbox.value = path; checkbox.setAttribute('aria-label', '推送 ' + path);
          checkbox.checked = !/U|AA|DD/.test(code) && (draft?.paths.has(path) ? draft.selected.has(path)
            : !restore?.edited && defaultSelectedFile(path, code));
          checkbox.disabled = !canPush || /U|AA|DD/.test(code);
          checkbox.addEventListener('change', () => { syncSelectionMeta(); void loadPreview(); });
          checkboxes.push(checkbox);
          entry.append(checkbox);
        }
        entry.append(row); navigation.append(entry);
      }
      syncSelectionMeta();
      body.append(list);
      if (restore) navigation.scrollTop = restore.listTop;
      void firstPreview?.();
      const footer = node('div', 'git-commit-footer');
      if (status.files?.length) {
        const label = node('label', 'git-field', '提交说明');
        const commit = restore?.input || node('input');
        commit.id = 'gitCommitMessage'; commit.type = 'text'; commit.placeholder = '说明这次修改，留空由 AI 自动填写';
        commit.maxLength = 500; commit.value = draft?.message || '';
        label.append(commit); footer.append(label);
      }
      /** @type {HTMLButtonElement} */
      const upload = body.querySelector('#gitRepoUpload');
      upload.disabled = !canPush || !!status.detached || (!status.files?.length && !status.ahead && !(status.hasCommits && status.hasUpstream === false));
      actions.append(upload); actions.classList.add('git-bottom-actions');
      footer.append(actions); body.append(footer); placeDialogFeedback();
      if (restore?.focused && restore.input?.isConnected) restore.input.focus({ preventScroll: true });
    }
    syncDialogControls();
  }
  async function updateRepository() {
    if (mutating) return;
    const request = dialogSeq;
    operationControls(true); dialogMessage();
    const update = body.querySelector('#gitRepoUpdate'); update.textContent = '同步中…';
    try {
      const result = await call('gitRepositoryUpdate', target());
      if (!alive || request !== dialogSeq) return;
      status = result.status; Object.assign(selected, result.repository || {});
      recordLocalStatus(status, selected);
      renderManagement();
      body.querySelector('#gitRepoUpdate').textContent = result.upToDate ? '已是最新' : '已同步';
      if (!result.upToDate) { await loadLocalRepositories(); await onChanged?.(status.localPath); }
    } catch (error) {
      if (alive && request === dialogSeq) { body.querySelector('#gitRepoUpdate').textContent = '重试同步'; dialogMessage(error.message, true); }
    } finally { if (alive) operationControls(false); }
  }
  async function refreshRepositoryStatus() {
    if (mutating) return;
    const request = dialogSeq;
    const uploadDraft = captureUploadDraft();
    operationControls(true); dialogMessage();
    const refresh = body.querySelector('#gitRepoRefresh'); refresh.textContent = '检查远端…';
    try {
      const result = await call('gitRepositoryRefreshStatus', target());
      if (!alive || request !== dialogSeq) return;
      status = result;
      recordLocalStatus(status, selected);
      renderManagement(uploadDraft);
      dialogMessage(
        status.remoteBranchMissing ? `远端尚无分支 ${status.branch || ''}，推送后将在云端创建`
          : status.behind ? `发现 ${status.behind} 个云端提交，尚未拉取`
            : '已检查远端，当前没有待同步提交',
      );
    } catch (error) {
      if (alive && request === dialogSeq) { body.querySelector('#gitRepoRefresh').textContent = '重试刷新'; dialogMessage(error.message, true); }
    } finally { if (alive) operationControls(false); }
  }
  const target = () => ({ account: selected.account || account, fullName: selected.fullName });
  function openingView(repo, key) {
    const entry = localStatuses.get(key);
    if (!repo.localPath || entry?.localPath !== repo.localPath || entry.folderId !== repo.folderId ||
        (signedIn && !signedIn.has(repo.account || account))) return null;
    return entry.snapshot;
  }
  function renderKnownDetails(repo, key) {
    const entry = localStatuses.get(key);
    const branch = entry?.branch || repo.defaultBranch;
    const rows = [['账号', repo.account || account], [entry?.branch ? '分支' : '默认分支', branch]];
    if (repo.localPath) rows.push(['本地目录', repo.localPath]);
    if (entry?.filesCount) rows.push(['待提交', `${entry.filesCount} 个文件`]);
    if (repo.description) rows.push(['说明', repo.description]);
    body.replaceChildren(summary(rows));
  }
  async function openRepository(repo, { from = view === 'picker' ? 'picker' : origin, retry = null } = {}) {
    if (mutating || authenticating) return;
    if (view === 'picker') pickerScroll = remote.list.scrollTop;
    if (repo.account) account = repo.account;
    const request = ++dialogSeq, requestedAccount = repo.account || account;
    origin = from; view = 'manage'; listSeq++; loading = false;
    back.hidden = origin !== 'picker';
    dialog.dataset.view = 'manage';
    const key = gitStatusKey(requestedAccount, repo.fullName);
    const initial = retry ? null : openingView(repo, key);
    selected = repo; status = initial; title.textContent = repo.fullName;
    const read = call('gitRepositoryStatus', { account: requestedAccount, fullName: repo.fullName });
    let edited = false;
    const markEdited = () => { edited = true; };
    const locked = [];
    if (initial) {
      renderManagement(null, { opening: true });
      // A snapshot is usable for review, but never authorizes a mutation.
      for (const id of ['gitRepoUpload', 'gitRepoUpdate', 'gitRepoRefresh', 'gitRepoOpen']) {
        const control = getButton(id);
        if (control && !control.disabled) { control.disabled = true; locked.push(control); }
      }
      body.addEventListener('input', markEdited);
      body.addEventListener('change', markEdited);
    } else {
      renderKnownDetails(repo, key);
    }
    body.setAttribute('aria-busy', 'true');
    dialogMessage(); openDialog();
    try {
      const result = await read;
      if (!alive || request !== dialogSeq || requestedAccount !== account) return;
      status = result;
      if (status.localPath) recordLocalStatus(status, repo, true);
      else { localStatuses.delete(key); firstDiffs.delete(key); }
      if (retry && retry.localPath === result.localPath && retry.branch === result.branch) {
        renderManagement(retry.draft);
      } else if (sameReview(initial, result)) {
        locked.forEach(control => { control.disabled = false; });
      } else if (initial && initial.localPath === result.localPath && initial.branch === result.branch) {
        const input = commitInput(), content = body.querySelector('.git-pending-content');
        const restore = { input, focused: input === doc.activeElement, edited,
          listTop: body.querySelector('#gitUploadFiles')?.scrollTop || 0,
          path: body.querySelector('.git-detail-path')?.textContent, top: content?.scrollTop || 0, left: content?.scrollLeft || 0 };
        renderManagement(captureUploadDraft(), { restore });
      } else renderManagement();
    } catch (error) {
      if (!alive || request !== dialogSeq) return;
      firstDiffs.delete(key);
      localStatuses.delete(key);
      const saved = initial && edited ? { localPath: initial.localPath, branch: initial.branch, draft: captureUploadDraft() } : retry;
      const actions = node('div', 'git-repo-actions');
      actions.append(button('gitRepoRetry', '重试', () => void openRepository(repo, { retry: saved })), button('gitRepoAuth', '登录或切换账号', () => void openPicker()));
      if (repo.localPath) actions.append(button('gitRepoOpen', '打开文件夹', () => void openFolder(repo)));
      body.replaceChildren(actions);
      dialogMessage(error.message, true);
    } finally {
      body.removeEventListener('input', markEdited);
      body.removeEventListener('change', markEdited);
      if (request === dialogSeq) body.removeAttribute('aria-busy');
    }
  }
  function syncDialogControls() {
    /** @type {NodeListOf<HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>} */
    const fields = panel.querySelectorAll('button, input, textarea, select');
    fields.forEach(element => {
      if (mutating) {
        if (element.dataset.gitWasDisabled === undefined) element.dataset.gitWasDisabled = String(element.disabled);
        element.disabled = true;
      }
      else if (element.dataset.gitWasDisabled !== undefined) { element.disabled = element.dataset.gitWasDisabled === 'true'; delete element.dataset.gitWasDisabled; }
    });
    dialog.setAttribute('aria-busy', String(mutating));
  }
  function operationControls(busy) {
    mutating = busy; controls(); syncDialogControls();
  }
  async function runOperation(text, action, success, openCloned = false, progressButton = '') {
    if (mutating) return;
    const request = dialogSeq, repo = selected;
    const uploadDraft = captureUploadDraft();
    const reviewingUpload = !!uploadDraft;
    const progress = label => {
      if (!alive || request !== dialogSeq || !progressButton) return;
      const control = body.querySelector('#' + progressButton);
      if (control) { control.textContent = label; control.classList.add('is-loading'); control.setAttribute('aria-busy', 'true'); }
    };
    let closeAfter = false;
    operationControls(true); dialogMessage(progressButton ? '' : text); progress(text);
    try {
      const result = await action(progress);
      if (!alive || request !== dialogSeq) return;
      if (!result || result.cancelled || result.canceled) { dialogMessage(); return; }
      const repository = result.repository || repo;
      if (repository && repo) Object.assign(repo, repository);
      status = result.status || await call('gitRepositoryStatus', target());
      if (openCloned) await loadLocalRepositories();
      if (status.localPath) recordLocalStatus(status, repository || repo);
      renderManagement(); dialogMessage(progressButton ? '' : success); progress('正在刷新…'); renderRepositories();
      if (!openCloned) await loadLocalRepositories();
      try { await onChanged?.(status.localPath); }
      catch (error) { dialogMessage(`${success}，刷新文件列表失败：${error.message}`, true); }
      if (openCloned) {
        const cwd = result.cwd || status.localPath;
        if (cwd) {
          try { await (onClone || onOpenProject)?.(cwd); closeAfter = true; }
          catch (error) { dialogMessage(`克隆完成，打开项目失败：${error.message}`, true); }
        }
      }
    } catch (error) {
      if (alive && request === dialogSeq) {
        // A rejected push may leave a valid local commit. Read it back so its explicit retry is available.
        if (reviewingUpload && selected) {
          uploadDraft.message = commitInput()?.value || uploadDraft.message;
          try {
            const refreshed = await call('gitRepositoryStatus', target());
            if (alive && request === dialogSeq) {
              status = refreshed;
              if (status.localPath) recordLocalStatus(status, selected);
              renderManagement(uploadDraft);
            }
          } catch { /* Keep the original operation error if status cannot be refreshed. */ }
        }
        dialogMessage(error.message, true);
      }
    }
    finally {
      if (alive) {
        if (progressButton) {
          const control = body.querySelector('#' + progressButton);
          if (control) { control.textContent = '推送'; control.classList.remove('is-loading'); control.removeAttribute('aria-busy'); }
        }
        operationControls(false); if (closeAfter) closeDialog();
      }
    }
  }
  function submitUpload() {
    if (mutating || !selected || !status) return;
    const files = uploadPaths(true);
    const commit = commitInput();
    let message = commit?.value.trim() || '';
    if (!files.length && !status.ahead && !(status.hasCommits && status.hasUpstream === false)) { dialogMessage('请选择要推送的文件', true); return; }
    const request = dialogSeq, repositoryTarget = target(), cwd = status.localPath;
    void runOperation(files.length && !message ? 'AI 分析中…' : '推送中…', async progress => {
      if (files.length && !message) {
        const generated = await call('gitCommitMessage', { ...repositoryTarget, files });
        if (!alive || request !== dialogSeq) return { cancelled: true };
        message = generated?.message?.trim() || '';
        if (!message || message.length > 500) throw Error('AI 未能生成有效的提交说明，请重试或手动填写');
        if (commit) commit.value = message;
      }
      progress('推送中…');
      return call('gitRepositoryUpload', { ...repositoryTarget, cwd, files, message });
    }, '推送完成', false, 'gitRepoUpload');
  }
  function createRepository() {
    if (!account || mutating) return;
    if (view === 'picker') pickerScroll = remote.list.scrollTop;
    if (loadedAccount !== account) resetPicker();
    const request = ++dialogSeq, requestedAccount = account;
    view = 'create'; origin = 'picker';
    dialog.dataset.view = 'create';
    back.hidden = false;
    selected = null; status = null; title.textContent = '新建 GitHub 仓库'; body.replaceChildren(); dialogMessage();
    body.append(summary([['账号', account]]));
    const nameLabel = node('label', 'git-field', '仓库名称');
    const name = node('input'); name.type = 'text'; name.id = 'gitRepoName'; name.placeholder = 'my-project'; name.maxLength = 100; name.autocomplete = 'off'; nameLabel.append(name);
    const descriptionLabel = node('label', 'git-field', '描述（可选）');
    const description = node('input'); description.type = 'text'; description.id = 'gitRepoDescription'; description.maxLength = 350; descriptionLabel.append(description);
    const privateLabel = node('label', 'git-private-label');
    const privateInput = node('input'); privateInput.type = 'checkbox'; privateInput.id = 'gitRepoPrivate'; privateInput.checked = true;
    privateLabel.append(privateInput, node('span', '', '私有仓库'));
    const actions = node('div', 'git-repo-actions');
    const submit = button('gitCreateSubmit', '创建仓库', async () => {
      if (mutating || !name.value.trim()) return;
      operationControls(true); dialogMessage('正在创建仓库…');
      try {
        const result = await call('gitRepositoryCreate', { account: requestedAccount, name: name.value.trim(), private: privateInput.checked, description: description.value.trim() });
        if (!alive || request !== dialogSeq || account !== requestedAccount) return;
        const repo = result.repository || ('fullName' in result ? result : null);
        if (!repo?.fullName) throw Error('未返回仓库信息，请刷新仓库列表');
        repositories.unshift(repo); renderRepositories();
        selected = repo; status = result.status || await call('gitRepositoryStatus', { account: requestedAccount, fullName: repo.fullName });
        renderManagement(); dialogMessage('仓库已创建');
      } catch (error) { if (alive && request === dialogSeq) dialogMessage(error.message, true); }
      finally { if (alive) operationControls(false); }
    }, 'mini-btn accent');
    submit.disabled = true;
    name.addEventListener('input', () => { submit.disabled = !name.value.trim(); });
    actions.append(submit); body.append(nameLabel, descriptionLabel, privateLabel, actions); openDialog(); name.focus();
  }
  listen(remote.search, 'input', () => { pickerScroll = 0; renderRepositories(); });
  listen(doc, 'halo:github-accounts', event => syncAccounts(event.detail));
  listen(elements.browse, 'click', () => void openPicker());
  listen(elements.create, 'click', () => void openPicker({ create: true }));
  if (elements.refresh) {
    listen(elements.refresh, 'click', () => {
      void loadLocalRepositories().then(() => syncLocalStatuses({ refreshRemote: true, forceRemote: true, manual: true }));
    });
  }
  const tab = root.querySelector('.nav-item[data-tab="git"]');
  if (tab) listen(tab, 'click', () => void activate());
  if (win) {
    listen(win, 'focus', () => { if (isPaneActive()) notifyWorkspaceChanged({ includeRemote: true }); });
  }
  listen(doc, 'visibilitychange', () => { if (isPaneActive()) notifyWorkspaceChanged({ includeRemote: true }); });
  renderAccounts(); updateProjects();
  async function refresh({ refreshRemote = false } = {}) {
    await loadLocalRepositories();
    void syncLocalStatuses({ refreshRemote });
  }
  async function activate() {
    ensurePolling();
    await loadLocalRepositories();
    if (!alive || !localRepositories.length) return;
    await syncLocalStatuses({ refreshRemote: false });
    void syncLocalStatuses({ refreshRemote: true });
  }
  return {
    activate, refresh, loadLocal: loadLocalRepositories, updateProjects, notifyWorkspaceChanged,
    destroy() {
      alive = false; authSeq++; listSeq++; localSeq++; dialogSeq++;
      clearInterval(localPollTimer); clearInterval(remotePollTimer); clearTimeout(workspaceChangeTimer);
      localPollTimer = null; remotePollTimer = null; workspaceChangeTimer = null;
      listeners.forEach(remove => remove()); dialog.remove();
    },
  };
}
