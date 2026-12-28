// Real Pi session, renderer and keyboard events. Only the model responses are scripted.
/* global document, window, innerWidth, innerHeight, getComputedStyle */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { resolvePiSdkEntry } from '../../src/main/pi-runtime.mjs';
import { launchElectronApp, waitUntil } from '../helpers/electron-app.mjs';

assert.ok(!process.env.HALO_PACKAGED_EXE, 'This test requires the offline source bootstrap');
const fixture = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'halo-next-prompt-')));
const folder = name => { const dir = path.join(fixture, name); fs.mkdirSync(dir); return dir; };
const agent = folder('agent'), profile = folder('profile'), project = folder('Atlas');
const system = process.env.SystemRoot || 'C:/Windows';
const env = {
  USERPROFILE:fixture, HOME:fixture, TMP:fixture, TEMP:fixture, APPDATA:folder('roaming'), LOCALAPPDATA:folder('local'),
  PI_CODING_AGENT_DIR:agent, PI_OFFLINE:'1', PI_HALO_PI_PATH:path.join(fixture,'sdk.mjs'),
  GH_CONFIG_DIR:folder('gh'), GIT_CONFIG_GLOBAL:path.join(fixture,'gitconfig'), GIT_CONFIG_NOSYSTEM:'1', GIT_TERMINAL_PROMPT:'0',
  ...(process.platform === 'win32' ? {
    SystemRoot:system, WINDIR:system, ComSpec:path.join(system,'System32/cmd.exe'),
    PATH:[path.dirname(process.execPath),path.join(system,'System32'),path.join(system,'System32/WindowsPowerShell/v1.0')].join(path.delimiter),
  } : { PATH:'/usr/bin:/bin', DISPLAY:process.env.DISPLAY, XAUTHORITY:process.env.XAUTHORITY }),
};
fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');
fs.writeFileSync(path.join(agent,'auth.json'), '{}');
fs.writeFileSync(path.join(agent,'models.json'), JSON.stringify({providers:{
  fixture:{baseUrl:'http://127.0.0.1:1/v1',api:'openai-completions',apiKey:'offline',
    models:[{id:'lead',name:'Lead',contextWindow:32000,maxTokens:4096}]},
}}));
fs.writeFileSync(path.join(agent,'settings.json'),JSON.stringify({defaultProvider:'fixture',defaultModel:'lead'}));
fs.writeFileSync(path.join(profile,'halo-settings.json'), JSON.stringify({
  cwd:project, projects:[{cwd:project}], defaultModel:'fixture/lead', splashed:true, globalProxy:{mode:'direct'},
}));
const source = path.join(fixture,'bootstrap.cjs');
fs.writeFileSync(source, [
  "const {app} = require('electron');",
  "app.on('session-created', s => s.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']}, (_, done) => done({cancel:true})));",
  "Object.defineProperty(globalThis, 'fetch', {configurable:true, get:()=>async()=>{throw Error('Offline suggestion fixture');},set:()=>{}});",
  'import(' + JSON.stringify(pathToFileURL(path.resolve('src/main/main.mjs')).href) + ').catch(e=>{console.error(e);process.exitCode=1;});',
].join('\n'));

const turns = [
  ['帮我整理资料库的批量导入流程，先看看还需要验证什么', '批量导入流程已经整理好了。重复文件和中断恢复还没有验证。',
    '用两份同名文件试一次批量导入，再检查取消后重新导入时会不会出现重复记录'],
  ['', '同名文件已去重，但取消后进度条没有消失。', '把取消后的进度条清掉，同时保留刚才选的文件夹'],
  ['再看一下空目录', '选择空目录后，导入按钮仍然可用。', '在空目录里加个提示，并禁用导入按钮'],
  ['再检查一下大文件导入', '大文件解析期间没有进度提示。', '给大文件导入加一个进度提示'],
  ['先改一下搜索结果列表', '搜索结果已经按更新时间倒序排列。', '让搜索结果也能按文件大小排序'],
  ['帮我看看预览区的布局', '预览区在窄窗口会遮住侧栏。', '把窄窗口的预览区改成可折叠面板'],
];
turns[1][0] = turns[0][2] + '，也测一下空文件';
const callsFile = path.join(fixture,'calls');
const release = path.join(fixture,'release');
const calls = () => fs.readFileSync(callsFile,'utf8').trim().split('\n');

