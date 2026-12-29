import { historyQuestion, historyAnswer } from '../../shared/message-files.mjs';

/** The model context is compacted/edited; it is not the visible transcript. */
export function conversationHistory(session, branch = session?.sessionManager?.getBranch?.()) {
  const live = session?.messages || [];
  if (!branch) return live;
  const messages = branch
    .filter(entry => entry.type === 'message')
    .map(entry => entry.message);
  // Public message events arrive before SDK persistence. Retain that live tail
  // without duplicating persisted messages or adding synthetic context summaries.
  const key = message => message.timestamp != null
    ? `${message.role}:${message.toolCallId || ''}:${message.timestamp}`
    : JSON.stringify(message);
  const counts = new Map();
  for (const message of messages) {
    const id = key(message);
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  for (const message of live) {
    if (!['user', 'assistant', 'toolResult'].includes(message.role)) continue;
    const id = key(message), count = counts.get(id) || 0;
    if (count) counts.set(id, count - 1);
    else messages.push(message);
  }
  return messages;
}

// Pi saves the summary and pre-compaction count. Rebuild its original estimate
// at that entry, without moving the active leaf or including later messages.
const compactionEstimates = new WeakMap();
export function historyCompactions(branch, page, sdk) {
  const records = [];
  const end = page.before + page.messages.length;
  let offset = 0, byId;
  for (const entry of branch || []) {
    if (entry.type === 'message') {
      if (++offset > end) break;
      continue;
    }
    // A boundary belongs to the page containing the preceding message.
    if (entry.type !== 'compaction' || (page.before && offset <= page.before)) continue;
    let after = entry.estimatedTokensAfter ?? compactionEstimates.get(entry);
    if (after == null && entry.id && sdk?.buildSessionProjection && sdk.estimateTokens) {
      try {
        byId ??= new Map(branch.map(item => [item.id, item]));
        const { messages } = sdk.buildSessionProjection(branch, entry.id, byId);
        after = messages.reduce((sum, message) => sum + sdk.estimateTokens(message), 0);
        compactionEstimates.set(entry, after);
      } catch { /* Older sessions can still show the saved summary without counts. */ }
    }
    records.push({
      offset, id: entry.id, summary: typeof entry.summary === 'string' ? entry.summary : '',
      tokensBefore: entry.tokensBefore, estimatedTokensAfter: after,
    });
  }
  return records;
}

// Use an exclusive offset from the *start* of the branch. New events at the
// tail (including a tool result arriving during a read) can't shift this page.
// Never separate a prompt from its tools, answer, or live continuation.
export function historyPage(messages, end = messages.length) {
  if (!Number.isSafeInteger(end) || end < 0 || end > messages.length) throw Error('历史记录已变化，请重新打开对话');
  let start = end, turns = 0;
  while (start > 0) {
    const message = messages[--start];
    if (message.role !== 'user') continue;
    if (++turns === 12 || end - start >= 48) break;
  }
  return { before: start, messages: messages.slice(start, end) };
}

const inlineImage = /data:image\/(?:png|jpe?g|gif|webp|bmp|avif);base64,[A-Za-z0-9+/=]+/gi;
const partsOf = content => Array.isArray(content) ? content : [{type: 'text', text: content}];

const textOf = parts => parts.filter(part => part?.type === 'text' && typeof part.text === 'string')
  .map(part => part.text).join('\n');

// One entry per user message, including invisible placeholders. Offsets are
// absolute branch positions, so they remain valid as new messages arrive.
export function historyIndex(messages, before) {
  if (!Number.isSafeInteger(before) || before < 0 || before > messages.length) throw Error('历史记录已变化，请重新打开对话');
  const rows = [];
  let current;
  for (let offset = 0; offset < before; offset++) {
    const { role, content, stopReason, timestamp } = messages[offset];
    if (role === 'user') {
      const parts = partsOf(content);
      const hasImage = parts.some(part => part?.type === 'image' && part.data && part.mimeType);
      const row = {
        offset, question: historyQuestion(textOf(parts), hasImage), answer: '',
        ...(Number.isSafeInteger(timestamp) && timestamp > 0 ? {timestamp} : {}),
      };
      rows.push(row);
      // As in renderHistoryPage, empty user events do not start a visible turn.
      if (row.question) current = row;
    } else if (role === 'assistant' && current && (!stopReason || stopReason === 'stop' || stopReason === 'length')) {
      const parts = partsOf(content);
      if (parts.some(part => part?.type === 'toolCall')) continue;
      const answer = historyAnswer(textOf(parts));
      if (answer) current.answer = answer;
    }
  }
  return rows;
}

// The lightbox spans earlier pages. Only send indices for binary images.
// Preserve Markdown structure so the renderer can exclude links/fenced code.
export function earlierImages(messages, before) {
  if (!Number.isSafeInteger(before) || before < 0 || before > messages.length) throw Error('历史记录已变化，请重新打开对话');
  const images = [];
  for (let i = 0; i < before; i++) {
    const { role, content } = messages[i];
    if (role !== 'user' && role !== 'assistant') continue;
    for (const [index, part] of partsOf(content).entries()) {
      if (role === 'user' && part?.type === 'image' && part.data && part.mimeType) {
        images.push({ message: i, part: index });
      } else if (role === 'assistant' && part?.type === 'text' && typeof part.text === 'string' && part.text.includes('![')) {
        let inline = 0;
        const markdown = part.text.replace(inlineImage, () => 'data:image/png;base64,' + inline++);
        images.push({ message: i, part: index, markdown });
      }
    }
  }
  return images;
}

// Read results may refer to temporary files outside the project. Only expose
// the raster snapshot Pi actually received, never a caller-supplied file path.
export function isReadImagePart(row, item) {
  return row?.role === 'toolResult' && row.toolName === 'read' && !row.isError &&
    typeof row.toolCallId === 'string' && !!row.toolCallId.trim() && !row.toolCallId.includes('\0') &&
    item?.type === 'image' && typeof item.data === 'string' && !!item.data &&
    typeof item.mimeType === 'string' && /^image\/(?:png|jpe?g|gif|webp|bmp|avif)$/i.test(item.mimeType);
}

export function historyImage(messages, { message, part, inline, toolCallId }) {
  if (!Number.isSafeInteger(message) || message < 0 || message >= messages.length ||
      !Number.isSafeInteger(part) || part < 0) throw Error('图片已不可用，请重新打开对话');
  const row = messages[message];
  const item = partsOf(row?.content)[part];
  if (toolCallId !== undefined) {
    if (inline === undefined && isReadImagePart(row, item) && row.toolCallId === toolCallId) {
      return 'data:' + item.mimeType + ';base64,' + item.data;
    }
    throw Error('图片已不可用，请重新打开对话');
  }
  if (row?.role === 'user' && inline === undefined && item?.type === 'image' && item.data && item.mimeType) {
    return 'data:' + item.mimeType + ';base64,' + item.data;
  }
  if (row?.role === 'assistant' && item?.type === 'text' && typeof item.text === 'string' && item.text.includes('![')) {
    let i = 0;
    for (const match of item.text.matchAll(inlineImage)) if (i++ === inline) return match[0];
  }
  throw Error('图片已不可用，请重新打开对话');
}
