'use strict';
const fs = require('node:fs');
const path = require('node:path');
const prepareInstaller = require('./prepare-installer.cjs');
const { setTimeout: delay } = require('node:timers/promises');

// app-builder-lib 26.15.3 extracts electron.exe last, then immediately renames
// the staging directory. Windows can still have a file open at that point.
// Intercept just that one transition in the builder process and restore the
// original function before the first attempt. No files are copied or replaced.
function retryElectronStageRename(out, io = fs.promises, wait = delay) {
  const rename = io.rename;
  const destination = path.resolve(out);
  io.rename = async (from, to) => {
    if (typeof from !== 'string' || typeof to !== 'string' ||
        path.resolve(from) !== destination + '.tmp' || path.resolve(to) !== destination) {
      return rename.call(io, from, to);
    }
    io.rename = rename;
    for (let attempt = 0; ; attempt++) {
      try { return await rename.call(io, from, to); }
      catch (error) {
        // Local scans can keep a newly extracted Electron binary busy for
        // over eight seconds. Bound the total retry delay to 30 seconds.
        if (!['EPERM', 'EBUSY'].includes(error.code) || attempt >= 30) throw error;
        if (!attempt) console.log('Waiting for Windows to release the Electron staging directory.');
        await wait(1000);
      }
    }
  };
}

// Physical CLI/worker entrypoints need their dependency closure beside them.
// The Wrangler preload resolves its JS-only SDK through the ASAR. Keep both
// module formats for Pi, native libraries, workers and dynamic import loaders.
const runtimeRoots = ['@earendil-works/pi-coding-agent', 'wrangler', 'node-pty', '@napi-rs/canvas', 'sharp', 'ssh2', 'koffi', 'sherpa-onnx-node'];
function runtimeUnpackPatterns(project) {
  const packages = new Set();
  const names = new Set();
  function resolvePackage(name, from) {
    let current = from;
    while (current === project || current.startsWith(project + path.sep)) {
      const candidate = path.join(current, 'node_modules', name);
      if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
      if (current === project) break;
      current = path.dirname(current);
    }
    return null;
  }
  function include(dir) {
    if (packages.has(dir)) return;
    packages.add(dir);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    // workerd native binaries (~94 MB) are only used by `wrangler dev`, never by
    // Pi Halo's whoami/login/logout/deploy commands (stubbed in cloudflare-cli.cjs).
    if (/^@cloudflare\/workerd-/.test(manifest.name)) return;
    if (manifest.name !== 'cloudflare') names.add(manifest.name);
    const optional = new Set(Object.keys(manifest.optionalDependencies || {}));
    for (const name of new Set([...Object.keys(manifest.dependencies || {}), ...optional, ...Object.keys(manifest.peerDependencies || {})])) {
      const dependency = resolvePackage(name, dir);
      if (dependency) include(dependency);
      else if (manifest.dependencies?.[name] && !optional.has(name)) throw Error(`Missing runtime dependency ${manifest.name} -> ${name}`);
    }
  }
  for (const name of runtimeRoots) {
    const dir = resolvePackage(name, project);
    if (!dir) throw Error(`Missing packaged runtime ${name}`);
    include(dir);
  }
  // electron-builder hoists production dependencies while collecting them.
  // The physical source path (for example Pi's nested minimatch 10) can become
  // node_modules/minimatch in the package. Match every installed location of
  // each required package name, including nested versions, after that hoist.
  const patterns = [...names].sort().flatMap(name => [
    `node_modules/${name}/**`,
    `node_modules/**/node_modules/${name}/**`,
  ]);
  return [
    ...patterns,
    // Local voice workers run without Electron ASAR hooks.
    'src/main/live/live-vad-worker.mjs',
    'src/main/live/live-sensevoice-worker.mjs',
    'src/main/live/live-sensevoice-turn.mjs',
    'node_modules/onnxruntime-web/package.json',
    'node_modules/onnxruntime-web/dist/ort.wasm.bundle.min.mjs',
    'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm',
    'node_modules/@ricky0123/vad-web/package.json',
    'node_modules/@ricky0123/vad-web/dist/logging.js',
    'node_modules/@ricky0123/vad-web/dist/models/silero.js',
    'node_modules/@ricky0123/vad-web/dist/silero_vad_v5.onnx',
    // Cover a nested SDK if the dependency collector stops hoisting it.
    '!node_modules/wrangler/node_modules/cloudflare/**',
    // Node selects dist-cjs for both import and require. Retain the separate
    // bundler builds inside ASAR. The offline test checks every Node export.
    '!node_modules/@aws-sdk/*/dist-es/**',
    '!node_modules/@smithy/*/dist-es/**',
  ];
}
const runtimeAssetUnpackPatterns = ['assets/skills/halo-video-subtitles/**'];
module.exports = function preparePackage(context) {
  const project = path.resolve(context.packager.projectDir);
  if (context.electronPlatformName === 'win32') {
    if (!fs.existsSync(path.join(project, 'node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node'))) {
      throw Error('Missing Windows desktop window tracking runtime. Run npm ci with optional dependencies enabled.');
    }
    const winapp = path.join(project, 'node_modules', '@microsoft', 'winappcli');
    for (const file of ['LICENSE', 'bin/win-x64/winapp.exe', 'bin/win-x64/libHarfBuzzSharp.dll',
      'bin/win-x64/libSkiaSharp.dll', 'bin/win-x64/WinApp.DevTools.Managed.dll', 'bin/win-x64/WinApp.DevTools.Native.dll']) {
      if (!fs.existsSync(path.join(winapp, file))) throw Error(`Missing WinApp CLI build input: ${file}. Run npm ci with optional dependencies enabled.`);
    }
    require('./desktop-engine.cjs')();
  }
  prepareInstaller();
  const patterns = [...runtimeUnpackPatterns(project), 'src/main/windows-proxy.ps1', 'src/main/store-proxy.ps1', ...runtimeAssetUnpackPatterns];
  context.packager.config.asarUnpack = patterns;
  if (process.platform === 'win32' && context.electronPlatformName === 'win32' && context.appOutDir &&
      !context.packager.config.electronDist) retryElectronStageRename(context.appOutDir);
  fs.writeFileSync(path.join(project, 'build/generated/runtime-unpack.json'), JSON.stringify({ roots: runtimeRoots, patterns }, null, 2) + '\n');
  console.log(`Preserving ${patterns.length} runtime package roots outside ASAR; other dependencies stay archived.`);
};
module.exports.runtimeUnpackPatterns = runtimeUnpackPatterns;
module.exports.retryElectronStageRename = retryElectronStageRename;
module.exports.runtimeAssetUnpackPatterns = runtimeAssetUnpackPatterns;
