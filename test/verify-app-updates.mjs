import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createAppUpdates} from '../src/main/app-updates.mjs';
import {initAppUpdates} from '../src/renderer/js/app-updates.mjs';
import {terminalUpdateTasks} from '../src/main/update-terminal-tasks.mjs';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {HaloStore} from '../src/main/halo-store.mjs';
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}};
{
 const {NsisUpdater}=createRequire(import.meta.url)('electron-updater/out/NsisUpdater.js');
 let installerArgs;
 const updater={installerPath:'C:/fixture/update.exe',downloadedUpdateHelper:{},
  spawnLog:async(_file,args)=>{installerArgs=args},dispatchError:error=>{throw error},_logger:{info(){}}};
 assert.equal(NsisUpdater.prototype.doInstall.call(updater,{isSilent:false,isForceRunAfter:true}),true);
 assert.deepEqual(installerArgs,['--updated','--force-run'],'Installed updater opens the normal NSIS progress UI without /S');
}
function fixture(options={}) {
 const updater=new EventEmitter(),states=[],order=[],timers=[];
 let downloads=0,checks=0,installs=0;
 updater.checkForUpdates=async()=>{checks++;updater.emit('update-available',{version:'1.0.16'});};
 updater.downloadUpdate=async()=>{downloads++;updater.emit('download-progress',{percent:54});};
 updater.quitAndInstall=(silent,run)=>{assert.equal(silent,false);assert.equal(run,true);installs++;order.push('install');};
 const service=createAppUpdates({updater,app:{isPackaged:true,getVersion:()=>'1.0.15'},getWindow:()=>null,emit:s=>states.push(s),
  schedule:fn=>{timers.push(fn);return fn},cancel:fn=>{const i=timers.indexOf(fn);if(i>=0)timers.splice(i,1)},...options});
 return {updater,states,order,timers,service,counts:()=>({checks,downloads,installs})};
}
{
 const gate=deferred();
 let loads=0;
 const lazy=fixture({updater:undefined,loadUpdater:async()=>{loads++;await gate.promise;return lazy.updater;}});
 assert.equal(loads,0,'Startup must not instantiate the update client');
 const checks=[lazy.service.check(),lazy.service.check(true)];
 assert.equal(loads,1);
 gate.resolve();
 await Promise.all(checks);
 assert.equal(lazy.updater.autoDownload,false);
 assert.equal(lazy.updater.autoInstallOnAppQuit,false);
 assert.deepEqual(lazy.counts(),{checks:1,downloads:1,installs:0});
 lazy.service.dispose();
 assert.equal(lazy.updater.listenerCount('download-progress'),0);
}
{
 let calls=0;
 const retry=fixture({updater:undefined,loadUpdater:async()=>{
   if(!calls++) throw Error('not loaded');
   return retry.updater;
 }});
 assert.equal((await retry.service.check(true)).status,'error');
 assert.equal((await retry.service.check(true)).status,'ready');
 retry.service.dispose();
 const closing=fixture({updater:undefined,loadUpdater:async()=>closing.updater});
 const pending=closing.service.check();
 closing.service.dispose();
 await pending;
 assert.equal(closing.counts().checks,0);
 assert.equal(closing.updater.listenerCount('error'),0);
}
{
 const f=fixture();await Promise.all([f.service.check(),f.service.check(),f.service.check()]);
 assert.deepEqual(f.counts(),{checks:1,downloads:1,installs:0});
 assert.equal(f.service.getState().status,'ready');assert.ok(f.states.some(s=>s.percent===54));
 assert.equal(f.updater.autoInstallOnAppQuit,false);
 await f.service.check();assert.equal(f.counts().downloads,1);
 await Promise.all([f.service.install('1.0.16'),f.service.install('1.0.16')]);assert.equal(f.counts().installs,1);
}
{
 const f=fixture();f.updater.downloadUpdate=async()=>{throw Error('checksum mismatch')};
 await f.service.check();assert.equal(f.service.getState().status,'error');assert.equal(f.counts().installs,0);
 await assert.rejects(f.service.install('1.0.16'),/尚未下载/);
 f.updater.checkForUpdates=async()=>{};await f.service.check();assert.equal(f.service.getState().status,'current');
 f.updater.checkForUpdates=async()=>{throw Error('offline')};
 await f.service.check();assert.equal(f.service.getState().status,'current');
 await f.service.check(true);assert.equal(f.service.getState().status,'error');
}
{
 let tasks=[{kind:'agent',name:'后台会话'},{kind:'terminal',name:'终端命令'}],choice='cancel';
 const f=fixture({getTasks:async()=>tasks,confirmInstall:async found=>{assert.equal(found.length,2);return choice;}});
 await f.service.check();await f.service.install('1.0.16');assert.equal(f.service.getState().status,'ready');
 choice='wait';await f.service.install('1.0.16');assert.equal(f.service.getState().status,'waiting');assert.equal(f.counts().installs,0);
 await f.timers.shift()();assert.equal(f.counts().installs,0);
 f.service.cancelInstall();assert.equal(f.timers.length,0);assert.equal(f.service.getState().status,'ready');
 await f.service.install('1.0.16');tasks=[];await f.timers.shift()();assert.equal(f.counts().installs,1);
}
{
 const gate=deferred(),order=[];
 const f=fixture({getTasks:async()=>[{name:'任务'}],confirmInstall:async()=> 'now',beforeInstall:async()=>{order.push('window-closed');await gate.promise;order.push('tasks-stopped');}});
 await f.service.check();const install=f.service.install('1.0.16');await new Promise(r=>setImmediate(r));
 assert.deepEqual(order,['window-closed']);assert.equal(f.counts().installs,0);
 gate.resolve();await install;assert.equal(f.counts().installs,1);assert.deepEqual(order,['window-closed','tasks-stopped']);
}
{
 let queryFails=false;
 const f=fixture({getTasks:async()=>{if(queryFails)throw Error('cannot inspect tasks');return [{name:'任务'}]},confirmInstall:async()=> 'wait'});
 await f.service.check();await f.service.install('1.0.16');queryFails=true;await f.timers.shift()();
 assert.equal(f.counts().installs,0);assert.equal(f.service.getState().status,'waiting');
 f.service.dispose();assert.equal(f.timers.length,0);
}
{
 let failed=0;
 const f=fixture({beforeInstall:async()=>{throw Error('cleanup failed')},onInstallError:()=>failed++});
 await f.service.check();await f.service.install('1.0.16');assert.equal(f.counts().installs,0);assert.equal(failed,1);
}
{
 const gate=deferred();let polling=false;
 const f=fixture({getTasks:async()=>polling?gate.promise:[{name:'任务'}],confirmInstall:async()=> 'wait'});
 await f.service.check();await f.service.install('1.0.16');polling=true;
 const pending=f.timers.shift()();f.service.cancelInstall();gate.resolve([]);await pending;
 assert.equal(f.counts().installs,0,'Cancelling while a task query is pending prevents late installation');
 assert.equal(f.service.getState().status,'ready');
}
{
 let failures=0;const f=fixture({onInstallError:()=>failures++});
 f.updater.quitAndInstall=()=>f.updater.emit('error',Error('Installer launch failed'));
 await f.service.check();await f.service.install('1.0.16');assert.equal(f.service.getState().status,'error');assert.equal(failures,1);
}
{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'halo-skip-test-'));
 try {
  const restart=()=>{
   const store=new HaloStore(path.join(dir,'settings.json'));
   return fixture({skippedVersion:store.data.skippedUpdateVersion,saveSkippedVersion:v=>store.set('skippedUpdateVersion',v)});
  };
  const first=restart();
  assert.throws(()=>first.service.skip('1.0.16'),/尚未下载/);
  await first.service.check();
  assert.equal(first.updater.fullChangelog,true);
  await assert.rejects(first.service.install('1.0.17'),/版本已变化/);
  assert.throws(()=>first.service.skip('1.0.15'),/版本已变化/);
  assert.equal(first.service.skip('1.0.16').status,'skipped');
  await assert.rejects(first.service.install('1.0.16'),/尚未下载/);
  await first.service.check();
  assert.deepEqual(first.counts(),{checks:2,downloads:1,installs:0});
  first.service.dispose();
  const second=restart();
  assert.equal((await second.service.check()).status,'skipped');
  assert.equal(second.counts().downloads,0);
  assert.equal((await second.service.check(true)).status,'ready');
  assert.equal(second.counts().downloads,1);
  second.service.skip('1.0.16');
  second.updater.checkForUpdates=async()=>second.updater.emit('update-available',{
   version:'1.0.17',releaseNotes:[{version:'1.0.16',note:'旧版说明'},{version:'1.0.17',note:'<p>新版说明</p>'}],
  });
  const next=await second.service.check();
  assert.equal(next.status,'ready');assert.equal(next.releaseNotes,'新版说明');
  assert.equal(second.counts().installs,0);
  assert.ok(second.states.every((s,i)=>s.revision===i+1));
 } finally {
  assert.equal(path.dirname(path.resolve(dir)),path.resolve(os.tmpdir()));
  assert.ok(path.basename(dir).startsWith('halo-skip-test-'));
  fs.rmSync(dir,{recursive:true,force:true,maxRetries:4});
 }
}
{
 const history=deferred(), f=fixture({loadHistory:()=>history.promise,saveSkippedVersion:()=>{throw Error('storage full')}});
 await f.service.check();
 assert.throws(()=>f.service.skip('1.0.16'),/storage full/);
 assert.equal(f.service.getState().status,'ready');
 history.resolve([{version:'1.0.15',body:'旧版'},{version:'1.0.16',body:'- 增加快捷键'}]);
 await new Promise(r=>setImmediate(r));
 assert.match(f.service.getState().releaseNotes,/增加快捷键/);
 assert.equal(f.counts().installs,0);
 const late=deferred(), another=fixture({loadHistory:()=>late.promise});
 await another.service.check();another.service.skip('1.0.16');
 late.resolve([{version:'1.0.16',body:'已跳过的版本'}]);await new Promise(r=>setImmediate(r));
 assert.equal(another.service.getState().releaseNotes,'');
 assert.equal(another.service.getState().status,'skipped');
}
{
 const gate=deferred(), f=fixture({skippedVersion:'1.0.16'});
 f.updater.checkForUpdates=async()=>{await gate.promise;f.updater.emit('update-available',{version:'1.0.16'});};
 const auto=f.service.check(),manual=f.service.check(true);
 gate.resolve();await auto;assert.equal((await manual).status,'ready');
 assert.equal(f.counts().downloads,1);
}
console.log('PASS version-bound update decisions, skip across restarts, manual retry, newer version and delayed release notes');
{
 const sessions=new Map([['idle',{cwd:'C:/idle',child:{pid:10}}],['busy',{cwd:'C:/busy',child:{pid:20}}]]);
 for(const platform of ['win32','linux']) {
  const result=await terminalUpdateTasks(sessions,{platform,query:async(_file,_args,options)=>{
   if(platform==='win32')assert.equal(options.windowsHide,true);
   return {stdout:platform==='win32'?'[20]':'1 20 99'};
  }});
  assert.equal(result.length,1);assert.match(result[0].name,/busy/);
 }
}
console.log('PASS automatic check/download without install, deduplication, offline/retry, all-task guard, wait/cancel, close-before-cleanup, visible wizard and terminal task detection');
function updateUI(api = {}) {
  const controls = new Map();
  const noteNode = tag => ({
    tag, children: [], ownerDocument: { createElement: noteNode },
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren() { this.children = []; },
    get textContent() { return this.children.map(n => typeof n === 'string' ? n : n.textContent).join(''); },
    set textContent(text) { this.children = [text]; },
  });
  controls.set('#appUpdateReleaseNotes', noteNode('div'));
  const root = { querySelector(selector) {
    if (!controls.has(selector)) {
      const classes = new Set();
      controls.set(selector, {
        classes, dataset: {}, setAttribute() {}, addEventListener() {},
        classList: { toggle(name, on) { if (on) classes.add(name); else classes.delete(name); } },
      });
    }
    return controls.get(selector);
  } };
  const get = name => root.querySelector('#appUpdate' + name);
  const dialog = Object.assign(get('Dialog'), {
    open: false, shows: 0, focus() {},
    showModal() { assert.equal(this.open, false); this.open = true; this.shows++; },
    close() { this.open = false; },
  });
  get('Dismiss').focus = () => {};
  const initial = deferred(), notices = [];
  let publish;
  initAppUpdates({ root, notify: text => notices.push(text), api: {
    onAppUpdate: cb => { publish = cb; }, appUpdateState: () => initial.promise, ...api,
  } });
  return { get, dialog, initial, notices, publish, button: get('Button') };
}
{
  const request = deferred(), skip = deferred(), install = deferred();
  const skipped = [], installed = [];
  const ready = { status: 'ready', version: '1.0.16', currentVersion: '1.0.15', revision: 2 };
  const { initial, get, dialog, button, notices, publish } = updateUI({
    downloadAppUpdate: () => request.promise,
    skipAppUpdate: async version => {
      skipped.push(version);
      return skipped.length === 1 ? skip.promise : { ok: true, data: { ...ready, status: 'skipped', revision: 4 } };
    },
    checkAppUpdate: async () => ({ ok: true, data: { ...ready, revision: 5 } }),
    installAppUpdate: version => { installed.push(version); return install.promise; },
    cancelAppUpdateInstall: async () => ({ ok: true, data: { ...ready, revision: 8 } }),
  });
  publish({ status: 'available', version: ready.version });
  const download = button.onclick();
  publish({ status: 'downloading', version: ready.version, percent: 25, revision: 1 });
  initial.resolve({ ok: true, data: { status: 'idle' } });
  await Promise.resolve();
  assert.equal(button.textContent, '下载 25%');
  assert.equal(button.disabled, true);
  publish(ready);
  request.resolve({ ok: true, data: { status: 'available' } });
  await download;
  assert.equal(button.textContent, '查看更新');
  assert.equal(dialog.open, true);
  assert.equal(get('Version').textContent, 'v1.0.16');
  assert.equal(get('CurrentVersion').textContent, 'v1.0.15');
  assert.match(get('ReleaseNotes').textContent, /暂未提供/);
  get('Dismiss').onclick();
  publish(ready);
  assert.equal(dialog.open, false);
  await button.onclick();
  assert.equal(dialog.open, true);
  assert.deepEqual(installed, []);
  const skipping = get('Skip').onclick();
  const releaseNotes = '- 修复问题\n- <img src=x onerror=alert(1)>';
  publish({ ...ready, revision: 3, releaseNotes });
  const [list] = get('ReleaseNotes').children;
  assert.equal(list.tag, 'ol');
  assert.deepEqual(list.children.map(item => item.textContent), ['修复问题', '<img src=x onerror=alert(1)>']);
  assert.equal(get('Later').disabled, true);
  assert.equal(get('Install').disabled, true);
  await get('Install').onclick();
  assert.deepEqual(installed, []);
  skip.resolve({ ok: false, error: '保存失败' });
  await skipping;
  assert.equal(get('Skip').disabled, false);
  assert.equal(get('Later').disabled, false);
  assert.equal(get('Error').textContent, '保存失败');
  assert.equal(dialog.open, true);
  await get('Skip').onclick();
  assert.deepEqual(skipped, [ready.version, ready.version]);
  assert.equal(get('Error').textContent, '');
  publish({ ...ready, revision: 3 });
  assert.equal(dialog.open, false);
  assert.equal(button.dataset.updateStatus, 'skipped');
  assert.equal(button.classes.has('update-attention'), false);
  await button.onclick();
  assert.equal(dialog.open, true, 'Manual check can offer a skipped release again');
  const installing = get('Install').onclick();
  await get('Install').onclick();
  assert.deepEqual(installed, [ready.version]);
  publish({ ...ready, status: 'preparing', revision: 6 });
  assert.equal(dialog.open, false);
  publish({ ...ready, status: 'waiting', tasks: [{}], revision: 7 });
  assert.equal(button.textContent, '取消等待');
  await button.onclick();
  install.resolve({ ok: false, error: '过期的安装错误' });
  await installing;
  assert.equal(button.textContent, '查看更新');
  assert.equal(dialog.open, false);
  assert.deepEqual(notices, []);
  publish({ ...ready, version: '1.0.17', revision: 9 });
  assert.equal(dialog.open, true);
  assert.equal(dialog.shows, 4);
}
{
  let checks = 0;
  const { initial, button, dialog, publish } = updateUI({
    cancelAppUpdateInstall: async () => ({ ok: true, data: { status: 'ready', version: '2' } }),
    checkAppUpdate: async () => { checks++; },
  });
  initial.resolve({ ok: true, data: { status: 'waiting', version: '2', tasks: [{}] } });
  await Promise.resolve();
  await button.onclick();
  publish({ status: 'ready', version: '2' });
  assert.equal(dialog.open, false, 'Cancelling a restored wait must not show a prompt');
  await button.onclick();
  assert.equal(dialog.open, true);
  publish({ status: 'error', error: 'offline' });
  assert.equal(dialog.open, false);
  await button.onclick();
  assert.equal(checks, 1);
  publish({ status: 'current' });
  assert.equal(button.classes.has('update-attention'), false);
}
console.log('PASS download review, version-bound install/skip, late notes, retry, waiting cancellation and IPC ordering');
