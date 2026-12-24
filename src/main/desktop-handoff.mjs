import { setTimeout as sleep } from 'node:timers/promises';

// Only the active controller owns an input baseline. Keep no typed characters,
// window contents or input history. Never sleep with an injected button down.
export class Handoff extends Error {
  constructor() { super('检测到用户介入，等待核对目标'); }
}

export function createHandoff({ native, display, onEscape, affectsTarget = undefined,
  now = () => performance.now(), wait = sleep }) {
  let last, anchor, pending, ownButton = false, stopped = false, lastPhase;
  const idleMs = 1500;
  const show = (phase, label) => {
    if (lastPhase === label) return;
    lastPhase = label;
    display(phase ? { phase, label, point: last?.point } : undefined);
  };
  function escape() {
    if (stopped) return;
    stopped = true;
    onEscape();
  }
  function yieldToUser(edited = false) {
    const time = now();
    pending ??= { last: time, edited: false };
    pending.last = time;
    pending.edited ||= edited;
  }
  function sample() {
    if (stopped) return;
    const next = native.userInput();
    if (next.escape) { escape(); return; }
    anchor ??= next.point;
    const moved = last && (last.point.x !== next.point.x || last.point.y !== next.point.y);
    const distance = Math.hypot(anchor.x - next.point.x, anchor.y - next.point.y);
    const stampChanged = last && next.stamp !== last.stamp;
    const pressed = !ownButton && (next.held || (last && next.mousePressed));
    // A changed input time at the same position may be a complete keypress,
    // wheel or tap that happened between samples. Treat it as an edit.
    if (pressed || (stampChanged && !moved) || distance > 3 || (moved && (pending || ownButton))) {
      yieldToUser((pressed || (stampChanged && !moved)) && (affectsTarget?.(next) ?? true));
      anchor = next.point;
    }
    last = next;
  }
  function guard() {
    sample();
    if (stopped) throw Error('已按 Esc 停止桌面操作');
    if (pending) throw new Handoff();
  }
  // Called synchronously after our own SendInput, never after an await.
  function sent(held = false) {
    ownButton = held;
    if (!stopped) {
      last = native.userInput();
      anchor = last.point;
      if (last.escape) escape();
    }
  }
  async function recover({ signal, ready, inspect, check }) {
    const began = now();
    try {
      for (;;) {
        signal.throwIfAborted();
        check();
        sample();
        signal.throwIfAborted();
        if (stopped) throw Error('已按 Esc 停止桌面操作');
        if (!pending) return;
        const time = now();
        if (time - began >= 120000) throw Error('等待已超过两分钟，原操作未重放，请重新观察');
        const remaining = idleMs - (time - pending.last);
        if (!ready()) show('yield', '等待你切回目标窗口');
        else if (remaining > 0) {
          if (remaining > 1150 || last.held) show('yield', '已让出鼠标');
          else show('resume', (Math.ceil(remaining / 100) / 10).toFixed(1) + ' 秒后继续');
        } else {
          const { edited, last: token } = pending;
          show('review', '正在核对你的修改');
          let result, failure;
          try { result = await inspect(edited); } catch (error) { failure = error; }
          signal.throwIfAborted();
          check();
          sample();
          signal.throwIfAborted();
          if (pending.last !== token || !ready()) continue;
          if (failure) throw failure;
          pending = undefined;
          return { result, elapsed: now() - began };
        }
        await wait(32, undefined, { signal });
      }
    } finally { show(undefined, ''); }
  }
  return { sample, sent, guard, recover, yieldToUser, escape,
    get pending() { return !!pending; }, get edited() { return !!pending?.edited; }, get stopped() { return stopped; },
    dispose() { stopped = true; pending = last = undefined; } };
}
