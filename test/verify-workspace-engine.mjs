import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { affectsSearch, createWorkspaceSearch } from '../src/main/workspace-engine.mjs';
import { searchWorkspace } from '../src/main/workspace-tree.mjs';
import { TREE_IGNORED } from '../src/main/tree-watch.mjs';

assert.ok(affectsSearch('rename', 'src/.a'));
assert.ok(affectsSearch('rename', 'dist'));
assert.ok(affectsSearch('change', null));
assert.ok(!affectsSearch('change', 'src/main.mjs'));
assert.ok(!affectsSearch('rename', 'src\\dist\\generated.js'));
assert.ok(!affectsSearch('rename', '.git/logs/HEAD'));

const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'halo-mentions-')));
const root = path.join(temp, '项目 A'), other = path.join(temp, 'B');
const file = path.join(root, '测试.txt');
const row = { name: path.basename(file), path: file, dir: false };
const expected = { root, total: 1, tree: [row] };
const requests = [], children = [], samples = [];
let respond, time = 0, fallbackCount = 0;
function launch(binary, args, options) {
  assert.equal(path.basename(binary), 'halo-workspace.exe');
  assert.deepEqual(args, []);
  assert.deepEqual(Object.keys(options.env).sort(), ['PATH', 'SystemRoot', 'WINDIR']);
  assert.ok(options.windowsHide);
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), killed: false,
    kill() { this.killed = true; },
  });
  child.stdin.on('data', data => {
    const request = JSON.parse(data.toString());
    requests.push(request);
    assert.ok(['searchWatched', 'search'].includes(request.op));
    assert.deepEqual(request.ignore, [...TREE_IGNORED]);
    queueMicrotask(() => respond(request, child));
  });
  children.push(child);
  return child;
}
function success({ id, op }, child, fields = {}) {
  const metrics = op === 'searchWatched' ? { watching: true, refreshed: 1 } : {};
  const buf = Buffer.from(JSON.stringify({ id, ok: true, cached: false, scanned: 1, tree: [row], ...metrics, ...fields }) + '\n');
  const split = Math.max(1, buf.indexOf('测') + 1);
  child.stdout.write(buf.subarray(0, split));
  child.stdout.write(buf.subarray(split));
}
const engine = createWorkspaceSearch({ enabled: true, launch, now: () => time, timeoutMs: 100,
  retryMs: 1000, idleMs: 80, onSample: sample => samples.push(sample),
  fallback(...args) { fallbackCount++; return searchWorkspace(...args); } });
