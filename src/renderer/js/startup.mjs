/** Hidden Windows renderers can receive animation frames only once per second.
 * Prefer the next frame, but do not hold a restored workspace behind that delay.
 * Showing the already-painted window commits the latest DOM in either case. */
export function waitForStartupFrame(host = window) {
  return new Promise(resolve => {
    let frame, timer;
    const finish = () => {
      host.cancelAnimationFrame(frame);
      host.clearTimeout(timer);
      resolve();
    };
    frame = host.requestAnimationFrame(finish);
    timer = host.setTimeout(finish, 50);
  });
}

/** A compact, accessible view of actual startup work; no simulated percentage. */
export function initStartupProgress({ api = window.halo, root = document, onRetry = () => {} } = {}) {
  const panel = root.getElementById('startupProgress');
  if (!panel || !api?.startupState) return;
  const title = root.getElementById('startupTitle');
  const detail = root.getElementById('startupDetail');
  const elapsed = root.getElementById('startupElapsed');
  const list = root.getElementById('startupSteps');
  const retry = /** @type {HTMLButtonElement} */ (root.getElementById('startupRetry'));
  /** @type {StartupProgress | undefined} */
  let state;
  let receivedAt = performance.now(), timer;
  function tick() {
    if (!state || state.ready) return;
    const waiting = state.steps.some(step => step.status === 'error') ? 0 : performance.now() - receivedAt;
    elapsed.textContent = `${Math.floor((state.elapsedMs + waiting) / 1000)} 秒`;
  }
  /** @param {StartupProgress} next */
  function render(next) {
    if (!next?.steps) return;
    if (Number.isFinite(state?.revision) && next.revision < state.revision) return;
    state = next; receivedAt = performance.now();
    panel.hidden = !!state.ready;
    if (state.ready) { clearInterval(timer); timer = null; return; }
    const failed = state.steps.find(step => step.status === 'error');
    const current = failed || state.steps.find(step => step.status === 'active') || state.steps.find(step => step.status === 'pending');
    panel.dataset.failed = String(!!failed);
    panel.setAttribute('aria-busy', String(!failed));
    title.textContent = failed ? '启动需要处理' : current?.label || '正在完成启动';
    detail.textContent = current?.detail || '正在准备工作空间';
    retry.hidden = !failed || failed.id === 'interface';
    retry.disabled = false;
    list.replaceChildren(...state.steps.map(step => {
      const item = root.createElement('li');
      item.dataset.status = step.status;
      const symbol = step.status === 'complete' ? '✓' : step.status === 'error' ? '!' : '·';
      item.textContent = `${symbol} ${step.label}`;
      return item;
    }));
    tick();
    if (!timer) timer = setInterval(tick, 1000);
  }
  api.onStartupProgress?.(render);
  api.startupState().then(reply => { if (reply?.ok) render(reply.data); }).catch(() => {});
  retry.addEventListener('click', async () => {
    retry.disabled = true;
    try {
      const reply = await api.startupRetry();
      if (reply?.ok === false) { detail.textContent = reply.error; retry.disabled = false; }
      else await onRetry();
    } catch (error) { detail.textContent = error?.message || '重试失败'; retry.disabled = false; }
  });
  return { render };
}
