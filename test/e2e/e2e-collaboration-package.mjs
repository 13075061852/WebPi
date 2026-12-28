// Source or HALO_PACKAGED_EXE. The app, provider adapter, SDK and IPC are real.
// A temporary loopback server supplies only deterministic model responses.
/* global document, window */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { launchElectronApp, waitUntil } from '../helpers/electron-app.mjs';

const mode = process.env.HALO_PACKAGED_EXE ? 'packaged' : 'source';
const temp = fs.realpathSync.native(os.tmpdir());
const fixture = fs.mkdtempSync(path.join(temp, 'halo-collaboration-'));
const profile = path.join(fixture, 'profile'), agent = path.join(fixture, 'agent'), project = path.join(fixture, 'Atlas');
const question = '请分工补充导入清单和检查目录结构，最后汇总。';
const answer = '导入清单已保存，目录结构已核对。还没有验证重复导入。';
const suggestion = '再用两份同名文件测试重复导入';
const tasks = [
  { title:'编写导入清单', instruction:'把导入清单写入 checklist.txt', model:'halo-local/writer', files:['checklist.txt'] },
  { title:'检查目录结构', instruction:'读取 structure.txt 并核对目录', model:'halo-local/reviewer', files:[] },
];
const release = Promise.withResolvers();
const calls = [];
let app, failure;

async function respond(body) {
  const { model, messages, tools = [] } = body;
  const names = tools.map(tool => tool.function.name);
  const last = messages.at(-1), payload = JSON.stringify(last.content);
  const round = messages.filter(m => m.role === 'tool').length;
  const key = model === 'lead' && !tools.length ? 'prediction' : model + '-' + round;
  assert.ok(!calls.includes(key), 'Unexpected duplicate request ' + key);
  calls.push(key);
  if (key === 'prediction') {
    assert.ok(payload.includes(answer) && payload.includes(question));
    assert.ok(!payload.includes('checklist.txt'));
    return suggestion;
  }
  if (model === 'lead') {
    assert.ok(names.includes('delegate_tasks') && names.includes('list_agent_models'));
    if (!round) {
      assert.ok(payload.includes(question));
      return { name:'delegate_tasks', args:{tasks} };
    }
    assert.ok(payload.includes('清单已写入') && payload.includes('目录正确'), 'Both child reports must reach the parent');
    return answer;
  }
  assert.ok(['writer','reviewer'].includes(model));
  assert.ok(names.includes('project_read') && !names.includes('delegate_tasks'));
  assert.equal(names.includes('project_write'), model === 'writer');
  if (!round) {
    assert.ok(payload.includes(tasks.find(t => t.model.endsWith('/' + model)).instruction));
    assert.ok(!payload.includes(question));
    // Hold both requests so that observing two running jobs proves concurrency.
    await release.promise;
    return model === 'writer'
      ? { name:'project_write', args:{path:'checklist.txt', content:'检查重复文件'} }
      : { name:'project_read', args:{path:'structure.txt'} };
  }
  if (model === 'reviewer') assert.ok(payload.includes('目录样本'));
  else assert.ok(payload.includes('已保存'));
  return model === 'writer' ? '清单已写入' : '目录正确';
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    assert.equal(body.stream, true);
    const result = await respond(body);
    const id = 'local-' + body.model + '-' + calls.length;
    res.writeHead(200, {'content-type':'text/event-stream', 'cache-control':'no-cache'});
    const chunk = (delta, finish_reason = null, usage = undefined) => {
      const part = {id, object:'chat.completion.chunk', model:body.model, created:1, choices:[{index:0,delta,finish_reason}], usage};
      res.write('data: ' + JSON.stringify(part) + '\n\n');
    };
    if (typeof result === 'string') chunk({role:'assistant',content:result});
    else chunk({role:'assistant',tool_calls:[{index:0,id:'call-' + body.model,type:'function',
      function:{name:result.name,arguments:JSON.stringify(result.args)}}]});
    chunk({}, typeof result === 'string' ? 'stop' : 'tool_calls', {prompt_tokens:5,completion_tokens:3,total_tokens:8});
    res.end('data: [DONE]\n\n');
  } catch (error) {
    failure ||= error;
    if (!res.headersSent) res.writeHead(400);
    res.end();
  }
});

