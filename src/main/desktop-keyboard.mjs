import { createRequire } from 'node:module';
import { setTimeout as wait } from 'node:timers/promises';

const chords = {
  tab: [9], 'shift+tab': [16, 9], 'ctrl+a': [17, 65],
  left: [37], right: [39], up: [38], down: [40], backspace: [8], escape: [27], enter: [13],
};
export const batchKeys = Object.keys(chords);
const singleKeys = { 'ctrl+o': [17, 79], 'ctrl+s': [17, 83], delete: [46] };
const EXTENDED = 1, UP = 2, UNICODE = 4, INPUT_SIZE = 40;
const packetUnits = 24;
const segments = new Intl.Segmenter('und', { granularity: 'grapheme' });

export function validateBatchInput(args) {
  if (args?.action === 'key') {
    if (!batchKeys.includes(args.key)) throw Error('不支持该批量快捷键');
    return;
  }
  if (args?.action !== 'type' || typeof args.text !== 'string' || !args.text.length ||
      /[\p{Cc}\p{Cs}\u2028\u2029]/u.test(args.text)) {
    throw Error('键盘输入须为非空单行文本，不支持控制字符或无效字符。换行或制表请单独发送 Enter 或 Tab');
  }
  if (args.inputMode !== undefined && args.inputMode !== 'keyboard') throw Error('批量输入仅支持键盘模式');
}

export function createFocusReader(user) {
  const foreground = user.func('uintptr_t GetForegroundWindow()');
  const threadInfo = user.func('int GetGUIThreadInfo(uint, void*)');
  const ancestor = user.func('uintptr_t GetAncestor(uintptr_t, uint)');
  const className = user.func('int GetClassNameW(uintptr_t, void*, int)');
  const findChild = user.func('uintptr_t FindWindowExW(uintptr_t, uintptr_t, str16, uintptr_t)');
  const name = Buffer.alloc(64);
  const classOf = handle => name.toString('utf16le', 0, className(handle, name, name.length / 2) * 2);
  // Win64 GUITHREADINFO: cbSize, flags, six HWNDs, RECT.
  const info = Buffer.alloc(72);
  info.writeUInt32LE(info.length);
  function focus(hwnd) {
    if (foreground() !== hwnd || !threadInfo(0, info) || Number(info.readBigUInt64LE(8)) !== hwnd) return 0;
    const child = Number(info.readBigUInt64LE(16));
    if (!child || ancestor(child, 2 /* GA_ROOT */) !== hwnd) return 0;
    // Excel moves focus between its grid and its in-cell editor even while
    // handling a single input packet. Bind only to a unique sibling grid
    // in this workbook. Ribbon controls and other sheets keep their own IDs.
    if (classOf(child) === 'EXCEL6' && classOf(hwnd) === 'XLMAIN') {
      const parent = ancestor(child, 1 /* GA_PARENT */);
      const grid = parent && findChild(parent, 0, 'EXCEL7', 0);
      if (grid && !findChild(parent, grid, 'EXCEL7', 0) && ancestor(grid, 2) === hwnd) {
        return foreground() === hwnd ? grid : 0;
      }
    }
    return foreground() === hwnd ? child : 0;
  }
  return focus;
}

function windowsKeyboard() {
  const user = createRequire(import.meta.url)('koffi').load('user32.dll');
  const send = user.func('uint SendInput(uint, void*, int)');
  return { focus: createFocusReader(user), send: buffer => send(buffer.length / INPUT_SIZE, buffer, INPUT_SIZE) };
}

// Keep normal graphemes intact. Exceptional long clusters still stream in
// bounded packets at code point boundaries so cancellation stays responsive.
function* textParts(text) {
  if (text.length <= packetUnits) {
    yield text;
    return;
  }
  for (const { segment } of segments.segment(text)) {
    if (segment.length <= packetUnits) yield segment;
    else yield* segment;
  }
}

function* packets(args) {
  if (args.action === 'key') {
    const down = (chords[args.key] ?? singleKeys[args.key]).map(vk => [vk, 0, (vk >= 37 && vk <= 40) || vk === 46 ? EXTENDED : 0]);
    yield [...down, ...down.toReversed().map(([vk, scan, flags]) => [vk, scan, flags | UP])];
    return;
  }
  let packet = [];
  for (const segment of textParts(args.text)) {
    if (packet.length && packet.length / 2 + segment.length > packetUnits) {
      yield packet;
      packet = [];
    }
    for (let i = 0; i < segment.length; i++) {
      const unit = segment.charCodeAt(i);
      packet.push([0, unit, UNICODE], [0, unit, UNICODE | UP]);
    }
  }
  if (packet.length) yield packet;
}

function encode(events) {
  const buffer = Buffer.alloc(events.length * INPUT_SIZE);
  for (let i = 0; i < events.length; i++) {
    const offset = i * INPUT_SIZE, [vk, scan, flags] = events[i];
    buffer.writeUInt32LE(1, offset); // INPUT_KEYBOARD, aligned union at +8
    buffer.writeUInt16LE(vk, offset + 8);
    buffer.writeUInt16LE(scan, offset + 10);
    buffer.writeUInt32LE(flags, offset + 12);
  }
  return buffer;
}

function releasePartial(io, events, sent) {
  // Only release keys whose down events were accepted. Even on cancellation
  // or focus loss, unwind all of them in reverse order. Never replay text.
  const held = [];
  for (const event of events.slice(0, sent)) {
    if (event[2] & UP) held.pop();
    else held.push(event);
  }
  let released = true;
  for (const [vk, scan, flags] of held.reverse()) {
    const up = encode([[vk, scan, flags | UP]]);
    try {
      if (io.send(up) !== 1 && io.send(up) !== 1) released = false;
    } catch { released = false; }
  }
  if (!released) throw Error('无法确认所有按键已松开，请检查键盘状态');
}

export function createDesktopKeyboard(io = windowsKeyboard()) {
  return async function input({ args, hwnd, signal, validate, handoff = undefined, onCommit = undefined, single = false }) {
    if (!(single && args.action === 'key' && Object.hasOwn(singleKeys, args.key))) {
      validateBatchInput(args);
    }
    if (signal.aborted) throw Error('键盘输入已停止');
    const initial = io.focus(hwnd);
    if (!initial) throw Error('目标窗口已失焦或没有可用的输入焦点');
    let started = false;
    try {
      for (const packet of packets(args)) {
        if (started) await wait(4, undefined, { signal });
        const buffer = encode(packet);
        validate();
        if (signal.aborted) throw Error('键盘输入已停止');
        if (io.focus(hwnd) !== initial) throw Error('输入焦点已改变，请重新观察窗口');
        const sent = io.send(buffer);
        if (!sent) throw Error('Windows 未接受键盘输入，请检查窗口权限');
        started = true;
        onCommit?.();
        if (sent !== packet.length) {
          releasePartial(io, packet, sent);
          throw Error('Windows 仅接受了部分键盘输入');
        }
        handoff?.sent();
      }
      return { performed: true, action: args.action };
    } catch (error) {
      if (!started) throw error;
      const reason = error.name === 'AbortError' ? '键盘输入已停止' : error.message;
      throw Object.assign(Error(reason + '。部分输入可能已生效，请先核对，不要重复执行'), { partialInput: true });
    }
  };
}
