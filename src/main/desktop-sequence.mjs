import { setTimeout as wait } from 'node:timers/promises';
import { batchKeys, validateBatchInput } from './desktop-keyboard.mjs';
import { comparePatch, createFrameSampler, regionRect } from './desktop-observation.mjs';

const actions = ['click', 'double_click', 'hover', 'scroll', 'type', 'key'];
const pace = ['auto', 'fast', 'normal', 'careful'];
const integer = { type: 'integer' };
const activity = { type: 'string', maxLength: 32, description: '显示在目标窗口上的本步动作短句，如“绘制大象轮廓”“给耳朵上色”。不要写推理过程、输入值、路径或隐私信息。' };
export const sequenceProperties = {
  activity,
  region: { type: 'object', description: '截图或回看时只取窗口内这一块。区域相对整窗，下一次操作的 x/y 相对返回图片。', required: ['x','y','width','height'],
    additionalProperties: false, properties: { x: integer, y: integer, width: integer, height: integer } },
  pace: { type: 'string', enum: pace, description: 'batch 默认 auto，稳定目标快速执行。需看清或有风险的动作请单独操作并选 careful。' },
  steps: { type: 'array', minItems: 1, maxItems: 12,
    description: 'batch 用同一前台窗口最近30秒截图，默认回看。点位用 x/y 或本次 inspect 的 ref。滚动、Enter、Escape 须放在末尾。换字段优先点击，Tab 后无法确认焦点切换会停下。布局改变时分批。', items: {
      type: 'object', required: ['action'], additionalProperties: false,
      properties: { action: { type: 'string', enum: actions }, x: integer, y: integer, activity,
        ref: { type: 'string', maxLength: 16 }, deltaX: integer, deltaY: integer,
        key: { type: 'string', enum: batchKeys }, text: { type: 'string', maxLength: 500 },
        waitFor: { type: 'string', maxLength: 150, description: '本步后须与某个可见控件的完整名称或值一致，忽略首尾空白。超时即停。' },
        pace: { type: 'string', enum: pace } },
    } },
};

function plan(args, frame, resolve, now) {
  if (!Array.isArray(args.steps) || !args.steps.length || args.steps.length > 12) throw Error('批量操作需要 1 到 12 步');
  if (!frame || now() - frame.at >= 30_000) throw Error('请先获取最新的前台截图');
  const area = regionRect(frame.rect, frame.region);
  return Array.from(args.steps, (item, index) => {
    const invalid = () => Error('批量操作第 ' + (index + 1) + ' 步参数无效');
    if (!Object.hasOwn(args.steps, index) || !item || ![Object.prototype, null].includes(Object.getPrototypeOf(item))) throw invalid();
    const step = { ...item };
    if (!actions.includes(step.action) || (step.pace !== undefined && !pace.includes(step.pace)) ||
        (step.waitFor !== undefined && (typeof step.waitFor !== 'string' || !step.waitFor.trim() ||
          step.waitFor.length > 150 || step.waitFor.includes('\0')))) throw invalid();
    const input = step.action === 'type' || step.action === 'key';
    const fields = input ? [step.action === 'type' ? 'text' : 'key'] : ['x','y','ref'];
    if (step.action === 'scroll') fields.push('deltaX','deltaY');
    if (Object.keys(step).some(key => !['action','activity','waitFor','pace',...fields].includes(key))) throw invalid();
    if (input) {
      validateBatchInput(step);
      if (['enter', 'escape'].includes(step.key) && index !== args.steps.length - 1) throw invalid();
      return { step };
    }
    if (step.action === 'scroll') {
      if (index !== args.steps.length - 1) throw invalid();
      const deltas = [step.deltaX, step.deltaY].filter(value => value !== undefined);
      if (!deltas.some(Boolean) || deltas.some(n => !Number.isInteger(n) || Math.abs(n) > 10)) throw invalid();
    }
    let point;
    if (step.ref !== undefined) {
      if (step.x !== undefined || step.y !== undefined || typeof step.ref !== 'string') throw invalid();
      point = resolve(step.ref);
    } else {
      if (![step.x, step.y].every(Number.isSafeInteger)) throw invalid();
      point = { x: area.x + step.x, y: area.y + step.y };
    }
    if (point.x < area.x || point.y < area.y || point.x >= area.x + area.width || point.y >= area.y + area.height) throw invalid();
    return { step, point };
  });
}

