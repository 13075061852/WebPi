import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire, registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const { runtimeUnpackPatterns, retryElectronStageRename } = require('../build/prepare-package.cjs');
const { getNodeModuleFileMatcher, FileMatcher } = require('app-builder-lib/out/fileMatcher');
const root = path.resolve('.');
{
  const dest = path.join(root, 'dist', 'win-unpacked');
  for (const [code, failures, expected] of [['EPERM', 9, 10], ['EBUSY', 32, 31], ['ENOENT', 1, 1]]) {
    let attempts = 0;
    const rename = async from => {
      if (from !== dest + '.tmp') throw Object.assign(Error('unrelated'), { code: 'EPERM' });
      if (++attempts <= failures) throw Object.assign(Error('locked'), { code });
    };
    const io = { rename };
    const waits = [];
    retryElectronStageRename(dest, io, ms => waits.push(ms));
    await assert.rejects(io.rename('other.tmp', dest), /unrelated/);
    assert.deepEqual(waits, []);
    const move = io.rename(dest + '.tmp', dest);
    assert.equal(io.rename, rename);
    if (failures < expected) await move;
    else await assert.rejects(move, { code });
    assert.equal(attempts, expected);
    assert.equal(waits.length, expected - 1);
    assert.ok(waits.reduce((total, ms) => total + ms, 0) <= 30000);
  }
}
const config = require('../package.json').build;
const expand = value => value;
const keep = getNodeModuleFileMatcher(root, root, expand, {}, { config, debugLogger: {} }).createFilter();
const unpack = new FileMatcher(root, root, expand, runtimeUnpackPatterns(root)).createFilter();
const matches = (filter, file) => filter(path.resolve(file), { moduleFullFilePath: path.normalize(file), isDirectory: () => false });
for (const file of [
  'src/main/live/live-vad-worker.mjs',
  'node_modules/onnxruntime-web/package.json',
  'node_modules/onnxruntime-web/dist/ort.wasm.bundle.min.mjs',
  'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm',
  'node_modules/@ricky0123/vad-web/package.json',
  'node_modules/@ricky0123/vad-web/dist/logging.js',
  'node_modules/@ricky0123/vad-web/dist/models/silero.js',
  'node_modules/@ricky0123/vad-web/dist/silero_vad_v5.onnx',
]) {
  assert.ok(fs.existsSync(file) && matches(unpack, file), 'Missing physical VAD file ' + file);
  if (file.startsWith('node_modules/')) assert.ok(matches(keep, file), 'Excluded VAD runtime ' + file);
}
for (const file of ['onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.wasm', 'onnxruntime-web/dist/ort.all.min.js',
  '@ricky0123/vad-web/dist/silero_vad_legacy.onnx', '@ricky0123/vad-web/dist/silero_vad_v6.onnx']) {
  assert.ok(!matches(keep, 'node_modules/' + file), 'Unneeded VAD file ' + file);
}
let pruned = 0;
const sdkFiles = [];
for (const name of ['cloudflare', 'openai', '@anthropic-ai/sdk']) {
  const base = 'node_modules/' + name;
  const files = fs.readdirSync(base, { recursive: true, withFileTypes: true })
    .filter(f => f.isFile())
    .map(f => path.relative(root, path.join(f.parentPath, f.name)).split(path.sep).join('/'))
    .filter(file => !file.slice(base.length + 1).startsWith('node_modules/'));
  const retained = new Set(files.filter(file => matches(keep, file)));
  for (const file of files) {
    if (file.startsWith(base + '/src/') && file.endsWith('.ts') && !file.endsWith('.d.ts')) {
      assert.ok(!retained.has(file), file);
      const compiled = base + '/' + file.slice(base.length + 5, -3);
      assert.ok(retained.has(compiled + '.js') || retained.has(compiled + '.mjs'), 'Missing compiled counterpart for ' + file);
      pruned++;
    }
    if (/\.(?:js|mjs|cjs)$|\/LICENSE(?:\.md)?$/i.test(file)) {
      assert.ok(retained.has(file), 'Lost runtime or license ' + file);
    }
  }
  for (const file of ['index.js', 'index.mjs', 'package.json']) {
    assert.ok(retained.has(base + '/' + file));
    assert.equal(matches(unpack, base + '/' + file), name !== 'cloudflare');
  }
  if (name === 'cloudflare') sdkFiles.push(...retained);
}
assert.ok(pruned > 0);
assert.equal(matches(unpack, 'node_modules/wrangler/node_modules/cloudflare/index.js'), false);
assert.equal(matches(keep, 'node_modules/wrangler/templates/worker.ts'), true);
for (const id of ['wrangler', '@earendil-works/pi-coding-agent', 'sharp', 'node-pty', '@napi-rs/canvas', 'ssh2', 'esbuild', 'koffi']) {
  assert.ok(matches(unpack, 'node_modules/' + id + '/package.json'), id);
}
if (process.platform === 'win32' && process.arch === 'x64') {
  const native = 'node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node';
  assert.ok(fs.existsSync(native) && matches(keep, native) && matches(unpack, native));
}
console.log('PASS installer SDK filters, compiled counterparts, both module formats and physical CLI roots. Pruned ' + pruned + ' sources.');

