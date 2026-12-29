import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mock } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import sharp from 'sharp';
import { createDesktopControl, desktopControlTool } from '../src/main/desktop/desktop-control.mjs';
import { PaintDialogError } from '../src/main/desktop/desktop-engine.mjs';
import { createDropProbe } from '../src/main/desktop/desktop-inspection.mjs';
import { createDesktopAppOpener } from '../src/main/desktop/desktop-app.mjs';
import { createDesktopPointer, pointerActions } from '../src/main/desktop/desktop-pointer.mjs';
import { desktopActivity } from '../src/shared/desktop-activity.mjs';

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

function fixture(capture, engine, frames) {
  const calls = [];
  const state = {
    session: 'S1', foreground: editor.hwnd, focus: 21, rect, marked: null, covered: false, starts: [],
    cursor: { x: -885, y: 52 }, keys: new Set(), events: [], frames: [], destination,
    list: [
      { ...editor, hwnd: 1003, processId: process.pid },
      { ...editor, hwnd: 1004, className: 'Windows.Internal.Shell.TabProxyWindow' },
      second, editor,
    ],
  };
  const desktop = createDesktopControl({
    platform: 'win32', getSessionId: () => state.session,
    engine: engine ?? { list: () => { calls.push(['list']); return state.list; }, dispose() {} },
    uia: {
      async inspect({ hwnd }, depth, selector, signal) {
        calls.push(['inspect', hwnd, depth, selector]);
        return state.inspect ? state.inspect(signal, hwnd, depth) : { windows: [{ hwnd, elements: [] }] };
      },
      async perform({ hwnd }, fields, signal, guard) {
        guard();
        calls.push([fields.op, hwnd, fields]);
        return state.input ? state.input(signal) : { performed: true };
      },
      dispose() {},
    },
    frames: frames ?? {
      prepare() {}, dispose() {}, checkInk() {}, sample() {},
      async capture({ hwnd }, bounds) {
        calls.push(['capture', hwnd, bounds]);
        state.duringCapture?.();
        return { rect: bounds, pixels: await sharp(await png(bounds, state.events.length)).raw().toBuffer() };
      },
      async captureWindow({ hwnd, x, y, width, height }) {
        const bounds = { x, y, width, height };
        calls.push(['captureWindow', hwnd, bounds]);
        state.duringCapture?.();
        return { rect: bounds, pixels: await sharp(await png(bounds, state.events.length)).raw().toBuffer() };
      },
    },
    now: () => state.time ?? performance.now(),
    openApp: createDesktopAppOpener({
      getSystemDirectory: () => 'C:\\Windows\\System32',
      start: async (exe, args) => { state.starts.push({ exe, args }); state.list = [editor]; },
    }),
    createPointer: () => virtualPointer(state),
    createCapture: capture ? () => bounds => capture(bounds, state) : null,
    createKeyboard: () => async ({ args, hwnd, signal, validate }) => {
      assert.equal(hwnd, editor.hwnd);
      assert.equal(signal.aborted, false);
      validate();
      state.events.push([args.action, args.key ?? args.text]);
      state.onInput?.(args);
      return { performed: true, action: args.action };
    },
    createWindow: () => ({
      canCapture: () => !state.protected,
      isHung: hwnd => state.hung === hwnd,
      focus: () => state.focus,
      isGrid: child => child === state.grid,
      inputStamp: () => state.stamp ?? 1234,
      activate: ({ hwnd }, stamp, launched) => {
        assert.equal(stamp, 1234);
        (state.activations ??= []).push({ hwnd, launched });
        if (state.activate) state.activate(hwnd);
        else state.foreground = hwnd;
      },
      title: hwnd => state.list.find(win => win.hwnd === hwnd)?.title,
      read: win => win.hwnd === state.gone ? null : {
        isForeground: win.hwnd === state.foreground, rect: win.hwnd === second.hwnd ? state.destination : state.rect,
        frame: visible, hidden: state.hidden || win.hwnd === state.cloaked || win.hwnd === state.minimized,
        minimized: win.hwnd === state.minimized,
      },
      placement: (win, args, signal) => state.place(win, args, signal),
      show: (hwnd, frame, status) => { state.marked = { hwnd, frame }; state.status = status; },
      hide: () => { state.marked = state.status = null; },
      suspendStatus: area => {
        state.suspended = area;
        return () => { state.suspended = null; };
      },
      hit: (hwnd, x, y) => { state.hit = { hwnd, x, y }; return !state.covered && state.blocked !== hwnd; },
    }),
  });
  const request = (action, options, signal) => desktop.control(state.session,
    { action, ...(action === 'open' ? {} : { hwnd: editor.hwnd }), ...options }, signal);
  async function call(action, options, signal) {
    const reply = await request(action, options, signal);
    return JSON.parse(reply.content[0].text);
  }
  return { desktop, state, call, calls, request };
}

// A Paint dialog must never trigger a second tree traversal or an
// unsolicited screenshot. Its old canvas references are no longer valid.
{
  const paint = { ...editor, className: 'MSPaintApp', processName: 'mspaint' };
  let dialog = false;
  const engine = { list: () => [paint], dispose() {}, inspect() {
    if (dialog) throw new PaintDialogError();
    return [{ type: 'Button', name: 'Colors', x: -890, y: 70, width: 14, height: 10, isEnabled: true, children: [] }];
  } };
  const { call, calls, state, desktop } = fixture(undefined, engine);
  try {
    await call('list');
    const options = { inspectMode: 'basic', observeAfter: true };
    const original = await call('inspect', options);
    const ref = original.windows[0].elements[0].ref;
    assert.ok(ref);
    dialog = true;
    const modal = await call('inspect', options);
    assert.ok(modal.screenshotOnly && modal.clickable && modal.observed);
    assert.deepEqual(modal.windows[0].elements, []);
    assert.ok(!calls.some(([op]) => op === 'inspect'));
    await assert.rejects(call('batch', { steps: [{ action: 'click', ref }] }), /引用已失效/);
    state.inspect = () => { throw new PaintDialogError(); };
    assert.ok((await call('inspect', { observeAfter: true, selector: 'HexTextBox' })).screenshotOnly);
    const count = calls.length;
    await assert.rejects(call('inspect', { inspectMode: 'basic' }), PaintDialogError);
    state.foreground = second.hwnd;
    await assert.rejects(call('inspect', options), PaintDialogError);
    assert.equal(calls.length, count);
    state.foreground = paint.hwnd;
    state.protected = true;
    await assert.rejects(call('inspect', options), /受保护/);
    state.protected = false;
    dialog = false;
    assert.ok((await call('inspect', options)).windows[0].elements[0].ref);
    state.foreground = second.hwnd;
    state.hung = paint.hwnd;
    for (const [action, args] of [['batch', { steps: [{ action: 'key', key: 'enter' }] }],
      ['focus'], ['screenshot'], ['inspect', options], ['fill', { selector: 'HexTextBox', text: 'abcdef' }]]) {
      await assert.rejects(call(action, args), /画图未响应/);
    }
    assert.deepEqual(state.events, []);
    assert.equal(state.activations, undefined);
    assert.ok(!calls.some(([op]) => op === 'captureWindow' || op === 'fill'));
    state.hung = undefined;
    state.foreground = paint.hwnd;
    assert.ok((await call('screenshot')).clickable);
  } finally { desktop.revoke(); }
}

