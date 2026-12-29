import fs from 'node:fs';
import path from 'node:path';
import { writePrivateFile } from '../private-json.mjs';
import { recentCommands, restoreBytes } from '../../shared/terminal-retention.mjs';
import { TerminalVault, TerminalDataError } from './terminal-vault.mjs';

const projectKey = value => path.resolve(value).replace(/\\/g, '/').replace(/\/$/, '').toLowerCase();
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(value);
const historyFiles = ['.log', '.recent.log', '.commands.json', '.commands.enc'];
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
// A restored index can omit files written later. For unlisted terminals only
// accept UUIDs and the exact legacy, encrypted ring and private temp names.
function historyFile(name, ids = null) {
  if (name === 'index.json.tmp') return 'legacy';
  const parts = name.split('.');
  if (parts.at(-1) === 'tmp' && uuid.test(parts.at(-2))) {
    parts.splice(-2);
    if (parts.join('.') === 'index.json') return 'encrypted';
  }
  const id = parts.shift();
  if (!uuid.test(id) && !ids?.has(id)) return null;
  const suffix = parts.join('.');
  if (/^(?:(?:recent\.)?log|commands\.json)(?:\.tmp)?$/.test(suffix)) return 'legacy';
  if (/^(?:commands|(?:[0-9]|[1-5][0-9]|6[0-3])\.log)\.enc$/.test(suffix)) return 'encrypted';
  return null;
}
const retryClear = '部分日志未能清除，已暂停记录。请检查文件占用和权限后重新清除。';
const retryRemove = '已关闭的终端仍有日志未能删除。请检查文件占用和权限，重启时将自动重试。';

// Read newest segments first. If the limit falls in a long line, at least
// skip UTF-8 continuation bytes before decoding the suffix.
function readTail(files, limit) {
  const chunks = [];
  for (const file of files) {
    if (!limit) break;
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat?.size) continue;
    const size = Math.min(limit, stat.size);
    const buffer = Buffer.alloc(size);
    const fd = fs.openSync(file, 'r');
    try {
      const read = fs.readSync(fd, buffer, 0, size, stat.size - size);
      chunks.unshift(buffer.subarray(0, read));
    } finally { fs.closeSync(fd); }
    limit -= size;
    if (size < stat.size) {
      const newline = chunks[0].indexOf(10);
      let start = newline < 0 || newline === size - 1 ? 0 : newline + 1;
      while ((chunks[0][start] & 0xc0) === 0x80) start++;
      chunks[0] = chunks[0].subarray(start);
    }
  }
  return Buffer.concat(chunks);
}

