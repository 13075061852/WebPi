import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { setImmediate as turn, setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { desktopExecutable } from '../src/main/desktop/desktop-engine.mjs';
import { createDesktopFrames } from '../src/main/desktop/desktop-frames.mjs';

const signal = new AbortController().signal;
const rect = { x: -105, y: -28, width: 10, height: 12 };
const window = { x: -110, y: -30, width: 320, height: 180 };
const target = { hwnd: 1, processId: process.pid, className: 'Fixture', ...window };
const pixels = Buffer.alloc(rect.width * rect.height * 3, 10); // LF is valid inside RGB
const children = [];
const packet = fields => Buffer.from(JSON.stringify(fields)+'\n');
let reply, now = 0;
function launch(file,args,options) {
  assert.equal(file, desktopExecutable);
  assert.deepEqual(args,['--frames']);
  assert.deepEqual(Object.keys(options.env).sort(),['PATH','SystemRoot','WINDIR']);
  const proc = Object.assign(new EventEmitter(), {
    stdin:new PassThrough(), stdout:new PassThrough(), kill() { this.killed=true; },
  });
  let request;
  proc.stdin.on('data', bytes => {
    if (!request) {
      request = JSON.parse(bytes);
      if (!['capture', 'captureWindow'].includes(request.op)) return;
    }
    const header = request;
    request = undefined;
    queueMicrotask(() => reply(header, proc, ['capture', 'captureWindow'].includes(header.op) ? undefined : bytes));
  });
  children.push(proc);
  return proc;
}
const frames = createDesktopFrames({ launch, now:()=>now, timeoutMs:120, idleMs:60, retryMs:200 });
const read = () => frames.capture(target,rect,signal);
try {
  frames.prepare(); frames.dispose();
  await turn();
  assert.equal(children.length,0);
  frames.prepare();
  await turn();
  assert.ok(frames.running);
  for (const invalid of [{x:-111},{width:400},{width:1.5},{height:0}]) {
    await assert.rejects(frames.capture(target,{...rect,...invalid},signal),/范围/);
  }
  await assert.rejects(frames.sample(target,{rect,pixels:Buffer.alloc(3)},signal),/参考像素/);
  await assert.rejects(frames.checkInk(target,rect,pixels,[[rect.x-1,rect.y]],signal),/超出/);
  reply = (req,proc) => {
    assert.deepEqual(req.window,window);
    assert.deepEqual(req.rect,rect);
    assert.equal(req.op,'capture');
    const output=Buffer.concat([packet({id:req.id,ok:true,bytes:pixels.length}),pixels]);
    for (const [i,j] of [[0,4],[4,50],[50,output.length]]) proc.stdout.write(output.subarray(i,j));
  };
  assert.deepEqual(await read(),{rect,pixels});
  reply = (req,proc,bytes) => {
    assert.deepEqual(bytes,pixels);
    assert.equal(req.op,'sample');
    proc.stdout.write(Buffer.concat([packet({id:req.id,ok:true,bytes:bytes.length,changed:false,ratio:0}),Buffer.alloc(bytes.length,255)]));
  };
  assert.equal((await frames.sample(target,{rect,pixels},signal)).changed,true,'Do not accept contradictory click evidence');
  reply = (req,proc,bytes) => {
    assert.deepEqual(bytes,pixels);
    assert.deepEqual(req.points,[[-105,-28]]);
    proc.stdout.write(packet({id:req.id,ok:true,match:false}));
  };
  assert.equal(await frames.checkInk(target,rect,pixels,[[-105,-28]],signal),false);
  for (const error of ['target_changed','observation_blocked']) {
    reply = ({id},proc) => proc.stdout.write(packet({id,ok:false,error}));
    await assert.rejects(read(),/重新观察|受保护/);
    await assert.rejects(frames.captureWindow(target,signal),/重新观察|受保护/);
  }
  assert.equal(children.length,1);
  for (reply of [
    ({id},p) => p.stdout.write(packet({id:id+1,ok:true,bytes:360})),
    ({id},p) => p.stdout.write(packet({id,ok:true,bytes:359})),
    ({id},p) => p.stdout.write(Buffer.concat([packet({id,ok:true,bytes:360}),Buffer.alloc(361)])),
    (_,p) => p.stdout.write(Buffer.alloc(1025,32)),
    (_,p) => p.stdout.write('invalid\n'),
    (_,p) => p.emit('exit',1),
    ({id},p) => p.stdout.write(packet({id,ok:true,bytes:360})), // truncated, timeout
  ]) {
    assert.equal(await read(),undefined);
    assert.ok(children.at(-1).killed);
    const count = children.length;
    assert.equal(await read(),undefined);
    assert.equal(children.length,count);
    now+=210;
  }
  reply=()=>{};
  const cancel=new AbortController();
  const pending=frames.capture(target,rect,cancel.signal);
  cancel.abort();
  await assert.rejects(pending,/abort/i);
  assert.ok(children.at(-1).killed);
  frames.prepare();
  await turn();
  assert.ok(frames.running);
  await wait(110);
  assert.ok(!frames.running && children.at(-1).killed);
} finally { frames.dispose(); }
console.log('PASS bounded RGB transport, negative origin, split replies, denial, bad data, timeout, cooldown, cancellation and idle');

// A cold PrintWindow request has no incoming pixel payload and cannot
// substitute a screen copy, even if another window covers the target.
const background = createDesktopFrames({ launch, now:()=>now, timeoutMs:120, retryMs:200 });
try {
  const readWindow = () => background.captureWindow(target,signal);
  const image = Buffer.alloc(window.width * window.height * 3,10);
  image[image.length-1] = 56;
  let count = 0;
  reply = (req,proc,bytes) => {
    count++;
    assert.equal(bytes,undefined);
    assert.deepEqual(req,{id:count,op:'captureWindow',hwnd:target.hwnd,processId:target.processId,
      className:target.className,window,rect:window});
    if (count === 1) return proc.stdout.write(packet({id:req.id,ok:false,error:'capture_unavailable'}));
    proc.stdout.write(packet({id:req.id,ok:true,bytes:image.length}));
    proc.stdout.write(image.subarray(0,10));
    proc.stdout.write(image.subarray(10));
  };
  await assert.rejects(readWindow(), /后台窗口/);
  assert.ok(background.running);
  assert.deepEqual(await readWindow(),{rect:window,pixels:image});
  assert.equal(count,2);
  await assert.rejects(background.captureWindow({...target,width:4097,height:4096},signal),/范围/);
  reply = ({id},p) => p.stdout.write(packet({id,ok:true,bytes:360})); // wrong dimensions
  await assert.rejects(readWindow(),/后台窗口/);
  assert.ok(children.at(-1).killed);
  now+=210;
  reply = () => {}; // blocked application never replies
  await assert.rejects(readWindow(),/后台窗口/);
  assert.ok(children.at(-1).killed);
  now+=210;
  const cancel=new AbortController();
  const request=background.captureWindow(target,cancel.signal);
  cancel.abort();
  await assert.rejects(request,/abort/i);
  assert.ok(children.at(-1).killed);
} finally { background.dispose(); }
console.log('PASS isolated background frame, complete image, no desktop fallback, timeout and cancellation');

if (process.argv.includes('--native')) {
  assert.equal(process.platform,'win32');
  assert.equal(process.arch,'x64');
  const { hwnd, processId, className } = target;
  const input = {id:1,op:'capture',hwnd,processId,className,window,rect};
  const run = bytes => execFileSync(desktopExecutable,['--frames'],{input:bytes,windowsHide:true,timeout:5000});
  // No real target: test identity rejection and binary framing, never take a desktop screenshot.
  const replies = run(Buffer.concat([packet(input),packet({...input,id:2,op:'sample'}),pixels,
    packet({...input,id:3,op:'checkInk',points:[]}),pixels,
    packet({...input,id:4,op:'captureWindow',rect:window})])).toString('utf8').trim().split('\n').map(JSON.parse.bind(JSON));
  assert.deepEqual(replies,[1,2,3,4].map(id=>({id,ok:false,error:'target_changed'})));
  for (const bad of [{...input,output:'unused'}, {...input,rect:{...rect,width:321}}, {...input,op:'other'},
    {...input,op:'captureWindow'}, {...input,op:'captureWindow',rect:window,output:'unused'}]) {
    const response=run(Buffer.concat([packet(bad),packet(input)]));
    assert.deepEqual(JSON.parse(response.toString()),{id:1,ok:false,error:'invalid_request'});
  }
  assert.equal(run(packet(input).subarray(0,-1)).length,0);
  console.log('PASS native frame protocol, stale identity, invalid requests and no partial dispatch');
}
