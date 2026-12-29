import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { isDeepStrictEqual } from 'node:util';
import { desktopExecutable } from '../src/main/desktop/desktop-engine.mjs';
import { detectEnvironment, refreshProcessPath } from '../src/main/environment/environment-detection.mjs';
import { readWindowsSystem } from '../src/main/windows-system-reader.mjs';
import { WindowsSystemProxy } from '../src/main/windows-system-proxy.mjs';
import { isolatePi } from './helpers/isolated-real-pi.mjs';

const windows = { platform:'win32', arch:'x64' };
const paths = { machine:'%Tools%;C:\\工具', user:'C:\\用户;C:\\TOOLS', machineExpand:true, userExpand:false };
const proxy = { flags:15, server:'127.0.0.1:8888', bypass:'<local>;localhost', script:'https://example.invalid/代理.pac' };
const packet = (data, id=1) => Buffer.from(JSON.stringify({ id, ok:true, data })+'\n');

async function transport() {
  const requests = [];
  let result;
  const execute = (file, args, options, done) => {
    const stdin = new PassThrough();
    stdin.on('data', bytes => requests.push({ file, args, options, body:JSON.parse(bytes) }));
    queueMicrotask(() => done(null,result));
    return {stdin};
  };
  const read = (op, options) => readWindowsSystem(op,{...windows,execute,...options});
  for (const options of [{platform:'linux'}, {platform:'darwin'}, {arch:'arm64'}, {arch:'ia32'}]) {
    assert.equal(await read('path',options),undefined);
  }
  assert.equal(await read('write'),undefined);
  process.env.HALO_SYSTEM_READER = 'js';
  assert.equal(await read('proxy'),undefined);
  delete process.env.HALO_SYSTEM_READER;
  assert.equal(requests.length,0);
  result = packet(paths);
  assert.deepEqual(await read('path'),paths);
  result = packet(proxy);
  assert.deepEqual(await read('proxy'),proxy);
  assert.deepEqual(requests.map(item=>item.body),[{id:1,op:'path'},{id:1,op:'proxy'}]);
  for (const req of requests) {
    assert.equal(req.file,desktopExecutable);
    assert.deepEqual(req.args,['--system']);
    assert.deepEqual(Object.keys(req.options.env).sort(),['PATH','SystemRoot','WINDIR']);
    assert.ok(req.options.windowsHide && req.options.timeout > 0 && req.options.maxBuffer <= 256*1024);
  }
  for (result of [packet(proxy,2),packet({...proxy,flags:16}),packet({...proxy,script:null}),
    packet({...proxy,server:'bad\0value'}),packet({...proxy,server:'\ud800'}),packet({...proxy,other:'private'}),
    Buffer.from('{"id":1,"ok":false}\n'),Buffer.from('invalid\n'),Buffer.alloc(256*1024+1),
    packet(proxy).subarray(0,-1),Buffer.concat([packet(proxy),packet(proxy)]),packet(paths)]) {
    assert.equal(await read('proxy'),undefined);
  }
  for (result of [packet({...paths,user:42}),packet({...paths,machineExpand:1}),packet({...paths,machine:'a'.repeat(32768)})]) {
    assert.equal(await read('path'),undefined);
  }
  assert.equal(await read('proxy',{execute(){throw Error('not installed');}}),undefined);
  // Exercise a real timeout, without invoking a shell or any OS configuration command.
  const timeout = (file,args,opts,done) => execFile(process.execPath,['-e','setTimeout(()=>{},30000)'],
    {...opts, cwd:process.cwd()},done);
  assert.equal(await read('proxy',{execute:timeout,timeoutMs:150}),undefined);
  console.log('PASS system probe scope, architecture, bounded transport, malformed replies and timeout');
}

