import fs from "node:fs";
import path from "node:path";
import { generateGitCommitMessage } from "../git-commit-message.mjs";
import { PiBridge, HaloStore } from "../pi-bridge.mjs";

export function registerGitAndEnvIpc({
  handle, app, dialog, shell, getMainWin, store, bridge,
  environment, githubAuth, gitRepositories, cloudflare, emit, seal, unseal, repairState,
}) {
  handle("halo:environment-status", () => environment.status());
  handle('halo:github-status', () => githubAuth.status());
  handle('halo:github-select', account => githubAuth.select(account));
  handle('halo:git-repositories', input => gitRepositories.list(input));
  handle('halo:git-local-repositories', input => gitRepositories.local(input));
  handle('halo:git-local-statuses', input => gitRepositories.localStatuses(input));
  handle('halo:git-repository-rename-local', input => gitRepositories.renameLocal(input));
  handle('halo:git-repository-remove-local', input => gitRepositories.removeLocal(input));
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
  handle('halo:git-repository-status', async input => ({ ...await gitRepositories.status(input), cloneDirectory: defaultCloneDirectory() }));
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
    if (repairState.busy) throw Error('请等待 AI 修复结束');
    return environment.start();
  });
  handle('halo:environment-repair-stop', () => {
    repairState.cancelled = true;
    return repairState.bridge?.abort();
  });
  handle("halo:environment-repair", async () => {
    if (repairState.busy) throw Error('AI 修复正在进行中');
    repairState.busy = true;
    repairState.cancelled = false;
    try {
      const prompt = await environment.repairPrompt();
      if (repairState.cancelled) throw Error('已停止 AI 修复');
      if (!prompt) return { ...environment.snapshot(), repairSkipped: true };
      const key = store.data.defaultModel || store.data.modelKey;
      if (!key) throw Error('请先配置默认大模型');
      const dir = path.join(app.getPath('userData'), 'environment-repair');
      fs.mkdirSync(dir, { recursive: true });
      const repairStore = new HaloStore(path.join(dir, 'settings.json'));
      repairStore.set('projects', []);
      repairStore.set('defaultModel', key);
      const repair = new PiBridge(repairStore, { seal, unseal }, { sessionDir: path.join(dir, 'sessions') });
      repairState.bridge = repair;
      repair.onEvent((channel, payload) => {
        if (channel === 'pi:event') emit('halo:environment-repair-progress', payload.event);
      });
      try {
        await repair.start(dir);
        const [provider, ...model] = key.split('/');
        await repair.setModel(provider, model.join('/'));
        repair.setThinkingLevel('minimal');
        if (repairState.cancelled) throw Error('已停止 AI 修复');
        await repair.prompt(prompt);
        return await environment.status();
      } finally {
        await repair.dispose();
        repairState.bridge = null;
      }
    } finally {
      repairState.busy = false;
    }
  });
}
