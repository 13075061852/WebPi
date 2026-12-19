// Real Pi sessions with an offline Electron profile. No provider calls or saved identities.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { launchElectronApp, waitUntil } from '../helpers/electron-app.mjs';
import { MODELS } from '../../node_modules/@earendil-works/pi-ai/dist/models.generated.js';

const fixture = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'halo-model-icons-')));
const dir = name => { const folder = path.join(fixture, name); fs.mkdirSync(folder); return folder; };
const a = dir('Project-A');
const profile = dir('profile'), agent = dir('agent');
const system = process.env.SystemRoot || 'C:/Windows';
const env = { SystemRoot: system, WINDIR: system, ComSpec: path.join(system, 'System32/cmd.exe'),
  PATH: [path.dirname(process.execPath), path.join(system, 'System32'), path.join(system, 'System32/WindowsPowerShell/v1.0')].join(path.delimiter),
  USERPROFILE: fixture, HOME: fixture, APPDATA: dir('roaming'), LOCALAPPDATA: dir('local'),
  TEMP: fixture, TMP: fixture, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1',
  GH_CONFIG_DIR: dir('gh'), GIT_CONFIG_GLOBAL: path.join(fixture, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');
const providers = {};
for (const [id, name] of [['deepseek','DeepSeek Flash'],['minimax','DeepSeek via MiniMax'],['openai-codex','GPT Example'],['custom-lab','自定义模型']]) {
  providers[id] = {baseUrl:'http://127.0.0.1:1/v1', api:'openai-completions',apiKey:'offline-fixture',models:[{id:'example',name,contextWindow:32000,maxTokens:1024}]};
}
fs.writeFileSync(path.join(agent,'models.json'),JSON.stringify({providers}));
fs.writeFileSync(path.join(agent,'settings.json'),JSON.stringify({defaultProvider:'deepseek',defaultModel:'example'}));
fs.writeFileSync(path.join(profile,'halo-settings.json'),JSON.stringify({cwd:a,projects:[{cwd:a}],modelKey:'deepseek/example',globalProxy:{mode:'direct'}}));
const app=await launchElectronApp({fixture,profile,env});
const ui=app.evaluate;
const until=(expr,label)=>waitUntil(()=>ui(expr),label);
const shot=async name=>{
  await ui('new Promise(resolve=>setTimeout(resolve,450))');
  const result=await app.send('Page.captureScreenshot',{format:'png'});
  fs.writeFileSync(path.join(fixture,name+'.png'),Buffer.from(result.result.data,'base64'));
};
console.log(fixture);
try {
  const catalog = Object.keys(MODELS);
  const missing = await ui(`(async()=>{
    const {modelIcon}=await import('./js/model-icon.mjs');
    return (await Promise.all(${JSON.stringify(catalog)}.map(async id=>{
      const img=modelIcon(id).querySelector('img');
      try {await img.decode();return null;} catch {return id;}
    }))).filter(Boolean);
  })()`);
  assert.deepEqual(missing, [], 'All built-in provider icons must decode');
  console.log('PASS provider catalog', catalog.length);
  await app.send('Emulation.setDeviceMetricsOverride',{width:1366,height:768,deviceScaleFactor:1,mobile:false});
  await ui('document.querySelector("#btnModel").click()');
  await until("document.querySelector('#modelList .model-icon.initial')",'custom icon');
  await ui("document.querySelector('#modelSearch').value='example';document.querySelector('#modelSearch').dispatchEvent(new Event('input'));true");
  await until("[...document.querySelectorAll('#modelList .model-icon img')].filter(i=>i.naturalWidth>0).length>=3",'loaded logos');
  const row = "[...document.querySelectorAll('#modelList .model-item')].find(b=>b.textContent.includes('minimax/example'))";
  assert.ok(await ui(row+".querySelector('img').src.endsWith('/minimax-color.svg')"));
  assert.equal(await ui("document.querySelector('#modelList .model-icon.initial').textContent"),'C');
  await shot('list');
  await app.send('Emulation.setDeviceMetricsOverride',{width:520,height:600,deviceScaleFactor:1,mobile:false});
  await ui("document.documentElement.dataset.theme='dark'");
  await shot('dark');
  await ui("document.querySelector('#modelList .mi-name').textContent='VeryLongModelName'.repeat(8);true");
  assert.ok(await ui("document.querySelector('#modelList').scrollWidth<=document.querySelector('#modelList').clientWidth"));
  await ui("document.querySelector('#modelList').scrollTop=9999;true");
  assert.ok(await ui("document.querySelector('#modelList').scrollTop>0"));
  await ui(row+".querySelector('.mi-def').click()");
  await until(row+".querySelector('.mi-def.on')",'default');
  await ui(row+".querySelector('img').click()");
  await until("document.querySelector('#btnModel img')?.src.endsWith('/minimax-color.svg') && document.querySelector('#modelModal').hidden",'switch chip');
  assert.equal(await ui("document.querySelectorAll('#btnModel .model-icon').length"),1);
  await shot('chip');
  await app.send('Emulation.setDeviceMetricsOverride',{width:1024,height:720,deviceScaleFactor:1,mobile:false});
  await ui("document.querySelector('#btnSettings').click();document.querySelector('[data-pane=login]').click()");
  await until("document.querySelector('#defModelList .model-provider img')?.naturalWidth>0",'settings logos');
  await shot('settings');
  assert.ok(await ui("Array.from(document.querySelectorAll('#defModelList .model-provider')).every(b=>b.querySelector('.model-icon') && b.scrollWidth<=b.clientWidth)"));
  await app.close();
  console.log('PASS provider icons, search, default, selection and custom provider');
} catch(error) { await shot('error').catch(()=>{}); await app.stop(); throw error; }
