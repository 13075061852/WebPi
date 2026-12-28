// Full Electron -> Pi -> tool -> result -> persisted history. Only inference is deterministic.
/* global document, window */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolvePiSdkEntry } from '../../src/main/pi-runtime.mjs';
import { launchElectronApp, waitUntil } from '../helpers/electron-app.mjs';

assert.ok(!process.env.HALO_PACKAGED_EXE, 'This test requires the offline source bootstrap');
const fixture = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'halo-subagent-flow-')));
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
fs.writeFileSync(path.join(profile,'halo-settings.json'), JSON.stringify({
  cwd:project, projects:[{cwd:project}], defaultModel:'fixture/lead', splashed:true, globalProxy:{mode:'direct'},
}));
const source = path.join(fixture,'bootstrap.cjs');
fs.writeFileSync(source, [
  "const {app} = require('electron');",
  "app.on('session-created', s => s.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']}, (_, done) => done({cancel:true})));",
  "Object.defineProperty(globalThis, 'fetch', {configurable:true, get:()=>async()=>{throw Error('Offline subagent UI fixture');},set:()=>{}});",
  'import(' + JSON.stringify(pathToFileURL(path.resolve('src/main/main.mjs')).href) + ').catch(e=>{console.error(e);process.exitCode=1;});',
].join('\n'));

const modelIds = ['lead','writer','watch','review','verify'];
fs.writeFileSync(path.join(agent,'models.json'), JSON.stringify({providers:{
  fixture:{baseUrl:'http://127.0.0.1:1/v1',api:'openai-completions',apiKey:'offline',
    models:modelIds.map(id => ({id,name:id,contextWindow:32000,maxTokens:4096}))},
}}));
fs.writeFileSync(path.join(agent,'settings.json'),JSON.stringify({defaultProvider:'fixture',defaultModel:'lead'}));

// Serialised into the temporary SDK wrapper. The real tool consumes each control
// IPC. Only a successful retry releases the writer, without a timer or polling file.
function install(runtime, createAssistantMessageEventStream) {
  const reply = (model, part) => ({
    role:'assistant', api:model.api, provider:model.provider, model:model.id, timestamp:Date.now(),
    content:[part], stopReason:part.type === 'toolCall' ? 'toolUse' : 'stop',
    usage:{input:5,output:3,totalTokens:8,cacheRead:0,cacheWrite:0,
      cost:{input:.001,output:.002,cacheRead:0,cacheWrite:0,total:.003}},
  });
  const tool = (id,name,args) => ({type:'toolCall',id,name,arguments:args});
  const text = value => ({type:'text',text:value});
  const task = (title,model,files=[]) => ({title,instruction:title,model:'fixture/'+model,files});
  const tasks = [
    {...task('编写验收清单','writer',['review.txt']),role:'docs'}, task('检查旧版页面','watch'),
    task('复核兼容性','review'), {...task('核对清单内容','verify',['review.txt']),role:'test'},
  ];
  let stage = 0, stopped = false, retried = false;
  const gate = Promise.withResolvers();
  runtime.session.agent.streamFunction = (model,context) => {
    const stream = createAssistantMessageEventStream();
    const previous = JSON.stringify(context.messages.at(-1));
    let part;
    if (stage === 0) part = tool('models','list_agent_models',{});
    else if (stage === 1 && previous.includes('fixture/writer')) part = tool('batch','delegate_tasks',{tasks});
    else if (stage === 2 && ['清单已保存','兼容性已复核','清单已核对','cancelled'].every(v => previous.includes(v))) {
      part = text('已汇总子任务并核对验收清单。');
    } else part = text('未收到预期的工具结果。');
    stage++;
    const output = reply(model,part);
    stream.push({type:'start',partial:{...output,content:[]}});
    if (part.type === 'text') stream.push({type:'text_delta',contentIndex:0,delta:part.text,partial:output});
    stream.push({type:'done',reason:output.stopReason,message:output});
    return stream;
  };
  runtime.services.modelRuntime.completeSimple = async (model,{messages},{signal}) => {
    const latest = messages.at(-1);
    if (model.id === 'watch') return new Promise((_,reject) => signal.addEventListener('abort',() => {
      stopped = true; reject(signal.reason);
    },{once:true}));
    if (model.id === 'review') {
      if (!retried) { retried = true; throw Error('Simulated unavailable model'); }
      if (!stopped) throw Error('Stop did not reach the provider');
      gate.resolve();
      return reply(model,text('兼容性已复核'));
    }
    if (model.id === 'writer') {
      if (messages.length === 1) { await gate.promise; return reply(model,text('已生成初稿')); }
      if (latest.role === 'user') return reply(model,tool('save','project_write',{path:'review.txt',content:latest.content}));
      if (latest.role === 'toolResult' && !latest.isError) return reply(model,text('清单已保存'));
    }
    if (model.id === 'verify') {
      if (messages.length === 1) return reply(model,tool('read','project_read',{path:'review.txt'}));
      if (!latest.isError && JSON.stringify(latest.content).includes('键盘焦点')) return reply(model,text('清单已核对'));
    }
    throw Error('Unexpected subagent request');
  };
}

