import assert from 'node:assert/strict';
import { batchKeys, createDesktopKeyboard, createFocusReader, validateBatchInput } from '../src/main/desktop/desktop-keyboard.mjs';

// Decode only the synthetic test packets. Never load user32 or read real input.
function fixture(counts = []) {
  const abort = new AbortController();
  const state = { packets: [], focus: 21, checks: 0, abort };
  const input = createDesktopKeyboard({
    focus: hwnd => hwnd === 20 ? state.focus : 0,
    send(buffer) {
      const packet = [];
      for (let i = 0; i < buffer.length; i += 40) {
        assert.equal(buffer.readUInt32LE(i), 1);
        packet.push([buffer.readUInt16LE(i + 8), buffer.readUInt16LE(i + 10), buffer.readUInt32LE(i + 12)]);
      }
      state.packets.push(packet);
      return counts.shift() ?? packet.length;
    },
  });
  const run = (args, validate = () => {}) => input({ args, hwnd: 20, signal: abort.signal,
    validate() { state.checks++; validate(); } });
  return { run, state };
}
const type = text => ({ action: 'type', text });
const key = key => ({ action: 'key', key });

// Model the foreground workbook, worksheet host, in-cell editor and sibling
// grids without consulting the user's desktop or loading any Windows DLLs.
{
  const root = 101, parent = 102, editor = 103, ribbon = 104, grid = 105, other = 106;
  const names = new Map([[root, 'XLMAIN'], [editor, 'EXCEL6'], [ribbon, 'Edit'], [grid, 'EXCEL7'], [other, 'EXCEL7']]);
  let child = editor, active = root, foreground = root, childRoot = root, gridRoot = root, grids = [grid];
  let switchDuringSearch = false;
  const functions = {
    GetForegroundWindow: () => foreground,
    GetGUIThreadInfo(thread, buffer) {
      assert.equal(thread, 0);
      assert.equal(buffer.readUInt32LE(), 72);
      buffer.writeBigUInt64LE(BigInt(active), 8);
      buffer.writeBigUInt64LE(BigInt(child), 16);
      return 1;
    },
    GetAncestor(handle, mode) {
      if (mode === 1) return handle === editor ? parent : 0;
      assert.equal(mode, 2);
      return handle === grid ? gridRoot : childRoot;
    },
    GetClassNameW(handle, buffer) {
      return buffer.write(names.get(handle) || '', 'utf16le') / 2;
    },
    FindWindowExW(host, after, className, title) {
      assert.deepEqual([host, className, title], [parent, 'EXCEL7', 0]);
      if (switchDuringSearch) foreground = other;
      return grids[after ? grids.indexOf(after) + 1 : 0] || 0;
    },
  };
  const focus = createFocusReader({ func: signature => functions[signature.split(' ')[1].split('(')[0]] });
  assert.equal(focus(root), grid, 'in-cell editor belongs to its unique sibling grid');
  child = grid;
  assert.equal(focus(root), grid);
  child = ribbon;
  assert.equal(focus(root), ribbon, 'ribbon inputs keep their own focus');
  child = editor;
  names.set(root, 'OtherApp');
  assert.equal(focus(root), editor, 'an EXCEL6 class outside Excel is not a worksheet');
  names.set(root, 'XLMAIN');
  grids = [];
  assert.equal(focus(root), editor);
  grids = [grid, other];
  assert.equal(focus(root), editor, 'ambiguous sibling grids must not be guessed');
  grids = [grid];
  gridRoot = other;
  assert.equal(focus(root), editor, 'grid of a different root must not be chosen');
  gridRoot = root;
  childRoot = other;
  assert.equal(focus(root), 0, 'foreign editor cannot own the target focus');
  childRoot = root;
  active = other;
  assert.equal(focus(root), 0);
  active = root;
  foreground = other;
  assert.equal(focus(root), 0);
  foreground = root;
  switchDuringSearch = true;
  assert.equal(focus(root), 0, 'recheck the foreground after resolving grid siblings');
  switchDuringSearch = false;
  foreground = root;

  // Excel may enter edit mode while a long keyboard input is still in flight.
  // Only a verified transition to the same grid can accept another packet.
  for (const sameGrid of [true, false]) {
    child = grid;
    grids = sameGrid ? [grid] : [grid, other];
    let sent = 0;
    const keyboard = createDesktopKeyboard({ focus, send(buffer) {
      sent++;
      child = editor;
      return buffer.length / 40;
    } });
    const result = keyboard({ args: type('1×1=1'.repeat(8)), hwnd: root, signal: new AbortController().signal, validate() {} });
    if (sameGrid) assert.equal((await result).performed, true);
    else await assert.rejects(result, { partialInput: true });
    assert.equal(sent, sameGrid ? 2 : 1);
  }
  console.log('PASS Excel grid focus transition, ambiguous grids, foreign roots and partial input protection');
}

