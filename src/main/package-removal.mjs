import fs from 'node:fs/promises';
import path from 'node:path';
import { loadPi } from './pi-loader.mjs';

// Use the same parser as the bundled CLI, including pinned refs, nested groups
// and PI_CODING_AGENT_DIR. Never derive a deletion target from CLI output.
async function checkout(manager, agentDir, source) {
  const settings = JSON.parse(await fs.readFile(path.join(agentDir, 'settings.json'), 'utf8'));
  if (!Array.isArray(settings.packages) || !settings.packages.some(
    p => (typeof p === 'string' ? p : p?.source) === source,
  )) throw Error('未找到该插件，请刷新已安装列表');

  const target = manager.getInstalledPath(source, 'user');
  if (!target) return; // Pi can still remove a stale registration.
  const root = path.join(agentDir, 'git');
  const relative = path.relative(root, target);
  const parts = relative.split(path.sep);
  if (path.isAbsolute(relative) || parts.length < 3 || parts.includes('..')) {
    throw Error('插件安装目录无效');
  }
  // A checkout beneath a junction could point at an unrelated working copy.
  let current = agentDir;
  for (const part of ['git', ...parts]) {
    current = path.join(current, part);
    const info = await fs.lstat(current);
    if (info.isSymbolicLink() || !info.isDirectory()) throw Error('插件安装目录包含链接或异常路径');
  }
  return target;
}

export async function removeUserPackage(source, runPi, cwd, platform = process.platform) {
  const remove = () => runPi(['remove', source]);
  if (platform !== 'win32' || !/^(git:|https?:\/\/)/.test(source)) return remove();

  const { getAgentDir, DefaultPackageManager, SettingsManager } = await loadPi();
  const agentDir = getAgentDir();
  const manager = new DefaultPackageManager({ cwd, agentDir, settingsManager: SettingsManager.inMemory() });
  const target = await checkout(manager, agentDir, source);
  const result = await remove();
  if (result.ok || !target || !/\bEPERM\b/.test(result.output || '') || !result.output.includes(target)) return result;

  // Electron's Windows rmSync can leave a half-deleted .git/objects tree
  // even with force and retries. Async rm handles read-only files. Recheck
  // ownership after the child exits, then let Pi remove its marker and entry.
  if (await checkout(manager, agentDir, source) !== target) return result;
  try {
    await fs.rm(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch (error) {
    if (['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'].includes(error.code)) {
      throw Error('插件文件被占用或无权删除，请关闭占用程序并检查目录权限后重试');
    }
    throw error;
  }
  return remove();
}
