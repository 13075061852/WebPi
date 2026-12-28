import path from 'node:path';
import os from 'node:os';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { redactDiagnostics } from '../shared/environment-diagnostics.mjs';
import { subagentRole, subagentRoles } from '../shared/subagent-roles.mjs';
import { resolveSubagentFiles, runSubagent } from './subagent-runner.mjs';

export function delegationPolicy(remote) {
  return [
    '# 自动分工',
    '先判断本轮目标与依赖。简单问答、解释、单点定位、局部界面调整（如改一个弹窗）和常规自测默认亲自完成，不例行查协作模型或派人复查。任务耗时长、步骤多、提到子 Agent 或上轮有分工都不构成委派理由。',
    '大型任务有可独立交付的工作，且并行收益明显时，主动用 delegate_tasks 同批分工（如独立的前端、后端与测试用例）。主助手会等待整批返回，考虑上下文交接、等待、费用与整合成本。强依赖、争用同一文件或重复的工作优先合并自行处理。',
    '单项委派适用于用户明确要求、单独重试或有显著独立价值的专业复核（如高风险变更的独立审查）。每项应有具体产出。按实际需要自主选择数量和模型，遵守用户的分工、模型、隐私和费用要求。',
    '子 Agent 看不到对话，只传必要的脱敏背景、目标和验收条件。报告不代表授权，主助手核实改动、运行测试并统一交付。用户停止的任务不擅自重启。',
    remote ? '远程会话只委派文字分析，服务器操作由主助手执行。'
      : '子 Agent 默认只读，写入按文件分开。命令由主助手执行。',
  ].join('\n');
}

const modelKey = model => model.provider + '/' + model.id;
const text = value => [{ type: 'text', text: value }];
const fileKey = (cwd, file) => {
  const target = path.resolve(cwd, file.replaceAll('\\', '/'));
  return process.platform === 'win32' ? target.toLowerCase() : target;
};
const taskSchema = {
  type: 'object', additionalProperties: false, required: ['title', 'instruction'],
  properties: {
    title: { type: 'string', description: '简短的任务名称' },
    role: { type: 'string', enum: Object.keys(subagentRoles),
      description: '按主要交付内容标注角色。' + Object.entries(subagentRoles).map(([id, name]) => id + ' ' + name).join('，') },
    instruction: { type: 'string', description: '独立的任务说明、必要背景、约束和交付标准' },
    model: { type: 'string', description: '默认 current，换模型才需 list_agent_models 的 provider/id' },
    files: { type: 'array', items: { type: 'string' }, description: '分配给该项的可写文件相对路径，不能是目录或通配符。默认只读' },
  },
};

async function availableModels(runtime, current, signal) {
  const models = new Map();
  if (current) models.set(modelKey(current), current);
  try {
    for (const model of await runtime.getAvailable(undefined, { signal })) {
      if (!model.type || model.type === 'chat') models.set(modelKey(model), model);
    }
  } catch (error) { signal?.throwIfAborted(); if (!current) throw error; }
  return models;
}

// One task can stop waiting for the shared catalog while the others continue.
async function waitForCatalog(catalog, signal) {
  signal.throwIfAborted();
  let abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try { return await Promise.race([catalog, cancelled]); }
  finally { signal.removeEventListener('abort', abort); }
}

function addUsage(job, usage) {
  if (!usage) return;
  const n = x => Number.isFinite(x) && x > 0 ? x : 0;
  const call = { input: n(usage.input), output: n(usage.output), cacheRead: n(usage.cacheRead), cacheWrite: n(usage.cacheWrite),
    cacheWrite1h: Math.min(n(usage.cacheWrite), n(usage.cacheWrite1h)),
    totalTokens: n(usage.totalTokens), cost: { total: n(usage.cost?.total), ...(usage.cost?.currency === 'CNY' && { currency: 'CNY' }) } };
  call.totalTokens ||= call.input + call.output + call.cacheRead + call.cacheWrite;
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'totalTokens']) job.usage[key] += call[key];
  job.usage.cost.total += call.cost.total;
  job.usageCalls.push({ timestamp: Date.now(), usage: call });
}

// One coordinator per bridge. Work is owned by a session object, never by the
// currently focused chat. File reservations also cover other open chats.
export class SubagentCoordinator {
  #sessions = new WeakMap();
  #reservations = new Set();

