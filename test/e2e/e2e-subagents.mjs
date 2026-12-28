// Exercise the real renderer with offline Pi events and an isolated application profile.
// No model is called. The coordinator's execution and controls have separate native tests.
/* global document, window, getComputedStyle, innerWidth, innerHeight */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { launchElectronApp, waitUntil } from '../helpers/electron-app.mjs';

assert.ok(!process.env.HALO_PACKAGED_EXE, 'This test requires the offline source bootstrap');
const fixture = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'halo-subagents-')));
const folder = name => { const dir = path.join(fixture, name); fs.mkdirSync(dir); return dir; };
const agent = folder('agent'), profile = folder('profile'), project = folder('Atlas');
const system = process.env.SystemRoot || 'C:/Windows';
const env = {
  USERPROFILE:fixture, HOME:fixture, TMP:fixture, TEMP:fixture, APPDATA:folder('roaming'), LOCALAPPDATA:folder('local'),
  PI_CODING_AGENT_DIR:agent, PI_OFFLINE:'1', PI_HALO_PI_PATH:path.resolve('test/fixtures/pi-sdk.js'),
  GH_CONFIG_DIR:folder('gh'), GIT_CONFIG_GLOBAL:path.join(fixture,'gitconfig'), GIT_CONFIG_NOSYSTEM:'1', GIT_TERMINAL_PROMPT:'0',
  ...(process.platform === 'win32' ? {
    SystemRoot:system, WINDIR:system, ComSpec:path.join(system,'System32/cmd.exe'),
    PATH:[path.dirname(process.execPath),path.join(system,'System32'),path.join(system,'System32/WindowsPowerShell/v1.0')].join(path.delimiter),
  } : { PATH:'/usr/bin:/bin', DISPLAY:process.env.DISPLAY, XAUTHORITY:process.env.XAUTHORITY }),
};
fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');
fs.writeFileSync(path.join(agent,'auth.json'), '{}');
fs.writeFileSync(path.join(profile,'halo-settings.json'), JSON.stringify({
  cwd:project, projects:[{cwd:project}], splashed:true, globalProxy:{mode:'direct'},
}));
const source = path.join(fixture,'bootstrap.cjs');
fs.writeFileSync(source, [
  "const {app} = require('electron');",
  "app.on('session-created', s => s.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']}, (_, done) => done({cancel:true})));",
  "Object.defineProperty(globalThis, 'fetch', {configurable:true, get:()=>async()=>{throw Error('Offline subagent UI fixture');},set:()=>{}});",
  'import(' + JSON.stringify(pathToFileURL(path.resolve('src/main/main.mjs')).href) + ').catch(e=>{console.error(e);process.exitCode=1;});',
].join('\n'));

const results = path.resolve('test/results');
fs.mkdirSync(results, {recursive:true});
const panel = '.turn > details.subagent-panel';
const summary = panel + ' > summary.subagent-summary';
const running = '.subagent-job[data-job-id="layout"]';
const failed = '.subagent-job[data-job-id="audit"]';
const done = '.subagent-job[data-job-id="index"]';
const toolName = 'delegate_tasks', toolCallId = 'review-atlas';
const roleNames = {research:'调研', plan:'规划', design:'设计', implement:'开发', debug:'排障',
  test:'测试', review:'评审', docs:'文档', general:'通用'};
const tasks = [
  {role:'design',title:'优化资料库的筛选布局',model:'openai/gpt-5.4',files:['src/library/filters.ts','src/library/panel.css'],
    instruction:'在窄窗口保留关键筛选项和清空操作，并核对键盘焦点顺序。'},
  {role:'review',title:'检查导入失败后的恢复流程',model:'anthropic/claude-sonnet-4-6',files:[],
    instruction:'核对重复导入、空目录以及中途取消时的提示，列出需要补测的场景。'},
  {role:'implement',title:'整理全文搜索索引',model:'openai/gpt-5.4-mini',files:['src/search/build-index.ts'],
    instruction:'合并重复文档记录，并保留每个来源的最近更新时间。'},
];
const text = value => [{type:'text',text:value}];
const usage = { input:1800, output:620, cacheRead:700, totalTokens:3120, cost:{total:.018} };

