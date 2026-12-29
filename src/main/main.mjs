import { registerGitAndEnvIpc } from './ipc/git-and-env.mjs';
import { registerMediaAndProxyIpc, registerWorkspaceIpc } from './ipc/media-and-workspace.mjs';
import { registerPackageIpc } from './ipc/packages.mjs';
import { shouldRefreshTree } from './tree-watch.mjs';
import { affectsSearch, createWorkspaceSearch } from './workspace-engine.mjs';
import { createSessionEngine } from './session-engine.mjs';
import { isTrustedUIURL } from "./trusted-ui-url.mjs";
import { rendererEvent } from './renderer-event.mjs';
import { createAppUpdates } from './app-updates.mjs';
import { terminalUpdateTasks } from './update-terminal-tasks.mjs';
import { createReleaseHistory } from './release-history.mjs';
import { createThemeImages } from './theme-images.mjs';
import { createReleaseHistoryFetch } from './release-history-fetch.mjs';
import { createStartupLifecycle } from './startup-lifecycle.mjs';
import { restoreWindowState } from './window-state.mjs';
import { checkIpcRequest, checkIpcReply } from '../shared/ipc-contracts.mjs';
import { inspectPreview } from "./preview-inspection.mjs";
import { createPreviewControl } from './preview-control.mjs';
import { createDesktopControl } from './desktop/desktop-control.mjs';
import { createCompletionNotifications } from './completion-notifications.mjs';
import { windowsAppUserModelId } from './app-identity.mjs';
/**
 * Pi Halo — Electron main process
 * splash (launch animation) -> main window (three-panel celestial console)
 */

import { app, BrowserWindow, Notification, screen, session, ipcMain, dialog, shell, protocol, safeStorage, clipboard, nativeImage, nativeTheme, ClipboardItem } from "electron";
import path from "node:path";
import fs from "node:fs";
import { X509Certificate } from "node:crypto";
import { ServerManager, parseListeningPorts } from "./servers.mjs";
import { TerminalPool } from "./terminal/terminal-pool.mjs";
import { TerminalMemory } from './terminal/terminal-memory.mjs';
import { isInsideWorkspace } from "./workspace-path.mjs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PiBridge, HaloStore, scanAgents } from "./pi-bridge.mjs";
import { waitForPiShutdown } from './pi-runtime.mjs';
import { GlobalProxy } from './global-proxy.mjs';
import { WindowsSystemProxy } from './windows-system-proxy.mjs';
import { StoreProxy } from './store-proxy.mjs';
import { EnvironmentManager } from "./environment/environment-manager.mjs";
import { EnvironmentRepair } from "./environment/environment-repair.mjs";
import { GitHubAuth } from './github-auth.mjs';
import { GitRepositories } from './git-repositories.mjs';
import { CloudflareService } from './cloudflare.mjs';
import os from "node:os";
import { VideoSettings } from "./video/video-settings.mjs";
import { VideoPricing } from "./video/video-pricing.mjs";
import { VideoGeneration } from "./video/video-generation.mjs";
import { VideoConfirmations } from "./video/video-confirmations.mjs";
import { videoResponse } from "./video/video-preview.mjs";
import { VideoHistory } from "./video/video-history.mjs";
import { createLiveSession } from './live/live-session.mjs';
import { createLiveCaptionWindow } from './live/live-caption-window.mjs';
import { createLiveSocket } from './live/live-socket.mjs';
import { previewLiveVoice } from './live/live-speech.mjs';
import { createLiveSettings } from './live/live-settings.mjs';
import { installSenseVoice, senseVoiceReady } from './live/live-sensevoice.mjs';
import { synthesisProvider } from '../shared/live-voices.mjs';


const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(HERE, "..", "..");
const PRELOAD = path.join(DIST, "src", "preload", "preload.cjs");
const ICON = path.join(DIST, "assets", "icon-rounded.png");

/* 统一限额/常量（调参只改这里） */
const LIMITS = {
  FILE_READ: 512 * 1024, // 单文件读取上限
  PREVIEW: 8 * 1024 * 1024,  // 预览协议单文件上限
  IMAGE_PICK: 25 * 1024 * 1024, // 附加图片单张上限
  EARLY_EVENTS: 500,     // 主窗口就绪前的事件缓冲
  TREE_WATCH_DEBOUNCE: 600, // 文件树 watcher 防抖
  PKG_TIMEOUT: 180000,   // pi CLI 子进程超时
};

/* 路径归一化：Windows 反斜杠 → 正斜杠、去尾斜杠、小写（仅用于比较） */
const normP = (p) => String(p || "").replace(/\\/g, "/").replace(/\/$/, "").toLowerCase();

/* 凭据保管库加密（Windows DPAPI / macOS Keychain，不可用时拒绝写入新凭据） */
const seal = (s) => {
  try {
    if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') return null;
    if (safeStorage?.isEncryptionAvailable?.()) return safeStorage.encryptString(s).toString("base64");
  } catch {}
  return null;
};
const unseal = (s) => {
  try {
    if (safeStorage?.isEncryptionAvailable?.()) return safeStorage.decryptString(Buffer.from(s, "base64"));
  } catch {}
  return null;
};

/* 预览注入脚本（独立文件，便于 lint / 语法检查） */
const readInject = (name) => fs.readFileSync(path.join(HERE, "inject", name), "utf8");
const TOUCH_ON = readInject("touch-on.js");
const TOUCH_OFF = readInject("touch-off.js");
const SCROLL_STYLE = readInject("scroll-style.js");
const PREVIEW_MOTION = readInject('preview-motion.js');

/* pi SDK 会随会话运行时/扩展环境注册一组关闭钩子（SIGINT/SIGTERM/beforeExit），
 * 重建几次后数量超过 Node 默认上限 10，触发“内存泄漏”误报。
 * 这些钩子是 SDK 的正常清理逻辑，并非泄漏 —— 这里取消上限以消除噪音。 */
process.setMaxListeners?.(0);

