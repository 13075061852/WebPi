import assert from 'node:assert/strict';
import { batchKeys, createDesktopKeyboard, validateBatchInput } from '../src/main/desktop-keyboard.mjs';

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

{
  const { state, run } = fixture();
  for (const invalid of ['', null, 1, '😄'.repeat(251), '\n', '\r', 'x\0', '\t', '\u0085',
    '\u2028', '\u2029', '\ud800', '\udc00']) {
    assert.throws(() => validateBatchInput(type(invalid)), /500/);
    await assert.rejects(run(type(invalid)), /500/);
  }
  for (const invalid of ['ctrl+v', 'alt+tab', 'Control', 'constructor', '__proto__']) {
    await assert.rejects(run(key(invalid)), /快捷键/);
  }
  assert.equal(state.checks, 0);
  assert.equal(state.packets.length, 0);
}

{
  const { state, run } = fixture();
  const emoji = '👩🏽‍💻', text = ('星'.repeat(23) + emoji + '深圳，hello!').padEnd(500, 'x');
  assert.deepEqual(await run(type(text)), { performed: true, action: 'type' });
  const parts = state.packets.map(packet => {
    let part = '';
    for (let i = 0; i < packet.length; i += 2) {
      const unit = packet[i][1];
      assert.deepEqual(packet[i], [0, unit, 4]);
      assert.deepEqual(packet[i + 1], [0, unit, 6]);
      part += String.fromCharCode(unit);
    }
    assert.ok(part.length <= 24);
    return part;
  });
  assert.equal(parts.join(''), text);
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
  await assert.rejects(run(type('a'.repeat(100)), () => {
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
