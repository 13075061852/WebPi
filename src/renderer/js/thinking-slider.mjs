const levels = {
  off: ['关闭', '直接回答，不启用额外推理'],
  minimal: ['极简', '优先响应速度，适合简单问答'],
  low: ['低', '轻量推理，适合日常任务'],
  medium: ['中', '平衡响应速度与推理深度'],
  high: ['高', '深入推理，适合复杂任务'],
  xhigh: ['超高', '更长时间推理，可能消耗更多额度'],
  max: ['Ultra', '推理最深入，可能消耗更多额度'],
};

export function createThinkingSlider({ openModal, closeModal, applyState, toast }) {
  const chip = document.getElementById('btnThink');
  const modal = document.getElementById('thinkModal');
  const panel = /** @type {HTMLElement} */ (modal.querySelector('.modal-panel'));
  const controls = /** @type {HTMLElement} */ (modal.querySelector('.think-control'));
  const model = document.getElementById('thinkModel');
  const range = /** @type {HTMLInputElement} */ (document.getElementById('thinkRange'));
  const min = /** @type {HTMLButtonElement} */ (document.getElementById('thinkMin'));
  const max = /** @type {HTMLButtonElement} */ (document.getElementById('thinkMax'));
  const reset = /** @type {HTMLButtonElement} */ (document.getElementById('thinkReset'));
  const ticks = document.getElementById('thinkTicks');
  const hint = document.getElementById('thinkHint');
  let state, choices = [], neutral = 0, previewing = false, revision = 0;

  function position() {
    if (modal.hidden) return;
    const anchor = chip.getBoundingClientRect();
    const left = Math.max(10, Math.min(innerWidth - panel.offsetWidth - 10, anchor.right - panel.offsetWidth + 16));
    const top = Math.max(10, Math.min(innerHeight - panel.offsetHeight - 10, anchor.top - panel.offsetHeight - 9));
    panel.style.left = left + 'px';
    panel.style.top = top + 'px';
  }
  window.addEventListener('resize', position);
  new ResizeObserver(position).observe(panel);

  function paint(index) {
    const level = choices[index] || 'off';
    const [label, description] = levels[level];
    document.getElementById('thinkLabel').textContent = label;
    hint.textContent = !state?.model ? '请先选择模型' : !range.disabled ? description :
      level === 'off' ? '当前模型不支持额外推理' : '当前模型仅支持此档强度';
    range.value = String(index);
    range.setAttribute('aria-valuetext', label);
    panel.style.setProperty('--progress', (100 * index / Math.max(1, choices.length - 1)) + '%');
    min.classList.toggle('active', index === 0);
    max.classList.toggle('active', index === choices.length - 1);
    Array.from(ticks.children).forEach((tick, i) => tick.classList.toggle('lit', i <= index));
  }

  function configure() {
    const supported = state?.thinkingLevels?.filter(id => Object.hasOwn(levels, id)) || [];
    choices = supported.length ? supported : ['off'];
    const last = choices.length - 1;
    // Mirror Pi's clamp: medium or the next stronger level, then the highest below it.
    const balanced = choices.findIndex(id => ['medium','high','xhigh','max'].includes(id));
    neutral = balanced < 0 ? last : balanced;
    range.max = String(last);
    range.disabled = min.disabled = max.disabled = reset.disabled = !last;
    controls.hidden = !last;
    reset.hidden = !last;
    min.title = '最低强度 · ' + levels[choices[0]][0];
    max.title = '最高强度 · ' + levels[choices[last]][0];
    reset.title = '重置为' + levels[choices[neutral]][0];
    model.querySelector('span').textContent = state?.model?.name || '选择模型';
    model.setAttribute('aria-label', model.querySelector('span').textContent + ' · 切换模型');
    model.querySelector('span').title = model.getAttribute('aria-label');
    ticks.replaceChildren();
    for (let i = 0; last > 0 && i <= last; i++) {
      const tick = document.createElement('i');
      tick.style.left = (i / last * 100) + '%';
      ticks.append(tick);
    }
    paint(Math.max(0, choices.indexOf(state?.thinkingLevel)));
  }

  function sync(next) {
    const changed = next.sessionId !== state?.sessionId || next.model?.id !== state?.model?.id ||
      next.model?.provider !== state?.model?.provider || next.thinkingLevels?.join() !== state?.thinkingLevels?.join();
    const previous = state?.thinkingLevel;
    state = next;
    const level = next.thinkingLevel || 'off';
    const label = levels[level]?.[0] || level;
    document.getElementById('thinkChip').textContent = label;
    chip.setAttribute('aria-label', '思考强度 · ' + label);
    if (changed) {
      revision++;
      previewing = false;
      if (modal.classList.contains('show')) closeModal(modal);
    } else if (!modal.hidden && !previewing && previous !== level) {
      paint(Math.max(0, choices.indexOf(level)));
    }
  }

  async function commit(index) {
    if (range.disabled || !modal.classList.contains('show')) return;
    const id = ++revision;
    previewing = true;
    paint(index);
    try {
      const result = await window.halo.setThinking(choices[index]);
      if (revision !== id) return;
      if (!result?.ok) throw Error(result?.error || '请稍后重试');
      applyState(result.data);
    } catch (error) {
      if (revision === id) toast('思考强度设置失败：' + error.message, 'err');
    } finally {
      if (revision === id) {
        previewing = false;
        paint(Math.max(0, choices.indexOf(state?.thinkingLevel)));
      }
    }
  }

  function open() {
    previewing = false;
    configure();
    openModal('thinkModal');
    position();
    if (!range.disabled) range.focus({ preventScroll: true });
  }
  chip.addEventListener('click', open);
  model.addEventListener('click', () => { closeModal(modal); openModal('modelModal'); });
  range.addEventListener('input', () => { previewing = true; paint(range.valueAsNumber); });
  range.addEventListener('change', () => void commit(range.valueAsNumber));
  min.addEventListener('click', () => void commit(0));
  max.addEventListener('click', () => void commit(choices.length - 1));
  reset.addEventListener('click', () => void commit(neutral));
  return { open, sync };
}
