// Isolated real SDK runtimes, Electron and streamed replies from a loopback
// provider. No account, internet connection or model credit is required.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { launchElectronApp, waitUntil } from '../helpers/electron-app.mjs';

const rounds = Number(process.env.HALO_ENDURANCE_ROUNDS || 4);
assert.ok(Number.isInteger(rounds) && rounds > 0 && rounds <= 200);
const fixture = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'halo-endurance-')));
const dir = name => { const p=path.join(fixture,name); fs.mkdirSync(p); return p; };
const profile=dir('profile'), agent=dir('agent');
const workspaces=Array.from({length:8}, (_,i)=>dir('Work-'+i));
const blank=dir('Blank');
const system=process.env.SystemRoot || 'C:/Windows';
const env={SystemRoot:system,WINDIR:system,ComSpec:path.join(system,'System32/cmd.exe'),
  PATH:[path.join(system,'System32'),path.join(system,'System32/WindowsPowerShell/v1.0')].join(path.delimiter),
  USERPROFILE:fixture,HOME:fixture,LOCALAPPDATA:dir('local'),APPDATA:dir('roaming'),TEMP:fixture,TMP:fixture,
  PI_CODING_AGENT_DIR:agent,PI_OFFLINE:'1',NO_PROXY:'*',GH_CONFIG_DIR:dir('gh'),GIT_CONFIG_NOSYSTEM:'1',
  GIT_CONFIG_GLOBAL:path.join(fixture,'gitconfig'),GIT_TERMINAL_PROMPT:'0'};
