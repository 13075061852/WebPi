import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { TREE_IGNORED } from './tree-watch.mjs';
import { isInsideWorkspace } from './workspace-path.mjs';

const PAGE_SIZE = 200;
const collator = new Intl.Collator();
const compare = (a, b) => Number(b.isDirectory()) - Number(a.isDirectory())
  || collator.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const entry = (dir, item) => ({ name: item.name, path: path.join(dir, item.name), dir: item.isDirectory() });

export async function readDirectoryPage(root, dir, { offset = 0, limit = PAGE_SIZE, reveal = '' }) {
  const entries = (await fs.readdir(dir, { withFileTypes: true })).sort(compare);
  let end = offset + Math.max(PAGE_SIZE, limit);
  if (reveal && path.dirname(reveal) === dir) {
    end = Math.max(end, entries.findIndex(item => item.name === path.basename(reveal)) + 1);
  }
  const tree = entries.slice(offset, end).map(item => entry(dir, item));
  // Keep metadata I/O bounded, even on refresh of a long expanded list.
  for (let i = 0; i < tree.length; i += 24) {
    await Promise.all(tree.slice(i, i + 24).map(async node => {
      if (!node.dir) node.size = (await fs.lstat(node.path).catch(() => null))?.size ?? 0;
    }));
  }
  // Renames can move entries across a page boundary without changing the count.
  const version = entries.length > PAGE_SIZE ? createHash('sha256')
    .update(JSON.stringify(entries.map(item => [item.name, item.isDirectory()])))
    .digest('hex') : '';
  return { root, tree, total: entries.length, version };
}

// @ completion is independent of expanded folders. Skip generated subtrees
// and links during discovery, but keep their entries available in the tree.
export async function searchWorkspace(root, query, cancelled) {
  const tree = [], pending = [root];
  const needle = query.toLowerCase();
  for (let i = 0; i < pending.length && tree.length < 40 && !cancelled(); i++) {
    const dir = pending[i];
    if (!isInsideWorkspace(root, dir)) continue;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const item of entries) {
      const node = entry(dir, item);
      if (node.dir && !TREE_IGNORED.has(node.name) && !node.name.startsWith('.')) pending.push(node.path);
      if (!(node.name + ' ' + node.path).toLowerCase().includes(needle)) continue;
      tree.push(node);
      if (tree.length === 40) break;
    }
  }
  return { root, tree, total: tree.length };
}
