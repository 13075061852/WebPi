// npm run bench:workspace [-- --quick]. Timings include the Worker round trip
// or Rust pipe and returned-path checks. Assertions and fixture I/O are untimed.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { createWorkspaceSearch } from '../../src/main/workspace-engine.mjs';
import { searchWorkspace } from '../../src/main/workspace-tree.mjs';

const neverCancelled = () => false;
const filesPerDirectory = 500;
const prefix = 'halo-workspace-bench-';
const lateName = 'zz-末尾中文命中.txt';
const item = i => 'bench-item-' + String(i).padStart(3, '0') + '.txt';
const row = file => ({ name: path.basename(file), path: file, dir: false });

function populate(root, files) {
  const directories = files / filesPerDirectory;
  for (let i = 0; i < directories; i++) fs.mkdirSync(path.join(root, 'd' + String(i).padStart(4, '0')));
  const dirs = fs.readdirSync(root).map(name => path.join(root, name));
  const first = dirs[0], last = dirs.at(-1);
  for (const dir of dirs) {
    for (let j = 0; j < filesPerDirectory; j++) {
      const tail = dir === last && j === filesPerDirectory - 1;
      fs.writeFileSync(path.join(dir, tail ? lateName : item(j)), '', { flag: 'wx' });
    }
  }
  return { directories, first, last };
}

function summarize(times) {
  const sorted = [...times].sort((a, b) => a - b);
  const n = times.length;
  const median = (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2;
  const round = value => +value.toFixed(3);
  return {
    runs: n, medianMs: round(median), p95Ms: round(sorted[Math.ceil(n * 0.95) - 1]),
    samplesMs: times.map(round),
  };
}

async function benchmark(files, workerSearch) {
  const temp = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(temp, prefix));
  const created = fs.lstatSync(root, { bigint: true });
  const samples = [];
  const engine = createWorkspaceSearch({
    watch: true,
    onSample: sample => samples.push(sample),
    fallback: () => assert.fail('Native search fell back to JS. Rebuild with npm run build:native and check the engine.'),
  });
  try {
    console.log('Preparing ' + files + ' empty files in an isolated temporary workspace');
    const { directories, first, last } = populate(root, files);
    const entries = files + directories;
    const rows = [];
    const methods = {
      js: query => searchWorkspace(root, query, neverCancelled),
      worker: query => workerSearch(root, query),
      rust: query => engine.search(root, query),
    };

    async function measure(scenario, query, tree,
      { cached = true, scanned = entries, refreshed = 0, repeat = false } = {}) {
      const expected = { root, tree, total: tree.length };
      const times = { js: [], worker: [], rust: [] };
      let native;
      // Interleave the three implementations without competing for disk I/O.
      for (let i = 0; i < (repeat ? 20 : 1); i++) {
        for (const [method, search] of Object.entries(methods)) {
          if (method !== 'rust' && i % 4 !== 0) continue;
          const start = performance.now();
          const result = await search(query);
          times[method].push(performance.now() - start);
          assert.deepEqual(result, expected, scenario + ' / ' + method);
          if (method === 'rust') {
            assert.equal(samples.length, 1, 'Expected one validated native reply');
            native = samples.pop();
            assert.equal(native.watching, true, scenario + ' native watcher');
            assert.equal(native.cached, cached, scenario + ' cache state');
            assert.equal(native.scanned, scanned, scenario + ' indexed entry count');
            assert.equal(native.refreshed, refreshed, scenario + ' enumerated directory count');
          }
        }
      }
      for (const [method, values] of Object.entries(times)) {
        rows.push({ scenario, method, hits: tree.length, ...summarize(values),
          ...(method === 'rust' ? native : {}) });
      }
    }

    const miss = '不存在的结果-0ab379';
    const common = fs.readdirSync(first).slice(0, 40).map(name => row(path.join(first, name)));
    await measure('cold-miss', miss, [], { cached: false, refreshed: directories + 1 });
    await measure('warm-miss', miss, [], { repeat: true });
    await measure('warm-tail', '末尾中文命中', [row(path.join(last, lateName))], { repeat: true });
    await measure('warm-limit', 'bench-item-', common, { repeat: true });
    engine.invalidate();
    await measure('cold-limit', 'bench-item-', common, { cached: false, scanned: directories + 40, refreshed: 2 });
    await measure('resume-full-scan', miss, [], { refreshed: directories });

    // Only the native watcher reports these changes. The JS and Worker searches
    // run first, so this measures query time rather than notification latency.
    const added = path.join(last, '变更检查-新增.txt');
    const renamed = path.join(last, '变更检查-改名.txt');
    fs.writeFileSync(added, '', { flag: 'wx' });
    await measure('after-add', '变更检查', [row(added)], { scanned: entries + 1, refreshed: 1 });
    fs.renameSync(added, renamed);
    await measure('after-rename', '变更检查', [row(renamed)], { scanned: entries + 1, refreshed: 1 });
    fs.unlinkSync(renamed);
    await measure('after-delete', '变更检查', [], { refreshed: 1 });
    console.table(rows.map(({ samplesMs: _samples, ...summary }) => summary));
    return { files, directories, rows };
  } finally {
    engine.dispose();
    const current = fs.lstatSync(root, { bigint: true });
    assert.ok(current.isDirectory() && current.dev === created.dev && current.ino === created.ino);
    assert.equal(path.dirname(root), temp);
    assert.ok(path.basename(root).startsWith(prefix));
    assert.equal(fs.realpathSync.native(root), root, 'Refusing cleanup of a redirected workspace');
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

async function main() {
  const { values: { quick } } = parseArgs({ options: { quick: { type: 'boolean', default: false } } });
  assert.ok(process.platform === 'win32' && process.arch === 'x64', 'Run the native benchmark on Windows x64');
  const binary = new URL('../../build/generated/halo-workspace.exe', import.meta.url);
  assert.ok(fs.existsSync(binary), 'Run npm run build:native first');
  const report = {
    startedAt: new Date().toISOString(), quick, platform: process.platform, arch: process.arch, node: process.version,
    nativeSha256: createHash('sha256').update(fs.readFileSync(binary)).digest('hex'),
    timing: 'Wall time per request. Cold means an empty index, not a flushed OS cache. One Worker starts on the first query and is reused across sizes. Each size starts a new native process. P95 uses nearest rank.',
    changes: 'Rust uses native notifications. JS and Worker run before Rust. Timings exclude the wait between each mutation and its query. refreshed counts directories enumerated during a query.',
    results: [],
  };
  let worker;
  async function workerSearch(root, query) {
    worker ??= new Worker(new URL(import.meta.url), { env: {}, execArgv: [] });
    const response = once(worker, 'message', { signal: AbortSignal.timeout(60000) });
    worker.postMessage({ root, query });
    return (await response)[0];
  }
  try {
    for (const files of quick ? [1000] : [10000, 100000]) report.results.push(await benchmark(files, workerSearch));
  } finally {
    await worker?.terminate();
  }
  const directory = new URL('../results/', import.meta.url);
  fs.mkdirSync(directory, { recursive: true });
  const output = new URL(quick ? 'workspace-benchmark-quick.json' : 'workspace-benchmark.json', directory);
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  console.log('PASS all results matched the fixture, no fallback. Report: test/results/' + path.basename(output.pathname));
}

if (isMainThread) await main();
else parentPort.on('message', async ({ root, query }) => {
  parentPort.postMessage(await searchWorkspace(root, query, neverCancelled));
});
