import { historyQuestion, historyAnswer } from '../../../shared/message-files.mjs';

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const step = 13; // .history-tick
const markKey = 'halo.historyMarks.v1';
function readMarks() {
  try { return new Map(JSON.parse(localStorage.getItem(markKey) || '[]')); }
  catch { return new Map(); }
}

export function initHistoryRail(state, toast) {
  const messages = document.getElementById('messages');
  const rail = document.getElementById('historyRail');
  const card = document.getElementById('historyPreview');
  const question = card.querySelector('.history-question');
  const answer = card.querySelector('.history-answer');
  const position = card.querySelector('.history-position');
  const mark = card.querySelector('.history-mark');
  let session, generation = 0, request = 0, marks = new Set();
  let prefix = [], turns = [], mounted = [];
  const byOffset = new Map();
  let active = -1, peek = -1, start = 1, capacity = 0;
  let frame = 0, timer, target;
  const indexOf = button => Number(button.dataset.turn) - 1;
  const tick = i => /** @type {HTMLButtonElement} */ (rail.querySelector('[data-turn="' + (i + 1) + '"]'));
  const key = i => turns[i].timestamp ? 't' + turns[i].timestamp : 'n' + i;

  function dismiss() {
    clearTimeout(timer);
    card.hidden = true;
    peek = -1;
  }

  function clear() {
    generation++;
    request++;
    dismiss();
    cancelAnimationFrame(frame);
    frame = 0;
    active = -1;
    target = session = null;
    prefix = [];
    byOffset.clear();
    mounted = [];
    turns = [];
    rail.hidden = true;
    rail.replaceChildren();
    rail.dataset.count = '0';
    rail.removeAttribute('aria-busy');
  }

  // The lightweight index covers the unloaded prefix only. Link mounted
  // prompts to it by absolute message offset, then append the live tail.
  function refresh() {
    if (!session || session !== state.state?.sessionId) return reset(state.state?.sessionId, 0);
    turns = prefix.filter(row => row.question);
    for (const node of messages.querySelectorAll(':scope > .msg.user')) {
      if (!(node instanceof HTMLElement)) continue;
      const offset = Number(node.dataset.historyOffset);
      const row = byOffset.get(offset);
      if (row) row.node = node;
      else turns.push({ node, offset, timestamp: node.dataset.historyTime });
    }
    mounted = [];
    turns.forEach((row, i) => { if (row.node) mounted.push(i); });
    rail.dataset.count = String(turns.length);
    layout();
  }

  function reset(id, before) {
    clear();
    if (!id) return;
    session = id;
    const saved = readMarks().get(id);
    marks = new Set(Array.isArray(saved) ? saved : []);
    if (!before) return refresh();
    const ticket = generation;
    // Don't block the first paint or mount any messages to build the rail.
    window.halo.historyIndex(id, before).catch(() => null).then(reply => {
      if (ticket !== generation || id !== state.state?.sessionId) return;
      if (reply?.ok) {
        prefix = reply.data;
        for (const row of prefix) byOffset.set(row.offset, row);
        state.historyPager?.setIndex(prefix);
      } else toast('暂时只能定位已加载的问答，可在顶部继续加载', 'err');
      refresh();
    });
  }

  function visibleTurn() {
    const bottom = messages.scrollHeight - messages.scrollTop - messages.clientHeight;
    if (bottom <= 2) return turns.length - 1;
    const y = messages.getBoundingClientRect().top + Math.min(80, messages.clientHeight * .25);
    let lo = 0, hi = mounted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (turns[mounted[mid]].node.getBoundingClientRect().top <= y) lo = mid + 1;
      else hi = mid;
    }
    return mounted[Math.max(0, lo - 1)];
  }

  // Keep first and last available. Reuse the same buttons as the window
  // moves, including during key repeat and wheel scrubbing.
  function draw() {
    const last = turns.length - 1;
    start = clamp(start, 1, turns.length - capacity + 1);
    while (rail.childElementCount > capacity) rail.lastElementChild.remove();
    for (let slot = 0; slot < capacity; slot++) {
      let button = /** @type {HTMLButtonElement} */ (rail.children[slot]);
      if (!button) {
        button = document.createElement('button');
        button.className = 'history-tick';
        button.type = 'button';
        button.setAttribute('aria-controls', 'messages');
        rail.appendChild(button);
      }
      const i = slot === 0 ? 0 : slot === capacity - 1 ? last : start + slot - 1;
      const marked = marks.has(key(i));
      button.dataset.turn = String(i + 1);
      button.tabIndex = i === (peek >= 0 ? peek : active) ? 0 : -1;
      button.toggleAttribute('data-marked', marked);
      if (i === active) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
      button.setAttribute('aria-label', '第 ' + (i + 1) + ' 轮' + (marked ? '，已添加书签' : ''));
    }
  }

  function sync(force = false) {
    frame = 0;
    if (rail.hidden || peek >= 0) return;
    const current = visibleTurn();
    if (!force && current === active) return;
    active = current;
    if (!tick(active)?.matches(':hover')) start = active - Math.floor((capacity - 2) / 2);
    draw();
  }

  function layout() {
    dismiss();
    const height = messages.clientHeight;
    rail.hidden = !mounted.length || turns.length < 2 || height < 64;
    if (rail.hidden) return;
    capacity = Math.min(turns.length, clamp(Math.floor(height * .48 / step), 4, 31));
    rail.style.top = messages.offsetTop + height / 2 + 'px';
    sync(true);
  }

  function show(i, focus = false) {
    if (rail.hidden || state.switchingSession || !turns[i]) return;
    clearTimeout(timer);
    if (i !== peek) {
      peek = i;
      if (!tick(i)) start = i - Math.floor((capacity - 2) / 2);
      draw();
    }
    const button = tick(i);
    if (focus && document.activeElement !== button) button.focus({ preventScroll: true });
    const row = turns[i], node = row.node;
    question.textContent = row.question || historyQuestion(node.querySelector('.bubble')?.textContent || '',
      !!node.querySelector('.imgs')) || (node.querySelector('.message-files') ? '[附件]' : '[消息]');
    const reply = node?.nextElementSibling;
    const text = reply?.matches('.turn') ? (reply === state.turn && state.assistantText ||
      reply.__texts?.at(-1) || [...reply.querySelectorAll(':scope > .md')].at(-1)?.textContent) : '';
    answer.textContent = row.answer || historyAnswer(text || '') ||
      (i === turns.length - 1 && state.streaming ? '正在输出…' : '暂无文字回复');
    position.textContent = '第 ' + (i + 1) + ' / ' + turns.length + ' 轮' + (capacity < turns.length ? ' · 滚轮浏览' : '');
    const marked = marks.has(key(i));
    mark.setAttribute('aria-pressed', String(marked));
    mark.setAttribute('aria-label', marked ? '移除书签' : '添加书签');
    card.hidden = false;
    const top = messages.offsetTop, height = messages.clientHeight;
    card.style.maxHeight = height - 8 + 'px';
    const center = rail.offsetTop - rail.offsetHeight / 2 + button.offsetTop + step / 2;
    card.style.top = clamp(center - card.offsetHeight / 2, top + 4, top + height - card.offsetHeight - 4) + 'px';
  }

  async function visit(i, pointerTick = null) {
    if (state.switchingSession || !turns[i]) return;
    const ticket = ++request, row = turns[i];
    // Loading a history page can redraw the virtualized rail. Keep a clicked
    // interior turn in its original slot until the pointer leaves it.
    const clickedStart = start;
    const wanted = () => ticket === request && !state.switchingSession && session === state.state?.sessionId;
    dismiss();
    if (!row.node) {
      rail.setAttribute('aria-busy', 'true');
      await state.historyPager?.jump(row.offset, wanted);
    }
    if (ticket !== request) return;
    rail.removeAttribute('aria-busy');
    if (!wanted()) return;
    if (!row.node?.isConnected) return toast('未能定位这轮对话，请重试', 'err');
    const node = row.node;
    target?.classList.remove('history-target');
    target = node;
    node.classList.add('history-target');
    const top = node.getBoundingClientRect().top - messages.getBoundingClientRect().top + messages.scrollTop - 16;
    messages.scrollTo({ top, behavior: 'instant' });
    active = i;
    start = i > 0 && i < turns.length - 1 && pointerTick?.matches(':hover')
      ? clickedStart : i - Math.floor((capacity - 2) / 2);
    draw();
    tick(i)?.focus({preventScroll:true});
  }

  rail.addEventListener('pointermove', event => {
    const button = event.target instanceof Element && event.target.closest('.history-tick');
    if (button && indexOf(button) !== peek) show(indexOf(button));
  });
  rail.addEventListener('click', event => {
    const button = event.target instanceof Element && event.target.closest('.history-tick');
    if (button) void visit(indexOf(button), button);
  });
  rail.addEventListener('wheel', event => {
    if (capacity >= turns.length || !event.deltaY) return;
    event.preventDefault();
    const stride = clamp(Math.ceil(Math.abs(event.deltaY) / 32), 1, capacity - 2);
    start += Math.sign(event.deltaY) * stride;
    draw();
    const slot = Math.floor((event.clientY - rail.getBoundingClientRect().top) / step);
    show(indexOf(rail.children[clamp(slot, 0, capacity - 1)]));
  }, { passive: false });
  rail.addEventListener('keydown', event => {
    const from = indexOf(event.target);
    const next = { Home: 0, End: turns.length - 1, ArrowUp: from - 1, ArrowDown: from + 1,
      PageUp: from - capacity + 2, PageDown: from + capacity - 2 }[event.key];
    if (next == null && event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    if (next != null) show(clamp(next, 0, turns.length - 1), true);
    else void visit(from);
  });
  card.querySelector('.history-visit').addEventListener('click', () => void visit(peek));
  mark.addEventListener('click', () => {
    if (peek < 0 || state.switchingSession) return;
    const id = key(peek);
    if (marks.has(id)) marks.delete(id);
    else marks.add(id);
    // Keep only identifiers, never prompts, responses or files.
    try {
      const saved = readMarks();
      saved.delete(session);
      if (marks.size) saved.set(session, [...marks]);
      localStorage.setItem(markKey, JSON.stringify([...saved].slice(-200)));
    } catch { toast('书签只能在当前会话中使用', 'err'); }
    draw();
    show(peek);
  });
  function close() {
    dismiss();
    sync(true);
  }
  for (const el of [rail, card]) {
    el.addEventListener('pointerenter', () => clearTimeout(timer));
    el.addEventListener('pointerleave', () => { timer = setTimeout(close, 180); });
    el.addEventListener('focusout', event => {
      const next = event.relatedTarget;
      if (!(next instanceof Node) || (!rail.contains(next) && !card.contains(next))) close();
    });
    el.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !card.hidden) {
        event.stopPropagation();
        event.preventDefault();
        close();
        tick(active)?.focus({ preventScroll: true });
      }
    });
  }
  messages.addEventListener('scroll', () => {
    // Auto-follow can scroll on every line of a response. Keep the current
    // preview stable until the pointer or keyboard actually leaves it.
    if (rail.hidden || frame || peek >= 0) return;
    frame = requestAnimationFrame(() => sync());
  }, { passive: true });
  document.getElementById('chatJump').addEventListener('click', () => {
    request++;
    rail.removeAttribute('aria-busy');
    close();
  });
  new ResizeObserver(layout).observe(messages);
  function closePreview() {
    if (card.hidden) return false;
    close();
    return true;
  }
  return { clear, reset, refresh, closePreview };
}
