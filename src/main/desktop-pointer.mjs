import { createRequire } from 'node:module';
import { setImmediate as yieldControl, setTimeout as wait } from 'node:timers/promises';
import { createPointerOverlay } from './desktop-pointer-overlay.mjs';
import { Handoff } from './desktop-handoff.mjs';

const labels = {
  click: '单击', double_click: '双击', right_click: '右键', hover: '悬停',
  long_press: '长按', scroll: '滚动', drag: '拖拽', draw: '绘制',
};
export const pointerActions = Object.keys(labels);
const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const speeds = {
  normal: { travel: px => Math.min(215, 55 + px / 6), aim: 150, press: 30, done: 90 },
  fast: { travel: px => Math.min(110, 28 + px / 10), aim: 60, press: 20, done: 30 },
  careful: { travel: px => Math.min(380, 100 + px / 4), aim: 360, press: 50, done: 150 },
};

function windowsMouse() {
  const koffi = createRequire(import.meta.url)('koffi');
  const user = koffi.load('user32.dll');
  const timer = koffi.load('winmm.dll');
  const begin = timer.func('uint timeBeginPeriod(uint)');
  const end = timer.func('uint timeEndPeriod(uint)');
  const send = user.func('uint SendInput(uint, void*, int)');
  const get = user.func('int GetCursorPos(void*)');
  const key = user.func('short GetAsyncKeyState(int)');
  const metric = user.func('int GetSystemMetrics(int)');
  const getDoubleClickTime = user.func('uint GetDoubleClickTime()');
  const down = code => key(code) < 0;
  const pos = new Int32Array(2);
  function point() {
    if (!get(pos)) throw Error('无法读取当前鼠标位置');
    return { x: pos[0], y: pos[1] };
  }

  // Windows x64 INPUT contains an aligned union starting at offset 8.
  function mouse(flags, data = 0, x = 0, y = 0) {
    const input = Buffer.alloc(40);
    input.writeInt32LE(x, 8);
    input.writeInt32LE(y, 12);
    input.writeInt32LE(data, 16);
    input.writeUInt32LE(flags, 20);
    if (send(1, input, 40) !== 1) throw Error('系统未接受鼠标输入，请检查窗口权限');
  }
  function move({ x, y }, ink = false) {
    const absolute = (v, start, size) => Math.floor((v - start + 0.5) * 65536 / size);
    // Preserve intermediate WM_MOUSEMOVE events for freehand tools.
    mouse(ink ? 0xe001 : 0xc001, 0, absolute(x, metric(76), metric(78)), absolute(y, metric(77), metric(79)));
  }
  function escape() {
    const pair = Buffer.alloc(80);
    for (const offset of [0, 40]) {
      pair.writeUInt32LE(1, offset);
      pair.writeUInt16LE(27, offset + 8);
    }
    pair.writeUInt32LE(2, 52);
    const sent = send(2, pair, 40);
    if (sent === 1 && send(1, pair.subarray(40), 40) === 1) return;
    if (sent !== 2) throw Error('系统未接受取消拖拽，请检查目标窗口');
  }
  return { point, move, mouse, down, escape, getDoubleClickTime,
    doubleClickSize: () => ({ width: metric(36), height: metric(37) }),
    precision: () => begin(1) === 0 ? () => end(1) : undefined };
}

function range(value, min, max, fallback) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < min || value > max) throw Error('鼠标操作参数超出允许范围');
  return value;
}

