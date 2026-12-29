import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { conversationTitle, presentConversations } from './conversation-meta.mjs';

const stamp = stat => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
const newest = (a, b) => Number(b.modified) - Number(a.modified);
const keyOf = value => String(value || '').replaceAll('\\', '/').replace(/\/$/, '').toLowerCase();
const fileKey = file => process.platform === 'win32' ? keyOf(file) : file;

function serverRecords(store) {
  const records = new Map();
  for (const row of Object.values(store.data.serverSessions || {})) {
    if (row?.file) records.set(keyOf(row.file), row);
  }
  for (const [serverId, file] of Object.entries(store.data.serverLastSessions || {})) {
    if (file && !records.has(keyOf(file))) records.set(keyOf(file), { serverId, file, name: '历史会话' });
  }
  return records;
}

function userTitle(content) {
  const text = typeof content === 'string' ? content : Array.isArray(content)
    ? content.filter(part => part?.type === 'text').map(part => part.text).join(' ') : '';
  return conversationTitle(text);
}

// Keep Pi's date parsing and fallback order identical for both readers.
function summary(file, mtime, id, cwd, name, first, messageCount, activity, createdAt) {
  const created = typeof createdAt === 'string' ? Date.parse(createdAt) : NaN;
  return {
    file, id: typeof id === 'string' ? id : '', cwd: typeof cwd === 'string' ? cwd : '',
    name: Buffer.from(name || first || '(no messages)').toString(), messageCount,
    modified: activity || (Number.isNaN(created) ? mtime : created),
  };
}

function projectedSummary(file, { data, mtime }) {
  if (!data) return null;
  let activity = data.activity;
  for (const stamp of data.times) {
    const time = Date.parse(stamp);
    if (time > activity) activity = time;
  }
  return summary(file, mtime, data.id, data.cwd, data.name, data.first, data.messageCount, activity, data.created);
}

// Pi 1.10's SessionManager.list also builds allMessagesText for full-text
// search. The sidebar needs only the title, count and activity timestamp.
// Match its JSONL v3 discovery rules without opening/migrating user sessions.
async function readSummary(file, mtime) {
  let header, name, first = '', messageCount = 0, activity = 0;
  const input = fs.createReadStream(file, { encoding: 'utf8' });
  const lines = createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      if (!entry) continue;
      if (!header) {
        if (entry.type !== 'session') return null;
        header = entry;
        continue;
      }
      if (entry.type === 'session_info') name = conversationTitle(entry.name?.trim());
      if (entry.type !== 'message') continue;
      messageCount++;
      const message = entry.message;
      if (!message || !['user', 'assistant'].includes(message.role) || !('content' in message)) continue;
      if (!first && message.role === 'user') first = userTitle(message.content);
      const time = typeof message.timestamp === 'number' ? message.timestamp : Date.parse(entry.timestamp);
      if (time > activity) activity = time;
    }
  } finally {
    lines.close();
    input.destroy();
  }
  if (!header || !messageCount) return null;
  return summary(file, mtime.getTime(), header.id, header.cwd, name, first, messageCount, activity, header.timestamp);
}

export class ConversationIndex {
  #cache = new Map();
  #scans = new Map();
  /** @type {Set<Set<string>>} */
  #pending = new Set();
  #persisted = new WeakSet();
  // Shared by all projects so opening many workspaces cannot multiply I/O.
  #workers = Array.from({ length: 8 }, () => Promise.resolve());
  #limit;
  #engine;

  constructor({ maxFiles = 4096, engine = undefined } = {}) {
    this.#engine = engine;
    this.#limit = Number.isSafeInteger(maxFiles) ? Math.max(0, maxFiles) : 4096;
  }

