// npm run bench:changes [-- --quick --baseline <trusted snapshot directory>]
// The default baseline runs the current engine with full invalidation.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const project = fileURLToPath(new URL('../../', import.meta.url));
const prefix = 'halo-workspace-changes-';
const filesPerDirectory = 500, rounds = 6, burstSize = 16;
const roundMs = value => +value.toFixed(3);
const sha256 = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

async function loadEngine(directory) {
  const bridge = path.join(directory, 'src/main/workspace-engine.mjs');
  const file = path.join(directory, 'build/generated/halo-workspace.exe');
  const hashes = { nativeSha256: sha256(file), bridgeSha256: sha256(bridge) };
  const { createWorkspaceSearch } = await import(pathToFileURL(bridge).href);
  return { createWorkspaceSearch, file, hashes };
}

function populate(root, files) {
  const directories = files / filesPerDirectory;
  for (let i = 0; i < directories; i++) fs.mkdirSync(path.join(root, 'd' + String(i).padStart(4, '0')));
  // Use Windows enumeration order, including for directories that contain a mixture
  // of added and existing names. Do not infer search order from a path sort.
  const dirs = fs.readdirSync(root).map(name => path.join(root, name));
  const first = dirs[0], last = dirs.at(-1);
  const suffix = path.basename(root).slice(-6);
  const query = '变更-' + suffix, wide = 'sample-' + suffix;
  const anchor = wide + '-' + query + '.txt';
  for (const dir of dirs) {
    for (let i = 0; i < filesPerDirectory; i++) {
      const stable = i === 0 && (dir === first || dir === last);
      const name = stable ? anchor : wide + '-' + String(i).padStart(3, '0') + '.txt';
      fs.writeFileSync(path.join(dir, name), '', { flag: 'wx' });
    }
  }
  return { root, files, directories, first, last, query, wide, anchor };
}

function expectedTree({ first, last, query }, limit) {
  // Only the first and last directories have these hits. Read them after timing.
  return (limit ? [first] : [first, last]).flatMap(dir => {
    const names = fs.readdirSync(dir);
    return (limit ? names.slice(0, 40) : names.filter(name => name.includes(query)))
      .map(name => ({ name, path: path.join(dir, name), dir: false }));
  });
}

async function replay(fixture, method, engine, round, samples) {
  const { root, files, directories, first, last, query, wide, anchor } = fixture;
  const incremental = method === 'incremental';
  const replies = [];
  let context;
  const client = engine.createWorkspaceSearch({
    file: engine.file, watch: incremental, onSample: sample => replies.push(sample),
    fallback: () => assert.fail(context + ' fell back to JS'),
  });

  async function measure(scenario, { change, dirty = 0, extra = 0, cold = false, limit = false } = {}) {
    context = [files, method, round, scenario].join(' / ');
    const begin = performance.now();
    if (change) change();
    const start = change ? performance.now() : begin;
    // The old tree watcher invalidated on name changes only. The new bridge gets
    // no hints, artificial delays or polling before this first search.
    if (!incremental && dirty) client.invalidate();
    const result = await client.search(root, limit ? wide : query);
    const end = performance.now();
    const tree = expectedTree(fixture, limit);
    assert.equal(tree.length, limit ? 40 : 2 + extra, context + ' fixture');
    assert.deepEqual(result, { root, tree, total: tree.length }, context + ' results and order');
    assert.equal(replies.length, 1, context + ' validated native replies');
    const { cached, scanned, watching, refreshed } = replies.pop();
    assert.equal(cached, !cold && (incremental || !dirty), context + ' cache');
    assert.equal(scanned, directories + (limit ? 40 : files + extra), context + ' indexed entries');
    if (incremental) {
      assert.equal(watching, true, context + ' native watcher');
      assert.ok(Number.isSafeInteger(refreshed) && refreshed >= dirty, context + ' refreshed directories');
      if (!dirty) {
        const expected = cold ? (limit ? 2 : directories + 1) : scenario === 'resume-full-scan' ? directories : 0;
        assert.equal(refreshed, expected, context + ' directory count');
      }
      if (dirty === 1) assert.ok(refreshed < directories + 1, context + ' full directory rescan');
    }
    samples.push({ scenario, method, hits: tree.length, cached, scanned, watching, refreshed,
      ms: end - start, wallMs: end - begin });
  }

  const added = path.join(last, query + '-新增.txt');
  const renamed = path.join(last, query + '-改名.txt');
  const moved = path.join(first, path.basename(renamed));
  const burst = Array.from({ length: burstSize }, (_, i) => path.join(last, query + '-连写-' + i + '.txt'));
  const create = file => fs.writeFileSync(file, '', { flag: 'wx' });
  try {
    await measure('cold', { cold: true });
    for (let i = 0; i < 5; i++) await measure('warm');
    await measure('add', { change: () => create(added), dirty: 1, extra: 1 });
    await measure('rename', { change: () => fs.renameSync(added, renamed), dirty: 1, extra: 1 });
    await measure('move', { change: () => fs.renameSync(renamed, moved), dirty: 2, extra: 1 });
    await measure('delete', { change: () => fs.unlinkSync(moved), dirty: 1 });
    await measure('content-only', { change: () => fs.writeFileSync(path.join(first, anchor), 'content') });
    await measure('burst-add', { change: () => burst.forEach(create), dirty: 1, extra: burstSize });
    await measure('burst-delete', { change: () => burst.forEach(file => fs.unlinkSync(file)), dirty: 1 });
    client.dispose();
    await measure('cold-limit', { cold: true, limit: true });
    await measure('resume-full-scan');
    fs.writeFileSync(path.join(first, anchor), '');
  } finally { client.dispose(); }
}

