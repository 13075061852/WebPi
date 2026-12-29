import { mediaScene } from './media-scenes.mjs';

// The scene loops independently. Only a measured percentage fills the progress bar.
export function createMediaProgress(parent, kind) {
  const video = kind === 'video';
  const prefix = video ? 'video-generation' : 'image-generation';
  const card = parent.ownerDocument.createElement('div');
  card.className = `media-progress ${prefix}-progress`;
  card.setAttribute('aria-busy', 'true');
  card.innerHTML = `
    <div class="media-progress-track ${prefix}-track" role="progressbar" aria-label="${video ? '视频' : '图片'}生成进度">
      ${mediaScene(video)}
    </div>
    <div class="media-progress-head">
      <span class="media-progress-stage ${prefix}-stage" role="status"></span>
      <span class="media-progress-percent ${prefix}-percent" hidden></span>
      <span class="media-progress-detail media-progress-extra ${video ? 'video-generation-cost' : 'image-generation-tags'}" hidden></span>
      <span class="media-progress-detail media-progress-elapsed ${prefix}-elapsed"></span>
    </div>
    <div class="media-progress-prompt ${prefix}-prompt" hidden></div>`;
  parent.append(card);
  const label = card.querySelector('.media-progress-stage');
  const elapsed = card.querySelector(`.${prefix}-elapsed`);
  const extra = card.querySelector('.media-progress-extra');
  const promptEl = card.querySelector('.media-progress-prompt');
  const percent = card.querySelector('.media-progress-percent');
  const track = card.querySelector('.media-progress-track');
  let startedAt = Date.now(), active = true;

  function tick() {
    if (!active) return;
    const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
    const time = seconds < 60 ? `${seconds}秒` : `${Math.floor(seconds / 60)}分${seconds % 60}秒`;
    if (elapsed.textContent !== time) elapsed.textContent = time;
  }

  function update(stage, start, prompt, detail, progress = null) {
    if (!active) return;
    if (Number.isFinite(start) && start > 0) startedAt = start;
    if (label.textContent !== stage) label.textContent = stage;
    if (typeof prompt === 'string' && prompt.trim()) {
      promptEl.textContent = promptEl.title = prompt.replace(/\s+/g, ' ').trim();
      promptEl.hidden = false;
    }
    if (detail !== undefined) {
      extra.textContent = detail;
      extra.hidden = !detail;
    }
    const measured = Number.isFinite(progress) && progress >= 0 && progress <= 100;
    card.classList.toggle('is-determinate', measured);
    percent.hidden = !measured;
    if (measured) {
      const value = Math.round(progress);
      percent.textContent = `${value}%`;
      track.setAttribute('aria-valuenow', String(value));
      card.style.setProperty('--media-percent', `${value}%`);
    } else {
      track.removeAttribute('aria-valuenow');
      card.style.removeProperty('--media-percent');
    }
    tick();
  }

  function finish(state) {
    if (!active) return;
    tick();
    active = false;
    card.setAttribute('aria-busy', 'false');
    card.classList.add('is-settled');
    card.classList.remove('is-determinate');
    card.classList.toggle('is-error', state === 'failed');
    track.remove();
    percent.hidden = true;
    label.textContent = { succeeded: video ? '视频已生成' : '生成完成', failed: '生成失败', cancelled: '已取消' }[state] || '已结束';
  }

  return { card, label, tick, update, finish, remove: () => card.remove() };
}
