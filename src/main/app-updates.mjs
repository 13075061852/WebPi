import { updateNotes } from './update-notes.mjs';

/**
 * @param {{updater?:import('electron-updater').AppUpdater, app:Pick<import('electron').App,'isPackaged'|'getVersion'>,
 *   loadUpdater?:()=>Promise<import('electron-updater').AppUpdater>,
 *   emit?:(state:object)=>void, getWindow:()=>Electron.BrowserWindow|null,
 *   getTasks?:()=>Promise<Array<{name:string}>>, confirmInstall?:(tasks:Array<{name:string}>)=>Promise<string>,
 *   beforeInstall?:()=>Promise<void>, onInstallError?:(error:Error)=>void,
 *   skippedVersion?:unknown, saveSkippedVersion?:(version:string)=>void,
 *   loadHistory?:()=>Promise<Array<{version:string,body:string}>>,
 *   schedule?:(handler:()=>void,ms:number)=>NodeJS.Timeout, cancel?:(timer:NodeJS.Timeout)=>void}} options
 */
export function createAppUpdates({updater, app, emit = () => {}, getWindow,
  loadUpdater = async () => (await import('electron-updater')).default.autoUpdater,
  skippedVersion, saveSkippedVersion = () => {}, loadHistory,
  getTasks = async () => [], confirmInstall = async () => 'cancel', beforeInstall = async () => {}, onInstallError = () => {},
  schedule = (fn, ms) => setTimeout(fn, ms), cancel = timer => clearTimeout(timer)}) {
  let checking, downloading, installing = false, deciding = false, waitTimer, waiting = false, disposed = false;
  let manualRequested = false;
  let state = {status:'idle', currentVersion:app.getVersion(), version:null, percent:0, revision:0, releaseNotes:''};
  const update = patch => { state = {...state,...patch,revision:state.revision+1}; emit(state); };
  const progress = value => { const win = getWindow(); if (win && !win.isDestroyed()) win.setProgressBar(value); };
  const stopWaiting = () => { waiting = false; if (waitTimer) cancel(waitTimer); waitTimer = undefined; };
  const failed = error => {
    progress(-1); stopWaiting();
    update({status:'error',error:String(error?.message || error)});
    if (installing) { installing = false; onInstallError(error); }
  };
  const onError = error => { if (installing) failed(error); };
  const onProgress = info => {
    if (!downloading || disposed || state.status !== 'downloading') return;
    const percent = Math.max(0, Math.min(100, Math.round(info.percent || 0)));
    update({status:'downloading',percent}); progress(percent / 100);
  };
  function configure(client) {
    // Always disable automatic actions before the first check. Installation
    // requires the user's choice, even when the service is loaded on demand.
    client.autoDownload = false;
    client.autoInstallOnAppQuit = false;
    client.autoRunAppAfterInstall = true;
    client.allowPrerelease = false;
    client.allowDowngrade = false;
    client.fullChangelog = true;
    client.on('error', onError);
    client.on('download-progress', onProgress);
    return client;
  }
  if (updater) configure(updater);
  async function fillMissingNotes(version) {
    if (!loadHistory) return;
    try {
      const release = (await loadHistory()).find(item => item.version === version);
      if (disposed || state.version !== version || !release || state.releaseNotes ||
        !['downloading','ready'].includes(state.status)) return;
      const releaseNotes = updateNotes({version, releaseNotes:release.body});
      if (releaseNotes) update({releaseNotes});
    } catch { /* Release history is optional and must never block a verified download. */ }
  }
  async function check(manual = false) {
    if (disposed) return state;
    if (checking) { manualRequested ||= manual; await checking; return state; }
    if (downloading || installing || deciding || ['ready','waiting'].includes(state.status)) return state;
    if (!app.isPackaged) { if(manual) update({status:'development'}); return state; }
    manualRequested = manual;
    checking = (async () => {
      const previous = state;
      update({status:'checking',version:null,percent:0,error:null,releaseNotes:''});
      /** @type {import('electron-updater').UpdateInfo | undefined} */
      let available;
      const found = info => { available = info; };
      try {
        if (!updater) {
          const loaded = await loadUpdater();
          if (disposed) return;
          updater = configure(loaded);
        }
        updater.once('update-available', found);
        await updater.checkForUpdates();
        if (disposed) return;
        if (!available) { update({status:'current'}); return; }
        const version = available.version;
        if (!manualRequested && version === skippedVersion) {
          update({status:'skipped',version});
          return;
        }
        update({status:'available',version,releaseNotes:updateNotes(available)});
        await download();
      } catch (error) { if (!disposed) update(manualRequested ? {status:'error',error:error.message} : previous); }
      finally { updater?.removeListener('update-available', found); }
    })();
    try { await checking; } finally { checking = undefined; }
    return state;
  }
  async function download() {
    if (downloading) { await downloading; return state; }
    if (disposed || installing || ['ready','waiting'].includes(state.status)) return state;
    if (state.status !== 'available') throw Error('请先检查是否有新版本');
    downloading = Promise.resolve().then(async () => {
      if (disposed) return;
      update({status:'downloading',percent:0,error:null}); progress(0);
      if (!state.releaseNotes) void fillMissingNotes(state.version);
      try {
        await updater.downloadUpdate();
        if (!disposed) { update({status:'ready',percent:100}); progress(-1); }
      } catch (error) { if (!disposed) failed(error); }
    });
    try { await downloading; } finally { downloading = undefined; }
    return state;
  }
  async function beginInstall() {
    if (installing || disposed) return state;
    stopWaiting(); installing = true; update({status:'installing',error:null});
    try {
      await beforeInstall();
      // Visible NSIS wizard with the same progress page as first installation.
      updater.quitAndInstall(false, true);
    } catch (error) { failed(error); }
    return state;
  }
  const poll = () => {
    waitTimer = schedule(async () => {
      try {
        const tasks = await getTasks();
        if (!waiting || disposed) return;
        if (!tasks.length) await beginInstall();
        else { update({status:'waiting',tasks}); poll(); }
      } catch (error) { if (waiting && !disposed) { update({error:error.message}); poll(); } }
    }, 1500);
    waitTimer?.unref?.();
  };
  function requireReady(version) {
    if (state.status !== 'ready') throw Error('更新尚未下载完成');
    if (!version || version !== state.version) throw Error('更新版本已变化，请重新查看更新内容');
  }
  function skip(version) {
    if (disposed || installing || deciding) return state;
    requireReady(version);
    // Only acknowledge the skip after the atomic settings write succeeds.
    saveSkippedVersion(version);
    skippedVersion = version;
    update({status:'skipped',percent:0,releaseNotes:'',tasks:[],error:null});
    return state;
  }
  async function install(version) {
    if (deciding || installing || disposed) return state;
    requireReady(version);
    const previous = state;
    deciding = true;
    update({status:'preparing',error:null});
    try {
      const tasks = await getTasks();
      if (disposed) return state;
      const choice = tasks.length ? await confirmInstall(tasks) : 'now';
      if (disposed) return state;
      if (choice === 'now') await beginInstall();
      else if (choice === 'wait') { stopWaiting(); waiting = true; update({status:'waiting',tasks,error:null}); poll(); }
      else update(previous);
    } catch (error) {
      update({...previous,error:error.message}); throw error;
    } finally { deciding = false; }
    return state;
  }
  function cancelInstall() { if (waiting) { stopWaiting(); update({status:'ready',tasks:[],error:null}); } return state; }
  return {check, download, install, skip, cancelInstall, getState:() => state,
    dispose:() => {
      disposed = true; stopWaiting();
      updater?.removeListener('download-progress', onProgress);
      // electron-updater can still emit an error from an in-flight operation.
      if (!checking && !downloading && !installing) updater?.removeListener('error', onError);
    }};
}
