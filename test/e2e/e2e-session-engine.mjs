import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { launchElectronApp, waitUntil } from '../helpers/electron-app.mjs';
import { isolatePi } from '../helpers/isolated-real-pi.mjs';

assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
const request = globalThis.fetch, packaged = process.env.HALO_PACKAGED_EXE;
const isolated = isolatePi('session-ui');
const fixture = fs.realpathSync.native(isolated.fixture);
const project = fs.realpathSync.native(isolated.project);
const profile = path.join(fixture,'profile');
const env = { ...process.env, PI_CODING_AGENT_DIR:fs.realpathSync.native(isolated.agentDir),
  GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:path.join(fixture,'gitconfig'), GH_CONFIG_DIR:path.join(fixture,'gh') };
process.env.PI_CODING_AGENT_DIR = env.PI_CODING_AGENT_DIR;
if (packaged) process.env.HALO_PACKAGED_EXE = packaged;
fs.mkdirSync(profile);
fs.writeFileSync(env.GIT_CONFIG_GLOBAL,'');
const results = path.resolve('test/results');
fs.mkdirSync(results,{recursive:true});
let app;
function helperPid() {
  assert.ok(Number.isSafeInteger(app.pid));
  return Number(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    '(Get-CimInstance Win32_Process -Filter "ParentProcessId='+app.pid+" AND Name='halo-workspace.exe'"+'" | Where-Object { $_.CommandLine -match "--sessions" }).ProcessId'],
  {windowsHide:true,timeout:10000,encoding:'utf8'}).trim());
}
async function call(method,...args) {
  const reply = await app.evaluate('window.halo.'+method+'(...'+JSON.stringify(args)+')');
  assert.ok(reply.ok,reply.error);
  return reply.data;
}
async function snapshot(count,calls) {
  const [rows, usage] = await Promise.all([call('listSessions'),call('usageSummary',30)]);
  assert.equal(rows.length,count);
  assert.equal(usage.sessions,count);
  assert.equal(usage.totals.calls,calls);
  assert.equal(usage.totals.totalTokens,20*calls);
  return {rows,usage};
}
async function screen(width,height,label) {
  await app.send('Emulation.setDeviceMetricsOverride',{width,height,mobile:false,deviceScaleFactor:1});
  await app.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');
  assert.ok(await app.evaluate('[usageDetailModal.querySelector(".modal-panel"),usageSessionRows].every(el=>{const r=el.getBoundingClientRect();return r.top>=0 && r.bottom<=innerHeight+1 && r.height>0 && el.scrollWidth<=el.clientWidth+1})'));
  const shot = await app.send('Page.captureScreenshot',{format:'png'});
  fs.writeFileSync(path.join(results,'session-'+label+'.png'),Buffer.from(shot.result.data,'base64'));
}
try {
  const { SessionManager } = await import('@earendil-works/pi-coding-agent');
  const reply = () => ({role:'assistant',content:[{type:'text',text:'校对完成'}],timestamp:Date.now(),
    provider:'fixture',model:'fixture',api:'openai-completions',stopReason:'stop',
    usage:{input:7,output:13,totalTokens:20,cacheRead:0,cacheWrite:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0.2}}});
  const sessions = Array.from({length:72},(_,i)=>{
    const s = SessionManager.create(project);
    s.appendMessage({role:'user',content:[{type:'text',text:'资料校对 '+(i+1)}],timestamp:Date.now()});
    s.appendMessage(reply());
    return s;
  });
  const active = sessions[0].getSessionFile(), updated = sessions[1].getSessionFile();
  fs.writeFileSync(path.join(profile,'halo-settings.json'), JSON.stringify({
    cwd:project,projects:[{cwd:project,lastSession:active}],globalProxy:{mode:'direct'},splashed:true,
  }));
  // Permit only the isolated Electron fixture's local debugging endpoint.
  globalThis.fetch = (url,...args) => {
    assert.equal(new URL(url).hostname,'127.0.0.1');
    return request(url,...args);
  };
  app = await launchElectronApp({fixture,profile,env});
  await app.send('Page.bringToFront');
  await waitUntil(()=>app.evaluate('document.querySelector("#projList .project-conversation-name")?.textContent.includes("资料校对")'),'Sidebar missing');
  await snapshot(72,72);
  assert.ok(helperPid()>0,'Session process absent');
  await app.evaluate('document.querySelector("#ctxQuota").click()');
  await waitUntil(()=>app.evaluate('usageCount.textContent==="72" && usageSessionRows.innerText.includes("资料校对") && getComputedStyle(usageDetailModal.querySelector(".modal-panel")).transform==="none"'),'Usage missing');
  await screen(1366,768,'desktop');
  await screen(1280,600,'short');
  await app.evaluate('document.querySelector("#usageDetailModal [data-close]").click()');
  sessions[1].appendMessage(reply());
  await call('renameSession',updated,'已校对的资料');
  const changed = await snapshot(72,73);
  assert.equal(changed.rows.find(row=>row.file===updated).name,'已校对的资料');
  assert.equal(changed.usage.sessionDetails.find(row=>row.file===updated).calls,2);
  await call('deleteSession',sessions[2].getSessionFile());
  const expected = await snapshot(71,72);
  assert.equal((await call('getState')).sessionFile,active);
  await app.close();
  assert.equal(helperPid(),0);
  app = await launchElectronApp({fixture,profile,env:{...env,HALO_SESSION_ENGINE:'js'}});
  assert.deepEqual(await snapshot(71,72),expected);
  assert.equal(helperPid(),0);
  assert.equal((await call('getState')).sessionFile,active);
  await app.close();
  app = undefined;
  isolated.assertOffline();
  console.log('PASS Electron session sidebar and usage, 72 real SDK sessions, append, rename, delete, shutdown and JS restart parity');
} finally {
  await app?.stop();
  isolated.restore();
}
