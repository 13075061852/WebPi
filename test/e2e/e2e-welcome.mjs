// Offline Electron welcome screen. Pass --real-time to exercise the full idle interval.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { launchElectronApp, waitUntil } from '../helpers/electron-app.mjs';
import { quickPrompts, starterPrompts } from '../../src/renderer/js/starter-prompts.mjs';

const fixture = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'halo-welcome-')));
const dir = name => { const folder = path.join(fixture, name); fs.mkdirSync(folder); return folder; };
const profile = dir('profile'), agent = dir('agent'), cwd = dir('系统');
const system = process.env.SystemRoot || 'C:/Windows';
const env = {
  SystemRoot: system, WINDIR: system, ComSpec: path.join(system, 'System32/cmd.exe'),
  PATH: process.platform === 'win32' ? [path.dirname(process.execPath), path.join(system, 'System32'),
    path.join(system, 'System32/WindowsPowerShell/v1.0')].join(path.delimiter) : process.env.PATH,
  USERPROFILE: fixture, HOME: fixture, APPDATA: dir('roaming'), LOCALAPPDATA: dir('local'),
  TEMP: fixture, TMP: fixture, TMPDIR: fixture, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1',
  GH_CONFIG_DIR: dir('gh'), GIT_CONFIG_GLOBAL: path.join(fixture, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
};
for (const key of ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR']) if (process.env[key]) env[key] = process.env[key];
fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');
fs.writeFileSync(path.join(agent, 'models.json'), JSON.stringify({ providers: {
  ollama: { baseUrl: 'http://127.0.0.1:1/v1', api: 'openai-completions', apiKey: 'offline-fixture',
    models: [{ id: 'example', name: 'MiniMax-M2.7-highspeed', reasoning: true, contextWindow: 32000, maxTokens: 1024 }] },
} }));
fs.writeFileSync(path.join(agent, 'settings.json'), JSON.stringify({ defaultProvider: 'ollama', defaultModel: 'example' }));
fs.writeFileSync(path.join(profile, 'halo-settings.json'), JSON.stringify({
  cwd, projects: [{ cwd }], splashed: true, modelKey: 'ollama/example', thinkingLevel: 'medium', globalProxy: { mode: 'direct' },
}));
fs.mkdirSync('test/results', { recursive: true });
const app = await launchElectronApp({ fixture, profile, env });
const { evaluate: ui, send } = app;
const until = (expr, label) => waitUntil(() => ui(expr), label);
const state = name => until(`document.querySelector('#welcomeCat').dataset.state === '${name}'`, 'Expected welcome state ' + name);
const motion = value => send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
const transform = selector => ui(`getComputedStyle(document.querySelector('#welcomeCat ${selector}')).transform`);
const tailColor = () => ui('getComputedStyle(document.querySelector("#welcomeCat .cat-tail")).stroke');
const visible = '[...document.querySelectorAll("#welcomeSuggestions [data-starter]")].filter(b => b.getClientRects().length)';
async function shot(name) {
  const response = await send('Page.captureScreenshot', { format: 'png' });
  const suffix = process.env.HALO_PACKAGED_EXE ? '-packaged' : '';
  fs.writeFileSync('test/results/welcome-' + name + suffix + '.png', Buffer.from(response.result.data, 'base64'));
}
async function checkShortcuts() {
  const row = await ui(`(() => {
    const bar = document.querySelector('.welcome-actions');
    const shell = document.querySelector('.input-shell').getBoundingClientRect();
    const buttons = [...bar.querySelectorAll('button')].map(button => {
      const r = button.getBoundingClientRect();
      return { label: button.textContent.trim(), top:r.top, left:r.left, right:r.right, height:r.height,
        fits: button.scrollWidth <= button.clientWidth + 1 && r.left >= shell.left - 1 && r.right <= shell.right + 1,
        hit: button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) };
    });
    return buttons;
  })()`);
  assert.deepEqual(row.map(b => b.label), ['分析项目', '撰写文档', '操控电脑', '创作灵感']);
  assert.ok(row.every((b, i) => b.top === row[0].top && b.height >= 34 && b.fits && b.hit &&
    (!i || b.left >= row[i - 1].right + 4)), 'One accessible shortcut row: ' + JSON.stringify(row));
}
async function size(width, height) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await pause(450);
  const bad = await ui(`(() => {
    const welcomeCat = document.querySelector('#welcomeCat');
    const cat = welcomeCat.getBoundingClientRect(), title = chatWelcome.querySelector('h2').getBoundingClientRect();
    if (cat.width < 60 || title.right > cat.left || cat.bottom > input.getBoundingClientRect().top + 2) return ['hero overlap'];
    return [welcomeCat, input, btnLive, btnSend, toggleInspiration, ...${visible}].filter(node => {
      const r = node.getBoundingClientRect();
      return !r.width || r.left < -1 || r.top < 0 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1;
    }).map(node => node.id || node.textContent.trim());
  })()`);
  assert.deepEqual(bad, [], 'Controls must fit ' + width + '×' + height);
  await checkShortcuts();
}
async function mouse(selector, click = false) {
  const point = await ui(`(() => { const r = document.querySelector('${selector}').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
  if (click) for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
  }
}

try {
  await motion('no-preference');
  await send('Page.bringToFront');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await until('!document.hidden && !!window.__haloRestoreView && !btnSend.disabled && document.querySelector("#welcomeCat")', 'Visible welcome screen');
  await ui('if (!sidebar.inert) btnChatSidebar.click()');
  await size(1120, 833);
  await state('idle');
  await until(`['.cat-eyes', '.cat-tail'].every(selector => document.querySelector(selector).getAnimations()
    .some(a => a instanceof CSSAnimation && a.playState === 'running' && a.currentTime > 0 && a.effect.getKeyframes().length > 1))`, 'Blink and tail animations');
  assert.equal(await ui(visible + '.length'), 3);
  assert.ok(await ui('[chatStage, chatWelcome, document.querySelector(".input-shell")].every(el => getComputedStyle(el).backgroundImage === "none")'));
  const light = await tailColor();
  await shot('desktop');
  // Sample the rendered geometry, not just the existence of CSS animation names.
  assert.ok(await ui(`(() => {
    const samples = (selector, property, at) => {
      const node = document.querySelector(selector), [animation] = node.getAnimations();
      animation.currentTime = 0;
      const resting = getComputedStyle(node)[property];
      animation.currentTime = animation.effect.getTiming().duration * at;
      const changed = getComputedStyle(node)[property] !== resting;
      animation.currentTime = 0;
      return changed;
    };
    return samples('.cat-tail', 'd', .35) && samples('.cat-eyes', 'clipPath', .44);
  })()`), 'Tail bends and eyes blink');
  assert.ok(await ui(`(() => {
    const root = document.documentElement;
    const cover = root.style.getPropertyValue('--wallpaper-cover');
    const surfaces = [chat, document.querySelector('.input-shell')];
    root.style.setProperty('--wallpaper', 'none');
    root.dataset.wallpaper = 'scene-island';
    const colors = surfaces.map(el => getComputedStyle(el).backgroundColor);
    root.style.setProperty('--wallpaper-cover', '.3');
    const followsCover = surfaces.every((el, i) => getComputedStyle(el).backgroundColor !== colors[i]);
    root.dataset.wallpaper = '';
    root.style.setProperty('--wallpaper-cover', cover);
    root.style.removeProperty('--wallpaper');
    return followsCover && surfaces.every(el =>
      getComputedStyle(el).backgroundColor === 'rgb(255, 255, 255)' && getComputedStyle(el).backdropFilter === 'none');
  })()`), 'Welcome and composer follow wallpaper transparency and return to solid light mode');
  const resting = await transform('.cat-head');
  await mouse('#welcomeCat');
  await state('watch');
  await pause(350);
  assert.notEqual(await transform('.cat-head'), resting, 'Head lifts near the pointer');
  await shot('watch');
  await mouse('#input', true);
  await send('Input.insertText', { text: '请' });
  await state('type');
  await pause(280);
  const start = await transform('.cat-pupils');
  await send('Input.insertText', { text: '帮我整理一份项目介绍文档，包含运行步骤、目录结构、主要功能，以及测试说明。' });
  await pause(280);
  assert.notEqual(await transform('.cat-pupils'), start, 'Gaze follows the caret');
  assert.equal(await ui(visible + '.length'), 0, 'Suggestions yield to drafts');
  await shot('typing');
  await ui('input.setSelectionRange(0,0)');
  await pause(250);
  const left = await transform('.cat-pupils');
  await ui('input.setSelectionRange(input.value.length,input.value.length)');
  await pause(250);
  assert.notEqual(await transform('.cat-pupils'), left, 'Same text, different caret position');
  await send('Input.insertText', { text: '\n第二行' });
  await pause(250);
  assert.ok(await ui('parseFloat(document.querySelector("#welcomeCat").style.getPropertyValue("--look-x")) < 0'), 'Look back to the left on newline');
  await ui('input.dispatchEvent(new KeyboardEvent("keydown", {key:"Enter",isComposing:true,bubbles:true}))');
  assert.ok(await ui('input.value.endsWith("第二行") && !messages.firstChild'), 'IME confirmation must not submit');
  await ui('input.value = ""; input.dispatchEvent(new Event("input", { bubbles: true }))');
  await mouse('#toggleInspiration', true);
  await until(visible + '.length === 7', 'Four creative examples expand');
  await shot('ideas');
  await ui(visible + '[3].click()');
  await until('input.value.length > 25 && document.activeElement === input && !messages.childElementCount', 'Example fills an editable, unsent brief');
  await mouse('#undoStarter', true);
  await until('!input.value && !messages.childElementCount', 'Undo restores empty draft');
  if (await ui(visible + '.length === 7')) await mouse('#toggleInspiration', true);
  await size(1280, 600);
  await shot('short');
  await mouse('#btnPreviewToggle', true);
  await until('chat.clientWidth <= 480 && !chat.inert && !center.inert', 'Split chat and preview');
  await pause(400);
  await ui('btnDigitalHuman.hidden = false');
  await checkShortcuts();
  assert.ok(await ui('input.clientWidth > 240 && btnModel.clientWidth > 60 && btnDigitalHuman.getBoundingClientRect().right < btnSend.getBoundingClientRect().left'));
  await shot('split');
  await ui('btnDigitalHuman.hidden = true');
  await mouse('#btnPreviewToggle', true);
  await until('chat.clientWidth > 900 && center.inert', 'Collapsed preview');
  await pause(400);
  await mouse('#input', true);
  await send('Input.insertText', { text: '@' });
  await until('!mentionMenu.hidden', 'Project references open');
  assert.ok(await ui('mentionMenu.getBoundingClientRect().top >= chatStage.getBoundingClientRect().top'), 'File references are not clipped');
  await ui('input.value = ""; input.dispatchEvent(new Event("input", { bubbles: true }))');
  await mouse('[data-starter=project]', true);
  await send('Input.insertText', { text:'保留这段草稿' });
  await ui('undoStarter.click()');
  assert.ok(await ui('input.value.includes("保留这段草稿") && undoStarter.hidden'), 'Editing invalidates undo');
  await ui('input.value = ""; input.dispatchEvent(new Event("input", { bubbles: true }))');
  await size(520, 785);
  await shot('compact');
  // The packaged app cannot run the source-only IPC fixture. Exercise its
  // bundled renderer and the real usage dialog with offline sample balances.
  for (const [data, expected] of [
    [{ kind:'balance', label:'余额', currency:'CNY', value:314.29 }, '¥314.29'],
    [{ kind:'windows', windows:[{ label:'5h', remaining:.85 }, { label:'7d', remaining:.08 }] }, '7d8%'],
  ]) {
    const singleLine = await ui(`(async () => {
      const { createQuotaUI } = await import('./js/quota-ui.mjs');
      const provider = btnModel.dataset.provider;
      const S = { state:{ model:{ provider } }, quota:{ provider, data:${JSON.stringify(data)} } };
      createQuotaUI({ $: selector => document.querySelector(selector), S, esc:String }).renderQuotaChip();
      const row = [btnAttach, btnModel, ctxQuota, btnThink, btnLive, btnSend].map(b => b.getBoundingClientRect());
      return !document.querySelector('#ctxVideoQuota') && ctxQuotaText.innerText.replace(/\\s/g, '').includes('${expected}') &&
        ctxQuotaText.scrollWidth <= ctxQuotaText.clientWidth + 1 && row.every((r,i) =>
          r.width > 0 && Math.abs(r.y + r.height/2 - row[0].y - row[0].height/2) <= 1 && (!i || r.x >= row[i-1].right - 1));
    })()`);
    assert.ok(singleLine, 'Inline quota and controls: ' + expected);
    await shot('compact-' + data.kind);
  }
  await mouse('#ctxQuota', true);
  await until('usageDetailBody.textContent.includes("今日用量") && !usageDetailModal.style.opacity', 'Open usage details');
  await mouse('#usageDetailModal [data-close]', true);
  await until('usageDetailModal.hidden', 'Close usage details');
  await mouse('#toggleInspiration', true);
  await until(visible + '.length === 7', 'Creative examples open in a narrow window');
  await checkShortcuts();
  await shot('compact-ideas');
  for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key:'Escape', code:'Escape', windowsVirtualKeyCode:27 });
  await until('welcomePrompts.hidden && document.activeElement === toggleInspiration', 'Escape restores the inspiration button');
  const shortcuts = Object.entries(quickPrompts).map(([id, prompt]) => ({ id, prompt }));
  for (const { id, prompt } of [...shortcuts, ...starterPrompts]) {
    if (!Object.hasOwn(quickPrompts, id)) await mouse('#toggleInspiration', true);
    await mouse('[data-starter=' + id + ']', true);
    await until('document.activeElement === input && !undoStarter.hidden && !messages.childElementCount', 'Editable shortcut ' + id);
    assert.equal(await ui('input.value'), prompt, 'Full draft for ' + id);
    await mouse('#undoStarter', true);
    await until('!input.value', 'Undo shortcut ' + id);
  }
  await mouse('#input', true);
  await size(520, 720);
  await shot('narrow');
  await ui('document.documentElement.dataset.theme = "dark"');
  await pause(420);
  assert.notEqual(await tailColor(), light, 'Cat changes with the theme');
  await shot('dark');

  await motion('reduce');
  await state('idle');
  await mouse('#welcomeCat');
  await pause(200);
  assert.ok(await ui('document.querySelector("#welcomeCat[data-state=idle]")?.getAnimations({ subtree: true }).length === 0'), 'Reduced motion keeps cat still');
  const real = process.argv.includes('--real-time');
  // Scope the time acceleration to the idle timer armed on motion re-enable.
  if (!real) await ui(`window.originalTimeout = window.setTimeout;
    window.setTimeout = (fn, ms, ...args) => window.originalTimeout(fn, ms === 45000 ? 900 : ms, ...args)`);
  await motion('no-preference');
  if (real) await pause(43_000);
  await state('sleep');
  if (!real) await ui('window.setTimeout = window.originalTimeout; delete window.originalTimeout');
  await pause(600);
  assert.notEqual(await transform('.cat-head'), resting, 'Head rests while sleeping');
  await shot('sleep');
  await mouse('#welcomeCat .cat-head');
  await state('watch');

  await ui(`window.__haloRestoreView({ state: { ready:true, isStreaming:false }, messages: [{ role:'user', content:'你好' }] })`);
  await until('messages.textContent.includes("你好") && !document.querySelector("#welcomeCat").getClientRects().length && !welcomeSuggestions.getClientRects().length', 'Conversation replaces welcome');
  await until('!document.querySelector("#welcomeCat").hasAttribute("data-active")', 'Hidden cat is inactive');
  assert.ok(await ui('input.clientHeight === 54 && input.placeholder.includes("Enter")'), 'Normal composer returns to its compact layout');
  await ui('window.__haloRestoreView({ state: { ready:true, isStreaming:false }, messages: [] })');
  await until('document.querySelector("#welcomeCat").getClientRects().length && !input.value', 'Welcome returns after switching back');
  await app.close();
  console.log('PASS welcome layouts, input, prompts, themes, cat motion, sleep/wake and conversation switch', real ? '(45s idle)' : '(accelerated idle)');
} catch (error) {
  await shot('error').catch(() => {});
  await app.stop();
  throw error;
}
