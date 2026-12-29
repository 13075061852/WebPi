// A direct jump can leave unloaded ranges between mounted pages. Each gap
// owns one button and uses the same exclusive offsets as historyPage.
export function mountHistoryPager(messages, sessionId, before, state, renderPage, refresh = () => {}) {
  const gaps = [];
  let stopped = false, offsets = [];

  function onScroll() {
    const first = gaps[0];
    if (first?.start === 0 && messages.scrollTop <= 150 && messages.scrollHeight > messages.clientHeight + 150) {
      void load(first);
    }
  }

  function stop() {
    stopped = true;
    messages.removeEventListener('scroll', onScroll);
    for (const gap of gaps) gap.button.remove();
    gaps.length = 0;
  }

  function createGap(start, end) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'history-more';
    const label = start ? '继续加载后面的消息' : '查看更早的消息';
    button.textContent = label;
    const gap = { start, end, button, label, pending: null };
    button.addEventListener('click', () => load(gap, start ? pageEnd(start, gap.end, 12) : gap.end));
    return gap;
  }

  // Fetch a whole page around the requested turn, leaving a few subsequent
  // turns for reading. The backwards scan stops at 12 prompts or 48 messages.
  function pageEnd(offset, limit, count = 6) {
    const i = offsets.indexOf(offset);
    if (i < 0) return limit;
    let end = Math.min(offsets[i + 1] ?? before, limit);
    for (let j = i + 2; j <= i + count && end < limit; j++) {
      const next = Math.min(offsets[j] ?? before, limit);
      if (next - offset > 48) break;
      end = next;
    }
    return end;
  }

  function load(gap, end = gap.end, wanted = () => true) {
    if (gap.pending) return gap.pending;
    gap.pending = insertPage(gap, end, wanted).finally(() => { gap.pending = null; });
    return gap.pending;
  }

  async function insertPage(gap, end, wanted) {
    const { button, start } = gap;
    const seq = state.sessionSwitchSeq;
    const current = () => !stopped && button.parentElement === messages && !state.switchingSession
      && state.sessionSwitchSeq === seq && state.state?.sessionId === sessionId && wanted();
    if (!current()) return false;
    button.disabled = true;
    let failed = false;
    button.textContent = '正在加载…';
    try {
      const reply = await window.halo.historyPage(sessionId, end);
      if (!current()) return false;
      if (!reply?.ok || reply.data.before >= end) throw Error('读取失败');
      const page = reply.data;
      if (page.before < start) {
        page.messages = page.messages.slice(start - page.before);
        page.before = start;
      }
      const host = document.createElement('div');
      await renderPage(page, seq, host, true);
      if (!current()) return false;
      // Preserve the visible side of a gap even if the live tail grew while
      // reading. A jump explicitly positions the target after insertion.
      const anchor = start ? button.previousElementSibling : button.nextElementSibling;
      const y = anchor?.getBoundingClientRect().top;
      const at = gaps.indexOf(gap);
      const right = end < gap.end ? createGap(end, gap.end) : null;
      if (right) gaps.splice(at + 1, 0, right);
      // Offscreen auto-sized rows initially occupy a 120px placeholder.
      // Measure only this page in one layout pass before moving the scroll
      // anchor, so a later paint cannot replace estimates above the reader.
      const rows = /** @type {HTMLElement[]} */ ([...host.children]);
      for (const row of rows) row.style.contentVisibility = 'visible';
      button.after(...rows, ...(right ? [right.button] : []));
      gap.end = page.before;
      if (gap.end === start) {
        gaps.splice(at, 1);
        button.remove();
      }
      if (!gaps.length) stop();
      const heights = rows.map(row => row.getBoundingClientRect().height);
      rows.forEach((row, i) => {
        if (heights[i]) row.style.containIntrinsicBlockSize = 'auto ' + heights[i] + 'px';
        row.style.contentVisibility = '';
      });
      if (anchor && (!right || start)) messages.scrollBy({ top: anchor.getBoundingClientRect().top - y, behavior: 'instant' });
      refresh();
      return true;
    } catch {
      if (current()) {
        failed = true;
        button.textContent = '加载失败，点击重试';
        if (!start) messages.removeEventListener('scroll', onScroll);
      }
      return false;
    } finally {
      button.disabled = false;
      if (!stopped && !failed) {
        button.textContent = gap.label;
        if (!start) messages.addEventListener('scroll', onScroll, { passive: true });
      }
    }
  }

  async function jump(offset, wanted) {
    while (wanted()) {
      const gap = gaps.find(g => g.start <= offset && offset < g.end);
      if (!gap) return true;
      if (!gap.pending) return load(gap, pageEnd(offset, gap.end), wanted);
      await gap.pending;
    }
    return false;
  }

  gaps.push(createGap(0, before));
  messages.prepend(gaps[0].button);
  messages.addEventListener('scroll', onScroll, { passive: true });
  return {
    stop, jump, setIndex(rows) { offsets = rows.map(row => row.offset); },
    get gaps() { return gaps; },
    get before() { return gaps.at(-1)?.end || 0; },
  };
}
