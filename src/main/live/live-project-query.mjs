import { constants, lstat, open, opendir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { redactDiagnostics } from '../../shared/environment-diagnostics.mjs';

const relative = { type: 'string', description: '项目相对路径，目录默认为 .', maxLength: 512 };
function tool(name, description, properties, required) {
  return { name, description, parameters: { type: 'object', additionalProperties: false,
    properties: { path: relative, ...properties }, required } };
}
export const projectQueryTools = [
  tool('project_list', '列出目录中的常见文本文件及子目录，子目录以 / 结尾。', {}, []),
  tool('project_find', '按文件名包含的文本查找项目内常见文本文件，不使用通配符。', {
    query: { type: 'string', minLength: 1, maxLength: 128 },
  }, ['query']),
  tool('project_read', '读取项目 UTF-8 文本，最多返回 6000 字符。', {
    startLine: { type: 'integer', minimum: 1, description: '起始行，默认第 1 行' },
  }, ['path']),
];

const ignored = /^(?:node_modules|vendor|dist|build|coverage|target|venv|__pycache__)$/i;
const device = /^(?:con|conin\$|conout\$|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i;
const privateName = /(?:^|[._-])(?:env|auth|oauth|credentials?|(?:client[_-]?)?secrets?|(?:(?:access|refresh)[_-]?)?tokens?|passwords?|passwd|cookies?|(?:(?:access|api|private)[_-]?)?keys?|service[_-]?account|id_(?:rsa|dsa|ed25519|ecdsa)|pem|pfx|p12|jks|kdbx|keystore|asar)(?:[._-]|$)/i;
const keyPrefix = /(?:^|[^a-zA-Z0-9])(?:sk-[\w-]{8,}|gh[pousr]_\w+|github_pat_\w+|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{30,}|xox[baprs]-[\w-]+|eyJ[\w-]+\.[\w-]+\.[\w-]+)/;
const textFile = /^(?:readme|license|makefile|dockerfile)$|\.(?:[cm]?[jt]sx?|html?|css|scss|less|vue|svelte|jsonc?|ya?ml|toml|mdx?|txt|rst|xml|csv|sql|py|rb|go|rs|[ch](?:pp)?|cs|java|kt|swift|php|sh|ps1|bat|cmd|dart|lua|gradle)$/i;
const maxBytes = 256 * 1024, maxChars = 6000;
const clipped = text => text.slice(0, maxChars - 8) + '\n…（已截断）';

// Reject every component, including Windows drive/stream syntax, device names,
// short aliases, trailing dots and hidden directories, before accessing it.
function allowed(part) {
  return !!part && !/^[.]|[. ]$|[<>:"/\\|?*~\x00-\x1f\x7f]/.test(part) &&
    !device.test(part) && !ignored.test(part) && !privateName.test(part) && !keyPrefix.test(part);
}
async function resolve(root, parts, signal) {
  let file = root;
  for (const part of parts) {
    signal?.throwIfAborted();
    file = path.join(file, part);
    if ((await lstat(file)).isSymbolicLink()) throw Error();
  }
  if (path.relative(file, await realpath(file))) throw Error();
  return file;
}

async function read(file, startLine, signal) {
  const before = await lstat(file, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n || before.size > maxBytes) throw Error();
  signal?.throwIfAborted();
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    // Recheck identity on the opened descriptor and never follow a growing file.
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || stat.dev !== before.dev || stat.ino !== before.ino ||
      stat.size !== before.size || path.relative(file, await realpath(file))) throw Error();
    signal?.throwIfAborted();
    const buffer = Buffer.alloc(Number(stat.size));
    if ((await handle.read(buffer)).bytesRead !== buffer.length) throw Error();
    signal?.throwIfAborted();
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    if (/[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f]|-----BEGIN [^\r\n]*PRIVATE KEY/i.test(text)) throw Error();
    // Redact before slicing so a line or character limit cannot expose part of a key.
    const lines = redactDiagnostics(text).split(/\r\n?|\n/);
    if (startLine > lines.length) throw Error();
    const assignment = /(?:token|secret|password|passwd|pwd|api[_-]?key|access[_-]?key(?:id)?|密码|密钥)["']?\s*[:=]/i;
    const result = lines.slice(startLine - 1).map(line =>
      keyPrefix.test(line) || assignment.test(line) ? '[redacted]' : line).join('\n');
    return result.length > maxChars ? clipped(result) : result;
  } finally { await handle.close(); }
}

async function scan(root, parts, query, signal) {
  const queue = [parts], matches = [];
  let scanned = 0, partial = false;
  for (const dir of queue) {
    const folder = await resolve(root, dir, signal);
    for await (const entry of await opendir(folder)) {
      signal?.throwIfAborted();
      if (++scanned > 2500) return clipped(matches.join('\n'));
      if (!allowed(entry.name) || entry.isSymbolicLink()) continue;
      const child = [...dir, entry.name];
      if (entry.isDirectory()) {
        if (query) {
          if (queue.length < 120 && child.length < 16) queue.push(child);
          else partial = true;
          continue;
        }
      } else if (!entry.isFile() || !textFile.test(entry.name) || !entry.name.toLowerCase().includes(query)) continue;
      matches.push(child.join('/') + (entry.isDirectory() ? '/' : ''));
      if (matches.length >= 80) return clipped(matches.join('\n'));
    }
  }
  const result = matches.sort().join('\n');
  return partial || result.length > maxChars ? clipped(result) : result;
}

export async function runProjectQuery(root, name, args, signal) {
  signal?.throwIfAborted();
  const schema = projectQueryTools.find(item => item.name === name)?.parameters;
  if (!schema || !args || typeof args !== 'object' || Array.isArray(args) ||
    Object.keys(args).some(key => !Object.hasOwn(schema.properties, key)) ||
    schema.required.some(key => !Object.hasOwn(args, key))) throw Error('无效的项目查询参数');
  const { path: input = '.', query = '', startLine = 1 } = args;
  if (typeof root !== 'string' || !path.isAbsolute(root) || /^[\\/]{2}/.test(root) ||
    typeof input !== 'string' || !input || input.length > 512 || /^[\\/]/.test(input) ||
    !Number.isSafeInteger(startLine) || startLine < 1 ||
    (name === 'project_find' && (typeof query !== 'string' || !query.trim() || query.length > 128 || /[/\\\x00-\x1f]/.test(query)))) {
    throw Error('无效的项目查询参数');
  }
  const local = input.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/$/, '');
  const parts = local === '.' || !local ? [] : local.split('/');
  if (parts.length > 16 || !parts.every(allowed) || (name === 'project_read' && !textFile.test(parts.at(-1)))) {
    throw Error('不允许查询此路径');
  }
  try {
    const base = path.resolve(root);
    if (base === path.parse(base).root || !(await lstat(base)).isDirectory()) throw Error();
    const canonical = await realpath(base);
    signal?.throwIfAborted();
    const result = name === 'project_read' ? await read(await resolve(canonical, parts, signal), startLine, signal)
      : await scan(canonical, parts, query.trim().toLowerCase(), signal);
    signal?.throwIfAborted();
    return result;
  } catch {
    signal?.throwIfAborted();
    throw Error('项目文件不可用或不支持读取');
  }
}
