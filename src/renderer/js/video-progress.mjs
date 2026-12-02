const stages = {
  preparing: '正在提交任务',
  queued: '云端排队中',
  running: '正在生成视频',
  downloading: '正在下载保存',
  succeeded: '正在下载保存',
};
const stageOrder = ['preparing', 'queued', 'running', 'downloading'];
const stageShort = { preparing: '提交', queued: '排队', running: '生成', downloading: '下载' };
const turnLabels = {
  preparing: '正在提交视频…',
  queued: '视频云端排队中…',
  running: '正在生成视频…',
  downloading: '正在下载视频…',
  succeeded: '正在下载视频…',
};

function normalizeStage(status) {
  if (status === 'succeeded' || status === 'downloading') return 'downloading';
  if (stageOrder.includes(status)) return status;
  return 'running';
}

function formatEstimate(estimate, usage) {
  const formatUnit = unit => unit === 'Credits' ? '积分' : (unit || '');
  if (usage && Number.isFinite(usage.amount)) {
    const val = Number(usage.amount.toFixed(4));
    return `消耗 ${val}${formatUnit(usage.unit) ? ` ${formatUnit(usage.unit)}` : ''}`;
  }
  if (estimate?.available && Number.isFinite(estimate.total)) {
    const val = Number(estimate.total.toFixed(4));
    return `预估 ≈ ${val}${formatUnit(estimate.currency) ? ` ${formatUnit(estimate.currency)}` : ''}`;
  }
  return '';
}

function addSpecChip(container, text, className = 'video-generation-tag') {
  if (!text) return;
  const span = container.ownerDocument.createElement('span');
  span.className = className;
  span.textContent = text;
  container.append(span);
}

