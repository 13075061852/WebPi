import { createMediaProgress } from './media-progress.mjs';

const stages = { preparing: '正在准备图片', submitting: '正在提交图片', generating: '正在生成图片', saving: '正在保存图片' };

// Image generation has no measured percentage.
export function mountImageProgress(parent, initial = {}) {
  const row = createMediaProgress(parent, 'image');
  let stage = 'preparing';
  function update(progress = {}) {
    if (Object.hasOwn(stages, progress.stage)) stage = progress.stage;
    const count = Number(progress.referenceCount);
    const refs = Number.isFinite(count) ? (count > 0 ? `参考图 ×${count}` : '') : undefined;
    row.update(stages[stage], progress.startedAt, progress.prompt, refs);
  }
  update(initial);
  return {
    card: row.card, tick: row.tick, finish: row.finish, remove: row.remove, update,
    get statusText() { return row.label.textContent; },
  };
}
