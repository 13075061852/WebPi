// Windows x64 interactive. Optional --baseline <trusted pre-change source tree>.
// Keep the fixture, data, geometry, controller guards and output checks fixed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import koffi from 'koffi';
import { createDesktopControl } from '../../src/main/desktop/desktop-control.mjs';
import { createDesktopPointer } from '../../src/main/desktop/desktop-pointer.mjs';
import { createDesktopUia } from '../../src/main/desktop/desktop-uia.mjs';
import { createDesktopWindow } from '../../src/main/desktop/desktop-window.mjs';
import { until } from './desktop-target.mjs';

assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
const { values: { baseline } } = parseArgs({ options: { baseline: { type: 'string' } } });
const tools = process.env.HALO_PACKAGED_EXE && path.join(path.dirname(process.env.HALO_PACKAGED_EXE), 'resources/desktop-tools');
const native = tools ? path.join(tools, 'halo-desktop.exe') : path.resolve('build/generated/halo-desktop.exe');
const results = path.resolve('test/results'), suffix = tools ? '-packaged' : '';
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const current = { createDesktopControl, createDesktopUia, createDesktopWindow, file: native };
const source = name => path.resolve(baseline || '.', 'src/main/desktop', 'desktop-' + name + '.mjs');
const load = name => import(pathToFileURL(source(name)).href);
const previous = baseline && {
  createDesktopControl: (await load('control')).createDesktopControl,
  createDesktopUia: (await load('uia')).createDesktopUia,
  createDesktopWindow: (await load('window')).createDesktopWindow,
  file: path.resolve(baseline, 'build/generated/halo-desktop.exe'),
};
const rounds = 7, depth = 5;
const report = {
  at: new Date().toISOString(), rounds, depth, node: process.version, packagedHelpers: !!tools,
  baseline: baseline ? 'snapshot' : null, hashes: {
    ...(previous && { before: sha(source('control')), previousBridge: sha(source('uia')), previousNative: sha(previous.file) }),
    after: sha('src/main/desktop/desktop-control.mjs'), bridge: sha('src/main/desktop/desktop-uia.mjs'), native: sha(native) },
  method: 'Controller wall time in ms. Same visible HWND, isolated list and status overlay. One new Rust pipe per case per version, first calls separate, then alternating order. Independent WinForms state checks outside timings.',
  cases: [], fallbacks: 0, clicks: 0,
};
const user = koffi.load('user32.dll');
const setDpi = user.func('intptr_t SetThreadDpiAwarenessContext(intptr_t)');
const owner = user.func('uint GetWindowThreadProcessId(uintptr_t, void*)');
const getClass = user.func('int GetClassNameW(uintptr_t, void*, int)');
const foreground = user.func('uintptr_t GetForegroundWindow()');
const system = process.env.SystemRoot || 'C:\\Windows';
const shell = path.join(system, 'System32/WindowsPowerShell/v1.0');
const temp = fs.realpathSync.native(os.tmpdir());
const dir = fs.mkdtempSync(path.join(temp, 'halo-uia-'));
const env = { SystemRoot: system, WINDIR: system, ComSpec: path.join(system, 'System32/cmd.exe'),
  PATH: [shell, path.join(system, 'System32')].join(path.delimiter), USERPROFILE: dir, HOME: dir,
  TEMP: dir, TMP: dir, LOCALAPPDATA: dir, APPDATA: dir, GIT_CONFIG_NOSYSTEM: '1', PI_OFFLINE: '1',
  PSModuleAnalysisCachePath: path.join(dir, 'module-cache') };
const state = () => JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
const signal = AbortSignal.timeout(120000);
let child, exit, win, seq = 0;
const commandFile = path.join(dir, 'command.txt');
function guard() {
  signal.throwIfAborted();
  const pid = new Uint32Array(1);
  assert.ok(child.exitCode === null && owner(win.hwnd, pid) && pid[0] === child.pid &&
    foreground() === win.hwnd, 'Fixture lost focus or identity');
}
async function expectState(check, label) {
  await until(() => { guard(); return check(state()); }, label);
}
async function command(name) {
  guard();
  const line = name + ' ' + ++seq;
  fs.writeFileSync(commandFile, line);
  await expectState(s => s.ack === line, name);
}