function stats(times) {
  const sorted = [...times].sort((a, b) => a - b);
  const n = sorted.length;
  return {
    medianMs: roundMs((sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2),
    p95Ms: roundMs(sorted[Math.ceil(n * 0.95) - 1]),
  };
}

function summarize(samples) {
  const groups = Map.groupBy(samples, sample => sample.scenario + '/' + sample.method);
  return [...groups.values()].map(group => {
    const { scenario, method, hits, cached, scanned, watching } = group[0];
    const times = group.map(item => item.ms), wall = group.map(item => item.wallMs);
    const refreshed = group.map(item => item.refreshed ?? null);
    return {
      scenario, method, hits, cached, scanned, watching: watching ?? null, runs: group.length,
      ...stats(times), samplesMs: times.map(roundMs), refreshed,
      includingWrites: { ...stats(wall), samplesMs: wall.map(roundMs) },
    };
  });
}

async function benchmark(files, engines) {
  const temp = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(temp, prefix));
  const created = fs.lstatSync(root, { bigint: true });
  try {
    console.log('Preparing ' + files + ' files in an isolated temporary workspace');
    const fixture = populate(root, files);
    const samples = [];
    for (let round = 1; round <= rounds; round++) {
      const methods = round % 2 ? ['baseline', 'incremental'] : ['incremental', 'baseline'];
      for (const method of methods) await replay(fixture, method, engines[method], round, samples);
    }
    const rows = summarize(samples);
    console.table(rows.map(({ scenario, method, runs, medianMs, p95Ms, refreshed }) =>
      ({ scenario, method, runs, medianMs, p95Ms, refreshed: [...new Set(refreshed)].join(',') })));
    return { files, directories: fixture.directories, rows };
  } finally {
    const current = fs.lstatSync(root, { bigint: true });
    assert.ok(current.isDirectory() && current.dev === created.dev && current.ino === created.ino);
    assert.equal(path.dirname(root), temp);
    assert.ok(path.basename(root).startsWith(prefix));
    assert.equal(fs.realpathSync.native(root), root, 'Refusing cleanup of a redirected workspace');
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

const { values: { quick, baseline } } = parseArgs({ options: {
  quick: { type: 'boolean', default: false }, baseline: { type: 'string' },
} });
assert.ok(process.platform === 'win32' && process.arch === 'x64', 'Run this native benchmark on Windows x64');
const incremental = await loadEngine(project);
const prior = baseline == null ? incremental : await loadEngine(path.resolve(baseline));
const simulated = prior.hashes.nativeSha256 === incremental.hashes.nativeSha256 &&
  prior.hashes.bridgeSha256 === incremental.hashes.bridgeSha256;
const engines = { baseline: prior, incremental };
const report = {
  startedAt: new Date().toISOString(), quick, platform: process.platform, arch: process.arch, node: process.version,
  baseline: { mode: simulated ? 'simulated-full-invalidation' : 'snapshot', ...engines.baseline.hashes },
  incremental: incremental.hashes, filesPerDirectory, rounds, burstSize,
  procedure: 'Alternate baseline-first and incremental-first replays on the same files. Each starts a fresh process with OS caches intact. Baseline invalidates once per name-changing batch. Content-only writes preserve both indexes.',
  timing: 'Time from the final filesystem operation returning to the first validated search result, including baseline invalidation, IPC and path checks. No UI debounce or retries by this script. includingWrites also counts mutation time. P95 uses nearest rank (maximum for six runs).',
  refreshed: 'Directories refreshed per query in sample order. Null means the bridge did not report this metric.',
  results: [],
};
console.log('Baseline mode:', report.baseline.mode);
if (simulated) {
  console.log('Simulating full invalidation with the current engine. Use --baseline <trusted snapshot directory> to compare against a previous build.');
}
for (const files of quick ? [1000] : [10000, 100000]) report.results.push(await benchmark(files, engines));
report.finishedAt = new Date().toISOString();
const directory = path.join(project, 'test/results');
fs.mkdirSync(directory, { recursive: true });
const output = quick ? 'workspace-changes-quick.json' : 'workspace-changes.json';
fs.writeFileSync(path.join(directory, output), JSON.stringify(report, null, 2) + '\n');
console.log('PASS native replies, cache, watcher, results and order. Report: test/results/' + output);
