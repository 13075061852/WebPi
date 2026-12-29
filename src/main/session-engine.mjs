// The session reader shares the installed executable, never the search process
// or its lifetime. Only the main process enumerates Pi's session directories.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { workspaceExecutable } from './workspace-engine.mjs';

const MAX_FILES = 256;
const MAX_REQUEST = 64 * 1024;
const MAX_REPLY = 8 * 1024 * 1024;
const modes = new Set(['full', 'hit', 'append']);
const text = value => typeof value === 'string';
const optionalText = value => value == null || text(value);
const time = value => optionalText(value) || Number.isFinite(value);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const counter = value => value == null || Number.isFinite(value);
const counters = ['input', 'output', 'cacheRead', 'cacheWrite', 'cacheWrite1h', 'totalTokens'];
function validUsage(value) {
  return object(value) && counters.every(key => counter(value[key])) &&
    (value.cost == null || (object(value.cost) && counter(value.cost.total)));
}
function validJob(job) {
  return object(job) && (job.usage == null || validUsage(job.usage)) &&
    (job.usageCalls == null || (Array.isArray(job.usageCalls) && job.usageCalls.every(call =>
      object(call) && time(call.timestamp) && (call.usage == null || validUsage(call.usage)))));
}

function validEntry(entry) {
  if (!entry || !time(entry.timestamp)) return false;
  if (entry.type === 'session') return optionalText(entry.cwd);
  if (entry.type === 'session_info') return text(entry.name);
  if (entry.type === 'custom') return entry.customType === 'halo.next-prompt.usage' && validUsage(entry.data?.usage);
  const message = entry.message;
  if (entry.type !== 'message' || !message || !time(message.timestamp)) return false;
  if (message.role === 'user') return text(message.content);
  if (message.role === 'assistant') return optionalText(message.provider) && optionalText(message.model) && validUsage(message.usage);
  const jobs = message.details?.subagents;
  return message.role === 'toolResult' && message.toolName === 'delegate_tasks' && Array.isArray(jobs) && jobs.every(validJob);
}

function validRow(row, op) {
  if (row === null) return true; // Unsupported layout, raced file or budget limit.
  if (!row || !modes.has(row.mode) || !Number.isSafeInteger(row.parsed) || row.parsed < 0 ||
    !Number.isSafeInteger(row.mtime)) return false;
  const data = row.data;
  if (op === 'usage') return Array.isArray(data) && data.every(validEntry);
  return data === null || (data && text(data.id) && text(data.cwd) && optionalText(data.created) &&
    text(data.first) && data.first.length <= 200 && text(data.name) && data.name.length <= 200 &&
    Number.isSafeInteger(data.messageCount) && data.messageCount > 0 && Number.isFinite(data.activity) &&
    Array.isArray(data.times) && data.times.every(text));
}

export function createSessionEngine({
  file = workspaceExecutable, launch = spawn, idleMs = 60000, timeoutMs = 15000,
  retryMs = 15000, now = () => performance.now(), onSample = (_sample) => {},
  enabled = process.platform === 'win32' && process.arch === 'x64' && process.env.HALO_SESSION_ENGINE !== 'js',
  adaptive = false,
} = {}) {
  let child, pending, idle, sequence = 0, retryAfter = 0, disposed = false;
  let queue = Promise.resolve();
  const available = () => enabled && !disposed && now() >= retryAfter;
  function close(failed = false) {
    if (failed) retryAfter = now() + retryMs;
    clearTimeout(idle);
    const old = child;
    child = undefined;
    pending?.finish();
    if (old) {
      old.stdin.destroy();
      old.stdout.destroy();
      old.kill();
    }
  }
  function start() {
    const system = process.env.SystemRoot || 'C:\\Windows';
    const proc = launch(file, ['--sessions'], {
      cwd: path.dirname(file), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
      env: { SystemRoot: system, WINDIR: system, PATH: path.join(system, 'System32') },
    });
    child = proc;
    const fail = () => { if (child === proc) close(true); };
    for (const emitter of [proc, proc.stdout, proc.stdin]) emitter.on('error', fail);
    proc.once('exit', fail);
    proc.stdout.once('end', fail);
    let chunks = [], size = 0;
    proc.stdout.on('data', chunk => {
      if (child !== proc) return;
      if (!pending || (size += chunk.length) > MAX_REPLY) return fail();
      const end = chunk.indexOf(10);
      chunks.push(chunk);
      if (end < 0) return;
      if (end !== chunk.length - 1) return fail();
      try {
        const reply = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
        chunks = []; size = 0;
        if (reply?.id !== pending.id) return fail();
        if (reply.ok === false && reply.error === 'batch_limit') return pending.finish('split');
        if (reply.ok !== true || !Array.isArray(reply.rows) || reply.rows.length !== pending.count ||
          !reply.rows.every(row => validRow(row, pending.op))) return fail();
        pending.finish(reply.rows);
      } catch { fail(); }
    });
  }
  async function request(op, root, files) {
    if (!available()) return;
    const id = ++sequence;
    const line = JSON.stringify({ id, op, root, files }) + '\n';
    if (Buffer.byteLength(line) > MAX_REQUEST) return 'split';
    clearTimeout(idle);
    if (!child) {
      try { start(); } catch { close(true); return; }
    }
    return new Promise(resolve => {
      const timer = setTimeout(() => close(true), timeoutMs);
      pending = { id, op, count: files.length, finish(result) {
        pending = undefined;
        clearTimeout(timer);
        if (child) idle = setTimeout(() => close(), idleMs).unref();
        resolve(result);
      } };
      try { child.stdin.write(line); } catch { close(true); }
    });
  }

  // One bounded batch per turn keeps a long usage scan from monopolising the
  // sidebar. Validate the entire reply before callers can count any records.
  async function* batches(op, root, names) {
    let limit = MAX_FILES;
    for (let start = 0; start < names.length;) {
      let count = Math.min(names.length - start, limit), rows;
      while (available()) {
        const files = names.slice(start, start + count);
        const task = queue.then(() => request(op, root, files));
        queue = task.then(() => {}, () => {});
        const result = await task.catch(() => { close(true); });
        if (result !== 'split') { rows = result; break; }
        if (count === 1) break;
        count = Math.ceil(count / 2);
        limit = count;
      }
      if (disposed) return;
      if (!rows) rows = Array(count).fill(null);
      const sample = { op, files: count, full: 0, hit: 0, append: 0, parsed: 0, fallback: 0 };
      for (const row of rows) {
        if (row) { sample[row.mode]++; sample.parsed += row.parsed; }
        else sample.fallback++;
      }
      onSample(sample);
      yield { start, rows };
      start += count;
    }
  }
  // A process launch and round trip cost more than the existing JS cache on
  // small histories. Large summaries can still opt in individually on a miss.
  const preferBatch = count => available() && (!adaptive || count >= 64);
  return { batches, available, preferBatch, get disposed() { return disposed; },
    dispose() { disposed = true; close(); } };
}
