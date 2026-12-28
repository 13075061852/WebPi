import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { redactDiagnostics } from '../shared/environment-diagnostics.mjs';

const privatePart = /(?:^|[._-])(?:env|credentials?|secrets?|(?:client|api|access|private)[_-]?(?:secret|key)|(?:access|refresh|auth)?[_-]?tokens?|passwords?|passwd|cookies?|service[_-]?account|id_(?:rsa|dsa|ed25519|ecdsa)|pem|key|pfx|p12|jks|kdbx|keystore|asar|sqlite3?|db)(?:[._-]|$)/i;
const excluded = /^(?:node_modules|__pycache__|venv|appdata|programdata|private|ssh|gnupg|keychains?|auth\.json|oauth\.json|netrc|npmrc|kubeconfig)$/i;
const device = /^(?:con|conin\$|conout\$|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i;
const token = /(?:sk-[\w-]{8,}|gh[pousr]_\w+|github_pat_\w+|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{30,}|xox[baprs]-[\w-]+|eyJ[\w-]+\.[\w-]+\.[\w-]+)/;
const maxBytes = 4 * 1024 * 1024, maxOutput = 16000;
const key = name => process.platform === 'win32' ? name.toLowerCase() : name;

export class ProjectError extends Error {}
const denied = () => new ProjectError('路径不可用。请使用项目内非敏感的普通文件或目录，不能通过链接访问。');
const changed = () => new ProjectError('目标文件已变化。请停止修改，交由主任务确认。');

function safePart(name) {
  return !!name && !/^\.|[. ]$|[<>:"/\\|?*~\x00-\x1f\x7f]/.test(name) && !device.test(name) &&
    !privatePart.test(name) && !excluded.test(name) && !token.test(name);
}

function relative(input, directory = false) {
  if (typeof input !== 'string' || !input || input.length > 2048 || /^[\\/]/.test(input)) throw denied();
  const local = input.replaceAll('\\', '/').replace(/^\.\//, '');
  if (directory && (local === '.' || !local)) return '';
  const name = directory ? local.replace(/\/$/, '') : local;
  if (!name.split('/').every(safePart)) throw denied();
  return name;
}

const same = (a, b) => a.dev === b.dev && a.ino === b.ino;
const unchanged = (a, b) => !a || !b ? a === b :
  same(a, b) && a.ctimeNs === b.ctimeNs && a.mtimeNs === b.mtimeNs && a.size === b.size;
const stat = file => fs.lstat(file, { bigint: true });

// Resolve each component again for each operation. A path validated when the
// task was reserved can now be a junction, a symlink or another file entirely.
async function locate(root, name, directory = false, createParents = false) {
  const { base, signal } = root;
  signal?.throwIfAborted();
  if (!same(root.identity, await stat(base)) || path.relative(base, await fs.realpath(base))) throw denied();
  const parts = name ? name.split('/') : [];
  let file = base, info = root.identity;
  for (const [i, part] of parts.entries()) {
    signal?.throwIfAborted();
    file = path.join(file, part);
    const folder = directory || i < parts.length - 1;
    try { info = await stat(file); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (!createParents || !folder) return { file:path.join(base, name), info:undefined };
      signal?.throwIfAborted();
      try { await fs.mkdir(file); } catch (e) { if (e.code !== 'EEXIST') throw e; }
      info = await stat(file);
    }
    if (info.isSymbolicLink() || (folder ? !info.isDirectory() : !info.isFile() || info.nlink !== 1n) ||
        path.relative(file, await fs.realpath(file))) throw denied();
  }
  return { file, info };
}

function readable(text) {
  if (/[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f]|-----BEGIN [^\r\n]*PRIVATE KEY/i.test(text)) {
    throw new ProjectError('仅支持非敏感 UTF-8 文本。');
  }
  return text;
}

async function read(root, name, located) {
  const { file, info } = located;
  if (!info) throw new ProjectError('未找到文件。');
  if (info.size > maxBytes) throw new ProjectError('文件超过 4 MiB，请改查较小的文本文件。');
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = await handle.stat({ bigint: true });
    if (!unchanged(info, opened) || opened.nlink !== 1n || path.relative(file, await fs.realpath(file))) throw denied();
    const bytes = Buffer.alloc(Number(opened.size));
    if ((await handle.read(bytes)).bytesRead !== bytes.length || !unchanged(info, (await locate(root, name)).info)) throw changed();
    return readable(new TextDecoder('utf-8', { fatal:true, ignoreBOM:true }).decode(bytes));
  } finally { await handle.close(); }
}

function linesOf(text) {
  return redactDiagnostics(text).split(/\r\n?|\n/).map(line => token.test(line) ||
    /(?:secret|password|passwd|api[_-]?key|access[_-]?key(?:id)?|密码|密钥)["']?\s*[:=]/i.test(line) ? '[redacted]' : line);
}

async function scan(root, start, query) {
  const dirs = [start], matches = [];
  let length = 0;
  function append(value) {
    matches.push(value);
    length += value.length + 1;
    return length >= maxOutput || matches.length >= 150;
  }
  const clipped = () => matches.join('\n').slice(0, maxOutput) + '\n…（结果已截断，可缩小查询范围）';
  for (const dir of dirs) {
    const { file, info } = await locate(root, dir, true);
    if (!info) throw new ProjectError('目录不存在。');
    for await (const item of await fs.opendir(file)) {
      root.signal?.throwIfAborted();
      if (!safePart(item.name) || (!item.isDirectory() && !item.isFile()) || item.isSymbolicLink()) continue;
      const name = dir ? dir + '/' + item.name : item.name;
      if (!query) {
        if (append(name + (item.isDirectory() ? '/' : ''))) return clipped();
        continue;
      }
      if (name.toLowerCase().includes(query) && append(name)) return clipped();
      if (item.isDirectory()) { dirs.push(name); continue; }
      if (/\.(?:png|gif|jpe?g|webp|ico|mp[34]|zip|pdf|woff2?|exe|dll|node|wasm)$/i.test(name)) continue;
      try {
        const lines = linesOf(await read(root, name, await locate(root, name)));
        for (const [i, line] of lines.entries()) {
          const offset = line.toLowerCase().indexOf(query);
          if (offset >= 0 && append(name + ':' + (i + 1) + ': ' + line.slice(Math.max(0, offset - 100), offset + 300))) return clipped();
        }
      } catch { root.signal?.throwIfAborted(); } // Skip inaccessible, binary or unsafe files.
    }
  }
  return matches.join('\n') || '没有匹配项。';
}

// Stage new bytes exclusively. Recheck the original file and the staged
// descriptor before replacement. A new target must still be absent at commit.
async function save(root, name, before, text) {
  if (Buffer.byteLength(readable(text)) > maxBytes) throw new ProjectError('写入内容超过 4 MiB。');
  const { file, info } = await locate(root, name, false, true);
  if (!unchanged(before, info)) throw changed();
  if (info) await fs.access(file, constants.W_OK);
  const temp = path.join(path.dirname(file), '.subagent-' + randomUUID() + '.tmp');
  root.signal?.throwIfAborted();
  const handle = await fs.open(temp, 'wx', 0o600);
  let staged;
  try {
    try {
      staged = await handle.stat({ bigint:true });
      if (path.relative(temp, await fs.realpath(temp)) || staged.nlink !== 1n) throw denied();
      root.signal?.throwIfAborted();
      await handle.writeFile(text, { encoding:'utf8', signal:root.signal });
      if (info && process.platform !== 'win32') await handle.chmod(Number(info.mode & 0o777n));
      await handle.sync();
    } finally { await handle.close(); }
    const check = await stat(temp);
    if (!same(staged, check) || check.nlink !== 1n || !unchanged(before, (await locate(root, name)).info)) throw changed();
    root.signal?.throwIfAborted();
    if (info) await fs.rename(temp, file);
    else await fs.link(temp, file);
  } finally {
    if (staged && same(staged, await stat(temp).catch(() => ({})))) await fs.unlink(temp);
  }
  const saved = (await locate(root, name)).info;
  if (!saved || !same(staged, saved)) throw changed();
  return saved;
}

export async function prepareProject(cwd, files = [], signal = undefined) {
  if (!Array.isArray(files) || typeof cwd !== 'string' || !path.isAbsolute(cwd) || /^[\\/]{2}/.test(cwd)) throw denied();
  const base = path.resolve(cwd);
  if (base === path.parse(base).root || path.relative(base, await fs.realpath(base))) throw denied();
  const root = { base, signal, identity:await stat(base) };
  if (!root.identity.isDirectory()) throw denied();
  const allowed = new Map();
  for (const input of files) {
    const name = relative(input), id = key(name);
    if (allowed.has(id)) continue;
    const { info } = await locate(root, name);
    allowed.set(id, { name, info });
  }
  return {
    files: [...allowed.values()].map(entry => entry.name),
    async execute(tool, args) {
      signal?.throwIfAborted();
      if (tool === 'project_list' || tool === 'project_search') {
        const searching = tool === 'project_search';
        if (searching && (typeof args.query !== 'string' || !args.query.trim() || args.query.length > 512)) {
          throw new ProjectError('请输入简短的搜索文本。');
        }
        return scan(root, relative(args.path ?? '.', true), searching ? args.query.toLowerCase() : '');
      }
      const name = relative(args.path);
      if (tool === 'project_read') {
        const start = args.startLine ?? 1;
        if (!Number.isSafeInteger(start) || start < 1) throw new ProjectError('起始行应为正整数。');
        const lines = linesOf(await read(root, name, await locate(root, name)));
        if (start > lines.length) throw new ProjectError('起始行超过文件大小。');
        const text = lines.slice(start - 1).join('\n');
        return text.length > maxOutput ? text.slice(0, maxOutput) + '\n…（已截断，请从后续行继续读取）' : text;
      }
      const entry = allowed.get(key(name));
      if (!entry || !['project_write', 'project_edit'].includes(tool)) throw new ProjectError('此文件没有写入授权。');
      const current = await locate(root, entry.name);
      if (!unchanged(entry.info, current.info)) throw changed();
      // A read may have been clipped or redacted. Never let a whole-file
      // replacement discard text the child could not see.
      if (tool === 'project_write' && current.info?.size > 0n) throw new ProjectError('文件已有内容，请读取后使用 project_edit 精确修改。');
      const original = current.info ? await read(root, entry.name, current) : '';
      let content = args.content;
      if (tool === 'project_edit') {
        if (!current.info || typeof args.oldText !== 'string' || !args.oldText || typeof args.newText !== 'string') {
          throw new ProjectError('编辑需要已有文件、非空原文和替换文本。');
        }
        const newline = original.includes('\r\n') ? '\r\n' : '\n';
        const old = args.oldText.replace(/\r?\n/g, newline), index = original.indexOf(old);
        if (index < 0 || index !== original.lastIndexOf(old)) throw new ProjectError('原文必须在文件中唯一匹配。');
        content = original.slice(0, index) + args.newText.replace(/\r?\n/g, newline) + original.slice(index + old.length);
      }
      if (typeof content !== 'string') throw new ProjectError('写入内容必须是文本。');
      entry.info = await save(root, entry.name, current.info, content);
      return '已保存。';
    },
  };
}