async function start() {
  child = spawn(path.join(shell, 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy',
    'Bypass', '-File', path.resolve('test/fixtures/desktop-uia.ps1'), '-Directory', dir],
  { cwd: dir, env, windowsHide: true, stdio: 'inherit' });
  exit = once(child, 'exit');
  await until(() => {
    assert.equal(child.exitCode, null, 'Fixture exited early');
    return state().hwnd > 0;
  }, 'WinForms target');
  const { hwnd, fieldHwnd, width, height } = state();
  const pid = new Uint32Array(1), name = Buffer.alloc(512);
  const n = getClass(hwnd, name, 256);
  assert.ok(n && owner(hwnd, pid) && pid[0] === child.pid);
  win = { hwnd, width, height, processId: child.pid, className: name.toString('utf16le', 0, n * 2),
    title: 'Fixture', isForeground: true };
  const target = createDesktopWindow();
  if (foreground() !== hwnd) {
    target.activate(win, target.inputStamp(), true);
    await sleep(250);
  }
  if (foreground() !== hwnd) {
    // The hidden launcher may not get activation permission. During setup only,
    // click the test's blank edit after checking the child and root HWNDs.
    const bounds = user.func('int GetWindowRect(uintptr_t, void*)');
    const hit = user.func('uintptr_t WindowFromPoint(int64_t)');
    const rect = new Int32Array(4);
    assert.ok(owner(fieldHwnd, pid) && pid[0] === child.pid && bounds(fieldHwnd, rect));
    const from = { x: Math.floor((rect[0] + rect[2]) / 2), y: Math.floor((rect[1] + rect[3]) / 2) };
    const validate = () => assert.ok(child.exitCode === null && owner(fieldHwnd, pid) && pid[0] === child.pid &&
      target.hit(hwnd, from.x, from.y) && hit((BigInt(from.y) << 32n) | BigInt(from.x >>> 0)) === fieldHwnd,
    'Fixture edit is obscured or replaced');
    await createDesktopPointer().perform({ args: { action: 'click' }, from, validate, signal: AbortSignal.timeout(2000) });
  }
  await until(() => foreground() === hwnd && target.focus(hwnd) === fieldHwnd, 'focused edit control');
}

// No desktop-wide enumeration, real keyboard injection, or user profiles.
async function controller(version) {
  const samples = [];
  const bridge = version.createDesktopUia({ file: version.file, onSample: sample => samples.push(sample) });
  const window = version.createDesktopWindow();
  // Even when the baseline still has a secondary backend, never execute it.
  const requireNative = op => async (...args) => {
    guard();
    const value = await bridge[op](...args);
    if (value === undefined) {
      report.fallbacks++;
      throw Error('No native result for ' + op);
    }
    return value;
  };
  const tool = version.createDesktopControl({
    getSessionId: () => 'fixture',
    engine: { list: async () => { guard(); return [win]; }, dispose() {} },
    uia: { ...bridge, inspect: requireNative('inspect'), perform: requireNative('perform') },
    createWindow: () => ({ ...window, show() {}, hide() {} }),
  });
  try {
    await tool.control('fixture', { action: 'list' }, signal);
  } catch (error) { tool.revoke(); throw error; }
  async function run(args, blocked = false) {
    guard();
    if (args.action === 'type') {
      const actual = state();
      const field = actual.bodyFocused ? actual.bodyHwnd : actual.focused && actual.fieldHwnd;
      assert.ok(field && window.focus(win.hwnd) === field);
    }
    const count = samples.length;
    const started = performance.now();
    const task = tool.control('fixture', { hwnd: win.hwnd, ...args }, signal);
    if (blocked) {
      await assert.rejects(task);
      guard();
      assert.equal(samples.length, count + 1);
      assert.ok(!samples.at(-1).ok && !samples.at(-1).committed);
      return;
    }
    const output = await task;
    const ms = +(performance.now() - started).toFixed(3);
    guard();
    assert.equal(samples.length, count + 1, 'Expected exactly one native request');
    const sample = samples.at(-1);
    assert.equal(sample.op, args.action === 'inspect' ? 'inspectFull' : args.action);
    assert.equal(sample.ok, true, sample.error);
    assert.equal(!!sample.committed, args.action !== 'inspect');
    return { ms, value: JSON.parse(output.content[0].text) };
  }
  return { run, samples, revoke: tool.revoke };
}

