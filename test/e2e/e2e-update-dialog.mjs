// node test/e2e/e2e-update-dialog.mjs [--packaged]
// Exercise the real HTML, CSS, renderer and sandboxed preload. Only the updater
// IPC is simulated. Never load the application main process or an installer.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const project = fileURLToPath(new URL('../../', import.meta.url));

async function launch() {
  const packaged = process.argv.includes('--packaged') || Boolean(process.env.HALO_PACKAGED_EXE);
  const executable = path.resolve(process.env.HALO_PACKAGED_EXE || path.join(project, 'dist/win-unpacked/Pi Halo.exe'));
  const resources = packaged ? path.join(path.dirname(executable), 'resources/app.asar') : project;
  if (packaged) await fs.access(resources);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'halo-update-dialog-'));
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(path|systemroot|windir|comspec|pathext|lang|display|xauthority|xdg_runtime_dir|wayland_display)$/i.test(key)));
    Object.assign(env, {
      HOME: root, USERPROFILE: root, TEMP: root, TMP: root, TMPDIR: root,
      APPDATA: path.join(root, 'roaming'), LOCALAPPDATA: path.join(root, 'local'),
      PI_CODING_AGENT_DIR: path.join(root, 'agent'), PI_OFFLINE: '1',
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(root, '.gitconfig'),
      HALO_DIALOG_RESOURCES: resources,
    });
    for (const dir of [env.APPDATA, env.LOCALAPPDATA, env.PI_CODING_AGENT_DIR]) await fs.mkdir(dir);
    const child = spawn(createRequire(import.meta.url)('electron'), [
      fileURLToPath(import.meta.url), '--user-data-dir=' + path.join(root, 'profile'), '--disable-background-networking',
    ], { env, stdio: 'inherit', windowsHide: true, timeout: 50000 });
    const [code, signal] = await once(child, 'close');
    assert.equal(code, 0, 'Electron update dialog regression failed (' + (signal || code) + ')');
  } finally {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('halo-update-dialog-'));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  }
}

