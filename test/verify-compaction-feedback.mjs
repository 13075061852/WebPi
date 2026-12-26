import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { formatCompactionStats } from '../src/renderer/js/compaction-summary.mjs';

assert.deepEqual(formatCompactionStats(139047, 27074), {tokens:'139k → 约 27.1k tokens', reduction:'降低约 80.5%'});
assert.deepEqual(formatCompactionStats(1000, 100), {tokens:'1k → 约 100 tokens', reduction:'降低约 90%'});
assert.equal(formatCompactionStats(1050, 999).reduction, '降低约 4.9%');
assert.equal(formatCompactionStats(100000, 99999).reduction, '降低不足 0.1%');
assert.equal(formatCompactionStats(100000, 1).reduction, '降低超过 99.9%');
for (const [before, after] of [[0, 0], [0, 42], [100, 100], [100, 110]]) {
  assert.equal(formatCompactionStats(before, after).reduction, '');
}
for (const invalid of [null, undefined, -1, Infinity, NaN]) {
  assert.equal(formatCompactionStats(invalid, 100), null);
  assert.equal(formatCompactionStats(1000, invalid), null);
}

const source = fs.readFileSync('src/renderer/js/app.js','utf8');
const start = source.indexOf('const compactingSessions ='), end = source.indexOf('async function send(', start);
assert.ok(start >= 0 && end > start, 'Compaction fixture must end before the send handler');
const code = source.slice(start, end);
for (const [response, expected] of [
  [{ok:false,error:'Nothing to compact (session too small)'},'当前上下文较短'],
  [{ok:false,error:'Already compacted'},'当前上下文已压缩'],
  [{ok:false,error:'Compaction cancelled'},'已取消'],
  [{ok:false,error:'Provider HTTP 401'},'401'],
  [{ok:true,data:{summary:'Fixture summary',tokensBefore:1000,estimatedTokensAfter:100}},'上下文压缩完成'],
  [{ok:true,data:{summary:'  '}},'上下文压缩完成'],
]) {
  const nodes=[]; let resolve, calls=0, attached;
  const context=vm.createContext({S:{state:{sessionId:'one'}}, document:{createElement:()=>{const classes=new Set(), attributes=new Map();const n={isConnected:true,
    classList:{add:value=>classes.add(value),remove:value=>classes.delete(value),contains:value=>classes.has(value)},
    setAttribute:(key,value)=>attributes.set(key,value),removeAttribute:key=>attributes.delete(key),getAttribute:key=>attributes.get(key),append(){}};nodes.push(n);return n;}},
    $:()=>({append(){}}),scrollDown(){},toast(){},applyState(){},formatCompactionStats,
    attachCompactionSummary(note,status,text){attached=text;},
    window:{halo:{compact:()=>{calls++;return new Promise(r=>{resolve=r;});},getState:async()=>({ok:true,data:{sessionId:'one'}})}}});
  vm.runInContext(code,context);
  const running=context.compactConversation(); await context.compactConversation(); assert.equal(calls,1);
  assert.equal(vm.runInContext("compactingSessions.get('one')",context),nodes[0]);
  assert.ok(nodes[0].classList.contains('is-compacting'));
  assert.equal(nodes[0].getAttribute('aria-busy'),'true');
  assert.match(nodes[1].textContent,/正在/); resolve(response); await running;
  assert.equal(vm.runInContext("compactingSessions.has('one')",context),false);
  assert.ok(nodes[1].textContent.includes(expected),nodes[1].textContent);
  assert.equal(attached, response.data?.summary.trim() || undefined);
  assert.equal(nodes[0].classList.contains('is-compacting'),false);
  assert.equal(nodes[0].getAttribute('aria-busy'),undefined);
}
console.log('PASS compaction progress, duplicate suppression, actual success, small session, cancellation, provider error');
