/**
 * E2E render test: boots the real Electron app, then injects synthetic
 * pi event streams through window.__haloDispatch and captures screenshots.
 * Verifies the full renderer pipeline without depending on network/model access.
 */
import { spawn } from "node:child_process";
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync, mkdirSync } from "node:fs";
import net from 'node:net';
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from 'node:url';

const probe = net.createServer();
await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
const PORT = probe.address().port;
await new Promise(resolve => probe.close(resolve));
const fixture = mkdtempSync(path.join(tmpdir(), 'halo-timeline-'));
const agent = path.join(fixture, 'agent'), profile = path.join(fixture, 'profile'), workspace = path.join(fixture, 'workspace');
for (const directory of [agent, profile, workspace]) mkdirSync(directory);
writeFileSync(path.join(agent, 'auth.json'), '{}');
writeFileSync(path.join(profile, 'halo-settings.json'), JSON.stringify({ cwd: workspace, projects: [{ cwd: workspace }], splashed: true }));
writeFileSync(path.join(fixture, 'gitconfig'), '');
writeFileSync(path.join(fixture, 'npmrc'), '');
const bootstrap = path.join(fixture, 'bootstrap.cjs');
writeFileSync(bootstrap, `
Object.defineProperty(globalThis, 'fetch', { configurable: true, get: () => async () => { throw Error('Network disabled by timeline regression'); }, set: () => {} });
const { app, session } = require('electron');
const { ModelRuntime } = require(process.env.PI_HALO_PI_PATH);
const create = ModelRuntime.create;
ModelRuntime.create = async (...args) => {
  const runtime = await create(...args);
  const getModels = runtime.getAvailable;
  runtime.getAvailable = async () => [...await getModels(), {provider:'openai-codex', id:'fixture-price',
    contextWindow:100000, cost:{input:10,output:50,cacheRead:1,cacheWrite:12.5}}];
  return runtime;
};
app.once('ready', () => session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, callback) => callback({ cancel: true })));
import(${JSON.stringify(pathToFileURL(path.resolve('src/main/main.mjs')).href)}).catch(error => { console.error(error); process.exitCode = 1; });
`);
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/(?:TOKEN|SECRET|PASSWORD|API_KEY|CREDENTIAL|ELECTRON_RUN_AS_NODE|PROXY|^GIT_|^GH_|^GCM_|^SSH_|^NODE_OPTIONS$)/i.test(key)));
Object.assign(env, {
  USERPROFILE: fixture, HOME: fixture, APPDATA: path.join(fixture, 'roaming'), LOCALAPPDATA: path.join(fixture, 'local'),
  XDG_CONFIG_HOME: path.join(fixture, 'config'), XDG_CACHE_HOME: path.join(fixture, 'cache'), GH_CONFIG_DIR: path.join(fixture, 'gh'),
  GIT_CONFIG_GLOBAL: path.join(fixture, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: '',
  GCM_CREDENTIAL_STORE: 'plaintext', GCM_PLAINTEXT_STORE_PATH: path.join(fixture, 'empty-gcm-store'), GCM_INTERACTIVE: 'never',
  NPM_CONFIG_USERCONFIG: path.join(fixture, 'npmrc'), TEMP: fixture, TMP: fixture, NO_PROXY: '*',
  PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1', PI_HALO_PI_PATH: path.resolve('test/fixtures/pi-sdk.js'),
});
const electron = spawn(
  process.platform === "win32" ? "node_modules/electron/dist/electron.exe" : "node_modules/.bin/electron",
  [bootstrap, `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`],
  { stdio: ["ignore", "pipe", "pipe"], env, windowsHide: true }
);
electron.stdout.on("data", () => {});
electron.stderr.on("data", () => {});
electron.on("exit", (c) => console.log("electron exited", c));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function findMainPage() {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const main = list.find((t) => t.type === "page" && t.url.endsWith("index.html"));
      if (main) return main;
    } catch {}
    await sleep(500);
  }
  throw new Error("main window not found");
}