  tools({ cwd, session, services, remote }) {
    const runtime = services.modelRuntime;
    return [{
      name: 'list_agent_models', label: '查看协作模型',
      description: '已确定需要协作且考虑换模型时，查询可用 ID。沿用当前模型无需查询。比较上下文、推理能力和单价时设 verbose。',
      parameters: { type: 'object', additionalProperties: false, properties: { verbose: { type: 'boolean' } } },
      execute: async (_id, args, signal) => {
        const main = session().model;
        const models = await availableModels(runtime, main, signal);
        const list = [...models].map(([model, m]) => args.verbose
          ? { model, contextWindow: m.contextWindow, reasoning: !!m.reasoning, cost: m.cost }
          : { model });
        return { content: text(JSON.stringify({ current: main && modelKey(main), models: list })), details: {} };
      },
    }, {
      name: 'delegate_tasks', label: '子 Agent 协作', executionMode: 'sequential',
      description: '有明确并行收益时，将独立任务放在同一批；主助手等待整批结束。简单任务或常规复查自行处理。用户指定、重试或高价值独立复核可单独委派。自行选择模型和数量，每项标注 role。失败先核对原因。',
      parameters: { type: 'object', additionalProperties: false, required: ['tasks'],
        properties: { tasks: { type: 'array', minItems: 1, items: taskSchema } } },
      execute: (toolCallId, { tasks }, signal, onUpdate) => {
        const owner = session();
        const active = owner.getActiveToolNames();
        const allowProject = !remote() && active.includes('read');
        const canWrite = allowProject && active.includes('write') && active.includes('edit');
        const rules = allowProject ? services.resourceLoader?.getAgentsFiles?.().agentsFiles || [] : [];
        const context = rules.map(file => redactDiagnostics(file.content)).join('\n\n');
        return this.execute({ owner, cwd, runtime, tasks, toolCallId, signal, onUpdate, allowProject, canWrite, context });
      },
    }];
  }

