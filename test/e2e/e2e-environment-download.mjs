// Run with node. The Electron child opens no windows and never runs an installer.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { EnvironmentManager } from '../../src/main/environment/environment-manager.mjs';
import { downloadVerifiedArtifact, PINNED_INSTALLERS } from '../../src/main/environment/environment-fallback.mjs';

async function launch() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'halo-environment-download-'));
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(path|systemroot|windir|comspec|pathext|lang|display|xauthority|xdg_runtime_dir|wayland_display)$/i.test(key)));
    Object.assign(env, {
      HOME: root, USERPROFILE: root, TEMP: root, TMP: root, TMPDIR: root,
      APPDATA: path.join(root, 'roaming'), LOCALAPPDATA: path.join(root, 'local'),
      PI_CODING_AGENT_DIR: path.join(root, 'agent'), PI_OFFLINE: '1',
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(root, '.gitconfig'),
    });
    for (const dir of [env.APPDATA, env.LOCALAPPDATA, env.PI_CODING_AGENT_DIR]) await fs.mkdir(dir);
    const child = spawn(createRequire(import.meta.url)('electron'), [
      fileURLToPath(import.meta.url), '--user-data-dir=' + path.join(root, 'profile'), '--disable-background-networking',
    ], { env, windowsHide: true, stdio: 'inherit', timeout: 30000 });
    const [code, signal] = await once(child, 'close');
    assert.equal(code, 0, 'Electron download regression failed (' + (signal || code) + ')');
  } finally {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('halo-environment-download-'));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  }
}

async function verify(session, directory) {
  const { GlobalProxy } = await import('../../src/main/global-proxy.mjs');
  const payload = Buffer.from('offline Git download fixture');
  const artifact = { url: PINNED_INSTALLERS.git.artifacts.x64.url, sha256: createHash('sha256').update(payload).digest('hex') };
  const asset = 'https://release-assets.githubusercontent.com/fixture/git.bin?example=1';
  let location = asset, tunnels = 0, reads = 0;
  const requests = [];
  const origin = http.createServer((req, res) => {
    if (req.url === '/release') res.writeHead(302, { location }).end();
    else if (req.url === '/asset') res.writeHead(200, { 'content-length': payload.length }).end(payload);
    else res.writeHead(404).end();
  });
  // Terminate the fixture's only CONNECT locally. There is no upstream connection.
  const tunnel = http.createServer();
  tunnel.on('connect', (req, socket) => {
    if (req.url !== '127.0.0.2:' + origin.address().port) return socket.destroy();
    tunnels++;
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    origin.emit('connection', socket);
  });
  const store = { data: { globalProxy: { mode: 'direct' } }, set(key, value) { this.data[key] = value; } };
  const proxy = new GlobalProxy(store); // No WindowsSystemProxy or registry access.
  try {
    for (const server of [origin, tunnel]) {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
    }
    await proxy.addSession(session.defaultSession);
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['https://*/*'] }, (_request, done) => done({ cancel: true }));
    // Evaluate the actual app wiring, without booting the rest of main or opening a window.
    const source = await fs.readFile(new URL('../../src/main/main.mjs', import.meta.url), 'utf8');
    const expression = source.match(/const environment\s*=\s*(new EnvironmentManager\(\{[\s\S]*?\}\));/)?.[1];
    assert.ok(expression, 'EnvironmentManager wiring missing from main.mjs');
    const manager = vm.runInNewContext(expression, {
      EnvironmentManager, session, globalThis: { get fetch() { reads++; return globalThis.fetch; } },
    });
    const fetcher = async (url, init) => {
      requests.push(url);
      assert.equal(init.redirect, 'manual');
      assert.equal(init.credentials, 'omit');
      assert.ok(url === artifact.url || url === asset, 'Unexpected destination');
      // Only the transport sees loopback. Keep the real 302 Location and logical
      // response URL for the production redirect whitelist and final URL check.
      const host = (proxy.state().mode === 'direct' ? '127.0.0.1:' : '127.0.0.2:') + origin.address().port;
      const response = await manager.fetcher('http://' + host + (url === asset ? '/asset' : '/release'), init);
      assert.equal(reads, requests.length, 'Each hop must read the current GlobalProxy fetch implementation');
      return Object.defineProperty(response, 'url', { value: url });
    };
    const options = { fetcher, timeout: 5000 };
    const port = tunnel.address().port;
    for (const [index, mode] of ['direct', 'proxy', 'direct'].entries()) {
      if (index) await proxy.set({ mode, port });
      const before = tunnels;
      const file = path.join(directory, 'verified-' + index + '.bin');
      await downloadVerifiedArtifact(artifact, file, options);
      assert.deepEqual(await fs.readFile(file), payload);
      assert.deepEqual(requests.slice(-2), [artifact.url, asset]);
      assert.equal(tunnels > before, mode === 'proxy');
    }
    const rejected = path.join(directory, 'rejected.bin');
    location = 'https://release-assets.githubusercontent.com.invalid/fixture';
    const before = requests.length;
    await assert.rejects(downloadVerifiedArtifact(artifact, rejected, options), /官方来源/);
    assert.equal(requests.length, before + 1, 'An untrusted redirect must not trigger a second request');
    location = asset;
    await assert.rejects(downloadVerifiedArtifact({ ...artifact, sha256: '0'.repeat(64) }, rejected, options),
      error => error.integrityFailure && /SHA-256/.test(error.message));
    await assert.rejects(fs.stat(rejected), { code: 'ENOENT' });
    console.log('PASS Electron Git download: manual 302, direct/proxy/direct, redirect whitelist, SHA-256 and cleanup');
  } finally {
    await proxy.dispatcher.destroy();
    for (const server of [origin, tunnel]) server.close();
  }
}

if (!process.versions.electron) {
  await launch();
} else {
  const { app, session } = await import('electron');
  app.whenReady().then(() => verify(session, app.getPath('userData')))
    .then(() => app.exit(0), error => { console.error(error); app.exit(1); });
}