async function verify({ BrowserWindow, ipcMain }) {
  const resources = process.env.HALO_DIALOG_RESOURCES;
  const renderer = path.join(resources, 'src/renderer');
  const output = path.join(project, 'test/results/update-dialog', resources.endsWith('.asar') ? 'packaged' : 'source');
  await fs.mkdir(output, { recursive: true });
  const win = new BrowserWindow({
    width: 1080, height: 720, useContentSize: true, frame: false, show: false,
    webPreferences: {
      preload: path.join(resources, 'src/preload/preload.cjs'), sandbox: true, nodeIntegration: false,
      contextIsolation: true, spellcheck: false, backgroundThrottling: false, partition: 'update-dialog-fixture',
    },
  });
  const wc = win.webContents;
  const errors = [], actions = [];
  wc.on('preload-error', (_event, _file, error) => errors.push(error.message));
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  // Keep the original document and styles. Avoid booting unrelated account,
  // terminal or workspace services from app.js in this standalone window.
  wc.session.webRequest.onBeforeRequest(({ url }, done) => {
    const { protocol, pathname } = new URL(url);
    if (protocol === 'file:' && pathname.endsWith('/js/app.js')) {
      return done({ redirectURL: pathToFileURL(path.join(renderer, 'js/app-updates.mjs')).href });
    }
    const network = /^(https?|wss?):$/.test(protocol);
    if (network) errors.push('Unexpected network request');
    done({ cancel: network });
  });

  let state = { status: 'idle', currentVersion: '2.0.0', revision: 0 };
  const ready = { ...state, status: 'ready', version: '2.0.1', releaseNotes:
    '• 下载完成后，可以先查看更新内容，再决定是否安装。\n• 可跳过当前版本，稍后从左下角手动检查。\n• 任务进行中时，可以等待任务结束后再安装。' };
  let attempts = 0, finishInstall;
  const send = next => {
    state = { ...next, revision: state.revision + 1 };
    wc.send('halo:app-update', state);
  };
  const reply = () => ({ ok: true, data: state });
  ipcMain.handle('halo:app-update-state', reply);
  ipcMain.handle('halo:skip-app-update', (_e, version) => {
    actions.push(['skip', version]);
    if (++attempts === 1) return { ok: false, error: '暂时无法保存，请重试' };
    send({ ...state, status: 'skipped' });
    return reply();
  });
  ipcMain.handle('halo:check-app-update', () => {
    actions.push(['check']);
    send({ ...state, status: 'checking' });
    return reply();
  });
  ipcMain.handle('halo:install-app-update', (_e, version) => {
    actions.push(['install', version]);
    send({ ...state, status: 'preparing' });
    return new Promise(resolve => { finishInstall = next => { send(next); resolve(reply()); }; });
  });
  ipcMain.handle('halo:cancel-app-update-install', () => {
    actions.push(['cancel']);
    send({ ...state, status: 'ready', tasks: [] });
    return reply();
  });

  const evaluate = expression => wc.executeJavaScript(expression, true);
  const until = async condition => {
    const end = Date.now() + 6000;
    while (!await evaluate(condition)) {
      if (Date.now() >= end) throw Error('Timed out waiting for ' + condition + ': ' + JSON.stringify(errors));
      await new Promise(resolve => setTimeout(resolve, 30));
    }
  };
  const dialog = 'document.querySelector("#appUpdateDialog").open';
  const button = 'document.querySelector("#appUpdateButton")';
  const status = value => until(button + '.dataset.updateStatus === ' + JSON.stringify(value));
  const closed = () => until('!' + dialog);
  const opened = () => until(dialog + ' && document.querySelector("#appUpdateDialog").matches(":modal")');
  const paint = () => evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
  const screenshot = async name => {
    await paint();
    const image = await wc.capturePage();
    assert.ok(!image.isEmpty());
    await fs.writeFile(path.join(output, name + '.png'), image.toPNG());
  };
  const click = async id => {
    await paint();
    const point = await evaluate(`(() => {
      const node = document.getElementById(${JSON.stringify(id)});
      const rect = node.getBoundingClientRect();
      const x = Math.floor(rect.x + rect.width / 2), y = Math.floor(rect.y + rect.height / 2);
      if (node.disabled || !node.contains(document.elementFromPoint(x, y))) return null;
      return { x, y };
    })()`);
    assert.ok(point, id + ' must be enabled and reachable');
    for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, ...point, button: 'left', clickCount: 1 });
  };
  const repeatReady = async () => {
    const events = await evaluate('window.fixtureEvents');
    send(state);
    await until('window.fixtureEvents > ' + events);
    await paint();
    assert.equal(await evaluate(dialog), false, 'Duplicate ready must not reopen a deferred update');
  };

  await win.loadFile(path.join(renderer, 'index.html'));
  win.show(); win.focus(); wc.focus();
  await evaluate(`(async () => {
    window.fixtureErrors = [];
    addEventListener('error', event => window.fixtureErrors.push(event.message));
    addEventListener('unhandledrejection', event => window.fixtureErrors.push(String(event.reason)));
    document.body.classList.add('enter');
    const { initAppUpdates } = await import('./js/app-updates.mjs');
    initAppUpdates();
    window.fixtureEvents = 0;
    window.halo.onAppUpdate(() => { window.fixtureEvents++; });
  })()`);
  await status('idle');
  await until('document.hasFocus() && getComputedStyle(document.querySelector("#modelCard")).opacity === "1"');
  send({ ...ready, status: 'downloading', percent: 83 });
  await status('downloading');
  assert.equal(await evaluate(button + '.disabled && !' + dialog), true);
  send(ready);
  await opened();
  await until('document.activeElement.id === "appUpdateDismiss"');
  for (const [id, expected] of Object.entries({
    appUpdateVersion: 'v' + ready.version, appUpdateCurrentVersion: 'v' + ready.currentVersion,
    appUpdateReleaseNotes: ready.releaseNotes,
  })) assert.equal(await evaluate('document.getElementById("' + id + '").textContent.trim()'), expected);
  await screenshot('ready');
  for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: 'Escape' });
  await closed();
  await repeatReady();
  await click('appUpdateButton'); await opened();
  await click('appUpdateDismiss'); await closed();
  assert.deepEqual(actions, [], 'Showing or dismissing a release must not install or skip');

  const long = { ...ready, version: '2.0.2', releaseNotes: '<img src=x onerror="window.injected=true">\n' +
    'a'.repeat(220) + '\n' + Array.from({ length: 80 }, (_, i) => (i + 1) + '. 长更新说明应在弹窗内滚动。').join('\n') };
  win.setContentSize(520, 720);
  await until('innerWidth <= 530');
  await evaluate('document.documentElement.dataset.theme = "dark"');
  send(long);
  await opened();
  const notes = 'document.querySelector("#appUpdateReleaseNotes")';
  assert.equal(await evaluate(notes + '.textContent'), long.releaseNotes);
  assert.equal(await evaluate('!window.injected && !' + notes + '.querySelector("img,script")'), true);
  assert.equal(await evaluate(notes + '.scrollWidth <= ' + notes + '.clientWidth + 1'), true);
  await evaluate(notes + '.scrollTop = ' + notes + '.scrollHeight');
  await until(notes + '.scrollTop > 0');
  await screenshot('narrow-dark');
  await click('appUpdateSkip');
  await until(dialog + ' && document.querySelector("#appUpdateError").innerText.includes("无法保存")');
  await click('appUpdateSkip'); await status('skipped'); await closed();
  await click('appUpdateButton'); await status('checking');
  send(long); await opened();
  assert.deepEqual(actions, [['skip', long.version], ['skip', long.version], ['check']]);

  await click('appUpdateInstall'); await status('preparing'); await closed();
  finishInstall({ ...long, status: 'waiting', tasks: [{ name: '测试任务' }] });
  await status('waiting'); await closed();
  await click('appUpdateButton'); await status('ready'); await repeatReady();
  await click('appUpdateButton'); await opened();
  await click('appUpdateInstall'); await status('preparing'); await closed();
  finishInstall({ ...long, status: 'installing' });
  await status('installing'); await closed();
  assert.deepEqual(actions.slice(3), [['install', long.version], ['cancel'], ['install', long.version]]);
  assert.deepEqual([...errors, ...await evaluate('window.fixtureErrors')], []);
  console.log('PASS update dialog: real preload, release notes, Escape, dismissal, safe scroll, skip/recheck, wait/cancel and explicit install');
  console.log('Screenshots', output);
}

if (!process.versions.electron) {
  await launch();
} else {
  const electron = await import('electron');
  electron.app.whenReady().then(() => verify(electron))
    .then(() => electron.app.exit(0), error => { console.error(error); electron.app.exit(1); });
}
