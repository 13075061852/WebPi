import { toolIcon, turnChevron } from './tool-icons.mjs';
import { redactDiagnostics } from '../../shared/environment-diagnostics.mjs';

const states = { waiting:'等待中', running:'进行中', completed:'已完成', cancelled:'已停止', failed:'失败' };
const active = status => status === 'running' || status === 'waiting';
const list = value => Array.isArray(value) ? value.filter(item => item && typeof item === 'object') : [];

// Render only display fields, as text. Never render raw SDK content, reasoning
// blocks, command output, or markup supplied by a delegated model.
function plain(value) {
  if (typeof value !== 'string') return '';
  const visible = value.replace(/<(think(?:ing)?|analysis|reasoning)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '');
  return redactDiagnostics(visible).trim();
}
function write(el, text) {
  if (el.textContent !== text) el.textContent = text;
}
function usageText(usage) {
  if (!usage) return '';
  const { input = 0, output = 0, cacheRead = 0, cacheWrite = 0 } = usage;
  const cache = cacheRead + cacheWrite;
  const total = usage.totalTokens || input + output + cache;
  return [
    total && total.toLocaleString() + ' Token',
    total && '输入 ' + input.toLocaleString(),
    total && '输出 ' + output.toLocaleString(),
    cache && '缓存 ' + cache.toLocaleString(),
  ].filter(Boolean).join(' · ');
}

function createJob({ control, elapsed, toolLabel, renderCost }) {
  const row = document.createElement('section');
  row.className = 'subagent-job';
  row.innerHTML = `
    <div class="subagent-head">
      <strong class="subagent-title"></strong>
      <span class="subagent-status"></span><span class="subagent-time"></span>
      <div class="subagent-actions">
        <button type="button" class="subagent-instruct" aria-expanded="false">追加指令</button>
        <button type="button" class="subagent-stop">停止</button>
        <button type="button" class="subagent-retry">重试</button>
      </div>
    </div>
    <div class="subagent-model"></div>
    <form class="subagent-form" hidden>
      <textarea rows="2" placeholder="输入追加指令，Shift + Enter 换行"></textarea>
      <div class="subagent-actions">
        <button type="button" class="subagent-dismiss">取消</button>
        <button type="submit" class="subagent-send">发送</button>
      </div>
    </form>
    <div class="subagent-feedback" role="status"></div>
    <div class="subagent-instruction"></div>
    <div class="subagent-files"></div>
    <ol class="subagent-steps"></ol>
    <div class="subagent-result"></div>
    <div class="subagent-error"></div>
    <div class="subagent-usage"><span class="subagent-tokens"></span><span class="subagent-cost"></span></div>`;
  const get = name => row.querySelector('.subagent-' + name);
  const [instruct, stop, retry, dismiss, send] = row.querySelectorAll('button');
  const form = row.querySelector('form'), input = row.querySelector('textarea');
  const steps = row.querySelector('ol'), feedback = get('feedback');
  let job, operations = [], busy = false;

  function toggleForm(open) {
    form.hidden = !open;
    instruct.setAttribute('aria-expanded', String(open));
    if (open) input.focus();
    else if (!instruct.hidden) instruct.focus({ preventScroll:true });
  }

  async function run(action) {
    if (busy || !job.id || !row.isConnected) return;
    const text = action === 'instruct' ? input.value.trim() : undefined;
    if (action === 'instruct' && !text) { input.focus(); return; }
    busy = true;
    for (const button of [instruct, stop, retry, dismiss, send]) button.disabled = true;
    input.readOnly = true;
    feedback.classList.remove('is-error');
    feedback.textContent = { stop:'正在停止…', instruct:'正在发送…', retry:'正在重试…' }[action];
    try {
      const reply = await control(job.id, action, text);
      if (!reply?.ok) throw Error(reply?.error || '操作失败，请稍后重试');
      if (action === 'instruct') { input.value = ''; toggleForm(false); }
      feedback.textContent = { stop:'', instruct:'已追加指令', retry:'已请求重试' }[action];
    } catch (error) {
      feedback.classList.add('is-error');
      feedback.textContent = plain(error?.message) || '操作失败，请稍后重试';
    } finally {
      busy = false;
      for (const button of [instruct, stop, retry, dismiss, send]) button.disabled = false;
      input.readOnly = false;
    }
  }
  instruct.onclick = () => toggleForm(form.hidden);
  stop.onclick = () => run('stop');
  retry.onclick = () => run('retry');
  dismiss.onclick = () => toggleForm(false);
  form.onsubmit = event => { event.preventDefault(); void run('instruct'); };
  form.onkeydown = event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation();
      if (!busy) toggleForm(false);
    } else if (event.target === input && event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (!event.repeat) form.requestSubmit();
    }
  };

  function tick(now) {
    write(get('time'), elapsed(job, now));
    for (const [i, step] of operations.entries()) {
      if (step.status === 'running') write(steps.children[i].lastElementChild, elapsed(step, job.endedAt || now));
    }
  }

  // Keep the form, selection, scroll and any pending instruction intact when
  // the next batch of tool progress arrives.
  function update(next, index) {
    if (job && (job.status !== next.status || job.attempt !== next.attempt)) feedback.textContent = '';
    job = next;
    row.dataset.jobId = job.id || '';
    row.dataset.status = job.status;
    const title = plain(job.title) || '任务 ' + (index + 1);
    write(get('title'), title);
    write(get('status'), states[job.status]);
    write(get('model'), [plain(job.model), job.attempt > 1 && '第 ' + job.attempt + ' 次尝试'].filter(Boolean).join(' · '));
    write(get('instruction'), plain(job.instruction));
    write(get('files'), Array.isArray(job.files) ? job.files.map(plain).filter(Boolean).join('、') : '');
    write(get('result'), plain(job.result));
    write(get('error'), plain(job.error));
    write(get('tokens'), usageText(job.usage));
    renderCost(get('cost'), job);
    input.setAttribute('aria-label', '向「' + title + '」追加指令');
    for (const button of [instruct, stop, retry]) button.setAttribute('aria-label', button.textContent + ' · ' + title);
    stop.hidden = !job.id || !active(job.status);
    instruct.hidden = stop.hidden;
    retry.hidden = !job.id || !['failed','cancelled'].includes(job.status);
    if (instruct.hidden && !form.hidden) toggleForm(false);
    operations = list(job.steps).filter(step => !/^(?:think(?:ing)?|analysis|reasoning)$/i.test(step.tool));
    const pinned = steps.scrollHeight <= steps.scrollTop + steps.clientHeight + 3;
    while (steps.children.length > operations.length) steps.lastElementChild.remove();
    for (const [i, step] of operations.entries()) {
      let item = steps.children[i];
      if (!item) {
        item = document.createElement('li');
        item.className = 'subagent-step';
        item.innerHTML = '<span></span><span></span><span></span>';
        steps.append(item);
      }
      const status = step.status === 'running' && !active(job.status) ? job.status : step.status;
      item.setAttribute('data-status', status);
      const name = plain(step.tool), action = toolLabel(name), label = plain(step.label);
      write(item.children[0], label && action !== name && action !== label ? action + ' · ' + label : label || action);
      write(item.children[1], states[status] || '');
      write(item.children[2], elapsed(step, job.endedAt || Date.now()));
    }
    if (pinned) steps.scrollTop = steps.scrollHeight;
    tick(Date.now());
  }
  return { row, update, tick };
}

