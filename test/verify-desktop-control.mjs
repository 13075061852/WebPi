import assert from 'node:assert/strict';
import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { createDesktopControl, desktopControlTool } from '../src/main/desktop-control.mjs';
import { createDesktopPointer, pointerActions } from '../src/main/desktop-pointer.mjs';

const editor = { hwnd: 1001, title: 'Notepad - secret.txt', processName: 'notepad', processId: process.pid + 1,
  className: 'Notepad', width: 800, height: 600, isForeground: true };
const second = { ...editor, hwnd: 1002, title: 'Another note', isForeground: false };
const rect = { x: -900, y: 40, width: 800, height: 600 };
const visible = { x: -893, y: 40, width: 786, height: 593 };
const destination = { x: 120, y: -30, width: 450, height: 350 };

// Drive the production pointer sequence against virtual input and overlay only.
// Never initialize user32 or send host input, even on Windows.
function virtualPointer(state) {
  const io = {
    point: () => state.cursor,
    move: point => { state.cursor = state.onMove?.(point) ?? point; },
    down: key => state.keys.has(key),
    mouse: (flags, delta) => {
      state.events.push(delta === undefined ? flags : [flags, delta]);
      state.beforeMouse?.(flags);
      if (flags === 2 || flags === 8) state.keys.add(flags === 2 ? 1 : 2);
      if (flags === 4 || flags === 16) state.keys.delete(flags === 4 ? 1 : 2);
    },
    escape: () => state.events.push('escape'),
  };
  return createDesktopPointer(io, {
    draw: frame => {
      state.frames.push({ ...frame, trail: [...frame.trail] });
      state.onDraw?.(frame);
    },
    hide: () => { state.hiddenCursor = true; },
  });
}

function fixture(capture) {
  const calls = [];
  const state = {
    session: 'S1', foreground: editor.hwnd, rect, marked: null, covered: false,
    cursor: { x: -885, y: 52 }, keys: new Set(), events: [], frames: [], destination,
    list: [
      { ...editor, hwnd: 1003, processId: process.pid },
      { ...editor, hwnd: 1004, className: 'Windows.Internal.Shell.TabProxyWindow' },
      second, editor,
    ],
  };
  const desktop = createDesktopControl({
    platform: 'win32', getSessionId: () => state.session,
    createPointer: () => virtualPointer(state),
    ...(capture ? { createCapture: () => bounds => capture(bounds, state) } : {}),
    createWindow: () => ({
      title: hwnd => state.list.find(win => win.hwnd === hwnd)?.title,
      read: win => win.hwnd === state.gone ? null : {
        isForeground: win.hwnd === state.foreground, rect: win.hwnd === second.hwnd ? state.destination : state.rect,
        frame: visible, hidden: state.hidden,
      },
      placement: (win, args, signal) => state.place(win, args, signal),
      show: (hwnd, frame) => { state.marked = { hwnd, frame }; },
      hide: () => { state.marked = null; },
      hit: (hwnd, x, y) => { state.hit = { hwnd, x, y }; return !state.covered && state.blocked !== hwnd; },
    }),
    run: async (args, signal) => {
      calls.push(args);
      const hwnd = Number(args[args.indexOf('-w') + 1]);
      switch (args[0]) {
        case 'list-windows': return state.list;
        case 'inspect': return state.inspect ? state.inspect(signal, hwnd, args) : { windows: [{ hwnd, elements: [] }] };
        case 'focus': state.foreground = hwnd; return {};
        case 'screenshot':
          state.output = args.at(-1);
          fs.writeFileSync(state.output, 'test-image');
          state.duringCapture?.();
          return { hwnd, processId: editor.processId, width: rect.width, height: rect.height };
        case 'invoke': case 'set-value': case 'send-keys': return state.input?.(signal) ?? {};
        default: assert.fail('Unexpected CLI command: ' + args[0]);
      }
    },
  });
  const request = (action, options, signal) => desktop.control(state.session, { action, hwnd: editor.hwnd, ...options }, signal);
  async function call(action, options, signal) {
    const reply = await request(action, options, signal);
    return JSON.parse(reply.content[0].text);
  }
  return { desktop, state, call, calls, request };
}