// The opt-in tree produces the same temporary references as full inspection.
// Full and selector-based reads must still expose the full UIA fields.
{
  const visibleButton = { type: 'Button', name: 'Apply', x: -880, y: 60, width: 40, height: 20, isEnabled: true, children: [] };
  let active = true, reads = 0;
  const engine = {
    list: () => [editor], dispose() {},
    state: () => active ? { ...editor, title: 'updated' } : null,
    inspect: (win, depth) => {
      reads++;
      assert.equal(win.hwnd, editor.hwnd);
      assert.equal(depth, 5);
      return active ? [visibleButton] : undefined;
    },
  };
  const { call, desktop, state, calls } = fixture(undefined, engine);
  await call('list');
  assert.equal((await call('authorize')).title, 'updated');
  const basic = await call('inspect', { inspectMode: 'basic', observeAfter: true });
  assert.ok(basic.observed && basic.windows[0].elements[0].ref);
  assert.ok(!calls.some(args => args[0] === 'inspect'));
  const full = { ...visibleButton, selector: 'ApplyButton', value: 'private', ref: 'stale' };
  state.inspect = () => ({ windows: [{ hwnd: editor.hwnd, elements: [
    full, { isPassword: true, name: 'hidden', children: [full] },
    { type: 'Edit', automationId: 'remoteAPI_Key', name: 'secret' }, { isOffscreen: true, name: 'invisible' },
  ] }] });
  for (const options of [{}, { inspectMode: 'full' }, { selector: 'ApplyButton' }]) {
    assert.deepEqual((await call('inspect', options)).windows[0].elements[0], full);
  }
  const subset = await call('inspect', { inspectMode: 'basic', selector: 'ApplyButton' });
  assert.deepEqual(subset.windows[0].elements, [visibleButton]);
  assert.equal(reads, 1);
  active = false;
  assert.deepEqual((await call('inspect', { inspectMode: 'basic' })).windows[0].elements, [visibleButton]);
  assert.equal(reads, 2);
  await assert.rejects(call('inspect', { inspectMode: 'invalid' }), /观察模式/);
  await assert.rejects(call('authorize'), /身份已变化/);
  desktop.revoke();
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
  assert.deepEqual(calls, [['list'], ['inspect', 1001, 5, undefined],
    ['inspect', 1002, 5, undefined]]);
  assert.deepEqual(state.activations, [{ hwnd: 1002, launched: undefined }]);
  state.gone = 1002;
  await assert.rejects(call('inspect', { hwnd: 1002 }), /重新 list/);
  assert.equal(state.marked, null);
  state.gone = null;
  await assert.rejects(call('inspect', { hwnd: 1002 }), /list/);
  assert.equal(calls.length, 3);
  state.list = [...Array.from({ length: 65 }, (_, i) => ({ ...second, hwnd: i + 2000 })),
    { ...second, hwnd: 1200, className: 'Progman', processName: 'explorer' }, editor];
  const listed = await call('list');
  assert.equal(listed[0].hwnd, editor.hwnd);
  assert.deepEqual(listed[1], { hwnd: 1200, desktop: true, processName: 'explorer', isForeground: false });
  await assert.rejects(call('inspect', { hwnd: 2064 }), /list/);
  desktop.revoke();
}

// Hidden shell windows and destroyed handles must not displace restorable apps.
{
  const { call, state, desktop } = fixture();
  state.list.push({ ...second, hwnd: 1010 }, { ...second, hwnd: 1011 });
  state.cloaked = 1010;
  state.gone = 1011;
  state.minimized = second.hwnd;
  assert.deepEqual((await call('list')).map(win => win.hwnd), [editor.hwnd, second.hwnd]);
  await assert.rejects(call('focus', { hwnd: state.cloaked }), /list/);
  desktop.revoke();
}

// Literal prefixes and whitespace must reach UIA unchanged. Keys use the verified keyboard path.
{
  const { call, calls, state, desktop } = fixture();
  await call('list');
  await call('type', { text: '@file x\\y\t\n' });
  await call('type', { text: '中文 Halo 2026!', inputMode: 'keyboard' });
  assert.deepEqual(state.events, [['type', '中文 Halo 2026!']]);
  await assert.rejects(call('type', { text: '中文\nHalo', inputMode: 'keyboard' }), /单行|Enter/);
  await assert.rejects(call('type', { text: 'A\tB', inputMode: 'keyboard' }), /单行|Tab/);
  assert.deepEqual(state.events, [['type', '中文 Halo 2026!']]);
  await call('key', { key: 'ctrl+a' });
  await call('fill', { selector: 'Note', text: 'abc' });
  await call('invoke', { selector: 'Apply' });
  await call('fill', { selector: '@Note', text: ' --help' });
  await assert.rejects(call('fill', { selector: '  ', text: 'test' }), /控件标识/);
  await assert.rejects(call('invoke', { selector: 'a\nb' }), /控件标识/);
  assert.deepEqual(state.events.at(-1), ['key', 'ctrl+a']);
  await assert.rejects(call('key', { key: 'ctrl+q' }), /快捷键/);
  state.foreground = 1002;
  await assert.rejects(call('type', { text: 'x' }), /失焦/);
  state.hidden = true;
  await assert.rejects(call('inspect'), /不可见/);
  assert.equal(state.marked, null);
  assert.deepEqual(calls, [
    ['list'],
    ['type', 1001, { op: 'type', text: '@file x\\y\t\n' }],
    ['fill', 1001, { op: 'fill', selector: 'Note', text: 'abc' }],
    ['invoke', 1001, { op: 'invoke', selector: 'Apply', pattern: 'invoke' }],
    ['fill', 1001, { op: 'fill', selector: '@Note', text: ' --help' }],
  ]);
  desktop.revoke();
}

// Screenshots and clicks use the full physical rectangle, even on a monitor left of the primary.
{
  const { call, calls, state, desktop } = fixture();
  const click = (x = 16) => call('click', { x, y: 12 });
  await call('list');
  assert.equal((await call('screenshot')).clickable, true);
  await click();
  assert.deepEqual(state.hit, { hwnd: 1001, x: -884, y: 52 });
  assert.deepEqual(calls, [['list'], ['capture', 1001, rect]]);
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
  assert.deepEqual(calls.at(-1), ['captureWindow', second.hwnd, destination]);
  state.duringCapture = () => { state.foreground = 1002; };
  await assert.rejects(call('screenshot'), /发生变化/);
  assert.equal(state.marked, null);
  assert.deepEqual(state.events, [2, 4]);
  assert.ok(state.hiddenCursor);
  desktop.revoke();
}

// Real PNGs exercise decoding and small-patch comparisons. Mark a refreshed
// frame with the event count, without consulting a physical display.
function png({ width, height }, red) {
  return sharp({ create: { width, height, channels: 3, background: { r: red, g: 80, b: 160 } } })
    .png({ compressionLevel: 1 }).toBuffer();
}

