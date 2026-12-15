import fs from "node:fs";
import path from "node:path";
import { readEditableFile, saveEditableFile } from "../text-file-editor.mjs";
import { copyFileToClipboard } from "../copy-file.mjs";
import { importWorkspaceFiles } from "../workspace-import.mjs";
import { createArtifactFileInspector } from "../artifact-files.mjs";
import { previewDocument } from "../document-preview.mjs";
import { previewAttachment, attachmentFileMetadata } from "../attachment-preview.mjs";
import { readPreviewFile } from "../read-preview-file.mjs";
import { TREE_IGNORED as IGNORE } from "../tree-watch.mjs";

export function registerMediaAndProxyIpc({
  handle, dialog, session, getMainWin,
  videoSettings, videoConfirmations, video, videoHistory, videoPricing,
  digitalHuman, globalProxy, storeProxy,
}) {
  handle("halo:video-settings", () => videoSettings.publicState());
  handle("halo:video-confirm", input => videoConfirmations.respond(input));
  handle("halo:video-confirmations", () => videoConfirmations.list());
  handle("halo:video-balance", input => video.balance(input));
  handle("halo:video-history", () => video.consumptionHistory());
  handle("halo:video-history-playback", input => videoHistory.playback(input));
  handle('halo:digital-human-state', () => digitalHuman.state());
  handle('halo:digital-human-import', async kind => {
    if (!['photo', 'voice'].includes(kind)) throw Error('素材类型无效');
    const result = await dialog.showOpenDialog(getMainWin(), {
      title: kind === 'photo' ? '选择数字人照片' : '选择声音样本',
      properties: kind === 'photo' ? ['openFile', 'multiSelections'] : ['openFile'],
      filters: [{ name: kind === 'photo' ? '照片' : '录音', extensions: kind === 'photo' ? ['jpg', 'jpeg', 'png', 'webp'] : ['mp3', 'm4a', 'wav'] }],
    });
    if (result.canceled || !result.filePaths?.length) return null;
    if (kind === 'voice') return digitalHuman.importAsset(kind, result.filePaths[0]);
    const assets = [], errors = [];
    for (const file of result.filePaths.slice(0, 9)) {
      try { assets.push(await digitalHuman.importAsset(kind, file)); }
      catch (error) { errors.push(`${path.basename(file)}：${error.message}`); }
    }
    if (result.filePaths.length > 9) errors.push('每次最多导入 9 张照片');
    return { assets, errors };
  });
  handle('halo:digital-human-recording', input => digitalHuman.importRecording(input));
  handle('halo:digital-human-asset-update', input => digitalHuman.assetUpdate(input));
  handle('halo:digital-human-asset-delete', id => digitalHuman.assetDelete(id));
  handle('halo:digital-human-profile-save', input => digitalHuman.profileSave(input));
  handle('halo:digital-human-draft-save', input => digitalHuman.draftSave(input));
  handle("halo:video-save", input => videoSettings.save(input));
  handle("halo:video-test", input => video.test(input));
  handle("halo:video-estimate", input => videoPricing.estimate(input));
  handle("halo:video-model-prices", input => videoPricing.models(input));

  const connectivityPending = new Map();
  handle('halo:connectivity-test', async id => {
    if (!connectivityPending.has(id)) {
      const request = import('../connectivity.mjs').then(({ probeConnectivity }) =>
        probeConnectivity(id, (url, options) => session.defaultSession.fetch(url, options)));
      connectivityPending.set(id, request);
      request.finally(() => connectivityPending.delete(id)).catch(() => {});
    }
    return connectivityPending.get(id);
  });
  handle('halo:proxy-get', () => globalProxy.read());
  handle('halo:proxy-set', value => globalProxy.set(value));
  handle('halo:proxy-store-status', () => storeProxy.status());
  handle('halo:proxy-store-repair', () => storeProxy.repair());
}