{
  const { state, run } = fixture();
  for (const invalid of ['', null, 1, '\n', '\r', 'x\0', '\t', '\u0085',
    '\u2028', '\u2029', '\ud800', '\udc00', 'a'.repeat(5000) + '\t']) {
    assert.throws(() => validateBatchInput(type(invalid)), /单行文本/);
    await assert.rejects(run({ ...type(invalid), inputMode: 'keyboard' }), /单行文本/);
  }
  await assert.rejects(run({ ...type('1×1=1'), inputMode: 'window' }), /仅支持键盘模式/);
  for (const invalid of ['ctrl+v', 'alt+tab', 'Control', 'constructor', '__proto__']) {
    await assert.rejects(run(key(invalid)), /快捷键/);
  }
  assert.equal(state.checks, 0);
  assert.equal(state.packets.length, 0);
}

const emoji = '👩🏽‍💻';
for (const args of [
  type('星'.repeat(23) + emoji + '😄'.repeat(251)),
  { ...type(' 1×1=1 深圳，hello! 2026 '.repeat(205) + emoji + 'e' + '\u0300'.repeat(50)), inputMode: 'keyboard' },
]) {
  const { state, run } = fixture();
  assert.deepEqual(await run(args), { performed: true, action: 'type' });
  const parts = state.packets.map(packet => {
    let part = '';
    for (let i = 0; i < packet.length; i += 2) {
      const unit = packet[i][1];
      assert.deepEqual(packet[i], [0, unit, 4]);
      assert.deepEqual(packet[i + 1], [0, unit, 6]);
      part += String.fromCharCode(unit);
    }
    assert.ok(part.length <= 24 && part.isWellFormed());
    return part;
  });
  assert.equal(parts.join(''), args.text);
  assert.ok(parts.some(part => part.includes(emoji)));
  assert.equal(state.checks, parts.length);
}

const codes = [[9], [16, 9], [17, 65], [37], [39], [38], [40], [8], [27], [13]];
assert.deepEqual(batchKeys, ['tab', 'shift+tab', 'ctrl+a', 'left', 'right', 'up', 'down', 'backspace', 'escape', 'enter']);
for (const [index, name] of batchKeys.entries()) {
  const { run, state } = fixture();
  await run(key(name));
  const flags = [37, 38, 39, 40].includes(codes[index][0]) ? 1 : 0;
  const down = codes[index].map(code => [code, 0, flags]);
  const up = codes[index].toReversed().map(code => [code, 0, flags | 2]);
  assert.deepEqual(state.packets, [[...down, ...up]]);
}

for (const cause of ['lost', 'changed', 'takeover', 'abort']) {
  const { state, run } = fixture();
  if (cause === 'lost') state.focus = 0;
  await assert.rejects(run(type('a'.repeat(6000)), () => {
    if (state.checks !== 2) return;
    if (cause === 'changed') state.focus++;
    if (cause === 'takeover') throw Error('用户介入');
    if (cause === 'abort') state.abort.abort();
  }), cause === 'lost' ? /失焦/ : /部分输入/);
  assert.equal(state.packets.length, cause === 'lost' ? 0 : 1);
}

// Simulate partial SendInput acceptance. Only the injected keys are unwound.
for (const [sent, release] of [[], [17], [65, 17], [17]].entries()) {
  const { state, run } = fixture([sent]);
  await assert.rejects(run(key('ctrl+a')), sent ? /部分输入/ : /未接受/);
  assert.deepEqual(state.packets.slice(1), release.map(code => [[code, 0, 2]]));
}
{
  const { state, run } = fixture([2, 0, 0]);
  await assert.rejects(run(key('shift+tab')), /松开/);
  assert.deepEqual(state.packets.slice(1), [[[9, 0, 2]], [[9, 0, 2]], [[16, 0, 2]]]);
}
{
  const { state, run } = fixture([3]);
  await assert.rejects(run(type('ABC')), { partialInput: true });
  assert.deepEqual(state.packets.slice(1), [[[0, 66, 6]]]);
}
console.log('PASS virtual Unicode packets, paired shortcuts, focus changes, interruption and partial injection cleanup');
