import { localFilePath } from './artifacts.mjs';

const snapshotSources = new WeakMap();
const key = file => /^[a-z]:\//i.test(file) ? file.toLowerCase() : file;

// Bind only the raster bytes Pi received (or their lazy history loader) to
// this particular answer. Never use the assistant's filename to read outside.
export function rememberReadImage(turn, raw, cwd, source) {
  const file = localFilePath(raw, cwd);
  if (!turn || !file) return;
  if (!snapshotSources.has(turn)) snapshotSources.set(turn, new Map());
  snapshotSources.get(turn).set(key(file), { file, ...source });
}

export function deliveryLinks(turn, cwd) {
  const links = [];
  for (const node of turn.querySelectorAll(':scope > .md a[href^="halo-preview://local/"], :scope > .md img[src^="halo-preview://local/"]')) {
    const attr = node.tagName === 'A' ? 'href' : 'src';
    const file = localFilePath(node.getAttribute(attr), cwd);
    if (file) links.push({ node, attr, file });
  }
  return links;
}

// Try the literal filename first. Old answers sometimes encoded a path as
// a URL or appended a line/page reference. Never decode separators or "..".
export function alternateLinkPath(file) {
  const path = file.replace(/(?:#(?:L\d+(?:-L?\d+)?|page=\d+)|:\d+(?::\d+)?)$/i, '');
  try {
    return path.split('/').map(part => {
      if (!part.includes('%')) return part;
      const decoded = decodeURIComponent(part);
      return /[\\/\0:]|^\.\.?$/.test(decoded) ? part : decoded;
    }).join('/');
  } catch { return path; }
}

export async function checkDeliveryFiles(paths, linkPaths, options = {}, inspect = window.halo.artifactFiles) {
  const check = async files => {
    const rows = new Map();
    for (let i = 0; i < files.length; i += 100) {
      const reply = await inspect(files.slice(i, i + 100), { ...options, linkStatus: true, fileMetadata: true });
      if (!reply?.ok || !Array.isArray(reply.data)) throw Error(reply?.error || '暂时无法核实文件');
      for (const row of reply.data) {
        if (!row || typeof row === 'string') throw Error('文件信息不完整');
        rows.set(row.file, row);
      }
    }
    return rows;
  };
  const checked = await check(paths);
  const alternatives = new Map();
  for (const [file, row] of checked) {
    if (row.status !== 'unavailable' || !linkPaths.has(file)) continue;
    const alt = alternateLinkPath(file);
    if (alt && alt !== file) alternatives.set(file, alt);
  }
  if (alternatives.size) {
    const retry = await check([...new Set(alternatives.values())]);
    for (const [original, alt] of alternatives) {
      const row = retry.get(alt);
      if (row && !row.status) checked.set(original, row);
    }
  }
  return checked;
}

export function deliveryProblem(status) {
  if (status === 'outside') return '项目外文件，无法直接预览';
  if (status === 'directory') return '文件夹，无法预览';
  return '文件不存在或无法访问';
}

function action(className, text, handler) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = text;
  button.onclick = async () => {
    button.disabled = true;
    try { await handler(button); }
    finally { button.disabled = false; }
  };
  return button;
}

export function updateDeliveryLinks(turn, links, checked, { url, open, current, refresh, toast }) {
  for (const { node, attr, file } of links) {
    const row = checked.get(file);
    if (!row || !turn.contains(node)) continue;
    if (!row.status) {
      if (row.file !== file) node.setAttribute(attr, url(row.file));
      continue;
    }
    const name = file.split('/').pop();
    const label = node.textContent.trim() || node.getAttribute('alt') || name;
    const sources = snapshotSources.get(turn);
    const snapshot = sources?.get(key(file)) || sources?.get(key(alternateLinkPath(file)));
    if (snapshot) {
      const button = action('delivery-snapshot', label, async () => {
        try {
          const src = await snapshot.load();
          if (!src) throw Error();
          const image = new Image();
          image.src = src;
          await image.decode();
          if (current() && button.isConnected) snapshot.open(src, snapshot.file.split('/').pop() + ' · 会话快照');
        } catch {
          if (current() && button.isConnected) toast('无法加载会话快照，请重新打开对话', 'err');
        }
      });
      if (!label.includes('会话快照')) {
        const note = document.createElement('span');
        note.textContent = '会话快照';
        button.append(note);
      }
      button.title = '查看本轮读取时的图片，原文件可能已有变化\n' + snapshot.file;
      node.replaceWith(button);
      continue;
    }
    const info = document.createElement('span');
    info.className = 'delivery-unavailable';
    info.title = file;
    info.append(label);
    const note = document.createElement('span');
    note.textContent = deliveryProblem(row.status);
    info.append(note);
    if (row.status === 'unavailable') {
      info.append(action('delivery-retry', '重试', async () => {
        if (await open(file, info)) {
          info.replaceWith(node);
          refresh();
        }
      }));
    }
    info.append(action('delivery-copy-path', '复制路径', async button => {
      try {
        await navigator.clipboard.writeText(file);
        button.textContent = '已复制';
        setTimeout(() => { button.textContent = '复制路径'; }, 1600);
      } catch { toast('路径复制失败', 'err'); }
    }));
    node.replaceWith(info);
  }
}
