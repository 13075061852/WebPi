import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TREE_IGNORED, shouldRefreshTree } from './tree-watch.mjs';
import { searchWorkspace } from './workspace-tree.mjs';

const base = fileURLToPath(new URL('../../', import.meta.url));
export const workspaceExecutable = path.basename(base).endsWith('.asar')
  ? path.join(process.resourcesPath, 'desktop-tools', 'halo-workspace.exe')
  : path.join(base, 'build', 'generated', 'halo-workspace.exe');

// A hidden or generated directory is itself searchable, its children are not.
export function affectsSearch(event, filename) {
  if (!filename) return true;
  if (event !== 'rename') return false;
  const parent = path.posix.dirname(String(filename).replaceAll('\\', '/'));
  return parent === '.' || shouldRefreshTree(parent);
}

// Only names are indexed. Recheck the returned parents (including junctions)
// and current entry types before handing any cached matches to the renderer.
async function validMatches(root, query, tree) {
  if (!Array.isArray(tree) || tree.length > 40) return false;
  if (!tree.length) return true;
  const needle = query.toLowerCase(), parents = new Set(), seen = new Set();
  for (const node of tree) {
    if (!node || Object.keys(node).length !== 3 || typeof node.name !== 'string' || !node.name ||
      typeof node.path !== 'string' || typeof node.dir !== 'boolean' ||
      path.basename(node.path) !== node.name || seen.has(node.path) ||
      !(node.name + ' ' + node.path).toLowerCase().includes(needle)) return false;
    const rel = path.relative(root, node.path);
    if (!rel || path.isAbsolute(rel) || rel.split(path.sep).includes('..') ||
      path.join(root, rel) !== node.path || !affectsSearch('rename', rel)) return false;
    parents.add(path.dirname(node.path));
    seen.add(node.path);
  }
  const real = await fs.realpath(root);
  const paths = await Promise.all([...parents].map(async dir =>
    (await fs.realpath(dir)) === path.join(real, path.relative(root, dir))));
  if (!paths.every(Boolean)) return false;
  const types = await Promise.all(tree.map(async node => (await fs.lstat(node.path)).isDirectory() === node.dir));
  return types.every(Boolean);
}

export function createWorkspaceSearch({ launch = spawn, file = workspaceExecutable, timeoutMs = 10000,
  idleMs = 60000, retryMs = 15000, now = () => performance.now(),
  enabled = process.platform === 'win32' && process.arch === 'x64', watch = true,
  fallback = searchWorkspace, onSample = (_sample) => {} } = {}) {
  let child, pending, idle, inFlight, currentRoot;
  let sequence = 0, revision = 0, retryAfter = 0, generation = 0, hintBytes = 0;
  const hints = new Set();

  function clearHints() {
    hints.clear();
    hintBytes = 0;
  }

  function invalidate() {
    clearHints();
    revision++;
  }

  // Node still watches content and explicitly expanded generated folders for
  // the tree UI. Forward structural hints to cover the interval between
  // native notifications and reject a reply raced by an external edit.
  function changed(event, filename) {
    if (!child) return;
    if (!filename) return invalidate();
    if (event !== 'rename') return;
    const name = String(filename);
    if (/[\0:\uFFFD]/.test(name) || name.split(/[\\/]/).some(s => !s || s === '.' || s === '..')) {
      return invalidate();
    }
    if (!affectsSearch(event, name)) return;
    if (!watch) return invalidate();
    generation++;
    if (hints.has(name)) return;
    hintBytes += Buffer.byteLength(JSON.stringify(name)) + 1;
    if (hints.size >= 256 || hintBytes > 32768) return invalidate();
    hints.add(name);
  }

  function close(failed = false) {
    clearHints();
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
    const proc = launch(file, [], {
      cwd: path.dirname(file), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
      env: { SystemRoot: system, WINDIR: system, PATH: path.join(system, 'System32') },
    });
    child = proc;
    const fail = () => { if (child === proc) close(true); };
    for (const stream of [proc, proc.stdin, proc.stdout]) stream.on('error', fail);
    proc.once('exit', fail);
    proc.stdout.once('end', fail);
    let data = '', bytes = 0;
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', chunk => {
      if (child !== proc) return;
      if (!pending || (bytes += Buffer.byteLength(chunk)) > 4 * 1024 * 1024) return fail();
      data += chunk;
      if (!data.includes('\n')) return;
      try {
        if (data.indexOf('\n') !== data.length - 1) return fail();
        const reply = JSON.parse(data);
        data = '';
        bytes = 0;
        if (reply.id !== pending.id || reply.ok !== true ||
          (pending.watched && (typeof reply.watching !== 'boolean' ||
            !Number.isSafeInteger(reply.refreshed) || reply.refreshed < 0 ||
            (!reply.watching && reply.cached))) ||
          !Number.isSafeInteger(reply.scanned) || reply.scanned < 0 ||
          typeof reply.cached !== 'boolean') return fail();
        pending.finish(reply);
      } catch { fail(); }
    });
  }

  async function request(id, root, query, watched) {
    const line = JSON.stringify({ id, root, query, ignore: [...TREE_IGNORED], revision,
      ...(watched ? { op: 'searchWatched', changes: [...hints] } : { op: 'search' }) }) + '\n';
    if (Buffer.byteLength(line) > 65536 || now() < retryAfter) return;
    clearHints();
    clearTimeout(idle);
    if (!child) {
      try { start(); } catch { close(true); return; }
    }
    return new Promise(resolve => {
      const timeout = setTimeout(() => close(true), timeoutMs);
      pending = { id, watched, finish(reply) {
        clearTimeout(timeout);
        pending = undefined;
        if (child) idle = setTimeout(() => close(), idleMs).unref();
        resolve(reply);
      } };
      try { child.stdin.write(line); } catch { close(true); }
    });
  }

  function dispose() {
    sequence++;
    currentRoot = undefined;
    inFlight = undefined;
    close();
  }

  async function search(root, query, cancelled = () => false, watching = true) {
    if (currentRoot !== root) {
      dispose();
      currentRoot = root;
      retryAfter = 0;
    }
    const id = ++sequence;
    const stale = () => id !== sequence || cancelled();
    const empty = { root, tree: [], total: 0 };
    // Never queue obsolete keystrokes behind a cold scan or kill a useful scan
    // on each keypress. Only the latest caller may consume the result.
    if (inFlight) await inFlight;
    if (stale()) return empty;
    if (!watching) invalidate();
    if (enabled) {
      const version = revision;
      for (let attempt = 0; attempt < 2; attempt++) {
        const before = generation;
        inFlight = request(id, root, query, watch && watching);
        const reply = await inFlight;
        if (stale()) return empty;
        inFlight = undefined;
        if (!reply || version !== revision) break;
        if (before !== generation) continue;
        const valid = await validMatches(root, query, reply.tree).catch(() => false);
        if (stale()) return empty;
        if (version !== revision) break;
        if (before !== generation) continue;
        if (!valid) { close(true); break; }
        onSample({ cached: reply.cached, scanned: reply.scanned,
          watching: reply.watching === true, refreshed: reply.refreshed });
        return { root, tree: reply.tree, total: reply.tree.length };
      }
    }
    if (stale()) return empty;
    const result = await fallback(root, query, stale);
    return stale() ? empty : result;
  }
  return { search, dispose, invalidate, changed };
}
