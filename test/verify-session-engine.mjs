import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { isolatePi } from './helpers/isolated-real-pi.mjs';
import { createSessionEngine } from '../src/main/session-engine.mjs';
import { workspaceExecutable } from '../src/main/workspace-engine.mjs';
import { ConversationIndex } from '../src/main/conversation/conversation-index.mjs';
import { UsageSessionReader } from '../src/main/usage-session-reader.mjs';
import { usageSummary } from '../src/main/usage-summary.mjs';

const isolated = isolatePi('session-engine');
const root = fs.realpathSync.native(isolated.project);
const now = Date.now(), iso = new Date(now).toISOString();
const line = entry => JSON.stringify(entry) + '\n';
const user = text => ({ type:'message', timestamp:iso, message:{role:'user', content:text} });
const assistant = output => ({ type:'message', timestamp:iso,
  message:{ role:'assistant', content:'private body', provider:'fixture', model:'test',
    usage:{ input:21, output, cost:{total:0.01234567890123456} } } });
const name = '中文 会话.jsonl', file = path.join(root, name);
const header = {type:'session', version:3, id:'fixture', cwd:root, timestamp:iso};
const initial = [header, user('测试'), assistant(3)].map(line).join('');
fs.writeFileSync(file, initial);
async function read(engine, op = 'summaries', names = [name]) {
  const results = [];
  for await (const { start, rows } of engine.batches(op, root, names)) {
    assert.equal(start, results.length);
    results.push(...rows);
  }
  return results;
}

async function transport() {
  const clean = await usageSummary(root, 30, null, new UsageSessionReader());
  const children = [];
  let respond;
  const launch = (file, args, options) => {
    assert.deepEqual(args, ['--sessions']);
    assert.equal(options.env.HOME, undefined);
    const proc = Object.assign(new EventEmitter(), {
      stdout:new PassThrough(), stdin:new PassThrough(), kill() { this.killed = true; },
    });
    proc.stdin.on('data', data => {
      const request = JSON.parse(data);
      queueMicrotask(() => respond(request, reply => proc.stdout.write(JSON.stringify(reply)+'\n'), proc));
    });
    children.push(proc);
    return proc;
  };
  const row = { mode:'full', parsed:10, mtime:now, data:null };
  const engine = createSessionEngine({ enabled:true, launch, timeoutMs:100, retryMs:0, idleMs:60 });
  try {
    respond = ({id,files}, send) => send(files.length === 1
      ? {id,ok:true,rows:[row]} : {id,ok:false,error:'batch_limit'});
    assert.deepEqual(await read(engine, 'summaries', ['a.jsonl','b.jsonl']), [row,row]);
    assert.equal(children.length, 1);
    const sizes = [];
    respond = ({id, files}, send) => {
      sizes.push(files.length);
      send(files.length <= 4 ? {id,ok:true,rows:files.map(() => row)} : {id,ok:false,error:'batch_limit'});
    };
    assert.equal((await read(engine, 'summaries', Array(300).fill(name))).length, 300);
    assert.ok(sizes.length < 90 && Math.max(...sizes) <= 256, 'Remember the smaller batch limit for the rest of the scan');
    for (respond of [
      ({id}, send) => send({id:id+1,ok:true,rows:[]}),
      ({id}, send) => send({id,ok:true,rows:[]}),
      ({id}, send) => send({id,ok:true,rows:[{ ...row,data:[assistant(5),{}] }]}),
      ({id}, send) => send({id,ok:true,rows:[{ ...row,data:[assistant('bad')] }]}),
      ({id}, send) => send({id,ok:false,error:'invalid_request'}),
      (_req, _send, proc) => proc.stdout.write('not JSON\n'),
      (_req, _send, proc) => proc.emit('exit', 1),
      () => {}, // timeout
    ]) {
      const reader = new UsageSessionReader({engine});
      assert.deepEqual(await usageSummary(root, 30, null, reader), clean, 'Retry without partial or duplicated counters');
      assert.equal(reader.reads, 1);
      assert.ok(children.at(-1).killed);
    }
    respond = ({id}, send) => send({id,ok:true,rows:[row]});
    assert.deepEqual(await read(engine), [row]);
    await sleep(90);
    assert.ok(children.at(-1).killed, 'Idle reader should exit');
    respond = () => {};
    const pending = Promise.all([read(engine),read(engine)]);
    await sleep(5);
    const spawned = children.length;
    engine.dispose();
    assert.deepEqual(await pending, [[],[]]);
    assert.equal(children.length, spawned, 'Queued work must not start a new process after disposal');
  } finally { engine.dispose(); }
  const missing = createSessionEngine({enabled:true, file:path.join(root,'absent.exe')});
  try {
    assert.deepEqual(await usageSummary(root,30,null,new UsageSessionReader({engine:missing})), clean);
    assert.equal(missing.available(), false);
  } finally { missing.dispose(); }
  const cancelled = createSessionEngine({enabled:true, launch});
  respond = ({id, files}, send) => send({id,ok:true,rows:files.map(() => null)});
  const extra = path.join(root,'cancel.jsonl');
  fs.writeFileSync(extra,initial);
  let consumed = 0;
  try {
    await usageSummary(root,30,null,{engine:cancelled, prune() {}, async *read() {
      consumed++;
      cancelled.dispose();
      yield {type:'session',cwd:root};
    }});
    assert.equal(consumed,1,'Disposal must also stop replay of the current batch');
  } finally { cancelled.dispose(); fs.unlinkSync(extra); }
  console.log('PASS session pipe, size splitting, invalid replies, timeout, cancellation, missing engine and JS replay');
}

