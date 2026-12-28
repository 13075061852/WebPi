import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { isolatePi } from './helpers/isolated-real-pi.mjs';
import { subagentRole, subagentRoles } from '../src/shared/subagent-roles.mjs';

const isolated = isolatePi('delegation');
const { fixture, agentDir, project } = isolated;
const until = async (fn, label) => {
  for (let i = 0; i < 500; i++) {
    const result = fn();
    if (result) return result;
    await delay(10);
  }
  throw Error('Timeout: ' + label);
};
const usage = { input: 5, output: 3, totalTokens: 8, cacheRead: 0, cacheWrite: 0,
  cost: { input: .001, output: .002, cacheRead: 0, cacheWrite: 0, total: .003 } };
const tool = (id, name, args) => ({ type:'toolCall', id, name, arguments:args });
const answer = value => ({ type:'text', text:value });
const message = (model, part) => ({
  role:'assistant', api:model.api, provider:model.provider, model:model.id, timestamp:Date.now(),
  usage:structuredClone(usage), content:[part], stopReason:part.type === 'toolCall' ? 'toolUse' : 'stop',
});

let bridge;
try {
  const { PiBridge, HaloStore } = await import('../src/main/pi-bridge.mjs');
  const { SubagentCoordinator } = await import('../src/main/subagents.mjs');
  const { createAssistantMessageEventStream } = await import('@earendil-works/pi-ai');
  fs.writeFileSync(path.join(agentDir, 'models.json'), JSON.stringify({ providers: {
    fixture: { baseUrl:'http://127.0.0.1:1/v1', api:'openai-completions', apiKey:'offline',
      models:['lead','reader','developer'].map(id => ({ id, name:id, contextWindow:32000, maxTokens:4096 })) },
  } }));
  fs.writeFileSync(path.join(project, 'AGENTS.md'), 'Use project conventions.');
  const store = new HaloStore(path.join(fixture, 'halo.json'));
  store.set('defaultModel', 'fixture/lead');
  bridge = new PiBridge(store, {}, { sessionDir:path.join(fixture, 'sessions') });
  const events = [], requests = [], actions = [], childCalls = [];
  bridge.onEvent((channel, payload) => { if (channel === 'pi:event') events.push(payload.event); });
  await bridge.start(project);
  const owner = bridge.session, runtime = bridge.services.modelRuntime;
  const sessionId = owner.sessionId;
  assert.equal(owner.model.id, 'lead');
  assert.ok(owner.getActiveToolNames().includes('delegate_tasks'));
  // Real Pi prompt, tool validation/execution, transcript, events and history.
  // Only inference is substituted, so no account or network is needed.
  owner.agent.streamFunction = (model, context) => {
    requests.push(context);
    const stream = createAssistantMessageEventStream();
    const output = message(model, actions.shift() || answer('主任务已验收'));
    stream.push({ type:'start', partial:{ ...output, content:[] } });
    stream.push({ type:'done', reason:output.stopReason, message:output });
    return stream;
  };
  const gate = Promise.withResolvers();
  const task = (title, model = 'fixture/reader', files = []) => ({ title, instruction:'执行' + title, model, files });
  const tasks = [task('前端','fixture/developer',['src/styles/main.css','src/layout.js','site.txt']), task('校对','fixture/developer',['site.txt']),
    task('停止'), task('补充'), task('网络失败'), task('接口','current'), task('验收'), task('未知','fixture/missing')];
  tasks[0].role = 'design';
  tasks[4].role = 'debug';
  tasks[7].role = 'research';
  actions.push(tool('models', 'list_agent_models', {}), tool('batch', 'delegate_tasks', {tasks}));
  let fail = true, concurrent = 0, peak = 0, writeConflict = false, wrote = false;
  runtime.completeSimple = async (model, context, {signal}) => {
    const body = context.messages[0].content;
    childCalls.push({ model:model.id, body, context, signal });
    if (body.endsWith('校对') && !wrote) writeConflict = true;
    if (body.endsWith('网络失败') && fail) { fail = false; throw Error('simulated offline failure'); }
    if (body.endsWith('停止')) return new Promise(() => {});
    concurrent++;
    peak = Math.max(peak, concurrent);
    await gate.promise;
    concurrent--;
    if (body.endsWith('前端')) {
      if (context.messages.length === 1) return message(model, tool('save', 'project_write', {path:'site.txt', content:'第一版'}));
      wrote = true;
    }
    if (body.endsWith('校对') && context.messages.length === 1) {
      return message(model, tool('edit', 'project_edit', {path:'site.txt', oldText:'第一版', newText:'已校对'}));
    }
    return message(model, answer(context.messages.at(-1).content === '加入无障碍检查' ? '遵循了补充指令' : '已完成子任务'));
  };
  const execute = bridge.prompt('为项目实现新页面、跨模块集成并独立审查', {}, sessionId);
  const progress = () => bridge.snapshotView().subagentProgress?.batch;
  await until(() => progress()?.some(j => j.title === '网络失败' && j.status === 'failed') && childCalls.length >= 6, 'parallel children');
  const control = (title, action, text, id = sessionId) => bridge.subagentControl({
    sessionId:id, toolCallId:'batch', jobId:progress().find(j => j.title === title).id, action, text,
  });
  const policy = requests[0].messages.find(m => m.role === 'system' && m.content.includes('自动分工')).content;
  assert.match(policy, /简单问答.*局部界面调整.*默认亲自完成/);
  assert.match(policy, /大型任务.*独立交付.*主动.*同批分工/);
  assert.match(policy, /单项委派.*重试.*专业复核/);
  const delegateTool = owner.agent.state.tools.find(t => t.name === 'delegate_tasks');
  assert.match(delegateTool.description, /主助手等待整批结束/);
  const schema = delegateTool.parameters.properties.tasks;
  assert.equal(schema.minItems, 1);
  assert.equal(schema.maxItems, undefined);
  assert.deepEqual(schema.items.properties.role.enum, Object.keys(subagentRoles));
  assert.ok(!schema.items.required.includes('role'), 'Previous clients may omit the role');
  assert.deepEqual(progress().map(j => j.role), tasks.map(subagentRole));
  assert.match(JSON.stringify(requests[1].messages), /fixture\/developer/);
  assert.ok(peak >= 4, 'No fixed three-worker cap');
  assert.equal(progress().length, tasks.length);
  assert.equal(progress().filter(j => j.files.includes('site.txt') && j.status === 'waiting').length, 1);
  await assert.rejects(control('补充','stop',undefined,'other'), /会话已切换/);
  await control('停止','stop');
  await control('补充','instruct','加入无障碍检查');
  await control('网络失败','retry');
  assert.ok(childCalls.find(c => c.body.endsWith('停止')).signal.aborted);
  gate.resolve();
  await execute;
  const file = owner.sessionFile;
  const view = bridge.snapshotView();
  const result = view.messages.find(m => m.toolName === 'delegate_tasks');
  assert.equal(result?.subagents?.length, tasks.length);
  const byTitle = title => result.subagents.find(j => j.title === title);
  assert.equal(byTitle('停止').status, 'cancelled');
  assert.equal(byTitle('网络失败').attempt, 2);
  assert.equal(byTitle('网络失败').role, 'debug');
  assert.equal(byTitle('前端').role, 'design', 'An explicit role takes precedence over title heuristics');
  assert.equal(byTitle('校对').role, 'review');
  assert.equal(byTitle('验收').role, 'test');
  assert.equal(byTitle('停止').role, 'general');
  assert.equal(subagentRole({role:'__proto__', title:'排查异常'}), 'debug');
  assert.equal(subagentRole({role:'<img src=x>', title:'整理', files:['README.md']}), 'docs');
  assert.equal(subagentRole({title:'调研接口设计'}), 'research');
  assert.equal(subagentRole({title:'规划测试范围'}), 'plan');
  assert.equal(byTitle('网络失败').status, 'completed');
  assert.equal(byTitle('补充').result, '遵循了补充指令');
  assert.match(byTitle('未知').error, /不可用/);
  assert.equal(byTitle('前端').modelId, 'developer');
  assert.equal(byTitle('接口').modelId, 'lead');
  assert.equal(writeConflict, false);
  assert.equal(fs.readFileSync(path.join(project,'site.txt'),'utf8'), '已校对');
  assert.ok(childCalls.every(c => !c.context.tools.some(t => t.name === 'delegate_tasks') && c.body.includes('Use project conventions.')));
  assert.match(JSON.stringify(requests.at(-1).messages), /遵循了补充指令/);
  assert.deepEqual(view.subagentProgress, {});
  assert.equal(view.messages.at(-1).content[0].text, '主任务已验收');
  assert.equal(owner.model.id, 'lead');
  const count = result.subagents.reduce((n,j) => n+j.usageCalls.length,0) + requests.length;
  assert.equal(bridge.usage.input, count * usage.input);
  assert.ok(events.some(e => e.type === 'tool_execution_update' && e.partialResult?.details?.subagents?.length === tasks.length));
  await bridge.newSession();
  assert.deepEqual(bridge.snapshotView().subagentProgress, {});
  await bridge.openSession(file);
  assert.equal(bridge.usage.input, count * usage.input);
  assert.equal(bridge.snapshotView().messages.find(m => m.toolName === 'delegate_tasks').subagents.length,tasks.length);

  // Staying on the parent model must not depend on a catalog lookup.
  let catalogReads = 0;
  const sameModelRuntime = {
    getAvailable: async () => {
      catalogReads++;
      return [{ provider:'fixture', id:'reader', contextWindow:32000, reasoning:true, cost:usage.cost }];
    },
    completeSimple: async (model, context) => {
      assert.equal(model.id, owner.model.id);
      assert.ok(context.messages[0].content.includes('Use project conventions.'));
      return message(model,answer('完成'));
    },
  };
  const [list, delegate] = new SubagentCoordinator().tools({
    cwd:project, session:()=>owner, remote:()=>false,
    services:{ modelRuntime:sameModelRuntime, resourceLoader:bridge.services.resourceLoader },
  });
  const direct = await delegate.execute('local-default', {tasks:[
    {title:'默认模型', instruction:'检查项目规范'}, task('沿用模型','current'),
  ]});
  assert.deepEqual(direct.details.subagents.map(job=>[job.modelId,job.status]), [['lead','completed'],['lead','completed']]);
  assert.equal(catalogReads,0);
  const catalog = async args => JSON.parse((await list.execute('catalog',args)).content[0].text);
  const compact = await catalog({});
  const detailed = await catalog({verbose:true});
  assert.equal(compact.current, 'fixture/lead');
  assert.deepEqual(compact.models, [{model:'fixture/lead'}, {model:'fixture/reader'}]);
  assert.deepEqual(detailed.models.map(m=>m.model), compact.models.map(m=>m.model));
  assert.deepEqual(detailed.models[1], {model:'fixture/reader', contextWindow:32000, reasoning:true, cost:usage.cost});
  assert.equal(catalogReads,2);

  // Neither a stalled model listing nor an unrelated file reservation can
  // block a local read-only task, cancellation or a fresh model lookup.
  const coordinator = new SubagentCoordinator();
  let listing, step, listed = 0, lastJobs;
  const testRuntime = {
    getAvailable(_provider, { signal }) {
      listing = signal;
      if (++listed === 1) return new Promise(() => {});
      return [{ provider:'fixture', id:'reader' }];
    },
    async completeSimple(model, context) {
      if (model.id === 'lead') {
        step = Promise.withResolvers();
        await step.promise;
      }
      return message(model,answer('完成'));
    },
  };
  const opts = { owner, runtime:testRuntime, cwd:project, allowProject:true, canWrite:true, toolCallId:'paused',
    onUpdate: result => { lastJobs = result.details.subagents; } };
  const pendingRun = coordinator.execute({ ...opts, tasks:[task('等待模型','fixture/reader',['site.txt']),task('独立任务','current')] });
  await until(() => listing && step, 'current model does not wait for discovery');
  assert.ok(coordinator.isReserved(project, pathToFileURL(path.join(project, 'site.txt')).href));
  const controlPending = action => coordinator.control(owner, { toolCallId:'paused', jobId:lastJobs[0].id, action });
  controlPending('stop');
  await until(() => lastJobs[0].status === 'cancelled', 'interrupt stalled model lookup');
  assert.ok(!coordinator.isReserved(project,'site.txt'));
  controlPending('retry');
  await until(() => lastJobs[0].status === 'completed', 'retry with refreshed catalog');
  step.resolve();
  assert.equal((await pendingRun).details.subagents[0].attempt, 2);
  assert.ok(listing.aborted);
  const denied = await coordinator.execute({ ...opts, canWrite:false, allowProject:false, tasks:[task('无授权','current',['site.txt'])] });
  assert.equal(denied.details.subagents[0].status,'failed');

  // A direct reply after a large task should not cause any app-side
  // delegation, model discovery or automatic review on completion.
  const before = [requests.length, childCalls.length];
  actions.push(answer('表示该任务经过的时间。'));
  await bridge.prompt('列表里的用时是什么意思？', {}, sessionId);
  assert.deepEqual([requests.length, childCalls.length], [before[0] + 1, before[1]]);

  // Completed tool results cannot be changed by old controls. Retry creates a
  // fresh parent turn, retaining previous cost and selecting the model anew.
  const request = { sessionId, toolCallId:'batch', jobId:byTitle('未知').id };
  await assert.rejects(bridge.subagentControl({ ...request, action:'stop' }), /已结束/);
  actions.push(tool('retry', 'delegate_tasks', {tasks:[{...task('未知'), role:'research'}]}));
  await bridge.subagentControl({ ...request, action:'retry' });
  assert.ok(JSON.stringify(requests.at(-1).messages.findLast(m => m.role === 'user').content).includes('research'));
  assert.equal(bridge.snapshotView().messages.find(m => m.toolCallId === 'retry').subagents[0].status,'completed');
  actions.push(tool('abort', 'delegate_tasks', {tasks:[task('停止'),task('停止')]}));
  const last = bridge.prompt('中止全部', {}, sessionId);
  await until(() => childCalls.filter(c => c.body.endsWith('停止')).length === 3, 'cancellation');
  await bridge.abort();
  await last;
  assert.ok(childCalls.filter(c => c.body.endsWith('停止')).every(c => c.signal.aborted));
  assert.deepEqual(bridge.snapshotView().subagentProgress,{});
  await bridge.dispose();
  bridge = new PiBridge(new HaloStore(path.join(fixture, 'halo.json')), {}, { sessionDir:path.join(fixture, 'sessions') });
  await bridge.start(project);
  await bridge.openSession(file);
  const restored = bridge.snapshotView().messages.find(m => m.toolCallId === 'batch');
  assert.deepEqual(restored.subagents, JSON.parse(JSON.stringify(result.subagents)));
  assert.ok(bridge.usage.input >= count * usage.input);
  isolated.assertOffline();
  console.log('PASS real Pi parent tools, independent models, file coordination, child controls, usage, restore and abort');
} finally { await bridge?.dispose(); isolated.restore(); }