// Serialise into the isolated SDK wrapper. The fourth prediction deliberately
// arrives after typing, even if the app correctly aborted the model request.
function install(runtime, createAssistantMessageEventStream, turns, callsFile, release, fs) {
  const reply = (model, text) => ({
    role:'assistant', api:model.api, provider:model.provider, model:model.id, timestamp:Date.now(),
    content:[{ type:'text', text }], stopReason:'stop',
    usage:{input:5,output:3,totalTokens:8,cacheRead:0,cacheWrite:0,
      cost:{input:.001,output:.002,cacheRead:0,cacheWrite:0,total:.003}},
  });
  const record = value => fs.appendFileSync(callsFile, value + '\n');
  let index;
  runtime.session.agent.streamFunction = (model,context) => {
    const user = JSON.stringify(context.messages.at(-1).content);
    index = turns.findIndex(([prompt]) => user.includes(prompt));
    record('chat ' + index);
    const stream = createAssistantMessageEventStream();
    const output = reply(model, turns[index]?.[1] || '未识别测试任务');
    stream.push({type:'start',partial:{...output,content:[]}});
    stream.push({type:'text_delta',contentIndex:0,delta:output.content[0].text,partial:output});
    stream.push({type:'done',reason:'stop',message:output});
    return stream;
  };
  runtime.services.modelRuntime.completeSimple = async (model,context) => {
    const turn = index;
    if (model.provider !== 'fixture' || model.id !== 'lead' || context.tools?.length ||
        !context.systemPrompt?.includes('下一步') || !JSON.stringify(context).includes(turns[turn][1])) {
      record('unexpected context');
      throw Error('Prediction must use the selected model and latest reply without tools');
    }
    record('predict ' + turn);
    if (turn === 3) {
      const until = Date.now() + 15000;
      while (!fs.existsSync(release) && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 40));
      record('late');
    }
    return reply(model, turns[turn][2]);
  };
}
delete process.env.PI_HALO_PI_PATH;
const sdk = JSON.stringify(pathToFileURL(resolvePiSdkEntry()).href);
fs.writeFileSync(env.PI_HALO_PI_PATH, [
  'export * from ' + sdk + ';',
  'import * as sdk from ' + sdk + ';',
  'import fs from "node:fs";',
  'import { createAssistantMessageEventStream } from ' + JSON.stringify(import.meta.resolve('@earendil-works/pi-ai')) + ';',
  install.toString(),
  'export async function createAgentSessionRuntime(...args) {',
  '  const runtime = await sdk.createAgentSessionRuntime(...args);',
  '  install(runtime, createAssistantMessageEventStream, ...' + JSON.stringify([turns,callsFile,release]) + ', fs);',
  '  return runtime;',
  '}',
].join('\n'));