// Only handles returned by the current list can act. Keep window titles out of list.
{
  const { desktop, call, state, calls } = fixture();
  await assert.rejects(call('inspect'), /list/);
  assert.deepEqual(await call('list'), [
    { hwnd: 1001, processName: 'notepad', isForeground: true },
    { hwnd: 1002, processName: 'notepad', isForeground: false },
  ]);
  assert.equal(state.marked, null);
  for (const hwnd of [1003, 1004, 1005]) await assert.rejects(call('authorize', { hwnd }), /list/);
  assert.equal((await call('inspect')).windows[0].hwnd, 1001);
  assert.deepEqual(state.marked, { hwnd: 1001, frame: visible });
  assert.deepEqual(await call('authorize'), { authorized: true, title: editor.title });
  assert.equal((await call('focus')).focused, true);
  await call('inspect', { hwnd: 1002 });
  assert.equal(state.marked.hwnd, 1002);
  await call('focus', { hwnd: 1002 });
  assert.deepEqual(calls, [['list-windows'], ['inspect', '-w', '1001', '--depth', '5'],
    ['inspect', '-w', '1002', '--depth', '5'], ['focus', '-w', '1002']]);
  state.gone = 1002;
  await assert.rejects(call('inspect', { hwnd: 1002 }), /重新 list/);
  assert.equal(state.marked, null);
  state.gone = null;
  await assert.rejects(call('inspect', { hwnd: 1002 }), /list/);
  assert.equal(calls.length, 4);
  state.list = [...Array.from({ length: 65 }, (_, i) => ({ ...second, hwnd: i + 2000 })),
    { ...second, hwnd: 1200, className: 'Progman', processName: 'explorer' }, editor];
  const listed = await call('list');
  assert.equal(listed[0].hwnd, editor.hwnd);
  assert.deepEqual(listed[1], { hwnd: 1200, desktop: true, processName: 'explorer', isForeground: false });
  await assert.rejects(call('inspect', { hwnd: 2064 }), /list/);
  desktop.revoke();
}

// Exactly one CLI call per input. Reserved prefixes must never become options or response files.
{
  const { call, calls, state, desktop } = fixture();
  await call('list');
  await call('type', { text: '@file x\\y\t\n' });
  await call('type', { text: '中文', inputMode: 'keyboard' });
  await call('key', { key: 'ctrl+a' });
  await call('fill', { selector: 'Note', text: 'abc' });
  await call('invoke', { selector: 'Apply' });
  await assert.rejects(call('fill', { selector: 'Note', text: ' --help' }), /保留字符/);
  await assert.rejects(call('key', { key: 'ctrl+q' }), /快捷键/);
  state.foreground = 1002;
  await assert.rejects(call('type', { text: 'x' }), /失焦/);
  state.hidden = true;
  await assert.rejects(call('inspect'), /不可见/);
  assert.equal(state.marked, null);
  assert.deepEqual(calls, [
    ['list-windows'],
    ['send-keys', 'text=@file\\sx\\\\y\\t\\n', '-w', '1001', '--via', 'post-message'],
    ['send-keys', '中文', '--verbatim', '-w', '1001', '--via', 'send-input'],
    ['send-keys', 'ctrl+a', '-w', '1001', '--via', 'send-input'],
    ['set-value', 'Note', 'abc', '-w', '1001'],
    ['invoke', 'Apply', '-w', '1001', '--action', 'invoke'],
  ]);
  desktop.revoke();
}

// Screenshots and clicks use the full physical rectangle, even on a monitor left of the primary.
{
  const { call, calls, state, desktop } = fixture();
  const click = (x = 16) => call('click', { x, y: 12 });
  await call('list');
  assert.equal((await call('screenshot')).clickable, true);
  assert.equal(fs.existsSync(state.output), false);
  await click();
  assert.deepEqual(state.hit, { hwnd: 1001, x: -884, y: 52 });
  assert.deepEqual(calls, [['list-windows'], ['screenshot', '-w', '1001', '--capture-screen', '--output', state.output]]);
  assert.deepEqual(state.frames.at(-1).point, { x: -884, y: 52 });
  assert.deepEqual(state.frames.filter(frame => frame.phase !== 'move').map(frame => frame.phase), ['aim', 'down', 'click']);
  await assert.rejects(click(), /重新截图/);
  for (const change of [{ rect: { ...rect, x: 0 } }, { foreground: 1002 }, { covered: true }]) {
    await call('screenshot');
    Object.assign(state, change);
    await assert.rejects(click(), /重新截图/);
    Object.assign(state, { rect, foreground: 1001, covered: false });
  }
  await call('screenshot');
  await assert.rejects(click(rect.width), /重新截图/);
  await call('screenshot');
  await call('inspect', { hwnd: 1002 });
  await assert.rejects(click(), /重新截图/);
  assert.equal((await call('screenshot', { hwnd: 1002 })).clickable, false);
  assert.ok(!calls.at(-1).includes('--capture-screen'));
  state.duringCapture = () => { state.foreground = 1002; };
  await assert.rejects(call('screenshot'), /发生变化/);
  assert.equal(fs.existsSync(state.output), false);
  assert.equal(state.marked, null);
  assert.deepEqual(state.events, [2, 4]);
  assert.ok(state.hiddenCursor);
  desktop.revoke();
}

