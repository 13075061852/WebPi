import fs from 'node:fs';
import path from 'node:path';

export const MAX_FILE_SNAPSHOT_BYTES = 128 * 1024;
const MAX_LCS_LINES = 500;
const CONTEXT_LINES = 3;

function splitLines(text) {
  if (!text) return [];
  return String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
}

export async function readTextSnapshot(filePath) {
  let stat;
  try {
    stat = await fs.promises.stat(filePath);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return { existed: false, content: '', size: 0, lines: 0, truncated: false };
    }
    return null;
  }
  if (!stat.isFile()) return null;
  if (stat.size > MAX_FILE_SNAPSHOT_BYTES) {
    return { existed: true, content: null, size: stat.size, lines: null, truncated: true };
  }
  const buffer = await fs.promises.readFile(filePath);
  if (buffer.includes(0)) {
    return { existed: true, content: null, size: stat.size, lines: null, binary: true };
  }
  const raw = buffer.toString('utf8');
  const content = raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
  const lines = content.length ? splitLines(content).length : 0;
  return { existed: true, content, size: stat.size, lines, truncated: false };
}

/**
 * Compute a line-numbered diff string (matching Pi's edit-diff visual format)
 * when `write` overwrites an existing file.
 */
export function buildLineDiff(beforeText, afterText, context = CONTEXT_LINES) {
  const a = splitLines(beforeText);
  const b = splitLines(afterText);
  const width = String(Math.max(a.length, b.length, 1)).length;
  const pad = (n) => String(n).padStart(width, ' ');
  const skipMarker = ` ${' '.repeat(width)} ...`;

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }
  if (prefix === a.length && prefix === b.length) return { diff: '', firstChangedLine: null };

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);

  // Ops over the middle region: { type: 'eq' | 'del' | 'add', oldLine, newLine, text }
  const ops = [];
  if (midA.length <= MAX_LCS_LINES && midB.length <= MAX_LCS_LINES) {
    const m = midA.length, n = midB.length;
    const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        ops.push({ type: 'eq', oldLine: prefix + i + 1, newLine: prefix + j + 1, text: midA[i] });
        i++; j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ type: 'del', oldLine: prefix + i + 1, newLine: null, text: midA[i] });
        i++;
      } else {
        ops.push({ type: 'add', oldLine: null, newLine: prefix + j + 1, text: midB[j] });
        j++;
      }
    }
    while (i < m) { ops.push({ type: 'del', oldLine: prefix + i + 1, newLine: null, text: midA[i] }); i++; }
    while (j < n) { ops.push({ type: 'add', oldLine: null, newLine: prefix + j + 1, text: midB[j] }); j++; }
  } else {
    for (let i = 0; i < midA.length; i++) ops.push({ type: 'del', oldLine: prefix + i + 1, newLine: null, text: midA[i] });
    for (let j = 0; j < midB.length; j++) ops.push({ type: 'add', oldLine: null, newLine: prefix + j + 1, text: midB[j] });
  }

  // Build full op list with bounded prefix/suffix context
  const all = [];
  const leadStart = Math.max(0, prefix - context);
  if (leadStart > 0) all.push({ type: 'skip' });
  for (let k = leadStart; k < prefix; k++) {
    all.push({ type: 'eq', oldLine: k + 1, newLine: k + 1, text: a[k] });
  }
  for (const op of ops) all.push(op);
  const trailCount = Math.min(suffix, context);
  for (let k = 0; k < trailCount; k++) {
    const oldIdx = a.length - suffix + k;
    const newIdx = b.length - suffix + k;
    all.push({ type: 'eq', oldLine: oldIdx + 1, newLine: newIdx + 1, text: a[oldIdx] });
  }
  if (suffix > context) all.push({ type: 'skip' });

  // Collapse long unchanged runs inside the middle
  const keep = new Array(all.length).fill(false);
  for (let idx = 0; idx < all.length; idx++) {
    if (all[idx].type === 'del' || all[idx].type === 'add') {
      for (let d = Math.max(0, idx - context); d <= Math.min(all.length - 1, idx + context); d++) keep[d] = true;
    }
  }
  const lines = [];
  let firstChangedLine = null;
  let skipped = false;
  for (let idx = 0; idx < all.length; idx++) {
    const op = all[idx];
    if (op.type === 'skip' || !keep[idx]) {
      if (!skipped) {
        lines.push(skipMarker);
        skipped = true;
      }
      continue;
    }
    skipped = false;
    if (op.type === 'del') {
      firstChangedLine ??= op.oldLine;
      lines.push(`-${pad(op.oldLine)} ${op.text}`);
    } else if (op.type === 'add') {
      firstChangedLine ??= op.newLine;
      lines.push(`+${pad(op.newLine)} ${op.text}`);
    } else {
      lines.push(` ${pad(op.oldLine)} ${op.text}`);
    }
  }
  return { diff: lines.join('\n'), firstChangedLine };
}

export function createFileSnapshotHooks(cwd) {
  const pending = new Map();
  return {
    async tool_call(event) {
      if (event.toolName !== 'edit' && event.toolName !== 'write') return;
      const rawPath = event.input?.path;
      if (typeof rawPath !== 'string' || !rawPath.trim()) return;
      try {
        const absPath = path.resolve(cwd, rawPath);
        const before = await readTextSnapshot(absPath);
        if (!before) return;
        if (pending.size >= 32) pending.delete(pending.keys().next().value);
        pending.set(event.toolCallId, { rawPath, absPath, before });
      } catch {
        // Never block a real file edit/write if snapshotting fails.
      }
    },
    async tool_result(event) {
      const entry = pending.get(event.toolCallId);
      if (!entry) return;
      pending.delete(event.toolCallId);
      if (event.isError || (event.toolName !== 'edit' && event.toolName !== 'write')) return;
      try {
        const after = await readTextSnapshot(entry.absPath);
        if (!after) return;
        const baseDetails = event.details && typeof event.details === 'object' && !Array.isArray(event.details)
          ? event.details
          : {};
        const fileSnapshot = {
          path: entry.rawPath,
          existed: entry.before.existed,
          before: entry.before.content,
          after: after.content,
          beforeLines: entry.before.lines,
          afterLines: after.lines,
          beforeSize: entry.before.size,
          afterSize: after.size,
          truncated: Boolean(entry.before.truncated || after.truncated),
          binary: Boolean(entry.before.binary || after.binary),
        };
        const extra = {};
        if (
          event.toolName === 'write' &&
          !baseDetails.diff &&
          entry.before.existed &&
          typeof entry.before.content === 'string' &&
          typeof after.content === 'string'
        ) {
          const computed = buildLineDiff(entry.before.content, after.content);
          if (computed.diff) {
            extra.diff = computed.diff;
            if (computed.firstChangedLine != null) extra.firstChangedLine = computed.firstChangedLine;
          }
        }
        return { details: { ...baseDetails, ...extra, fileSnapshot } };
      } catch {
        // Never disrupt tool result delivery.
      }
    },
  };
}
