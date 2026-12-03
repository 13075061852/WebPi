import assert from 'node:assert/strict';
import {readGeneratedImage,imageTool,buildImageInstructions} from '../src/main/image-generation.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
const png=Buffer.from([137,80,78,71,13,10,26,10,0]);
const stream=(events)=>new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''));
const done={type:'response.completed'};
const output={type:'response.output_item.done',item:{type:'image_generation_call',result:png.toString('base64')}};
assert.deepEqual((await readGeneratedImage(stream([output,done]))).buffer,png);
assert.deepEqual((await readGeneratedImage(stream([output,{type:'response.done'}]))).buffer,png);
// Recover completed image when post-image text continuation fails with server_is_overloaded.
const overloaded={type:'error',error:{type:'service_unavailable_error',code:'server_is_overloaded',message:'Our servers are currently overloaded.'}};
const failedWithImage={type:'response.failed',response:{status:'failed',error:overloaded.error,output:[{type:'image_generation_call',status:'completed',result:png.toString('base64')}]}};
assert.deepEqual((await readGeneratedImage(stream([overloaded,failedWithImage]))).buffer,png);
await assert.rejects(readGeneratedImage(stream([overloaded,{type:'response.failed',response:{status:'failed',error:overloaded.error,output:[]}}])),/服务端当前过载/);
await assert.rejects(readGeneratedImage(stream([{type:'response.completed',response:{output:[{type:'message',content:[{type:'refusal',refusal:'Cannot generate weapon'}]}]}}])),/Cannot generate weapon/);
await assert.rejects(readGeneratedImage(stream([output])),/完整图片/);
await assert.rejects(readGeneratedImage(stream([{type:'response.failed'}])),/未完成/);
await assert.rejects(readGeneratedImage(new Response('',{status:401})),/重新登录/);
await assert.rejects(readGeneratedImage(stream([{...output,item:{...output.item,result:'YmFk'}},done])),/不是/);
const controller=new AbortController();controller.abort();
await assert.rejects(imageTool('.',async()=>({})).execute('',{prompt:'x'},controller.signal));
await assert.rejects(imageTool('.',async()=>({})).execute('',{prompt:'x'}),/登录/);
await assert.rejects(imageTool('.',async()=>({})).execute('',{prompt:''}),/提示词/);
console.log('PASS image result, incomplete, error, login, invalid bytes, cancellation and validation');
const directory = await fs.mkdtemp(path.join(os.tmpdir(),'halo-image-timing-'));
const originalFetch = globalThis.fetch, originalNow = Date.now;
let file;
try {
  let now = 1000;
  Date.now = () => now;
  globalThis.fetch = async () => { now = 2500; return stream([output,done]); };
  const updates = [];
  const result = await imageTool(directory,async()=>{ now = 1500; return {access:'fixture',accountId:'fixture'}; }).execute('test',{prompt:'fixture'},undefined,update=>updates.push(update));
  assert.deepEqual(updates.map(update=>update.details.imageProgress.stage),['preparing','submitting','generating','saving']);
  assert.ok(updates.every(update=>update.details.imageProgress.startedAt===1000));
  assert.ok(updates.every(update=>!JSON.stringify(update).includes('fixture')), 'Progress must not expose credentials, prompt or image bytes');
  file = result.details.file;
  assert.deepEqual(result.details.timing,{startedAt:1000,finishedAt:2500,totalMs:1500});
  assert.equal(result.details.sha256,crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex'));
  assert.deepEqual(JSON.parse(result.content[0].text).timing,result.details.timing,'Timing must be serialized into conversation history');
} finally {
  globalThis.fetch = originalFetch; Date.now = originalNow;
  if(file) await fs.unlink(file);
  await fs.rmdir(path.join(directory,'output')).catch(()=>{});
  await fs.rmdir(directory);
}
console.log('PASS image end-to-end persisted timing includes credential resolution, response and file save; content identity recorded');

{
  const updates = [], abort = new AbortController();
  const fetchBefore = globalThis.fetch;
  try {
    globalThis.fetch = () => assert.fail('Cancellation during preparation must not submit a paid request');
    await assert.rejects(imageTool('.',async()=>{abort.abort();return {access:'private',accountId:'private'};})
      .execute('cancel',{prompt:'fixture'},abort.signal,update=>updates.push(update)));
    assert.deepEqual(updates.map(update=>update.details.imageProgress.stage),['preparing']);
  } finally {globalThis.fetch=fetchBefore;}
  const failedUpdates=[];
  await assert.rejects(imageTool('.',async()=>{throw Error('fixture login failure');})
    .execute('failure',{prompt:'fixture'},undefined,update=>failedUpdates.push(update)),/login failure/);
  assert.deepEqual(failedUpdates.map(update=>update.details.imageProgress.stage),['preparing']);
}
console.log('PASS image stage feedback, credential privacy, failure and cancellation before submission');

// Aspect ratio / background instruction helpers, validation, and FIFO concurrency queue.
assert.match(buildImageInstructions({aspect_ratio:'16:9',background:'transparent'}),/16:9.*transparent/i);
await assert.rejects(imageTool('.',async()=>({access:'a',accountId:'b'})).execute('bad-ratio',{prompt:'x',aspect_ratio:'21:9'}),/画幅比例/);
await assert.rejects(imageTool('.',async()=>({access:'a',accountId:'b'})).execute('bad-bg',{prompt:'x',background:'neon'}),/背景模式/);
{
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'halo-image-queue-'));
  const fetchBefore = globalThis.fetch;
  let releaseFirst;
  const order = [];
  const created = [];
  try {
    let count = 0;
    globalThis.fetch = async (_url, init) => {
      const idx = ++count;
      order.push(`start-${idx}`);
      if (idx === 1) await new Promise(resolve => { releaseFirst = resolve; });
      const body = JSON.parse(init.body);
      if (idx === 2) assert.match(body.instructions, /16:9/);
      order.push(`end-${idx}`);
      return stream([output, done]);
    };
    const cred = async () => ({access:'fixture',accountId:'fixture'});
    const first = imageTool(dir, cred).execute('q1', {prompt:'first'});
    await new Promise(r => setTimeout(r, 20));
    const cancelled = new AbortController();
    const aborted = imageTool(dir, cred).execute('q-cancel', {prompt:'cancel'}, cancelled.signal);
    const second = imageTool(dir, cred).execute('q2', {prompt:'second', aspect_ratio:'16:9'});
    cancelled.abort(Error('user-cancelled'));
    await assert.rejects(aborted, /user-cancelled/);
    releaseFirst();
    const [r1, r2] = await Promise.all([first, second]);
    created.push(r1.details.file, r2.details.file);
    assert.deepEqual(order, ['start-1', 'end-1', 'start-2', 'end-2']);
    assert.equal(r2.details.aspect_ratio, '16:9');
  } finally {
    globalThis.fetch = fetchBefore;
    for (const f of created) await fs.unlink(f).catch(()=>{});
    await fs.rm(dir, {recursive:true,force:true}).catch(()=>{});
  }
}
console.log('PASS image FIFO queue, queued abort cleanup, and aspect_ratio/background options');
