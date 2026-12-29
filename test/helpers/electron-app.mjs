import path from 'node:path';
import net from 'node:net';
import fs from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';

// Called only after a successful run, once Electron has released its fresh
// fixture. Keep screenshots, process logs and failed runs for diagnosis.
export async function discardStartupProfile(fixture) {
  const relative = path.relative(path.resolve('tmp'), fixture).split(path.sep).join('/');
  if (!/^startup-(?:recovery\/run-\w{6}|performance\/[^/]+-\w{6}\/\d+)$/.test(relative)) {
    throw Error('Unexpected startup fixture directory');
  }
  await fs.promises.rm(path.join(fixture, 'profile'), { recursive: true, force: true, maxRetries: 4 })
    .catch(error => console.warn('Retained locked test profile:', relative, error.code));
}

export async function waitUntil(fn, message) {
  const end = Date.now() + 30000;
  while (Date.now() < end) { if (await fn()) return; await new Promise(resolve => setTimeout(resolve, 80)); }
  throw Error(message);
}
export async function launchElectronApp({ fixture, profile, env, source = '.', fakeMedia = false }) {
  const probe = net.createServer(); await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const packaged = process.env.HALO_PACKAGED_EXE;
  const exe = packaged || path.resolve(process.platform === 'win32' ? 'node_modules/electron/dist/electron.exe' : 'node_modules/.bin/electron');
  // Use software rendering on Windows CI's virtual display. Local and packaged
  // runs still exercise the normal graphics stack and the same shutdown checks.
  const windowsCI = !packaged && process.platform === 'win32' && process.env.GITHUB_ACTIONS === 'true';
  const args = [...(packaged ? [] : [source]), `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`];
  if (fakeMedia) args.push('--use-fake-device-for-media-stream');
  if (windowsCI) args.push('--disable-gpu', '--enable-logging=stderr');
  const child = spawn(exe, args, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let exited = false, output = '', ws, sequence = 0, page;
  child.on('exit', () => { exited = true; }); child.on('error', error => { output += error.message; });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output = (output + data).slice(-20000); });
  const stop = async () => {
    ws?.close(); if (!exited) child.kill();
    await waitUntil(() => exited, 'Fixture did not stop'); fs.appendFileSync(path.join(fixture, 'process.log'), output);
  };
  try {
    await waitUntil(async () => {
      if (exited) throw Error(output);
      try { page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(p => p.type === 'page' && p.url.endsWith('index.html')); } catch {}
      return page;
    }, 'Main page missing');
    ws = new WebSocket(page.webSocketDebuggerUrl); await once(ws, 'open');
    const pending = new Map(), errors = [];
    const detached = Error('Electron debugger disconnected before replying');
    ws.addEventListener('close', () => {
      for (const finish of pending.values()) finish();
      pending.clear();
    });
    ws.addEventListener('message', event => {
      const response = JSON.parse(event.data);
      if (response.method === 'Runtime.exceptionThrown') errors.push(response.params.exceptionDetails);
      pending.get(response.id)?.(response); pending.delete(response.id);
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(Error(`CDP timeout ${method}`)); }, 10000);
      pending.set(id, response => { clearTimeout(timer); if (response) resolve(response); else reject(detached); });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async expression => {
      const response = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (response.error) throw Error('CDP evaluation failed: ' + response.error.message);
      if (response.result?.exceptionDetails) throw Error(JSON.stringify(response.result.exceptionDetails));
      return response.result?.result?.value;
    };
    await send('Runtime.enable');
    await waitUntil(async () => (await evaluate('window.halo?.startupState().then(r=>r.data)'))?.ready, 'Startup incomplete');
    const close = async () => {
      if (errors.length) throw Error(JSON.stringify(errors));
      // Dispatch the title bar's close IPC before detaching. A renderer timer
      // scheduled just before CDP disconnects gives no evidence it ever fired.
      try {
        if (exited || ws.readyState !== WebSocket.OPEN) throw Error('Application closed before close request');
        try {
          if (await evaluate('window.halo.close(); true') !== true) throw Error('Close request was not dispatched');
        } catch (error) {
          // Electron can destroy the target after receiving win:close but
          // before CDP delivers the reply. Still require a normal process exit.
          if (error !== detached) throw error;
        }
        ws.close();
        // A detached page alone is not a successful shutdown.
        await waitUntil(() => exited, 'Application did not quit normally');
        if (child.exitCode !== 0) throw Error('Unexpected Electron exit: ' + (child.signalCode || child.exitCode));
      } catch (error) {
        const pages = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(1500) })
          .then(r => r.json()).then(targets => targets.filter(t => t.type === 'page').length).catch(e => e.cause?.code || e.name);
        let hasWindowState;
        try { hasWindowState = Boolean(JSON.parse(fs.readFileSync(path.join(profile, 'halo-settings.json'), 'utf8')).windowState); }
        catch { hasWindowState = 'unavailable'; }
        console.error('Electron shutdown:', { pages, hasWindowState, exitCode: child.exitCode });
        if (windowsCI && !exited) {
          try {
            const diagnostics = `Get-Process -Id ${child.pid} | Format-List Responding,MainWindowHandle,MainWindowTitle,CPU;
              Get-CimInstance Win32_Process -Filter 'ParentProcessId=${child.pid}' | Select-Object Name,@{n='Type';e={[regex]::Match($_.CommandLine,'--type=[a-z-]+').Value}}`;
            console.error(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', diagnostics],
              { windowsHide: true, timeout: 6000, encoding: 'utf8' }));
          } catch { console.error('Window diagnostics unavailable'); }
        }
        console.error('Isolated Electron process log:', output.slice(-2000));
        throw error;
      }
      await stop();
    };
    return { pid: child.pid, send, evaluate, close, stop, connected: () => ws.readyState === WebSocket.OPEN };
  } catch (error) { await stop(); throw error; }
}