// privileged scheme so the Preview pane can load workspace files in an iframe
protocol.registerSchemesAsPrivileged([
  { scheme: 'halo-theme', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: "halo-preview", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

const testBuild = JSON.parse(fs.readFileSync(path.join(DIST, "package.json"), "utf8")).haloTestBuild === true;
app.setName(testBuild ? "Pi Halo Test" : "Pi Halo");
// npm start uses a renamed Electron executable for the Windows taskbar icon.
// Electron can report isPackaged=true even while running its default app loader.
const isPackaged = app.isPackaged && !process.defaultApp;
const windowsAppId = windowsAppUserModelId({ platform: process.platform, isPackaged, testBuild });
if (windowsAppId) app.setAppUserModelId(windowsAppId);
if (testBuild && !app.commandLine.hasSwitch("user-data-dir")) {
  app.setPath("userData", path.join(app.getPath("appData"), "Pi Halo Test"));
}

let splashWin = null;
let mainWin = null;
let restoreMainMaximized = false;
let quitting = false;
let updateClosing = false;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  // 已有实例在跑：干净退出（exit 0），避免 npm start 报 “exited with code 127”；
  // first 实例会收到 second-instance 事件并聚焦已有窗口
  app.exit(0);
} else {
  bootstrap();
}

function bootstrap() {
  const store = new HaloStore(path.join(app.getPath("userData"), "halo-settings.json"));
  const historyRequests = createReleaseHistoryFetch({ app, session });
  const globalProxy = new GlobalProxy(store, { system:new WindowsSystemProxy() });
  const storeProxy = new StoreProxy();
  app.on('session-created', created => {
    if (historyRequests.ownsSession(created)) return;
    void globalProxy.addSession(created).catch(error => console.error('[proxy] session configuration failed', error.message));
  });
  const bridge = new PiBridge(store, { seal, unseal }, { sessionEngine: createSessionEngine({ adaptive: true }) });
  const videoSettings = new VideoSettings(path.join(os.homedir(), '.pi', 'agent', 'halo-video.json'), { seal, unseal });
  const videoPricing = new VideoPricing();
  const video = new VideoGeneration(videoSettings, path.join(os.homedir(), '.pi', 'agent', 'halo-video-jobs.json'), { pricing: videoPricing });
  const videoHistory = new VideoHistory(() => video.jobs(), { fetchImpl: video.fetch });
  const videoConfirmations = new VideoConfirmations();
  app.once('before-quit', () => videoConfirmations.dispose());
  video.confirmGeneration = async (request, signal, publish) => {
    if (signal?.aborted || !mainWin || mainWin.isDestroyed()) return false;
    return videoConfirmations.ask(request, signal, publish);
  };
  bridge.video = video;
  const servers = new ServerManager(store, seal, unseal);
  bridge.servers = servers;
  app.on("certificate-error", (event, contents, url, _error, certificate, callback) => {
    const normalize = value => String(value || "").replace(/:/g, "").toLowerCase();
    const trusted = contents.getType() === "webview" && [...servers.previews.values()].some(preview => {
      try { return preview.fingerprint && new URL(preview.url).origin === new URL(url).origin && normalize(preview.fingerprint) === normalize(new X509Certificate(certificate.data).fingerprint256); } catch { return false; }
    });
    if (trusted) { event.preventDefault(); callback(true); } else callback(false);
  });
  app.once("before-quit", () => servers.dispose());

  /* A created window is not yet a listening renderer. Retain startup errors as well as events. */
  const pendingEvents = [];
  let rendererReady = false;
  let pendingState = null;
  const emit = (channel, payload) => {
    if (rendererReady && mainWin && !mainWin.isDestroyed()) { mainWin.webContents.send(channel, payload); return; }
    if (channel === 'halo:state') pendingState = payload;
    if (channel === "pi:event" || channel === 'halo:error') {
      pendingEvents.push({ channel, payload });
      if (pendingEvents.length > LIMITS.EARLY_EVENTS) pendingEvents.shift();
    }
  };
  const flushPendingEvents = () => {
    if (!rendererReady || !mainWin || mainWin.isDestroyed()) return;
    if (pendingState) { mainWin.webContents.send('halo:state', pendingState); pendingState = null; }
    while (pendingEvents.length) {
      const { channel, payload } = pendingEvents.shift();
      mainWin?.webContents.send(channel, payload);
    }
  };
  const completionNotifications = createCompletionNotifications({ Notification, enabled: () => !quitting && !updateClosing,
    focusWindow: () => {
      if (!mainWin || mainWin.isDestroyed()) return;
      if (mainWin.isMinimized()) mainWin.restore();
      mainWin.show();
      mainWin.focus();
    } });

  let switchingDesktop = false;
  const desktop = createDesktopControl({
    onEscape: id => {
      if (id === bridge.session?.sessionId) void bridge.abort().catch(() => {});
    },
    getSessionId: () => !quitting && !switchingDesktop && rendererReady && mainWin && !mainWin.isDestroyed()
      ? bridge.session?.sessionId : null,
  });
  bridge.controlDesktop = desktop.control;
  app.once('before-quit', desktop.revoke);
  const liveSettings = createLiveSettings({ file: path.join(app.getPath('userData'), 'halo-live.json'), safeStorage });
  const modelDir = path.join(app.getPath('userData'), 'models', 'sensevoice-small-int8-2024-07-17');
  let liveCaptions;
  const live = createLiveSession({
    bridge, settings: liveSettings, modelDir, createSocket: createLiveSocket, revokeDesktop: desktop.revoke,
    adjustCaptions: command => liveCaptions?.adjust(command) ?? false,
    captionsVisible: () => liveCaptions?.visible() ?? false,
    notify(event) {
      if (event.type === 'closed') liveCaptions?.clear();
      emit('halo:live-event', event);
    },
  });
  let voicePreview;
  function cancelVoicePreview() {
    voicePreview?.abort();
    voicePreview = undefined;
  }
  function closeVoice() {
    cancelVoicePreview();
    live.stop();
  }
  app.once('before-quit', closeVoice);
  bridge.onEvent((channel, payload) => {
    live.observe(channel, payload);
    desktop.observe(channel, payload);
    completionNotifications.observe(channel, payload);
    if (channel === 'pi:event') {
      const event = rendererEvent(payload, bridge.session?.sessionId);
      if (event) emit(channel, event);
    } else emit(channel, payload);
  });
  const environment = new EnvironmentManager({
    // GlobalProxy configures Undici. Read fetch per request so proxy changes apply
    // and the downloader can inspect GitHub's 302 Location before following it.
    fetcher: (url, init) => globalThis.fetch(url, init),
    onChange: state => emit('halo:environment-progress', state),
  });
  const environmentRepair = new EnvironmentRepair({ environment, bridge, store });
  app.once('before-quit', () => environmentRepair.stop());
  const githubAuth = new GitHubAuth({ store });
  const gitRepositories = new GitRepositories({ auth: githubAuth, store, fetchImpl: (url, init) => fetch(url, init) });
  const cloudflareDir = path.join(app.getPath('userData'), 'cloudflare');
  fs.mkdirSync(cloudflareDir, { recursive: true });
  const cloudflare = new CloudflareService({ cwd: cloudflareDir });
  bridge.cloudflare = cloudflare;

  /* ---------------- splash ---------------- */
  let startupWatchdog;
  let startupFailureShowing = false;
  let coreStartPromise;
  let previewMotionPaused = false;
  let previewMotionWork = Promise.resolve();
  function syncPreviewMotion(settle = false) {
    previewMotionWork = previewMotionWork.catch(() => {}).then(async () => {
      if (!mainWin || mainWin.isDestroyed()) return;
      const frames = mainWin.webContents.mainFrame.frames.filter(frame => frame.url.startsWith('halo-preview://local/'));
      const guests = [...previewGuests].filter(guest => !guest.isDestroyed());
      const script = `(${PREVIEW_MOTION})(${previewMotionPaused}, ${settle === true})`;
      await Promise.allSettled([...frames, ...guests].map(target => {
        let timer;
        return Promise.race([
          Promise.resolve().then(() => target.executeJavaScript(script)),
          new Promise(resolve => { timer = setTimeout(resolve, 450); }),
        ]).finally(() => clearTimeout(timer));
      }));
    });
    return previewMotionWork;
  }
  const startup = createStartupLifecycle({
    onChange: state => {
      if (process.env.HALO_STARTUP_TRACE === '1') console.log('[halo:startup]', JSON.stringify({
        timings: state.timings, steps: state.steps.map(({ id, status }) => ({ id, status })), elapsedMs: state.elapsedMs,
      }));
      if (splashWin && !splashWin.isDestroyed()) splashWin.webContents.send('halo:startup-progress', state);
      emit('halo:startup-progress', state);
    },
    onInterfaceReady: () => {
      clearTimeout(startupWatchdog);
    },
    reveal: () => {
      if (quitting || !mainWin || mainWin.isDestroyed()) return;
      clearTimeout(startupWatchdog);
      if (restoreMainMaximized) { mainWin.maximize(); restoreMainMaximized = false; }
      mainWin.show();
      emit('halo:winstate', { maximized: mainWin.isMaximized() });
      mainWin.webContents.setBackgroundThrottling(true);
      mainWin.focus();
      if (splashWin && !splashWin.isDestroyed()) splashWin.close();
      splashWin = null;
      emit('halo:window-shown', {});
      flushPendingEvents();
    },
  });
  function startCore() {
    if (coreStartPromise) return coreStartPromise;
    if (bridge.publicState().ready) return Promise.resolve(bridge.publicState());
    startup.begin('core', '正在加载本地模型配置、扩展和上次会话');
    const startCwd = store.data.cwd || path.join(app.getPath('home'), 'Desktop');
    coreStartPromise = bridge.start(startCwd).then(state => {
      startup.complete('core');
      startup.begin('workspace', '正在恢复聊天记录、项目和文件列表');
      return state;
    }).catch(error => {
      console.error('[halo] bridge start failed:', error);
      startup.fail('core', error);
      emit('halo:error', { message: String(error?.message || error) });
      throw error;
    }).finally(() => { coreStartPromise = null; });
    return coreStartPromise;
  }
  async function showStartupFailure(error) {
    if (startupFailureShowing || quitting) return;
    startupFailureShowing = true;
    clearTimeout(startupWatchdog);
    startup.fail('interface', error);
    const owner = splashWin && !splashWin.isDestroyed() ? splashWin : mainWin;
    /** @type {Electron.MessageBoxOptions} */
    const options = { type: 'error', title: 'Pi Halo 启动未完成', message: '主界面未能正常加载',
      detail: `${String(error?.message || error)}\n\n可以重试启动。项目、聊天记录和账户配置会保留。`,
      buttons: ['重试启动', '退出'], defaultId: 0, cancelId: 1, noLink: true };
    const { response } = owner && !owner.isDestroyed() ? await dialog.showMessageBox(owner, options) : await dialog.showMessageBox(options);
    if (quitting) return;
    if (response === 0) app.relaunch();
    app.quit();
  }
  function beginShutdown() {
    if (!quitting) {
      quitting = true;
      disarmTreeWatcher();
      void waitForPiShutdown(app, bridge.dispose());
    }
    startup.dispose();
    clearTimeout(startupWatchdog);
  }
  app.once('before-quit', beginShutdown);

  function createSplash() {
    splashWin = new BrowserWindow({
      width: 520,
      height: 360,
      icon: ICON,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      backgroundColor: "#00000000",
      webPreferences: {
        preload: PRELOAD,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    const window = splashWin;
    window.on('close', () => {
      if (!quitting && startup.snapshot().timings.windowShown === undefined) app.quit();
    });
    window.once("ready-to-show", () => {
      if (quitting || window.isDestroyed() || mainWin?.isVisible()) return;
      window.center();
      window.show();
      window.focus();
    });
    window.loadFile(path.join(DIST, "src", "renderer", "splash.html")).catch(error => {
      console.error('[halo] splash load failed:', error);
      // The decorative launch card must not prevent the main window from opening.
      if (!window.isDestroyed()) window.destroy();
      if (splashWin === window) splashWin = null;
    });
  }

  /* ---------------- main window ---------------- */

  function createMainWindow() {
    const windowState = restoreWindowState(store.data.windowState, screen.getAllDisplays(), screen.getPrimaryDisplay());
    restoreMainMaximized = windowState.maximized;
    let wasMaximized = windowState.maximized;
    mainWin = new BrowserWindow({
      ...windowState.bounds,
      minWidth: windowState.minWidth,
      minHeight: windowState.minHeight,
      icon: ICON,
      frame: false,
      show: false,
      backgroundColor: "#202020",
      titleBarStyle: "hidden",
      webPreferences: {
        preload: PRELOAD,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        // Allow the hidden workspace to finish painting before the handoff.
        backgroundThrottling: false,
        webviewTag: true,
      },
    });

    liveCaptions = createLiveCaptionWindow({ BrowserWindow, screen, mainWindow: mainWin, store, nativeTheme, icon: ICON,
      appId: process.platform === 'win32' ? (windowsAppId || 'com.pihalo.dev') + '.captions' : undefined });
    const mainUIURL = pathToFileURL(path.join(DIST, 'src', 'renderer', 'index.html')).href;
    const trustedMediaFrame = (contents, details) => contents === mainWin?.webContents && details?.isMainFrame === true
      && isTrustedUIURL(details.requestingUrl, mainUIURL) && isTrustedUIURL(contents.getURL(), mainUIURL);
    mainWin.webContents.session.setPermissionCheckHandler((contents, permission, _origin, details) =>
      trustedMediaFrame(contents, details) && (permission !== 'media' || details.mediaType === 'audio'));
    mainWin.webContents.session.setPermissionRequestHandler((contents, permission, callback, details) => callback(
      trustedMediaFrame(contents, details) && (permission !== 'media' || ('mediaTypes' in details && Array.isArray(details.mediaTypes) && details.mediaTypes.length > 0 && details.mediaTypes.every(type => type === 'audio')))));

    mainWin.webContents.on("will-attach-webview", (event, preferences, params) => {
      // Isolate public websites from the app and from SSH preview sessions.
      let website = false;
      try { const url = new URL(params.src); website = params.partition === 'persist:website-preview' && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password; } catch {}
      if (!website && ![...servers.previews.values()].some(p => p.url === params.src)) { event.preventDefault(); return; }
      delete preferences.preload;
      if ('preloadURL' in preferences) delete preferences.preloadURL;
      if (website) preferences.preload = path.join(DIST, 'src', 'preload', 'website-preview.cjs');
      preferences.nodeIntegrationInSubFrames = false; preferences.nodeIntegrationInWorker = false;
      preferences.webviewTag = false;
      preferences.nodeIntegration = false; preferences.contextIsolation = true;
      preferences.sandbox = true; preferences.webSecurity = true;
    });
    mainWin.webContents.on("did-attach-webview", (_event, guest) => {
      previewGuests.add(guest);
      // Manual mode reports a zoom factor without applying it to the page.
      if (guest.session === session.fromPartition('persist:website-preview')) guest.setZoomMode('isolated');
      guest.on('zoom-changed', (_event, direction) => {
        if (guest.session === session.fromPartition('persist:website-preview') && mainWin && !mainWin.isDestroyed()) {
          mainWin.webContents.send('halo:website-zoom', {guestId:guest.id, direction});
        }
      });
      guest.once("destroyed", () => previewGuests.delete(guest));
      guest.setWindowOpenHandler(({url}) => {
        if (/^https?:\/\//.test(url)) void guest.loadURL(url).catch(() => {});
        return { action: "deny" };
      });
      guest.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
      guest.on("will-navigate", (event, url) => { if (!/^https?:\/\//.test(url)) event.preventDefault(); });
      guest.on("dom-ready", () => {
        guest.executeJavaScript(SCROLL_STYLE).catch(() => {});
        guest.executeJavaScript(previewTouch ? TOUCH_ON : TOUCH_OFF).catch(() => {});
        if (previewMotionPaused) void syncPreviewMotion();
      });
    });
    mainWin.webContents.on('did-frame-finish-load', () => { if (previewMotionPaused) void syncPreviewMotion(); });
    mainWin.webContents.on('did-start-navigation', details => {
      if (details.isMainFrame && !details.isSameDocument) closeVoice();
    });
    mainWin.webContents.on("render-process-gone", (_event, details) => {
      rendererReady = false;
      closeVoice();
      desktop.revoke();
      terminals.dispose();
      if (!quitting) void showStartupFailure(`界面进程意外退出：${details.reason}`);
    });
    mainWin.once("ready-to-show", () => startup.painted());
    mainWin.loadFile(path.join(DIST, "src", "renderer", "index.html")).catch(error => {
      if (!quitting) void showStartupFailure(error);
    });
    mainWin.on("maximize", () => { wasMaximized = true; emit("halo:winstate", { maximized: true }); });
    mainWin.on("unmaximize", () => { wasMaximized = false; emit("halo:winstate", { maximized: false }); });
    mainWin.on("closed", () => {
      desktop.revoke();
      mainWin = null;
      if (splashWin && !splashWin.isDestroyed()) splashWin.close();
      splashWin = null;
    });
    mainWin.on("close", () => {
      closeVoice();
      desktop.revoke();
      store.set('windowState', { bounds: mainWin.getNormalBounds(), maximized: mainWin.isMinimized() ? wasMaximized : mainWin.isMaximized() }, { bestEffort: true });
      beginShutdown();
    });
    // open external links in browser（只放行 https，其余一律拒绝）
    mainWin.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url)) shell.openExternal(url);
      return { action: "deny" };
    });
  }

  /* ---------------- IPC ---------------- */

  // 预览触摸模拟：平板/手机模式隐藏滚动条 + 按住拖动滚动 + 松手惯性 + 拖动后抑制误点击
  let previewTouch = false;
  const previewGuests = new Set();
  bridge.controlPreview = createPreviewControl({getWindow:()=>mainWin, getGuests:()=>previewGuests, getSessionId:()=>bridge.session?.sessionId});
  bridge.inspectPreview = options => inspectPreview({...options, guests:previewGuests, previews:servers.previews.values()});
  /* 预览触摸模拟 / 滚动条美化脚本：独立文件注入（src/main/inject/），
   * 平板/手机模式隐藏滚动条 + 按住拖动滚动 + 松手惯性 + 拖动后抑制误点击 */
  const applyPreviewTouch = (attempt = 0) => {
    const frames = (() => {
      try { return mainWin?.webContents.mainFrame.frames || []; } catch { return []; }
    })();
    const hits = [...frames.filter((f) => String(f.url).startsWith("halo-preview://")), ...[...previewGuests].filter(g => !g.isDestroyed())];
    if (!hits.length) {
      // iframe 可能尚未挂载，重试几次；关闭开关时无需重试
      if (previewTouch && attempt < 6) setTimeout(() => applyPreviewTouch(attempt + 1), 250);
      return;
    }
    for (const f of hits) {
      Promise.resolve(f.executeJavaScript(SCROLL_STYLE)).catch(() => {});
      Promise.resolve(f.executeJavaScript(previewTouch ? TOUCH_ON : TOUCH_OFF)).catch(() => {});
    }
  };

  const trustedSender = (event, splash = false) => {
    const window = splash ? splashWin : mainWin;
    if (!window || window.isDestroyed()) return false;
    const contents = window.webContents;
    const expected = pathToFileURL(path.join(DIST, 'src', 'renderer', splash ? 'splash.html' : 'index.html')).href;
    return event.sender === contents && event.senderFrame === contents.mainFrame && isTrustedUIURL(event.senderFrame?.url, expected);
  };
  const handle = (channel, fn) => {
    ipcMain.handle(channel, async (e, ...args) => {
      try {
        const trusted = channel === 'halo:startup-state'
          ? trustedSender(e) || trustedSender(e, true)
          : trustedSender(e, channel === 'halo:splash-done');
        if (!trusted) throw Error('不可信的界面请求');
        if (updateClosing) throw Error('正在关闭应用并准备更新');
        checkIpcRequest(channel, args);
        const data = await fn(...args);
        checkIpcReply(channel, data);
        return { ok: true, data };
      } catch (err) {
        return { ok: false, error: String(err?.message || err) };
      }
    });
  };

  handle('halo:splash-done', () => startup.snapshot());
  handle('halo:startup-state', () => startup.snapshot());
  handle('halo:preview-motion', (paused, settle) => {
    previewMotionPaused = paused === true;
    return syncPreviewMotion(settle);
  });
  handle('halo:renderer-ready', () => {
    if (startupFailureShowing || quitting) return startup.snapshot();
    rendererReady = true;
    flushPendingEvents();
    startup.wired();
    return startup.snapshot();
  });
  handle('halo:renderer-failed', error => { void showStartupFailure(String(error || '界面初始化失败')); });
  handle('halo:startup-retry', async () => {
    const state = await startCore();
    startup.begin('workspace', '正在重新恢复聊天记录、项目和文件列表');
    return state;
  });
  handle('halo:workspace-ready', error => {
    if (error) startup.fail('workspace', String(error));
    else startup.complete('workspace');
    return startup.snapshot();
  });

  handle("halo:server-latencies", (force) => servers.latencies(force === true));
  handle("halo:server-latency", (id) => servers.latency(id, true));
  handle("halo:server-list", async () => ({ items: servers.list(), conversations: await bridge.serverConversations(), selected: bridge.serverTargets?.get(bridge.session?.sessionId) || null }));
  handle("halo:server-new-session", (id) => switchSession(async () => {
    if (!servers.list().some(s => s.id === id)) throw Error("服务器不存在");
    return bridge.newSession(id);
  }));
  handle("halo:server-preview", (id, item) => servers.preview(id, item));
  handle("halo:server-ports", async (id) => {
    const result = await servers.exec(id, "if command -v ss >/dev/null 2>&1; then ss -H -lntup; elif command -v netstat >/dev/null 2>&1; then netstat -lntup; else echo '服务器未安装 ss 或 netstat' >&2; exit 1; fi");
    if (result.code !== 0) throw Error(result.output || "读取端口失败");
    return { items: parseListeningPorts(result.output), updated: Date.now() };
  });
  const releaseHistory = createReleaseHistory({ fetchImpl:historyRequests.fetch, offline: process.env.PI_OFFLINE === '1' });
  const updates = createAppUpdates({app: { isPackaged, getVersion: () => app.getVersion() }, getWindow:() => mainWin,
    skippedVersion:store.data.skippedUpdateVersion,
    saveSkippedVersion:version => store.set('skippedUpdateVersion', version),
    loadHistory:() => releaseHistory(true),
    getTasks: async () => {
      const terminalTasks = await terminalUpdateTasks(terminals.sessions);
      return [
      ...bridge.updateTasks(),
      ...terminalTasks,
      ...(environmentRepair.busy ? [{kind:'environment',name:'AI 环境修复'}] :
          environment.job ? [{kind:'environment',name:'环境安装（需完成当前安装步骤）'}] : []),
      ];
    },
    confirmInstall: async tasks => {
      /** @type {Electron.MessageBoxOptions} */
      const options = {type:'question',title:'更新前仍有任务运行',message:'选择何时安装更新',
        detail:tasks.map(task => task.name).join('\n') + '\n\n等待期间可继续使用。常驻服务或终端命令需结束后才会更新；环境安装会先完成当前配置。',
        buttons:['立即中断并更新','任务完成后更新','取消'],defaultId:1,cancelId:2,noLink:true};
      const win = mainWin;
      const result = win && !win.isDestroyed() ? await dialog.showMessageBox(win,options) : await dialog.showMessageBox(options);
      return ['now','wait','cancel'][result.response] || 'cancel';
    },
    beforeInstall: async () => {
      updateClosing = true; quitting = true;
      closeVoice();
      const win = mainWin;
      if (win && !win.isDestroyed()) {
        store.set('windowState',{bounds:win.getNormalBounds(),maximized:win.isMaximized()}, { bestEffort: true });
        win.hide();
      }
      startup.dispose(); clearTimeout(startupWatchdog); disarmTreeWatcher();
      if (win && !win.isDestroyed()) win.destroy();
      if (splashWin && !splashWin.isDestroyed()) splashWin.destroy();
      const terminalCleanup = terminals.dispose();
      environmentRepair.stop();
      await Promise.all([terminalCleanup, bridge.stopForUpdate(), environmentRepair.job, environment.job]);
      await bridge.dispose();
    },
    onInstallError: error => {
      dialog.showErrorBox('更新未能开始', String(error?.message || error) + '\n将重新打开应用，下载的安装包会保留。');
      app.relaunch(); app.quit();
    },
    emit:state => emit('halo:app-update', state)});
  handle('halo:check-app-update', () => updates.check(true));
  handle('halo:app-update-state', () => updates.getState());
  handle('halo:release-history', force => releaseHistory(force === true));
  handle('halo:download-app-update', () => updates.download());
  handle('halo:install-app-update', version => updates.install(version));
  handle('halo:skip-app-update', version => updates.skip(version));
  handle('halo:cancel-app-update-install', () => updates.cancelInstall());
  app.once('before-quit', () => updates.dispose());
  function scheduleUpdateChecks() {
    if (!isPackaged || process.env.PI_OFFLINE === '1') return;
    const UPDATE_CHECK_INTERVAL_MS = 2 * 60 * 60 * 1000;
    const UPDATE_FOCUS_THROTTLE_MS = 30 * 60 * 1000;
    let lastAutoCheckAt = Date.now();
    const runScheduledCheck = () => {
      lastAutoCheckAt = Date.now();
      void updates.check();
    };
    // Let the restored workspace paint before loading the updater and starting
    // its network requests. Manual checks remain available immediately.
    const firstCheck = setTimeout(() => { if (updates.getState().status === 'idle') runScheduledCheck(); }, 2500);
    firstCheck.unref();
    const nextChecks = setInterval(runScheduledCheck, UPDATE_CHECK_INTERVAL_MS);
    nextChecks.unref();
    app.on('browser-window-focus', () => {
      if (Date.now() - lastAutoCheckAt >= UPDATE_FOCUS_THROTTLE_MS) runScheduledCheck();
    });
    app.once('before-quit', () => { clearTimeout(firstCheck); clearInterval(nextChecks); });
  }
  handle("halo:server-save", (input) => { if (input.id && bridge.isServerBusy(input.id)) throw Error("服务器任务正在运行，请结束后再编辑"); return servers.save(input); });
  handle("halo:server-select", (id) => switchSession(async () => {
    const session = bridge.session;
    if (!session) throw Error("请等待会话就绪");
    if (session.isStreaming) throw Error("请等待当前任务结束后切换服务器");
    if (id) {
      if (!servers.list().some(s => s.id === id)) throw Error("服务器不存在");
      await servers.connect(id);
    }
    if (session !== bridge.session || session.isStreaming) throw Error("会话状态已变化，请重新选择服务器");
    return bridge.selectServer(id);
  }));
  handle("halo:server-disconnect", (id) => {
    if (!servers.list().some(s => s.id === id)) throw Error("服务器不存在");
    if (bridge.isServerBusy(id)) throw Error("服务器任务正在运行，请结束后再断开连接");
    servers.disconnect(id);
    return { items: servers.list(), selected: bridge.serverTargets?.get(bridge.session?.sessionId) || null };
  });
  handle("halo:server-reorder", (ids) => servers.reorder(ids));
  handle("halo:server-remove", (id) => switchSession(() => bridge.removeServer(id)));
  registerMediaAndProxyIpc({
    handle, session,
    videoSettings, videoConfirmations, video, videoHistory, videoPricing,
    globalProxy, storeProxy,
  });
  handle("halo:get-state", () => bridge.publicState());
  let installingVoice;
  const installController = new AbortController();
  app.once('before-quit', () => installController.abort());
  handle('halo:live-sensevoice-install', async () => {
    if (!rendererReady || quitting) throw Error('请等待界面就绪');
    if (!installingVoice) {
      installingVoice = installSenseVoice({ modelDir, signal: installController.signal,
        onProgress({ received, total }) {
          if (!quitting) emit('halo:live-event', { type: 'sensevoice-progress', callId: '', percent: Math.floor(received * 100 / total) });
        } })
        .then(() => senseVoiceReady(modelDir)).finally(() => { installingVoice = undefined; });
    }
    return installingVoice;
  });
  handle('halo:live-settings', async () => ({ ...await liveSettings.get(), senseVoiceReady: senseVoiceReady(modelDir) }));
  handle('halo:live-settings-save', async input => {
    const saved = await liveSettings.save(input);
    cancelVoicePreview();
    const changed = input.provider ?? 'bailian';
    if (changed === synthesisProvider(saved.preferences) || (changed === 'bailian' && saved.preferences.asr !== 'sensevoice')) {
      live.stop(undefined, '语音配置已更改，请重新连接');
    }
    return { ...saved, senseVoiceReady: senseVoiceReady(modelDir) };
  });
  handle('halo:live-preferences-save', input => live.savePreferences(input));
  handle('halo:live-preview-stop', cancelVoicePreview);
  handle('halo:live-preview', async preferences => {
    if (!rendererReady || quitting) throw Error('请等待界面就绪');
    if (!preferences.volume) throw Error('请先调高音量');
    cancelVoicePreview();
    const controller = voicePreview = new AbortController();
    try {
      const credentials = await liveSettings.credentials(synthesisProvider(preferences));
      controller.signal.throwIfAborted();
      return await previewLiveVoice({ credentials, preferences, signal: controller.signal });
    } finally {
      if (voicePreview === controller) voicePreview = undefined;
    }
  });
  handle('halo:live-start', request => {
    if (!rendererReady || switchingDesktop || quitting) throw Error('请等待对话就绪');
    return live.start(request);
  });
  handle('halo:live-choice', input => {
    if (!rendererReady || switchingDesktop || quitting) return false;
    return live.choose(input);
  });
  handle('halo:live-stop', callId => live.stop(callId));
  ipcMain.on('halo:live-interrupt', (event, callId) => {
    if (rendererReady && !quitting && trustedSender(event)) live.interrupt(callId);
  });
  ipcMain.on('halo:live-captions', (event, callId, rows) => {
    if (rendererReady && !quitting && !switchingDesktop && trustedSender(event) && live.isActive(callId)) {
      liveCaptions.update(rows);
    }
  });
  ipcMain.on('halo:live-audio', (event, callId, bytes, muted = false) => {
    if (rendererReady && !quitting && !switchingDesktop && trustedSender(event) && typeof muted === 'boolean') {
      live.audio(callId, bytes, muted);
    }
  });
  handle("halo:init", (cwd) => bridge.start(cwd));
  handle("halo:prompt", (text, opts, sessionId) => bridge.prompt(text, opts, sessionId));
  handle("halo:next-prompt", request => bridge.nextPrompt(request));
  handle("halo:steer", (text, attachments, sessionId) => bridge.steer(text, attachments, sessionId));
  handle("halo:followUp", (text, attachments, sessionId) => bridge.followUp(text, attachments, sessionId));
  handle("halo:queue-promote", (request) => bridge.promoteQueued(request));
  handle("halo:queue-reorder", (request) => bridge.reorderQueued(request));
  handle("halo:subagent-control", request => bridge.subagentControl(request));
  handle("halo:queue-remove", (request) => bridge.removeQueued(request));
  handle("halo:queue-image", (request) => bridge.queueImage(request, nativeImage));
  handle("halo:abort", sessionId => {
    bridge.assertCurrentSession(sessionId);
    desktop.revoke();
    return bridge.abort();
  });
  handle("halo:compact", (instructions, sessionId) => bridge.compact(instructions, sessionId));
  handle("halo:list-models", () => bridge.listModels());
  handle("halo:refresh-models", (opts) => bridge.refreshModels(opts || {}));
  handle("halo:default-model-get", async () => store.data.defaultModel || "");
  handle("halo:default-model-set", async ({ key }) => {
    store.set("defaultModel", key || "");
    return true;
  });
  handle("halo:set-model", (provider, id) => bridge.setModel(provider, id));
  handle("halo:set-thinking", (level) => bridge.setThinkingLevel(level));
  handle("halo:list-sessions", () => bridge.listSessions());
  handle("halo:rename-session", (file, name) => bridge.renameSession(file, name));
  handle("halo:usage-summary", (args) => bridge.usageSummary(args?.days || 30));
  handle("halo:model-quota", (provider, force) => bridge.modelQuota(provider, force));

  // auth / login（与 pi CLI 共享 ~/.pi/agent/auth.json）
  handle("halo:auth-providers", () => bridge.authProviders());
  handle("halo:auth-login", (providerId, type) => bridge.authLogin(providerId, type));
  handle("halo:auth-respond", (value) => bridge.authPromptRespond(value));
  handle("halo:auth-cancel", () => bridge.authCancel());
  handle("halo:auth-logout", (providerId) => bridge.authLogout(providerId));
  // 多账户：保存当前身份 / 一键切换 / 删除 / 重命名
  handle("halo:auth-account-capture", (providerId, label) => bridge.authAccountCapture(providerId, label));
  handle("halo:auth-account-switch", (providerId, accountId) => bridge.authAccountSwitch(providerId, accountId));
  handle("halo:auth-account-remove", (providerId, accountId) => bridge.authAccountRemove(providerId, accountId));
  handle("halo:auth-account-rename", (providerId, accountId, label) => bridge.authAccountRename(providerId, accountId, label));
  handle("halo:auth-account-quotas", (providerId) => bridge.authAccountsQuota(providerId));
  handle("halo:ext-toggle", (extPath, enabled) => bridge.setExtensionEnabled(extPath, enabled));
  let sessionSwitchQueue = Promise.resolve();
  const switchSession = (action, { revokeDesktop = true } = {}) => {
    const result = sessionSwitchQueue.then(async () => {
      live.stop();
      if (revokeDesktop) { switchingDesktop = true; desktop.revoke(); }
      try {
        // Startup may still be warming the first runtime when the UI restores a project.
        if (bridge.startingPromise) await bridge.startingPromise;
        return await action();
      } finally {
        switchingDesktop = false;
      }
    });
    sessionSwitchQueue = result.catch(() => {});
    return result;
  };
  handle("halo:open-session", (file) => switchSession(() => bridge.openSession(file)));
  handle("halo:new-session", (cwd) => switchSession(() => bridge.newSession(null, { cwd })));
  handle("halo:delete-session", (file) => switchSession(() => bridge.deleteSession(file)));
  handle("halo:preview-touch", async ({ on }) => {
    previewTouch = !!on;
    applyPreviewTouch();
    return { on: previewTouch };
  });
  handle("halo:snapshot-messages", () => bridge.snapshotMessages());
  handle("halo:snapshot-view", recent => bridge.snapshotView(recent));
  handle("halo:history-page", ({ sessionId, before }) => bridge.historyPage(sessionId, before));
  handle("halo:history-index", ({ sessionId, before }) => bridge.historyIndex(sessionId, before));
  handle("halo:history-images", ({ sessionId, before }) => bridge.historyImages(sessionId, before));
  handle("halo:history-image", ({ sessionId, ref }) => bridge.historyImage(sessionId, ref));
  handle("halo:list-resources", () => bridge.listResources());

  /* ---------------- workspace & preview ---------------- */

  const isInsideProject = (p) => isInsideWorkspace(bridge.cwd || process.cwd(), p);

  /* 文件树 watcher：项目内文件变化（含外部编辑器修改）时通知渲染层刷新；
   * 失败（EPERM 等）时静默降级 —— 渲染层在工具写入后仍会主动刷新 */
  let treeWatcher = null, treeWatchTimer = null, watchedRoot;
  let structurePending = false, lastWatchFailure = 0, watchFailed = false;
  const workspaceSearch = createWorkspaceSearch();
  const listedDirectories = new Set();
  const armTreeWatcher = (dir, firstPage) => {
    try {
      const root = bridge.cwd || process.cwd();
      // Also watch hidden/generated entries when their parent was explicitly listed.
      if (firstPage && dir === path.resolve(root)) listedDirectories.clear();
      listedDirectories.add(path.relative(root, dir));
      if (treeWatcher && watchedRoot === root) return;
      disarmTreeWatcher();
      watchedRoot = root;
      const watcher = fs.watch(root, { recursive: true }, (event, fname) => {
        if (treeWatcher !== watcher) return;
        workspaceSearch.changed(event, fname);
        if (structurePending) return;
        if (!affectsSearch(event, fname) && fname && !shouldRefreshTree(fname)) {
          const parent = path.dirname(String(fname));
          if (!listedDirectories.has(parent === '.' ? '' : parent)) return;
        }
        const structural = event === 'rename' || !fname;
        clearTimeout(treeWatchTimer);
        // A stream of writes must not keep postponing a pending rename.
        structurePending = structural;
        treeWatchTimer = setTimeout(() => {
          structurePending = false;
          emit("halo:tree-changed", { structural });
        }, structural ? 160 : LIMITS.TREE_WATCH_DEBOUNCE);
      });
      treeWatcher = watcher;
      watcher.once('error', () => {
        if (treeWatcher !== watcher) return;
        treeWatcher = null;
        watchFailed = true;
        workspaceSearch.invalidate();
        watcher.close();
        // Refresh once to recover a lost notification and re-arm the watch.
        // Avoid an error/refresh loop on filesystems that reject watches.
        const now = Date.now();
        if (now - lastWatchFailure > 5000) emit("halo:tree-changed", { structural: true });
        lastWatchFailure = now;
      });
    } catch {
      treeWatcher = null;
      watchFailed = true;
    }
  };
  const disarmTreeWatcher = () => {
    workspaceSearch.dispose();
    watchFailed = false;
    clearTimeout(treeWatchTimer);
    treeWatchTimer = null;
    structurePending = false;
    try { treeWatcher?.close(); } catch {}
    treeWatcher = null;
  };

  let terminals;
  registerGitAndEnvIpc({
    handle, app, dialog, shell, getMainWin: () => mainWin, store, bridge,
    environment, environmentRepair, githubAuth, gitRepositories, cloudflare,
    switchSession, terminalSessions: () => terminals?.sessions.values() || [],
    pauseTreeWatcher: () => {
      const root = watchedRoot;
      disarmTreeWatcher();
      return () => { if (root && !treeWatcher) armTreeWatcher(path.resolve(root), false); };
    },
  });
  handle("halo:pick-project", async (currentPath) => {
    const res = await dialog.showOpenDialog(mainWin, {
      title: "选择项目目录",
      defaultPath: currentPath || store.data.cwd || undefined,
      properties: ["openDirectory"],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    // Selection itself must not restart the bridge. The renderer adds/switches
    // the selected project through the shared session queue below.
    return res.filePaths[0];
  });

  /* 静默切换项目（启动恢复工作区用，无对话框） */
  handle("halo:use-project", (dir) => switchSession(async () => {
    if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error("目录不存在");
    if (normP(dir) !== normP(bridge.cwd)) {
      await bridge.switchProject(dir);
    }
    return true;
  }));

  /* ---------------- 插件与技能（pi 包生态） ---------------- */
  registerPackageIpc({ handle, app, bridge, store, limits: LIMITS,
    reloadPackages: () => switchSession(() => bridge.reloadPackages(), { revokeDesktop: false }),
  });
  handle("halo:projects-list", async options => bridge.projectsList(options));
  handle("halo:project-switch", ({ cwd }) => switchSession(() => bridge.switchProject(cwd)));
  handle("halo:project-add", ({ dir }) => switchSession(() => bridge.addProject(dir)));
  handle("halo:project-remove", ({ cwd }) => switchSession(() => bridge.removeProject(cwd)));
  handle("halo:project-rename", ({ cwd, name }) => bridge.renameProject(cwd, name));
  handle("halo:project-reorder", ({ cwds }) => bridge.reorderProjects(cwds));
  handle("halo:agent-list", async () => scanAgents(bridge.cwd));
  handle("halo:agent-default-get", async () => store.data.defaultAgent || "");
  handle("halo:agent-default-set", async ({ name }) => {
    store.set("defaultAgent", name || "");
    return true;
  });

  handle('halo:dropped-file-info', async (filePath) => {
    if (typeof filePath !== 'string' || !filePath) return null;
    try { return { path: filePath, directory: (await fs.promises.stat(filePath)).isDirectory() }; }
    catch { return null; }
  });

  const pickAttachments = async (imagesOnly = false) => {
    const res = await dialog.showOpenDialog(mainWin, {
      title: imagesOnly ? "附加图片" : "添加文件或图片",
      filters: [ ...(imagesOnly ? [] : [{ name: "所有文件", extensions: ["*"] }]),
        { name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "gif"] } ],
      properties: ["openFile", "multiSelections"],
    });
    if (res.canceled) return { files: [], skipped: [] };
    const files = [], skipped = [];
    for (const p of res.filePaths) {
      try {
        const stat = await fs.promises.stat(p);
        if (!stat.isFile()) { skipped.push(path.basename(p)); continue; }
        const ext = path.extname(p).slice(1).toLowerCase();
        if (!["png", "jpg", "jpeg", "webp", "gif"].includes(ext)) {
          files.push({ kind: "file", name: path.basename(p), path: p, size: stat.size });
          continue;
        }
        if (stat.size > LIMITS.IMAGE_PICK) { skipped.push(path.basename(p)); continue; }
        const data = (await fs.promises.readFile(p)).toString("base64");
        const mediaType = ext === "jpg" ? "image/jpeg" : `image/${ext}`;
        files.push({ kind: "image", name: path.basename(p), mediaType, data });
      } catch { skipped.push(path.basename(p)); }
    }
    return { files, skipped };
  };
  handle("halo:pick-attachments", () => pickAttachments());

  // window controls
  handle('win:expand-preview', () => {
    const bounds = mainWin.getBounds();
    if (mainWin.getContentBounds().width >= 1120) return true;
    const area = screen.getDisplayMatching(bounds).workArea;
    const frameWidth = bounds.width - mainWin.getContentBounds().width;
    const width = Math.min(area.width, 1120 + frameWidth);
    if (mainWin.isMaximized()) mainWin.unmaximize();
    mainWin.setBounds({ ...bounds, width,
      x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)) });
    return mainWin.getContentBounds().width >= 1120;
  });
  ipcMain.on("win:minimize", (e) => { if (trustedSender(e)) mainWin?.minimize(); });
  ipcMain.on("win:maximize", (e) => { if (trustedSender(e)) { if (mainWin?.isMaximized()) mainWin.unmaximize(); else mainWin?.maximize(); } });
  ipcMain.on("win:close", (e) => { if (trustedSender(e)) mainWin?.close(); });

  /* ---------------- app lifecycle ---------------- */

  app.on("second-instance", () => {
    const window = mainWin?.isVisible() ? mainWin : splashWin;
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.focus();
    }
  });

  app.whenReady().then(async () => {
    // Windows safeStorage is unavailable before ready. Open the encrypted
    // terminal index here, before any renderer can request a session.
    const terminalMemory = new TerminalMemory(path.join(app.getPath('userData'), 'terminal-memory'), {
      seal,
      unseal,
    });
    terminals = new TerminalPool((ch, payload) => {
      if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send(ch, payload);
    }, terminalMemory);
    app.once("before-quit", () => terminals.dispose());
    registerWorkspaceIpc({
      searchWorkspace: (root, query, stale) => {
        if (watchFailed) armTreeWatcher(root, false);
        return workspaceSearch.search(root, query, stale, !!treeWatcher && root === path.resolve(watchedRoot));
      },
      handle, shell, clipboard, nativeImage, ClipboardItem,
      bridge, limits: LIMITS, normP, isInsideProject, armTreeWatcher, terminals, terminalMemory,
    });
    // Keep website cookies/local storage across restarts, separate from app and SSH sessions.
    await Promise.all([globalProxy.addSession(session.defaultSession), globalProxy.addSession(session.fromPartition('persist:website-preview'))]);
    protocol.handle('halo-theme', createThemeImages({
      manifest: JSON.parse(fs.readFileSync(path.join(DIST, 'assets/theme-images.json'), 'utf8')),
      cacheDir: path.join(app.getPath('userData'), 'theme-images'),
      fetcher: (url, options) => session.defaultSession.fetch(url, options),
    }));
    // preview protocol: serve workspace files to the Preview iframe safely
    const MIME = {
      ".html": "text/html", ".htm": "text/html", ".css": "text/css",
      ".js": "text/javascript", ".mjs": "text/javascript", ".cjs": "text/javascript",
      ".json": "application/json", ".xml": "application/xml", ".csv": "text/csv", ".tsv": "text/tab-separated-values",
      ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
      ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
      ".bmp": "image/bmp", ".ico": "image/x-icon", ".avif": "image/avif",
      ".md": "text/markdown", ".markdown": "text/markdown", ".txt": "text/plain",
      ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".m4v": "video/mp4", ".ogv": "video/ogg",
      ".pdf": "application/pdf",
      ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".aac": "audio/aac",
      ".ogg": "audio/ogg", ".opus": "audio/ogg", ".flac": "audio/flac",
      ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf",
    };
    protocol.handle("halo-preview", async (request) => {
      try {
        const u = new URL(request.url);
        if (u.hostname === 'video-history') return videoHistory.response(request);
        if (u.hostname !== 'local' || u.username || u.password || u.port) return new Response("not found", { status: 404 });
        let p = decodeURIComponent(u.pathname);
        if (process.platform === "win32") p = p.replace(/^\//, "");
        p = path.normalize(p);
        if (!isInsideProject(p)) return new Response("forbidden", { status: 403 });
        const st = await fs.promises.stat(p).catch(() => null);
        if (!st) return new Response("not found", { status: 404 });
        if (!st.isFile()) return new Response("not found", { status: 404 });
        if (/\.(mp4|webm|mov|m4v|ogv|mp3|wav|m4a|aac|ogg|opus|flac)$/i.test(p)) return videoResponse(request, p, st.size, MIME[path.extname(p).toLowerCase()]);
        if (st.size > LIMITS.PREVIEW) return new Response("too large", { status: 413 });
        const ext = path.extname(p).toLowerCase();
        const buf = await fs.promises.readFile(p);
        const mime = MIME[ext] || "application/octet-stream";
        // 文本类补 charset，避免无 meta 声明的文件乱码
        const ct = /^text\//.test(mime) || /(javascript|json|svg)/.test(mime) ? `${mime}; charset=utf-8` : mime;
        return new Response(buf, { headers: { "content-type": ct, "cache-control": "no-store" } });
      } catch {
        return new Response("not found", { status: 404 });
      }
    });

    createSplash();
    createMainWindow();
    mainWin.once('show', scheduleUpdateChecks);
    // Run offline SDK and session initialization alongside renderer startup.
    // State/errors are buffered until the renderer subscribes. The launch
    // window stays until paint, UI wiring and workspace restoration all finish.
    void startCore().catch(() => {});
    startupWatchdog = setTimeout(() => {
      if (!quitting) void showStartupFailure('界面初始化超过 15 秒，请重试。');
    }, 15000);
  }).catch(error => {
    console.error('[halo] startup failed:', error);
    void showStartupFailure(error);
  });

  app.on("window-all-closed", () => {
    if (!updateClosing) app.quit();
  });
}