function flatten(nodes = []) {
  return nodes.flatMap(node => [node, ...flatten(node.children)]);
}
function inspect(value, scoped) {
  assert.ok(!JSON.stringify(value).includes('unpublished-fixture'), 'Password was exposed');
  const row = value.windows[0];
  assert.equal(row.hwnd, win.hwnd);
  assert.equal(row.coordinateSpace, 'physical-screen-pixels');
  const nodes = flatten(row.elements);
  assert.equal(row.elementCount, nodes.length);
  if (scoped) assert.equal(nodes.length, 1);
  const fields = ['type', 'name', 'automationId', 'className', 'selector', 'isEnabled', 'isOffscreen',
    'x', 'y', 'width', 'height', 'isInvokable', 'isEditable', 'value'];
  return (scoped ? ['NoteInput'] : ['NoteInput', 'ApplyButton']).map(id => {
    const item = nodes.find(node => node.automationId === id);
    assert.equal(item?.selector, id);
    assert.ok(item.isEnabled && !item.isOffscreen && item.width > 0 && item.height > 0);
    if (id === 'NoteInput') {
      assert.ok(item.isEditable);
      assert.equal(item.value, state().text);
    } else assert.ok(item.isInvokable);
    return Object.fromEntries(fields.map(key => [key, item[key]]));
  });
}
async function measure(name, args, validate) {
  const methods = {};
  try {
    if (previous) methods.before = await controller(previous);
    methods.after = await controller(current);
    const keys = Object.keys(methods);
    const row = { name, ...Object.fromEntries(keys.map(key => [key, { samples: [] }])) };
    for (let i = -1; i < rounds; i++) {
      const values = [];
      for (const key of i % 2 === 0 ? [...keys].reverse() : keys) {
        if (args.action === 'fill' || args.action === 'type') await command('reset');
        const { ms, value } = await methods[key].run(args);
        if (i < 0) row[key].first = ms;
        else row[key].samples.push(ms);
        values.push(await validate(value));
      }
      if (previous) assert.deepEqual(values[0], values[1], name + ' compatibility');
    }
    for (const key of Object.keys(methods)) {
      const sorted = [...row[key].samples].sort((a, b) => a - b);
      row[key].median = sorted[Math.floor(rounds / 2)];
      row[key].p95 = sorted[Math.ceil(rounds * 0.95) - 1];
    }
    report.cases.push(row);
    console.log(name, 'median ms', Object.fromEntries(keys.map(key => [key, row[key].median])));
  } finally { for (const method of Object.values(methods)) method.revoke(); }
}
async function input(action, text) {
  const args = action === 'fill' ? { action, text, selector: 'NoteInput' } : { action, text };
  await measure(action, args, async value => {
    assert.equal(value.performed, true);
    await expectState(s => s.text === text, action + ' exact echo');
    return value;
  });
}
// Deliberately interrupt a pending operation between its two protocol messages.
// The only focus change occurs within the same test window and process.
async function interrupt(changeFocus) {
  await command('focus');
  const initial = state();
  const focus = createDesktopWindow().focus;
  assert.equal(focus(win.hwnd), initial.fieldHwnd);
  const helper = spawn(native, ['--uia'], { cwd: path.dirname(native), windowsHide: true,
    timeout: 8000, stdio: ['pipe', 'pipe', 'inherit'], env });
  const done = once(helper, 'exit');
  const lines = createInterface({ input: helper.stdout })[Symbol.asyncIterator]();
  try {
    const op = changeFocus ? { op: 'type', text: 'must not arrive' } :
      { op: 'invoke', selector: 'ApplyButton', pattern: 'invoke' };
    guard();
    helper.stdin.write(JSON.stringify({ id: 1, ...op, hwnd: win.hwnd, processId: child.pid, className: win.className }) + '\n');
    assert.deepEqual(JSON.parse((await lines.next()).value), { id: 1, ok: true, ready: true });
    if (changeFocus) {
      await command('blur');
      assert.equal(focus(win.hwnd), initial.buttonHwnd);
    }
    guard();
    helper.stdin.end(JSON.stringify({ id: changeFocus ? 1 : 2, op: 'commit' }) + '\n');
    if (changeFocus) {
      assert.deepEqual(JSON.parse((await lines.next()).value), { id: 1, ok: false, error: 'blocked' });
    }
    assert.ok((await lines.next()).done, 'Unexpected reply after rejected commit');
    assert.equal((await done)[0], 0);
    await command('focus');
    assert.equal(state().clicks, initial.clicks);
    assert.equal(state().text, initial.text);
  } finally {
    if (helper.exitCode === null) { helper.kill(); await done; }
  }
}
async function controls() {
  const app = await controller(current);
  try {
    const invoke = async (selector, pattern, check, performed = pattern) => {
      const { value } = await app.run({ action: 'invoke', selector, pattern });
      assert.equal(value.hwnd, win.hwnd);
      assert.equal(value.requestedAction, pattern);
      assert.equal(value.performedAction, performed);
      await expectState(check, pattern);
    };
    await invoke('PinNote', 'toggle-on', s => s.pinned && s.toggles === 1, 'toggle');
    await invoke('PinNote', 'toggle-on', s => s.pinned && s.toggles === 1, 'none');
    await invoke('PinNote', 'toggle-off', s => !s.pinned && s.toggles === 2, 'toggle');
    await invoke('StarNote', 'select', s => s.starred);
    await invoke('Drafts', 'expand', s => s.expanded);
    await invoke('Drafts', 'expand', s => s.expanded, 'none');
    await invoke('Drafts', 'collapse', s => !s.expanded);
    await app.run({ action: 'fill', selector: 'PrivateField', text: 'forbidden' }, true);
    await app.run({ action: 'invoke', selector: 'BlockedButton' }, true);
    await app.run({ action: 'inspect', selector: 'PrivateField' }, true);
    const full = (await app.run({ action: 'inspect', depth })).value;
    const fields = flatten(full.windows[0].elements);
    assert.ok(!fields.some(item => item.automationId === 'PrivateField'));
    assert.equal(fields.find(item => item.automationId === 'StarNote')?.isSelected, true);
    assert.equal(fields.find(item => item.automationId === 'PinNote')?.toggleState, 'off');
    assert.equal(fields.find(item => item.name === 'Drafts')?.expandState, 'collapsed');
    const long = '文字'.repeat(2100);
    await app.run({ action: 'fill', selector: 'NoteInput', text: long });
    await expectState(s => s.text === long, 'long value through the native bridge');
    for (const text of ['--literal 备注', '@notes.txt']) {
      await app.run({ action: 'fill', selector: 'NoteInput', text });
      await expectState(s => s.text === text, 'literal prefix preserved');
    }
    for (const kind of ['TextBox', 'RichTextBox']) {
      await command(kind);
      await expectState(s => s.bodyFocused && !s.bodyText, kind + ' focus');
      const text = '第一行\r\n二\t列\n第三行\rEnd';
      await app.run({ action: 'type', text });
      // The two controls expose different line endings. Require exactly one
      // break per CR/LF/CRLF and a literal tab, without changing focus.
      await expectState(s => s.bodyFocused && s.bodyText.replace(/\r\n?/g, '\n') === '第一行\n二\t列\n第三行\nEnd' &&
        s.text === '@notes.txt', kind + ' multiline echo');
    }
    for (const name of ['desktop', 'short']) {
      if (name === 'short') await command('short');
      await command('focus');
      const text = name === 'desktop' ? '本地测试 · 已核对 📝' : '/local @note -1 中文';
      await app.run({ action: 'type', text });
      await expectState(s => s.text === text, 'selected text replacement');
      inspect((await app.run({ action: 'inspect', depth })).value, false);
      await command(name + '.png');
      fs.copyFileSync(path.join(dir, name + '.png'), path.join(results, 'desktop-uia-native-' + name + suffix + '.png'));
    }
    await sleep(120);
    guard();
    const s = state();
    assert.ok(s.untouched && s.toggles === 2 && !s.pinned && s.starred && !s.expanded);
    assert.equal(s.clicks, report.clicks);
    assert.equal(report.fallbacks, 0);
  } finally { app.revoke(); }
}