const search = () => engine.search(root, '测试');
async function exercise() {
  respond = success;
  assert.deepEqual(await search(), expected);
  assert.equal(samples.length, 1);
  const old = search(), superseded = search(), latest = search();
  assert.equal((await old).total, 0);
  assert.equal((await superseded).total, 0);
  assert.deepEqual(await latest, expected);
  assert.equal(requests.length, 3);
  assert.equal(children.length, 1);
  assert.equal(fallbackCount, 0);
  const revision = requests.at(-1).revision;
  engine.changed('change', 'src/ordinary.txt');
  engine.changed('rename', 'node_modules/pkg');
  for (let i = 0; i < 12; i++) engine.changed('rename', 'src/新文件');
  assert.deepEqual(await search(), expected);
  assert.equal(requests.at(-1).op, 'searchWatched');
  assert.equal(requests.at(-1).revision, revision);
  assert.deepEqual(requests.at(-1).changes, ['src/新文件']);
  const raced = search();
  engine.changed('rename', 'second');
  assert.deepEqual(await raced, expected);
  assert.deepEqual(requests.at(-2).changes, []);
  assert.deepEqual(requests.at(-1).changes, ['second']);
  assert.equal(fallbackCount, 0, 'A single edit during a query retries incrementally');
  for (const uncertain of [null, '../outside', 'src/\uFFFD', 'C:\\temp']) {
    engine.changed('rename', uncertain);
    await search();
    assert.deepEqual(requests.at(-1).changes, []);
    assert.notEqual(requests.at(-1).revision, requests.at(-2).revision);
  }
  for (let i = 0; i < 257; i++) engine.changed('rename', 'burst-' + i);
  await search();
  assert.notEqual(requests.at(-1).revision, requests.at(-2).revision);
  assert.deepEqual(requests.at(-1).changes, []);
  const interrupted = search();
  engine.invalidate();
  assert.deepEqual(await interrupted, expected);
  assert.equal(fallbackCount, 1);
  await search();
  assert.notEqual(requests.at(-1).revision, requests.at(-2).revision);
  await engine.search(root, '测试', () => false, false);
  assert.equal(requests.at(-1).op, 'search');
  assert.notEqual(requests.at(-1).revision, requests.at(-2).revision);
  const closed = search();
  engine.dispose();
  assert.equal((await closed).total, 0);
  assert.ok(children.at(-1).killed);
  const previous = search();
  respond = (request, proc) => success(request, proc, { tree: [] });
  assert.deepEqual(await engine.search(other, '测试'), { root: other, total: 0, tree: [] });
  assert.equal((await previous).total, 0);
  assert.ok(children.at(-2).killed);
  assert.equal((await engine.search(root, '测试', () => true)).total, 0);
  const wrong = fields => (request, child) => success(request, child, fields);
  for (respond of [
    wrong({ id: -1 }), wrong({ ok: false, error: 'index_limit' }), wrong({ tree: Array(41).fill(row) }),
    wrong({ refreshed: -1 }), wrong({ watching: false, cached: true }), wrong({ watching: null }),
    wrong({ tree: [{ ...row, path: path.join(other, row.name) }] }),
    wrong({ tree: [{ ...row, path: path.join(root, 'node_modules', row.name) }] }),
    wrong({ tree: [{ ...row, dir: true }] }), wrong({ tree: [row, row] }),
    (_r, child) => child.stdout.write('not json\n'),
    (_r, child) => child.stdout.write('x'.repeat(4 * 1024 * 1024 + 1)),
    (_r, child) => child.emit('exit', 1),
    (_r, child) => child.emit('error', Error('ENOENT')),
    () => {}, // timeout
  ]) {
    const before = fallbackCount;
    assert.deepEqual(await search(), expected);
    assert.equal(fallbackCount, before + 1);
    assert.ok(children.at(-1).killed);
    const count = children.length;
    assert.deepEqual(await search(), expected);
    assert.equal(children.length, count, 'cooldown');
    time += 1001;
  }
  respond = success;
  assert.deepEqual(await search(), expected);
  await sleep(120);
  assert.ok(children.at(-1).killed, 'idle shutdown');
  const unavailable = createWorkspaceSearch({ enabled: true, file: path.join(temp, 'missing.exe') });
  try { assert.deepEqual(await unavailable.search(root, '测试'), expected); }
  finally { unavailable.dispose(); }
  const disabled = createWorkspaceSearch({ enabled: false, launch: () => assert.fail('disabled') });
  assert.deepEqual(await disabled.search(root, '测试'), expected);
  console.log('PASS workspace pipe, invalidation, rapid typing, cancellation, isolation, idle and JS fallback');
}

async function nativeRestart() {
  const processes = [], hits = [];
  let now = 0, fallbacks = 0;
  const real = createWorkspaceSearch({
    launch(...args) {
      const proc = spawn(...args);
      processes.push(proc);
      return proc;
    },
    now: () => now, retryMs: 1000, onSample: sample => hits.push(sample),
    fallback(...args) { fallbacks++; return searchWorkspace(...args); },
  });
  const name = 'restart-新.txt', added = path.join(root, name);
  const query = () => real.search(root, name);
  try {
    assert.equal((await query()).total, 0);
    assert.equal(hits[0].watching, true);
    const exited = once(processes[0], 'exit');
    assert.ok(processes[0].kill());
    await exited;

    // A negative result from the old process must not survive its downtime.
    fs.writeFileSync(added, '', { flag: 'wx' });
    const current = { root, tree: [{ name, path: added, dir: false }], total: 1 };
    assert.deepEqual(await query(), current);
    assert.equal(fallbacks, 1);
    assert.equal(processes.length, 1, 'retry cooldown');
    now += 1000;
    assert.deepEqual(await query(), current);
    assert.equal(processes.length, 2);
    assert.equal(hits[1].cached, false);
    assert.equal(hits[1].watching, true);
    fs.unlinkSync(added);
    assert.equal((await query()).total, 0);
    assert.equal(fallbacks, 1);
    assert.ok(hits[2].cached && hits[2].refreshed === 1);
    console.log('PASS native process termination, JS fallback, restart and watch recovery');
  } finally { real.dispose(); }
}

