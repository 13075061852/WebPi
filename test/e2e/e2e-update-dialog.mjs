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
import { updateNotes } from '../../src/main/update-notes.mjs';
import { bundledReleases } from '../../src/renderer/js/release-history-data.mjs';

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
  const notes = 'document.querySelector("#appUpdateReleaseNotes")';
  const status = value => until(button + '.dataset.updateStatus === ' + JSON.stringify(value));
  const closed = () => until('!' + dialog);
  const opened = () => until(dialog + ' && document.querySelector("#appUpdateDialog").matches(":modal")');
  const paint = () => evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
  const screenshot = async (name, crop = false) => {
    await paint();
    await until('document.querySelector("#appUpdateDialog").getAnimations().every(a => a.playState !== "running")');
    const image = await wc.capturePage();
    assert.ok(!image.isEmpty());
    await fs.writeFile(path.join(output, name + '.png'), image.toPNG());
    if (crop) {
      const bounds = await evaluate(`(() => {
        const r = document.querySelector("#appUpdateDialog").getBoundingClientRect();
        const x = Math.floor(r.x), y = Math.floor(r.y);
        return { x, y, width: Math.ceil(r.right) - x, height: Math.ceil(r.bottom) - y };
      })()`);
      const panel = await wc.capturePage(bounds);
      assert.ok(!panel.isEmpty());
      await fs.writeFile(path.join(output, name + '-dialog.png'), panel.toPNG());
    }
  };
  const actionPoint = async id => {
    const point = await evaluate(`(() => {
      const node = document.getElementById(${JSON.stringify(id)});
      const rect = node.getBoundingClientRect();
      if (rect.left < 0 || rect.right > innerWidth || rect.top < 0 || rect.bottom > innerHeight) return null;
      const x = Math.floor(rect.x + rect.width / 2), y = Math.floor(rect.y + rect.height / 2);
      if (node.disabled || !node.contains(document.elementFromPoint(x, y))) return null;
      return { x, y };
    })()`);
    assert.ok(point, id + ' must be enabled and reachable');
    return point;
  };
  const click = async id => {
    await paint();
    const point = await actionPoint(id);
    for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, ...point, button: 'left', clickCount: 1 });
  };
  const checkNotes = async text => {
    const rows = await evaluate(`[...${notes}.querySelectorAll(':scope > p, :scope > ol > li')]
      .map(el => ({ tag: el.localName, text: el.textContent, value: el.value }))`);
    const lines = text.split('\n').filter(Boolean);
    assert.equal(rows.length, lines.length);
    lines.forEach((line, index) => {
      const marker = /^(?:[-•]|(\d+)\.) /.exec(line);
      assert.equal(rows[index].tag, marker ? 'li' : 'p');
      assert.equal(rows[index].text, line.slice(marker?.[0].length || 0));
      if (marker?.[1]) assert.equal(rows[index].value, Number(marker[1]));
    });
  };
  const checkLayout = async longText => {
    await paint();
    const result = await evaluate(`(() => {
      const panel = document.querySelector('#appUpdateDialog'), rect = panel.getBoundingClientRect();
      const scrollers = [panel, ...panel.querySelectorAll('*')].filter(node =>
        /auto|scroll/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight + 1);
      return { fits: rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight &&
        panel.scrollWidth <= panel.clientWidth + 1 && panel.scrollHeight <= panel.clientHeight + 1 &&
        ${notes}.scrollWidth <= ${notes}.clientWidth + 1, scrollers: scrollers.map(node => node.id) };
    })()`);
    assert.ok(result.fits, 'The dialog fits the viewport without clipping or horizontal scrolling');
    if (longText) assert.deepEqual(result.scrollers, ['appUpdateReleaseNotes'], 'Only release notes scroll');
    for (const id of ['appUpdateDismiss', 'appUpdateSkip', 'appUpdateLater', 'appUpdateInstall']) await actionPoint(id);
  };
  const repeatReady = async (visible = false) => {
    const events = await evaluate('window.fixtureEvents');
    send(state);
    await until('window.fixtureEvents > ' + events);
    await paint();
    assert.equal(await evaluate(dialog), visible, 'Duplicate ready must preserve the dialog visibility');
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
  })) assert.equal(await evaluate('document.getElementById("' + id + '").textContent.trim()'), expected);
  await checkNotes(ready.releaseNotes);
  await checkLayout(false);
  await screenshot('ready', true);
  for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: 'Escape' });
  await closed();
  await repeatReady();
  await click('appUpdateButton'); await opened();
  await click('appUpdateDismiss'); await closed();

  const release = bundledReleases.find(item => item.version === '1.0.37');
  const sample = { ...ready, currentVersion: '1.0.36', version: release.version, releaseNotes: '' };
  send(sample); await opened();
  await checkNotes('此版本暂未提供更新说明。');
  const content = updateNotes({ version: release.version, releaseNotes: release.body });
  send({ ...sample, releaseNotes: content });
  await until(notes + '.querySelector("li strong")?.textContent === "文件树改为按需加载。"');
  await checkNotes(content);
  await checkLayout(false);
  await screenshot('release-1.0.37', true);
  await click('appUpdateLater'); await closed();
  await repeatReady();
  await evaluate('document.documentElement.dataset.theme = "dark"');
  await click('appUpdateButton'); await opened();
  await checkNotes(content);
  await screenshot('release-1.0.37-dark', true);
  win.setContentSize(520, 720);
  await until('innerWidth <= 530');
  wc.setZoomFactor(1.5);
  await until('innerWidth < 360');
  await checkLayout(true);
  await screenshot('zoomed-dark');
  wc.setZoomFactor(1);
  await until('innerWidth >= 510');
  await click('appUpdateLater'); await closed();
  assert.deepEqual(actions, [], 'Showing or dismissing a release must not install or skip');

  const long = { ...ready, version: '2.0.2', releaseNotes: '<img src=x onerror="window.injected=true">\n' +
    'a'.repeat(220) + '\n' + Array.from({ length: 80 }, (_, i) => (i + 1) + '. 长更新说明应在弹窗内滚动。').join('\n') };
  send(long);
  await opened();
  await checkNotes(long.releaseNotes);
  assert.equal(await evaluate('!window.injected && !' + notes + '.querySelector("img,script")'), true);
  await checkLayout(true);
  for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: 'Tab' });
  await until('document.activeElement === ' + notes);
  await evaluate(notes + '.addEventListener("scrollend", () => { window.pageScrolled = true; }, {once:true})');
  for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: 'PageDown' });
  await until('window.pageScrolled && ' + notes + '.scrollTop > 0');
  const readingPosition = await evaluate(notes + '.scrollTop');
  assert.ok(readingPosition > 0);
  await repeatReady(true);
  assert.equal(await evaluate(notes + '.scrollTop'), readingPosition, 'Duplicate ready preserves reading position');
  await evaluate(notes + '.scrollTop = ' + notes + '.scrollHeight');
  await until(notes + '.scrollTop > 0');
  await screenshot('narrow-dark');
  await click('appUpdateLater'); await closed();
  await click('appUpdateButton'); await opened();
  assert.equal(await evaluate(notes + '.scrollTop'), 0, 'Reopening should start at the top of the notes');
  win.setContentSize(760, 420);
  await until('innerWidth >= 750 && innerHeight <= 430');
  await checkLayout(true);
  await screenshot('short-dark');
  await click('appUpdateSkip');
  await until(dialog + ' && document.querySelector("#appUpdateError").innerText.includes("无法保存")');
  await checkLayout(true);
  await screenshot('short-error');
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
