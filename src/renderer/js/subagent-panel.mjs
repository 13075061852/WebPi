import { turnChevron } from './tool-icons.mjs';
import { redactDiagnostics } from '../../shared/environment-diagnostics.mjs';
import { subagentRole, subagentRoles } from '../../shared/subagent-roles.mjs';

const states = { waiting:'等待中', running:'进行中', completed:'已完成', cancelled:'已停止', failed:'失败' };
const active = status => status === 'running' || status === 'waiting';
const list = value => Array.isArray(value) ? value.filter(item => item && typeof item === 'object') : [];

// Fixed local geometry and labels only. Neither the model's arguments nor
// historic tool results are trusted as icon markup or style values.
const shapes = {
  research: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6',
  plan: 'M3 5h6v5H3z M15 14h6v5h-6z M6 10v5q0 2 2 2h7 M13 7h8 M17 3l4 4-4 4',
  design: 'M3 3l13 4 3 9-3 3-9-3z M3 3l7 7 M14 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm1 8 5-5 2 2-5 5z',
  implement: 'm7 6-5 6 5 6 M17 6l5 6-5 6 M14 3l-4 18',
  debug: 'M6 11a6 6 0 0 1 12 0v4a6 6 0 0 1-12 0z M6 11h12 M12 11v10 M7 3l2 3 M17 3l-2 3 M3 8l3 2 M3 14h3 M3 20l4-2 M21 8l-3 2 M21 14h-3 M21 20l-4-2',
  test: 'M8 3h8 M10 3v7l-6 9q-1 2 2 2h12q3 0 2-2l-6-9V3 M7 15h10',
  review: 'M12 2 4 5v6q0 7 8 11 8-4 8-11V5z m-4 10 3 3 5-6',
  docs: 'M5 3h9l5 5v13H5z M14 3v5h5 M9 12h6 M9 16h5',
  general: 'M8 3h8v6H8z M12 9v4 M5 16v-3h14v3 M2 16h6v5H2z M16 16h6v5h-6z',
};
function roleBadge(role, count = 1) {
  const badge = document.createElement('span');
  badge.className = 'subagent-role';
  badge.dataset.role = role;
  badge.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${shapes[role]}"/></svg>`;
  badge.append(subagentRoles[role] + (count > 1 ? ' ×' + count : ''));
  return badge;
}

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
      <div class="subagent-heading"><strong class="subagent-title"></strong></div>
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
  function update(next, index, role) {
    if (job && (job.status !== next.status || job.attempt !== next.attempt)) feedback.textContent = '';
    job = next;
    row.dataset.jobId = job.id || '';
    row.dataset.status = job.status;
    const badge = get('role');
    if (badge?.getAttribute('data-role') !== role) {
      badge?.remove();
      get('heading').prepend(roleBadge(role));
    }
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
    <summary class="subagent-summary">
      <span class="subagent-caption"><span class="subagent-roles"></span><span class="subagent-label"></span>
        <span class="subagent-subject"></span></span>
      <span class="subagent-meta"><span class="subagent-progress"></span><span class="subagent-elapsed"></span>${turnChevron}</span>
    </summary>
    <div class="subagent-body"><div class="subagent-notice"></div></div>`;
  const body = card.querySelector('.subagent-body'), notice = card.querySelector('.subagent-notice');
  const progress = card.querySelector('.subagent-progress');
  const badges = card.querySelector('.subagent-roles'), subject = card.querySelector('.subagent-subject');
  let roleSummary = '';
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
    const counts = new Map(), roles = new Map();
    const remaining = new Set(cards.keys());
    for (const [index, job] of jobs.entries()) {
      const key = job.id || index;
      remaining.delete(key);
      if (!cards.has(key)) cards.set(key, createJob({ control, elapsed, toolLabel, renderCost }));
      const entry = cards.get(key);
      const role = subagentRole(job);
      entry.update(job, index, role);
      if (body.children[index] !== entry.row) body.insertBefore(entry.row, body.children[index] || notice);
      counts.set(job.status, (counts.get(job.status) || 0) + 1);
      roles.set(role, (roles.get(role) || 0) + 1);
    }
    for (const key of remaining) { cards.get(key).row.remove(); cards.delete(key); }
    const description = [...roles].map(([role, n]) => subagentRoles[role] + ' ' + n + ' 项').join('、');
    if (description !== roleSummary) {
      roleSummary = description;
      badges.setAttribute('title', description);
      badges.replaceChildren(...[...roles].slice(0, 3).map(([role, n]) => roleBadge(role, n)));
      if (roles.size > 3) {
        const more = document.createElement('span');
        more.className = 'subagent-more';
        more.textContent = '+' + (roles.size - 3);
        more.setAttribute('aria-label', '另有 ' + (roles.size - 3) + ' 种分工，展开查看');
        badges.append(more);
      }
    }
    write(card.querySelector('.subagent-label'), jobs.length > 1 ? '子 Agent · ' + jobs.length + ' 项任务' : '子 Agent');
    write(subject, jobs.length === 1 ? plain(jobs[0].title) : '');
    subject.setAttribute('title', subject.textContent);
    progress.replaceChildren();
    for (const status of ['failed','cancelled','running','waiting','completed']) {
      if (!counts.has(status)) continue;
      if (progress.childNodes.length) progress.append(' · ');
      const count = document.createElement('span');
      count.dataset.status = status;
      count.textContent = states[status] + (jobs.length > 1 ? ' ' + counts.get(status) : '');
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
