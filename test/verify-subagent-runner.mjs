import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { resolveSubagentFiles, runSubagent } from '../src/main/subagent-runner.mjs';

const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'halo-subagent-'));
const cwd = path.join(fixture, 'project'), file = name => path.join(cwd, name);
const model = { provider:'fixture', id:'offline' };
const usage = { input:7, output:3, cacheRead:1, cacheWrite:0, totalTokens:11, cost:{ total:0.004 } };
let serial = 0;
const call = (name, args) => ({ type:'toolCall', id:'hidden-' + ++serial, name, arguments:args });
const tools = (...content) => ({ role:'assistant', stopReason:'toolUse', content, usage });
const done = text => ({ role:'assistant', stopReason:'stop', usage,
  content:[{ type:'thinking', thinking:'private-thought' }, { type:'text', phase:'commentary', text:'commentary' }, { type:'text', text }] });
const run = (completeSimple, options = {}) => runSubagent({
  cwd, model, runtime:{ completeSimple }, instruction:'核对内容', ...options,
});
const checked = async (calls, options = {}) => {
  const requests = [];
  const result = await run(async (_model, request) => {
    requests.push(request);
    return requests.length === 1 ? tools(...calls) : done('完成');
  }, options);
  assert.equal(result, '完成');
  assert.equal(requests.length, 2);
  return requests[1].messages.filter(message => message.role === 'toolResult');
};
try {
  await fs.mkdir(file('src'), { recursive:true });
  await fs.writeFile(file('src/a.txt'), '\ufeff甲\r\n第二行\r\n末尾');
  await fs.writeFile(file('src/config.txt'), '公开信息\napiKey="fixture-secret"\nAuthorization: Bearer fake-data');
  await fs.writeFile(file('.env'), 'fixture-private');
  await fs.writeFile(file('private.pem'), 'fixture-private');
  await fs.writeFile(path.join(fixture, 'outside.txt'), 'outside-only');
  await fs.symlink(fixture, file('escape'), 'junction');
  await fs.link(path.join(fixture, 'outside.txt'), file('hard.txt'));
  await fs.mkdir(file('.git'));
  await fs.mkdir(file('secrets'));
  const files = ['src/a.txt', 'new/目录/result.md'];
  assert.deepEqual(await resolveSubagentFiles(cwd, ['./src\\a.txt', 'src/a.txt', files[1]]), files);
  await assert.rejects(fs.stat(file('new')), { code:'ENOENT' });
  for (const name of ['../outside.txt', 'src/../../outside.txt', '/abs', 'C:\\Windows\\win.ini', '\\\\host\\share',
    'src/a.txt:ads', 'src/a.txt.', 'src/a.txt ', 'src/*', 'src', 'src//a.txt', 'COM1.txt', 'nul', '.env',
    'secrets/new.txt', 'private.pem', '.git/config', 'node_modules/pkg/run.js', 'escape/outside.txt', 'hard.txt']) {
    await assert.rejects(resolveSubagentFiles(cwd, [name]), error => !error.message.includes(fixture), name);
  }
  await assert.rejects(resolveSubagentFiles(file('escape'), files));

  const events = [], charges = [];
  const reads = await checked([
    call('project_list', {}), call('project_read', { path:'src/config.txt' }),
    call('project_search', { query:'第二行' }), call('project_read', { path:'escape/outside.txt' }),
    call('project_read', { path:'hard.txt' }), call('project_read', { path:'.env' }),
  ], { onStep:step => events.push(step), onUsage:u => charges.push(u) });
  assert.deepEqual(reads.map(m => m.isError), [false, false, false, true, true, true]);
  assert.match(reads[0].content[0].text, /src\//);
  assert.match(reads[1].content[0].text, /公开信息/);
  assert.match(reads[2].content[0].text, /src\/a.txt:2/);
  assert.doesNotMatch(JSON.stringify(reads), /fixture-secret|fake-data|outside-only|fixture-private/);
  assert.deepEqual(charges, [usage, usage]);
  assert.equal(events.length, 16);
  for (let i = 0; i < events.length; i += 2) {
    assert.equal(events[i].status, 'running');
    assert.equal(events[i].id, events[i + 1].id);
    assert.ok(events[i].startedAt <= events[i + 1].endedAt);
    assert.ok(['completed', 'failed'].includes(events[i + 1].status));
  }
  assert.doesNotMatch(JSON.stringify(events), /private|hidden|fixture|outside|config|第二行|\.txt|公开信息/);

  const written = await checked([
    call('project_edit', { path:'src/a.txt', oldText:'第二行\n末尾', newText:'新内容\n末尾' }),
    call('project_write', { path:files[1], content:'初稿' }),
    call('project_edit', { path:files[1], oldText:'初稿', newText:'完成稿' }),
    call('project_write', { path:'src/not-assigned.txt', content:'禁止' }),
    call('project_write', { path:'../outside.txt', content:'禁止' }),
    call('project_edit', { path:files[1], oldText:'缺失', newText:'禁止' }),
    call('project_write', { path:files[1], content:'禁止', exec:true }),
    call('project_write', { path:files[1], content:'禁止盲目覆盖' }),
  ], { files });
  assert.deepEqual(written.map(m => m.isError), [false, false, false, true, true, true, true, true]);
  assert.match(written.at(-1).content[0].text, /project_edit/);
  assert.equal(await fs.readFile(file(files[0]), 'utf8'), '\ufeff甲\r\n新内容\r\n末尾');
  assert.equal(await fs.readFile(file(files[1]), 'utf8'), '完成稿');
  await assert.rejects(fs.stat(file('src/not-assigned.txt')), { code:'ENOENT' });
  assert.deepEqual(await fs.readdir(file('new/目录')), ['result.md']);
  await fs.writeFile(file('src/empty.txt'), '');
  const emptyWrite = await checked([call('project_write', { path:'src/empty.txt', content:'已填写' })], { files:['src/empty.txt'] });
  assert.equal(emptyWrite[0].isError, false);
  assert.equal(await fs.readFile(file('src/empty.txt'), 'utf8'), '已填写');

  let round = 0;
  await run(async () => {
    if (round++) return done('检查完毕');
    await fs.writeFile(file('src/a.txt'), '用户编辑');
    await fs.symlink(fixture, file('late'), 'junction');
    return tools(call('project_write', { path:'src/a.txt', content:'禁止' }),
      call('project_write', { path:'late/outside.txt', content:'禁止' }));
  }, { files:['src/a.txt', 'late/outside.txt'] });
  assert.equal(await fs.readFile(file('src/a.txt'), 'utf8'), '用户编辑');
  assert.equal(await fs.readFile(path.join(fixture, 'outside.txt'), 'utf8'), 'outside-only');

  for (const name of ['bash', 'delegate_tasks', 'project_write']) {
    await assert.rejects(run(async () => tools(call(name, { path:'src/a.txt', content:'禁止' }))), /不可用的工具/);
  }
  await assert.rejects(run(async () => done('禁止'), { allowProject:false, files }), /不能分配/);
  let remote;
  const result = await run(async (_model, request) => { remote = request; return done('仅限文本'); },
    { allowProject:false, cwd:'not-a-real-directory', context:'独立上下文' });
  assert.equal(result, '仅限文本');
  assert.deepEqual(remote.tools, []);
  assert.match(remote.messages[0].content, /独立上下文/);

  const incoming = [], rounds = [];
  const revised = await run(async (_model, request) => {
    rounds.push(request);
    if (rounds.length === 1) {
      incoming.push('不要写入，先汇报');
      return tools(call('project_write', { path:'src/a.txt', content:'禁止' }));
    }
    if (rounds.length === 2) { incoming.push('按两段汇报'); return done('旧答复'); }
    return done('最新答复');
  }, { files, takeInstructions:() => incoming.splice(0) });
  assert.equal(revised, '最新答复');
  assert.equal(rounds[1].messages.at(-1).content, '不要写入，先汇报');
  assert.equal(rounds[2].messages.at(-1).content, '按两段汇报');
  assert.equal(await fs.readFile(file('src/a.txt'), 'utf8'), '用户编辑');

  let count = 0;
  assert.equal(await run(async () => ++count <= 15 ? tools(call('project_list', {})) : done('十六次')), '十六次');
  assert.equal(count, 16);
  await assert.rejects(run(async () => { throw Error('sensitive-provider-message'); }), /模型请求失败/);
  await assert.rejects(run(async () => ({ stopReason:'length' })), /上限/);
  await assert.rejects(run(async () => done('')), /有效结果/);

  const controller = new AbortController(), ready = Promise.withResolvers(), delayed = Promise.withResolvers();
  const cancelled = run(async () => { ready.resolve(); return delayed.promise; }, { files, signal:controller.signal });
  await ready.promise;
  controller.abort();
  await assert.rejects(Promise.race([cancelled, delay(1000, 'timeout', { ref:false })]), { name:'AbortError' });
  delayed.resolve(tools(call('project_write', { path:'src/a.txt', content:'禁止' })));
  await delay(10);
  assert.equal(await fs.readFile(file('src/a.txt'), 'utf8'), '用户编辑');
  console.log('PASS isolated subagent tool loop, usage, guarded writes, supplemental instructions and cancellation');
} finally { await fs.rm(fixture, { recursive:true, force:true }); }
