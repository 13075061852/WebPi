import { createRequire } from 'node:module';
import { setTimeout as wait } from 'node:timers/promises';
import { createPointerOverlay } from './desktop-pointer-overlay.mjs';

const labels = {
  click: '单击', double_click: '双击', right_click: '右键', hover: '悬停',
  long_press: '长按', scroll: '滚动', drag: '拖拽', draw: '绘制',
};
export const pointerActions = Object.keys(labels);
const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);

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
  return { point, move, mouse, down, escape, precision: () => begin(1) === 0 ? () => end(1) : undefined };
}

function range(value, min, max, fallback) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < min || value > max) throw Error('鼠标操作参数超出允许范围');
  return value;
}

// One indivisible request per gesture. Never expose an unpaired button-down
// to the model or keep a button pressed across asynchronous tool calls.
export function createDesktopPointer(io = windowsMouse(), overlay = createPointerOverlay()) {
  async function perform({ args, from, to, signal, validate, strokes = [] }) {
    const action = args.action;
    const drag = action === 'drag', right = action === 'right_click';
    const label = labels[action];
    const hold = range(args.holdMs, 0, 3000, drag ? 100 : action === 'long_press' ? 750 : 480);
    const dwell = range(args.dwellMs, 0, 2000, 180);
    const duration = range(args.durationMs, 180, 3000, drag ? Math.min(650, 300 + distance(from, to) / 3) : 0);
    const dx = range(args.deltaX, -10, 10, 0), dy = range(args.deltaY, -10, 10, 0);
    if (action === 'scroll' && !dx && !dy) throw Error('请指定滚轮方向及格数');
    if (drag && distance(from, to) < 5) throw Error('拖拽距离太短，请检查起点与落点');
    if (action === 'long_press' && hold < 300) throw Error('长按至少需要 300 毫秒');
    let point = io.point(), held = false, cancelledDrag = false, samples = 0, interruptError;
    const trail = [];
    const draw = (phase, name = label) => overlay.draw({ point, trail, phase, label: name, start: drag ? from : undefined, end: to });
    function check(expected = point) {
      if (signal.aborted) throw Error('桌面操作已停止');
      if (distance(io.point(), expected) !== 0 || [16, 17, 18, 27, 91, 92, 4].some(io.down) ||
          io.down(1) !== (held && !right) || io.down(2) !== (held && right)) {
        throw Error('检测到鼠标或键盘介入，已停止桌面操作');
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
      for (const stroke of strokes) {
        const start = stroke[0];
        if (start !== from) {
          validate('drawing', start);
          await travel(start, Math.min(100, 20 + distance(point, start) / 5));
          draw('aim');
          await pause(32);
        }
        validate('drawing', start);
        check(start);
        io.mouse(2);
        held = true;
        draw('down');
        await pause(12);
        let nextFrame = performance.now(), due = nextFrame;
        for (let i = 1; i < stroke.length; i++) {
          const next = stroke[i];
          validate('drawing', next);
          check();
          step(next, true);
          if (performance.now() >= nextFrame || i === stroke.length - 1) {
            draw('draw');
            nextFrame = performance.now() + frameMs - 1;
          }
          due = Math.max(due + 4, performance.now());
          await wait(Math.max(1, due - performance.now()), undefined, { signal });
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
      check();
      validate('start');
      await travel(from, Math.min(215, 55 + distance(point, from) / 6));
      draw(action === 'hover' ? 'hover' : 'aim');
      await pause(action === 'hover' ? hold : 150);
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
          await wait(22, undefined, { signal });
        }
      } else if (action !== 'hover') {
        for (let i = 0; i < (action === 'double_click' ? 2 : 1); i++) {
          if (i) { await pause(62); validate('start'); }
          check(from);
          io.mouse(right ? 8 : 2);
          held = true;
          draw('down');
          await pause(drag || action === 'long_press' ? hold : 30);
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
      await wait(drag ? 130 : 90, undefined, { signal });
      return { performed: true, action, ...(drag ? { from, to, samples, released: true } : {}),
        ...(action === 'draw' ? { strokeCount: strokes.length, samples, released: true } : {}) };
    } finally {
      signal.removeEventListener('abort', interrupt);
      try { release(true); } finally { restoreTimer?.(); overlay.hide(); }
      if (interruptError) throw interruptError;
    }
  }
  return { perform };
}
