// Exercise executable/native/WASM dependencies from an extracted release outside
// the checkout so Node cannot accidentally resolve a missing packaged dependency
// from the developer's node_modules directory.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

assert.ok(process.env.HALO_PACKAGED_EXE, 'Set HALO_PACKAGED_EXE to an extracted application outside the checkout');
const exe = path.resolve(process.env.HALO_PACKAGED_EXE), repository = path.resolve('.');
const relative = path.relative(repository, exe);
assert.ok(relative.startsWith('..' + path.sep) || path.isAbsolute(relative), 'Packaged runtime smoke must run outside the checkout');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-runtime-smoke-'));
const script = path.join(dir, 'probe.cjs');
const system = process.env.SystemRoot || 'C:/Windows';
const env = {
  SystemRoot: system, WINDIR: system, ComSpec: path.join(system, 'System32', 'cmd.exe'),
  PATH: [path.join(system, 'System32'), path.join(system, 'System32', 'WindowsPowerShell', 'v1.0')].join(path.delimiter),
  USERPROFILE: dir, HOME: dir, APPDATA: path.join(dir, 'roaming'), LOCALAPPDATA: path.join(dir, 'local'),
  TEMP: dir, TMP: dir, PI_CODING_AGENT_DIR: path.join(dir, 'agent'), PI_OFFLINE: '1',
  ELECTRON_RUN_AS_NODE: '1', WRANGLER_SEND_METRICS: 'false', NO_PROXY: '*',
};
fs.writeFileSync(script, String.raw`
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');
const { Worker } = require('node:worker_threads');
const archive = path.join(path.dirname(process.execPath), 'resources', 'app.asar');
const packageRequire = createRequire(path.join(archive, 'package.json'));
const physical = file => {
  const unpacked = file.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
  return fs.existsSync(unpacked) ? unpacked : file;
};
globalThis.fetch = async () => { throw Error('Runtime smoke must stay offline'); };
(async () => {
  const user32 = packageRequire('koffi').load('user32.dll');
  assert.ok(Number.isSafeInteger(user32.func('uintptr_t GetForegroundWindow()')()));
  console.log('PASS packaged Windows desktop window tracking runtime');
  const { createLiveVad } = await import(pathToFileURL(path.join(archive, 'src/main/live/live-vad.mjs')));
  const vad = createLiveVad({ onSpeechStart() {} });
  try { await vad.ready; } finally { vad.close(); }
  const localWorker = path.join(archive + '.unpacked', 'src/main/live/live-sensevoice-worker.mjs');
  assert.ok(fs.existsSync(localWorker), 'Local speech worker is missing');
  const sherpa = createRequire(localWorker)('sherpa-onnx-node');
  assert.equal(typeof sherpa.OfflineRecognizer, 'function');
  assert.equal(typeof sherpa.Vad, 'function');
  console.log('PASS packaged Silero VAD worker, ONNX WASM inference and SenseVoice native runtime');
  const canvas = packageRequire('@napi-rs/canvas').createCanvas(16, 16);
  const context = canvas.getContext('2d');
  context.fillStyle = '#314b83'; context.fillRect(0, 0, 16, 16);
  const bytes = new Uint8Array(canvas.toBuffer('image/png'));
  const pi = await import(pathToFileURL(path.join(archive, 'src/main/pi-runtime.mjs')));
  const piEntry = pi.resolvePiEntry();
  const worker = new Worker(path.join(path.dirname(piEntry), 'utils/image-resize-worker.js'));
  try {
    const response = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('Image worker timed out')), 15000);
      worker.once('message', message => { clearTimeout(timeout); resolve(message); });
      worker.once('error', error => { clearTimeout(timeout); reject(error); });
      worker.postMessage({ inputBytes: bytes, mimeType: 'image/png', options: { maxWidth: 8, maxHeight: 8 } });
    });
    assert.equal(response.error, undefined);
    assert.equal(response.result?.wasResized, true);
    assert.equal(response.result.width, 8); assert.equal(response.result.height, 8);
  } finally { await worker.terminate(); }
  console.log('PASS packaged native canvas and actual Pi worker/Photon WASM image resize');

  // Codemode has import-only exports. Resolve its installed package beside the
  // physical Pi entry without falling back to the checkout or global modules.
  const codemodePackage = (createRequire(piEntry).resolve.paths('@earendil-works/pi-codemode') || [])
    .map(base => path.join(base, '@earendil-works/pi-codemode', 'package.json'))
    .find(file => fs.existsSync(file));
  assert.ok(codemodePackage, 'Packaged codemode dependency is missing');
  const codemodeManifest = JSON.parse(fs.readFileSync(codemodePackage, 'utf8'));
  const codemodeEntry = physical(path.join(path.dirname(codemodePackage), codemodeManifest.main));
  const runtimeRoot = path.join(path.dirname(process.execPath), 'resources', 'app.asar.unpacked', 'node_modules');
  const codemodeRelative = path.relative(runtimeRoot, codemodeEntry);
  assert.ok(!codemodeRelative.startsWith('..' + path.sep) && !path.isAbsolute(codemodeRelative),
    'Codemode must resolve from the packaged physical dependency tree');
  const { CodemodeSandbox } = await import(pathToFileURL(codemodeEntry));
  const bundledWorker = path.join(path.dirname(piEntry), 'bundle', 'chunks', 'codemode-worker.js');
  assert.ok(fs.existsSync(bundledWorker), 'Pi CLI codemode worker is missing');
  // SDK and CLI use different worker entrypoints. Both must load the shipped
  // QuickJS WASM and complete a real asynchronous host-tool round trip.
  for (const workerUrl of [undefined, pathToFileURL(bundledWorker)]) {
    let calls = 0;
    const sandbox = new CodemodeSandbox({
      timeoutMs: 15000, workerUrl,
      tools: [{ name: 'add', execute: async ({ a, b }) => { calls++; return a + b; } }],
    });
    try {
      const result = await sandbox.execute('const value = await tools.add({ a: 2, b: 3 }); text(value); return value;');
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.value, 5);
      assert.equal(calls, 1);
      assert.ok(result.output.some(item => item.type === 'text' && item.text === '5'));
      assert.equal(result.calls[0]?.status, 'ok');
    } finally { await sandbox.close(); }
  }
  console.log('PASS packaged SDK/CLI codemode workers and QuickJS WASM host-tool execution');

  const pty = packageRequire('node-pty');
  let terminal, terminalExited = false;
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('Native terminal timed out')), 10000);
      let output = '';
      terminal = pty.spawn(process.env.ComSpec, ['/D', '/Q'], {
        name: 'xterm-color', cols: 80, rows: 24, cwd: process.cwd(), env: process.env, useConpty: true,
      });
      terminal.onData(data => { output += data; });
      terminal.onExit(({ exitCode }) => { terminalExited = true; clearTimeout(timeout);
        output.includes('HALO_NATIVE_PTY_OK') && exitCode === 0 ? resolve() : reject(Error('Native terminal produced no output or failed to exit cleanly')); });
      // Wait for a normal shell exit. Resolving on output and immediately
      // killing ConPTY races its asynchronous console-list cleanup helper.
      terminal.write('echo HALO_NATIVE_PTY_OK & exit\r');
    });
  } finally { if (!terminalExited) { try { terminal?.kill(); } catch {} } }
  console.log('PASS packaged node-pty/ConPTY terminal output');

  const cloudflare = await import(pathToFileURL(path.join(archive, 'src/main/cloudflare.mjs')));
  const result = await cloudflare.runWrangler(['--version'], { cwd: process.cwd(), timeout: 15000 });
  assert.equal(result.ok, true, result.errors || result.output);
  const expectedWrangler = JSON.parse(fs.readFileSync(path.join(archive, 'package.json'), 'utf8')).dependencies.wrangler.replace(/^\D+/, '');
  assert.ok(result.output.includes(expectedWrangler), 'Expected wrangler ' + expectedWrangler + ', got: ' + result.output);
  for (const owner of [cloudflare.wranglerPath(), physical(packageRequire.resolve('esbuild/package.json'))]) {
    const esbuild = createRequire(owner)('esbuild');
    const compiled = await esbuild.transform('const count: number = 2; console.log(count + 3)', { loader: 'ts' });
    assert.ok(compiled.code.includes('count + 3'));
    esbuild.stop();
  }
  // Pi 1.3 loads TypeScript extensions with jiti; chord is no longer installed.
  const extension = path.join(process.cwd(), 'runtime-extension.ts');
  fs.writeFileSync(extension, 'const value: number = 5; export default value;');
  const jiti = packageRequire('jiti').createJiti(__filename, { moduleCache: false, fsCache: false });
  assert.equal(await jiti.import(extension, { default: true }), 5);
  console.log('PASS packaged Wrangler CLI, root/Wrangler esbuild and Pi jiti TypeScript loader without global Node');
})().then(() => {
  // The terminal command has exited normally and every runtime assertion is
  // complete. End the isolated probe explicitly: node-pty retains its native
  // output worker after a natural shell exit, keeping this test process alive.
  process.stdout.write('PASS packaged runtime probe completed\n', () => process.exit(0));
}, error => {
  process.stderr.write(String(error.stack || error) + '\n', () => process.exit(1));
});
`);
try {
  const code = await new Promise((resolve, reject) => {
    const child = spawn(exe, [script], { cwd: dir, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const timeout = setTimeout(() => { child.kill(); reject(Error('Packaged runtime smoke timed out')); }, 65000);
    child.stdout.on('data', chunk => process.stdout.write(chunk));
    child.stderr.on('data', chunk => process.stderr.write(chunk));
    child.once('error', error => { clearTimeout(timeout); reject(error); });
    // "close" follows process exit and closure of its inherited stdio pipes.
    child.once('close', status => { clearTimeout(timeout); resolve(status); });
  });
  assert.equal(code, 0, 'Packaged native/worker/CLI runtime smoke failed');
} finally {
  assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
  assert.ok(path.basename(dir).startsWith('halo-runtime-smoke-'));
  await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
