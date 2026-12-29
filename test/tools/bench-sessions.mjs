// npm run bench:sessions [-- --quick --baseline <trusted source snapshot>]
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createSessionEngine } from '../../src/main/session-engine.mjs';

const project = fileURLToPath(new URL('../../', import.meta.url));
const prefix = 'halo-session-bench-';
const rounds = 3;
const ms = value => +value.toFixed(3);
const sha256 = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const noon = new Date(2026, 0, 15, 12).getTime();
const runtime = { getModel: () => ({ cost: { input: 2, output: 8, cacheRead: 1, cacheWrite: 3 } }) };

async function modules(directory) {
  const hashes = {};
  async function load(name) {
    const file = path.join(directory, 'src/main', name + '.mjs');
    hashes[name] = sha256(file);
    return import(pathToFileURL(file).href);
  }
  const { ConversationIndex } = await load('conversation/conversation-index');
  const { UsageSessionReader } = await load('usage-session-reader');
  const { usageSummary } = await load('usage-summary');
  return { ConversationIndex, UsageSessionReader, usageSummary, hashes };
}

// Use only Pi's directory discovery interface. Both readers still do their own
// enumeration, I/O, parsing, overlay, ordering and pricing on every request.
class SessionManager {
  static create(cwd) { return new SessionManager(cwd); }
  constructor(cwd) { this.directory = cwd; }
  getSessionDir() { return this.directory; }
  usesDefaultSessionDir() { return true; }
}
const sdk = { CURRENT_SESSION_VERSION: 3, SessionManager };

const line = entry => JSON.stringify(entry) + '\n';
const iso = time => new Date(time).toISOString();
const message = (time, data) => line({ type: 'message', timestamp: iso(time), message: { ...data, timestamp: time } });
const assistant = (time, output) => message(time, {
  role: 'assistant', provider: 'openai-codex', model: 'fixture', content: [{ type: 'text', text: '答复' }],
  usage: { input: 127, output, cacheRead: 16, cacheWrite: 12, cacheWrite1h: 4, cost: { total: 0 } },
});
function initial(root, i, edited = false) {
  const t = noon - 1000 * (i + 1);
  let text = line({ type: 'session', version: 3, id: 'id-' + i, cwd: root, timestamp: iso(t) })
    + message(t, { role: 'user', content: [{ type: 'text', text: (edited ? '改写 ' : '原始 ') + i }] })
    + assistant(t + 1, edited ? 80 : 40);
  if (i % 10 === 9) {
    const usage = { input: 18, output: 2, cost: { total: 0.002 } };
    const data = { provider: 'example', model: 'worker', usage };
    const job = { ...data, id: 'child', usageCalls: [{ usage, timestamp: t + 2 }] };
    text += message(t + 2, { role: 'toolResult', toolName: 'delegate_tasks', details: { subagents: [job, job] } })
      + line({ type: 'custom', customType: 'halo.next-prompt.usage', data, timestamp: iso(t + 3) })
      + line({ type: 'session_info', name: '重命名 ' + i });
  }
  return Buffer.from(text);
}

function populate(root, files, pairs) {
  const sizes = new Map();
  const target = path.join(root, '00000.jsonl');
  for (let i = 0; i < files; i++) {
    const file = path.join(root, String(i).padStart(5, '0') + '.jsonl');
    const bytes = initial(root, i);
    fs.writeFileSync(file, bytes, { flag: 'wx' });
    sizes.set(file, bytes.length);
  }
  // A single large session contains 1 MiB image and tool payloads separated
  // by small billable calls. Build it without retaining a file-sized string.
  if (pairs) {
    const data = 'A'.repeat(1024 * 1024);
    for (let i = 0; i < pairs; i++) {
      const t = noon - 900 + i * 3;
      fs.appendFileSync(target, message(t, { role: 'user', content: [{ type: 'image', mimeType: 'image/png', data }] })
        + message(t + 1, { role: 'toolResult', toolCallId: 'i', toolName: 'read', content: data })
        + assistant(t + 2, 12));
    }
    sizes.set(target, fs.statSync(target).size);
  }
  const before = sizes.get(target), append = Buffer.from(assistant(noon - 1, 24));
  const original = initial(root, 0), replacement = initial(root, 0, true);
  assert.equal(original.length, replacement.length);
  function overwrite(data) {
    const fd = fs.openSync(target, 'r+');
    try { assert.equal(fs.writeSync(fd, data, 0, data.length, 0), data.length); }
    finally { fs.closeSync(fd); }
  }
  return {
    root, files, sizes, target, bytes: [...sizes.values()].reduce((a, b) => a + b, 0),
    calls: files + 2 * Math.floor(files / 10) + pairs,
    append() { fs.appendFileSync(target, append); sizes.set(target, before + append.length); },
    rewrite() { overwrite(replacement); },
    reset() { fs.truncateSync(target, before); overwrite(original); sizes.set(target, before); },
  };
}

