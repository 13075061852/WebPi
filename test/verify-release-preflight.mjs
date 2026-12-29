import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { checkSource, sourceChecks } from '../scripts/check-source.mjs';
import { preflightChecks, reusablePreflight, runReleasePreflight, runPreflightCheck, sourceCheckEnvironment } from '../scripts/release-preflight.mjs';

// The source preflight cannot accidentally test yesterday's packaged EXE or
// load parent-injected Node hooks, even with Windows' case-insensitive env keys.
const inherited = {
  Path: 'C:\\FixtureTools', SystemRoot: 'C:\\Windows', HOME: 'fixture-home',
  HALO_DOCUMENT_FONT: 'fixture-font.ttf', HTTPS_PROXY: 'http://127.0.0.1:38471',
  HALO_PACKAGED_EXE: 'old-release.exe', halo_packaged_exe: 'other-old-release.exe',
  HALO_TEST_EXECUTABLE: 'other-electron.exe', Electron_Run_As_Node: '1',
  ELECTRON_OVERRIDE_DIST_PATH: 'other-electron', NODE_OPTIONS: '--import=parent-hook.mjs',
  node_path: 'global-modules', PI_HALO_PI_PATH: 'external-sdk.mjs',
};
const original = { ...inherited };
const expectedEnvironment = {
  Path: inherited.Path, SystemRoot: inherited.SystemRoot, HOME: inherited.HOME,
  HALO_DOCUMENT_FONT: inherited.HALO_DOCUMENT_FONT, HTTPS_PROXY: inherited.HTTPS_PROXY,
};
assert.deepEqual(sourceCheckEnvironment(inherited), expectedEnvironment);
assert.deepEqual(inherited, original, 'Do not mutate the parent environment');
let spawned = 0;
const checkArguments = ['test/e2e/e2e-ui-motion.mjs'];
const checked = runPreflightCheck(checkArguments, { env: inherited, spawnProcess: (exe, args, options) => {
  spawned++;
  assert.equal(exe, process.execPath);
  assert.deepEqual(args, checkArguments);
  assert.deepEqual(options.env, expectedEnvironment);
  assert.equal(options.windowsHide, true);
  assert.equal(options.stdio, 'inherit');
  return { status: 0 };
} });
assert.equal(spawned, 1);
assert.equal(checked.code, 0);
assert.deepEqual(inherited, original);
assert.deepEqual(runPreflightCheck([], { env: {}, spawnProcess: () => ({ status: null, error: Error('fixture spawn error') }) }),
  { code: null, error: 'fixture spawn error' });

// Start all independent read-only gates before waiting for any one to finish.
const pending = [], started = [];
const parallel = checkSource(args => new Promise(resolve => { started.push(args); pending.push(resolve); }));
assert.equal(started.length, 5);
assert.ok(started.some(args => args.includes('tsconfig.strict.json')));
assert.ok(started.some(args => args.includes('tsconfig.json')));
assert.deepEqual(started, sourceChecks);
pending.forEach((resolve, index) => resolve({ args: sourceChecks[index], code: index === 1 ? 1 : 0 }));
assert.equal((await parallel).passed, false, 'A lint failure must block the combined gate');
assert.equal((await checkSource(async args => ({ args, code: 0 }))).passed, true);
assert.equal((await checkSource(async args => ({ args, code: 0, error: 'spawn failed' }))).passed, false);

const metadata = [['scripts/check-release-metadata.mjs']];
assert.deepEqual(preflightChecks('win32'), metadata);
assert.deepEqual(preflightChecks('linux'), metadata);
const windows = preflightChecks('win32', true);
assert.deepEqual(windows, [...metadata, ['scripts/check-source.mjs'], ['scripts/test-regressions.mjs'],
  ['test/e2e/e2e-packaged-proxy.mjs', '--electron'],
  ['test/e2e/e2e-packaged-proxy.mjs', '--electron', '--expect-direct'], ['test/e2e/e2e-ui-motion.mjs']]);
assert.deepEqual(preflightChecks('linux', true), windows.slice(0, 3));