// A PNG header plus a distinct payload for each completed input lets us detect
// a stale pre-action screenshot. No native capture is used by this fixture.
async function virtualCapture(bounds, state) {
  (state.captures ??= []).push({ ...bounds });
  state.duringCapture?.();
  const header = Buffer.alloc(24);
  header.write('89504e470d0a1a0a0000000d49484452', 'hex');
  header.writeUInt32BE(bounds.width, 16);
  header.writeUInt32BE(bounds.height, 20);
  return Buffer.concat([header, Buffer.from('frame-' + state.events.length)]);
}

function checkImage(reply, label) {
  const image = reply.content.find(item => item.type === 'image');
  assert.equal(image?.mimeType, 'image/png');
  assert.equal(Buffer.from(image.data, 'base64').toString('utf8', 24), label);
}

// Foreground capture skips the CLI. A background window cannot be read from
// screen pixels, and switching focus during capture invalidates the image.
{
  const { call, calls, state, desktop, request } = fixture(virtualCapture);
  await call('list');
  checkImage(await request('screenshot'), 'frame-0');
  assert.deepEqual(state.captures, [rect]);
  assert.deepEqual(calls, [['list-windows']]);
  assert.equal((await call('screenshot', { hwnd: second.hwnd })).clickable, false);
  assert.equal(state.captures.length, 1);
  assert.deepEqual(calls.at(-1), ['screenshot', '-w', String(second.hwnd), '--output', state.output]);
  state.duringCapture = () => { state.foreground = second.hwnd; };
  await assert.rejects(call('screenshot'), /变化|失焦/);
  assert.equal(calls.length, 2);
  state.foreground = editor.hwnd;
  await assert.rejects(call('click', { x: 20, y: 20 }), /截图/);
  assert.deepEqual(state.events, []);
  desktop.revoke();
}

// Native capture can fail or return pixels for a different size. Fall back
// to WinApp only if window identity, focus and geometry are still valid.
for (const failure of ['unavailable', 'wrongSize']) {
  const { call, calls, state, desktop } = fixture(async (bounds, state) => {
    if (failure === 'unavailable') throw Error('Capture unavailable');
    return virtualCapture({ ...bounds, width: bounds.width + 1 }, state);
  });
  await call('list');
  const reply = await call('focus', { observeAfter: true });
  assert.ok(reply.focused && reply.observed && reply.clickable);
  assert.deepEqual(calls, [['list-windows'], ['screenshot', '-w', '1001', '--capture-screen', '--output', state.output]]);
  assert.equal(fs.existsSync(state.output), false);
  desktop.revoke();
}

const strokes = ['M 20 20 Q 40 60 60 20', 'E 110 60 20 12'];
// Validate the entire drawing before touching the mouse, even if the mistake
// is on the final stroke. An inspect result alone is not a drawable frame.
{
  const { call, state, desktop } = fixture(virtualCapture);
  const properties = desktopControlTool(() => {}).parameters.properties;
  assert.ok(properties.action.enum.includes('draw'));
  assert.equal(properties.strokes.type, 'array');
  assert.equal(properties.observeAfter.type, 'boolean');
  await call('list');
  await call('inspect');
  await assert.rejects(call('draw', { strokes }), /截图/);
  for (const [invalid, expected] of [
    [[], /40/], [Array(41).fill(strokes[0]), /40/],
    [[strokes[0], 'M 10 10 Q 14 18'], /每笔/],
    [['M 50 50 L 50 50'], /两个/],
    [[strokes[0], 'M 5 5 L 800 599'], /超出/],
    [['M 5 5 Q 30 600 50 50'], /超出/],
    [[strokes[0], 'E 12 40 13 10'], /超出/],
  ]) {
    await call('screenshot');
    await assert.rejects(call('draw', { strokes: invalid }), expected);
  }
  state.list.push({ ...editor, hwnd: 1100, className: 'Progman', processName: 'explorer' });
  state.foreground = 1100;
  await call('list');
  await call('screenshot', { hwnd: 1100 });
  await assert.rejects(call('draw', { hwnd: 1100, strokes }), /桌面/);
  assert.deepEqual(state.events, []);
  assert.equal(state.frames.length, 0);
  desktop.revoke();
}

