import fs from 'node:fs';
import { subagentUsageMessages } from '../shared/subagent-usage.mjs';
import { nextPromptUsageRecord } from './next-prompt-usage.mjs';

const stamp = stat => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
function usageRecord({ provider, model, usage: u }, timestamp) {
  return { type: 'usage', timestamp, provider, model, usage: {
    input: u.input, output: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite,
    cacheWrite1h: u.cacheWrite1h, totalTokens: u.totalTokens, cost: { total: u.cost?.total },
  } };
}

// Pi writes the role and tool name before the payload. Skip ordinary tool
// output and subsequent user attachments without decoding multi-MB images.
// Unknown layouts, escaped names and delegate_tasks take the full JSON path.
const messageHeader = /^\{"type":"message",[^{}]*?"message":\{"role":"(user|toolResult)"(?:,"toolCallId":"[^"\\]*","toolName":"([\w-]+)")?/;
async function* sessionEntries(file, size, hasTitle) {
  const stream = fs.createReadStream(file, { highWaterMark: Math.min(512 * 1024, Math.max(8192, size)) });
  let parts = [], skip = false;
  const parse = bytes => {
    try { return JSON.parse(bytes.toString('utf8')); } catch { return null; }
  };
  // Split on LF before UTF-8 decoding. A retained line may span chunks, even
  // in the middle of a character. JSON.parse accepts the CR in CRLF.
  for await (const chunk of stream) {
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start);
      const part = chunk.subarray(start, end < 0 ? chunk.length : end);
      if (!skip && !parts.length && part.length > 512) {
        const header = messageHeader.exec(part.toString('latin1', 0, 512));
        if (header) skip = header[1] === 'user' ? hasTitle() : !!header[2] && header[2] !== 'delegate_tasks';
      }
      if (end < 0) {
        if (!skip) parts.push(part);
        break;
      }
      if (!skip) {
        const entry = parse(parts.length ? Buffer.concat([...parts, part]) : part);
        if (entry) yield entry;
      }
      parts = [];
      skip = false;
      start = end + 1;
    }
  }
  if (parts.length) {
    const entry = parse(Buffer.concat(parts));
    if (entry) yield entry;
  }
}

// Cache only compact usage records and the display title, never tool results or attachments.
// Each request still enumerates/stats files to detect additions and removals.
export class UsageSessionReader {
  constructor({ maxFiles = 256, maxRows = 50000, engine = undefined } = {}) {
    this.engine = engine;
    this.maxFiles = maxFiles; this.maxRows = maxRows;
    this.cache = new Map(); this.rows = 0; this.reads = 0;
  }
  prune(files) {
    for (const [file, entry] of this.cache) if (!files.has(file)) {
      this.cache.delete(file); this.rows -= entry.rows.length;
    }
  }
  async *read(file, projected = undefined) {
    // Native batches already verified the file version and own their cache.
    let stat, before;
    if (!projected) {
      try { stat = await fs.promises.lstat(file, { bigint: true }); }
      catch (error) { if (error.code === 'ENOENT') return; throw error; }
      if (!stat.isFile()) return;
      before = stamp(stat);
      const hit = this.cache.get(file);
      if (hit?.stamp === before) {
        for (let index = 0; index < hit.rows.length; index++) {
          if (index && index % 256 === 0) await new Promise(resolve => setImmediate(resolve));
          yield hit.rows[index];
        }
        return;
      }
      if (hit) { this.cache.delete(file); this.rows -= hit.rows.length; }
      this.reads++;
    }
    let rows = projected ? null : [], count = 0, hasTitle = false;
    const seenJobs = new Set();
    const remember = record => {
      if (rows) { if (rows.length < this.maxRows) rows.push(record); else rows = null; }
      return record;
    };
    try {
      const entries = projected || sessionEntries(file, Number(stat.size), () => hasTitle);
      for await (const obj of entries) {
        if (++count % 256 === 0) await new Promise(resolve => setImmediate(resolve));
        let record;
        const message = obj.message;
        if (obj.type === 'session') record = { type: 'session', cwd: obj.cwd };
        else if (obj.type === 'session_info' && obj.name) record = { type: 'title', title: obj.name };
        else if (obj.type === 'custom') {
          const suggestion = nextPromptUsageRecord(obj);
          if (suggestion) record = usageRecord(suggestion, obj.timestamp);
        } else if (!hasTitle && message?.role === 'user') {
          const text = typeof message.content === 'string' ? message.content : Array.isArray(message.content)
            ? message.content.filter(part => part?.type === 'text').map(part => part.text).join(' ') : '';
          // Detach the title from the potentially very large original string.
          if (text) record = { type: 'user', title: Buffer.from(text.slice(0, 100)).toString() };
        } else if (message?.role === 'assistant' && message.usage) {
          record = usageRecord(message, obj.timestamp ?? message.timestamp);
        } else if (message?.role === 'toolResult' && message.toolName === 'delegate_tasks') {
          const children = subagentUsageMessages(message.details?.subagents, message.timestamp ?? obj.timestamp, seenJobs);
          for (const child of children) yield remember(usageRecord(child, child.timestamp));
        }
        if (record) {
          if ('title' in record) hasTitle = true;
          yield remember(record);
        }
      }
      // Scans visit every file in the same order. Inserting each miss into
      // a full LRU would evict the very next hit, forcing a complete rescan.
      if (rows && stamp(await fs.promises.lstat(file, { bigint: true })) === before) {
        if (!this.cache.has(file) && this.cache.size < this.maxFiles && this.rows + rows.length <= this.maxRows) {
          this.cache.set(file, { stamp: before, rows }); this.rows += rows.length;
        }
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}