const quick = await runReleasePreflight({ reportPath: null, fingerprint: async ({kind}) => {
  assert.equal(kind, 'metadata');
  return 'same-input';
} });
assert.equal(quick.passed, true);
assert.equal(quick.mode, 'metadata');
assert.deepEqual(quick.results.map(item => item.args), metadata);
assert.ok(reusablePreflight(quick, 'same-input'));
assert.ok(!reusablePreflight(quick, 'same-input', { full: true }));
assert.ok(!reusablePreflight({ ...quick, results: [] }, 'same-input'));
assert.ok(!reusablePreflight({ ...quick, results: [{ ...quick.results[0], code: 1 }] }, 'same-input'));
assert.ok(!reusablePreflight({ ...quick, results: [{ code: 0, args: ['other'] }] }, 'same-input'));
assert.ok(!reusablePreflight({ ...quick, platform: 'other' }, 'same-input'));

const order = [], fingerprints = [];
const good = await runReleasePreflight({ platform: 'win32', full: true, reportPath: null,
  fingerprint: async ({kind}) => { assert.equal(kind, 'checks'); fingerprints.push(order.length); return 'same-input'; },
  run: async args => { order.push(args); return { code: 0 }; },
});
assert.equal(good.passed, true);
assert.deepEqual(order, windows);
assert.deepEqual(fingerprints, [0, windows.length], 'Fingerprint must bracket all checks, including GUI');
assert.equal(good.inputFingerprint, good.endInputFingerprint);
assert.ok(Number.isFinite(Date.parse(good.startedAt)) && Number.isFinite(Date.parse(good.finishedAt)));
assert.equal(good.results.length, windows.length);
assert.ok(good.results.every(result => result.durationMs >= 0));
const complete = await runReleasePreflight({ full: true, reportPath: null,
  fingerprint: async () => 'same-input', run: async () => ({ code: 0 }) });
assert.ok(reusablePreflight(complete, 'same-input'));
assert.ok(reusablePreflight(complete, 'same-input', { full: true }));
assert.ok(!reusablePreflight({ ...complete, results: complete.results.slice(0, -1) }, 'same-input', { full: true }));

let calls = 0;
const failed = await runReleasePreflight({ platform: 'win32', full: true, reportPath: null,
  fingerprint: async () => 'same-input', run: async () => ({ code: ++calls === 3 ? 1 : 0 }),
});
assert.equal(failed.passed, false);
assert.equal(calls, 3, 'No GUI checks after a failed source regression');
let revision = 0;
const changed = await runReleasePreflight({ platform: 'linux', reportPath: null,
  fingerprint: async () => String(++revision), run: async () => ({ code: 0 }),
});
assert.equal(changed.passed, false);
assert.match(changed.error, /inputs changed/);
const thrown = await runReleasePreflight({ reportPath: null, fingerprint: async () => { throw Error('unreadable input'); } });
assert.equal(thrown.passed, false);
assert.match(thrown.error, /unreadable input/);

const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
const steps = ci.jobs.check.steps;
assert.ok(!JSON.stringify(ci.jobs.check.env || {}).includes('runner.'), 'Runner context is unavailable in job-level env');
const fontPathStep = steps.findIndex(step => step.run?.includes('HALO_DOCUMENT_FONT=$RUNNER_TEMP/') && step.run.includes('"$GITHUB_ENV"'));
assert.ok(fontPathStep >= 0 && fontPathStep < steps.findIndex(step => step.id === 'font-cache'), 'Set the runtime font path before cache restoration and font checks');
assert.equal(steps.filter(step => step.run === 'node scripts/check-source.mjs').length, 1);
assert.equal(steps.filter(step => step.run === 'npm run test:regressions').length, 1);
assert.ok(!steps.some(step => step.run?.includes('node test/check-touch-script.mjs')), 'The regression runner already covers touch script syntax');
assert.ok(steps.some(step => step.uses === 'actions/cache@v4' && step.with?.key === 'ubuntu-24.04-document-font-gbsn00lp-v1'));
assert.ok(steps.some(step => step.run?.includes('sudo apt-get update') && step.if === "steps.font-cache.outputs.cache-hit != 'true'"));
assert.ok(steps.some(step => step.run?.includes('hasGlyphForCodePoint')));
assert.equal(ci.concurrency['cancel-in-progress'], true);
console.log('PASS release preflight: metadata default, full checks, scope-aware reuse, failure short-circuit, stable inputs and CI coverage');
