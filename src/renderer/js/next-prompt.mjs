// A suggestion lives only in the placeholder. It cannot enter a conversation,
// a saved draft, a queue item or a send operation until explicitly accepted.
export function initNextPrompt({ input, state, drafts, restorePlaceholder, resizeComposer }) {
  const toggle = /** @type {HTMLInputElement} */ (document.getElementById('nextPromptEnabled'));
  const button = document.getElementById('nextPromptAccept');
  const live = document.getElementById('livePanel');
  const key = 'halo.nextPrompt';
  try { toggle.checked = localStorage.getItem(key) !== 'off'; } catch {}
  let active, composing = false;

  function eligible(job) {
    const st = state.state;
    return job === active && toggle.checked && !composing && !state.switchingSession &&
      !state.streaming && !state.retrying && st?.ready && !st.isCompacting &&
      st.sessionId === job.sessionId && st.model?.provider === job.provider && st.model?.id === job.model &&
      drafts.visible(job.owner) && !job.owner.preparing && state.composerRevision === job.revision &&
      !input.value && !input.disabled && !input.readOnly && !state.images.length && !state.files.length &&
      !state.queued.steering.length && !state.queued.followUp.length && live.hidden &&
      document.getElementById('mentionMenu').hidden;
  }

  function dismiss() {
    const job = active;
    if (!job) return;
    active = undefined;
    clearTimeout(job.timer);
    if (job.running) void window.halo.nextPrompt({ sessionId: job.sessionId, seq: job.seq, cancel: true }).catch(() => {});
    if (job.text) {
      button.hidden = true;
      input.removeAttribute('data-next-prompt');
      input.removeAttribute('aria-description');
      restorePlaceholder();
      resizeComposer();
    }
  }

  function check() {
    if (active && !eligible(active)) dismiss();
  }

  function schedule(sessionId, seq) {
    dismiss();
    if (!sessionId || !Number.isSafeInteger(seq) || !toggle.checked) return;
    const model = state.state?.model;
    const job = active = { sessionId, seq, provider: model?.provider, model: model?.id,
      owner: drafts.current(), revision: state.composerRevision, timer: undefined, running: false, text: '' };
    if (!eligible(job)) return dismiss();
    // Give queued messages, attachments and fast typists priority over inference.
    job.timer = setTimeout(async () => {
      if (active !== job) return;
      if (!eligible(job)) return dismiss();
      job.running = true;
      const reply = await window.halo.nextPrompt({ sessionId, seq }).catch(() => null);
      job.running = false;
      if (active !== job) return;
      if (!eligible(job) || !reply?.ok || !reply.data) return dismiss();
      job.text = reply.data;
      input.setAttribute('data-next-prompt', '');
      input.placeholder = job.text;
      input.setAttribute('aria-description', '按 Tab 写入建议，按 Esc 忽略。' + job.text);
      button.hidden = false;
      resizeComposer();
    }, 350);
  }

  function accept() {
    if (!active?.text || !eligible(active)) { check(); return false; }
    const value = active.text;
    dismiss();
    input.focus({ preventScroll: true });
    input.setRangeText(value, 0, 0, 'end');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }

  function handleKey(event) {
    if (!active || event.defaultPrevented || event.isComposing || composing || event.keyCode === 229 ||
        event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.repeat) return false;
    if (event.key === 'Escape') dismiss();
    else if (event.key !== 'Tab' || !accept()) return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  button.addEventListener('click', accept);
  toggle.addEventListener('change', () => {
    if (!toggle.checked) dismiss();
    try { localStorage.setItem(key, toggle.checked ? 'on' : 'off'); } catch {}
  });
  input.addEventListener('compositionstart', () => { composing = true; dismiss(); });
  input.addEventListener('compositionend', () => { composing = false; });
  input.addEventListener('input', dismiss);
  document.addEventListener('projectstatechange', check);
  new MutationObserver(check).observe(live, { attributes: true, attributeFilter: ['hidden'] });
  return { schedule, dismiss, handleKey };
}