async function virtualCapture(bounds, state) {
  (state.captures ??= []).push({ ...bounds });
  state.duringCapture?.(bounds);
  return png(bounds, state.red ?? state.events.length);
}

async function checkImage(reply, red, { width, height } = rect) {
  const image = reply.content.find(item => item.type === 'image');
  assert.equal(image?.mimeType, 'image/png');
  const { data, info } = await sharp(Buffer.from(image.data, 'base64')).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height, ...data.subarray(0, 3)], [width, height, red, 80, 160]);
}

// Foreground capture can use the in-process reader. A background window cannot be read from
// screen pixels, and switching focus during capture invalidates the image.
{
  const { call, calls, state, desktop, request } = fixture(virtualCapture);
  await call('list');
  await checkImage(await request('screenshot'), 0);
  assert.deepEqual(state.captures, [rect]);
  assert.deepEqual(calls, [['list']]);
  assert.equal((await call('screenshot', { hwnd: second.hwnd })).clickable, false);
  assert.equal(state.captures.length, 1);
  assert.deepEqual(calls.at(-1), ['captureWindow', second.hwnd, destination]);
  state.duringCapture = () => { state.foreground = second.hwnd; };
  await assert.rejects(call('screenshot'), /变化|失焦/);
  assert.equal(calls.length, 2);
  state.foreground = editor.hwnd;
  await assert.rejects(call('click', { x: 20, y: 20 }), /截图/);
  assert.deepEqual(state.events, []);
  desktop.revoke();
}

// Neither target denial nor a protection change may retry via another backend.
for (const mode of ['denied', 'cold', 'protectedAfter', 'changed', 'unavailable', 'encode']) {
  let reads = 0, closed = false;
  const frames = {
    running: mode !== 'cold', prepare() {}, dispose() { closed = true; },
    async capture(win, bounds) {
      reads++;
      assert.equal(win.hwnd, editor.hwnd);
      assert.deepEqual(bounds, rect);
      if (mode === 'denied') throw Error('窗口不可见或受保护，已停止观察');
      if (mode === 'protectedAfter') state.protected = true;
      if (mode === 'changed') state.foreground = second.hwnd;
      if (mode === 'encode') return { rect, pixels:Buffer.alloc(0) };
    },
  };
  const { call, calls, state, desktop } = fixture(virtualCapture, undefined, frames);
  await call('list');
  state.protected = mode === 'cold';
  if (mode === 'unavailable' || mode === 'encode') {
    assert.ok((await call('screenshot')).clickable);
    assert.equal(calls.length, 1);
    assert.equal(state.captures?.length, 1);
  } else {
    await assert.rejects(call('screenshot'),/受保护|变化/);
    assert.equal(calls.length,1);
    assert.equal(state.captures,undefined);
  }
  assert.equal(reads,mode === 'cold' ? 0 : 1);
  desktop.revoke();
  assert.ok(closed);
}

// Native capture can fail or return pixels for a different size. Fall back
// to the Rust frame reader only if window identity, focus and geometry are still valid.
for (const failure of ['unavailable', 'wrongSize']) {
  const { call, calls, state, desktop } = fixture(async (bounds, state) => {
    if (failure === 'unavailable') throw Error('Capture unavailable');
    return virtualCapture({ ...bounds, width: bounds.width + 1 }, state);
  });
  await call('list');
  const reply = await call('focus', { observeAfter: true });
  assert.ok(reply.focused && reply.observed && reply.clickable);
  assert.deepEqual(calls, [['list'], ['capture', 1001, rect]]);
  desktop.revoke();
}

const details = reply => JSON.parse(reply.content[0].text);
const region = { x: 117, y: 46, width: 180, height: 120 };
const area = { ...region, x: rect.x + region.x, y: rect.y + region.y };
const firstClick = { action: 'click', x: 32, y: 27 };
const nextClick = { action: 'click', x: 122, y: 88 };
const clickSteps = [firstClick, nextClick];

// The very first tool call can find the foreground editor and provide a usable
// frame. Neither arbitrary launch targets nor preselected crops are accepted.
{
  const { call, request, state, calls, desktop } = fixture(virtualCapture);
  const properties = desktopControlTool(() => {}).parameters.properties;
  assert.ok(properties.action.enum.includes('open'));
  assert.deepEqual(properties.app.enum, ['paint', 'notepad', 'calculator']);
  assert.equal(properties.activity.type, 'string');
  assert.equal(properties.steps.items.properties.activity.type, 'string');
  for (const options of [{}, { app: 'cmd' }, { app: 'C:\\somewhere\\notepad.exe' }, { app: 'notepad', region },
    { app: 'notepad', hwnd: editor.hwnd }, { app: 'notepad', args: ['file.txt'] }]) {
    await assert.rejects(call('open', options), /open|应用/);
  }
  assert.deepEqual(calls, []);
  let suspended;
  state.duringCapture = () => { suspended = state.suspended; };
  const first = await request('open', { app: 'notepad', activity: '查看记事本' });
  const opened = details(first);
  assert.equal(opened.hwnd, editor.hwnd);
  assert.equal(opened.app, 'notepad');
  assert.equal(opened.launched, false);
  assert.ok(opened.focused && opened.observed && opened.clickable);
  assert.ok(!first.content[0].text.includes(editor.title));
  await checkImage(first, 0);
  assert.deepEqual(state.starts, []);
  assert.deepEqual(calls, [['list']]);
  assert.deepEqual(suspended, rect);
  assert.equal(state.suspended, null);
  assert.equal(state.status.label, '查看记事本');
  await call('click', firstClick);
  assert.deepEqual(state.events, [2, 4]);
  await assert.rejects(call('focus', { hwnd: second.hwnd }), /list/);
  desktop.revoke();
}

// Never use the host launcher. Its injected stand-in simulates an editor
// becoming visible after start. A repeated request must reuse that window.
{
  const { call, state, desktop } = fixture(virtualCapture);
  state.list = [];
  assert.equal((await call('open', { app: 'notepad' })).launched, true);
  assert.equal((await call('open', { app: 'notepad' })).launched, false);
  assert.deepEqual(state.starts, [{ exe: 'C:\\Windows\\System32\\notepad.exe', args: [] }]);
  assert.equal(state.status.label, '打开记事本');
  desktop.revoke();
}

// A failed restore is a single, non-clickable result, not another launch.
{
  const { call, state, calls, desktop } = fixture(virtualCapture);
  state.foreground = second.hwnd;
  state.minimized = editor.hwnd;
  state.list = [{ ...editor, isForeground: false, isMinimized: true }];
  const attempts = [];
  state.place = (win, args) => { attempts.push([win.hwnd, args.windowAction]); throw Error('restore failed'); };
  const reply = await call('open', { app: 'notepad' });
  assert.equal(reply.hwnd, editor.hwnd);
  assert.deepEqual([reply.focused, reply.observed, reply.clickable], [false, false, false]);
  assert.deepEqual(attempts, [[editor.hwnd, 'restore']]);
  assert.deepEqual(state.starts, []);
  assert.deepEqual(calls, [['list']]);
  assert.equal(state.status, null);
  assert.ok(!state.captures);
  desktop.revoke();
}

