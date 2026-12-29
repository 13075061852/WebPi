import { createMediaProgress } from '../media/media-progress.mjs';

const stages = {
  preparing: '正在提交视频',
  queued: '视频排队中',
  running: '正在生成视频',
  downloading: '正在下载视频',
};

function normalizeStage(status) {
  if (status === 'succeeded') return 'downloading';
  return Object.hasOwn(stages, status) ? status : 'running';
}

function formatEstimate(estimate, usage) {
  const formatUnit = unit => unit === 'Credits' ? '积分' : (unit || '');
  if (usage && Number.isFinite(usage.amount)) {
    const val = Number(usage.amount.toFixed(4));
    return `消耗 ${val}${formatUnit(usage.unit) ? ` ${formatUnit(usage.unit)}` : ''}`;
  }
  if (estimate?.available && Number.isFinite(estimate.total)) {
    const val = Number(estimate.total.toFixed(4));
    return `预估 ${val}${formatUnit(estimate.currency) ? ` ${formatUnit(estimate.currency)}` : ''}`;
  }
  return '';
}

function appendMetaItem(container, text, className = '') {
  if (!text) return;
  const doc = container.ownerDocument;
  if (container.childElementCount) {
    const sep = doc.createElement('span');
    sep.className = 'video-generation-sep';
    sep.setAttribute('aria-hidden', 'true');
    sep.textContent = '·';
    container.append(sep);
  }
  const span = doc.createElement('span');
  if (className) span.className = className;
  span.textContent = text;
  container.append(span);
}

export function mountVideoProgress(parent, initial = {}) {
  const row = createMediaProgress(parent, 'video');
  const { card, label } = row;
  const specsEl = parent.ownerDocument.createElement('div');
  specsEl.className = 'video-generation-specs';
  const footEl = parent.ownerDocument.createElement('div');
  footEl.className = 'video-generation-foot';
  card.append(specsEl, footEl);

  const state = {
    startedAt: Number.isFinite(initial.startedAt) && initial.startedAt > 0 ? initial.startedAt : Date.now(),
    stage: normalizeStage(initial.status || initial.stage || 'preparing'),
    providerName: '',
    model: '',
    duration: null,
    resolution: '',
    ratio: '',
    prompt: '',
    hasFirstFrame: false,
    taskId: '',
    estimate: null,
    usage: null,
    progress: null,
  };
  let active = true;

  const syncSpecs = () => {
    specsEl.replaceChildren();
    const modelLabel = [state.providerName, state.model].filter(Boolean).join(' · ');
    const parts = [];
    if (modelLabel) { appendMetaItem(specsEl, modelLabel, 'video-generation-model'); parts.push(modelLabel); }
    if (Number.isFinite(state.duration) && state.duration > 0) { appendMetaItem(specsEl, `${state.duration}秒`); parts.push(`${state.duration}秒`); }
    if (state.resolution) { appendMetaItem(specsEl, state.resolution); parts.push(state.resolution); }
    if (state.ratio) { appendMetaItem(specsEl, state.ratio); parts.push(state.ratio); }
    if (state.hasFirstFrame) { appendMetaItem(specsEl, '首帧参考', 'video-generation-ref'); parts.push('首帧参考'); }
    specsEl.title = parts.join(' · ');
    specsEl.hidden = !specsEl.childElementCount;
  };

  const syncFoot = (errorText = '') => {
    if (state.taskId) {
      card.dataset.taskId = state.taskId;
      label.title = `任务 ID：${state.taskId}`;
    } else {
      delete card.dataset.taskId;
      label.removeAttribute('title');
    }
    if (errorText) {
      footEl.textContent = errorText;
      footEl.classList.add('is-error');
      footEl.hidden = false;
      return;
    }
    footEl.classList.remove('is-error');
    footEl.hidden = true;
  };

  const update = (next = {}) => {
    if (!active) return;
    if (Number.isFinite(next.startedAt) && next.startedAt > 0) state.startedAt = next.startedAt;
    if (next.status || next.stage) {
      const stage = normalizeStage(next.status || next.stage);
      if (state.stage !== stage) state.progress = null;
      state.stage = stage;
    }
    if (next.provider_name || next.providerName || next.provider) state.providerName = next.provider_name || next.providerName || next.provider;
    if (next.model) state.model = next.model;
    if (Number.isFinite(Number(next.duration)) && Number(next.duration) > 0) state.duration = Number(next.duration);
    if (next.resolution) state.resolution = String(next.resolution);
    if (next.ratio) state.ratio = String(next.ratio);
    if (typeof next.prompt === 'string' && next.prompt.trim()) state.prompt = next.prompt;
    if (typeof next.hasFirstFrame === 'boolean') state.hasFirstFrame = next.hasFirstFrame;
    else if (next.first_frame || next.firstFrame) state.hasFirstFrame = true;
    if (next.task_id || next.taskId) state.taskId = String(next.task_id || next.taskId);
    if (next.estimate || next.billing?.estimate) state.estimate = next.estimate || next.billing.estimate;
    if (next.usage || next.billing?.actual) state.usage = next.usage || next.billing.actual;
    // A completed provider job can still carry its last generation percentage.
    // File transfer has no progress measurement of its own.
    if (state.stage === 'downloading') state.progress = null;
    else if (Object.hasOwn(next, 'progress')) state.progress = next.progress;
    row.update(stages[state.stage], state.startedAt, state.prompt, formatEstimate(state.estimate, state.usage), state.progress);
    syncSpecs();
    syncFoot();
  };

  update(initial);
  return {
    card, tick: row.tick, update, remove: row.remove,
    get statusText() { return label.textContent + '…'; },
    finish(resultState, errorText = '') {
      if (!active) return;
      active = false;
      row.finish(resultState);
      if (errorText) syncFoot(errorText);
    },
  };
}
