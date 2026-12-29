import { execFile } from 'node:child_process';
import path from 'node:path';
import { desktopExecutable } from './desktop/desktop-engine.mjs';

const MAX_BYTES = 256 * 1024;
const text = value => typeof value === 'string' && !value.includes('\0') && !/\p{Cs}/u.test(value);
const pathValue = value => value === null || (text(value) && value.length < 32768);

function valid(op, data) {
  if (!data || typeof data !== 'object' || Object.keys(data).length !== 4) return false;
  if (op === 'path') return pathValue(data.machine) && pathValue(data.user) &&
    typeof data.machineExpand === 'boolean' && typeof data.userExpand === 'boolean';
  return Number.isInteger(data.flags) && data.flags >= 0 && data.flags <= 15 &&
    text(data.server) && text(data.bypass) && text(data.script);
}

// Always obtain a fresh snapshot: proxy rollback and post-installation checks
// must see changes made outside the app. Do not expose any query values in logs.
export async function readWindowsSystem(op, {
  platform = process.platform, arch = process.arch, execute = execFile, timeoutMs = 2000,
} = {}) {
  if (!['path', 'proxy'].includes(op) || platform !== 'win32' || arch !== 'x64' || process.env.HALO_SYSTEM_READER === 'js') return;
  const system = process.env.SystemRoot || 'C:\\Windows';
  try {
    const bytes = await new Promise((resolve, reject) => {
      const proc = execute(desktopExecutable, ['--system'], {
        cwd: path.dirname(desktopExecutable), windowsHide: true, timeout: timeoutMs, maxBuffer: MAX_BYTES,
        encoding: 'buffer', env: { SystemRoot: system, WINDIR: system, PATH: path.win32.join(system, 'System32') },
      }, (error, stdout) => error ? reject(error) : resolve(stdout));
      proc.stdin.on('error', reject);
      proc.stdin.end(JSON.stringify({ id: 1, op }) + '\n');
    });
    if (!Buffer.isBuffer(bytes) || bytes.length > MAX_BYTES || bytes.at(-1) !== 10) return;
    const result = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (result?.id === 1 && result.ok === true && valid(op, result.data)) return result.data;
  } catch { /* Missing, timed out, outdated or malformed. Reuse the original reader. */ }
}