async function native() {
  const hits = [];
  const real = createWorkspaceSearch({ onSample: sample => hits.push(sample),
    fallback() { assert.fail('unexpected JS fallback'); } });
  async function compare(query, cwd = root, watching = true) {
    const before = hits.length;
    const data = await real.search(cwd, query, () => false, watching);
    assert.deepEqual(data, await searchWorkspace(cwd, query, () => false), query);
    assert.equal(hits.length, before + 1);
    return data;
  }
  try {
    for (const folder of ['.hidden', 'dist', 'src', 'src/node_modules', 'lib', 'lib/深 层']) {
      fs.mkdirSync(path.join(root, folder), { recursive: true });
      fs.writeFileSync(path.join(root, folder, 'OnlyHere.mjs'), '');
    }
    fs.writeFileSync(path.join(other, 'outside.txt'), '');
    fs.symlinkSync(other, path.join(root, 'linked'), 'junction');
    for (let i = 0; i < 120; i++) fs.writeFileSync(path.join(root, 'src', 'Match' + i), '');
    assert.equal((await compare('match')).total, 40);
    assert.equal(hits.at(-1).cached, false);
    assert.equal((await compare('onlyHERE')).total, 3);
    assert.ok(hits.at(-1).cached && hits.at(-1).scanned > hits[0].scanned);
    for (const query of ['测试', '深 层', 'linked', '.hidden', 'dist', 'outside', 'node_modules', '.mjs', '']) {
      await compare(query);
    }
    assert.equal(hits.at(-1).watching, true);
    assert.equal(hits.at(-1).refreshed, 0);
    // No JS notifications here. These edits must be discovered by the Rust watcher.
    const checkDelta = async (query, expectedCount, directories) => {
      const result = await compare(query);
      assert.equal(result.total, expectedCount);
      assert.ok(hits.at(-1).watching && hits.at(-1).cached);
      assert.equal(hits.at(-1).refreshed, directories, query);
    };
    const added = path.join(root, 'lib', '深 层', 'delta-新.txt');
    const moved = path.join(root, 'src', 'delta-移动.txt');
    fs.writeFileSync(added, '');
    await checkDelta('delta-', 1, 1);
    fs.appendFileSync(added, 'contents only');
    fs.writeFileSync(path.join(root, 'dist', 'delta-ignored'), '');
    await checkDelta('delta-', 1, 0);
    fs.renameSync(added, moved);
    await checkDelta('delta-', 1, 2);
    fs.unlinkSync(moved);
    await checkDelta('delta-', 0, 1);
    const first = path.join(root, 'new-dir'), second = path.join(root, 'renamed-dir');
    fs.mkdirSync(path.join(first, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(first, 'nested', 'delta-nested'), '');
    await checkDelta('delta-', 1, 3);
    fs.renameSync(first, second);
    await checkDelta('delta-', 1, 3);
    fs.renameSync(second, path.join(other, 'away'));
    fs.symlinkSync(other, second, 'junction');
    await checkDelta('delta-', 0, 1);
    await checkDelta('outside', 0, 0);
    fs.unlinkSync(second);
    fs.writeFileSync(second, '');
    await checkDelta('renamed-dir', 1, 1);
    // Parent directory renamed while a search is suspended after the 40th result.
    real.invalidate();
    assert.equal((await compare('match')).total, 40);
    fs.renameSync(path.join(root, 'src'), path.join(root, 'renamed-src'));
    await compare('match');
    await compare('onlyHERE');
    assert.equal(hits.at(-1).watching, true);
    console.log('PASS native-only incremental edits, ignored changes, moves, subtree replacement and partial results');
    fs.renameSync(file, path.join(root, 'new.txt'));
    real.invalidate();
    assert.equal((await compare('测试')).total, 0);
    assert.equal(hits.at(-1).cached, false);
    assert.equal((await compare('new.txt')).total, 1);
    fs.unlinkSync(path.join(root, 'new.txt'));
    assert.equal((await compare('new.txt', root, false)).total, 0);
    assert.equal(hits.at(-1).cached, false);
    assert.equal((await compare('outside', other)).total, 1);
    assert.equal(hits.at(-1).cached, false);
    assert.equal((await compare('outside')).total, 0);
    fs.renameSync(root, path.join(temp, 'previous'));
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, 'new-root'), '');
    assert.equal((await compare('new-root')).total, 1);
    assert.equal(hits.at(-1).cached, false, 'A replacement root must reacquire its watch');
    fs.writeFileSync(path.join(root, 'again'), '');
    await checkDelta('again', 1, 1);
    console.log('PASS native workspace parity, incremental BFS, 40 matches, Unicode, junction, rename, delete and root switch');
  } finally { real.dispose(); }
}
try {
  fs.mkdirSync(root);
  fs.mkdirSync(other);
  fs.writeFileSync(file, 'fixture');
  await exercise();
  if (process.argv.includes('--native')) {
    await nativeRestart();
    await native();
  }
} finally {
  engine.dispose();
  assert.equal(path.dirname(root), temp);
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
}