async function integration() {
  const env = {Path:'C:\\Tools;C:\\工具',Tools:'C:\\Node;C:\\Git;C:\\Python',SystemRoot:'C:\\Windows'};
  const options = {...windows,env,readSystem:async (op, target)=>{
    assert.equal(op,'path');
    assert.deepEqual(target,windows);
    return paths;
  }};
  const versions = new Map([
    ['C:\\Git\\git.exe','git version 2.50.0.windows.1'],
    ['C:\\Node\\node.exe','v22.18.0'],
    ['C:\\Python\\python.exe', JSON.stringify({version:'3.14.1',path:'C:\\Python\\python.exe'})],
  ]);
  const result = await detectEnvironment({...options, exists:f=>versions.has(f), directories:()=>[],
    run:async file=>({code:0,stdout:versions.get(file)})});
  assert.deepEqual(result.tools.map(tool=>tool.version),['3.14.1','22.18.0','2.50.0.windows.1']);
  assert.equal(env.Path,'C:\\Tools;C:\\工具');
  assert.equal(await refreshProcessPath(options),'C:\\Tools;C:\\工具;C:\\Node;C:\\Git;C:\\Python;C:\\用户');
  const fallback = { ...windows,env:{Path:''},exists:()=>true,
    run:async()=>({code:0,stdout:JSON.stringify({machine:null,user:'C:\\Fallback'})}) };
  assert.equal(await refreshProcessPath({...fallback,readSystem:async()=>undefined}),'C:\\Fallback');
  const saved = new WindowsSystemProxy({...windows,readSystem:async op=>{
    assert.equal(op,'proxy');
    return proxy;
  }});
  assert.deepEqual(await saved.read(),proxy);
  const calls=[];
  const injected = new WindowsSystemProxy({...windows,readSystem:()=>assert.fail('injected runner must remain authoritative'),
    run:async ({action,state})=>{ calls.push(action); return state || proxy; }});
  await injected.restore(await injected.read());
  assert.deepEqual(calls,['read','write']);
  await assert.rejects(new WindowsSystemProxy({platform:'linux'}).read(),/Windows/);
  console.log('PASS PATH expansion, tool discovery, deduplication, PowerShell fallback and proxy adapter');
}

async function native() {
  assert.equal(process.platform,'win32');
  assert.equal(process.arch,'x64');
  // On hosted runners even a second isolated PowerShell can take ~57s to
  // start. Bound the reference commands separately from the native reader.
  const psHome = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0');
  const powershell = path.join(psHome, 'powershell.exe');
  const env = { ...process.env, ...systemFolders, PSModulePath:path.join(psHome, 'Modules') };
  const reference = (name, args, input = '') => {
    const started = Date.now();
    const run = spawnSync(powershell, args, { env, input, encoding:'utf8', timeout:90000,
      maxBuffer:65536, windowsHide:true });
    console.log('PowerShell reference', name, Date.now() - started, 'ms', run.error?.code || run.status);
    assert.ok(!run.error && run.status === 0, name + ' reference process failed');
    try { return JSON.parse(run.stdout.trim()); }
    catch { assert.fail(name + ' reference returned invalid JSON'); }
  };
  const ask = input => execFileSync(desktopExecutable,['--system'],{input,encoding:'utf8',timeout:5000,windowsHide:true,stdio:['pipe','pipe','ignore']});
  for (const request of [{op:'write'}, {op:'proxy',server:'private'}, {op:'path',key:'private'}]) {
    const reply = ask(JSON.stringify({id:1,...request})+'\n');
    assert.ok(isDeepStrictEqual(JSON.parse(reply),{id:1,ok:false,error:'invalid_request'}));
  }
  assert.ok(!ask(' '.repeat(128)+'\n'));
  let count = 0;
  const readSystem = async (...args) => {
    const snapshot = await readWindowsSystem(...args);
    assert.ok(snapshot,'The real native probe must return a valid snapshot');
    count++;
    return snapshot;
  };
  let pathReads = 0;
  const actual = await refreshProcessPath({ readSystem, env:{...env} });
  const expected = await refreshProcessPath({ env:{...env}, readSystem:async () => undefined,
    run:async (file, args) => {
      assert.equal(file, powershell);
      const data = reference('PATH', args);
      assert.ok(['machine','user'].every(k => data[k] === null || typeof data[k] === 'string'));
      pathReads++;
      return { code:0, stdout:JSON.stringify(data) };
    } });
  // refreshProcessPath treats a failed fallback as an empty list. Reject that
  // case even when the inherited PATH alone would accidentally be correct.
  assert.equal(pathReads, 1, 'Expected a successful PowerShell PATH reference');
  // Only compare in memory. Failure output must never contain PATH or proxy fields.
  assert.ok(actual === expected,'Merged PATH differs from the PowerShell reader');
  const proxyState = await new WindowsSystemProxy({readSystem}).read();
  const proxyReference = reference('WinINet', ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
    '-File',path.resolve('src/main/windows-proxy.ps1')], JSON.stringify({action:'read'}));
  assert.ok(isDeepStrictEqual(proxyState,proxyReference),'WinINet proxy differs from the PowerShell reader');
  assert.equal(count,2);
  console.log('PASS real Windows read-only PATH and WinINet snapshots match PowerShell, unsupported requests denied');
}

// Preserve machine-level expansion inputs only. HOME, PATH, user data, Git
// configuration and credentials remain isolated for both sides.
const systemFolders = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(?:SystemDrive|ProgramData|(?:Common)?Program(?:Files(?:\(x86\))?|W6432))$/i.test(key)));
const fixture = isolatePi('system-reader');
try {
  await transport();
  await integration();
  if (process.argv.includes('--native')) await native();
  fixture.assertOffline();
} finally { fixture.restore(); }