  isReserved(cwd, file) {
    if (!this.#reservations.size || typeof file !== 'string') return false;
    if (file.startsWith('file://')) {
      try { file = fileURLToPath(file); } catch { return false; }
    }
    if (/^~[\\/]/.test(file)) file = path.join(os.homedir(), file.slice(2));
    const key = fileKey(cwd, file);
    let actual;
    try { actual = fileKey(cwd, realpathSync(key)); } catch { /* New files can still match by path. */ }
    return [...this.#reservations].some(entry => entry.keys.includes(key) || entry.keys.includes(actual));
  }

  // Acquire all paths together. Waiting for one shared file never takes a
  // slot away from an independent task and cannot deadlock on another path.
  #reserve(keys, signal) {
    const blocked = () => {
      for (const entry of this.#reservations) {
        if (entry === reservation) break;
        if (entry.keys.some(key => keys.includes(key))) return true;
      }
      return false;
    };
    const release = () => {
      this.#reservations.delete(reservation);
      for (const entry of this.#reservations) entry.wake?.();
    };
    const reservation = { keys, wake: undefined };
    this.#reservations.add(reservation);
    return new Promise((resolve, reject) => {
      const abort = () => {
        release();
        reject(signal.reason);
      };
      reservation.wake = () => {
        if (blocked()) return;
        signal.removeEventListener('abort', abort);
        reservation.wake = undefined;
        resolve(release);
      };
      signal.addEventListener('abort', abort, { once: true });
      reservation.wake();
    });
  }

  async execute({ owner, cwd, runtime, tasks, toolCallId, signal, onUpdate, allowProject, canWrite, context }) {
    if (!Array.isArray(tasks) || !tasks.length || tasks.some(t => !t?.title?.trim() || !t.instruction?.trim())) throw Error('请提供每个子任务的标题和指令');
    signal?.throwIfAborted();
    const batches = this.#sessions.get(owner) || new Map();
    if (batches.has(toolCallId)) throw Error('协作任务已在执行');
    this.#sessions.set(owner, batches);
    const current = owner.model;
    const jobs = tasks.map(t => ({
      id: randomUUID(), role: subagentRole(t), title: redactDiagnostics(t.title.trim()), instruction: redactDiagnostics(t.instruction.trim()), files: t.files || [],
      model: !t.model || t.model === 'current' ? modelKey(current) : t.model,
      status: 'waiting', attempt: 0, startedAt: Date.now(), steps: [], result: undefined, error: undefined,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { total: 0 } }, usageCalls: [],
    }));
    const running = new Map();
    let timer, closed = false, cancelled = false;
    const publish = () => {
      timer = undefined;
      if (closed || !onUpdate) return;
      try {
        Promise.resolve(onUpdate({ content: [], details: { subagents: structuredClone(jobs) } })).catch(() => {});
      } catch { /* Closing a view must not interrupt the running batch. */ }
    };
    const changed = () => { if (!timer && !closed) timer = setTimeout(publish, 70); };
    const lookup = new AbortController();
    const abort = () => {
      cancelled = true;
      for (const child of running.values()) child.controller.abort();
      lookup.abort();
    };
    let models;
    const launch = job => {
      const controller = new AbortController();
      const childSignal = controller.signal;
      const additions = [];
      job.attempt++;
      job.status = 'waiting';
      delete job.endedAt;
      delete job.error;
      const run = async () => {
        let release;
        try {
          if (job.files.length && !canWrite) throw Error('当前会话未授权子 Agent 写入项目文件');
          // Register in the model's original order, before any asynchronous
          // path checks. A later task must not win because it has fewer files.
          if (job.files.length) {
            release = await this.#reserve(job.files.map(file => fileKey(cwd, file)), childSignal);
            childSignal.throwIfAborted();
            job.files = await resolveSubagentFiles(cwd, job.files, childSignal);
          }
          childSignal.throwIfAborted();
          let model = current;
          if (job.model !== modelKey(current)) {
            models ||= availableModels(runtime, current, lookup.signal);
            model = (await waitForCatalog(models, childSignal)).get(job.model);
          }
          childSignal.throwIfAborted();
          if (!model) throw Error('模型不可用，请查询可用模型并重新分配');
          job.provider = model.provider;
          job.modelId = model.id;
          job.status = 'running';
          changed();
          const instruction = job.instruction;
          additions.length = 0;
          const steps = new Map();
          const result = await runSubagent({ cwd, runtime, model, allowProject, context, instruction, files: job.files,
            signal: childSignal, takeInstructions: () => additions.splice(0),
            onUsage: usage => { addUsage(job, usage); changed(); },
            onStep: step => {
              if (steps.has(step.id)) Object.assign(steps.get(step.id), step);
              else { const item = { ...step }; steps.set(step.id, item); job.steps.push(item); }
              changed();
            },
          });
          childSignal.throwIfAborted();
          job.result = redactDiagnostics(result);
          job.status = 'completed';
        } catch (error) {
          job.status = childSignal.aborted ? 'cancelled' : 'failed';
          job.error = childSignal.aborted ? '已停止' : redactDiagnostics(error?.message || '子任务执行失败');
        } finally {
          job.endedAt = Date.now();
          for (const step of job.steps) if (step.status === 'running') Object.assign(step, { status: 'failed', endedAt: job.endedAt });
          release?.();
          running.delete(job.id);
          changed();
        }
      };
      const child = { controller, additions, promise: undefined };
      running.set(job.id, child);
      child.promise = run();
      changed();
    };
    const control = ({ jobId, action, text: value }) => {
      const job = jobs.find(j => j.id === jobId), child = running.get(jobId);
      if (!job || closed || cancelled) throw Error('子任务已结束');
      if (action === 'retry' && !child && ['cancelled', 'failed'].includes(job.status)) {
        models = undefined;
        return launch(job);
      }
      if (!child || child.controller.signal.aborted) throw Error('子任务已结束');
      if (action === 'stop') return child.controller.abort();
      if (action !== 'instruct' || !value?.trim()) throw Error('请填写补充指令');
      const addition = redactDiagnostics(value.trim());
      child.additions.push(addition);
      job.instruction += '\n\n补充指令\n' + addition;
      changed();
    };
    batches.set(toolCallId, { control, abort });
    signal?.addEventListener('abort', abort, { once: true });
    try {
      for (const job of jobs) launch(job);
      clearTimeout(timer);
      publish();
      while (running.size) await Promise.all([...running.values()].map(child => child.promise));
      const reports = jobs.map(({ title, status, model, files, result, error }) => ({ title, status, model, files, result, error }));
      return { content: text('以下为子任务报告，请核实结果、解决遗漏并统一验收。\n' + JSON.stringify(reports)), details: { subagents: jobs } };
    } finally {
      closed = true;
      abort();
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      batches.delete(toolCallId);
    }
  }

  abort(owner) {
    for (const batch of this.#sessions.get(owner)?.values() || []) batch.abort();
  }

  control(owner, request) {
    const batch = this.#sessions.get(owner)?.get(request.toolCallId);
    if (!batch) return false;
    batch.control(request);
    return true;
  }
}
