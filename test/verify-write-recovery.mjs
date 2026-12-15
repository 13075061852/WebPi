import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { writePrivateJson } from '../src/main/private-json.mjs';
import { HaloStore } from '../src/main/halo-store.mjs';

const [stage, directory] = process.argv.slice(2);
if (stage) {
  // Simulate an abrupt app exit on both sides of the commit point. No finally
  // runs here. The parent checks what a fresh instance sees on disk.
  assert.ok(['before','after'].includes(stage));
  const file = path.join(directory, 'settings.json');
  const rename = fs.renameSync, write = fs.writeFileSync;
  let flushed = false;
  fs.writeFileSync = (target, value, options) => {
    assert.equal(options.flush, true);
    assert.equal(options.flag, 'wx');
    write(target, value, options);
    flushed = true;
  };
  fs.renameSync = (from, to) => {
    assert.equal(flushed, true);
    assert.equal(to, file);
    assert.equal(path.dirname(from), directory);
    if (stage === 'after') rename(from, to);
    process.exit(73);
  };
  writePrivateJson(file, { modelKey: 'new', projects: [{cwd:directory}], history: '测试'.repeat(100000) });
  assert.fail('Expected an intercepted rename');
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-write-interrupt-'));
try {
  const file = path.join(dir, 'settings.json');
  writePrivateJson(file, { modelKey: 'original' });
  for (const point of ['before','after']) {
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), point, dir],
      { encoding:'utf8', windowsHide:true, timeout:15000 });
    assert.equal(child.status, 73, child.stderr);
    const restored = new HaloStore(file);
    assert.equal(restored.data.modelKey, point === 'before' ? 'original' : 'new');
    if (point === 'after') assert.equal(restored.data.history, '测试'.repeat(100000));
    restored.set('thinkingLevel', 'high');
    assert.equal(new HaloStore(file).data.thinkingLevel, 'high');
  }
  const good = fs.readFileSync(file);
  const write = fs.writeFileSync;
  const store = new HaloStore(file);
  fs.writeFileSync = (target, value, options) => {
    write(target, value.slice(0, 17), options);
    throw Object.assign(Error('fixture disk full'), { code: 'ENOSPC' });
  };
  try {
    assert.throws(() => store.set('modelKey', 'discard'), /保存失败/);
    assert.deepEqual(fs.readFileSync(file), good);
    assert.equal(store.flush(), false);
  } finally { fs.writeFileSync = write; }
  assert.equal(store.flush(), true);
  assert.equal(new HaloStore(file).data.modelKey, 'new');
  console.log('PASS abrupt exit before and after atomic rename, short write, retained configuration and retry');
} finally {
  fs.rmSync(dir, { recursive: true, force:true });
}