fs.writeFileSync(env.GIT_CONFIG_GLOBAL,'');
const waiting = new Map();
const issues = [];
const server=http.createServer(async (req,res)=>{
  try {
    assert.equal(req.method,'POST');
    assert.equal(req.url,'/v1/chat/completions');
    let raw=''; for await (const part of req) raw+=part;
    const body=JSON.parse(raw);
    const user=JSON.stringify(body.messages.filter(m=>m.role==='user'));
    const owners=user.match(/WORKSPACE_[0-7]/g) || [];
    assert.equal(owners.length,1,'mixed or repeated user messages');
    const owner=owners[0];
    assert.ok(!waiting.has(owner),'duplicated request');
    res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'});
    const chunk=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({
      id:owner,object:'chat.completion.chunk',model:'local',created:1,choices:[{index:0,delta,finish_reason}],
    })+'\n\n');
    chunk({role:'assistant',content:'BEGIN_'+owner+'\n\n'});
    waiting.set(owner,()=>{
      for(let n=0;n<80;n++) chunk({content:'段落 '+n+' 中文 abcdefghijklmnopqrstuvwxyz.\n\n'});
      chunk({content:'END_'+owner}); chunk({},'stop'); res.end('data: [DONE]\n\n');
    });
  } catch(error) { issues.push(error.message); res.writeHead(400); res.end(); }
});
let app, switches=0;
const start=performance.now();
const ui=expression=>app.evaluate(expression);
const groupFor = folder => `[...document.querySelectorAll('#projList .project-group')].find(g=>g.querySelector('.project-toggle span').textContent===${JSON.stringify(path.basename(folder))})`;
async function project(folder, action) {
  const wanted=JSON.stringify(path.basename(folder));
  const group=groupFor(folder);
  const button=`${group}?.querySelector('${action}')`;
  await waitUntil(()=>ui(`!!${button}`),'Missing '+action+' in '+folder);
  if (action==='.project-conversation-name') {
    await ui(`${group}.querySelector('.project-toggle[aria-expanded=false]')?.click()`);
    await waitUntil(()=>ui(`${button}?.checkVisibility() && !${group}.querySelector('.project-conversations').getAnimations().length`),'Hidden conversation '+folder);
  }
  await ui(`(()=>{const target=${button};target.scrollIntoView({block:'nearest'});target.click()})()`);
  await waitUntil(()=>ui(`window.halo.getState().then(r=>r.ok && r.data.cwd.endsWith(${wanted}) && document.querySelector('#conversationWaiting').hidden && document.querySelector('#chatWorkspace').textContent.includes(${wanted}))`),'Did not finish switching to '+folder);
  switches++;
}
async function sample() {
  await app.send('HeapProfiler.collectGarbage');
  const heap=(await app.send('Runtime.getHeapUsage')).result;
  const {documents,nodes,jsEventListeners}=(await app.send('Memory.getDOMCounters')).result;
  const liveElements=await ui('document.querySelectorAll("*").length');
  return {switches,documents,nodes,liveElements,jsEventListeners,heapMiB:+(heap.usedSize/1048576).toFixed(2)};
}
async function check(i) {
  await project(workspaces[i], '.project-conversation-name');
  await waitUntil(()=>ui(`document.querySelector('#messages').textContent.includes('END_WORKSPACE_${i}')`),'Missing reply '+i);
  const actual=await ui("document.querySelector('#messages').textContent");
  assert.deepEqual([...new Set(actual.match(/WORKSPACE_[0-7]/g))],['WORKSPACE_'+i]);
  assert.equal(await ui("document.querySelector('#input').value"),'');
}
try {
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const model={baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',api:'openai-completions',apiKey:'fixture-only',
    models:[{id:'local',name:'Local',contextWindow:32000,maxTokens:4096}]};
  fs.writeFileSync(path.join(agent,'models.json'),JSON.stringify({providers:{'halo-local':model}}));
  fs.writeFileSync(path.join(agent,'settings.json'),JSON.stringify({defaultProvider:'halo-local',defaultModel:'local'}));
  fs.writeFileSync(path.join(profile,'halo-settings.json'),JSON.stringify({cwd:blank,modelKey:'halo-local/local',
    projects:[blank,...workspaces].map(cwd=>({cwd})),globalProxy:{mode:'direct'}}));
  app=await launchElectronApp({fixture,profile,env});
  const put = value => ui(`(()=>{const input=document.querySelector('#input');input.value=${JSON.stringify(value)};input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await put('未落盘的草稿');
  for (const [i,folder] of workspaces.entries()) {
    await project(folder, '.project-new');
    assert.equal(await ui("document.querySelector('#input').value"),'');
    await put('WORKSPACE_'+i);
    await ui("document.querySelector('#btnSend').click()");
    await waitUntil(()=>waiting.has('WORKSPACE_'+i) || issues.length,'Provider never received '+i);
    assert.deepEqual(issues,[]);
  }
  assert.equal(waiting.size,8);
  // The unsent draft has no history row. New chat resumes the existing empty session.
  await project(blank, '.project-new');
  assert.equal(await ui("document.querySelector('#input').value"),'未落盘的草稿');
  const running = () => ui(`[...document.querySelectorAll('#projList .project-toggle .folder-running')]
    .filter(n=>n.checkVisibility()).map(n=>n.parentElement.querySelector('span').textContent).sort()`);
  const firstGroup = groupFor(workspaces[0]);
  await waitUntil(async ()=>(await running()).length===8,'Background folder indicators missing');
  assert.deepEqual(await running(),workspaces.map(folder=>path.basename(folder)));
  await ui(`(()=>{const fold=${firstGroup}.querySelector('.conversation-fold'); if(fold.getAttribute('aria-expanded')==='true')fold.click()})()`);
  const folded = () => ui(`${firstGroup}.querySelector('.project-conversations').hidden`);
  await waitUntil(folded,'Folder did not fold');
  assert.ok((await running()).includes('Work-0'));
  assert.equal(await ui("document.querySelector('#input').value"),'未落盘的草稿');
  const shot=await app.send('Page.captureScreenshot',{format:'png',clip:{x:0,y:44,width:246,height:270,scale:1}});
  fs.writeFileSync(path.join(fixture,'running-folders.png'),Buffer.from(shot.result.data,'base64'));
  waiting.get('WORKSPACE_7')();
  await waitUntil(async ()=>(await running()).length===7,'Completed project retained indicator');
  assert.deepEqual(await running(),workspaces.slice(0,7).map(folder=>path.basename(folder)));
  assert.equal(await folded(),true);
  for (const finish of [...waiting.values()].slice(0,7).reverse()) finish();
  await waitUntil(()=>ui("window.halo.projectsList().then(r=>r.data.filter(p=>p.sessions?.some(s=>!s.running)).length===8)"),'Background tasks did not complete');
  await waitUntil(async ()=>(await running()).length===0,'Stale running folder badges');
  assert.equal(await folded(),true);
  console.log('PASS running folder indicators survive folding and clear independently');
  const metrics=[];
  for (let round=0;round<rounds;round++) {
    for (let i=0;i<8;i++) await check(i);
    await project(blank, '.project-new');
    assert.equal(await ui("document.querySelector('#input').value"),'未落盘的草稿');
    if (round === 0 || (round+1) % 5 === 0 || round === rounds-1) metrics.push(await sample());
  }
  // Compare like-for-like samples after GC on the same blank workspace.
  // Use medians on long runs to ignore a single pending paint or menu refresh.
  fs.mkdirSync('test/results',{recursive:true});
  fs.writeFileSync('test/results/workspace-endurance.json',JSON.stringify({rounds,switches,metrics},null,2));
  if (metrics.length >= 6) {
    for (const key of ['nodes', 'jsEventListeners', 'heapMiB']) {
      const median = rows => rows.map(row => row[key]).sort((a, b) => a - b)[1];
      const first = median(metrics.slice(0, 3)), last = median(metrics.slice(-3));
      const limit = key === 'heapMiB' ? first + 8 : first * 1.25;
      assert.ok(last <= limit, key + ' grew from ' + first + ' to ' + last + ' after GC');
    }
  }
  await app.close(); app=null;
  app=await launchElectronApp({fixture,profile,env});
  assert.equal(await ui("document.querySelector('#input').value"),'');
  for (let i=0;i<8;i++) await check(i);
  assert.deepEqual(issues,[]);
  await app.close(); app=null;
  console.log(JSON.stringify({fixture,parallel:waiting.size,switches,metrics,seconds:+((performance.now()-start)/1000).toFixed(1)}));
  console.log('PASS parallel tasks, background completion, draft eviction, repeated workspace switching and restart');
} catch(error) {
  console.error({fixture,switches,requests:waiting.size,issues});
  if(app) console.error(await ui("document.querySelector('#toasts').textContent+' / '+document.querySelector('#messages').textContent.slice(-160)").catch(()=>null));
  throw error;
} finally {
  server.closeAllConnections(); server.close();
  await app?.stop();
}
