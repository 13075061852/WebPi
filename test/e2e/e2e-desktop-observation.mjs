// Interactive Windows x64. Only the disposable fixture's HWND is queried.
// Compare identical control depth and drop predicates, never a boolean with a tree.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import koffi from 'koffi';
import { startDesktopTarget, until } from './desktop-target.mjs';
import { createDesktopEngine } from '../../src/main/desktop/desktop-engine.mjs';
import { createDesktopUia } from '../../src/main/desktop/desktop-uia.mjs';
import { createDropProbe, inspectBasic } from '../../src/main/desktop/desktop-inspection.mjs';
import { createTargetCache } from '../../src/main/desktop/desktop-targets.mjs';

assert.equal(process.platform, 'win32');
const tools = process.env.HALO_PACKAGED_EXE && path.join(path.dirname(process.env.HALO_PACKAGED_EXE), 'resources/desktop-tools');
const native = tools ? path.join(tools, 'halo-desktop.exe') : path.resolve('build/generated/halo-desktop.exe');
assert.ok(fs.existsSync(native), 'Build the desktop helper before testing');
const user = koffi.load('user32.dll');
const owner = user.func('uint GetWindowThreadProcessId(uintptr_t, void*)');
const getClass = user.func('int GetClassNameW(uintptr_t, void*, int)');
const engine = createDesktopEngine({ file: native });
const uia = createDesktopUia({ file: native });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-observation-'));
const signal = AbortSignal.timeout(60000);
const depth = 12, rounds = 5;
const timings = {};
async function measure(key, work) {
  const started = performance.now();
  const result = await work();
  (timings[key] ??= []).push(Number((performance.now() - started).toFixed(2)));
  return result;
}
function flatten(nodes) {
  return nodes.flatMap(node => [node, ...flatten(node.children)]);
}

let fixture;
try {
  fixture = await startDesktopTarget(dir);
  const { hwnd, buttonX, buttonY, x, y, width, height } = fixture.state()[0];
  const guard = () => {
    signal.throwIfAborted();
    const pid = new Uint32Array(1);
    assert.ok(owner(hwnd, pid) && pid[0] === fixture.pid, 'Target no longer belongs to the test process');
  };
  guard();
  const name = Buffer.alloc(512);
  const length = getClass(hwnd, name, 256);
  assert.ok(length > 0);
  const win = { hwnd, processId: fixture.pid, className: name.toString('utf16le', 0, length * 2) };
  const initial = await measure('nativeColdState', () => engine.state(win, signal));
  assert.ok(initial?.isForeground);
  assert.equal(initial.x, x);
  assert.equal(initial.y, y);
  assert.equal(await engine.state({ ...win, processId: win.processId + 1 }, signal), null);
  await assert.rejects(engine.inspect({ ...win, className: 'WrongClass' }, depth, signal), /重新观察/);

  const inspectFull = async timeout => {
    guard();
    const tree = await uia.inspect(win, depth, undefined, timeout);
    guard();
    assert.equal(tree.windows[0].hwnd, hwnd);
    return tree;
  };
  let fallbacks = 0;
  const rejectFallback = () => { fallbacks++; throw Error('Basic observation unexpectedly requested the full tree'); };
  const providers = {
    full: { engine: null, inspect: inspectFull },
    native: { engine, inspect: rejectFallback },
  };
  const modes = i => i % 2 ? ['native', 'full'] : ['full', 'native'];
  for (let i = -1; i < rounds; i++) {
    for (const mode of modes(i)) {
      const provider = providers[mode];
      const tree = await measure(mode + (i < 0 ? 'FirstInspect' : 'Inspect'), () =>
        inspectBasic(win, depth, provider.engine, signal, () => provider.inspect(signal)));
      const cache = createTargetCache();
      const rect = { x, y, width, height };
      const nodes = flatten(cache.store(win, rect, tree).windows[0].elements);
      assert.ok(nodes.every(item => !('value' in item) && !('selector' in item)));
      const apply = nodes.find(node => node.type === 'Button' && node.name === 'Apply');
      assert.ok(apply?.ref, mode + ' did not expose a usable Apply button');
      const point = cache.resolve(win, rect, apply.ref);
      assert.ok(Math.abs(point.x - x - buttonX) <= 2 && Math.abs(point.y - y - buttonY) <= 2);
    }
  }
  // Keep the observed window behind the other fixture. The test changes
  // an accessible name by fixture command, with no drag or typed input.
  fixture.command('focus1');
  await until(() => fixture.state()[1].focused, 'background inspection');
  assert.equal((await engine.state(win, signal))?.isForeground, false);
  assert.equal(await engine.verifyText(win, 'ppl', depth, signal), true);
  await assert.rejects(engine.hasText(win, 'Apply', signal), /重新观察/);
  const probes = Object.fromEntries(Object.entries(providers).map(([mode, provider]) =>
    [mode, createDropProbe({ win, text: 'rawing pa', depth, signal, guard, ...provider })]));
  for (const changed of [false, true]) {
    if (changed) {
      fixture.command('ink0');
      await until(() => fixture.state()[0].inkMode, 'fixture changed its accessible name');
    }
    for (let i = 0; i < rounds; i++) {
      for (const mode of modes(i)) {
        const found = await measure(mode + (changed ? 'VerifyAfter' : 'VerifyBefore'), probes[mode]);
        assert.equal(found, changed, mode + ' drop probe');
      }
    }
    assert.equal((await engine.state(win, signal))?.isForeground, false);
  }
  assert.equal(fallbacks, 0);
  const medianMs = Object.fromEntries(Object.entries(timings).map(([key, samples]) =>
    [key, [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)]]));
  const report = { at: new Date().toISOString(), packaged: !!tools, depth, rounds, fallbacks, medianMs, timings };
  fs.mkdirSync('test/results', { recursive: true });
  fs.writeFileSync('test/results/desktop-observation' + (tools ? '-packaged' : '') + '.json', JSON.stringify(report, null, 2) + '\n');
  console.log('PASS same-window UIA basic tree, button refs, background before/after, no fallback', medianMs);
} finally {
  uia.dispose();
  engine.dispose();
  await fixture?.stop();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
}
