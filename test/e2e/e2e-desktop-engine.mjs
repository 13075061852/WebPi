// Windows only. Compare two observation paths against the same disposable
// WinForms target. No user application receives input or is saved in reports.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startDesktopTarget, until } from './desktop-target.mjs';
import { createDesktopEngine } from '../../src/main/desktop/desktop-engine.mjs';
import { createDesktopControl } from '../../src/main/desktop/desktop-control.mjs';

assert.equal(process.platform, 'win32');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-engine-'));
const file = path.resolve('build/generated/halo-desktop.exe');
assert.ok(fs.existsSync(file), 'Run npm run build:desktop first');
const engine = createDesktopEngine({ file });
const session = 'desktop-engine-test';
const timings = {};
const measure = async (name, work) => {
  const start = performance.now();
  const result = await work();
  (timings[name] ??= []).push(Math.round((performance.now() - start) * 100) / 100);
  return result;
};
let target;
try {
  target = await startDesktopTarget(folder);
  const { hwnd, buttonX, buttonY } = target.state()[0];
  const signal = AbortSignal.timeout(45000);
  const activeRow = async () => {
    const rows = await engine.list(signal);
    const row = rows?.find(win => win.hwnd === hwnd);
    assert.ok(row?.isForeground, 'Expected the native engine to identify the active test window');
    return row;
  };
  let row = await measure('nativeFirstList', activeRow);
  assert.equal(await measure('nativeFirstText', () => engine.hasText(row, 'Apply', signal)), true);
  assert.equal(await engine.hasText(row, 'App', signal), false, 'Only full control names may satisfy waitFor');
  // Exercise the full UIA projection for waitFor when the narrower predicate
  // is unavailable, then exercise the direct predicate on the same HWND.
  for (const mode of ['full', 'native']) {
    const desktop = createDesktopControl({ getSessionId: () => session,
      engine: mode === 'native' ? engine : { ...engine, hasText: async () => undefined } });
    const call = async args => JSON.parse((await desktop.control(session, args, signal)).content[0].text);
    try {
      for (let round = 0; round < 5; round++) {
        const result = await measure(mode + 'List', () => call({ action: 'list' }));
        assert.ok(result.some(win => win.hwnd === hwnd && win.isForeground));
        if (mode === 'native') {
          row = await activeRow();
          assert.equal(await measure('nativeText', () => engine.hasText(row, 'Apply', signal)), true);
        } else {
          const tree = await measure('fullText', () => call({ action: 'inspect', hwnd, depth: 20 }));
          assert.ok(JSON.stringify(tree).includes('Apply'));
        }
      }
      // Real cursor movement, mixed Unicode keyboard input and button press.
      // The text guard is evaluated by the same route as the user's batch.
      for (let round = 0; round < 3; round++) {
        const before = target.state()[0];
        assert.equal(before.hwnd, hwnd);
        assert.ok(before.focused);
        assert.ok((await call({ action: 'screenshot', hwnd })).clickable);
        const text = '星环 Hello ' + mode + ' ' + round;
        const result = await measure(mode + 'Batch', () => call({ action: 'batch', hwnd, observeAfter: true, steps: [
          { action: 'click', x: buttonX + 160, y: buttonY - 46 },
          { action: 'key', key: 'ctrl+a' },
          { action: 'type', text, waitFor: text },
          { action: 'click', x: buttonX, y: buttonY },
        ] }));
        assert.equal(result.performed, true, result.stoppedReason);
        assert.ok(result.observed && result.completed === 4);
        await until(() => {
          const state = target.state()[0];
          return state.clicks === before.clicks + 1 && state.text === text;
        }, 'exactly one Apply click with matching Unicode text');
      }
      if (mode === 'native') {
        // Different points inside one unchanged button. The explicit fast
        // pace is the pre-optimization setting for automatic click batches.
        for (const pace of ['fast', 'auto', 'auto', 'fast', 'fast', 'auto']) {
          const before = target.state()[0].clicks;
          assert.ok((await call({ action: 'screenshot', hwnd })).clickable);
          const steps = Array.from({ length: 6 }, (_, i) =>
            ({ action: 'click', x: buttonX + (i % 2 ? 23 : -23), y: buttonY }));
          const result = await measure(pace + 'Clicks', () => call({ action: 'batch', hwnd, pace, steps }));
          assert.ok(result.performed && result.completed === steps.length, result.stoppedReason);
          await until(() => target.state()[0].clicks === before + steps.length, 'six independent clicks');
        }
      }
    } finally { desktop.revoke(); }
  }
  const medianMs = Object.fromEntries(Object.entries(timings).map(([name, values]) =>
    [name, [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]]));
  fs.mkdirSync('test/results', { recursive: true });
  fs.writeFileSync('test/results/desktop-engine.json', JSON.stringify({ medianMs, timings }, null, 2));
  console.log('PASS real window discovery, exact text, 6 mixed batches and 36 additional clicks, medians (ms)', medianMs);
} finally {
  engine.dispose();
  await target?.stop();
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 4 });
}