function reader({ ConversationIndex, UsageSessionReader, usageSummary }, op, root, engine) {
  if (op === 'usage') {
    const usage = new UsageSessionReader({ engine });
    return () => usageSummary(root, 30, runtime, usage);
  }
  const index = new ConversationIndex({ engine });
  const store = { data: {}, save() {} };
  const pool = new Map(), servers = new Map();
  return () => index.list(sdk, root, undefined, pool, servers, store);
}

async function measure(read, method, fixture, batches) {
  let bytes = 0, opened = 0;
  const stream = fs.createReadStream;
  // Count baseline input without adding any stat calls. A native fallback
  // also shows up here, even if it never reached the sample callback.
  fs.createReadStream = (file, options) => {
    if (fixture.sizes.has(file)) { opened++; bytes += fixture.sizes.get(file); }
    return stream(file, options);
  };
  let last = performance.now(), gap = 0;
  const tick = () => { const now = performance.now(); gap = Math.max(gap, now - last); last = now; };
  const timer = setInterval(tick, 10);
  try {
    const start = performance.now();
    const result = await read();
    const elapsed = performance.now() - start;
    tick();
    const sample = { method, ms: ms(elapsed), maxTickGapMs: ms(gap) };
    if (method === 'js') {
      return { result, sample: { ...sample, streams: opened, streamedBytes: bytes } };
    }
    if (method === 'rust') assert.equal(opened, 0, 'Unexpected fallback to JS session streams');
    const native = { batches: batches.length };
    for (const key of ['files', 'full', 'hit', 'append', 'fallback', 'parsed']) {
      native[key] = batches.reduce((sum, part) => sum + part[key], 0);
      assert.ok(Number.isSafeInteger(native[key]) && native[key] >= 0, 'Missing native metric: ' + key);
    }
    if (method === 'rust') assert.equal(native.files, fixture.files, 'All files must be accounted for');
    assert.equal(native.fallback, 0);
    assert.equal(native.full + native.hit + native.append, native.files);
    return { result, sample: { ...sample, ...native, streams: opened, streamedBytes: bytes } };
  } finally {
    clearInterval(timer);
    fs.createReadStream = stream;
  }
}

async function replay(fixture, modules, op, round, samples) {
  const batches = [];
  const engine = createSessionEngine({ onSample: part => batches.push(part) });
  const order = round % 2 ? ['js', 'rust'] : ['rust', 'js'];
  // Large directories use the same Rust path in the app. For the small
  // cases, also measure the application's selection and local cache.
  const adaptive = createSessionEngine({ adaptive:true, onSample:part => batches.push(part) });
  if (fixture.files < 64) order.splice(round - 1, 0, 'auto');
  const js = reader(modules.js, op, fixture.root);
  const rust = reader(modules.rust, op, fixture.root, engine);
  const auto = reader(modules.rust, op, fixture.root, adaptive);
  try {
    for (const scenario of ['cold', 'warm', 'append', 'rewrite']) {
      if (scenario === 'append') fixture.append();
      if (scenario === 'rewrite') fixture.rewrite();
      const results = {};
      for (const method of order) {
        batches.length = 0;
        const { result, sample } = await measure({rust,js,auto}[method], method, fixture, batches);
        if (method === 'js' && scenario === 'cold') assert.equal(sample.streamedBytes, fixture.bytes);
        if (method === 'rust') {
          assert.ok(batches.every(batch => batch.op === op));
          if (scenario === 'cold') assert.equal(sample.full, fixture.files);
          if (fixture.files === 1 && scenario === 'warm') assert.equal(sample.hit, 1);
          if (fixture.files === 1 && scenario === 'append') assert.equal(sample.append, 1);
          if (scenario === 'rewrite') assert.ok(sample.full >= 1);
        } else if (method === 'auto') {
          const large = op === 'summaries' && fixture.files === 1;
          const changed = scenario === 'cold' ? fixture.files : Number(scenario !== 'warm');
          assert.equal(sample.files, large ? changed : 0);
          assert.equal(sample.streams, large ? 0 : changed);
        }
        samples.push({ round, op, scenario, ...sample });
        results[method] = result;
      }
      assert.deepEqual(results.rust, results.js, [op, scenario, round].join(' / '));
      if (results.auto) assert.deepEqual(results.auto, results.js, [op, scenario, round, 'app'].join(' / '));
      const rows = op === 'usage' ? results.js.sessionDetails : results.js;
      assert.equal(rows.length, fixture.files);
      const target = rows.find(row => row.file === fixture.target);
      assert.equal(target.name, scenario === 'rewrite' ? '改写 0' : '原始 0');
      const changed = scenario === 'append' || scenario === 'rewrite';
      if (op === 'usage') assert.equal(results.js.totals.calls, fixture.calls + Number(changed));
      if (changed) assert.equal(+new Date(target.modified), noon - 1);
    }
  } finally {
    engine.dispose();
    adaptive.dispose();
    fixture.reset();
  }
}