// Both a click and a multi-stroke drawing can return a fresh, one-use image
// of the same window. The drawing spans a negative monitor origin.
await Promise.all(['draw', 'click'].map(async action => {
  const { call, calls, state, desktop, request } = fixture(virtualCapture);
  const presses = [];
  state.beforeMouse = () => presses.push({ ...state.cursor });
  state.onDraw = frame => {
    if (frame.phase === 'draw') assert.ok(state.keys.has(1), 'draw frames require a held left button');
  };
  await call('list');
  await call('screenshot');
  const args = action === 'draw' ? { strokes } : { x: 20, y: 20 };
  const reply = await request(action, { ...args, observeAfter: true });
  const result = JSON.parse(reply.content[0].text);
  assert.ok(result.performed && result.observed && result.clickable);
  assert.equal(result.action, action);
  if (action === 'draw') {
    assert.ok(result.released && result.samples > strokes.length);
    assert.equal(result.strokeCount, strokes.length);
    assert.ok(state.frames.some(frame => frame.phase === 'draw'));
    assert.deepEqual(state.events, [2, 4, 2, 4]);
    assert.deepEqual(presses.slice(0, 2), [{ x: -880, y: 60 }, { x: -840, y: 60 }]);
    assert.deepEqual(presses[2], presses[3], 'the ellipse must close before lifting');
  } else assert.deepEqual(state.events, [2, 4]);
  checkImage(reply, action === 'draw' ? 'frame-4' : 'frame-2');
  assert.deepEqual(state.captures, [rect, rect]);
  const click = () => call('click', { x: 65, y: 80 });
  await click();
  assert.deepEqual(state.cursor, { x: -835, y: 120 });
  await assert.rejects(click(), /截图/);
  assert.deepEqual(calls, [['list-windows']]);
  assert.ok(!state.keys.size && state.hiddenCursor);
  desktop.revoke();
}));

// Losing focus while capturing a completed click must not replay it or
// authorize the next click using the stale image.
{
  const { call, request, state, desktop } = fixture(virtualCapture);
  await call('list');
  await call('screenshot');
  state.duringCapture = () => { state.foreground = second.hwnd; };
  const reply = await request('click', { x: 20, y: 20, observeAfter: true });
  const result = JSON.parse(reply.content[0].text);
  assert.ok(result.performed);
  assert.equal(result.observed, false);
  assert.ok(!reply.content.some(item => item.type === 'image'));
  state.foreground = editor.hwnd;
  await assert.rejects(call('click', { x: 20, y: 20 }), /截图/);
  assert.deepEqual(state.events, [2, 4]);
  desktop.revoke();
}

// Stop during the first stroke. Release the button and never start stroke two.
await Promise.all(['takeover', 'revoke', 'move', 'focus', 'cover'].map(async cause => {
  const { call, state, desktop } = fixture(virtualCapture);
  await call('list');
  await call('screenshot');
  state.onDraw = frame => {
    if (frame.phase !== 'draw') return;
    if (cause === 'takeover') state.cursor = { x: 420, y: 200 };
    if (cause === 'revoke') desktop.revoke();
    if (cause === 'move') state.rect = { ...rect, y: rect.y + 1 };
    if (cause === 'focus') state.foreground = second.hwnd;
    if (cause === 'cover') state.covered = true;
  };
  await assert.rejects(call('draw', { strokes, observeAfter: true }), /介入|停止|aborted|移动|遮挡|失焦|变化/);
  assert.deepEqual(state.events, [2, 4], cause);
  assert.ok(!state.keys.size && state.hiddenCursor && !state.marked);
  assert.equal(state.captures.length, 1);
  desktop.revoke();
}));

