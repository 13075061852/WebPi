import { showLiveAvatar } from './live-avatar.mjs';

// The main process owns the ordering, selection and playback of each menu.
// A row number sent by the UI must refer to the exact menu that rendered it.
/** @param {Document} root @param {Pick<MediaApi, 'liveChoice'>} api */
export function createLiveChoiceDialog(root, api) {
  const byId = id => root.getElementById('liveChoice' + id);
  const dialog = /** @type {HTMLDialogElement} */ (byId('Dialog'));
  const heading = byId('Heading'), title = byId('Title'), filters = byId('Filters');
  const sequence = /** @type {HTMLButtonElement} */ (byId('Sequence'));
  const list = byId('List'), empty = byId('Empty'), error = byId('Error');
  const groups = ['all', 'female', 'male'];
  let current, latestId = -1, revision = 0;

  function report(message = '') {
    error.textContent = message;
    error.hidden = !message;
  }
  async function request(owner, action) {
    if (!owner || current !== owner) return;
    const stamp = ++revision;
    report();
    try {
      const result = await api.liveChoice({ callId: owner.callId, menuId: owner.menu.id, ...action });
      if (stamp !== revision) return;
      if (!result.ok) report(result.error);
      else if (!result.data) report('选择已失效');
    } catch {
      if (stamp === revision) report('操作失败，请重试');
    }
  }

  function card(owner, item, index) {
    const row = root.createElement('li');
    const number = root.createElement('span');
    number.className = 'live-choice-index';
    number.textContent = String(index).padStart(2, '0');
    const portrait = root.createElement('span');
    portrait.setAttribute('aria-hidden', 'true');
    let badge = number;
    if (showLiveAvatar(portrait, owner.menu.kind === 'voice' ? item.id : item.voiceId)) {
      badge = root.createElement('span');
      badge.className = 'live-choice-portrait';
      badge.append(portrait, number);
    }
    const info = root.createElement('div');
    const name = root.createElement('strong');
    name.textContent = item.name;
    if (item.id === owner.menu.current) {
      row.setAttribute('aria-current', 'true');
      const mark = root.createElement('span');
      mark.textContent = '当前';
      name.append(mark);
    }
    info.append(name);
    if (item.detail) {
      const detail = root.createElement('p');
      detail.textContent = item.detail;
      info.append(detail);
    }
    const listen = root.createElement('button'), choose = root.createElement('button');
    listen.type = choose.type = 'button';
    listen.className = 'live-choice-listen';
    choose.className = 'live-choice-apply';
    choose.textContent = '选用';
    choose.setAttribute('aria-label', '选用' + item.name);
    listen.addEventListener('click', () => request(owner, owner.playing === index ?
      { action: 'pause' } : { action: 'preview', index }));
    choose.addEventListener('click', () => request(owner, { action: 'choose', index }));
    row.append(badge, info, listen, choose);
    return { row, listen, index, name: item.name };
  }

  function playback(index, message = '') {
    current.playing = index;
    report(message);
    sequence.setAttribute('aria-pressed', String(index > 0));
    sequence.textContent = index ? '暂停试听' : '顺序试听';
    for (const item of current.rows) {
      const playing = item.index === index;
      item.row.toggleAttribute('data-playing', playing);
      item.listen.setAttribute('aria-pressed', String(playing));
      item.listen.textContent = playing ? '暂停' : '试听';
      item.listen.setAttribute('aria-label', (playing ? '暂停试听' : '试听') + item.name);
      if (playing) item.row.scrollIntoView({ block: 'nearest' });
    }
  }

  function hide() {
    revision++;
    current = null;
    if (dialog.open) dialog.close();
    list.replaceChildren();
    report();
  }

  /** @param {LiveEvent} event */
  function update(event) {
    if (event.type === 'choice-play') {
      if (!current || event.callId !== current.callId || event.menuId !== current.menu.id ||
          !Number.isInteger(event.index) || event.index < 0 || event.index > current.rows.length) return;
      revision++;
      playback(event.index, event.error);
      return;
    }
    const menu = event.menu;
    if (!menu) return hide();
    if (menu.id <= latestId) return;
    latestId = menu.id;
    revision++;
    const owner = current = { callId: event.callId, menu, rows: [], playing: 0 };
    const voice = menu.kind === 'voice';
    dialog.setAttribute('data-kind', menu.kind);
    title.textContent = voice ? '选择音色' : '选择语言';
    if (dialog.open && (list.contains(root.activeElement) || (!voice && filters.contains(root.activeElement)))) {
      heading.focus({ preventScroll: true });
    }
    filters.hidden = !voice;
    for (const code of groups) byId('-' + code).setAttribute('aria-pressed', String(menu.filter === code));
    owner.rows = menu.items.map((item, i) => card(owner, item, i + 1));
    list.replaceChildren(...owner.rows.map(item => item.row));
    list.scrollTop = 0;
    empty.hidden = !!owner.rows.length;
    empty.textContent = voice ? '暂无可选音色' : '暂无可选语言';
    sequence.disabled = !owner.rows.length;
    playback(0);
    if (!dialog.open) dialog.showModal();
  }

  for (const filter of groups) byId('-' + filter).addEventListener('click', () => {
    if (current?.menu.kind === 'voice' && current.menu.filter !== filter) {
      void request(current, { action: 'filter', filter });
    }
  });
  sequence.addEventListener('click', () => request(current, { action: current?.playing ? 'pause' : 'play' }));
  const dismiss = () => request(current, { action: 'dismiss' });
  byId('Close').addEventListener('click', dismiss);
  dialog.addEventListener('cancel', event => { event.preventDefault(); void dismiss(); });
  // Escape must never reach the workspace shortcut that stops a running task.
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    event.preventDefault();
    if (!event.repeat && !event.isComposing) void dismiss();
  });

  return { update, reset() { hide(); latestId = -1; } };
}