async function native() {
  const probes = [ ['..\\outside.jsonl'], ['../outside.jsonl'], [file], ['readme.txt'], ['a.jsonl:stream'], Array(257).fill(name) ];
  const input = probes.map((files,i) => line({id:i+1,op:'usage',root,files})).join('');
  const output = execFileSync(workspaceExecutable,['--sessions'],{input,windowsHide:true,encoding:'utf8',timeout:5000});
  const invalid = output.trim().split('\n').map(s=>JSON.parse(s));
  assert.equal(invalid.length,probes.length);
  assert.ok(invalid.every((reply,i)=>reply.id===i+1 && reply.ok===false && reply.error==='invalid_request'));

  const samples = [];
  let proc, clock = 0, launches = 0;
  const engine = createSessionEngine({ now:()=>clock, retryMs:250, onSample:s=>samples.push(s),
    launch(...args) { launches++; proc = spawn(...args); return proc; } });
  const compare = async (op, fresh = false) => {
    const run = engine => usageSummary(root, 30, null, new UsageSessionReader({engine}));
    const [summary, usage] = await Promise.all([read(engine),run(engine)]);
    assert.deepEqual(usage, await run(undefined));
    assert.equal(usage.totals.calls, 1);
    assert.ok(summary[0] && summary[0].mode === op);
    if (fresh) assert.equal(summary[0].parsed,fs.statSync(file).size);
    return summary[0];
  };
  try {
    const cold = await compare('full', true);
    assert.equal(cold.data.first,'测试');
    assert.equal(cold.data.messageCount,2);
    assert.equal(cold.data.times.includes(iso),true);
    await compare('hit');
    const appended = line({ type:'session_info', name:' 更名 ' });
    fs.appendFileSync(file,appended);
    const delta = await compare('append');
    assert.equal(delta.data.name,'更名');
    assert.equal(delta.parsed,Buffer.byteLength(appended));
    fs.writeFileSync(file,initial.replace('测试','改写')+appended+line(user('another')));
    assert.equal((await compare('full',true)).data.first,'改写','Growth after an earlier edit must rebuild');
    fs.writeFileSync(file,initial);
    await compare('full',true);
    const before = fs.statSync(file);
    fs.writeFileSync(file,initial.replace('测试','等长'));
    fs.utimesSync(file,before.atime,before.mtime);
    assert.equal((await compare('full',true)).data.first,'等长');
    assert.ok(samples.every(s=>s.fallback===0));
    const end = once(proc,'exit');
    proc.kill(); await end;
    assert.equal(engine.available(),false);
    fs.writeFileSync(file,initial.replace('测试','重启'));
    assert.equal((await usageSummary(root,30,null,new UsageSessionReader({engine}))).totals.calls,1);
    clock += 251;
    assert.equal((await compare('full',true)).data.first,'重启');
    assert.equal(launches,2);
    fs.unlinkSync(file);
    assert.deepEqual(await read(engine),[null]);
    fs.writeFileSync(file,initial);
    await compare('full',true);
    const other = path.join(isolated.fixture,'other.jsonl');
    fs.linkSync(file,other);
    try { assert.deepEqual(await read(engine),[null]); } finally { fs.unlinkSync(other); }
    const endReader = once(proc,'exit');
    engine.dispose();
    await endReader;
  } finally { engine.dispose(); }
  console.log('PASS native session increments, prefix rewrite, same-size edits, deletion, hardlinks, process crash and restart');
}