// Window placement uses the listed identity and invalidates both kinds of observations.
{
  const { call, state, desktop } = fixture();
  const actions = desktopControlTool(() => {}).parameters.properties.action.enum;
  for (const action of [...pointerActions, 'window']) assert.ok(actions.includes(action));
  await call('list');
  await call('screenshot');
  state.place = (win, args, signal) => {
    assert.deepEqual(win, { hwnd: editor.hwnd, processId: editor.processId, className: editor.className });
    assert.equal(signal.aborted, false);
    state.hidden = args.windowAction === 'minimize';
    return { action: args.windowAction };
  };
  for (const windowAction of ['move', 'resize', 'maximize', 'minimize', 'restore']) {
    assert.equal((await call('window', { windowAction })).action, windowAction);
    assert.equal(!state.marked, windowAction === 'minimize');
  }
  await assert.rejects(call('drag', { x: 5, y: 5, toX: 50, toY: 50 }), /inspect/);
  await call('screenshot');
  await call('window', { windowAction: 'move' });
  await assert.rejects(call('click', { x: 10, y: 10 }), /截图/);
  assert.deepEqual(state.events, []);
  desktop.revoke();
}

const drag = { x: 15, y: 12, toHwnd: second.hwnd, toX: 32, toY: 31, holdMs: 5, durationMs: 180, dwellMs: 5 };
async function observeBoth(call) {
  assert.deepEqual((await call('inspect', { selector: 'Item' })).origin, rect);
  assert.deepEqual((await call('inspect', { hwnd: second.hwnd })).origin, destination);
}

// Only new visible text on the exact destination counts as evidence. The
// source can be on another monitor, even when the destination has focus.
await Promise.all(['new_text_visible', 'already_visible', 'unconfirmed', 'not_checked', 'missing_baseline'].map(async status => {
  const { call, desktop, state, calls } = fixture();
  state.foreground = second.hwnd;
  await call('list');
  await observeBoth(call);
  assert.deepEqual(calls[1], ['inspect', 'Item', '-w', '1001', '--depth', '5']);
  const expected = '新建项目';
  state.inspect = (_signal, hwnd, args) => {
    assert.equal(hwnd, second.hwnd);
    assert.ok(args.includes('12'));
    if (status === 'missing_baseline' && !state.events.length) return { windows: [] };
    const seen = status === 'already_visible' || (['new_text_visible', 'missing_baseline'].includes(status) && state.events.includes(4));
    return { windows: [
      { hwnd: editor.hwnd, elements: [{ name: expected }] },
      { hwnd, elements: [{ name: expected, isOffscreen: true }, { children: [{ value: seen ? 'Received ' + expected : '' }] }] },
    ] };
  };
  const reply = await call('drag', { ...drag, verifyText: status === 'not_checked' ? undefined : expected });
  assert.equal(reply.verification, status === 'missing_baseline' ? 'unconfirmed' : status);
  assert.equal(reply.verified, status === 'new_text_visible');
  assert.ok(reply.released && reply.samples > 0 && state.hiddenCursor);
  assert.equal(state.marked.hwnd, second.hwnd);
  assert.deepEqual(reply.from, { x: -885, y: 52 });
  assert.deepEqual(reply.to, { x: 152, y: 1 });
  const aim = state.frames.find(frame => frame.phase === 'aim');
  assert.deepEqual(aim.start, reply.from);
  assert.deepEqual(aim.end, reply.to);
  assert.ok(state.frames.some(frame => frame.phase === 'drag' && frame.trail.length));
  assert.equal(state.frames.at(-1).phase, 'drop');
  assert.deepEqual(state.frames.at(-1).point, reply.to);
  await assert.rejects(call('drag', drag), /inspect/);
  assert.deepEqual(state.events, [2, 4]);
  assert.ok(calls.every(args => ['inspect', 'list-windows'].includes(args[0])));
  desktop.revoke();
}));

// Reject stale/partial/covered targets and invalid coordinates before pressing.
{
  const { call, desktop, state } = fixture();
  await call('list');
  await call('inspect');
  await assert.rejects(call('drag', drag), /inspect/);
  await observeBoth(call);
  await assert.rejects(call('drag', { ...drag, toHwnd: 12345 }), /list/);
  await observeBoth(call);
  await assert.rejects(call('drag', { ...drag, toX: destination.width }), /截图/);
  await observeBoth(call);
  await assert.rejects(call('drag', { ...drag, verifyText: '  ' }), /验证文字/);
  await observeBoth(call);
  await assert.rejects(call('drag', { ...drag, durationMs: 1 }), /参数/);
  await observeBoth(call);
  state.blocked = second.hwnd;
  await assert.rejects(call('drag', drag), /遮挡/);
  state.blocked = null;
  await observeBoth(call);
  state.destination = { ...destination, x: 5 };
  await assert.rejects(call('drag', drag), /移动/);
  state.destination = destination;
  state.inspect = () => { state.rect = { ...rect, x: -800 }; return {}; };
  await assert.rejects(call('inspect'), /观察时发生变化/);
  assert.deepEqual(state.events, []);
  desktop.revoke();
}

