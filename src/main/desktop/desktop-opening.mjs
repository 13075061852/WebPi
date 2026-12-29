// Opening an app is distinct from yielding mid-gesture: a minimized window
// cannot be in the foreground until we have actually asked Windows to restore it.
const stages = {
  find: '正在查找应用窗口',
  launch: '正在启动应用',
  discover: '应用已启动，等待窗口出现',
  input: '检测到键鼠操作，空闲 1.5 秒后继续',
  restore: '正在还原最小化窗口',
  focus: '正在切换到目标窗口',
  ready: '正在等待窗口显示稳定',
  capture: '正在获取窗口画面',
  switched: '你已切换窗口，等待返回目标窗口',
};

// Bound the entire command as well as the input grace period. Losing focus,
// pausing and rechecking must never renew the total budget.
export function createOpening({ request, signal, report, timeoutMs = 10000, graceMs = 3500 }) {
  let stage, grace, dispatched = false;
  const timeout = Error('等待窗口超时');
  const expire = () => request.abort(timeout);
  const deadline = setTimeout(expire, timeoutMs);
  deadline.unref();
  function notify(next) {
    signal.throwIfAborted();
    if (stage === next) return;
    stage = next;
    report?.(stages[next]);
    signal.throwIfAborted();
    if (next === 'launch') dispatched = true;
  }
  async function idle(handoff, check, ready = () => true) {
    if (!handoff?.pending) return;
    notify(ready() ? 'input' : 'switched');
    grace = setTimeout(expire, graceMs);
    try {
      await handoff.recover({ signal, check, ready, inspect: () => {} });
    } finally {
      clearTimeout(grace);
    }
    check();
  }
  // Limit waits for external providers even if one ignores cancellation.
  // The underlying operation also receives the aborted signal and may not
  // schedule any more actions or publish an old frame after cancellation.
  async function bounded(work) {
    signal.throwIfAborted();
    let cancel;
    const interrupted = new Promise((_, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
    });
    try { return await Promise.race([work(), interrupted]); }
    finally { signal.removeEventListener('abort', cancel); }
  }
  function failure(hwnd, app, launched) {
    const user = stage === 'input' || stage === 'switched';
    const message = user
      ? '键鼠仍在使用或焦点已切换，已让出控制。请在空闲后核对窗口，不要重复启动。'
      : stage === 'capture' ? '获取窗口画面超时。请核对窗口后重新截图，不要重复启动。'
      : (stages[stage] || '等待目标窗口') + '超时。请先核对现有窗口，不要重复启动。';
    return { app, hwnd, launched: launched ?? dispatched, focused: false, observed: false, clickable: false,
      stage, timedOut: true, needsReview: true, message };
  }
  return { notify, idle, bounded, failure, timeout, dispose() { clearTimeout(grace); clearTimeout(deadline); } };
}