// Activation can finish asynchronously. Read the live foreground
// handle instead of resending the command or treating the reply as success.
{
  const { call, state, calls, desktop } = fixture(virtualCapture);
  state.foreground = second.hwnd;
  state.activate = hwnd => {
    setTimeout(() => { state.foreground = hwnd; }, 25);
  };
  await call('list');
  const result = await call('focus', { observeAfter: true });
  assert.ok(result.focused && result.observed && result.clickable);
  assert.deepEqual(calls, [['list']]);
  assert.deepEqual(state.activations, [{ hwnd: editor.hwnd, launched: undefined }]);
  assert.deepEqual(state.captures, [rect]);
  desktop.revoke();
}

// A new app may be created in the background, and lose focus again during
// first paint. Don't take a screenshot of the window that replaced it.
{
  const { call, state, desktop } = fixture(virtualCapture);
  state.list = [];
  state.foreground = second.hwnd;
  state.activate = hwnd => {
    state.foreground = hwnd;
    setTimeout(() => { state.foreground = second.hwnd; }, 10);
  };
  const reply = await call('open', { app: 'notepad' });
  assert.deepEqual(state.activations, [{ hwnd: editor.hwnd, launched: true }]);
  assert.ok(reply.launched && !reply.focused && !reply.clickable && !reply.observed);
  assert.ok(!state.captures);
  assert.equal(state.marked, null);
  desktop.revoke();
}

// Never hand back a clickable screenshot if the user took over mid-capture.
{
  const { call, state, desktop } = fixture(virtualCapture);
  state.duringCapture = () => { state.stamp = 1235; };
  const reply = await call('open', { app: 'notepad' });
  assert.equal(reply.hwnd, editor.hwnd);
  assert.ok(!reply.observed && !reply.clickable);
  assert.match(reply.message, /用户接管/);
  assert.equal(state.marked, null);
  await assert.rejects(call('click', firstClick), /截图/);
  desktop.revoke();
}

// Let the real refresh timer tick with an injected clock. Waiting between
// calls should not leave a completed action on screen or trigger extra I/O.
{
  const { call, state, calls, desktop } = fixture(virtualCapture);
  state.time = 0;
  await call('open', { app: 'notepad' });
  state.time = 7300;
  await sleep(150);
  assert.match(state.status.label, /等待下一步.*7 秒/);
  const prepare = (sessionId, hwnd, activity, fields = { strokes: [] }) => desktop.observe('pi:event', { sessionId, event: {
    type: 'message_update', assistantMessageEvent: { type: 'toolcall_delta', contentIndex: 0,
      partial: { content: [{ name: 'desktop_control', arguments: { action: 'draw', hwnd, activity, ...fields } }] } },
  } });
  prepare('S2', editor.hwnd, '另一个会话');
  prepare('S1', second.hwnd, '另一个窗口');
  prepare('S1', editor.hwnd, '还没写', {});
  prepare('S1', editor.hwnd, '私密内容', { action: 'type' });
  await sleep(150);
  assert.match(state.status.label, /等待下一步/);
  prepare('S1', editor.hwnd, '绘制轮廓');
  await sleep(150);
  assert.equal(state.status.label, '准备绘制轮廓');
  prepare('S1', editor.hwnd, '填写王小明', { action: 'batch', steps: [] });
  await sleep(150);
  assert.equal(state.status.label, '准备连续操作');
  assert.deepEqual(calls, [['list']]);
  await call('type', { text: 'private value', activity: '输入 private value' });
  assert.equal(state.status.label, '输入文字');
  desktop.observe('pi:event', { sessionId: 'S1', event: { type: 'agent_settled' } });
  assert.equal(state.status, null);
}

// Neither an outer label nor a different step can expose an input value.
// A safe override is still useful even when the batch caption is rejected.
{
  const activity = '填写王小明';
  const batch = { action: 'batch', activity, steps: [
    firstClick, { action: 'type', text: '王小明' }, { ...nextClick, activity },
  ] };
  assert.equal(desktopActivity(batch), '连续操作');
  assert.equal(desktopActivity(batch, batch.steps[0]), '点击目标位置');
  assert.equal(desktopActivity(batch, batch.steps[1]), '输入文字');
  assert.equal(desktopActivity({ ...batch, activity: '新增联系人' }, batch.steps[2]), '点击目标位置');
  assert.equal(desktopActivity(batch, { ...firstClick, activity: '选择姓名栏' }), '选择姓名栏');
  assert.equal(desktopActivity({ action: 'open', app: 'notepad', activity: '打开 C:/Docs/工资表.xlsx' }), '打开记事本');
  for (const field of ['selector', 'verifyText', 'waitFor']) {
    assert.equal(desktopActivity({ action: 'click', activity: '点击 NoteInput', [field]: 'noteinput' }), '点击目标位置');
  }
}

// Both native and fallback crops must use image-local coordinates, including
// at the last pixel of the crop on the left monitor.
await Promise.all([false, true].map(async fallback => {
  const { call, request, state, calls, desktop } = fixture(fallback
    ? async () => { throw Error('native capture unavailable'); } : virtualCapture);
  await call('list');
  const shot = await request('screenshot', { region });
  assert.deepEqual(details(shot).region, region);
  assert.equal(details(shot).clickable, true);
  await checkImage(shot, 0, region);
  if (fallback) assert.equal(calls.at(-1)[0], 'capture');
  else assert.deepEqual(state.captures, [area]);
  await call('click', { x: region.width - 1, y: region.height - 1 });
  assert.deepEqual(state.cursor, { x: area.x + region.width - 1, y: area.y + region.height - 1 });
  assert.deepEqual(state.events, [2, 4]);
  desktop.revoke();
}));

// A valid window coordinate can still lie outside the most recent crop.
{
  const { call, state, desktop } = fixture(virtualCapture);
  await call('list');
  for (const invalid of [{ x: -1 }, { width: 0 }, { x: 700 }, { y: 500 }, { height: 3.5 }]) {
    await assert.rejects(call('screenshot', { region: { ...region, ...invalid } }), /区域|截图|范围/);
  }
  assert.ok(!state.captures?.length);
  for (const invalid of [{ x: region.width, y: 1 }, { x: 1, y: region.height }]) {
    await call('screenshot', { region });
    await assert.rejects(call('click', invalid), /坐标|截图|区域/);
  }
  await call('screenshot', { region });
  await assert.rejects(call('batch', { steps: [firstClick, { action: 'click', x: region.width, y: 1 }] }));
  assert.deepEqual(state.events, []);
  desktop.revoke();
}

// An out-of-crop click cannot be silently translated. The first corrected
// input can reuse the image. A supplied region requests the follow-up crop.
{
  const { call, request, state, desktop } = fixture(virtualCapture);
  await call('list');
  const shot = await call('screenshot', { region });
  assert.match(shot.coordinates, /0–179.*0–119.*117, 46/);
  await assert.rejects(call('click', { x: region.x + nextClick.x, y: region.y + nextClick.y }),
    /原图仍可用.*0–179.*0–119.*117, 46/);
  assert.deepEqual(state.events, []);
  assert.deepEqual(state.captures, [area]);
  const next = await request('click', { ...nextClick, region });
  assert.equal(details(next).observed, true);
  assert.deepEqual(details(next).region, region);
  await checkImage(next, 2, region);
  assert.deepEqual(state.captures, [area, area]);
  assert.deepEqual(state.cursor, { x: area.x + nextClick.x, y: area.y + nextClick.y });
  await call('click', firstClick);
  assert.deepEqual(state.events, [2, 4, 2, 4]);
  assert.deepEqual(state.cursor, { x: area.x + firstClick.x, y: area.y + firstClick.y });
  desktop.revoke();
}