// An OLE drag may already be active as soon as the user moves the held
// pointer, even before the first programmed movement. Never drop on cancel.
await Promise.all(Object.entries({
  revoke: /aborted|停止/, escape: /介入/, covered: /遮挡/,
  moveWhileHeld: /介入/, offByOne: /介入/, retryUp: /Simulated mouse-up failure/,
}).map(async ([cause, expected]) => {
  const { call, desktop, state } = fixture();
  await call('list');
  await observeBoth(call);
  const args = { ...drag, toX: destination.width - 1 };
  if (cause === 'offByOne') {
    // The system reports the first pixel outside the destination at landing.
    state.onMove = point => point.x === destination.x + args.toX ? { ...point, x: point.x + 1 } : point;
  }
  if (cause === 'retryUp') {
    state.beforeMouse = flags => {
      if (flags !== 4) return;
      state.beforeMouse = undefined;
      throw Error('Simulated mouse-up failure');
    };
  }
  state.onDraw = frame => {
    if (cause === 'moveWhileHeld' && frame.phase === 'down') state.cursor = { x: 800, y: 700 };
    if (frame.phase !== 'drag') return;
    if (cause === 'revoke' || cause === 'retryUp') desktop.revoke();
    if (cause === 'escape') state.keys.add(27);
    if (cause === 'covered') state.blocked = second.hwnd;
  };
  await assert.rejects(call('drag', args), expected);
  assert.deepEqual(state.events, cause === 'retryUp' ? [2, 'escape', 4, 4] : [2, 'escape', 4], cause);
  assert.ok(!state.keys.has(1) && state.hiddenCursor && !state.marked);
  assert.ok(!state.frames.some(frame => frame.phase === 'drop'));
  desktop.revoke();
}));

// Same-window drag can use one foreground screenshot. Non-drag inputs must
// never reuse an inspect observation or a previous input's screenshot.
{
  const { call, desktop, state } = fixture();
  await call('list');
  await call('screenshot');
  const reply = await call('drag', { ...drag, toHwnd: undefined });
  assert.deepEqual(reply.to, { x: rect.x + drag.toX, y: rect.y + drag.toY });
  await call('inspect');
  await assert.rejects(call('right_click', { x: 1, y: 1 }), /截图/);
  await call('screenshot');
  state.keys.add(1);
  await assert.rejects(call('click', { x: 1, y: 1 }), /介入/);
  assert.ok(state.keys.has(1), 'Do not release a user-owned button');
  assert.deepEqual(state.events, [2, 4]);
  desktop.revoke();
}

// These independent devices are virtual. No host GUI or pointer is used.
await Promise.all([
  ['double_click', {}, [2, 4, 2, 4]],
  ['right_click', {}, [8, 16]],
  ['long_press', { holdMs: 300 }, [2, 4]],
  ['hover', { holdMs: 5 }, []],
  ['scroll', { deltaX: -1, deltaY: 2 }, [[0x1000, -120], [0x800, -120], [0x800, -120]]],
].map(async ([action, options, events]) => {
  const { call, desktop, state } = fixture();
  await call('list');
  await call('screenshot');
  assert.ok((await call(action, { ...options, x: 15, y: 12 })).performed);
  assert.deepEqual(state.events, events);
  assert.ok(state.hiddenCursor && !state.keys.size);
  desktop.revoke();
}));

// Background session events must not interfere. Finishing or switching invalidates all handles.
{
  const { call, desktop, state } = fixture();
  const send = (sessionId, type) => desktop.observe('pi:event', { sessionId, event: { type } });
  await call('list');
  await call('inspect');
  send('S2', 'agent_settled');
  send('S1', 'tool_execution_end');
  await assert.rejects(desktop.control('S2', { action: 'revoke' }), /切换/);
  assert.equal(state.marked.hwnd, 1001);
  send('S1', 'agent_settled');
  assert.equal(state.marked, null);
  await assert.rejects(call('inspect'), /list/);
  await call('list');
  await call('inspect');
  state.session = 'S2';
  await assert.rejects(call('inspect'), /list/);
  assert.equal(state.marked, null);
  desktop.revoke();
}

