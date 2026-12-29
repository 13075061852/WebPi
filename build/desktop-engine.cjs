'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function buildDesktopEngine({ test = false } = {}) {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw Error('The native desktop engine requires Windows x64');
  }
  const cwd = path.resolve(__dirname, '..');
  const env = { ...process.env };
  // Keep portable tools outside disposable test runs. Older checkouts used tmp.
  const local = [path.join(cwd, '.local', 'rust'), path.join(cwd, 'tmp', 'rust-local')]
    .find(dir => fs.existsSync(path.join(dir, 'cargo', 'bin', 'cargo.exe')));
  if (local && !env.CARGO_HOME && !env.RUSTUP_HOME) {
    env.CARGO_HOME = path.join(local, 'cargo');
    env.RUSTUP_HOME = path.join(local, 'rustup');
    env.PATH = path.join(env.CARGO_HOME, 'bin') + path.delimiter + process.env.PATH;
  }
  const rustc = flag => execFileSync('rustc.exe', [flag], { cwd, env, encoding: 'utf8', windowsHide: true }).trim();
  const host = /^host: (.+)$/m.exec(rustc('-vV'))?.[1].trim();
  if (!/^x86_64-pc-windows-(gnu|msvc)$/.test(host)) throw Error('Expected an x64 Windows Rust toolchain');
  if (host.endsWith('-gnu')) {
    const sysroot = execFileSync('rustc.exe', ['--print', 'sysroot'], { cwd, env, encoding: 'utf8', windowsHide: true }).trim();
    env.PATH = path.join(sysroot, 'lib', 'rustlib', host, 'bin', 'self-contained') + path.delimiter + (env.PATH || process.env.PATH);
  }
  const target = path.join(cwd, '.cache', 'rust-build');
  const args = ['--locked', '--manifest-path', 'native/desktop/Cargo.toml', '--target-dir', target, '--target', host];
  const run = command => execFileSync('cargo.exe', [command, ...args, '--release'],
    { windowsHide: true, cwd, stdio: 'inherit', env });
  if (test) run('test');
  run('build');
  const dir = path.join(cwd, 'build', 'generated');
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(target, host, 'release', 'halo-desktop.exe'), path.join(dir, 'halo-desktop.exe'));
}
if (require.main === module) buildDesktopEngine({ test: process.argv.includes('--test') });
module.exports = buildDesktopEngine;