const ui = (fn,...args) => app.evaluate('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')');
const wait = (check, message) => waitUntil(async () => {
  if (failure) throw failure;
  return check();
}, message);
async function click(selector) {
  let point;
  await wait(async () => {
    point = await ui(s => {
      const el = document.querySelector(s);
      if (!el?.checkVisibility() || el.disabled) return;
      el.scrollIntoView({block:'nearest',behavior:'instant'});
      const r = el.getBoundingClientRect(), x = r.x + r.width/2, y = r.y + r.height/2;
      return el.contains(document.elementFromPoint(x,y)) && {x,y};
    },selector);
    return point;
  }, 'Inaccessible control ' + selector);
  for (const type of ['mousePressed','mouseReleased']) {
    await app.send('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
  }
}

try {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const system = process.env.SystemRoot || 'C:/Windows';
  const env = {
    USERPROFILE:fixture, HOME:fixture, TMP:fixture, TEMP:fixture,
    APPDATA:path.join(fixture,'roaming'), LOCALAPPDATA:path.join(fixture,'local'), GH_CONFIG_DIR:path.join(fixture,'gh'),
    PI_CODING_AGENT_DIR:agent, PI_OFFLINE:'1', NO_PROXY:'*',
    GIT_CONFIG_GLOBAL:path.join(fixture,'gitconfig'), GIT_CONFIG_NOSYSTEM:'1', GIT_TERMINAL_PROMPT:'0',
    ...(process.platform === 'win32' ? {
      SystemRoot:system, WINDIR:system, ComSpec:path.join(system,'System32/cmd.exe'),
      PATH:[path.dirname(process.execPath),path.join(system,'System32'),path.join(system,'System32/WindowsPowerShell/v1.0')].join(path.delimiter),
    } : { PATH:'/usr/bin:/bin', DISPLAY:process.env.DISPLAY, XAUTHORITY:process.env.XAUTHORITY }),
  };
  for (const dir of [profile,agent,project,env.APPDATA,env.LOCALAPPDATA,env.GH_CONFIG_DIR]) fs.mkdirSync(dir);
  fs.writeFileSync(env.GIT_CONFIG_GLOBAL,'');
  fs.writeFileSync(path.join(project,'structure.txt'),'目录样本');
  fs.writeFileSync(path.join(agent,'auth.json'),'{}');
  fs.writeFileSync(path.join(agent,'models.json'),JSON.stringify({providers:{
    'halo-local':{baseUrl:'http://127.0.0.1:' + server.address().port + '/v1', api:'openai-completions', apiKey:'local-fixture-only',
      models:['lead','writer','reviewer'].map(id => ({id,name:id,contextWindow:64000,maxTokens:4096}))},
  }}));
  fs.writeFileSync(path.join(agent,'settings.json'),JSON.stringify({defaultProvider:'halo-local',defaultModel:'lead'}));
  fs.writeFileSync(path.join(profile,'halo-settings.json'),JSON.stringify({
    cwd:project, projects:[{cwd:project}], defaultModel:'halo-local/lead', splashed:true, globalProxy:{mode:'direct'},
  }));
  const launch = async () => {
    app = await launchElectronApp({fixture,profile,env});
    await app.send('Page.bringToFront');
    await app.send('Emulation.setDeviceMetricsOverride',{width:1150,height:800,deviceScaleFactor:1,mobile:false});
    await wait(() => ui(async () => (await window.halo.getState()).data?.model?.id === 'lead' &&
      !document.querySelector('#btnSend')?.disabled), 'Local provider unavailable');
  };
  const summary = '.subagent-panel > summary';
  const snapshot = () => ui(async () => (await window.halo.snapshotView()).data);
  await launch();
  await click('#input');
  await app.send('Input.insertText',{text:question});
  await click('#btnSend');
  await wait(() => calls.includes('writer-0') && calls.includes('reviewer-0') &&
    ui(() => document.querySelectorAll('.subagent-job[data-status="running"]').length === 2), 'Concurrent calls did not arrive');
  assert.equal(await ui(() => document.querySelector('.subagent-panel').open),false);
  await click(summary);
  assert.ok(await ui(() => document.querySelector('.subagent-body').innerText.includes('编写导入清单') &&
    document.querySelector('.subagent-body').innerText.includes('检查目录结构')));
  release.resolve();
  await wait(() => ui((answer,proposal) => document.querySelector('#messages').innerText.includes(answer) &&
    document.querySelector('#input').placeholder === proposal, answer,suggestion), 'Parent report or prediction missing');
  const view = await snapshot();
  const jobs = view.messages.find(m => m.toolName === 'delegate_tasks')?.subagents;
  assert.deepEqual(jobs.map(j => [j.modelId,j.status]),[['writer','completed'],['reviewer','completed']]);
  assert.equal(fs.readFileSync(path.join(project,'checklist.txt'),'utf8'),'检查重复文件');
  assert.equal(await ui(() => document.querySelector('#input').value),'');
  await click('#input');
  for (const type of ['keyDown','keyUp']) await app.send('Input.dispatchKeyEvent',{type,key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  assert.equal(await ui(() => document.querySelector('#input').value),suggestion);
  assert.equal((await snapshot()).messages.filter(m => m.role === 'user').length,1);
  await app.close();
  app = null;
  await launch();
  await wait(() => ui(() => document.querySelectorAll('.subagent-job[data-status="completed"]').length === 2), 'History missing');
  assert.equal((await snapshot()).state.sessionId,view.state.sessionId);
  assert.equal(await ui(() => document.querySelector('.subagent-panel').open),false);
  assert.equal(await ui(() => document.querySelector('#input').value),'');
  await click(summary);
  assert.ok(await ui(() => document.querySelector('.subagent-body').innerText.includes('清单已写入') &&
    document.querySelector('.subagent-body').innerText.includes('目录正确')));
  const usage = await ui(async () => (await window.halo.usageSummary(30)).data);
  assert.deepEqual([usage.sessions,usage.totals.calls,usage.totals.totalTokens],[1,7,56]);
  await app.close();
  app = null;
  if (failure) throw failure;
  assert.equal(calls.length,7);
  console.log('PASS',mode,'real Pi + loopback provider, parallel delegation, file tools, collapsed history, Tab draft and restored usage');
} finally {
  release.resolve();
  try { if (app) await app.stop(); }
  finally {
    if (server.listening) {
      const closed = once(server,'close');
      server.close();
      server.closeAllConnections();
      await closed;
    }
    assert.equal(path.dirname(fixture),temp);
    assert.ok(path.basename(fixture).startsWith('halo-collaboration-'));
    fs.rmSync(fixture,{recursive:true,force:true,maxRetries:8,retryDelay:250});
  }
}
