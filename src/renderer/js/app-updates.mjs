// The updater supplies plain text. Only create local elements, even if the
// release contains markup. Keep follow-up paragraphs outside the numbered list.
/** @param {HTMLElement} notes @param {string} text */
function renderUpdateNotes(notes, text) {
  const doc = notes.ownerDocument;
  notes.replaceChildren();
  let list;
  for (const line of text.split(/\r?\n/)) {
    const bullet = /^\s*(?:[-*+•]|(\d{1,4})[.)、])\s+(.+)$/.exec(line);
    if (!bullet) {
      if (!line.trim()) continue;
      list = null;
      const paragraph = doc.createElement('p');
      paragraph.textContent = line;
      notes.append(paragraph);
      continue;
    }
    if (!list) {
      list = doc.createElement('ol');
      notes.append(list);
    }
    const item = doc.createElement('li');
    if (bullet[1]) item.value = Number(bullet[1]);
    const body = bullet[2];
    const lead = /^[^。！？：]{2,32}[。！？：](?=\s*\S)/.exec(body)?.[0];
    if (lead) {
      const title = doc.createElement('strong');
      title.textContent = lead;
      item.append(title, body.slice(lead.length));
    } else item.textContent = body;
    list.append(item);
  }
}

/**
 * @param {{ api?: ShellApi, root?: Document | HTMLElement,
 *   notify?: (message: string, kind: 'ok' | 'err') => void }} [options]
 */