// Indeterminate progress unless the platform reports an explicit 0..100 numeric percentage.
export function mountVideoProgress(parent, initial = {}) {
  const doc = parent.ownerDocument;
  const card = doc.createElement('div');
  card.className = 'video-generation-progress';
  card.setAttribute('aria-busy', 'true');
  card.innerHTML = `<div class="video-generation-canvas" aria-hidden="true">
      <div class="video-generation-dots"></div>
      <div class="video-generation-glow"></div>
      <svg class="video-generation-icon" viewBox="0 0 32 32" fill="none"><rect x="4" y="7" width="24" height="18" rx="4"/><path d="m13.5 12.2 7 3.8-7 3.8Z"/></svg>
      <span class="video-generation-badge" hidden></span>
    </div>
    <div class="video-generation-body">
      <div class="video-generation-meta">
        <span class="video-generation-status"><span class="video-generation-pulse" aria-hidden="true"></span><span class="video-generation-stage" role="status"></span></span>
        <span class="video-generation-right">
          <span class="video-generation-percent" hidden></span>
          <span class="video-generation-elapsed"></span>
        </span>
      </div>
      <div class="video-generation-specs" hidden></div>
      <div class="video-generation-prompt" hidden></div>
      <div class="video-generation-steps" aria-hidden="true">${stageOrder.map(key => `<span class="video-generation-step" data-step="${key}">${stageShort[key]}</span>`).join('')}</div>
      <div class="video-generation-track" role="progressbar" aria-label="视频生成进度"><span></span></div>
      <div class="video-generation-foot" hidden></div>
    </div>`;
  parent.append(card);

  const label = card.querySelector('.video-generation-stage');
  const elapsed = card.querySelector('.video-generation-elapsed');
  const percentEl = card.querySelector('.video-generation-percent');
  const badgeEl = card.querySelector('.video-generation-badge');
  const specsEl = card.querySelector('.video-generation-specs');
  const promptEl = card.querySelector('.video-generation-prompt');
  const footEl = card.querySelector('.video-generation-foot');
  const trackEl = card.querySelector('.video-generation-track');
  const barEl = trackEl.querySelector('span');
  const stepEls = [...card.querySelectorAll('.video-generation-step')];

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

  const syncCanvasBadge = () => {
    const text = state.ratio || state.resolution || '';
    badgeEl.textContent = text;
    badgeEl.hidden = !text;
  };

  const syncSpecs = () => {
    specsEl.replaceChildren();
    const modelLabel = [state.providerName, state.model].filter(Boolean).join(' · ');
    if (modelLabel) addSpecChip(specsEl, modelLabel, 'video-generation-tag is-model');
    if (Number.isFinite(state.duration) && state.duration > 0) addSpecChip(specsEl, `${state.duration}秒`);
    if (state.resolution) addSpecChip(specsEl, state.resolution);
    if (state.ratio) addSpecChip(specsEl, state.ratio);
    if (state.hasFirstFrame) addSpecChip(specsEl, '首帧参考', 'video-generation-tag is-accent');
    const costText = formatEstimate(state.estimate, state.usage);
    if (costText) addSpecChip(specsEl, costText, 'video-generation-tag is-cost');
    specsEl.hidden = !specsEl.childElementCount;
  };

  const syncPrompt = () => {
    const cleaned = String(state.prompt || '').replace(/\s+/g, ' ').trim();
    if (!cleaned) return;
    promptEl.textContent = cleaned;
    promptEl.title = cleaned;
    promptEl.hidden = false;
  };

  const syncFoot = (errorText = '') => {
    if (errorText) {
      footEl.textContent = errorText;
      footEl.classList.add('is-error');
      footEl.hidden = false;
      return;
    }
    footEl.classList.remove('is-error');
    if (state.taskId) {
      footEl.textContent = `任务 ID · ${state.taskId}`;
      footEl.title = state.taskId;
      footEl.hidden = false;
    } else {
      footEl.hidden = true;
    }
  };

  const syncProgress = () => {
    if (Number.isFinite(state.progress) && state.progress >= 0 && state.progress <= 100) {
      const pct = Math.round(state.progress);
      percentEl.textContent = `${pct}%`;
      percentEl.hidden = false;
      trackEl.classList.add('is-determinate');
      trackEl.setAttribute('aria-valuemin', '0');
      trackEl.setAttribute('aria-valuemax', '100');
      trackEl.setAttribute('aria-valuenow', String(pct));
      barEl.style.width = `${Math.max(4, pct)}%`;
    } else {
      percentEl.hidden = true;
      trackEl.classList.remove('is-determinate');
      trackEl.removeAttribute('aria-valuemin');
      trackEl.removeAttribute('aria-valuemax');
      trackEl.removeAttribute('aria-valuenow');
      barEl.style.width = '';
    }
  };

  const syncSteps = () => {
    const idx = Math.max(0, stageOrder.indexOf(state.stage));
    stepEls.forEach((el, i) => {
      el.classList.toggle('is-done', i < idx);
      el.classList.toggle('is-active', i === idx);
    });
  };

  const tick = () => {
    const seconds = Math.max(0, Math.floor((Date.now() - state.startedAt) / 1000));
    elapsed.textContent = seconds < 60 ? `${seconds}秒` : `${Math.floor(seconds / 60)}分${seconds % 60}秒`;
  };

  const update = (next = {}) => {
    if (!active) return;
    if (Number.isFinite(next.startedAt) && next.startedAt > 0) state.startedAt = next.startedAt;
    if (next.status || next.stage) state.stage = normalizeStage(next.status || next.stage);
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
    if (typeof next.progress === 'number' && Number.isFinite(next.progress) && next.progress >= 0 && next.progress <= 100) {
      state.progress = next.progress;
    }

    label.textContent = stages[state.stage] || stages.running;
    syncCanvasBadge();
    syncSpecs();
    syncPrompt();
    syncFoot();
    syncProgress();
    syncSteps();
    tick();
  };

  update(initial);

  return {
    card,
    tick,
    update,
    get statusText() { return turnLabels[state.stage] || '正在生成视频…'; },
    remove: () => card.remove(),
    finish: (resultState, errorText = '') => {
      if (!active) return;
      active = false;
      tick();
      card.setAttribute('aria-busy', 'false');
      card.classList.add('is-settled');
      card.classList.toggle('is-error', resultState === 'failed');
      card.classList.toggle('is-cancelled', resultState === 'cancelled');
      stepEls.forEach(el => {
        el.classList.toggle('is-done', resultState === 'succeeded');
        el.classList.remove('is-active');
      });
      trackEl.remove();
      percentEl.hidden = true;
      label.textContent = { succeeded: '视频已生成', failed: '生成失败', cancelled: '已取消' }[resultState] || '已结束';
      if (errorText) syncFoot(errorText);
    },
  };
}