export function registerWorkspaceIpc({
  handle, shell, clipboard, nativeImage, ClipboardItem,
  bridge, limits, normP, isInsideProject, armTreeWatcher, terminals, terminalMemory,
}) {
  handle("halo:import-files", async ({ root, target, sources }) => {
    const currentRoot = path.resolve(bridge.cwd || ".");
    if (path.resolve(root) !== currentRoot) throw Error("项目已切换，请重新拖入文件");
    if (!Array.isArray(sources) || sources.some(source => typeof source !== "string" || !source)) throw Error("无效的文件路径");
    return importWorkspaceFiles(currentRoot, target || currentRoot, sources);
  });

  handle("halo:read-tree", async () => {
    armTreeWatcher();
    const root = path.resolve(bridge.cwd || ".");
    let count = 0;
    const walk = async (dir, depth) => {
      if (depth > limits.TREE_DEPTH || count > limits.TREE_CAP) return [];
      let entries = [];
      try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return []; }
      entries.sort((a, b) => (a.isDirectory() === b.isDirectory())
        ? a.name.localeCompare(b.name)
        : (a.isDirectory() ? -1 : 1));
      const out = [];
      for (const e of entries) {
        if (count > limits.TREE_CAP) break;
        if (IGNORE.has(e.name) || e.name.startsWith(".")) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          count++;
          out.push({ name: e.name, path: full, dir: true, children: await walk(full, depth + 1) });
        } else {
          count++;
          let size = 0;
          try { size = (await fs.promises.stat(full)).size; } catch { /* Unreadable entry reports 0 bytes. */ }
          out.push({ name: e.name, path: full, dir: false, size });
        }
      }
      return out;
    };
    return { root, tree: await walk(root, 0), truncated: count > limits.TREE_CAP };
  });

  const VALID_NAME = /^[^\\/:*?"<>|]+$/;
  handle("halo:create-entry", async ({ parent, name, kind }) => {
    const root = path.resolve(bridge.cwd || ".");
    const rel = String(name || "").trim();
    if (!rel || rel === "." || rel === ".." || !VALID_NAME.test(rel)) throw new Error("名称非法（不能包含 \\/:*?\"<>|）");
    const base = parent ? path.resolve(parent) : root;
    if (!isInsideProject(base)) throw new Error("路径超出项目范围");
    const target = path.join(base, rel);
    if (fs.existsSync(target)) throw new Error(`已存在：${rel}`);
    if (kind === "dir") fs.mkdirSync(target);
    else fs.writeFileSync(target, "", { flag: "wx" });
    return { path: target };
  });

  handle("halo:delete-entry", async ({ target }) => {
    const root = path.resolve(bridge.cwd || ".");
    const abs = path.resolve(bridge.cwd || ".", String(target || ""));
    if (normP(abs) === normP(root)) throw new Error("不能删除项目根目录");
    if (!isInsideProject(abs)) throw new Error("路径超出项目范围");
    if (!fs.existsSync(abs)) throw new Error("目标不存在");
    await fs.promises.rm(abs, { recursive: true });
    return { deleted: abs };
  });

  handle('halo:attachment-preview', ({ file, page }) => previewAttachment(file, page, bridge.snapshotMessages()));
  handle('halo:attachment-files', files => attachmentFileMetadata(files, bridge.snapshotMessages()));

  handle("halo:document-preview", async ({ file, page }) => {
    const abs = path.resolve(bridge.cwd || ".", file);
    if (!isInsideProject(abs)) throw new Error("路径超出项目范围");
    return previewDocument(abs, page);
  });

  handle("halo:copy-file", async (file) => {
    if (typeof file !== 'string') throw Error('文件路径无效');
    const abs = path.resolve(bridge.cwd || '.', file);
    if (!isInsideProject(abs)) throw Error('路径超出项目范围');
    const stat = await fs.promises.stat(abs).catch(() => null);
    if (!stat?.isFile()) throw Error('文件已移动或删除');
    await copyFileToClipboard(abs);
    return true;
  });

  handle("halo:copy-image", async (file) => {
    if (typeof file !== 'string') throw Error('图片路径无效');
    const abs = path.resolve(bridge.cwd || '.', file);
    if (!isInsideProject(abs)) throw Error('路径超出项目范围');
    if (!/\.(png|jpe?g|webp|gif|bmp)$/i.test(abs)) throw Error('该格式暂不支持复制图片');
    const stat = await fs.promises.stat(abs).catch(() => null);
    if (!stat?.isFile()) throw Error('图片已移动或删除');
    if (stat.size > 32 * 1024 * 1024) throw Error('图片超过32 MB，无法复制');
    if (/\.gif$/i.test(abs)) {
      await copyFileToClipboard(abs);
      return true;
    }
    const image = nativeImage.createFromBuffer(await fs.promises.readFile(abs));
    if (image.isEmpty()) throw Error('图片无法解码');
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([image.toPNG()], { type: 'image/png' }) })]);
    return true;
  });

  const inspectArtifactFile = createArtifactFileInspector();
  handle("halo:artifact-files", async (files, options) => {
    if (!Array.isArray(files) || files.length > 100) throw Error('产物列表无效');
    const found = await Promise.all(files.map(async file => {
      if (typeof file !== 'string') return null;
      const abs = path.resolve(bridge.cwd || '.', file);
      if (!isInsideProject(abs)) return null;
      return inspectArtifactFile(file, abs, options);
    }));
    return found.filter(Boolean);
  });

  handle("halo:read-editable-file", p => readEditableFile(bridge.cwd || process.cwd(), p));
  handle("halo:save-editable-file", input => saveEditableFile(bridge.cwd || process.cwd(), input));

  handle("halo:read-file", async (p) => {
    const abs = path.resolve(bridge.cwd || ".", p);
    if (!isInsideProject(abs)) throw new Error("路径超出项目范围");
    return { ...await readPreviewFile(abs, limits.FILE_READ), path: abs };
  });

  handle("halo:open-path", async (p) => {
    const abs = path.resolve(bridge.cwd || ".", p);
    if (!isInsideProject(abs)) throw new Error("路径超出项目范围");
    const error = await shell.openPath(abs);
    if (error) throw new Error(error);
    return true;
  });

  handle("halo:open-external", async (url) => {
    const target = new URL(String(url));
    if (!['http:', 'https:'].includes(target.protocol)) throw new Error("仅允许 HTTP 或 HTTPS 链接");
    await shell.openExternal(target.href);
    return true;
  });

  handle("halo:pty-start", (opts = {}) => terminals.start({ ...opts, project: bridge.cwd || process.cwd(), cwd: bridge.cwd || process.cwd() }));
  handle('halo:pty-list', () => terminalMemory.list(bridge.cwd || process.cwd()));
  handle('halo:pty-view', data => terminalMemory.view(data));
  handle('halo:pty-command', data => terminalMemory.command(data));
  handle('halo:pty-history-status', () => terminalMemory.status());
  handle('halo:pty-history-recording', enabled => terminalMemory.setRecording(enabled));
  handle('halo:pty-history-clear', confirmed => terminalMemory.clearHistory(confirmed));
  handle("halo:pty-write", (data) => terminals.write(data));
  handle("halo:pty-resize", (data) => terminals.resize(data));
  handle("halo:pty-ack", (data) => terminals.ack(data));
  handle("halo:pty-kill", (id) => terminals.kill(id));
}