let app;
try {
  app = await launchElectronApp({fixture, profile, env, source});
  const { send, evaluate } = app;
  const ui = (fn,...args) => evaluate('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')');
  const dispatch = event => ui(e => window.__haloDispatch(e), event);
  const update = jobs => dispatch({type:'tool_execution_update',toolName,toolCallId,partialResult:{details:{subagents:jobs}}});
  const restore = view => ui(v => window.__haloRestoreView(v), view);
  const resize = async (width,height,theme) => {
    await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
    await ui(t => { document.documentElement.dataset.theme = t; }, theme);
    await delay(400);
    assert.deepEqual(await ui(() => [innerWidth,innerHeight,document.documentElement.dataset.theme]),[width,height,theme]);
  };
  const point = async selector => {
    const position = await ui(s => {
      const el = document.querySelector(s);
      if (!el?.checkVisibility() || el.disabled) return null;
      const r = el.getBoundingClientRect(), x = r.left + r.width/2, y = r.top + r.height/2;
      return el.contains(document.elementFromPoint(x,y)) ? {x,y} : null;
    }, selector);
    assert.ok(position, 'Missing or obstructed control: ' + selector);
    return position;
  };
  const click = async selector => {
    const position = await point(selector);
    for (const type of ['mousePressed','mouseReleased']) {
      await send('Input.dispatchMouseEvent',{type,...position,button:'left',clickCount:1});
    }
  };
  const checkRoles = async (scope, expected = tasks.map(job => job.role)) => {
    const badges = await ui(s => [...document.querySelectorAll(s + ' .subagent-role[data-role]')].map(el => {
      const svg = el.querySelector('svg');
      return {role:el.dataset.role, text:el.textContent, color:getComputedStyle(el).color, shape:svg?.innerHTML,
        visible:svg?.checkVisibility() && svg.getBoundingClientRect().width > 0};
    }),scope);
    const roles = badges.map(b => b.role);
    if (scope === summary) assert.deepEqual(roles.sort(), [...expected].sort(), 'Wrong roles in collapsed summary');
    else assert.deepEqual(roles, expected, 'Task badges should follow job order');
    for (const badge of badges) {
      assert.ok(badge.visible && badge.shape && badge.text.includes(roleNames[badge.role]), 'Role needs its icon and label: ' + badge.role);
    }
    assert.equal(new Set(badges.map(b => b.color)).size, expected.length, 'Distinct role colors');
    assert.equal(new Set(badges.map(b => b.shape)).size, expected.length, 'Distinct role icons');
  };
  const screenshot = async name => {
    await delay(300);
    const overflow = await ui(() => [...document.querySelectorAll('#messages,.subagent-panel,.subagent-summary,.subagent-body,.subagent-job,.subagent-form,.subagent-head,.subagent-result')]
      .filter(el => el.checkVisibility() && el.scrollWidth > el.clientWidth + 1).map(el => el.className || el.id));
    assert.deepEqual(overflow, [], 'Horizontal overflow in ' + name);
    await point(summary);
    const shot = await send('Page.captureScreenshot',{format:'png'});
    fs.writeFileSync(path.join(results,'subagents-' + name + '.png'),Buffer.from(shot.result.data,'base64'));
  };
  await send('Page.bringToFront');
  await waitUntil(() => ui(() => !!window.__haloDispatch && !!window.__haloRestoreView), 'Renderer did not initialise');
  await resize(1150,830,'dark');
  const state = await ui(async () => (await window.halo.getState()).data);
  assert.ok(state?.sessionId && state.ready, 'Offline session not ready');
  const start = Date.now() - 45000;
  const user = {role:'user',timestamp:start-3000,content:text('请把资料库的筛选、导入和搜索一起优化，完成后汇总改动。')};
  const call = {role:'assistant',timestamp:start,content:[{type:'toolCall',id:toolCallId,name:toolName,arguments:{tasks}}]};
  const base = {state:{...state,isStreaming:false},messages:[user]};
  const jobs = [
    {...tasks[0],id:'layout',status:'running',attempt:1,startedAt:start,steps:[
      {id:'read',tool:'read',label:'src/library/filters.ts',status:'completed',startedAt:start,endedAt:start+3200},
      {id:'edit',tool:'edit',label:'src/library/panel.css',status:'running',startedAt:start+5500},
    ]},
    {...tasks[1],id:'audit',status:'failed',attempt:1,startedAt:start,endedAt:start+9200,steps:[],error:'模型服务暂时不可用，请稍后重试。'},
    {...tasks[2],id:'index',status:'completed',attempt:1,startedAt:start,endedAt:start+24600,steps:[],usage,
      result:'已合并同一路径下的重复记录，按更新时间保留最新索引。'},
  ];
  await restore(base);
  await dispatch({type:'agent_start'});
  await dispatch({type:'tool_execution_start',toolName,toolCallId,args:{tasks},stepAt:start});
  await waitUntil(() => ui(s => document.querySelector(s)?.checkVisibility(),summary),'No delegation summary');
  await checkRoles(summary); // Before the first progress event.
  await update(jobs);
  await checkRoles(summary);
  assert.ok(await ui(s => {
    const card = document.querySelector(s);
    const header = card.querySelector('summary').textContent;
    return !card.open && !card.querySelector('.subagent-body').checkVisibility() &&
      header.includes('3 项任务') && ['进行中','失败','已完成','用时'].every(label => header.includes(label)) &&
      !document.querySelector('.tool[data-tool="delegate_tasks"]');
  },panel),'The summary should stand alone and start collapsed');
  await screenshot('collapsed');
  await click(summary);
  await checkRoles('.subagent-job');
  assert.ok(await ui((s,job) => {
    const row = document.querySelector(s);
    return row.querySelector('.subagent-title').textContent === job.title &&
      row.querySelector('.subagent-model').textContent.includes(job.model) &&
      row.querySelector('.subagent-instruction').textContent === job.instruction &&
      job.files.every(file => row.querySelector('.subagent-files').textContent.includes(file)) &&
      row.querySelectorAll('.subagent-step').length === 2 && row.querySelector('.subagent-time').textContent;
  },running,jobs[0]), 'Missing task metadata, steps or elapsed time');
  await screenshot('expanded');
  await point(running + ' .subagent-stop');
  await point(running + ' .subagent-instruct');
  assert.ok(await ui(s => document.querySelector(s + ' .subagent-error').textContent.includes('暂时不可用'),failed));
  await ui(s => document.querySelector(s).scrollIntoView({block:'nearest',behavior:'instant'}),failed + ' .subagent-retry');
  await point(failed + ' .subagent-retry');

  await resize(520,600,'light');
  await checkRoles('.subagent-job');
  await ui(s => {
    document.querySelector('.subagent-body').scrollTop = 0;
    document.querySelector(s).scrollIntoView({block:'nearest',behavior:'instant'});
  }, summary);
  await point(running + ' .subagent-stop');
  await click(running + ' .subagent-instruct');
  const draft = '保留上次选择的文件类型，清空后回到全部。';
  await send('Input.insertText',{text:draft});
  jobs[0].steps[1] = {...jobs[0].steps[1],status:'completed',endedAt:start+26000};
  jobs[0].steps.push({id:'check',tool:'read',label:'检查键盘焦点顺序',startedAt:start+27000,status:'running'});
  await update(jobs);
  assert.ok(await ui((s,value) => {
    const input = document.querySelector(s + ' .subagent-form textarea');
    return input.closest('details').open && document.activeElement === input && input.value === value &&
      input.selectionStart === value.length && document.querySelectorAll(s + ' .subagent-step').length === 3;
  },running,draft), 'An incoming progress update disturbed the instruction draft or closed the panel');
  await ui(s => document.querySelector(s).scrollIntoView({block:'nearest',behavior:'instant'}),summary);
  await point(running + ' .subagent-send');
  await point(running + ' .subagent-stop');
  await screenshot('short');
  for (const type of ['keyDown','keyUp']) await send('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  assert.ok(await ui(s => document.querySelector(s + ' .subagent-form').hidden &&
    document.querySelector(s + ' .subagent-instruct') === document.activeElement &&
    document.querySelector('#btnSend').classList.contains('streaming'),running), 'Escape should dismiss only the instruction form');
  await click(summary);
  await update(jobs);
  assert.equal(await ui(s => document.querySelector(s).open,panel), false, 'Progress must respect a collapsed panel');

  // Restore a background turn midway through the tool and continue on the same toolCallId.
  const active = {...base, state:{...state,isStreaming:true},messages:[user,call],startedAt:start,
    activeTools:{[toolCallId]:toolName},subagentProgress:{[toolCallId]:jobs},toolTimings:{[toolCallId]:{start}}};
  await restore(active);
  await delay(350);
  await click(summary);
  assert.equal(await ui(s => document.querySelectorAll(s+' .subagent-step').length,running),3);
  await point(running + ' .subagent-instruct');
  const end = Date.now();
  const rows = Array.from({length:30},(_,i) => '目录 ' + (i+1) + '　已核对更新时间，并移除重复条目。');
  const finalJobs = [
    {...jobs[0], status:'completed',endedAt:end,usage,result:'筛选条件已整理，窄窗口可直接清空。<thinking>fixture-hidden</thinking>',
      steps:jobs[0].steps.map(step => step.endedAt ? step : {...step,status:'completed',endedAt:end})},
    jobs[1],
    {...jobs[2],result:[...rows,'src/' + 'long-file-name-'.repeat(15) + '.ts','全部目录已核对。'].join('\n')},
  ];
  await dispatch({type:'tool_execution_end',toolName,toolCallId,stepAt:end,isError:false,
    result:{content:text('fixture-raw-result'),details:{subagents:finalJobs}}});
  await dispatch({type:'agent_end'});
  const finished = () => ui(s => {
    const card = document.querySelector(s);
    return document.querySelectorAll(s).length === 1 && card.closest('.turn.complete') &&
      !card.classList.contains('running') && !card.closest('.process-group') &&
      card.querySelectorAll('[data-job-id][data-status="completed"]').length === 2 &&
      !card.textContent.includes('fixture-hidden') && !document.querySelector('#messages').textContent.includes('fixture-raw-result') &&
      document.querySelector('.turn-cost')?.textContent.includes('$0.0360');
  },panel);
  assert.ok(await finished(),'The restored stream lost its final results, isolation or per-turn cost');
  assert.ok(await ui(s => document.querySelector(s).open,panel),'Finishing the tool lost its open state');
  await resize(1150,830,'dark');
  const result = {role:'toolResult',toolName,toolCallId,timestamp:end,subagents:finalJobs,content:text('fixture-raw-result')};
  const answer = {role:'assistant',timestamp:end+1000,content:text('筛选布局和搜索索引已更新。导入恢复检查遇到服务错误，可以单独重试。')};
  await restore({...base,messages:[user,call,result,answer],turnTimings:{[user.timestamp]:{start,end:end+1000}}});
  await delay(350);
  assert.ok(await finished(),'Saved tool results did not restore into their own disclosure with the same usage');
  assert.equal(await ui(s => document.querySelector(s).open,panel),false);
  await checkRoles(summary);
  await click(summary);
  await checkRoles('.subagent-job');
  await screenshot('history');
  await point(failed + ' .subagent-retry');
  assert.ok(await ui(s => document.querySelector(s + ' .subagent-usage').textContent.includes('Token') &&
    document.querySelector(s + ' .subagent-result').textContent.includes('窄窗口') &&
    !document.querySelector('.subagent-stop:not([hidden]), .subagent-instruct:not([hidden])'),running),
  'History is missing usage/results or still offers active operations');
  const longText = done + ' .subagent-result';
  assert.ok(await ui(s => {
    const result = document.querySelector(s), body = result.closest('.subagent-body');
    result.scrollIntoView({block:'center',behavior:'instant'});
    return [body,result].every(el => el.scrollHeight > el.clientHeight + 1 &&
      /auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollWidth <= el.clientWidth + 1);
  },longText),'Long reports should wrap and scroll inside the delegation');
  await send('Input.dispatchMouseEvent',{type:'mouseWheel',...await point(longText),deltaX:0,deltaY:110});
  await waitUntil(() => ui(s => document.querySelector(s).scrollTop > 0,longText),'The report did not take wheel input');
  assert.ok(await ui(s => {
    const result = document.querySelector(s);
    result.scrollTop = result.scrollHeight;
    return result.scrollHeight - result.scrollTop <= result.clientHeight + 1 && result.textContent.endsWith('全部目录已核对。');
  },longText),'The end of the child report is unreachable');
  const showHistory = async (prompt, items) => {
    const message = {...user,content:text(prompt)};
    const request = {...call,content:[{...call.content[0],arguments:{tasks:items}}]};
    const subagents = items.map((item,index) => ({...item,id:'saved-' + index,status:'completed',startedAt:start,endedAt:end}));
    await restore({...base,messages:[message,request,{...result,subagents}]});
    assert.equal(await ui(s => document.querySelector(s).open,panel),false);
  };
  // Old recordings have neither an explicit role argument nor a role on the job.
  await resize(1150,830,'light');
  await showHistory('请查一下应用启动时偶发崩溃的原因。',[
    {title:'排查启动崩溃',instruction:'从启动日志定位异常。'},
  ]);
  await checkRoles(summary,['debug']);
  const single = await ui(s => document.querySelector(s).innerText,summary);
  assert.match(single,/排查启动崩溃/);
  assert.doesNotMatch(single,/1\s*项任务|已完成\s*1/);
  await screenshot('legacy');
  await click(summary);
  await checkRoles('.subagent-job',['debug']);

  const titles = ['调研资料库导入流程与兼容旧版目录结构所需的变更范围，整理边界情况和对现有用户的影响',
    '规划迁移步骤','设计导入界面','实现合并逻辑','排查索引异常','覆盖中断恢复','审查变更','补充迁移手册','整理交付清单'];
  const roles = Object.keys(roleNames);
  await resize(520,600,'light');
  await showHistory('请核对这次迁移的影响范围。',[{role:'research',title:titles[0],instruction:titles[0]}]);
  await checkRoles(summary,['research']);
  await screenshot('single-short');
  await showHistory('分工完成资料库改版，保留旧数据并补充升级说明。',
    roles.map((role,index) => ({role,title:titles[index],instruction:titles[index]})));
  assert.ok(await ui(s => {
    const header = document.querySelector(s);
    const visible = [...header.querySelectorAll('.subagent-role[data-role]')].filter(el => el.checkVisibility());
    return visible.length > 0 && visible.length <= 3 && /\+\s*\d+/.test(header.textContent);
  },summary),'An oversized group should summarize additional roles');
  await screenshot('roles-short');
  await click(summary);
  await checkRoles('.subagent-job',roles);
  await ui(s => document.querySelector(s).scrollIntoView({block:'nearest',behavior:'instant'}),summary);
  await screenshot('roles-expanded-short');
  await resize(1150,830,'dark');
  await checkRoles('.subagent-job',roles);
  await ui(s => document.querySelector(s).scrollIntoView({block:'nearest',behavior:'instant'}),summary);
  await screenshot('roles');
  await app.close();
  app = null;
  console.log('PASS subagent rendering, live controls, draft retention, history, nested scrolling and turn cost');
} finally {
  if (app) await app.stop();
  else fs.rmSync(fixture,{recursive:true,force:true,maxRetries:3});
}
