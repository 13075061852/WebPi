const stages = { preparing: '正在准备', submitting: '正在提交', generating: '正在生成', saving: '正在保存' };
const stageOrder = ['preparing', 'submitting', 'generating', 'saving'];
const stageShort = { preparing: '准备', submitting: '提交', generating: '生成', saving: '保存' };

// The service provides no measured percentage. Keep the indicator indeterminate.
export function mountImageProgress(parent, { startedAt = Date.now(), stage = 'preparing', prompt = '', referenceCount = 0 } = {}) {
  const card = document.createElement('div');
  card.className = 'image-generation-progress';
  card.setAttribute('aria-busy', 'true');
  card.innerHTML = `<div class="image-generation-canvas" aria-hidden="true">
      <div class="image-generation-dots"></div>
      <div class="image-generation-glow"></div>
      <svg class="image-generation-icon" viewBox="0 0 32 32" fill="none"><rect x="5" y="7" width="22" height="19" rx="4"/><circle cx="12" cy="13" r="2"/><path d="m6 23 6-6 4 4 4-5 6 7"/></svg>
    </div>
    <div class="image-generation-body">
      <div class="image-generation-meta">
        <span class="image-generation-status"><span class="image-generation-pulse" aria-hidden="true"></span><span class="image-generation-stage" role="status"></span></span>
        <span class="image-generation-elapsed"></span>
      </div>
      <div class="image-generation-prompt" hidden></div>
      <div class="image-generation-tags" hidden></div>
      <div class="image-generation-steps" aria-hidden="true">${stageOrder.map(key => `<span class="image-generation-step" data-step="${key}">${stageShort[key]}</span>`).join('')}</div>
      <div class="image-generation-track" role="progressbar" aria-label="图片生成进度"><span></span></div>
    </div>`;
  parent.append(card);
  const label = card.querySelector('.image-generation-stage');
  const elapsed = card.querySelector('.image-generation-elapsed');
  const promptEl = /** @type {HTMLDivElement} */ (card.querySelector('.image-generation-prompt'));
  const tagsEl = /** @type {HTMLDivElement} */ (card.querySelector('.image-generation-tags'));
  const stepEls = [...card.querySelectorAll('.image-generation-step')];
  let active = true;

  const syncDetails = (nextPrompt, nextRefs) => {
    if (typeof nextPrompt === 'string') {
      const cleaned = nextPrompt.replace(/\s+/g, ' ').trim();
      if (cleaned) {
        promptEl.textContent = cleaned;
        promptEl.title = cleaned;
        promptEl.hidden = false;
      }
    }
    const count = Number(nextRefs);
    if (Number.isFinite(count) && count > 0) {
      tagsEl.innerHTML = `<span class="image-generation-tag">参考图 ×${count}</span>`;
      tagsEl.hidden = false;
    }
  };
  const syncSteps = () => {
    const idx = Math.max(0, stageOrder.indexOf(stage));
    stepEls.forEach((el, i) => {
      el.classList.toggle('is-done', i < idx);
      el.classList.toggle('is-active', i === idx);
    });
  };
  const tick = () => {
    const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
    elapsed.textContent = seconds < 60 ? `${seconds}秒` : `${Math.floor(seconds / 60)}分${seconds % 60}秒`;
  };
  const update = (progress = {}) => {
    if (!active) return;
    if (Number.isFinite(progress.startedAt) && progress.startedAt > 0) startedAt = progress.startedAt;
    if (stages[progress.stage]) stage = progress.stage;
    syncDetails(progress.prompt, progress.referenceCount);
    label.textContent = stages[stage] || stages.generating;
    syncSteps();
    tick();
  };
  syncDetails(prompt, referenceCount);
  update();
  return { card, tick, update, get statusText() { return label.textContent; }, remove: () => card.remove(), finish: state => {
    if (!active) return;
    active = false;
    tick();
    card.setAttribute('aria-busy', 'false');
    card.classList.add('is-settled');
    card.classList.toggle('is-error', state === 'failed');
    card.classList.toggle('is-cancelled', state === 'cancelled');
    stepEls.forEach(el => {
      el.classList.toggle('is-done', state === 'succeeded');
      el.classList.remove('is-active');
    });
    card.querySelector('.image-generation-track')?.remove();
    label.textContent = { succeeded: '生成完成', failed: '生成失败', cancelled: '已取消' }[state] || '已结束';
  } };
}