// A batch rechecks the actual target neighborhoods within the observed crop.
// Only the initial and final observation may include the whole relevant view.
{
  const { call, state, desktop, calls } = fixture(virtualCapture);
  const pressed = [], captions = [];
  state.beforeMouse = flags => {
    if (flags !== 2 && flags !== 0x800) return;
    pressed.push({ ...state.cursor });
    captions.push(state.status);
  };
  await call('list');
  await call('screenshot', { region });
  const reply = await call('batch', { activity: '查看便笺', observeAfter: true,
    steps: [firstClick, { ...nextClick, action: 'scroll', activity: '浏览下一段', deltaY: 1 },
      { action: 'key', key: 'escape' }, { action: 'key', key: 'enter' }, { action: 'type', text: 'test' }] });
  assert.ok(reply.performed && reply.observed);
  assert.equal(reply.completed, 5);
  assert.deepEqual(pressed, clickSteps.map(({ x, y }) => ({ x: area.x + x, y: area.y + y })));
  assert.deepEqual(captions.map(({ label, point, index, total }) => [label, point, index, total]), [
    ['查看便笺', pressed[0], 1, 5], ['浏览下一段', pressed[1], 2, 5],
  ]);
  assert.deepEqual(state.status, { label: '查看便笺', index: 5, total: 5, point: undefined });
  assert.deepEqual(state.events, [2, 4, [0x800, -120], ['key', 'escape'], ['key', 'enter'], ['type', 'test']]);
  assert.ok(state.captures.some(crop => crop.width < region.width && crop.height < region.height &&
    crop.x + crop.width / 2 === pressed[0].x && crop.y + crop.height / 2 === pressed[0].y));
  assert.deepEqual(calls, [['list']]);
  desktop.revoke();
}

// UIA returns screen coordinates. Inspect and observe once, then click both
// cached controls with a native shortcut and Unicode input between them.
{
  const { call, request, state, calls, desktop } = fixture(virtualCapture);
  const properties = desktopControlTool(() => {}).parameters.properties;
  assert.ok(properties.action.enum.includes('batch'));
  assert.equal(properties.steps.type, 'array');
  assert.equal(properties.steps.maxItems, undefined);
  assert.equal(properties.steps.items.properties.text.maxLength, undefined);
  assert.deepEqual(properties.steps.items.properties.inputMode.enum, ['keyboard']);
  assert.equal(properties.region.type, 'object');
  state.inspect = () => ({ windows: [{ hwnd: editor.hwnd, elements: [{ type: 'Group', children: [
    { type: 'Edit', name: 'Note', x: -850, y: 90, width: 180, height: 30 },
    { type: 'Button', name: 'Apply', x: -650, y: 140, width: 80, height: 28 },
  ] }] }] });
  const pressed = [];
  state.beforeMouse = flags => { if (flags === 2) pressed.push({ ...state.cursor }); };
  await call('list');
  const inspected = await request('inspect', { observeAfter: true });
  const tree = details(inspected);
  assert.ok(tree.observed && tree.clickable);
  await checkImage(inspected, 0);
  const [edit, apply] = tree.windows[0].elements[0].children;
  assert.ok(edit.ref && apply.ref && edit.ref !== apply.ref);
  const text = '批量输入 🌗';
  const steps = [
    { action: 'click', ref: edit.ref }, { action: 'key', key: 'ctrl+a' },
    { action: 'type', text }, { action: 'click', ref: apply.ref },
  ];
  const reply = await request('batch', { steps, observeAfter: true });
  const result = details(reply);
  assert.ok(result.performed && result.observed && result.clickable, JSON.stringify(result));
  assert.equal(result.completed, steps.length);
  assert.equal(result.timingsMs.length, steps.length);
  assert.ok(result.timingsMs.every(ms => Number.isFinite(ms) && ms >= 0));
  assert.deepEqual(pressed, [{ x: -760, y: 105 }, { x: -610, y: 154 }]);
  assert.deepEqual(state.events, [2, 4, ['key', 'ctrl+a'], ['type', text], 2, 4]);
  await checkImage(reply, state.events.length);
  assert.deepEqual(calls.map(args => args[0]), ['list', 'inspect']);
  // A fresh screenshot after the batch must not revive UIA references.
  await assert.rejects(call('batch', { steps }), /引用|inspect/);
  assert.equal(state.events.length, 6);
  const earlier = await call('inspect', { observeAfter: true });
  const old = earlier.windows[0].elements[0].children[0].ref;
  await call('inspect', { observeAfter: true });
  await assert.rejects(call('batch', { steps: [{ action: 'click', ref: old }] }), /引用|inspect/);
  assert.equal(state.events.length, 6);
  desktop.revoke();
}

// A ref belongs to the exact inspect + image pair. A separate screenshot
// replaces that baseline, even at the same HWND, size and absolute location.
{
  const { call, state, desktop, request } = fixture(virtualCapture);
  const button = { type: 'Button', x: -840, y: 80, width: 90, height: 30 };
  state.inspect = () => ({ windows: [{ hwnd: editor.hwnd, elements: [button] }] });
  const getRef = tree => tree.windows[0].elements[0].ref;
  const use = ref => call('batch', { steps: [{ action: 'click', ref }] });
  await call('list');
  assert.equal(getRef(await call('inspect')), undefined);
  const paired = await request('inspect', { observeAfter: true });
  const ref = getRef(details(paired));
  assert.ok(ref);
  await checkImage(paired, 0);
  state.red = 255;
  await checkImage(await request('screenshot'), 255);
  await assert.rejects(use(ref), /引用|inspect/);

  const old = getRef(await call('inspect', { observeAfter: true }));
  assert.ok(old);
  assert.equal(getRef(await call('inspect')), undefined);
  await assert.rejects(use(old), /引用|inspect|观察|截图/);
  state.foreground = second.hwnd;
  const background = await request('inspect', { observeAfter: true });
  assert.ok(!details(background).observed && !background.content.some(item => item.type === 'image'));
  assert.deepEqual(state.events, []);
  assert.equal(state.frames.length, 0);
  desktop.revoke();
}