const main = await findMainPage();
console.log("connected:", main.title);
const ws = new WebSocket(main.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let msgId = 0;
const pending = new Map();
const consoleLogs = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
    consoleLogs.push(m.params.args.map((a) => a.value ?? a.description).join(" "));
  }
};
function send(method, params = {}, sessionId) {
  return new Promise((res) => {
    const id = ++msgId;
    pending.set(id, res);
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
}
async function evalJS(expression) {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error("page exception: " + JSON.stringify(r.result.exceptionDetails).slice(0, 400));
  return r.result?.result?.value;
}
async function screenshot(file) {
  const r = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(file, Buffer.from(r.result.data, "base64"));
  console.log("saved", file);
}

await send("Runtime.enable");
await send("Page.enable");

// wait for the app + debug hook
let ready = false;
for (let i = 0; i < 30; i++) {
  try { ready = await evalJS("!!window.__haloDispatch"); } catch {}
  if (ready) break;
  await sleep(500);
}
if (!ready) throw new Error("__haloDispatch not available");
console.log("app ready, injecting scenarios...");

// make the layout deterministic for the shot
await evalJS(`
  document.body.classList.add('enter');
`);


try {
 await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
 await send('Page.bringToFront');
 await sleep(1200);
 const live=await evalJS(`(()=>{
 const d=window.__haloDispatch; d({type:'agent_start'});
 const waiting=document.querySelector('.turn-status-text');
 const placeholder={visible:waiting.checkVisibility(),animation:getComputedStyle(waiting).animationName,
   gradient:getComputedStyle(waiting).backgroundImage,hasTimer:!!document.querySelector('.turn-status-meta')};
 const checks=[], start=Date.now()-75000;
 for(let i=0;i<7;i++){
 if(i===0||i===3){
 const message={role:'assistant',content:[{type:'text',text:'阶段进度 '+i}]};
 d({type:'message_start',message});d({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:'阶段进度 '+i}});d({type:'message_end',message});
 }
 const stepAt=i<3?start+i*30000:Date.now();
 d({type:'tool_execution_start',stepAt,toolCallId:'compact-'+i,toolName:'read',args:{path:'file-'+i}});
 // Leave the seventh tool running, so its delayed updates can arrive after
 // another tool starts without changing which step is newest.
 if(i!==6)d({type:'tool_execution_end',stepAt:stepAt+(i<3?3000:0),toolCallId:'compact-'+i,isError:i===2,result:{content:[{type:'text',text:'result '+i}]}});
 const turn=document.querySelector('.turn');
 const last=turn.lastElementChild;
 checks.push({rows:turn.querySelectorAll(':scope > .tool, :scope > .tool-history').length,
   total:turn.querySelectorAll('.tool').length,latest:[...turn.querySelectorAll('.tool-arg')].at(-1)?.textContent,
   empty:!!turn.querySelector('.tool-history .process-body:empty'),groups:turn.querySelectorAll('.tool-history').length,
   label:last.querySelector('.step-summary')?.textContent});
 }
 const turn=document.querySelector('.turn');
 return {checks,placeholder,statusAtTop:!!turn.querySelector('.turn-status')?.checkVisibility(),texts:turn.querySelectorAll(':scope > .md').length,
   groups:[...turn.querySelectorAll('.tool-history')].map(group=>({count:group.querySelectorAll('.tool').length,afterText:group.previousElementSibling.matches('.md'),open:group.open}))};
 })()`);
 assert.equal(live.checks[0].groups,0,'The first visible step must not create an empty history fold');
 for(const [index,step] of live.checks.entries()){
   assert.equal(step.rows,index<3?1:2,'One visible row per block of consecutive steps');
   assert.equal(step.total,index+1);
   assert.equal(step.latest,'file-'+index);
   assert.equal(step.empty,false);
 }
 assert.equal(live.checks[2].label,'已读取文件 3 次');
 assert.match(live.checks[6].label,/读取\s+file-6/);
 assert.ok(!live.statusAtTop && live.texts===2);
 assert.ok(live.placeholder.visible && !live.placeholder.hasTimer);
 assert.equal(live.placeholder.animation,'statusTextFlow');
 assert.ok(live.placeholder.gradient.includes('linear-gradient'));
 assert.equal(await evalJS("document.querySelector('.step-duration').textContent"),'用时 1分钟 3秒');
 assert.deepEqual(live.groups,[{count:3,afterText:true,open:false},{count:4,afterText:true,open:false}]);
 const active=await evalJS(`(()=>{
 const d=window.__haloDispatch,turn=document.querySelector('.turn'),older=turn.querySelector('.tool.running');
 d({type:'tool_execution_start',toolCallId:'active-animation',toolName:'bash',args:{command:'echo animation'}});
 const latest=[...turn.querySelectorAll('.tool')].at(-1);
 d({type:'tool_execution_update',toolCallId:'compact-6',partialResult:{content:[{type:'text',text:'late progress'}]}});
 const updated=older.querySelector('.tool-out').textContent;
 for(let i=0;i<2;i++)d({type:'tool_execution_end',toolCallId:'compact-6',result:{content:[{type:'text',text:'late result'}]}});
 const status=turn.querySelector('.turn-status-text'),summary=turn.querySelector('.tool-history.is-running .step-summary');
 return {count:turn.querySelectorAll('.tool-history .tool').length,same:latest===turn.querySelector('.tool.running'),
   label:summary.textContent,visible:summary.checkVisibility(),header:status.checkVisibility(),updated,ended:older.querySelector('.tool-out').textContent};
 })()`);
 assert.deepEqual(active,{count:8,same:true,label:'运行 echo animation',visible:true,
   header:false,updated:'late progress',ended:'late result'});
 await screenshot('test/shot-progress-folds.png');
 const durations = () => evalJS("[...document.querySelectorAll('.step-duration')].map(el=>el.textContent)");
 const beforeTick=await durations();
 await sleep(1200);
 const afterTick=await durations();
 assert.equal(afterTick[0],beforeTick[0]);
 assert.notEqual(afterTick[1],beforeTick[1],'Only the active group keeps counting');
 await evalJS(`window.__haloDispatch({type:'tool_execution_end',toolCallId:'active-animation',result:{content:[]}})`);
 const stopped=await durations();
 await sleep(600); // A status ticker must not change the completed summary.
 assert.deepEqual(await durations(),stopped);
 assert.deepEqual(await evalJS(`[...document.querySelectorAll('.tool-history .step-summary')].map(el=>el.textContent)`),
   ['已读取文件 3 次','已执行 5 个步骤']);
 const ended=await evalJS(`(()=>{
 const d=window.__haloDispatch;
 const message={role:'assistant',content:[{type:'text',text:'最终完成'}]};d({type:'message_start',message});d({type:'message_end',message});
 d({type:'agent_settled'});
 const turn=document.querySelector('.turn');
 return {visible:turn.querySelectorAll(':scope > .tool').length,archived:turn.querySelectorAll('.process-group .tool').length,open:turn.querySelector('.process-group').open,nested:turn.querySelectorAll('.tool-history').length,active:turn.querySelectorAll('.is-running').length,final:turn.querySelector(':scope > .md')?.textContent,progress:turn.querySelectorAll('.process-body > .md').length};
 })()`);
 if(ended.visible!==0||ended.archived!==8||ended.open||ended.nested||ended.active||ended.final!=='最终完成'||ended.progress!==2)throw Error(JSON.stringify(ended));

 // Restore an in-flight session: completed history remains folded, the real
 // newest step is visible in the summary and the original card keeps updating.
 const running={state:{ready:true,isStreaming:true,sessionId:'timeline-restore',cwd:workspace},seq:20,startedAt:Date.now()-5000,activeTools:{restored:'bash'},messages:[
   {role:'user',content:[{type:'text',text:'恢复执行过程'}]},
   {role:'assistant',content:[{type:'text',text:'阶段进度'},{type:'toolCall',id:'history',name:'read',arguments:{path:'history.txt'}}]},
   {role:'toolResult',toolCallId:'history',content:[{type:'text',text:'saved result'}]},
   {role:'assistant',content:[{type:'toolCall',id:'restored',name:'bash',arguments:{command:'restored command'}}]},
 ]};
 await evalJS('window.__haloRestoreView('+JSON.stringify(running)+')');
 assert.deepEqual(await evalJS(`(()=>{const group=document.querySelector('.tool-history');return [group.open,group.querySelector('.step-summary').textContent,group.querySelectorAll('.tool.done').length];})()`),[false,'运行 restored command',1]);
 const thought=await evalJS(`(()=>{
 const d=window.__haloDispatch,turn=document.querySelector('.turn'),restored=turn.querySelector('.tool.running');
 d({type:'tool_execution_end',toolCallId:'restored',result:{content:[{type:'text',text:'restored result'}]}});
 d({type:'message_start',message:{role:'assistant',content:[]}});
 d({type:'message_update',assistantMessageEvent:{type:'thinking_delta',delta:'分析下一步'}});
 d({type:'message_update',assistantMessageEvent:{type:'thinking_delta',delta:'，确认结果'}});
 const group=turn.querySelector('.tool-history');
 return {tools:turn.querySelectorAll(':scope > .tool, :scope > .think').length,thinking:group.querySelectorAll('.think').length,
   archived:group.querySelectorAll('.tool').length,updated:restored.querySelector('.tool-out').textContent,
   same:group.querySelectorAll('.tool')[1]===restored,open:group.open || group.querySelector('.think').open};
 })()`);
 assert.deepEqual(thought,{tools:0,thinking:1,archived:2,updated:'restored result',same:true,open:false});
 await sleep(300);
 assert.equal(await evalJS("document.querySelector('.turn').innerText.includes('分析下一步')"),false);
 await evalJS("document.querySelector('.tool-history > summary').click(); document.querySelector('.think > summary').click()");
 await sleep(280);
 assert.equal(await evalJS("document.querySelector('.think-body').innerText.trim()"),'分析下一步，确认结果');
 await evalJS("document.querySelector('.think > summary').click();document.querySelector('.tool-history > summary').click()");
 // The final assistant message repeats already streamed thinking. It must
 // close the same node rather than restoring a second copy.
 const thinkingEnd=await evalJS(`(()=>{
 const d=window.__haloDispatch,turn=document.querySelector('.turn'),thinking=turn.querySelector('.tool-history .think');
 d({type:'message_end',message:{role:'assistant',content:[{type:'thinking',thinking:'分析下一步，确认结果'}]}});
 const preserved=turn.querySelector('.tool-history .think')===thinking&&!thinking.open;
 d({type:'tool_execution_start',toolCallId:'after-thinking',toolName:'read',args:{path:'after-thinking.txt'}});
 return {preserved,visible:turn.querySelectorAll(':scope > .tool').length,thinking:turn.querySelectorAll('.think').length,archived:turn.querySelectorAll('.tool-history .think').length,latest:turn.querySelector('.tool-history .step-summary').textContent};
 })()`);
 assert.deepEqual(thinkingEnd,{preserved:true,visible:0,thinking:1,archived:1,latest:'读取 after-thinking.txt'});
 await evalJS(`(()=>{const d=window.__haloDispatch;d({type:'tool_execution_end',toolCallId:'after-thinking',result:{content:[]}});d({type:'message_start',message:{role:'assistant',content:[]}});d({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:'最终答复'}});})()`);
 assert.deepEqual(await evalJS(`(()=>{const turn=document.querySelector('.turn');return {visible:turn.querySelectorAll(':scope > .tool').length,texts:turn.querySelectorAll(':scope > .md').length};})()`),{visible:0,texts:2});
 await evalJS(`(()=>{const d=window.__haloDispatch;d({type:'message_end',message:{role:'assistant',content:[{type:'text',text:'最终答复'}]}});d({type:'agent_settled'});})()`);
 assert.deepEqual(await evalJS(`(()=>{const turn=document.querySelector('.turn');return {visible:turn.querySelectorAll(':scope > .tool, :scope > .think').length,tools:turn.querySelectorAll('.process-body > .tool').length,thinking:turn.querySelectorAll('.process-body > .think').length,groups:turn.querySelectorAll('.process-group').length,open:turn.querySelector('.process-group').open,final:turn.querySelector(':scope > .md').textContent};})()`),{visible:0,tools:3,thinking:1,groups:1,open:false,final:'最终答复'});
 await evalJS('window.__haloRestoreView('+JSON.stringify({...running,state:{...running.state,isStreaming:false},activeTools:{}})+')');
 assert.deepEqual(await evalJS(`(()=>{const turn=document.querySelector('.turn');return {visible:turn.querySelectorAll(':scope > .tool').length,tools:turn.querySelectorAll('.process-body > .tool').length,open:turn.querySelector('.process-group').open,complete:turn.classList.contains('complete')};})()`),{visible:0,tools:2,open:false,complete:true});
 console.log('PASS newest execution step remains visible through updates, thinking and live restore; history and completed turns stay folded');

 // Commands are simulated SDK events; test native disclosure and details in
 // the real window, without executing any of the command strings.
 mkdirSync('test/results',{recursive:true});
 await send('Page.bringToFront');
 await send('Emulation.setDeviceMetricsOverride',{width:1120,height:830,deviceScaleFactor:1,mobile:false});
 // Restoring concurrent tools must preserve wall time, including completed
 // thinking before a tool and an in-flight thought after the last tool.
 const base=Date.now()-94000;
 const timed={...running,startedAt:base,activeTools:{},toolTimings:{},
   messages:[{role:'user',timestamp:base,content:[{type:'text',text:'整理项目文档，并检查目录和预览效果。'}]}]};
 const addSteps=(prefix,count,at,description)=>{
   const calls=Array.from({length:count},(_,i)=>({type:'toolCall',id:prefix+i,
     ...(i%2?{name:'bash',arguments:{command:'git status --short'}}:{name:'read',arguments:{path:'docs/intro.md'}})}));
   timed.messages.push({role:'assistant',timestamp:at,content:[{type:'text',text:description}]},
     {role:'assistant',timestamp:at+1000,content:[{type:'thinking',thinking:'核对文件列表',stepTiming:{start:at+2000,end:at+12000}},...calls]});
   for (const [i,call] of calls.entries()) {
     const start=at+12000+i*1000, end=start+5000;
     timed.toolTimings[call.id]={start,end};
     timed.messages.push({role:'toolResult',timestamp:end,toolCallId:call.id,durationMs:5000,content:[]});
   }
 };
 addSteps('a',3,base,'我会先梳理文档目录，检查首页和各章节之间的链接。');
 addSteps('b',7,base+28000,'目录已经整理好，接下来检查预览里的标题层级和图片显示。');
 timed.partial={role:'assistant',timestamp:base+60000,content:[
   {type:'thinking',thinking:'检查预览窗口',stepTiming:{start:base+61000}}]};
 await evalJS('window.__haloRestoreView('+JSON.stringify(timed)+')');
 await evalJS("document.documentElement.dataset.theme='dark'");
 await sleep(450);
 assert.deepEqual(await evalJS(`[...document.querySelectorAll('.tool-history')].map(group=>[
   group.querySelector('.step-summary').textContent,group.open,group.querySelectorAll('.think').length,
   group.classList.contains('is-running')])`),[['已执行 3 个步骤',false,1,false],['已执行 7 个步骤',false,2,true]]);
 assert.equal((await durations())[0],'用时 17秒');
 assert.equal(await evalJS("document.querySelector('.turn').innerText.includes('检查预览窗口')"),false);
 assert.equal(await evalJS("document.querySelector('.tool-elapsed').textContent"),'5.0秒');
 await screenshot('test/results/steps-timed.png');
 timed.partial.content[0].stepTiming.end=base+90000;
 timed.partial.content.push({type:'text',text:'预览已核对。'});
 await evalJS('window.__haloRestoreView('+JSON.stringify(timed)+')');
 await evalJS("window.__haloDispatch("+JSON.stringify({type:'message_end',message:timed.partial})+")");
 assert.deepEqual(await durations(),['用时 17秒','用时 1分钟']);
 assert.deepEqual(await evalJS("[document.querySelectorAll('.think').length,document.querySelectorAll('.tool-history').length,document.querySelectorAll('.turn > .think').length]"),[3,2,0]);
 await evalJS("window.__haloDispatch({type:'agent_settled'})");
 assert.equal(await evalJS("document.querySelectorAll('.turn.complete > .process-group:not([open]) .think').length"),3);
 // With no adjacent tools, keep the thought accessible in its own closed
 // disclosure. Use event times even if the renderer gets both deltas at once.
 const solo=await evalJS(`(()=>{
   const d=window.__haloDispatch, stepAt=Date.now()-3000;
   d({type:'agent_start'});
   d({type:'message_start',message:{role:'assistant',content:[]}});
   d({type:'message_update',stepAt,assistantMessageEvent:{type:'thinking_delta',delta:'检索目录'}});
   const turn=document.querySelector('.turn:not(.complete)'), group=turn.querySelector('.tool-history');
   const hidden=!group.open && !group.querySelector('.think').open && !turn.innerText.includes('检索目录');
   d({type:'message_update',stepAt:stepAt+3000,assistantMessageEvent:{type:'text_delta',delta:'已核对'}});
   const row=[hidden,group.querySelector('.step-summary').textContent,group.querySelector('.step-duration').textContent];
   d({type:'agent_settled'});
   return row;
 })()`);
 assert.deepEqual(solo,[true,'已思考','用时 3秒']);
 console.log('PASS restored step timing, overlapping calls, folded thinking and no duplicates after message_end');
 const scene={...running,activeTools:{},messages:[{role:'user',content:[{type:'text',text:'生成一份公司介绍模板，从官网查找品牌素材。'}]}]};
 await evalJS('window.__haloRestoreView('+JSON.stringify(scene)+')');
 const summary='.tool-history > summary';
 const query='阿里巴巴集团 中文官网 媒体资料库 图片 园区照片 logo 历史里程碑 1999 2003 2009 使命 愿景 公司简介 电商 云计算 最新品牌资料 下载';
 await evalJS(`(()=>{
   document.documentElement.dataset.theme='light';
   const d=window.__haloDispatch;
   const commands=['Get-Location','git status --short','Get-ChildItem assets','Get-Content README.md','Get-ChildItem docs','Get-Command node','node --version','Get-ChildItem -Recurse -File assets'];
   for (const [i,command] of commands.entries()) {
     d({type:'tool_execution_start',toolCallId:'cmd'+i,toolName:i%2?'powershell':'bash',args:{command}});
     d({type:'tool_execution_end',toolCallId:'cmd'+i,result:{content:[{type:'text',text:'结果 '+i}]}});
   }
   const message={role:'assistant',content:[{type:'text',text:'我会结合现有模板和官网实景图，制作一套 16:9 中文演示文稿。'}]};
   d({type:'message_start',message});d({type:'message_end',message});
   d({type:'tool_execution_start',toolCallId:'web1',toolName:'web_search',args:{query:'品牌资料'}});
   d({type:'tool_execution_end',toolCallId:'web1',result:{content:[]}});
   d({type:'tool_execution_start',toolCallId:'web2',toolName:'web_search',args:{query:'更新前'}});
   d({type:'tool_execution_update',toolCallId:'web2',args:{query:${JSON.stringify(query)}}});
 })()`);
 const checkRows=async()=>{
   await sleep(360);
   await evalJS("Promise.all(document.querySelector('#layout').getAnimations().map(a=>a.finished.catch(()=>{})))");
   const rows=await evalJS(`[...document.querySelectorAll('${summary}')].map(el=>({
     text:el.querySelector('.step-summary').innerText.trim(),visible:el.checkVisibility(),oneLine:el.offsetHeight<=30,
     timed:el.querySelector('.step-duration').checkVisibility() && el.querySelector('.step-duration').textContent.startsWith('用时 '),
     fits:el.getBoundingClientRect().right<=innerWidth&&el.scrollWidth<=el.clientWidth+1,
     bounds:[el.getBoundingClientRect().left,el.getBoundingClientRect().right,innerWidth,el.scrollWidth,el.clientWidth]
   }))`);
   assert.deepEqual(rows.map(r=>r.text.replace(/\s+/g,' ')),['已运行 8 条命令','联网搜索 '+query]);
   assert.ok(rows.every(r=>r.visible&&r.oneLine&&r.fits&&r.timed),JSON.stringify(rows));
   const layout=await evalJS(`(()=> {
     const center=el=>{const box=el.getBoundingClientRect();return box.top+box.height/2};
     return [...document.querySelectorAll('${summary}')].map(row=>{
       const text=row.querySelector('.step-summary'), arrow=row.querySelector('.process-chevron');
       return {y:center(row), label:center(text), arrow:center(arrow), icon:text.querySelector('svg') && center(text.querySelector('svg')),
         clipped:text.scrollWidth>text.clientWidth, ellipsis:getComputedStyle(text).textOverflow==='ellipsis'};
     });
   })()`);
   // Measure the rotating ::before box directly, including its animation.
   const {root}=(await send('DOM.getDocument')).result;
   const {nodeId}=(await send('DOM.querySelector',{nodeId:root.nodeId,selector:'.tool-history.is-running .step-summary'})).result;
   const spinner=(await send('DOM.describeNode',{nodeId})).result.node.pseudoElements.find(p=>p.pseudoType==='before');
   const {border}=(await send('DOM.getBoxModel',{backendNodeId:spinner.backendNodeId})).result.model;
   layout[1].icon=(border[1]+border[5])/2;
   for (const row of layout) {
     assert.ok([row.label,row.arrow,row.icon].every(y=>Math.abs(y-row.y)<=0.5),JSON.stringify(row));
   }
   assert.equal(layout[0].clipped,false);
   if (await evalJS('innerWidth===520')) assert.ok(layout[1].clipped && layout[1].ellipsis);
   console.log('Step row centers', layout);
   assert.equal(await evalJS("document.querySelector('.turn').innerText.includes('执行过程')"),false);
 };
 await checkRows();
 await screenshot('test/results/steps-folded.png');
 await evalJS(`document.querySelector('${summary}').focus()`);
 for(const type of ['keyDown','keyUp'])await send('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:type==='keyDown'?'\r':''});
 await sleep(350);
 assert.equal(await evalJS("document.querySelectorAll('.tool-history[open] .tool').length"),8);
 assert.equal(await evalJS("document.querySelector('#halo-tooltip')?.matches(':popover-open')"),false,'Opening a group must not cover its first step');
 await evalJS("document.activeElement.blur()");
 await screenshot('test/results/steps-open.png');
 await evalJS("document.querySelector('.tool-history .tool-line').click()");
 await sleep(270);
 assert.equal(await evalJS("document.querySelector('.tool-history .tool-out').innerText.includes('结果 0')"),true);
 await evalJS(`document.querySelector('${summary}').click();document.documentElement.dataset.theme='dark'`);
 await send('Emulation.setDeviceMetricsOverride',{width:520,height:580,deviceScaleFactor:1,mobile:false});
 await checkRows();
 await screenshot('test/results/steps-short.png');
 const done=await evalJS(`(()=>{
   const d=window.__haloDispatch;d({type:'tool_execution_end',toolCallId:'web2',result:{content:[]}});
   const searches=document.querySelectorAll('.step-summary')[1].textContent;
   d({type:'agent_settled'});d({type:'tool_execution_end',toolCallId:'web2',result:{content:[]}});
   return [searches,!!document.querySelector('.step-summary'),document.querySelectorAll('.process-body > .tool').length,document.querySelector('#btnSend').classList.contains('streaming')];
 })()`);
 assert.deepEqual(done,['已联网搜索 2 次',false,10,false]);

 // The final line is for timing, rate and cost only, even after a long run
 // with failed calls. The original results must still be accessible.
 const start=1700000000000;
 const messages=[{role:'user',timestamp:start,content:[{type:'text',text:'检查项目并整理结果'}]}];
 for(let i=0;i<86;i++){
   const id='check-'+i;
   const content=[];
   if(i===1) content.push({type:'thinking',thinking:'核对项目结构和文件内容'},{type:'text',text:'我会在新画布上绘制一辆坦克，沿用上一张的蓝橙配色和像素风格。'});
   const call=i===0 ? {name:'desktop_control',arguments:{action:'open',activity:'打开画图，保留已完成的作品'}}
     : i===2 ? {name:'read',arguments:{path:'设计草稿.md'}} : {name:'bash',arguments:{command:'检查 '+(i+1)}};
   content.push({type:'toolCall',id,...call});
   messages.push({role:'assistant',timestamp:start+3000*i+1000,content},
     {role:'toolResult',timestamp:start+3000*i+2000,toolCallId:id,isError:i===1||i===4,content:[{type:'text',text:'结果 '+i}]});
 }
 messages.push({role:'assistant',timestamp:start+281000,provider:'openai-codex',model:'fixture-price',
   usage:{input:360540,output:6320},content:[{type:'text',text:'项目检查已结束，详细结果可展开查看。'}]});
 const view={state:{...running.state,isStreaming:false},messages,
   turnTimings:{[start]:{start,end:start+281000,outputRate:{tokens:6320,ms:100000,estimated:true}}}};
 await evalJS('window.__haloRestoreView('+JSON.stringify(view)+')');
 for(const [width,height,theme] of [[1120,830,'light'],[520,580,'dark']]){
   await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
   await evalJS(`document.documentElement.dataset.theme='${theme}'`);
   await sleep(350);
   const metrics=await evalJS(`(()=>{
     const head=document.querySelector('.turn.complete > .process-group > summary');
     const parts=[...head.children];
     return {text:head.textContent.trim().replace(/\\s+/g,' '), fields:parts.map(el=>el.getAttribute('class')),
       fits:head.offsetHeight<=30 && head.getBoundingClientRect().right<=innerWidth &&
         [head,...parts].every(el=>el.scrollWidth<=el.clientWidth+1)};
   })()`);
   assert.deepEqual(metrics,{text:'用时 4分钟 41秒 · 约 63.2 token/s约 $3.9214 订阅等效',fields:['process-label','turn-cost','process-chevron'],fits:true});
   await screenshot('test/results/steps-finished-'+theme+'.png');
   await evalJS("document.querySelector('.turn.complete summary').click()");
   await sleep(280);
   const offsets=await evalJS(`(()=>{
     const body=document.querySelector('.turn.complete .process-body');
     const left=selector=>body.querySelector(selector).getBoundingClientRect().left;
     const text=left(':scope > .md p');
     return [left('.tool.done .tool-icon')-text,left('.think-icon')-text,left('.tool.error .tool-icon')-text,
       left('.is-file-tool.done .tool-name')-text,left('.think-preview')-left('.tool.done .tool-name')];
   })()`);
   await screenshot('test/results/steps-history-'+theme+'.png');
   assert.deepEqual(offsets,[0,0,0,0,0],'History icons, file actions and intermediate reply must share a left edge');
   if (theme==='light') await evalJS("document.querySelector('.turn.complete summary').click()");
 }
 assert.deepEqual(await evalJS(`(()=>{const body=document.querySelector('.turn.complete .process-body');
   body.scrollTop=body.scrollHeight;
   return [body.checkVisibility(),body.querySelectorAll('.tool').length,body.querySelectorAll('.tool.error').length,body.scrollTop>0]})()`),[true,86,2,true]);
 console.log('PASS completed summary contains only duration, token rate and cost with expandable results at both widths');
 const pending={...running,partial:{role:'assistant',content:[
   {type:'thinking',thinking:'检查参数',stepTiming:{start:Date.now()-4000}},
   {type:'toolCall',id:'queued',name:'bash',arguments:{command:'not started'}}]}};
 await evalJS('window.__haloRestoreView('+JSON.stringify(pending)+')');
 assert.equal(await evalJS("document.querySelectorAll('.tool.running').length"),1);
 assert.equal(await evalJS("document.querySelectorAll('.tool-history:not([open]) .think.running').length"),1);
 await evalJS(`(()=>{
   const d=window.__haloDispatch;
   d({type:'tool_execution_start',toolCallId:'queued',toolName:'bash',args:{command:'next'}});
   d({type:'tool_execution_end',toolCallId:'queued',result:{content:[]}});
 })()`);
 assert.deepEqual(await evalJS("[document.querySelectorAll('.tool').length,document.querySelector('.step-summary').textContent]"),[3,'运行 restored command']);
 assert.equal(await evalJS("document.querySelectorAll('.think.running').length"),0);
 console.log('PASS command groups, native keyboard disclosure, details, long search, pending calls and out-of-order completion');

 // A long-running desktop launch keeps the original activity and shows the
 // actual waiting reason even before its details are opened.
 await send('Emulation.setDeviceMetricsOverride',{width:1366,height:768,deviceScaleFactor:1,mobile:false});
 const desktopView={...running,activeTools:{},messages:[{role:'user',content:[{type:'text',text:'使用画图工具画一幅插画'}]}]};
 await evalJS('window.__haloRestoreView('+JSON.stringify(desktopView)+')');
 const progress='已找到画图，等待窗口切到前台';
 const stage=await evalJS(`(()=>{
   const d=window.__haloDispatch, toolCallId='launch';
   document.documentElement.dataset.theme='light';
   d({type:'tool_execution_start',toolCallId,toolName:'desktop_control',args:{action:'open',app:'paint',activity:'打开画图，确认画布和画笔'}});
   const update={type:'desktop_progress',toolCallId,message:${JSON.stringify(progress)}};
   d(update);
   d({...update,message:'其他会话'},'another-session');
   d({...update,toolCallId:'other',message:'其他步骤'});
   const card=document.querySelector('.turn > .tool.running');
   return [document.querySelector('.turn-status-text').textContent,card.querySelector('.tool-arg').textContent,
     card.querySelector('.tool-out').textContent,card.querySelector('.tool-details').hidden];
 })()`);
 assert.deepEqual(stage,[progress,'打开画图，确认画布和画笔',progress,true]);
 await sleep(550);
 assert.equal(await evalJS("document.querySelector('.turn-status-text').textContent"),progress);
 await screenshot('test/results/desktop-progress.png');
 await send('Emulation.setDeviceMetricsOverride',{width:520,height:580,deviceScaleFactor:1,mobile:false});
 await evalJS(`document.documentElement.dataset.theme='dark';document.querySelector('.turn > .tool.running .tool-line').click()`);
 await sleep(350);
 assert.equal(await evalJS("document.querySelector('.tool-out').checkVisibility()"),true);
 await screenshot('test/results/desktop-progress-narrow.png');
 const settled=await evalJS(`(()=>{
   const d=window.__haloDispatch,toolCallId='launch';
   const out=document.querySelector('.tool-out'),status=document.querySelector('.turn-status-text');
   d({type:'desktop_progress',toolCallId,message:'<b>检查窗口</b>'.repeat(30)});
   const bounded=!out.querySelector('b') && out.textContent.length<=97 && out.scrollWidth<=out.clientWidth+1 &&
     status.parentElement.scrollWidth<=status.parentElement.clientWidth+1;
   d({type:'tool_execution_end',toolCallId,result:{content:[{type:'text',text:'已打开'}]}});
   d({type:'desktop_progress',toolCallId,message:'过时提示'});
   const cleared=status.textContent!=='过时提示'&&!status.title;
   d({type:'tool_execution_start',toolCallId:'focus',toolName:'desktop_control',args:{action:'focus'}});
   d({type:'desktop_progress',toolCallId:'focus',message:'正在激活目标窗口'});
   const current=document.querySelector('.turn .tool.running');
   const focused=current.querySelector('.tool-out').textContent;
   d({type:'agent_settled'});
   d({type:'desktop_progress',toolCallId:'focus',message:'过时提示'});
   return [bounded,out.textContent,cleared,focused,current.classList.contains('running'),current.querySelector('.tool-out').textContent];
 })()`);
 assert.deepEqual(settled,[true,'已打开',true,'正在激活目标窗口',false,'桌面操作已结束，未收到执行结果']);
 console.log('PASS desktop launch and focus progress, current-session isolation, short window, completion and cancellation');
} finally {ws.close();electron.kill();}
