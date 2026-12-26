import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Both the last window closing and an explicit app.quit() reach will-quit.
// Let Electron close the windows immediately but keep pending credential writes
// alive. The fallback outlasts the 15s OAuth timeout if an extension never exits.
export function waitForPiShutdown(app, shutdown, timeoutMs = 16_000) {
  let requested = false;
  const hold = event => { event.preventDefault(); requested = true; };
  app.on('will-quit', hold);
  let timer;
  const deadline = new Promise(resolve => {
    timer = setTimeout(() => {
      console.warn('[halo] Pi shutdown timed out');
      resolve();
    }, timeoutMs);
  });
  return Promise.race([shutdown, deadline])
    .catch(() => console.error('[halo] Pi shutdown failed'))
    .finally(() => {
      clearTimeout(timer);
      app.removeListener('will-quit', hold);
      if (requested) app.quit();
    });
}

function bundledEntry() {
  const entry = fileURLToPath(import.meta.resolve('@earendil-works/pi-coding-agent'));
  // Workers, native modules and the Electron-as-Node CLI need real files.
  // electron-builder ships the complete production dependency tree unpacked.
  const unpacked = entry.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
  return fs.existsSync(unpacked) ? unpacked : entry;
}

export function resolvePiEntry() {
  // Explicit developer/test override only; a machine's global Pi never wins
  // over the version pinned and tested with this app.
  const override = process.env.PI_HALO_PI_PATH;
  const entry = override ? path.resolve(override) : bundledEntry();
  if (!fs.existsSync(entry)) throw new Error('Pi 内核文件缺失，请重新安装 Pi Halo');
  return entry;
}

// Pi ships a prebundled SDK alongside its CLI. Use it for the hot path so
// opening the app doesn't require resolving thousands of individual imports.
// Keep resolvePiEntry() as the package anchor for paths to unbundled helpers.
export function resolvePiSdkEntry() {
  const entry = resolvePiEntry();
  if (process.env.PI_HALO_PI_PATH) return entry;
  const sdk = path.join(path.dirname(entry), 'bundle', 'index.js');
  return fs.existsSync(sdk) ? sdk : entry;
}

export function resolvePiCli() {
  const cli = path.join(path.dirname(bundledEntry()), 'bundle', 'cli.js');
  if (!fs.existsSync(cli)) throw new Error('Pi 内核命令文件缺失，请重新安装 Pi Halo');
  return cli;
}
