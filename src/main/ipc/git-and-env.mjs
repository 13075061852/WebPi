import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateGitCommitMessage } from "../git-commit-message.mjs";
import { affectedByMove } from "../workspace-path.mjs";

export function registerGitAndEnvIpc({
  handle, app, dialog, shell, getMainWin, store, bridge,
  environment, environmentRepair, githubAuth, gitRepositories, cloudflare,
  switchSession, terminalSessions, pauseTreeWatcher,
}) {
  handle("halo:environment-status", () => environment.status());
  handle('halo:github-status', () => githubAuth.status());
  handle('halo:github-select', account => githubAuth.select(account));
  handle('halo:git-repositories', input => gitRepositories.list(input));
  handle('halo:git-local-repositories', input => gitRepositories.local(input));
  handle('halo:git-local-statuses', input => gitRepositories.localStatuses(input));
  handle('halo:git-repository-rename-local', input => gitRepositories.renameLocal(input));
  handle('halo:git-repository-remove-local', input => switchSession(async () => {
    /** @type {Awaited<ReturnType<import('../pi-bridge.mjs').PiBridge['removeProject']>>} */
    let workspace;
    const result = await gitRepositories.removeLocal(input, async (cwd, recheck) => {
      const protectedPaths = [os.homedir(), path.join(os.homedir(), '.pi', 'agent'), process.env.PI_CODING_AGENT_DIR,
        bridge.sessionDir, app.getAppPath(), app.getPath('userData'), process.execPath, process.env.SystemRoot];
      for (const name of ['desktop', 'documents', 'downloads', 'appData', 'temp']) {
        try { protectedPaths.push(app.getPath(name)); } catch { /* Optional shell folders can be unavailable. */ }
      }
      if (protectedPaths.some(dir => affectedByMove(cwd, dir))) {
        throw Error('无法移除系统目录或应用所在的文件夹');
      }
      workspace = await bridge.removeProject(cwd, { removeFiles: async () => {
        if ([...terminalSessions()].some(session => affectedByMove(cwd, session.cwd))) {
          throw Error('此文件夹仍有终端在使用，请先关闭相关终端再移除');
        }
        recheck();
        const resume = affectedByMove(cwd, bridge.cwd) ? pauseTreeWatcher() : null;
        try {
          await shell.trashItem(cwd);
          if (fs.lstatSync(cwd, { throwIfNoEntry: false })) throw Error('目录仍然存在');
        }
        catch {
          resume?.();
          throw Error('无法将文件夹移到回收站。请检查文件占用、目录权限和回收站是否可用，再重试。');
        }
      } });
    });
    return { ...result, ...workspace };
  }));
  handle('halo:git-file-preview', input => gitRepositories.filePreview(input));
  handle('halo:git-repository-open-folder', async input => {
    const local = await gitRepositories.local({ account: input?.account });
    const target = String(input?.fullName || '').toLowerCase();
    const repository = local.repositories.find(repo => repo.fullName.toLowerCase() === target);
    if (!repository?.localPath || !fs.statSync(repository.localPath).isDirectory()) throw Error('仓库本地目录不存在');
    const error = await shell.openPath(repository.localPath);
    if (error) throw Error(error);
    return true;
  });

  const defaultCloneDirectory = () => {
    const saved = store.data.gitCloneDirectory;
    try { if (typeof saved === 'string' && path.isAbsolute(saved) && fs.statSync(saved).isDirectory()) return saved; } catch { /* Fall back when the saved directory was removed. */ }
    try { return app.getPath('documents'); } catch { return app.getPath('home'); }
  };
  handle('halo:git-repository-status', async input => ({ ...await gitRepositories.status(input, { localView: true }), cloneDirectory: defaultCloneDirectory() }));
  handle('halo:git-repository-refresh-status', async input => ({ ...await gitRepositories.status({ ...input, refreshRemote: true }), cloneDirectory: defaultCloneDirectory() }));

  const validateCloneDirectory = value => {
    if (typeof value !== 'string' || !path.isAbsolute(value.trim())) throw Error('请输入完整的本地目录路径');
    const directory = path.resolve(value.trim());
    try { if (fs.statSync(directory).isDirectory()) return directory; } catch { /* Report a usable validation error below. */ }
    throw Error('目录不存在，请选择已有目录或通过浏览新建文件夹');
  };
  handle('halo:git-clone-directory', async input => {
    let directory = input?.directory;
    if (input?.browse) {
      const picked = await dialog.showOpenDialog(getMainWin(), {
        title: '选择克隆目录（将记为默认位置）',
        defaultPath: defaultCloneDirectory(),
        properties: ['openDirectory', 'createDirectory'],
      });
      if (picked.canceled || !picked.filePaths[0]) return null;
      directory = picked.filePaths[0];
    }
    directory = validateCloneDirectory(directory);
    store.set('gitCloneDirectory', directory);
    return directory;
  });
  handle('halo:git-repository-clone', async input => {
    const parent = validateCloneDirectory(input?.parent ?? defaultCloneDirectory());
    const result = await gitRepositories.clone({ ...input, parent });
    store.set('gitCloneDirectory', parent);
    return result;
  });

  const repositoryMutation = async (input, action) => {
    const state = await gitRepositories.status(input);
    if (state.localPath && bridge.isProjectBusy(state.localPath)) throw Error('该项目的任务正在执行，请等待结束后再操作仓库');
    return action(input);
  };
  handle('halo:git-repository-update', input => {
    const target = { account: input?.account, fullName: input?.fullName };
    return repositoryMutation(target, value => gitRepositories.update(value));
  });
  handle('halo:git-repository-upload', input => repositoryMutation(input, value => gitRepositories.upload(value)));
  handle('halo:git-commit-message', input => {
    const target = { account: input?.account, fullName: input?.fullName, files: input?.files };
    const runtime = bridge.modelRuntime, model = bridge.session?.model;
    return repositoryMutation(target, async value => generateGitCommitMessage({ runtime, model, context: await gitRepositories.commitContext(value) }));
  });
  handle('halo:git-repository-create', input => gitRepositories.create(input));
  handle('halo:cloudflare-status', () => cloudflare.status());
  handle('halo:cloudflare-login', () => cloudflare.auth('login'));
  handle('halo:cloudflare-logout', () => cloudflare.auth('logout'));
  handle('halo:github-login', () => githubAuth.login());
  handle('halo:github-logout', async account => {
    const state = await githubAuth.logout(account);
    gitRepositories.invalidate(account);
    return state;
  });
  handle("halo:environment-install", () => {
    if (environmentRepair.busy) throw Error('请等待 AI 修复结束');
    return environment.start();
  });
  handle('halo:environment-repair-stop', () => environmentRepair.stop());
  handle('halo:environment-repair', () => environmentRepair.start());
}