// One indivisible request per gesture. Never expose an unpaired button-down
// to the model or keep a button pressed across asynchronous tool calls.
export function createDesktopPointer(io = windowsMouse(), overlay = createPointerOverlay()) {
  let lastClick;
  function read(expected, left, right) {
    const point = io.point();
    if ((expected !== undefined && distance(point, expected) !== 0) ||
        [16, 17, 18, 27, 91, 92, 4, 5, 6].some(io.down) || io.down(1) !== left || io.down(2) !== right) {
      throw Error('检测到鼠标或键盘介入，已停止桌面操作');
    }
    return point;
  }
  const checkpoint = (expected = undefined) => read(expected, false, false);
  const clear = () => overlay.hide();

  // Windows groups nearby button downs. Overlap the remaining exclusion
  // interval with aiming, never delay distant clicks or an explicit pair.
  function separation(point, right) {
    if (!lastClick || lastClick.right !== right) return 0;
    const { width, height } = io.doubleClickSize?.() ?? { width: 4, height: 4 };
    if (Math.abs(point.x - lastClick.x) * 2 > width || Math.abs(point.y - lastClick.y) * 2 > height) return 0;
    return (io.getDoubleClickTime?.() ?? 500) + 16 - (performance.now() - lastClick.time);
  }

  async function perform({ args, from, to, signal, validate, strokes = [], pace = 'normal',
    expectedPoint = undefined, reuseOverlay = false, beforePress = undefined, onStroke = undefined, continuous = false,
    handoff = undefined, onCommit = undefined, onInk = undefined }) {
    if (typeof pace !== 'string' || !Object.hasOwn(speeds, pace)) throw Error('鼠标操作速度无效');
    const speed = speeds[pace];
    const action = args.action;
    const quick = continuous && reuseOverlay && beforePress && action === 'click' && pace === 'fast';
    const drag = action === 'drag', right = action === 'right_click';
    const click = right || action === 'click' || action === 'double_click';
    const label = labels[action];
    const hold = range(args.holdMs, 0, 3000, drag ? 100 : action === 'long_press' ? 750 : 480);
    const dwell = range(args.dwellMs, 0, 2000, 180);
    const duration = range(args.durationMs, 180, 3000, drag ? Math.min(650, 300 + distance(from, to) / 3) : 0);
    const dx = range(args.deltaX, -10, 10, 0), dy = range(args.deltaY, -10, 10, 0);
    if (action === 'scroll' && !dx && !dy) throw Error('请指定滚轮方向及格数');
    if (drag && distance(from, to) < 5) throw Error('拖拽距离太短，请检查起点与落点');
    if (action === 'long_press' && hold < 300) throw Error('长按至少需要 300 毫秒');
    let point = io.point(), held = false, cancelledDrag = false, samples = 0, interruptError, completed = false;
    const trail = [];
    const draw = (phase, name = label) => overlay.draw({ point, trail, phase, label: name, start: drag ? from : undefined, end: to });
    function check(expected = point) {
      if (signal.aborted) throw Error('桌面操作已停止');
      handoff?.guard();
      try { read(expected, held && !right, held && right); }
      catch (error) {
        if (!handoff) throw error;
        const actual = io.point();
        const delta = distance(actual, expected);
        // A little jitter must never redirect a press to an adjacent control.
        if (delta > 0 && delta <= 3 && !held && !io.down(1) && !io.down(2)) {
          read(actual, false, false);
          io.move(expected);
          handoff.sent();
          read(expected, false, false);
          return;
        }
        handoff.yieldToUser(!delta || io.down(2) || (!held && io.down(1)));
        throw new Handoff();
      }
    }
    function release(cancelled = false) {
      if (!held) return;
      try {
        // The user may have moved the pointer before our first drag frame.
        if (cancelled && drag && !cancelledDrag && io.down(1)) {
          io.escape();
          cancelledDrag = true;
        }
      } finally {
        io.mouse(right ? 16 : 4);
        held = false;
        handoff?.sent();
      }
    }
    function interrupt() {
      // Exceptions in an AbortSignal listener escape the tool's promise.
      // Retry a failed button-up in perform's finally block.
      try { release(true); } catch (error) { interruptError = error; }
      try { overlay.hide(); } catch (error) { interruptError ??= error; }
    }
    async function pause(ms) {
      const until = performance.now() + ms;
      do {
        await wait(Math.min(32, Math.max(1, until - performance.now())), undefined, { signal });
        check();
      } while (performance.now() < until);
    }
    function step(next, ink = false) {
      io.move(next, ink);
      handoff?.sent(held);
      trail.push(point);
      if (trail.length > 18) trail.shift();
      point = io.point();
      if (distance(point, next) > (ink ? 0 : 2)) throw Error('鼠标位置受限，无法到达指定位置');
      if (held) samples++;
    }
    const frameMs = 1000 / 60;
    async function travel(end, ms) {
      if (!distance(point, end)) return;
      const start = point, begin = performance.now();
      let fraction = 0, due = begin;
      while (fraction < 1) {
        check();
        fraction = Math.min(1, (performance.now() - begin + frameMs) / ms);
        const t = fraction * fraction * (3 - 2 * fraction);
        const next = { x: Math.round(start.x + (end.x - start.x) * t), y: Math.round(start.y + (end.y - start.y) * t) };
        if (distance(point, next)) {
          if (held) validate('moving');
          step(next);
          draw(held ? 'drag' : 'move');
        }
        due = Math.max(due + frameMs, performance.now());
        if (fraction < 1) await wait(Math.max(1, due - performance.now()), undefined, { signal });
      }
      trail.length = 0;
    }
    async function paint() {
      // Render the cursor at display rate, but keep every geometric sample.
      // One tool call can contain many separate, individually paired strokes.
      const fast = pace === 'fast';
      for (const [index, stroke] of strokes.entries()) {
        const start = stroke[0];
        if (start !== from) {
          onStroke?.(index + 1, start);
          validate('drawing', start);
          const travelMs = Math.min(100, 20 + distance(point, start) / 5);
          await travel(start, fast ? travelMs / 2 : travelMs);
          draw('aim');
          await pause(fast ? 8 : 32);
        }
        validate('drawing', start);
        check(start);
        io.mouse(2);
        held = true;
        onCommit?.();
        onInk?.(index, 0);
        handoff?.sent(true);
        draw('down');
        await pause(fast ? 5 : 12);
        let nextFrame = performance.now(), due = nextFrame;
        for (let i = 1; i < stroke.length; i++) {
          const next = stroke[i];
          validate('drawing', next);
          check();
          step(next, true);
          onInk?.(index, i);
          if (performance.now() >= nextFrame || i === stroke.length - 1) {
            draw('draw');
            nextFrame = performance.now() + frameMs - 1;
          }
          // Windows timers can overshoot a sample. Yield to stop/hand-off
          // events without sleeping another full tick when already behind.
          const now = performance.now();
          due = Math.max(due + (fast ? 1 : 4), now);
          if (fast && due - now < 1) await yieldControl(undefined, { signal });
          else await wait(Math.max(1, due - now), undefined, { signal });
        }
        validate('drawing', point);
        check(stroke.at(-1));
        release();
        trail.length = 0;
      }
    }
    const restoreTimer = io.precision?.();
    signal.addEventListener('abort', interrupt, { once: true });
    try {
      check(expectedPoint);
      validate('start');
      // travel advances one frame immediately. Keep short fast moves visible.
      await travel(from, speed.travel(distance(point, from)) + (pace === 'fast' ? frameMs : 0));
      draw(action === 'hover' ? 'hover' : 'aim');
      const gap = click && (pace === 'fast' || reuseOverlay || expectedPoint !== undefined) ? separation(from, right) : 0;
      await pause(action === 'hover' ? hold : Math.max(quick ? 42 : speed.aim, gap));
      if (beforePress && (click || action === 'scroll')) {
        validate('start');
        check(from);
        await beforePress();
      }
      validate('start');
      check(from);
      if (action === 'draw') {
        await paint();
      } else if (action === 'scroll') {
        draw('scroll');
        for (let i = 0; i < Math.max(Math.abs(dx), Math.abs(dy)); i++) {
          validate('start');
          check(from);
          if (i < Math.abs(dx)) io.mouse(0x1000, 120 * Math.sign(dx));
          if (i < Math.abs(dy)) io.mouse(0x800, -120 * Math.sign(dy));
          onCommit?.();
          handoff?.sent();
          await wait(22, undefined, { signal });
        }
      } else if (action !== 'hover') {
        for (let i = 0; i < (action === 'double_click' ? 2 : 1); i++) {
          if (i) { await pause(62); validate('start'); }
          check(from);
          io.mouse(right ? 8 : 2);
          held = true;
          onCommit?.();
          handoff?.sent(true);
          if (click) lastClick = { ...from, right, time: performance.now() };
          draw('down');
          await pause(drag || action === 'long_press' ? hold : speed.press);
          if (drag) {
            await travel(to, duration);
            draw('drag', '待松开');
            await pause(dwell);
            validate('release');
          }
          check(drag ? to : from);
          release();
        }
      }
      draw(drag ? 'drop' : 'click', drag ? '已松开' : label);
      await wait(drag ? 130 : quick ? 18 : speed.done, undefined, { signal });
      completed = true;
      return { performed: true, action, ...(drag ? { from, to, samples, released: true } : {}),
        ...(action === 'draw' ? { strokeCount: strokes.length, samples, released: true } : {}) };
    } finally {
      signal.removeEventListener('abort', interrupt);
      try { release(true); } finally { restoreTimer?.(); overlay.hide(completed && reuseOverlay); }
      if (interruptError) throw interruptError;
    }
  }
  return { perform, checkpoint, clear };
}