  get size() { return this.#cache.size; }

  forget(file) {
    const key = fileKey(file);
    if (!this.#cache.delete(file) && process.platform === 'win32') {
      for (const cached of this.#cache.keys()) if (fileKey(cached) === key) this.#cache.delete(cached);
    }
    // Invalidate every waiting consumer, including custom SDK discovery and
    // remote stat calls. No permanent tombstones: a later file can reuse a path.
    for (const removed of this.#pending) removed.add(key);
    this.#scans.delete(fileKey(path.dirname(file)));
  }

  async #read(file, removed, retry = true, allowNative = true) {
    const key = fileKey(file);
    if (this.#engine?.disposed) return null;
    try {
      const before = await fs.promises.lstat(file, { bigint: true });
      if (removed.has(key) || !before.isFile()) return null;
      const version = stamp(before);
      const saved = this.#cache.get(file);
      if (saved) this.#cache.delete(file);
      if (saved?.version === version) {
        this.#cache.set(file, saved);
        return saved.row;
      }
      let projected;
      if (allowNative && before.size >= 4n * 1024n * 1024n && this.#engine?.available()) {
        for await (const batch of this.#engine.batches('summaries', path.dirname(file), [path.basename(file)])) {
          projected = batch.rows[0];
        }
      }
      if (this.#engine?.disposed || removed.has(key)) return null;
      const row = projected ? projectedSummary(file, projected) : await readSummary(file, before.mtime);
      const after = await fs.promises.lstat(file, { bigint: true });
      if (removed.has(key)) return null;
      if (stamp(after) !== version) return retry ? this.#read(file, removed, false, allowNative) : null;
      if (this.#limit && file.length + (row?.id.length || 0) + (row?.cwd.length || 0) <= 8192) {
        this.#cache.set(file, { version, row });
        if (this.#cache.size > this.#limit) this.#cache.delete(this.#cache.keys().next().value);
      }
      return row;
    } catch {
      if (!removed.has(key)) this.#cache.delete(file);
      return null;
    }
  }

  async #map(items, read) {
    let next = 0;
    const results = new Array(items.length);
    const worker = async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await read(items[i]);
      }
    };
    this.#workers = this.#workers.map(previous => previous.then(worker, worker));
    await Promise.all(this.#workers);
    return results.filter(Boolean);
  }

  async #scan(directory, removed) {
    const names = (await fs.promises.readdir(directory)).filter(name => name.endsWith('.jsonl'))
      .sort((a, b) => b.localeCompare(a));
    const files = names.map(name => path.join(directory, name));
    const present = new Set(files);
    for (const file of this.#cache.keys()) {
      if (path.dirname(file) === directory && !present.has(file)) this.#cache.delete(file);
    }
    const rows = new Array(files.length);
    if (this.#engine?.preferBatch(names.length)) {
      for await (const { start, rows: batch } of this.#engine.batches('summaries', directory, names)) {
        const misses = [];
        for (let j = 0; j < batch.length; j++) {
          const i = start + j;
          if (removed.has(fileKey(files[i]))) continue;
          if (batch[j]) rows[i] = projectedSummary(files[i], batch[j]);
          else misses.push(i);
        }
        if (misses.length) await this.#map(misses, async i => { rows[i] = await this.#read(files[i], removed, true, false); });
      }
      return rows.filter(Boolean);
    }
    // Touch hits before inserting misses. A directory just above the LRU
    // limit should not evict all its cache hits while being enumerated.
    const pending = [];
    for (let i = 0; i < files.length; i++) {
      if (this.#cache.has(files[i])) pending.push(i);
    }
    for (let i = 0; i < files.length; i++) {
      if (!this.#cache.has(files[i])) pending.push(i);
    }
    await this.#map(pending, async i => { rows[i] = await this.#read(files[i], removed); });
    return rows.filter(Boolean);
  }

  async #disk(sdk, cwd, sessionDir, removed) {
    const { SessionManager } = sdk;
    // Custom SDKs may use a different storage format. Their public API remains authoritative.
    if (sdk.CURRENT_SESSION_VERSION !== 3 || !SessionManager.prototype?.usesDefaultSessionDir) {
      const rows = await SessionManager.list(cwd, sessionDir || undefined);
      return rows.map(s => ({
        file: s.path || s.file || s.sessionFile, id: s.id || '', cwd: s.cwd,
        name: conversationTitle(s.name || s.firstMessage), modified: s.modified || s.mtime || null,
        messageCount: s.messageCount ?? null,
      })).filter(row => row.file && row.messageCount !== 0 && (row.messageCount != null || fs.existsSync(row.file)));
    }
    // create() resolves Pi's own directory encoding. No file is created until
    // the first message is persisted. Shared custom directories are scanned once.
    const manager = SessionManager.create(cwd, sessionDir || undefined);
    const directory = manager.getSessionDir();
    const key = fileKey(directory);
    let scan = this.#scans.get(key);
    if (!scan) {
      const result = this.#scan(directory, removed).finally(() => {
        if (this.#scans.get(key)?.result === result) this.#scans.delete(key);
      });
      scan = { result, removed };
      this.#scans.set(key, scan);
    }
    const rows = await scan.result;
    const custom = !manager.usesDefaultSessionDir();
    return rows.filter(row => !scan.removed.has(fileKey(row.file)) && (!custom ||
      (row.cwd && fileKey(path.resolve(row.cwd)) === fileKey(manager.getCwd()))));
  }

  async list(sdk, cwd, sessionDir, pool, serverTargets, store) {
    let rows = [];
    const removed = new Set();
    this.#pending.add(removed);
    try { rows = await this.#disk(sdk, cwd, sessionDir, removed); }
    catch { /* A workspace may have no session directory yet. Keep live tasks visible. */ }
    finally { this.#pending.delete(removed); }
    const project = keyOf(cwd);
    const remote = new Set([...Object.keys(store.data.serverSessions || {}),
      ...Object.values(store.data.serverLastSessions || {})].map(keyOf));
    const local = new Map();
    for (const row of rows) {
      if (removed.has(fileKey(row.file))) continue;
      const key = keyOf(row.file);
      if ((row.cwd && keyOf(row.cwd) !== project) || remote.has(key) || serverTargets.has(row.id)) continue;
      // Return a new view. Running flags, custom titles and message counts can
      // change without any file edits, including during a shared directory scan.
      local.set(key, { file: row.file, id: row.id, name: row.name, modified: new Date(row.modified || 0),
        messageCount: row.messageCount, running: false });
    }
    for (const ctx of pool.values()) {
      const session = ctx.runtime.session, file = session.sessionFile;
      if (!file || removed.has(fileKey(file)) || keyOf(ctx.cwd) !== project) continue;
      const key = keyOf(file);
      if (remote.has(key) || serverTargets.has(session.sessionId)) { local.delete(key); continue; }
      const messages = session.messages || [];
      const running = !!ctx.busy || !!session.isStreaming;
      const existing = local.get(key);
      if (existing) {
        this.#persisted.add(session);
        existing.running = running;
        existing.messageCount = Math.max(existing.messageCount || 0, messages.length);
      } else if (messages.length && (running || !this.#persisted.has(session))) {
        const first = messages.find(message => message.role === 'user');
        local.set(key, { file, id: session.sessionId || '', name: userTitle(first?.content) || '新会话',
          modified: messages.at(-1)?.timestamp || ctx.turn?.startedAt || ctx.createdAt || Date.now(),
          messageCount: messages.length, running });
      }
    }
    return presentConversations(store, [...local.values()].sort(newest));
  }

  async servers(pool, serverTargets, store) {
    const removed = new Set();
    this.#pending.add(removed);
    let saved;
    try {
      saved = await this.#map([...serverRecords(store).values()], async ({file}) => {
        try {
          const stats = await fs.promises.stat(file);
          return stats.isFile() && { file, mtime: stats.mtimeMs };
        } catch { return null; }
      });
    } finally { this.#pending.delete(removed); }
    // Server removal and background message completion can both replace the
    // store records during stat. Merge file times into the current records.
    const current = serverRecords(store), rows = new Map();
    for (const {file, mtime} of saved) {
      const key = keyOf(file), row = current.get(key);
      if (row && !removed.has(fileKey(file))) rows.set(key, { ...row, modified: row.modified || mtime });
    }
    for (const ctx of pool.values()) {
      const session = ctx.runtime.session, serverId = serverTargets.get(session.sessionId);
      if (!serverId || !session.sessionFile || removed.has(fileKey(session.sessionFile))) continue;
      const file = session.sessionFile, key = keyOf(file), row = rows.get(key);
      rows.set(key, { ...row, serverId, file, name: row?.name || '新会话',
        modified: row?.modified || ctx.createdAt, running: !!ctx.busy || !!session.isStreaming });
    }
    return presentConversations(store, [...rows.values()].sort(newest));
  }
}
