// Uploaded files use standalone @"absolute path" lines in SDK history.
/** @param {unknown} value */
export function splitMessageFiles(value) {
  const text = String(value || '');
  if (!text.includes('@"')) return { text, files: [] };
  const files = [], lines = [];
  let fence = null;
  for (const line of text.split(/\r?\n/)) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && /^\s*$/.test(line.slice(marker[0].length))) fence = null;
      lines.push(line);
      continue;
    }
    const match = fence ? null : line.match(/^ {0,3}@"((?:[A-Za-z]:[\\/]|\/|\\\\)[^"\r\n]+)"\s*$/);
    const name = match?.[1].split(/[\\/]/).pop();
    if (match && name) files.push({ path: match[1], name });
    else lines.push(line);
  }
  return { text: files.length ? lines.join('\n').trim() : text, files };
}

/** Display-only projection of Pi's expanded skill invocation. Never alters model input.
 * @param {unknown} value */
export function userMessageText(value) {
  let text = String(value || '').replace(/^\[当前会话托管服务器:[^\n]*涉及该服务器的命令和文件操作必须使用 ssh_exec，不要在本地 bash\/read\/write 执行远程操作。\]\s*/, '');
  const skill = text.match(/^<skill name="([^"\r\n]+)" location="[^"\r\n]+">\r?\nReferences are relative to [^\r\n]+\r?\n[\s\S]*?\r?\n<\/skill>(?:\r?\n|$)/);
  if (skill) text = `/skill:${skill[1]}${text.slice(skill[0].length).trim() ? ' ' + text.slice(skill[0].length).trim() : ''}`;
  return text;
}

/** @param {unknown} value */
export const userMessageFiles = value => splitMessageFiles(userMessageText(value));

// Shared by live turns and the earlier-page index. Bound work on large answers
// (especially embedded images) and keep link targets out of the hover card.
/** @param {string} value @param {number} limit */
function previewText(value, limit) {
  const plain = value.slice(0, 1024)
    .replace(/<think(?:ing)?>[\s\S]*?(?:<\/think(?:ing)?>|$)/gi, '')
    .replace(/(!?)\[([^[\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*(?:\)|$)/g,
      (_, image, label) => label || (image ? '[图片]' : '[链接]'))
    .replace(/data:[^,\s]*;base64,[a-z0-9+/=]*/gi, '[附件]')
    .replace(/(?:file:\/+|(?<!\w)[a-z]:[\\/]|\\\\|(?<![\w/])~?\/(?!skill:)(?=[^\s/]+[/.]))[^"'`\n，。；）)]*/gi, '[文件]')
    .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/```[^\n]*|`+|\*\*|~~/g, '')
    .replace(/\s+/g, ' ').trim();
  if (plain.length <= limit) return plain;
  const chars = Array.from(plain.slice(0, 2 * limit + 1));
  return chars.length > limit ? chars.slice(0, limit - 1).join('') + '…' : plain;
}

/** @param {string} value */
export function historyQuestion(value, hasImage = false) {
  const { text, files } = userMessageFiles(value);
  return previewText(text, 100) || (hasImage ? '[图片]' : files.length ? '[附件]' : text.trim() ? '[消息]' : '');
}

/** @param {string} value */
export const historyAnswer = value => previewText(value, 200);