export function initAppUpdates({ api = window.halo, root = document, notify = () => {} } = {}) {
  /** @type {HTMLButtonElement} */
  const button = root.querySelector('#appUpdateButton');
  /** @type {HTMLDialogElement} */
  const dialog = root.querySelector('#appUpdateDialog');
  /** @type {HTMLButtonElement} */
  const dismiss = root.querySelector('#appUpdateDismiss');
  /** @type {HTMLButtonElement} */
  const later = root.querySelector('#appUpdateLater');
  /** @type {HTMLButtonElement} */
  const skip = root.querySelector('#appUpdateSkip');
  /** @type {HTMLButtonElement} */
  const install = root.querySelector('#appUpdateInstall');
  const version = root.querySelector('#appUpdateVersion');
  const current = root.querySelector('#appUpdateCurrentVersion');
  /** @type {HTMLElement} */
  const notes = root.querySelector('#appUpdateReleaseNotes');
  const error = root.querySelector('#appUpdateError');

  /** @type {AppUpdateState} */
  let state = { status: 'idle' };
  let promptedVersion = '';
  let renderedNotes = '';
  let pending = 0;
  let generation = 0;

  button.setAttribute('aria-live', 'polite');
  // Keep Escape, Tab and clicks inside this native dialog. The workspace has
  // its own Escape-to-abort shortcut, modal focus trap and sidebar dismissal.
  for (const name of ['keydown', 'focusin', 'pointerdown']) {
    dialog.addEventListener(name, event => event.stopPropagation());
  }
  dismiss.onclick = later.onclick = () => dialog.close();

  function showDetails() {
    if (state.status !== 'ready' || !state.version) return;
    const changed = promptedVersion !== state.version;
    promptedVersion = state.version;
    version.textContent = `v${state.version}`;
    current.textContent = state.currentVersion ? `v${state.currentVersion}` : '—';
    const text = state.releaseNotes?.trim() || '此版本暂未提供更新说明。';
    if (renderedNotes !== text) {
      renderUpdateNotes(notes, text);
      renderedNotes = text;
    }
    if (!dialog.open || changed) {
      error.textContent = '';
      if (!dialog.open) dialog.showModal();
      else dismiss.focus();
      // Chromium ignores scrollTop assignments while the dialog has no layout.
      notes.scrollTop = 0;
    }
  }

  function renderControls() {
    button.disabled = !!pending || ['checking', 'downloading', 'preparing', 'installing'].includes(state.status);
    button.setAttribute('aria-busy', String(button.disabled));
    later.disabled = !!pending;
    skip.disabled = install.disabled = !!pending || state.status !== 'ready' || !state.version;
  }

  /** @param {string} message */
  function report(message) {
    if (dialog.open) error.textContent = message;
    else notify(message, 'err');
  }

  /** @param {AppUpdateState} next @param {number} [requestedAt] */
  function render(next, requestedAt = generation) {
    // Events and invoke replies can cross. Prefer the main process revision.
    // Without one, a reply is valid only until another action or event arrives.
    if (state.revision != null && next.revision != null
      ? next.revision <= state.revision : requestedAt !== generation) return;
    const previous = state;
    state = next;
    generation++;
    // Late release notes can refresh a ready snapshot during a decision.
    // Keep the same action locked until its reply or a real transition.
    if (previous.status !== state.status || previous.version !== state.version) pending = 0;
    button.hidden = false;
    button.dataset.updateStatus = state.status;
    button.classList.toggle('update-attention', !!state.version && state.status !== 'skipped');
    button.setAttribute('aria-haspopup', state.status === 'ready' ? 'dialog' : 'false');
    button.textContent = ({
      idle: '检查更新', checking: '检查中…', current: '已是最新', development: '检查更新',
      available: '后台下载', downloading: `下载 ${state.percent}%`, ready: '查看更新', skipped: '检查更新',
      preparing: '检查任务…', waiting: '取消等待', installing: '正在更新…', error: '重试更新',
    })[state.status];
    button.title = state.error ? `更新失败：${state.error}`
      : state.status === 'downloading' ? `正在下载 v${state.version} · ${state.percent}% · 不会自动安装`
      : state.status === 'ready' ? `v${state.version} 已下载 · 查看更新说明并选择是否安装`
      : state.status === 'skipped' ? `已跳过${state.version ? ' v' + state.version : '此版本'} · 点击重新检查更新`
      : state.status === 'waiting' ? `v${state.version} 已下载，等待 ${state.tasks?.length || 0} 个任务结束后更新 · 点击取消等待`
      : state.status === 'error' ? '更新失败：请检查网络后重试'
      : state.status === 'preparing' ? '正在检查运行中的任务'
      : state.status === 'installing' ? '正在准备重启并安装更新'
      : state.status === 'available' ? `发现新版本 v${state.version} · 点击下载`
      : state.status === 'development' ? '开发模式，请在安装版检查更新' : `当前版本 ${state.currentVersion || ''} · 检查更新`;
    renderControls();

    if (state.status === 'ready' && state.version) {
      if (dialog.open || promptedVersion !== state.version) showDetails();
    } else {
      // Also cover a renderer that first connects during an existing wait.
      if (['waiting', 'preparing', 'skipped'].includes(state.status) && state.version) promptedVersion = state.version;
      if (dialog.open) dialog.close();
    }
    if (state.error && state.error !== previous.error &&
        (state.status === 'ready' || ['installing', 'preparing'].includes(previous.status))) report(state.error);
  }

  /** @param {() => PanelReply<AppUpdateState | void>} action */
  async function request(action) {
    const requestedAt = ++generation;
    pending = requestedAt;
    error.textContent = '';
    renderControls();
    try {
      const result = await action();
      if (result?.ok === false) throw Error(result.error);
      if (result?.data) render(result.data, requestedAt);
    } catch (err) {
      if (pending === requestedAt) report(err instanceof Error ? err.message : String(err));
    } finally {
      if (pending === requestedAt) {
        pending = 0;
        renderControls();
      }
    }
  }

  /** @param {'skipAppUpdate' | 'installAppUpdate'} action */
  function decide(action) {
    const target = state.version;
    if (!dialog.open || pending || state.status !== 'ready' || !target || target !== promptedVersion) return;
    // Disabling the focused button would otherwise send Escape to the workspace.
    dismiss.focus({ preventScroll: true });
    return request(() => api[action](target));
  }
  skip.onclick = () => decide('skipAppUpdate');
  install.onclick = () => decide('installAppUpdate');
  button.onclick = () => {
    if (button.disabled) return;
    if (state.status === 'ready') return showDetails();
    if (state.status === 'waiting') return request(() => api.cancelAppUpdateInstall());
    if (state.status === 'available') return request(() => api.downloadAppUpdate());
    promptedVersion = '';
    return request(() => api.checkAppUpdate());
  };

  api.onAppUpdate(next => render(next));
  void api.appUpdateState().then(result => { if (result.ok) render(result.data, 0); }).catch(() => {});
}
