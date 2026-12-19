// Exercise real Pi model capabilities, without provider calls or user credentials.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchElectronApp, waitUntil } from '../helpers/electron-app.mjs';

const fixture = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'halo-thinking-')));
console.log('Screenshots:', fixture);
const dir = name => { const folder = path.join(fixture, name); fs.mkdirSync(folder); return folder; };
const cwd = dir('workspace'), profile = dir('profile'), agent = dir('agent');
const system = process.env.SystemRoot || 'C:/Windows';
const env = {
  SystemRoot: system, WINDIR: system, ComSpec: path.join(system, 'System32/cmd.exe'),
  PATH: [path.dirname(process.execPath), path.join(system, 'System32'), path.join(system, 'System32/WindowsPowerShell/v1.0')].join(path.delimiter),
  USERPROFILE: fixture, HOME: fixture, APPDATA: dir('roaming'), LOCALAPPDATA: dir('local'), TEMP: fixture, TMP: fixture,
  PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1', GH_CONFIG_DIR: dir('gh'), GIT_CONFIG_GLOBAL: path.join(fixture, 'gitconfig'),
  GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
};
fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');
const defaultProvider = 'openai-codex', defaultModel = 'gpt-6.3-astra';
// The added non-reasoning model shares the offline provider with the built-in Astra.
fs.writeFileSync(path.join(agent, 'models.json'), JSON.stringify({ providers: {
  [defaultProvider]: { baseUrl: 'http://127.0.0.1:1/v1', api: 'openai-completions', apiKey: 'offline-fixture',
    models: [{ id: 'plain-chat', name: 'Plain Chat', reasoning: false, contextWindow: 32000, maxTokens: 1024 }] },
  deepseek: { baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'offline-fixture' },
} }));
fs.writeFileSync(path.join(agent, 'settings.json'), JSON.stringify({ defaultProvider, defaultModel }));
process.env.PI_CODING_AGENT_DIR = agent;
process.env.PI_OFFLINE = '1';
const { SessionManager } = await import('@earendil-works/pi-coding-agent');
const session = SessionManager.create(cwd);
session.appendMessage({role:'user',content:[{type:'text', text:'帮我整理一下本次更新的内容。'}],timestamp:Date.now()});
session.appendMessage({role:'assistant',content:[{type:'text', text:'**本次更新**\n\n- 模型列表新增供应商图标。\n- 思考强度可用滑杆调节。\n- 支持切换模型和恢复默认强度。'}],
  timestamp:Date.now(),provider:defaultProvider,model:defaultModel,api:'openai-responses',stopReason:'stop',
  usage:{input:50,output:70,cacheRead:0,cacheWrite:0,totalTokens:120,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}});
fs.writeFileSync(path.join(profile, 'halo-settings.json'), JSON.stringify({
  cwd, projects: [{ cwd, lastSession:session.getSessionFile() }], modelKey: defaultProvider + '/' + defaultModel, thinkingLevel: 'medium', globalProxy: { mode: 'direct' },
}));