const results = path.resolve('test/results');
fs.mkdirSync(results, { recursive:true });
let app;
try {
  app = await launchElectronApp({fixture,profile,env,source});
  const {send,evaluate} = app;
  const ui = (fn,...args) => evaluate('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')');
  const snapshot = () => ui(async () => (await window.halo.snapshotView()).data);
  const click = async selector => {
    let point;
    await waitUntil(async () => {
      point = await ui(s => {
        const el = document.querySelector(s);
        if (!el?.checkVisibility() || el.disabled) return;
        el.scrollIntoView({block:'nearest',behavior:'instant'});
        const rect = el.getBoundingClientRect(), x = rect.x + rect.width/2, y = rect.y + rect.height/2;
        return el.contains(document.elementFromPoint(x,y)) && {x,y};
      },selector);
      return point;
    },'Cannot click ' + selector);
    for (const type of ['mousePressed','mouseReleased']) await send('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
  };
  const key = async (key,windowsVirtualKeyCode,modifiers=0) => {
    for (const type of ['keyDown','keyUp']) await send('Input.dispatchKeyEvent',{
      type,key,code:key === 'a' ? 'KeyA' : key,windowsVirtualKeyCode,modifiers,
      ...(key === 'Enter' && type === 'keyDown' ? {text:'\r'} : {}),
    });
  };
  const type = text => send('Input.insertText',{text});
  const value = () => ui(() => document.querySelector('#input').value);
  const hasHint = index => ui(v => document.querySelector('#input').placeholder.includes(v), turns[index][2]);
  const waitForHint = async index => {
    await waitUntil(() => hasHint(index),'Missing prediction after turn ' + index);
    assert.equal(await value(), '');
    assert.equal((await snapshot()).messages.filter(m => m.role === 'user').length, index + 1);
  };
  const resize = async (width,height,theme) => {
    await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
    await ui(t => { document.documentElement.dataset.theme = t; },theme);
    await delay(400);
    assert.deepEqual(await ui(() => [innerWidth,innerHeight,document.documentElement.dataset.theme]),[width,height,theme]);
  };
  const capture = async name => {
    const shot = await send('Page.captureScreenshot',{format:'png'});
    fs.writeFileSync(path.join(results, 'next-prompt-' + name + '.png'), Buffer.from(shot.result.data,'base64'));
  };
  await send('Page.bringToFront');
  await waitUntil(() => ui(async () => (await window.halo.getState()).data?.model?.id === 'lead' &&
    !document.querySelector('#btnSend')?.disabled), 'Offline lead model not ready');
  await resize(1150,830,'dark');
  await click('#input');
  await type(turns[0][0]);
  await key('Enter',13);
  await waitForHint(0);
  assert.equal((await snapshot()).state.usage.input, 10, 'One chat plus one prediction');
  assert.equal((await ui(async () => (await window.halo.usageSummary(30)).data)).totals.calls, 2);
  assert.ok(!fs.readFileSync((await snapshot()).state.sessionFile, 'utf8').includes(turns[0][2]));
  for (const [theme,width,height] of [['dark',1150,830],['light',520,600]]) {
    await resize(width,height,theme);
    assert.ok(await hasHint(0));
    await capture(theme);
    assert.ok(await ui(() => {
      const input = document.querySelector('#input'), rect = input.getBoundingClientRect();
      return input.matches(':placeholder-shown') && getComputedStyle(input,'::placeholder').color !== getComputedStyle(input).color &&
        input.scrollHeight <= input.clientHeight + 1 && input.scrollWidth <= input.clientWidth + 1 &&
        rect.bottom <= innerHeight && input.contains(document.elementFromPoint(rect.x + 20,rect.y + 20));
    }), 'Suggestion should be faint, visible and unclipped in ' + theme);
  }

  await click('#input');
  await key('Tab',9,8);
  assert.equal(await value(),'');
  assert.ok(await hasHint(0), 'Shift+Tab must leave the suggestion alone');
  await click('#input');
  await key('Tab',9);
  assert.equal(await value(),turns[0][2]);
  assert.equal(await ui(() => document.activeElement === document.querySelector('#input')),true);
  assert.deepEqual(calls(), ['chat 0','predict 0']);
  await type('，也测一下空文件');
  assert.equal(await value(),turns[1][0]);
  await key('Enter',13);
  await waitForHint(1);
  await key('Escape',27);
  assert.equal(await hasHint(1),false);
  await key('Tab',9);
  assert.equal(await value(),'');
  await click('#input');
  await type(turns[2][0]);
  await key('Enter',13);
  await waitForHint(2);

  await send('Input.imeSetComposition',{text:'搜索',selectionStart:2,selectionEnd:2});
  assert.equal(await hasHint(2),false);
  assert.equal(await value(),'搜索');
  await send('Input.imeSetComposition',{text:'',selectionStart:0,selectionEnd:0});
  assert.equal(await value(),'');
  await type('@');
  assert.equal(await hasHint(2),false);
  await key('Tab',9);
  assert.match(await value(), /^@".*Atlas" $/);
  await key('a',65,2);
  await type('/hel');
  await key('Tab',9);
  assert.equal(await value(),'/help ');
  await key('a',65,2);
  await type(turns[3][0]);
  await key('Enter',13);
  await waitUntil(() => calls().includes('predict 3'),'Late prediction did not start');
  await type(turns[4][0]);
  fs.writeFileSync(release,'');
  await waitUntil(() => calls().includes('late'),'Late prediction did not resolve');
  await delay(250);
  assert.equal(await value(),turns[4][0]);
  assert.equal(await hasHint(3),false);
  await key('Enter',13);
  await waitForHint(4);
  await resize(1150,830,'light');
  await click('#nextPromptAccept');
  assert.equal(await value(),turns[4][2]);
  assert.equal(await hasHint(4),false);
  const previous = (await snapshot()).state.sessionId;
  await click('#btnChatNewSession');
  await waitUntil(async () => (await snapshot()).state.sessionId !== previous &&
    await ui(() => !document.querySelector('#chat').hasAttribute('aria-busy')), 'Failed to open new chat');
  assert.equal(await hasHint(4),false);
  assert.equal(await value(),'');

  await click('#btnSettings');
  await click('#settingsModal .set-nav[data-pane=login]');
  await delay(400);
  assert.equal(await ui(() => document.querySelector('#nextPromptEnabled').checked),true);
  await capture('settings');
  await click('#nextPromptEnabled');
  assert.equal(await ui(() => document.querySelector('#nextPromptEnabled').checked),false);
  await click('#settingsModal [data-close]');
  await waitUntil(() => ui(() => document.querySelector('#settingsModal').hidden),'Settings did not close');
  await click('#input');
  await type(turns[5][0]);
  await key('Enter',13);
  await waitUntil(() => ui(v => document.querySelector('#messages').innerText.includes(v),turns[5][1]),'Reply missing with suggestions off');
  await delay(1200);
  assert.equal(await hasHint(5),false);
  assert.deepEqual(calls(), ['chat 0','predict 0','chat 1','predict 1','chat 2','predict 2','chat 3','predict 3','late','chat 4','predict 4','chat 5']);
  await app.close();
  app = null;
  console.log('PASS real Pi + Electron next prompt, Tab draft, Escape, mention and command priority, delayed input, session isolation and opt-out');
} finally {
  if (app) await app.stop();
  else fs.rmSync(fixture,{recursive:true,force:true,maxRetries:3});
}