// The fallback must validate the window wrapper, not just its children.
// A protected root cannot grant refs, act as a baseline or confirm a step.
{
  const button = { type: 'Button', name: 'Ready', x: -800, y: 80, width: 90, height: 30 };
  const { call, state, desktop } = fixture(virtualCapture);
  await call('list');
  for (const flags of [{ isDisabled: true }, { isEnabled: false }]) {
    state.inspect = () => ({ windows: [{ ...editor, ...flags, elements: [{ children: [button] }] }] });
    const tree = await call('inspect', { inspectMode: 'basic', observeAfter: true });
    assert.equal(tree.windows[0].isEnabled, false);
    assert.equal(tree.windows[0].elements[0].children[0].ref, undefined);
  }
  for (const flags of [
    { isPassword: true }, { isOffscreen: true }, { isVisible: false }, { isProtected: true },
    { isSensitive: true }, { processId: editor.processId + 1 }, { className: 'Other' },
  ]) {
    state.inspect = () => ({ windows: [{ ...editor, ...flags, elements: [button] }] });
    await assert.rejects(call('inspect', { inspectMode: 'basic', observeAfter: true }), /观察结果无效/);
    const probe = createDropProbe({ win: editor, text: 'ead', depth: 12, guard() {},
      engine: null, signal: AbortSignal.timeout(5000), inspect: state.inspect });
    assert.equal(await probe(), null);
    await call('screenshot');
    state.events.length = 0;
    const tested = await call('batch', { steps: [{ ...firstClick, waitFor: 'Ready' }, nextClick] });
    assert.ok(!tested.performed && tested.completed === 1);
    assert.match(tested.stoppedReason, /观察结果无效/);
    assert.deepEqual(state.events, [2, 4]);
  }
  desktop.revoke();
}

// Names and provider-supplied ref fields are not identities. A duplicated
// label must not redirect a click to the first matching element.
{
  const { call, state, desktop } = fixture(virtualCapture);
  const control = { type: 'Button', name: 'Apply', ref: '__proto__', x: -800, y: 80, width: 90, height: 30 };
  state.inspect = () => ({ windows: [{ hwnd: editor.hwnd, elements: [
    control, { ...control, x: -600 }, { ...control, isEnabled: false },
  ] }] });
  await call('list');
  const tree = await call('inspect', { observeAfter: true });
  const [first, secondButton, disabled] = tree.windows[0].elements;
  assert.ok(first.ref && secondButton.ref && first.ref !== secondButton.ref);
  assert.notEqual(first.ref, control.ref);
  assert.notEqual(secondButton.ref, control.ref);
  assert.equal(disabled.ref, undefined);
  const result = await call('batch', { steps: [{ action: 'click', ref: secondButton.ref }] });
  assert.equal(result.completed, 1);
  assert.deepEqual(state.cursor, { x: -555, y: 95 });
  assert.deepEqual(state.events, [2, 4]);
  desktop.revoke();
}

// waitFor must not treat text in another window or an offscreen child as a
// receipt. The first click stays a single click while waiting for the second.
{
  const { call, request, state, desktop } = fixture(virtualCapture);
  const probes = [];
  state.inspect = (_signal, hwnd) => {
    probes.push({ hwnd, events: [...state.events] });
    return { windows: [
      { hwnd: second.hwnd, elements: [{ name: 'Ready' }] },
      { hwnd: editor.hwnd, elements: [
        { name: 'Not Ready' }, { name: 'Ready', isVisible: false }, { isVisible: false, children: [{ value: 'Ready' }] },
        { children: [{ name: ' Ready ', isOffscreen: probes.length === 1 }] },
      ] },
    ] };
  };
  await call('list');
  await call('screenshot');
  const reply = await request('batch', { steps: [{ ...firstClick, waitFor: 'Ready' }, nextClick], observeAfter: false });
  assert.ok(details(reply).performed);
  assert.equal(details(reply).completed, 2);
  assert.ok(!reply.content.some(item => item.type === 'image'));
  assert.deepEqual(probes, Array(2).fill({ hwnd: editor.hwnd, events: [2, 4] }));
  assert.deepEqual(state.events, [2, 4, 2, 4]);
  await assert.rejects(call('batch', { steps: clickSteps }), /截图|观察/);
  desktop.revoke();
}

// Even a late "Ready" from an unresponsive inspector cannot authorize Enter.
{
  const { call, state, desktop } = fixture(virtualCapture);
  state.inspect = async signal => {
    await sleep(2050);
    assert.ok(signal.aborted);
    return { windows: [{ hwnd: editor.hwnd, elements: [{ name: 'Ready' }] }] };
  };
  await call('list');
  await call('screenshot');
  const result = await call('batch', { steps: [{ ...firstClick, waitFor: 'Ready' }, { action: 'key', key: 'enter' }] });
  assert.ok(!result.performed && result.completed === 1 && result.timingsMs[0] >= 2000);
  assert.match(result.stoppedReason, /未看到/);
  assert.deepEqual(state.events, [2, 4]);
  desktop.revoke();
}

// A complete keyboard plan needs no image before or between cells. Checking
// at the end is opt-in; the captured pixels must reflect the final keystroke.
{
  const { call, request, state, desktop, calls } = fixture(virtualCapture);
  const steps = [];
  for (let row = 1; row <= 9; row++) {
    for (let n = 1; n <= row; n++) {
      steps.push({ action: 'type', text: n + '×' + row + '=' + n * row, inputMode: 'keyboard' },
        { action: 'key', key: n === row ? 'enter' : 'right' });
    }
  }
  const expected = steps.map(step => [step.action, step.text ?? step.key]);
  await call('list');
  await assert.rejects(call('batch', { steps: [...steps, { action: 'key', key: 'ctrl+v' }] }), /快捷键/);
  assert.deepEqual(state.events, [], 'Even the last step must be validated before the first key');
  const batch = await request('batch', { steps, observeAfter: true });
  assert.ok(details(batch).performed && details(batch).observed);
  assert.equal(details(batch).completed, 90);
  assert.deepEqual(state.events, expected);
  assert.deepEqual(state.captures, [rect]);
  await checkImage(batch, 90);

  state.captures.length = state.events.length = 0;
  const long = '中文'.repeat(2050) + 'a' + '\u0301'.repeat(40);
  const plain = await request('batch', { steps: [{ action: 'type', text: long }] });
  assert.equal(details(plain).performed, true);
  assert.ok(!plain.content.some(item => item.type === 'image'));
  assert.deepEqual(state.events, [['type', long]]);
  assert.deepEqual(state.captures, []);

  state.events.length = 0;
  state.onInput = () => { if (state.events.length === 25) state.focus++; };
  const partial = await call('batch', { steps });
  assert.equal(partial.performed, false);
  assert.equal(partial.completed, 25);
  assert.match(partial.stoppedReason, /焦点/);
  assert.deepEqual(state.events, expected.slice(0, 25), 'No duplicate prefix or keys sent to another field');
  assert.deepEqual(state.captures, []);
  assert.deepEqual(calls, [['list']], 'No implicit inspection, paste or window input');
  desktop.revoke();
}

// Simulate a long keyboard plan without making CI wait for real seconds.
// The old 15-second cutoff would stop before the final key.
{
  const { call, state, desktop } = fixture(virtualCapture);
  await call('list');
  state.time = performance.now();
  const clock = mock.method(performance, 'now', () => state.time);
  try {
    state.onInput = () => { state.time += 8100; };
    const result = await call('batch', { steps: [
      { action: 'type', text: '一一得一' }, { action: 'key', key: 'right' }, { action: 'type', text: '一二得二' },
    ] });
    assert.equal(result.performed, true);
    assert.equal(result.completed, 3);
    assert.ok(result.timingsMs[0] + result.timingsMs[1] > 15000);
    assert.deepEqual(state.events, [['type', '一一得一'], ['key', 'right'], ['type', '一二得二']]);
    assert.deepEqual(state.captures ?? [], []);
  } finally {
    clock.mock.restore();
    desktop.revoke();
  }
}

