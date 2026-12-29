// Exercise external edits with an actual Electron renderer and an isolated offline workspace.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { launchElectronApp, waitUntil } from '../helpers/electron-app.mjs';

const fixture = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'halo-tree-watch-')));
const dir = name => { const folder = path.join(fixture, name); fs.mkdirSync(folder); return folder; };
const project = dir('project'), profile = dir('profile');
const system = process.env.SystemRoot || 'C:/Windows';
const env = {
  SystemRoot: system, WINDIR: system, ComSpec: path.join(system, 'System32/cmd.exe'),
  PATH: [path.dirname(process.execPath), path.join(system, 'System32'), path.join(system, 'System32/WindowsPowerShell/v1.0')].join(path.delimiter),
  USERPROFILE: fixture, HOME: fixture, APPDATA: dir('roaming'), LOCALAPPDATA: dir('local'),
  TEMP: fixture, TMP: fixture, PI_CODING_AGENT_DIR: dir('agent'), PI_OFFLINE: '1',
  GH_CONFIG_DIR: dir('gh'), GIT_CONFIG_GLOBAL: path.join(fixture, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
};
fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');
fs.writeFileSync(path.join(profile, 'halo-settings.json'), JSON.stringify({
  cwd: project, projects: [{ cwd: project }], globalProxy: { mode: 'direct' }, splashed: true,
}));
const file = name => path.join(project, name);
const write = name => fs.writeFileSync(file(name), 'probe');
for (const name of ['src', 'lib', '.hidden', 'dist']) fs.mkdirSync(file(name));
for (const name of ['readme.md', 'src/delta-b.txt', 'src/delta-c.txt', '.hidden/extra-a.txt', 'dist/delta-skip.txt']) write(name);

console.log('Fixture', fixture);
const app = await launchElectronApp({ fixture, profile, env });
const ui = app.evaluate;
const until = (expression, label) => waitUntil(() => ui(expression), label);
const row = name => `[...document.querySelectorAll('#wsTree .fname')].find(el => el.textContent === ${JSON.stringify(name)})?.closest('.trow')`;
const type = value => ui(`input.focus();input.value=${JSON.stringify(value)};input.dispatchEvent(new Event('input',{bubbles:true}))`);
async function key(key, windowsVirtualKeyCode) {
  for (const type of ['keyDown','keyUp']) await app.send('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode});
}
// Fire Tab in the same notification turn as the renderer starts reloading.
const tabDuringRefresh = () => ui(`(() => {
  const off = window.halo.onTreeChanged(change => {
    if (!change?.structural) return;
    off();
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true}));
  });
})()`);
async function shot(name) {
  const snap = await app.send('Page.captureScreenshot', {format:'png'});
  fs.writeFileSync(path.join(fixture, name + '.png'), Buffer.from(snap.result.data, 'base64'));
}
const paths = `[...document.querySelectorAll('#mentionOptions .mention-option')].map(n=>n.title).sort()`;
const active = "document.querySelector('#mentionOptions .active')?.title";
async function expectMenu(...names) {
  const expected = names.map(file).sort();
  const start = performance.now();
  do {
    if (await ui(`!document.querySelector('#mentionMenu').hidden && JSON.stringify(${paths}) === ${JSON.stringify(JSON.stringify(expected))}`)) {
      return Math.round(performance.now() - start);
    }
    await delay(15);
  } while (performance.now() - start < 8000);
  assert.deepEqual(await ui(paths), expected);
  assert.fail('File menu closed during refresh');
}
async function viewport(width, height) {
  await app.send('Emulation.setDeviceMetricsOverride', {width,height,deviceScaleFactor:1,mobile:false});
  await until(`innerWidth === ${width} && innerHeight === ${height}`, 'viewport');
}
try {
  await app.send('Page.bringToFront');
  await until('!!'+row('readme.md'), 'isolated project');
  await viewport(1366,768);
  write('external.txt');
  await until('!!'+row('external.txt'), 'external addition');
  fs.unlinkSync(file('external.txt'));
  await until('!'+row('external.txt'), 'external deletion');

  const b = 'src/delta-b.txt', c = 'src/delta-c.txt', a = 'src/delta-a.txt';
  await type('@delta-');
  await expectMenu(b, c);
  await key('ArrowDown', 40);
  assert.equal(await ui(active), file(c));
  const timings = {};
  write(a);
  timings.add = await expectMenu(a, b, c);
  assert.equal(await ui(active), file(c));
  await shot('desktop');
  fs.renameSync(file(a), file('src/delta-中文.txt'));
  timings.rename = await expectMenu(b, c, 'src/delta-中文.txt');
  fs.renameSync(file('src/delta-中文.txt'), file('lib/delta-中文.txt'));
  timings.move = await expectMenu(b, c, 'lib/delta-中文.txt');
  assert.equal(await ui(active), file(c));
  await viewport(1280,600);
  await until(`(() => {
    const bounds = document.querySelector('#mentionOptions').getBoundingClientRect();
    const selected = document.querySelector('#mentionOptions .active').getBoundingClientRect();
    return selected.top >= bounds.top - 1 && selected.bottom <= bounds.bottom + 1 &&
      bounds.top >= 0 && bounds.bottom < input.getBoundingClientRect().top;
  })()`, 'selected file should stay visible after resizing');
  await shot('short');
  await key('Tab', 9);
  assert.equal(await ui('input.value'), '@"' + file(c).replaceAll('\\', '/') + '" ');
  await type('@delta-');
  await expectMenu(b, c, 'lib/delta-中文.txt');
  for (const name of [b,c,'lib/delta-中文.txt']) fs.unlinkSync(file(name));
  timings.remove = await expectMenu();
  assert.ok(await ui("!!document.querySelector('.mention-empty') && !input.hasAttribute('aria-activedescendant')"));
  write('delta-root.txt');
  timings.root = await expectMenu('delta-root.txt');
  for (let i = 0; i < 25; i++) {
    write('src/delta-temp.txt');
    fs.unlinkSync(file('src/delta-temp.txt'));
  }
  fs.renameSync(file('delta-root.txt'),file('delta-final.txt'));
  await type('@delta-f');
  await expectMenu('delta-final.txt');
  await until('!'+row('delta-root.txt'), 'stale row');
  await tabDuringRefresh();
  fs.renameSync(file('delta-final.txt'),file('delta-fresh.txt'));
  await expectMenu('delta-fresh.txt');
  assert.equal(await ui('input.value'), '@delta-f', 'must not insert a removed file or its replacement');
  await tabDuringRefresh();
  write('delta-first.txt');
  await until("document.querySelector('#mentionMenu').hidden", 'pending selection after reorder');
  assert.equal(await ui('input.value'), '@"' + file('delta-fresh.txt').replaceAll('\\', '/') + '" ');
  await ui(row('.hidden') + '.click()');
  await until('!!'+row('extra-a.txt'), 'expanded hidden directory');
  await type('@extra-');
  await expectMenu('.hidden/extra-a.txt');
  fs.renameSync(file('.hidden/extra-a.txt'),file('.hidden/extra-b.txt'));
  timings.hidden = await expectMenu('.hidden/extra-b.txt');
  write('extra-c.txt');
  await key('Escape',27);
  await until('!!'+row('extra-c.txt'), 'closed menu tree refresh');
  assert.ok(await ui("document.querySelector('#mentionMenu').hidden"));
  await type('/help');
  const slash = await ui("document.querySelector('#mentionOptions').textContent");
  assert.ok(slash.includes('help'));
  write('another.txt');
  await until('!!'+row('another.txt'), 'command menu tree refresh');
  assert.equal(await ui("document.querySelector('#mentionOptions').textContent"), slash);
  await app.close();
  console.log('PASS tree and open @ menu, selection during refresh, rename, move, deletion, burst, expanded hidden folder, Escape and /help', timings);
} catch (error) {
  await shot('failure').catch(()=>{});
  await app.stop();
  throw error;
}
