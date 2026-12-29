import fs from 'node:fs';
import path from 'node:path';

export function within(base, candidate) {
  const relative = path.relative(base, candidate);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

// A directory move can affect both a registered child path and an alias pointing into it.
export function affectedByMove(realRoot, target) {
  if (typeof target !== 'string' || !path.isAbsolute(target)) return false;
  if (within(realRoot, target)) return true;
  try { return within(realRoot, fs.realpathSync.native(target)); }
  catch { return false; }
}

// Both the displayed path and its real target must stay inside the project.
export function isInsideWorkspace(root, target) {
  try {
    const base = path.resolve(root), candidate = path.resolve(target);
    return within(base, candidate) && within(fs.realpathSync(base), fs.realpathSync(candidate));
  } catch { return false; }
}