// A plan is validated before any input. Never replay a step that may have
// already reached an app. All observations and control refs are single-use.
export async function runSequence({ args, frame, hwnd, pointer, input, signal, validate, resolve, capture, hasText, focus, onStep,
  now = () => performance.now() }) {
  const steps = plan(args, frame, resolve, now);
  const timingsMs = [];
  const started = performance.now();
  let cursor = pointer.checkpoint(), completed = 0, attempted = 0;
  let expectedFocus = frame.focus;
  function guard(point = undefined) {
    if (signal.aborted) throw Error('桌面操作已停止');
    validate(point);
    if (performance.now() - started > 15000) throw Error('连续操作已超时');
  }
  function check(point = undefined) {
    guard(point);
    pointer.checkpoint(cursor);
  }
  async function waitFor(text) {
    const until = Math.min(started + 15000, performance.now() + 2000);
    while (performance.now() < until) {
      check();
      const found = await hasText(text, Math.max(1, Math.ceil(until - performance.now())));
      check();
      const remaining = until - performance.now();
      if (remaining <= 0) break;
      if (found) return;
      await wait(Math.min(85, remaining), undefined, { signal });
    }
    throw Error('未看到预期界面');
  }
  async function afterTab() {
    // A browser may reuse one native child for every field. If the switch
    // can't be verified, observe again instead of guessing where keys go.
    for (let i = 0; i < 6; i++) {
      await wait(32, undefined, { signal });
      check();
      const next = focus();
      if (next && next !== expectedFocus) {
        await wait(24, undefined, { signal });
        check();
        if (next === focus()) return next;
      }
    }
    throw Error('无法确认 Tab 切换后的输入焦点，请重新观察并点击目标输入框');
  }
  try {
    check();
    const sample = steps.some(s => s.point) ? await createFrameSampler(frame.png, frame.rect, frame.region) : undefined;
    for (const { step, point } of steps) {
      const start = performance.now();
      check(point);
      onStep?.(step, completed + 1, steps.length, point);
      const requested = step.pace ?? args.pace ?? 'auto';
      const speed = requested === 'auto' ?
        (step.waitFor || step.action === 'double_click' || step.action === 'hover' ? 'normal' : 'fast') : requested;
      if (point) {
        const patch = sample(point);
        let live;
        // Probe only the next target. A repaint can briefly leave an animation
        // or the previous click indicator in this area. Wait once, never click
        // again, and fail closed if the appearance is still different.
        for (let attempt = 0; attempt < 2; attempt++) {
          check(point);
          live = await capture(patch.rect);
          const diff = await comparePatch(patch, live);
          check(point);
          if (!diff.changed) break;
          if (attempt) throw Error('目标区域发生变化，请重新观察');
          await wait(85, undefined, { signal });
        }
        attempted++;
        await pointer.perform({ args: step, from: point, signal, expectedPoint: cursor, reuseOverlay: true,
          pace: speed, validate: () => guard(point), beforePress: async () => {
            // Compare with the accepted live patch so a text-rendering
            // transition already checked above doesn't invalidate the crop.
            const center = (await createFrameSampler(live, patch.rect))(point, true);
            guard(point);
            if ((await comparePatch(center, await capture(center.rect))).changed) {
              throw Error('瞄准时目标发生变化，请重新观察');
            }
          } });
        cursor = point;
        if (step.action === 'click' || step.action === 'double_click') expectedFocus = focus();
      } else {
        const validateInput = () => {
          check();
          if (!expectedFocus || focus() !== expectedFocus) throw Error('同一窗口内输入焦点已变化或无法确认，请重新观察');
        };
        validateInput();
        attempted++;
        await input({ args: step, hwnd, signal, validate: validateInput });
      }
      completed++;
      try {
        check();
        if (completed < steps.length && ['tab', 'shift+tab'].includes(step.key)) expectedFocus = await afterTab();
        if (step.waitFor) await waitFor(step.waitFor);
      } finally {
        timingsMs.push(Math.round(performance.now() - start));
      }
    }
    // Let the application consume queued Unicode/key events before capturing.
    if (!steps.at(-1).point) await wait(45, undefined, { signal });
    check();
    return { performed: true, action: 'batch', completed, timingsMs };
  } catch (error) {
    if (signal.aborted) throw error;
    return { performed: false, action: 'batch', completed, attempted, timingsMs, stoppedReason: error.message,
      message: '已停止，先核对界面和已完成的步骤。不要自动重复本批操作。' };
  } finally {
    pointer.clear();
  }
}
