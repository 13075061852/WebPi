// A textarea exposes selection offsets, not screen coordinates. Match its wrapping
// for one measurement per frame. Never keep a mirror of the user's draft.
/** @param {HTMLTextAreaElement} input */
function caretPosition(input) {
  const rect = input.getBoundingClientRect();
  const offset = input.selectionDirection === 'backward' ? input.selectionStart : input.selectionEnd;
  const style = getComputedStyle(input);
  const line = parseFloat(style.lineHeight);
  const mirror = document.createElement('div');
  mirror.style.cssText = 'position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;white-space:pre-wrap;overflow-wrap:break-word';
  Object.assign(mirror.style, {
    width: input.clientWidth + 'px', padding: style.padding, font: style.font,
    lineHeight: style.lineHeight, letterSpacing: style.letterSpacing, tabSize: style.tabSize,
    direction: style.direction, wordBreak: style.wordBreak,
  });
  // Bound the extra layout work on very large pastes.
  const start = Math.max(0, offset - 8192);
  const text = document.createTextNode(input.value.slice(start, offset + 256) + '\u200b');
  mirror.append(text);
  document.body.append(mirror);
  const range = document.createRange();
  range.setStart(text, offset - start);
  range.collapse(true);
  const point = range.getBoundingClientRect();
  mirror.remove();
  const y = start ? rect.height - line : point.y + line / 2 - input.scrollTop;
  // Sweep across the whole line, even when its left edge is far from the cat.
  const x = Math.max(0, Math.min(1, (point.x - input.scrollLeft) / rect.width));
  return { x: 6.2 * x - 3.1, y: 1 + Math.max(0, Math.min(1, y / rect.height)) };
}

/** @param {HTMLElement} cat @param {HTMLTextAreaElement} input */
export function initWelcomeCat(cat, input) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let visible = false, active = false;
  let sleepTimer, restTimer, frame = 0;

  function rest(state = 'idle') {
    cat.dataset.state = state;
    cat.style.removeProperty('--look-x');
    cat.style.removeProperty('--look-y');
  }
  function wake() {
    if (cat.dataset.state === 'sleep') rest();
    clearTimeout(sleepTimer);
    sleepTimer = setTimeout(() => rest('sleep'), 45_000);
  }
  function schedule(pointer = null) {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (!active) return;
      wake();
      const r = cat.getBoundingClientRect();
      if (pointer && (pointer.x < r.left - 100 || pointer.x > r.right + 100
          || pointer.y < r.top - 95 || pointer.y > r.bottom + 70)) {
        if (cat.dataset.state === 'watch') rest();
        return;
      }
      let gaze;
      if (pointer) {
        const scale = r.width / 240;
        const dx = pointer.x - (r.left + 80 * scale);
        const dy = pointer.y - (r.top + 72 * scale);
        const length = Math.max(24, Math.hypot(dx, dy));
        gaze = { x: dx / length * 3.1, y: dy / length * 2.1 };
      } else gaze = caretPosition(input);
      cat.style.setProperty('--look-x', gaze.x.toFixed(2) + 'px');
      cat.style.setProperty('--look-y', gaze.y.toFixed(2) + 'px');
      cat.dataset.state = pointer ? 'watch' : 'type';
      clearTimeout(restTimer);
      restTimer = setTimeout(() => rest(), 3000);
    });
  }
  function pointerMove(event) {
    if (event.pointerType !== 'touch') schedule({ x: event.clientX, y: event.clientY });
  }
  function selection() {
    if (document.activeElement === input && input.value) schedule();
  }

  // Listen to high-frequency events only while the illustration is on screen.
  let listeners;
  function sync() {
    const enabled = visible && !document.hidden && !reduced.matches && !document.body.classList.contains('preview-exclusive');
    if (active === enabled) return;
    active = enabled;
    cat.toggleAttribute('data-active', enabled);
    if (!enabled) {
      listeners.abort();
      clearTimeout(sleepTimer);
      clearTimeout(restTimer);
      cancelAnimationFrame(frame);
      rest();
      return;
    }
    listeners = new AbortController();
    const options = { signal: listeners.signal, passive: true };
    window.addEventListener('pointermove', pointerMove, options);
    window.addEventListener('pointerdown', wake, options);
    window.addEventListener('keydown', wake, options);
    input.addEventListener('input', () => input.value ? schedule() : wake(), options);
    input.addEventListener('selectionchange', selection, options);
    input.addEventListener('scroll', selection, options);
    wake();
  }
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    sync();
  }).observe(cat);
  new MutationObserver(sync).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  reduced.addEventListener('change', sync);
  document.addEventListener('visibilitychange', sync);
}
