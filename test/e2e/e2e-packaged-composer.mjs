// Source and staged EXE use the same local streaming provider, actual Pi queue,
// attachment IPC and pointer actions. Only the final timeline is a saved fixture.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { launchElectronApp, waitUntil } from '../helpers/electron-app.mjs';

const fixture = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'halo-composer-release-')));
const folder = name => { const dir = path.join(fixture, name); fs.mkdirSync(dir); return dir; };
const agent = folder('agent'), profile = folder('profile'), project = folder('Atlas');
const system = process.env.SystemRoot || 'C:/Windows';
const env = {
  USERPROFILE:fixture, HOME:fixture, TMP:fixture, TEMP:fixture, APPDATA:folder('roaming'), LOCALAPPDATA:folder('local'),
  PI_CODING_AGENT_DIR:agent, PI_OFFLINE:'1', GIT_CONFIG_GLOBAL:path.join(fixture,'gitconfig'),
  GIT_CONFIG_NOSYSTEM:'1', GIT_TERMINAL_PROMPT:'0', GH_CONFIG_DIR:folder('gh'),
  ...(process.platform === 'win32' ? {
    SystemRoot:system, WINDIR:system, ComSpec:path.join(system,'System32/cmd.exe'),
    PATH:[path.dirname(process.execPath),path.join(system,'System32'),path.join(system,'System32/WindowsPowerShell/v1.0')].join(path.delimiter),
  } : { PATH:'/usr/bin:/bin', DISPLAY:process.env.DISPLAY, XAUTHORITY:process.env.XAUTHORITY }),
};
const file = path.join(fixture,'设计清单.txt'), content = '横版封面 1600 × 900';
fs.writeFileSync(file, content);
fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');
fs.writeFileSync(path.join(agent,'auth.json'), '{}');
const provider = 'halo-fixture', model = 'composer';
let requests = 0, app;
const server = http.createServer((request, response) => {
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') { response.writeHead(404).end(); return; }
  request.resume();
  requests++;
  response.writeHead(200, { 'content-type':'text/event-stream', 'cache-control':'no-cache' });
  const delta = { role:'assistant', content:'正在核对文档目录' };
  response.write('data: ' + JSON.stringify({id:'offline', object:'chat.completion.chunk', created:1, model,
    choices:[{index:0,delta,finish_reason:null}]}) + '\n\n');
  // Stay in the original request until the user withdraws the queue and aborts.
});
server.on('connect', (_request, socket) => socket.destroy());
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  fs.writeFileSync(path.join(agent,'models.json'), JSON.stringify({providers:{
    [provider]:{baseUrl:'http://127.0.0.1:' + port + '/v1',api:'openai-completions',apiKey:'offline',
      models:[{id:model,name:'Atlas',input:['text','image'],contextWindow:32000,maxTokens:4096}]},
  }}));
  fs.writeFileSync(path.join(agent,'settings.json'),JSON.stringify({defaultProvider:provider,defaultModel:model}));
  fs.writeFileSync(path.join(profile,'halo-settings.json'), JSON.stringify({
    cwd:project, projects:[{cwd:project}], defaultModel:provider+'/'+model, splashed:true, globalProxy:{mode:'proxy',port},
  }));
  app = await launchElectronApp({fixture,profile,env});
  const { evaluate, send } = app;
  const until = (expression, label) => waitUntil(() => evaluate(expression), label);
  const mouse = (type, point) => send('Input.dispatchMouseEvent', {
    type, ...point, button:'left', buttons:type === 'mouseReleased' ? 0 : 1, clickCount:1,
  });
  const position = async (selector, offset = .5) => {
    const point = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      const r = el.getBoundingClientRect(), x = r.left + r.width/2, y = r.top + r.height*${offset};
      return el.contains(document.elementFromPoint(x,y)) && {x,y};
    })()`);
    assert.ok(point, 'Control obscured: ' + selector);
    return point;
  };
  const click = async selector => {
    const point = await position(selector);
    await mouse('mousePressed',point);
    await mouse('mouseReleased',point);
  };
  const shot = async name => {
    fs.mkdirSync('test/results', {recursive:true});
    const image = await send('Page.captureScreenshot',{format:'png'});
    fs.writeFileSync('test/results/' + (process.env.HALO_PACKAGED_EXE ? 'packaged-' : 'source-') + name + '.png',
      Buffer.from(image.result.data,'base64'));
  };
  await send('Page.bringToFront');
  await send('Emulation.setDeviceMetricsOverride',{width:1150,height:830,deviceScaleFactor:1,mobile:false});
  await until('window.halo.getState().then(r=>r.data?.model?.id==="composer")', 'No offline composer model');
  const sessionId = (await evaluate('window.halo.getState()')).data.sessionId;
  const snapshot = () => evaluate('window.halo.snapshotView().then(r=>r.data)');
  await evaluate('window.__fixtureRun = window.halo.prompt("核对文档目录"); true');
  await until('messages.innerText.includes("正在核对文档目录") && btnSend.classList.contains("streaming")', 'Local stream missing');
  assert.equal((await evaluate('window.halo.attachmentPreview(' + JSON.stringify(file) + ')')).ok, false);
  const first = '请按清单调整封面\n@"' + file.replaceAll('\\','/') + '"', second = '复核文档页码和书签';
  const submitted = await evaluate(`(async () => {
    const canvas = document.createElement('canvas'); canvas.width=360; canvas.height=200;
    const ctx=canvas.getContext('2d'); ctx.fillStyle='#2a6473'; ctx.fillRect(0,0,360,200);
    ctx.fillStyle='#ffe28b'; ctx.beginPath(); ctx.arc(180,90,54,0,2*Math.PI); ctx.fill();
    const images=[{type:'image',mimeType:'image/png',data:canvas.toDataURL().split(',')[1]}];
    return (await halo.followUp(${JSON.stringify(first)},{images,names:['封面.png']})).ok &&
      (await halo.followUp(${JSON.stringify(second)})).ok;
  })()`);
  assert.ok(submitted);
  await until('queueRow.querySelectorAll(".queue-grip").length===2 && queueRow.querySelector(".queue-image img")?.naturalWidth && queueRow.innerText.includes("设计清单.txt")', 'Missing queue attachments');
  await delay(320);
  const start = await position('.queue-chip .queue-grip'), end = await position('.queue-chip:last-child',.75);
  await mouse('mousePressed',start);
  for (let step=1;step<=6;step++) {
    await mouse('mouseMoved',{x:start.x,y:start.y+(end.y-start.y)*step/6});
    await delay(25);
  }
  await mouse('mouseReleased',{x:start.x,y:end.y});
  await until('queueRow.querySelector(".queue-chip:last-child .queue-image img")?.naturalWidth && queueRow.querySelector(".queue-chip:last-child .queue-file") !== null', 'Attachments did not move with the task');
  assert.deepEqual((await snapshot()).queued.followUp, [second,first]);
  await shot('composer-queue');
  await click('button.queue-image');
  await until('document.querySelector("dialog.image-viewer[open] img")?.naturalWidth===360','Full image unavailable');
  await click('dialog.image-viewer header button');
  await until('!document.querySelector("dialog.image-viewer")','Image viewer did not close');
  await click('button.queue-file');
  await until(`pvBody.querySelector('.attachment-text')?.textContent===${JSON.stringify(content)} && btnOpenFile.hidden`, 'Read-only document preview missing');
  await delay(450);
  assert.equal((await snapshot()).state.isStreaming, true);
  await click('#btnPreviewToggle');
  await until('document.body.classList.contains("preview-collapsed")','Preview did not close');
  await delay(400);
  for (const count of [1,0]) {
    await click('.queue-remove');
    await until('queueRow.querySelectorAll(".queue-chip").length===' + count, 'Withdrawal failed');
  }
  assert.deepEqual((await snapshot()).queued.followUp, []);
  assert.equal((await evaluate('window.halo.attachmentPreview(' + JSON.stringify(file) + ')')).ok, false);
  await click('#btnSend');
  await evaluate('window.__fixtureRun');
  await until('!btnSend.classList.contains("streaming")','Provider did not stop');
  assert.equal(requests, 1);
  console.log('PASS actual Pi queue, drag, full image and file previews, withdrawal and abort using local stream');

  // Synthetic timestamps yield a deterministic total, independent of the host clock.
  const base = Date.now()-23000;
  const view = {state:{ready:true,isStreaming:true,sessionId,cwd:project},startedAt:base,
    activeTools:{},toolTimings:{},messages:[
      {role:'user',timestamp:base,content:[{type:'text',text:'整理项目文档并检查目录'}]},
      {role:'assistant',timestamp:base,content:[{type:'text',text:'我会先核对文档目录。'}]},
    ]};
  const calls = ['a','b'].map(id => ({type:'toolCall',id,name:'read',arguments:{path:'docs/'+id+'.md'}}));
  view.messages.push({role:'assistant',timestamp:base+1000,content:[
    {type:'thinking',thinking:'核对文件列表',stepTiming:{start:base+2000,end:base+12000}},...calls]});
  for (const [i,call] of calls.entries()) {
    const start=base+12000+i*1000, end=start+5000;
    view.toolTimings[call.id]={start,end};
    view.messages.push({role:'toolResult',timestamp:end,toolCallId:call.id,durationMs:5000,content:[]});
  }
  view.partial={role:'assistant',timestamp:base+20000,content:[{type:'text',text:'文档目录已整理。'}]};
  await evaluate('window.__haloRestoreView(' + JSON.stringify(view) + ')');
  await delay(350);
  assert.deepEqual(await evaluate(`(() => {
    const group = document.querySelector('.tool-history');
    return [group.open, group.querySelector('.step-summary').textContent, group.querySelector('.step-duration').textContent,
      group.querySelector('.think').open, group.querySelector('.tool-elapsed').textContent];
  })()`), [false,'已读取文件 2 次','用时 16秒',false,'5.0秒']);
  await shot('composer-steps');
  await click('.tool-history > summary');
  await delay(320);
  await click('.tool-history .think > summary');
  await until('document.querySelector(".think-body").innerText.includes("核对文件列表")', 'Cannot inspect folded thought');
  await evaluate('window.__haloDispatch({type:"agent_settled"})');
  await until('document.querySelectorAll(".turn.complete > .process-group:not([open]) .think").length===1', 'Final process did not fold');
  console.log('PASS renderer restored timed overlap and folded thought from saved fixture');
  await app.close();
} finally {
  server.closeAllConnections();
  server.close();
  if (app?.connected()) await app.stop();
}