export class TerminalMemory {
  /** @param {string} directory
   * @param {{seal: (text: string) => string | null, unseal: (text: string) => string | null}} codec */
  constructor(directory, codec) {
    this.directory = directory;
    this.file = path.join(directory, 'index.json');
    this.pending = new Map(); this.timer = null;
    this.onError = null;
    this.data = { terminals: [], views: {}, retentionVersion: 1 }; this.error = ''; this.dirty = false;
    this.blocked = false;
    this.orphaned = false;
    let stored;
    try {
      fs.mkdirSync(directory, { recursive: true });
      // Show the plaintext notice even if the index or OS key cannot be read.
      const files = fs.readdirSync(directory);
      this.orphaned = files.some(name => historyFile(name) === 'legacy');
      if (fs.statSync(this.file, { throwIfNoEntry: false })) stored = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (stored !== undefined && (!stored || typeof stored !== 'object' || Array.isArray(stored))) throw Error();
      const encrypted = stored && ('format' in stored || 'wrappedKey' in stored || 'ciphertext' in stored);
      if (!encrypted && Array.isArray(stored?.terminals)) this.orphaned = true;
      if (!encrypted && files.some(name => name.endsWith('.enc'))) throw new TerminalDataError();
      this.vault = new TerminalVault(directory, codec, encrypted ? stored : undefined);
      const data = encrypted ? this.vault.decodeIndex(stored) : stored || this.data;
      if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.terminals)
        || ('recordHistory' in data && typeof data.recordHistory !== 'boolean')
        || ('retentionVersion' in data && data.retentionVersion !== 1)
        || !data.terminals.every(r => validId(r?.id) && typeof r.project === 'string' && typeof r.cwd === 'string')) throw Error();
      this.data = data;
      const tracked = new Set(data.terminals.filter(record => !encrypted || record.legacy).map(record => record.id));
      this.orphaned = files.some(name => historyFile(name) === 'legacy' && !tracked.has(name.split('.')[0]));
      if (stored === undefined) return;
      if (encrypted && data.clearing) { this.fail(retryClear); return; }
      if (!data.views || typeof data.views !== 'object' || Array.isArray(data.views)) data.views = {};
      if (!encrypted) {
        for (const record of data.terminals) {
          // Only a deletion recorded in the authenticated index can be resumed.
          delete record.removing;
          record.legacy = true;
          if (!data.retentionVersion) record.originalCount = Array.isArray(record.commands) ? record.commands.length : 0;
        }
        // Commit the wrapped key and original commands before creating any encrypted archives.
        data.retentionVersion = 1;
        if (!this.save()) { this.blocked = true; return; }
      } else if (data.terminals.some(record => record.removing)) this.#finishRemovals();
      for (const record of data.terminals) {
        if (record.removing) continue;
        if (!Array.isArray(record.commands)) delete record.commands;
        else this.boundHistory(record);
      }
    } catch (error) {
      this.blocked = true;
      this.error = error instanceof TerminalDataError ? error.message : '无法读取终端记录，已暂停保存。请检查数据目录后重启。';
    }
  }
  get enabled() { return this.data.recordHistory !== false && !this.error; }
  status() {
    const warning = this.data.terminals.some(record => record.removing) ? retryRemove : '';
    return { enabled: this.enabled, error: this.error || warning, blocked: !!this.blocked, encrypted: !!this.vault && !this.blocked,
      legacy: this.orphaned || this.data.terminals.some(record => record.legacy) };
  }
  fail(message = '终端记录写入失败，已暂停保存。请检查磁盘空间和目录权限。') {
    this.pending.clear();
    if (!this.error) {
      this.error = message;
      this.onError?.(message);
    }
    return false;
  }
  save() {
    if (this.blocked) return false;
    try {
      writePrivateFile(this.file, this.vault.encodeIndex(this.data));
      this.dirty = false;
      return true;
    } catch { return this.fail(); }
  }
  setRecording(enabled) {
    if (typeof enabled !== 'boolean') throw Error('无效的终端记录设置');
    if (this.blocked || this.data.clearing) return this.status();
    if (!enabled) this.pending.clear();
    this.error = '';
    this.data.recordHistory = enabled;
    if (!this.save()) this.error = '未能保存设置，本次已暂停记录。请检查磁盘并在重启前重试。';
    return this.status();
  }
  readOutput(record) {
    let bytes = this.vault.tail(record.id, restoreBytes);
    if (bytes.length === restoreBytes) {
      let start = 0;
      const newline = bytes.indexOf(10);
      if (newline >= 0 && newline < bytes.length - 1) start = newline + 1;
      while ((bytes[start] & 0xc0) === 0x80) start++;
      bytes = bytes.subarray(start);
    } else if (record.legacy) {
      const base = path.join(this.directory, record.id);
      const legacy = readTail([base + '.recent.log', base + '.log'], restoreBytes - bytes.length);
      bytes = Buffer.concat([legacy, bytes]);
    }
    return bytes.toString('utf8');
  }
  storageFailure(error) {
    if (error instanceof TerminalDataError) {
      this.blocked = true;
      return this.fail(error.message);
    }
    return this.fail();
  }
  list(project) {
    const key = projectKey(project);
    this.flush();
    const terminals = this.data.terminals.filter(r => !r.removing && r.project === key).map(record => {
      let output = '';
      if (this.enabled) {
        try { output = this.readOutput(record); }
        catch (error) { this.storageFailure(error); }
      }
      // Missing commands signals a legacy transcript needing prompt migration.
      return { ...record, commands: this.enabled ? record.commands : [], output };
    });
    return { ...this.data.views[key], terminals, history: this.status() };
  }
  open({ id, project, cwd, name, cols, rows }) {
    if (!validId(id)) throw Error('无效的终端标识');
    const key = projectKey(project), saved = this.data.terminals.find(r => r.id === id);
    if (saved?.removing) throw Error(retryRemove);
    if (saved && saved.project !== key) throw Error('终端属于其它项目');
    const record = saved || { id, project: key, cwd, name, cols, rows, commands: [] };
    if (!saved) { this.data.terminals.push(record); this.save(); }
    return record;
  }
  append(id, data) {
    if (!this.enabled || !this.data.terminals.some(r => r.id === id && !r.removing)) return;
    const batch = (this.pending.get(id) || '') + data;
    this.pending.set(id, batch);
    if (batch.length >= 256 * 1024) this.flush();
    else this.schedule();
  }
  update(id, values) {
    const record = this.data.terminals.find(r => r.id === id);
    if (record && !record.removing && Object.keys(values).some(key => record[key] !== values[key])) {
      Object.assign(record, values); this.dirty = true; this.schedule();
    }
  }
  boundHistory(record) {
    const tail = recentCommands(record.commands);
    if (tail.length === record.commands.length) return;
    if (record.originalCount) {
      // Only archive pre-upgrade commands, once, just before the first eviction.
      try { this.vault.archive(record.id, record.commands.slice(0, record.originalCount)); }
      catch (error) { this.storageFailure(error); return; }
      delete record.originalCount;
    }
    record.commands = tail; this.dirty = true;
  }
  command({ id, command }) {
    if (!this.enabled) return;
    const record = this.data.terminals.find(r => r.id === id);
    if (!record || record.removing || typeof command !== 'string' || !command.trim() || command.length > 32768 || /[\x00-\x1f]/.test(command)) return;
    record.commands ||= [];
    if (record.commands.at(-1) !== command) {
      record.commands.push(command); this.boundHistory(record); this.dirty = true; this.schedule();
    }
  }
  view({ project, activeId, open, tiled }) {
    const key = projectKey(project);
    const prior = this.data.views[key];
    if (prior && prior.activeId === activeId && prior.open === !!open && prior.tiled === !!tiled) return;
    this.data.views[key] = { activeId, open: !!open, tiled: !!tiled };
    this.save();
  }
  deleteLogs(id) {
    // A locked encrypted slot should not delay removal of older plaintext.
    for (const suffix of historyFiles) {
      const file = path.join(this.directory, id + suffix);
      fs.rmSync(file, { force: true });
      fs.rmSync(file + '.tmp', { force: true });
    }
    this.vault.remove(id);
  }
  clearHistory(confirmed) {
    if (confirmed !== true) throw Error('请先确认清除所有项目的终端记录');
    if (this.blocked) throw Error(this.error);
    this.pending.clear();
    this.error = '';
    // If interruption or a locked slot leaves a partial ring, keep replay
    // suspended across restarts until an explicit retry finishes the clear.
    this.data.clearing = true;
    for (const record of this.data.terminals) {
      record.commands = [];
      delete record.originalCount;
    }
    if (!this.save()) throw Error('清除命令历史失败，请检查磁盘后重试。');
    try {
      for (const record of this.data.terminals) {
        this.deleteLogs(record.id);
        delete record.legacy;
      }
      // Clear orphaned records and leftovers from an interrupted atomic rename.
      const ids = new Set(this.data.terminals.map(record => record.id));
      for (const name of fs.readdirSync(this.directory)) {
        if (historyFile(name, ids)) fs.unlinkSync(path.join(this.directory, name));
      }
    } catch {
      this.fail(retryClear);
      throw Error(this.error);
    }
    delete this.data.clearing;
    this.data.terminals = this.data.terminals.filter(record => !record.removing);
    this.orphaned = false;
    if (!this.save()) throw Error(this.error);
    return this.status();
  }
  remove(id) {
    if (this.blocked) return;
    const record = this.data.terminals.find(r => r.id === id);
    if (!record) return;
    this.pending.delete(id);
    // Commit the user's intent before touching any slots. A partially deleted
    // ring must never be replayed as a damaged, still-open terminal.
    record.removing = true;
    record.commands = [];
    delete record.originalCount;
    if (this.save()) this.#finishRemovals();
  }
  #finishRemovals() {
    const remaining = [];
    for (const record of this.data.terminals) {
      if (!record.removing) { remaining.push(record); continue; }
      try { this.deleteLogs(record.id); }
      catch { remaining.push(record); }
    }
    if (remaining.length !== this.data.terminals.length) {
      this.data.terminals = remaining;
      this.save();
    }
    if (remaining.some(record => record.removing)) this.onError?.(retryRemove);
  }
  schedule() { this.timer ||= setTimeout(() => this.flush(), 250); }
  flush() {
    clearTimeout(this.timer); this.timer = null;
    if (this.enabled) {
      try {
        for (const [id, output] of this.pending) {
          const record = this.data.terminals.find(r => r.id === id);
          if (record) this.vault.append(id, output);
        }
      } catch (error) { this.storageFailure(error); }
    }
    this.pending.clear();
    if (this.dirty) this.save();
  }
}