const dpi = setDpi(-4);
try {
  assert.ok(dpi, 'Per-monitor DPI context unavailable');
  fs.mkdirSync(results, { recursive: true });
  await start();
  await input('fill', 'Draft 0123 中文');
  await measure('full', { action: 'inspect', depth }, value => inspect(value, false));
  await measure('selector', { action: 'inspect', depth, selector: 'NoteInput' }, value => inspect(value, true));
  await input('type', '@note 中文 -1');
  await measure('invoke', { action: 'invoke', selector: 'ApplyButton' }, async value => {
    report.clicks++;
    await expectState(s => s.clicks === report.clicks, 'exactly one button click');
    assert.equal(value.hwnd, win.hwnd);
    assert.equal(value.pattern, 'InvokePattern');
    assert.equal(value.performedAction, 'invoke');
    return value.requestedAction;
  });
  await interrupt(false);
  await interrupt(true);
  assert.equal(report.clicks, (rounds + 1) * (previous ? 2 : 1));
  await controls();
  fs.writeFileSync(commandFile, 'quit');
  assert.equal((await exit)[0], 0);
  fs.writeFileSync(path.join(results, 'desktop-uia-native' + suffix + '.json'), JSON.stringify({ ...report, passed: true }, null, 2) + '\n');
  console.log('PASS same-window full and scoped inspection, literal Unicode, UIA actions, protected fields, zero fallback');
} finally {
  if (dpi) setDpi(dpi);
  if (child?.pid && child.exitCode === null) {
    fs.writeFileSync(commandFile, 'quit');
    const timeout = setTimeout(() => child.kill(), 3000);
    try { await exit; } finally { clearTimeout(timeout); }
  }
  assert.equal(path.dirname(dir), temp);
  assert.equal(fs.realpathSync.native(dir), dir);
  assert.ok(path.basename(dir).startsWith('halo-uia-'));
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