function summarize(samples) {
  return [...Map.groupBy(samples, item => item.op + '/' + item.scenario).values()].map(group => {
    const { op, scenario } = group[0];
    const forMethod = method => group.filter(item => item.method === method);
    const median = (method, key = 'ms') => forMethod(method).map(item => item[key]).sort((a, b) => a - b)[Math.floor(rounds / 2)];
    const jsMs = median('js'), rustMs = median('rust');
    const appMs = forMethod('auto').length ? median('auto') : rustMs;
    return { op, scenario, jsMs, rustMs, appMs, speedup: ms(jsMs / appMs),
      streamedBytes: median('js', 'streamedBytes'), parsedBytes: median('rust', 'parsed') };
  });
}

async function benchmark(files, pairs, modules) {
  const temp = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(temp, prefix));
  const created = fs.lstatSync(root, { bigint: true });
  const realNow = Date.now, wallStart = realNow();
  try {
    const fixture = populate(root, files, pairs);
    const samples = [];
    // Keep the moving 30-day window stable across midnight without freezing timeouts.
    Date.now = () => noon + (realNow() - wallStart);
    for (let round = 1; round <= rounds; round++) {
      for (const op of ['summaries', 'usage']) {
        console.log(files + ' file(s), ' + fixture.bytes + ' bytes, ' + op + ', round ' + round);
        await replay(fixture, modules, op, round, samples);
      }
    }
    const rows = summarize(samples);
    console.table(rows);
    return { files, imageToolPairs: pairs, bytes: fixture.bytes, rows, samples };
  } finally {
    Date.now = realNow;
    const current = fs.lstatSync(root, { bigint: true });
    assert.ok(current.isDirectory() && current.dev === created.dev && current.ino === created.ino);
    assert.equal(path.dirname(root), temp);
    assert.ok(path.basename(root).startsWith(prefix));
    assert.equal(fs.realpathSync.native(root), root, 'Refusing cleanup of a redirected directory');
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

const { values: { quick, baseline } } = parseArgs({ options: {
  quick: { type: 'boolean', default: false }, baseline: { type: 'string' },
} });
assert.ok(process.platform === 'win32' && process.arch === 'x64', 'Run this native benchmark on Windows x64');
const js = await modules(baseline == null ? project : path.resolve(baseline));
const rust = await modules(project);
const report = {
  startedAt: new Date().toISOString(), quick, rounds, platform: process.platform, arch: process.arch, node: process.version,
  baseline: { mode: baseline == null ? 'current-js-fallback' : 'snapshot', hashes: js.hashes },
  routing: 'rust forces native with no fallback. appMs measures automatic selection for small directories. For 1k/10k auto uses the measured Rust batch path. speedup compares jsMs to appMs.',
  incremental: { hashes: rust.hashes, bridge: sha256(path.join(project, 'src/main/session-engine.mjs')),
    binary: sha256(path.join(project, 'build/generated/halo-workspace.exe')) },
  procedure: 'Synthetic local JSONL. Real list and usageSummary including disk, IPC, sorting and pricing. Simulated Pi directory lookup and in-memory settings. Three paired rounds, alternating first method. One fresh engine per operation and round. OS caches retained. Business clock starts at local noon.',
  timing: 'Median wall time in ms. Writes excluded. Warm repeats cold. Append adds a paid reply. Rewrite replaces the original title and output tokens in place, without changing file size. Timer gaps use a 10 ms Node timer, not the renderer.',
  bytes: 'JS streamedBytes count complete opened inputs including skipped lines. Native parsed counts JSONL bytes submitted for parsing, excluding verification reads. Neither metric estimates physical disk traffic.',
  results: [],
};
console.log('Baseline mode:', report.baseline.mode);
for (const [files, pairs] of quick ? [[32, 0], [1, 2]] : [[1000, 0], [10000, 0], [1, 32]]) {
  report.results.push(await benchmark(files, pairs, { js, rust }));
}
report.finishedAt = new Date().toISOString();
const directory = path.join(project, 'test/results');
fs.mkdirSync(directory, { recursive: true });
const output = quick ? 'session-benchmark-quick.json' : 'session-benchmark.json';
fs.writeFileSync(path.join(directory, output), JSON.stringify(report, null, 2) + '\n');
console.log('PASS JS, forced native (no fallback) and automatic summary/usage parity. Report: test/results/' + output);