const launch = () => launchElectronApp({ fixture, profile, env });
let app = await launch();
const ui = expression => app.evaluate(expression);
const until = (expr, label) => waitUntil(() => ui(expr), label);
const click = id => ui(`document.getElementById('${id}').click()`);
const saved = level => until(`window.halo.getState().then(r => r.data.thinkingLevel === '${level}')`, 'Save ' + level);
const viewport = (width, height) => app.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
const key = async (key, windowsVirtualKeyCode) => {
  for (const type of ['keyDown', 'keyUp']) await app.send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode });
};
async function shot(name) {
  await ui('new Promise(resolve=>setTimeout(resolve,450))');
  const image = await app.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(fixture, name + '.png'), Buffer.from(image.result.data, 'base64'));
  if (['medium','ultra','dark-small'].includes(name)) {
    const clip = await ui(`(()=>{const r=thinkModal.querySelector('.modal-panel').getBoundingClientRect();
      return {x:Math.round(r.x)-2, y:Math.round(r.y)-2, width:Math.round(r.width)+4, height:Math.round(r.height)+4, scale:1};})()`);
    const detail = await app.send('Page.captureScreenshot', { format:'png', clip });
    fs.writeFileSync(path.join(fixture, name + '-detail.png'), Buffer.from(detail.result.data, 'base64'));
  }
  if (name !== 'error') assert.ok(await ui(`(() => {
    const panel = document.querySelector('#thinkModal .modal-panel'), r = panel.getBoundingClientRect();
    return r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth+1 && r.bottom <= innerHeight+1 &&
      panel.scrollWidth <= panel.clientWidth+1 && panel.scrollHeight <= panel.clientHeight+1;
  })()`), name + ' panel must fit');
}
try {
  await viewport(1366, 768);
  await until("document.querySelector('#messages').textContent.includes('本次更新')", 'Conversation restored');
  await ui("document.documentElement.dataset.theme='light'");
  const trigger = await ui('(()=>{const r=btnThink.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()');
  for (const type of ['mousePressed','mouseReleased']) await app.send('Input.dispatchMouseEvent', { type, ...trigger, button:'left', clickCount:1 });
  await shot('medium');
  assert.deepEqual(await ui("[thinkRange.type,thinkRange.min,thinkRange.max,thinkRange.value,thinkLabel.textContent.trim()]"), ['range','0','5','2','中']);
  const { left, width, y } = await ui('(()=>{const r=thinkRange.getBoundingClientRect();return {left:r.left,width:r.width,y:r.top+r.height/2}})()');
  const mouse = (type, x) => app.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  await mouse('mousePressed', left + width * 0.42);
  for (let i = 5; i <= 9; i++) await mouse('mouseMoved', left + width * i / 10);
  await mouse('mouseMoved', left + width - 2);
  assert.equal(await ui('thinkLabel.textContent'), 'Ultra');
  assert.equal(await ui('window.halo.getState().then(r=>r.data.thinkingLevel)'), 'medium', 'Dragging only previews the level');
  await mouse('mouseReleased', left + width - 2);
  await saved('max');
  await until("thinkChip.textContent.trim()==='Ultra' && thinkLabel.textContent.trim()==='Ultra' && thinkHint.textContent.trim().length>0", 'Ultra feedback');
  await shot('ultra');
  await ui('thinkRange.focus()');
  await key('ArrowLeft', 37);
  await saved('xhigh');
  await click('thinkMin');
  await saved('minimal');
  await click('thinkReset');
  await saved('medium');
  await click('thinkMax');
  await saved('max');
  await viewport(520, 600);
  await ui("document.documentElement.dataset.theme='dark'");
  await shot('dark-small');
  await key('Escape', 27);
  await until('thinkModal.hidden', 'Escape closes slider');
  await app.close();
  app = await launch();
  await saved('max');
  await ui("document.querySelector('#input').value='/thinking'");
  await click('btnSend');
  await until("!thinkModal.hidden && thinkRange.value==='5' && thinkChip.textContent.trim()==='Ultra'", 'Restored slider via /thinking');
  await click('thinkModel');
  const row = "[...document.querySelectorAll('#modelList .model-item')].find(b=>b.textContent.includes('/plain-chat'))";
  await until(`thinkModal.hidden && !modelModal.hidden && !!${row}`, 'Choose another model');
  await ui(row + '.click()');
  await until("modelModal.hidden && modelChipName.textContent==='Plain Chat'", 'Plain model selected');
  await saved('off');
  await click('btnThink');
  await shot('plain');
  assert.ok(await ui('thinkRange.disabled && thinkHint.textContent.trim().length>0'), 'Unsupported thinking should be explained');
  await click('thinkModel');
  const sparse = "[...document.querySelectorAll('#modelList .model-item')].find(b=>b.textContent.includes('deepseek/deepseek-v4-pro'))";
  await until(`thinkModal.hidden && !modelModal.hidden && !!${sparse}`, 'Find DeepSeek');
  await ui(sparse + '.click()');
  await until("modelModal.hidden && modelChipName.textContent==='DeepSeek V4 Pro'", 'DeepSeek selected');
  await viewport(520, 720);
  await click('btnThink');
  await shot('sparse');
  assert.equal(await ui('thinkRange.max'), '2');
  await click('thinkMin');
  await saved('off');
  await click('thinkReset');
  await saved('high');
  await click('thinkMax');
  await saved('max');
  await ui('thinkModal.click()');
  await until('thinkModal.hidden', 'Backdrop closes slider');
  await app.close();
  console.log('PASS thinking slider drag, keyboard, shortcuts, restart, /thinking, model switch and disabled state');
} catch (error) {
  await shot('error').catch(() => {});
  await app.stop();
  throw error;
}
