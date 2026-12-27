import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isolatePi } from './helpers/isolated-real-pi.mjs';

const isolated = isolatePi('package-removal');
const { agentDir, project, fixture } = isolated;
const source = 'git:github.com/fixture/pi-model-quota';
const sibling = 'git:github.com/fixture/keep';
const settings = path.join(agentDir, 'settings.json');
const owner = path.join(agentDir, 'git', 'github.com', 'fixture');
const target = path.join(owner, 'pi-model-quota');
const marker = path.join(owner, '.pi-model-quota.pi-update-incomplete');
const pack = path.join(target, '.git', 'objects', 'pack', 'fixture.pack');
const other = path.join(owner, 'keep', 'index.ts');
const write = packages => fs.writeFileSync(settings, JSON.stringify({ packages, theme: 'dark' }));
const read = () => JSON.parse(fs.readFileSync(settings, 'utf8'));
const denied = { ok: false, code: 1, output: `Error: EPERM, Permission denied: '${target}'` };

try {
  const { removeUserPackage } = await import('../src/main/package-removal.mjs');
  const { spawnPi } = await import('../src/main/pi-command.mjs');
  const run = (pkg, cli, platform = 'win32') => removeUserPackage(pkg, cli, project, platform);
  const executable = process.platform === 'win32'
    ? path.resolve('node_modules/electron/dist/electron.exe') : process.execPath;
  fs.mkdirSync(path.dirname(other), { recursive: true });
  fs.writeFileSync(other, 'keep');
  const pinned = 'https://github.com/fixture/pi-model-quota.git@v1.0.0';
  for (const pkg of [source, pinned]) {
    write([sibling, pkg === pinned ? { source: pkg, extensions: [] } : pkg]);
    fs.mkdirSync(path.dirname(pack), { recursive: true });
    fs.writeFileSync(pack, 'pack');
    fs.chmodSync(pack, 0o444);
    fs.writeFileSync(marker, 'pending');
    fs.writeFileSync(path.join(target, 'index.ts'), '// test');
    let calls = 0;
    const removed = await run(pkg, args => {
      assert.deepEqual(args, ['remove', pkg]);
      calls++;
      // Real Electron-as-Node on Windows. Simulate the same first failure
      // elsewhere so the fallback stays covered on Linux CI as well.
      if (calls === 1 && (process.platform !== 'win32' || pkg === pinned)) return denied;
      return spawnPi(args, { cwd: project, executable });
    });
    assert.ok(removed.ok, removed.output || removed.error);
    assert.ok(calls === 2 || (calls === 1 && process.platform === 'win32' && pkg === source));
    assert.equal(fs.existsSync(target), false);
    assert.equal(fs.existsSync(marker), false);
    assert.equal(fs.readFileSync(other, 'utf8'), 'keep');
    assert.deepEqual(read(), { packages: [sibling], theme: 'dark' });
  }

  const never = () => assert.fail('Must not pass an unregistered package or linked parent to Pi');
  await assert.rejects(run(source, never), /未找到/);
  const outside = path.join(fixture, 'elsewhere');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'keep.txt'), 'keep');
  write([source]);
  fs.symlinkSync(outside, target, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(run(source, never), /链接/);
  fs.unlinkSync(target);
  assert.equal(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'keep');

  fs.mkdirSync(target);
  const sentinel = path.join(target, 'untouched');
  fs.writeFileSync(sentinel, 'keep');
  for (const pkg of ['npm:fixture', './local']) assert.equal(await run(pkg, () => denied), denied);
  assert.equal(await run(source, () => denied, 'linux'), denied);
  const unrelated = { ...denied, output: 'EPERM: settings.json' };
  assert.equal(await run(source, () => unrelated), unrelated);
  await assert.rejects(run(source, () => { write([sibling]); return denied; }), /未找到/);
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'keep');
  isolated.assertOffline();
  console.log('PASS Git package removal, read-only pack, Pi registration, links, stale config and unrelated errors');
} finally {
  if (fs.existsSync(pack)) fs.chmodSync(pack, 0o666);
  isolated.restore();
}