// A keyboard-only batch still binds the last known child. A new field
// under the same foreground HWND must not silently inherit the next text.
{
  const { call, state, desktop } = fixture(virtualCapture);
  await call('list');
  const type = text => call('batch', { steps: [{ action: 'type', text }] });
  assert.equal((await type('第一格')).performed, true);
  state.focus++;
  const blocked = await type('第二格');
  assert.equal(blocked.performed, false);
  assert.equal(blocked.completed, 0);
  assert.match(blocked.stoppedReason, /焦点/);
  assert.deepEqual(state.events, [['type', '第一格']]);
  assert.deepEqual(state.captures ?? [], []);
  await call('screenshot');
  assert.equal((await type('第二格')).performed, true);
  assert.deepEqual(state.events, [['type', '第一格'], ['type', '第二格']]);
  assert.deepEqual(state.captures, [rect]);
  desktop.revoke();
}

// Tab can stay inside one native worksheet HWND. The exception does not
// apply to another Excel control or a similarly named child in another app.
await Promise.all(['grid', 'other-child', 'other-app'].map(async target => {
  const { call, state, desktop } = fixture(virtualCapture);
  if (target !== 'other-app') state.list = [{ ...editor, processName: 'EXCEL', className: 'XLMAIN' }];
  if (target !== 'other-child') state.grid = state.focus;
  await call('list');
  const result = await call('batch', { steps: [
    { action: 'key', key: 'tab' }, { action: 'type', text: '下一格' },
  ] });
  assert.equal(result.performed, target === 'grid', target);
  assert.equal(result.completed, target === 'grid' ? 2 : 1);
  assert.deepEqual(state.events, target === 'grid'
    ? [['key', 'tab'], ['type', '下一格']] : [['key', 'tab']]);
  desktop.revoke();
}));

// A same-window field change must not redirect text. Only an explicit
// focus action can acquire a new target for the next keyboard operation.
await Promise.all(['stale', 'redirected', 'tab', 'unconfirmed'].map(async cause => {
  const { call, state, desktop } = fixture(virtualCapture);
  await call('list');
  await call('screenshot');
  if (cause === 'stale') state.focus++;
  if (cause === 'redirected' || cause === 'tab') state.onInput = () => state.focus++;
  const key = cause === 'tab' || cause === 'unconfirmed' ? 'tab' : 'ctrl+a';
  const result = await call('batch', { steps: [{ action: 'key', key }, { action: 'type', text: 'test' }] });
  assert.equal(result.performed, cause === 'tab', cause);
  assert.equal(result.completed, cause === 'stale' ? 0 : cause === 'tab' ? 2 : 1);
  assert.equal(state.events.some(event => event[0] === 'type'), cause === 'tab');
  desktop.revoke();
}));

// Reject invalid sequences before sending even the first valid click.
{
  const { call, state, desktop } = fixture(virtualCapture);
  const batch = steps => call('batch', { steps });
  await assert.rejects(batch(clickSteps), /list/);
  await call('list');
  await assert.rejects(batch(clickSteps), /截图|观察/);
  for (const invalid of [
    [], [firstClick, null], [firstClick, { action: 'drag' }],
    [firstClick, {}], [firstClick, Object.create(null)], [firstClick, Object.create(nextClick)],
    [firstClick, Object.assign(Object.create({ x: 122, y: 88 }), { action: 'click' })],
    [firstClick, , nextClick], [firstClick, { ...nextClick, constructor: 'click' }],
    [firstClick, JSON.parse('{"action":"click","x":12,"y":31,"__proto__":{}}')],
    [firstClick, { action: 'click', ref: '__proto__' }], [firstClick, { action: 'constructor' }],
    [firstClick, { action: 'click', ref: 'unknown' }], [firstClick, { action: 'click', x: 2 }],
    [firstClick, { ...nextClick, ref: 'ambiguous' }], [firstClick, { ...nextClick, waitFor: ' ' }],
    [firstClick, { ...nextClick, action: 'scroll', deltaY: 11 }],
    [firstClick, { action: 'type', text: 'test', inputMode: 'window' }],
    [firstClick, { action: 'key', key: 'tab', inputMode: 'keyboard' }],
    [firstClick, { action: 'type', text: 'bad\ninput' }], [firstClick, { action: 'key', key: 'alt+f4' }],
  ]) {
    await call('screenshot');
    await assert.rejects(batch(invalid), Error, 'Expected rejection before input: ' + JSON.stringify(invalid));
    assert.deepEqual(state.events, [], 'No earlier step may run before a malformed step is rejected');
  }
  await call('screenshot');
  state.foreground = second.hwnd;
  await assert.rejects(batch(clickSteps), /截图|前台|焦点|失焦|观察/);
  state.foreground = editor.hwnd;
  await call('screenshot');
  state.gone = editor.hwnd;
  await assert.rejects(batch(clickSteps), /窗口|list/);
  assert.deepEqual(state.events, []);
  assert.equal(state.frames.length, 0);
  desktop.revoke();
}

// A changed target is a partial result. Never replay an earlier click or
// silently continue typing into a different window.
await Promise.all(['before', 'aim', 'pixels', 'focus', 'move', 'cover'].map(async cause => {
  const { call, state, desktop } = fixture(virtualCapture);
  await call('list');
  await call('screenshot');
  if (cause === 'before') state.red = 255;
  state.onDraw = frame => {
    if (cause === 'aim' && frame.phase === 'aim') state.red = 255;
    if (frame.phase !== 'click') return;
    if (cause === 'pixels') state.red = 255;
    if (cause === 'focus') state.foreground = second.hwnd;
    if (cause === 'move') state.rect = { ...rect, y: rect.y + 1 };
    if (cause === 'cover') state.covered = true;
  };
  const result = await call('batch', { steps: [...clickSteps, { action: 'type', text: 'not sent' }] });
  assert.equal(result.performed, false, cause);
  const noInput = cause === 'before' || cause === 'aim';
  assert.equal(result.completed, noInput ? 0 : 1, cause);
  assert.equal(result.timingsMs.length, result.completed);
  assert.ok(result.stoppedReason, cause);
  assert.deepEqual(state.events, noInput ? [] : [2, 4], cause);
  assert.ok(!state.keys.size);
  desktop.revoke();
}));

// User cancellation and session switches must reject the pending request
// instead of returning a successful or resumable sequence to the model.
await Promise.all(['abort', 'switch'].map(async cause => {
  const { call, state, desktop } = fixture(virtualCapture);
  const controller = new AbortController();
  await call('list');
  await call('screenshot');
  state.onDraw = frame => {
    if (frame.phase !== 'down') return;
    if (cause === 'abort') controller.abort();
    else state.session = 'S2';
  };
  await assert.rejects(call('batch', { steps: clickSteps }, controller.signal), /停止|切换|abort/i);
  assert.deepEqual(state.events, [2, 4]);
  assert.equal(state.status, null);
  assert.ok(!state.keys.size && !state.marked);
  await assert.rejects(call('inspect'), /list/);
  desktop.revoke();
}));

