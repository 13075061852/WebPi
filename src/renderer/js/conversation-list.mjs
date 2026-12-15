// Only titles and metadata travel through this list. Keep the selected and
// running rows reachable even when the user hasn't expanded their page yet.
const PAGE_SIZE = 40;
const limits = new Map();
const menuLimits = new WeakMap();
/** @type {WeakMap<EventTarget, string>} */
const composing = new WeakMap();
const boundSearch = new WeakSet();
const rowSelector = 'button[data-conversation-file]:not(:disabled), button.conversation-more';

/** Mount on a newly rendered folder header, independently of folding and paging.
 * @param {HTMLElement} toggle
 * @param {Array<{running?: boolean}>} rows
 */
export function mountRunningIndicator(toggle, rows) {
  const count = rows.reduce((total, row) => total + (row.running ? 1 : 0), 0);
  if (!count) return;
  const indicator = document.createElement('i');
  indicator.className = 'folder-running';
  indicator.setAttribute('role', 'img');
  const description = count + ' 个对话正在运行';
  indicator.setAttribute('aria-label', description);
  toggle.title += ' · ' + description;
  const spinner = document.createElement('i');
  spinner.className = 'conversation-spinner';
  indicator.append(spinner);
  if (count > 1) indicator.append(String(count));
  toggle.append(indicator);
}

/** @param {KeyboardEvent} event */
export function editingComposition(event) {
  return event.isComposing || event.keyCode === 229 || composing.has(event.target);
}

/** @param {HTMLInputElement} input */
function captureComposition(input) {
  if (boundSearch.has(input)) return;
  boundSearch.add(input);
  input.addEventListener('compositionstart', () => composing.set(input, input.value));
  input.addEventListener('compositionend', () => {
    composing.delete(input);
    // Chromium can deliver its final input before compositionend.
    input.dispatchEvent(new Event('input'));
  });
}

/** @param {HTMLElement} list @returns {HTMLButtonElement[]} */
function buttons(list) {
  return Array.from(list.querySelectorAll(rowSelector));
}

export function navigationIndex(key, index, count, pageSize = 10) {
  if (!count) return -1;
  switch (key) {
    case 'Home': return 0;
    case 'End': return count - 1;
    case 'ArrowDown': return Math.min(index + 1, count - 1);
    case 'ArrowUp': return Math.max(index - 1, 0);
    case 'PageDown': return Math.min(index + pageSize, count - 1);
    case 'PageUp': return Math.max(index - pageSize, 0);
    default: return -1;
  }
}

export function conversationPage(rows, { query = '', limit = PAGE_SIZE, active = '' } = {}) {
  const term = query.trim().toLowerCase();
  const matches = term ? rows.filter(row => (row.name || '新会话').toLowerCase().includes(term)) : rows;
  const pathKey = file => String(file || '').replaceAll('\\', '/').toLowerCase();
  const key = pathKey(active);
  const visible = matches.filter((row, i) => i < limit || row.running || (key && pathKey(row.file) === key));
  return { visible, remaining: matches.length - visible.length };
}

/**
 * @template {{name?:string, file?:string, running?:boolean}} T
 * @param {HTMLElement} list
 * @param {T[]} rows
 * @param {{scope:string, active:string, render:(row:T)=>HTMLElement, search?:HTMLInputElement,
 *   roving?:boolean, status?:HTMLElement}} options
 */
export function mountConversationList(list, rows, { scope, active, render, search = null, roving = false, status = null }) {
  let limit = (search ? menuLimits.get(search) : limits.get(scope)) || PAGE_SIZE;
  const document = list.ownerDocument;
  const old = buttons(list);
  const focused = old.find(button => button === document.activeElement);
  const anchor = focused || old.find(button => button.tabIndex === 0);
  let query = search ? composing.get(search) ?? search.value : '';
  function setTabStop(button) {
    if (roving) for (const row of buttons(list)) row.tabIndex = row === button ? 0 : -1;
  }
  function move(button) {
    if (!button) return;
    setTabStop(button);
    button.focus({ preventScroll: true });
    button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  list.onkeydown = event => {
    if (event.defaultPrevented || editingComposition(event) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const rows = buttons(list);
    const index = rows.findIndex(button => button === event.target);
    if (index < 0) return;
    const height = Math.min(list.clientHeight, document.documentElement.clientHeight);
    const pageSize = Math.max(1, Math.floor(height / (rows[index].offsetHeight || 32)));
    const next = navigationIndex(event.key, index, rows.length, pageSize);
    if (next < 0) return;
    event.preventDefault();
    if (!index && event.key === 'ArrowUp' && search) search.focus();
    else move(rows[next]);
  };
  function draw() {
    const { visible, remaining } = conversationPage(rows, { limit, active, query });
    list.replaceChildren(...visible.map(render));
    if (status) status.textContent = query.trim() ? `匹配 ${visible.length + remaining} 条` : `${rows.length} 条`;
    if (!visible.length && rows.length) {
      const empty = document.createElement('div');
      empty.className = 'chat-session-empty';
      empty.textContent = '没有匹配的对话';
      list.append(empty);
    }
    if (roving) setTabStop(buttons(list)[0]);
    if (!remaining) return visible;
    const more = document.createElement('button');
    more.className = 'conversation-more';
    more.type = 'button';
    if (roving) more.tabIndex = -1;
    more.textContent = `加载更多对话（剩余 ${remaining} 条）`;
    more.addEventListener('click', () => {
      const previous = new Set(visible);
      const top = list.scrollTop;
      // A complete next page may already be visible because those rows are running.
      limit = Math.max(limit, visible.length) + PAGE_SIZE;
      if (search) menuLimits.set(search, limit);
      else limits.set(scope, limit);
      const first = draw().findIndex(row => !previous.has(row));
      list.scrollTop = top;
      const row = list.children[first];
      move(row?.matches('button') ? row : row?.querySelector('button[data-conversation-file]'));
    });
    list.append(more);
    return visible;
  }
  if (search) {
    captureComposition(search);
    search.oninput = event => {
      if (composing.has(search) || ('isComposing' in event && event.isComposing) || query === search.value) return;
      query = search.value;
      menuLimits.delete(search);
      limit = PAGE_SIZE;
      draw();
      list.scrollTop = 0;
    };
    search.onkeydown = event => {
      if (editingComposition(event)) { event.stopPropagation(); return; }
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const options = buttons(list);
      if (event.key === 'Enter') {
        event.preventDefault();
        if (!event.repeat) options[0]?.click();
      } else if (options.length && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault();
        move(event.key === 'ArrowDown' ? options[0] : options.at(-1));
      }
    };
  }
  draw();
  const options = buttons(list);
  const restored = anchor && options.find(button => button.dataset.conversationFile === anchor.dataset.conversationFile);
  if (focused) move(restored || options[Math.min(old.indexOf(focused), options.length - 1)] || search);
  else if (roving) setTabStop(restored || options.find(button => button.hasAttribute('aria-current')) || options[0]);
}