// Exercise real ESM and CJS resolution. Fail if a dependency upgrade moves a
// Node export or a transitive import to a directory available only in ASAR.
const blocked = [];
const guard = registerHooks({
  resolve(specifier, context, next) {
    const result = next(specifier, context);
    if (result.url.startsWith('file:')) {
      const file = path.relative(root, fileURLToPath(result.url)).split(path.sep).join('/');
      if (/^node_modules\/@(?:aws-sdk|smithy)\/[^/]+\/dist-es\//.test(file)) {
        blocked.push(file);
        throw Error('Node requires an archived browser build: ' + file);
      }
    }
    return result;
  },
});
try {
  let checked = 0;
  for (const base of Object.keys(require('../package-lock.json').packages)) {
    if (!/^node_modules\/@(?:aws-sdk|smithy)\/[^/]+$/.test(base) || !fs.existsSync(base + '/dist-es')) continue;
    assert.ok(!matches(unpack, base + '/dist-es/index.js'));
    const manifest = require('../' + base + '/package.json');
    for (const subpath of manifest.exports ? Object.keys(manifest.exports) : ['.']) {
      if (subpath === './package.json') continue;
      const name = manifest.name + subpath.slice(1);
      for (const file of [require.resolve(name), fileURLToPath(import.meta.resolve(name))]) {
        assert.ok(matches(unpack, path.relative(root, file)), 'Missing physical entry for ' + name);
      }
      require(name);
      await import(name);
      checked++;
    }
  }
  await import('../node_modules/@earendil-works/pi-ai/dist/api/bedrock-converse-stream.js');
  assert.ok(checked > 0);
  assert.deepEqual(blocked, []);
  console.log('PASS AWS/Smithy Node exports (' + checked + ') and Pi Bedrock provider');
} finally {
  guard.deregister();
}

// Only the Windows integration fixture needs an Electron executable. Exercise
// real Wrangler and real cloudflare in a small library archive, with a trap
// for accidental SDK resolution from the checkout or the physical CLI.
if (process.platform === 'win32' || process.argv.includes('--runtime')) {
  const asar = require('@electron/asar');
  const parent = path.join(root, 'tmp');
  fs.mkdirSync(parent, { recursive: true });
  const dir = fs.mkdtempSync(path.join(parent, 'halo-wrangler-'));
  try {
    const archive = path.join(dir, 'app.asar');
    const physical = archive + '.unpacked';
    const entry = path.relative(root, require.resolve('wrangler'));
    const launcher = 'src/main/cloudflare-cli.cjs';
    const streams = new Map();
    for (const relative of [launcher, ...sdkFiles]) {
      const file = path.normalize(relative);
      const parts = file.split(path.sep);
      for (let i = 1; i < parts.length; i++) {
        const folder = parts.slice(0, i).join(path.sep);
        streams.set(folder, { type: 'directory', path: folder, unpacked: false });
      }
      streams.set(file, { type: 'file', path: file, stat: fs.statSync(file), unpacked: false, streamGenerator: () => fs.createReadStream(file) });
    }
    await asar.createPackageFromStreams(archive, [...streams.values()]);
    for (const file of [entry, 'node_modules/wrangler/package.json']) {
      fs.mkdirSync(path.dirname(path.join(physical, file)), { recursive: true });
      fs.copyFileSync(file, path.join(physical, file));
    }
    const guard = path.join(dir, 'offline.cjs');
    fs.writeFileSync(guard, [
      "globalThis.fetch = async () => { throw Error('unexpected request'); };",
      "process.on('exit', () => {",
      "  const prefix = require('node:path').join(__dirname, 'app.asar', 'node_modules', 'cloudflare');",
      "  for (const suffix of ['index.js', 'shims/web.js']) {",
      "    if (!require.cache[require('node:path').join(prefix, suffix)]) throw Error('SDK loaded outside ASAR: ' + suffix);",
      "  }",
      "});",
    ].join('\n'));
    const env = {
      HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir, TMP: dir, TEMP: dir,
      SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, ELECTRON_RUN_AS_NODE: '1',
      WRANGLER_SEND_METRICS: 'false', HALO_FORCE_WORKERD_STUB: '1', PI_OFFLINE: '1',
    };
    const runCli = args => execFileSync(require('electron'), [
      '--require', guard, '--require', path.join(archive, launcher), path.join(physical, entry), ...args,
    ], { cwd: dir, env, windowsHide: true, encoding: 'utf8', timeout: 30000 });
    assert.ok(runCli(['--version']).includes(require('../node_modules/wrangler/package.json').version));
    assert.match(runCli(['deploy', '--help']), /wrangler deploy/);
    console.log('PASS physical Wrangler CLI, archived Cloudflare SDK and web shim under Electron-as-Node');
  } finally {
    assert.equal(path.dirname(fs.realpathSync(dir)), fs.realpathSync(parent));
    assert.match(path.basename(dir), /^halo-wrangler-/);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}