export function mountSubagentPanel({ toolCallId, tasks, startedAt, formatDuration, toolLabel, renderCost, control }) {
  const card = document.createElement('details');
  card.className = 'subagent-panel running';
  card.dataset.tool = 'delegate_tasks';
  card.dataset.toolCallId = toolCallId;
  card.innerHTML = `
    <summary class="subagent-summary">${toolIcon('task')}<span class="subagent-label"></span>
      <span class="subagent-progress"></span><span class="subagent-elapsed"></span>${turnChevron}</summary>
    <div class="subagent-body"><div class="subagent-notice"></div></div>`;
  const body = card.querySelector('.subagent-body'), notice = card.querySelector('.subagent-notice');
  const progress = card.querySelector('.subagent-progress');
  const cards = new Map();
  let jobs = list(tasks).map(task => ({ ...task, id:'', status:'waiting' }));
  let endedAt, finished = false;
  function elapsed(item, now) {
    const end = item.endedAt || (finished ? endedAt : now);
    if (!(item.startedAt > 0 && end >= item.startedAt)) return '';
    const ms = end - item.startedAt;
    return ms < 1000 && (finished || item.endedAt) ? '不足1秒' : formatDuration(ms / 1000);
  }
  function tick(now = Date.now()) {
    const time = elapsed({ startedAt, endedAt }, now);
    write(card.querySelector('.subagent-elapsed'), time && '用时 ' + time);
    if (card.open) for (const job of cards.values()) job.tick(now);
  }
  function render() {
    const counts = new Map();
    const remaining = new Set(cards.keys());
    for (const [index, job] of jobs.entries()) {
      const key = job.id || index;
      remaining.delete(key);
      if (!cards.has(key)) cards.set(key, createJob({ control, elapsed, toolLabel, renderCost }));
      const entry = cards.get(key);
      entry.update(job, index);
      if (body.children[index] !== entry.row) body.insertBefore(entry.row, body.children[index] || notice);
      counts.set(job.status, (counts.get(job.status) || 0) + 1);
    }
    for (const key of remaining) { cards.get(key).row.remove(); cards.delete(key); }
    write(card.querySelector('.subagent-label'), '子 Agent · ' + jobs.length + ' 项任务');
    progress.replaceChildren();
    for (const status of ['failed','cancelled','running','waiting','completed']) {
      if (!counts.has(status)) continue;
      if (progress.childNodes.length) progress.append(' · ');
      const count = document.createElement('span');
      count.dataset.status = status;
      count.textContent = states[status] + ' ' + counts.get(status);
      progress.append(count);
    }
    if (!progress.childNodes.length) progress.textContent = finished ? '未执行' : '准备中';
    tick();
  }
  function update(next) {
    const batch = list(next);
    if (finished || !batch.length) return;
    jobs = batch;
    render();
  }
  function finish(next, end, error, durationMs) {
    if (finished) return;
    finished = true;
    endedAt = end;
    card.classList.remove('running');
    const batch = list(next);
    if (batch.length) jobs = batch;
    else notice.textContent = plain(error) || '操作已结束，未收到完整结果';
    // Historical assistant timestamps can precede the call by the entire
    // generation interval. Use the SDK duration, then the actual job range.
    if (end > 0 && Number.isFinite(durationMs) && durationMs >= 0) startedAt = end - durationMs;
    else if (batch.length) {
      const first = batch.reduce((t, j) => j.startedAt > 0 ? Math.min(t, j.startedAt) : t, Infinity);
      if (Number.isFinite(first)) startedAt = first;
      endedAt ||= batch.reduce((t, j) => Math.max(t, j.endedAt || 0), 0);
    }
    jobs = jobs.map(job => active(job.status)
      ? { ...job, status:error ? 'failed' : 'cancelled', endedAt:end } : job);
    render();
  }
  card.ontoggle = () => tick();
  render();
  return { card, tick, update, finish };
}