async function piParity() {
  const {PiBridge,HaloStore,loadPi} = await import('../src/main/pi-bridge.mjs');
  const sdk = await loadPi();
  assert.equal(sdk.getAgentDir(),isolated.agentDir);
  const session = sdk.SessionManager.create(root);
  session.appendMessage({role:'user',content:[{type:'text',text:'中文'},{type:'text',text:'🚀'.repeat(150)}],timestamp:now});
  session.appendMessage({role:'assistant',content:[{type:'text',text:'private body'}],
    timestamp:now+1,provider:'fixture',model:'real',usage:{input:7,output:13,cost:{total:0.2}}});
  const sessionFile = session.getSessionFile(), directory = session.getSessionDir();
  const job = {id:'x', model:'fixture/child',result:'private job',usageCalls:[
    {timestamp:now,usage:{input:3,output:4}},{timestamp:now,usage:{input:1,output:2}}]};
  const delegate = {role:'toolResult',toolName:'delegate_tasks',details:{subagents:[job,job]},content:'private task',timestamp:now};
  session.appendMessage(delegate);
  session.appendMessage(delegate);
  session.appendCustomEntry('halo.next-prompt.usage',{provider:'fixture',model:'suggest',usage:{input:4,output:2}});
  const payload = 'private payload'.repeat(90000);
  session.appendMessage({role:'toolResult',toolName:'read',content:payload,timestamp:now+5000});
  session.appendMessage({role:'user',content:[{type:'image',mimeType:'image/png',data:payload}],timestamp:now+2});
  const samples = [];
  const engine = createSessionEngine({onSample:s=>samples.push(s)});
  const store = new HaloStore(path.join(isolated.fixture,'native.json'));
  const bridge = new PiBridge(store,{}, {sessionEngine:engine});
  const reference = new PiBridge(new HaloStore(path.join(isolated.fixture,'legacy.json')));
  const parity = async () => {
    const [rows,usage] = await Promise.all([bridge.listSessions(root),bridge.usageSummary(30)]);
    assert.deepEqual(rows,await reference.listSessions(root));
    assert.deepEqual(usage,await reference.usageSummary(30));
    assert.equal(usage.totals.calls,4);
    return rows;
  };
  try {
    const original = fs.readFileSync(sessionFile);
    assert.equal((await parity()).length,1);
    assert.equal(samples.length,2);
    assert.ok(samples.every(s=>s.full===1 && !s.fallback));
    const raw = [];
    for await (const batch of engine.batches('usage',directory,[path.basename(sessionFile)])) raw.push(...batch.rows);
    assert.ok(!JSON.stringify(raw).includes('private'));
    assert.deepEqual(fs.readFileSync(sessionFile),original);
    session.appendSessionInfo('  改名后的会话  ');
    assert.equal((await parity())[0].name,'改名后的会话');
    assert.ok(samples.slice(-2).every(s=>s.append===1));
    const split = path.join(directory,'tail.jsonl');
    fs.writeFileSync(split,line(header)+JSON.stringify(user('补全跨行')).slice(0,-2));
    await parity();
    fs.appendFileSync(split,'}}');
    assert.ok((await parity()).some(row=>row.name==='补全跨行'));
    fs.writeFileSync(split,[JSON.stringify(header),'invalid',JSON.stringify(user('无换行'))].join('\r\n'));
    assert.ok((await parity()).some(row=>row.name==='无换行'));
    fs.unlinkSync(split);
    assert.equal((await parity()).length,1);
    // Simulate an in-flight response crossing a deletion and path reuse.
    const index = new ConversationIndex({engine});
    const list = () => index.list(sdk,root,null,new Map(),new Map(),store);
    const scan = list();
    index.forget(sessionFile);
    assert.deepEqual(await scan,[]);
    assert.equal((await list()).length,1);
    assert.deepEqual(fs.readdirSync(directory),[path.basename(sessionFile)]);
    isolated.assertOffline();
    console.log('PASS bundled Pi, Unicode, images, tool results, subagent deduplication, suggestion usage, truncated lines and deletion races');
  } finally { await Promise.all([bridge.dispose(),reference.dispose()]); }
}

try {
  await transport();
  if (process.argv.includes('--native')) {
    assert.equal(process.platform,'win32');
    assert.equal(process.arch,'x64');
    await native();
    await piParity();
  }
} finally { isolated.restore(); }