const strokes = ['M 20 20 Q 40 60 60 20', 'E 110 60 20 12'];
// Planning a drawing can outlast a click's lease. After 73 seconds only a
// pixel-identical view permits drawing. After two minutes it cannot be reused.
await Promise.all(['same', 'changed', 'expired', 'click', 'timeout', 'takeover'].map(async scenario => {
  const { call, state, desktop } = fixture(virtualCapture);
  state.time = 0;
  await call('list');
  await call('screenshot', { region });
  state.time = scenario === 'expired' ? 120_001 : 73_000;
  if (scenario === 'changed') state.red = 1;
  if (scenario === 'timeout') state.duringCapture = () => { state.time = 120_001; };
  if (scenario === 'takeover') state.duringCapture = () => { state.cursor = { x: 300, y: 15 }; };
  if (scenario === 'same') {
    const captions = [];
    state.beforeMouse = flag => { if (flag === 2) captions.push(state.status); };
    const result = await call('draw', { strokes, activity: '绘制大象轮廓' });
    assert.equal(result.strokeCount, 2);
    assert.deepEqual(captions.map(({ label, index, total }) => [label, index, total]), [
      ['绘制大象轮廓', 1, 2], ['绘制大象轮廓', 2, 2],
    ]);
    assert.deepEqual(captions[0].point, { x: area.x + 20, y: area.y + 20 });
    assert.deepEqual(state.events, [2, 4, 2, 4]);
  } else {
    if (scenario === 'click') await assert.rejects(call('click', firstClick), /截图/);
    else if (scenario === 'takeover') await assert.rejects(call('draw', { strokes }), /介入/);
    else await assert.rejects(call('draw', { strokes }), scenario === 'changed' ? /画面已变化/ : /截图/);
    assert.deepEqual(state.events, []);
    assert.deepEqual(state.frames, []);
  }
  assert.deepEqual(state.captures, ['expired', 'click'].includes(scenario) ? [area] : [area, area]);
  desktop.revoke();
}));

// Validate the entire drawing before touching the mouse, even if the mistake
// is on the final stroke. An inspect result alone is not a drawable frame.
{
  const { call, state, desktop } = fixture(virtualCapture);
  const properties = desktopControlTool(() => {}).parameters.properties;
  assert.ok(properties.action.enum.includes('draw'));
  assert.equal(properties.strokes.type, 'array');
  assert.equal(properties.strokes.maxItems, undefined);
  assert.equal(properties.strokes.items.maxLength, undefined);
  assert.equal(properties.observeAfter.type, 'boolean');
  await call('list');
  await call('inspect');
  await assert.rejects(call('draw', { strokes }), /截图/);
  for (const [invalid, expected] of [
    [[], /笔/], [[...Array(45).fill(strokes[0]), 'INVALID'], /每笔/],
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
  await checkImage(reply, state.events.length);
  assert.deepEqual(state.captures, [rect, rect]);
  const click = () => call('click', { x: 65, y: 80 });
  await click();
  assert.deepEqual(state.cursor, { x: -835, y: 120 });
  await assert.rejects(click(), /截图/);
  assert.deepEqual(calls, [['list']]);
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
{
  const { call, state, desktop } = fixture(virtualCapture);
  await call('list');
  await call('screenshot', { region });
  const local = await call('drag', { ...drag, toHwnd: editor.hwnd });
  assert.deepEqual(local.from, { x: area.x + drag.x, y: area.y + drag.y });
  assert.deepEqual(local.to, { x: area.x + drag.toX, y: area.y + drag.toY });
  await call('screenshot', { region });
  await call('draw', { strokes: ['M 20 20 L 50 25'] });
  assert.deepEqual(state.cursor, { x: area.x + 50, y: area.y + 25 });
  desktop.revoke();
}
async function observeBoth(call) {
  assert.deepEqual((await call('inspect', { selector: 'Item' })).origin, rect);
  assert.deepEqual((await call('inspect', { hwnd: second.hwnd })).origin, destination);
}

// An initially unavailable provider may fall back. Once we have a baseline,
// a later outage cannot change the provider, turn into success or repeat input.
await Promise.all(['native', 'fallback', 'lost', 'changed', 'already'].map(async mode => {
  let probes = 0;
  const engine = {
    list: () => [editor, second], dispose() {},
    verifyText: (win, text, depth) => {
      assert.equal(win.hwnd, second.hwnd);
      assert.equal(text, ' 文件 ');
      assert.equal(depth, 29);
      probes++;
      if (mode === 'changed') throw Error('目标窗口在等待期间发生变化，请重新观察');
      if (mode === 'fallback' || (mode === 'lost' && probes > 1)) return;
      return mode === 'already' || probes > 1;
    },
  };
  const { desktop, call, state } = fixture(undefined, engine);
  await call('list');
  await call('inspect');
  await call('inspect', { hwnd: second.hwnd, depth: 29 });
  let fullReads = 0;
  state.inspect = () => ({ windows: [{ hwnd: second.hwnd, elements: [
    { name: ++fullReads > 1 ? '收到 文件 1' : '未收到' },
  ] }] });
  const drop = call('drag', { ...drag, verifyText: ' 文件 ' });
  if (mode === 'changed') {
    await assert.rejects(drop, /重新观察/);
    assert.deepEqual(state.events, []);
  } else {
    const reply = await drop;
    assert.equal(reply.verification, mode === 'already' ? 'already_visible' : mode === 'lost' ? 'unconfirmed' : 'new_text_visible');
    assert.deepEqual(state.events, [2, 4]);
  }
  assert.equal(probes, ['lost', 'native'].includes(mode) ? 2 : 1);
  assert.equal(fullReads, mode === 'fallback' ? 2 : 0);
  desktop.revoke();
}));

// Only new visible text on the exact destination counts as evidence. The
// source can be on another monitor, even when the destination has focus.
await Promise.all(['new_text_visible', 'already_visible', 'unconfirmed', 'not_checked', 'missing_baseline'].map(async status => {
  const { call, desktop, state, calls } = fixture();
  state.foreground = second.hwnd;
  await call('list');
  await observeBoth(call);
  assert.deepEqual(calls[1], ['inspect', 1001, 5, 'Item']);
  const expected = '新建项目';
  state.inspect = (_signal, hwnd, depth) => {
    assert.equal(hwnd, second.hwnd);
    assert.equal(depth, 12);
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
  assert.ok(calls.every(args => ['inspect', 'list'].includes(args[0])));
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

// Native window changes can race UIA dispatch and the final success reply.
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

// A vanished keyboard target must interrupt the helper, even if the old window's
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
  await assert.rejects(call('type', { text: 'stale', inputMode: 'window' }), /先重新观察/);
  assert.equal(inputSignal.aborted, true);
  assert.equal(state.marked, null);
  await assert.rejects(call('inspect'), /list/);
  desktop.revoke();
}

// Stop while the helper is running. Even a late successful reply must be discarded.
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
  assert.equal(state.status, null);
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

console.log('PASS desktop_control open, activity, timed frame checks, regional PNGs, batch input, control refs, waitFor, interruptions, gestures, drawing, drag verification, window tracking and markdown URLs');