delete process.env.PI_HALO_PI_PATH;
const sdk = JSON.stringify(pathToFileURL(resolvePiSdkEntry()).href);
fs.writeFileSync(env.PI_HALO_PI_PATH, [
  'export * from ' + sdk + ';',
  'import * as sdk from ' + sdk + ';',
  'import { createAssistantMessageEventStream } from ' + JSON.stringify(import.meta.resolve('@earendil-works/pi-ai')) + ';',
  install.toString(),
  'export async function createAgentSessionRuntime(...args) {',
  '  const runtime = await sdk.createAgentSessionRuntime(...args);',
  '  install(runtime, createAssistantMessageEventStream);',
  '  return runtime;',
  '}',
].join('\n'));

let app;
const ui = (fn,...args) => app.evaluate('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')');
const launch = async () => {
  app = await launchElectronApp({fixture,profile,env,source});
  await app.send('Page.bringToFront');
  await app.send('Emulation.setDeviceMetricsOverride',{width:1150,height:830,deviceScaleFactor:1,mobile:false});
  await waitUntil(() => ui(async () => (await window.halo.getState()).data?.model?.id === 'lead' &&
    !document.querySelector('#btnSend')?.disabled), 'Offline lead model not ready');
};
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
  for (const type of ['mousePressed','mouseReleased']) {
    await app.send('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
  }
};
const snapshot = () => ui(async () => (await window.halo.snapshotView()).data);
const summary = '.subagent-panel > summary';
const statuses = expected => waitUntil(() => ui(value =>
  [...document.querySelectorAll('.subagent-job')].map(row => row.dataset.status).join() === value,expected),
'Expected job states ' + expected);
const finalView = async () => {
  await waitUntil(() => ui(() => document.querySelector('.turn.complete > .subagent-panel') &&
    document.querySelector('.turn-cost')?.textContent.includes('$0.0270') &&
    document.querySelector('#messages').innerText.includes('已汇总子任务并核对验收清单。')), 'Final turn, costs or parent report missing');
  await statuses('completed,cancelled,completed,completed');
  const view = await snapshot();
  const jobs = view.messages.find(m => m.toolName === 'delegate_tasks')?.subagents;
  const roles = ['docs','review','review','test'];
  assert.deepEqual(jobs.map(j => j.role), roles);
  assert.deepEqual(await ui(() => [...document.querySelectorAll('.subagent-job .subagent-role')].map(el => el.dataset.role)), roles);
  assert.ok(await ui(() => document.querySelector('.subagent-summary [data-role="review"]')?.textContent.includes('×2')));
  assert.deepEqual(jobs.map(j => [j.modelId,j.status,j.attempt,j.usageCalls.length]),[
    ['writer','completed',1,3],['watch','cancelled',1,0],['review','completed',2,1],['verify','completed',1,2],
  ]);
  assert.equal(view.state.usage.input,45);
  assert.deepEqual(view.subagentProgress,{});
  return view;
};

try {
  await launch();
  await click('#input');
  await app.send('Input.insertText',{text:'请分工完成验收清单和兼容性检查，最后汇总。'});
  await click('#btnSend');
  await statuses('running,running,failed,waiting');
  await click(summary);
  const progress = (await snapshot()).subagentProgress.batch;
  const row = model => '.subagent-job[data-job-id="' + progress.find(job => job.modelId === model).id + '"] ';
  const addition = '确认键盘焦点可以到达清空筛选按钮。';
  await click(row('writer') + '.subagent-instruct');
  await app.send('Input.insertText',{text:addition});
  await click(row('writer') + '.subagent-send');
  await waitUntil(async () => (await snapshot()).subagentProgress?.batch[0].instruction.includes(addition),
    'The instruction did not reach the main process');
  await click(row('watch') + '.subagent-stop');
  await statuses('running,cancelled,failed,waiting');
  await click(row('review') + '.subagent-retry');
  const completed = await finalView();
  assert.equal(fs.readFileSync(path.join(project,'review.txt'),'utf8'), addition);
  const file = completed.state.sessionFile;
  assert.ok(path.resolve(file).startsWith(agent + path.sep), 'Session escaped the fixture');
  const entries = fs.readFileSync(file,'utf8').trim().split('\n').map(line => JSON.parse(line));
  const saved = entries.filter(entry => entry.message?.toolName === 'delegate_tasks');
  assert.equal(saved.length,1);
  assert.deepEqual(saved[0].message.details.subagents.map(j => j.id),progress.map(j => j.id));
  await app.close();
  app = null;

  // Rebuild everything from disk, without an injected view or a warm session pool.
  await launch();
  const restored = await finalView();
  assert.equal(restored.state.sessionId,completed.state.sessionId);
  await click(summary);
  assert.ok(await ui(v => document.querySelector('.subagent-instruction').textContent.includes(v) &&
    document.querySelector('.subagent-body').innerText.includes('清单已核对'),addition));
  const usage = await ui(async () => (await window.halo.usageSummary(30)).data);
  assert.equal(usage.sessions,1);
  assert.deepEqual([usage.totals.calls,usage.totals.totalTokens,usage.totals.cost],[9,72,.027]);
  await app.close();
  app = null;
  console.log('PASS real Pi + Electron: parent delegation, control IPC, file ordering, child reports, cost and cold restart');
} finally {
  if (app) await app.stop();
  else fs.rmSync(fixture,{recursive:true,force:true,maxRetries:3});
}