// Native window changes can race WinApp startup and the final success reply.
{
  const { call, desktop, state } = fixture();
  await call('list');
  state.input = async signal => {
    state.foreground = second.hwnd;
    await sleep(160);
    assert.ok(signal.aborted);
  };
  await assert.rejects(call('type', { text: 'stale' }), /先重新观察/);
  assert.equal(state.marked, null);
  state.input = async signal => {
    state.gone = editor.hwnd;
    await sleep(160);
    assert.ok(!signal.aborted);
    return { closed: true };
  };
  assert.ok((await call('invoke', { selector: 'Close' })).closed);
  assert.equal(state.marked, null);
  await assert.rejects(call('inspect'), /list/);
  desktop.revoke();
}

// A vanished keyboard target must interrupt WinApp, even if the old window's
// foreground flag can no longer be read. A late successful reply is stale.
{
  const { call, desktop, state } = fixture();
  await call('list');
  let inputSignal;
  state.input = async signal => {
    inputSignal = signal;
    state.gone = editor.hwnd;
    await sleep(160);
    return { warnings: [] };
  };
  await assert.rejects(call('type', { text: 'stale', inputMode: 'keyboard' }), /先重新观察/);
  assert.equal(inputSignal.aborted, true);
  assert.equal(state.marked, null);
  await assert.rejects(call('inspect'), /list/);
  desktop.revoke();
}

// Stop while the CLI is running. Even a late successful reply must be discarded.
for (const stop of ['revoke', 'abort']) {
  const { call, desktop, state } = fixture();
  const controller = new AbortController();
  const pending = Promise.withResolvers();
  let running;
  state.inspect = signal => { running = signal; return pending.promise; };
  await call('list');
  const operation = call('inspect', {}, controller.signal);
  await assert.rejects(call('list'), /正在执行/);
  if (stop === 'revoke') await call('revoke');
  else controller.abort();
  assert.equal(running.aborted, true);
  assert.equal(state.marked, null);
  pending.resolve({});
  await assert.rejects(operation, /停止/);
  await assert.rejects(call('inspect'), /list/);
  desktop.revoke();
}

// Verify markdown.js separates <a> and <img> data:image URL policy.
{
  const code = fs.readFileSync('src/renderer/js/markdown.js', 'utf8');
  const { mdRender } = new Function('window', 'document', code + '\n;return { mdRender };')(
    {},
    { documentElement: { dataset: { projectCwd: '' } } },
  );
  const imgHtml = mdRender('![pic](data:image/png;base64,AAAA)');
  assert.match(imgHtml, /<img src="data:image\/png;base64,AAAA"/);
  const svgImgHtml = mdRender('![svg](data:image/svg+xml;base64,AAAA)');
  assert.doesNotMatch(svgImgHtml, /<img /, 'SVG data URLs must not be rendered as inline images');
  const linkDataHtml = mdRender('[click](data:image/png;base64,AAAA)');
  assert.doesNotMatch(linkDataHtml, /<a /, 'Links must not accept data: URLs');
  const linkHttpHtml = mdRender('[ok](https://example.com)');
  assert.match(linkHttpHtml, /<a href="https:\/\/example\.com"/);
  const anglePdfHtml = mdRender('[下载 PDF](<C:/Users/demo/My Docs/Q1 & Q2｜手册 (终版).pdf>)', 'C:/Users/demo/__chat__.md');
  assert.match(anglePdfHtml, /<a href="halo-preview:\/\/local\/C%3A\/Users\/demo\/My%20Docs\/Q1%20%26%20Q2%EF%BD%9C%E6%89%8B%E5%86%8C%20\(%E7%BB%88%E7%89%88\)\.pdf"/);
  assert.doesNotMatch(anglePdfHtml, /%26lt%3B|%26gt%3B/, 'Angle-bracket Markdown destinations must not be double-escaped into relative paths');
  const angleXssHtml = mdRender('[bad](<javascript:alert(1)>)');
  assert.doesNotMatch(angleXssHtml, /<a /, 'Angle-bracket links must still enforce URL allowlist');
}

console.log('PASS desktop_control virtual gestures, multi-stroke drawing, capture fallback, observeAfter, drag verification, cancellation, window tracking and markdown URLs');
