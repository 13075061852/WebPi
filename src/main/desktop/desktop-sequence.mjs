import { setImmediate as yieldControl, setTimeout as wait } from 'node:timers/promises';
import { Handoff } from './desktop-handoff.mjs';
import { batchKeys, validateBatchInput } from './desktop-keyboard.mjs';
import { comparePatch, createFrameSampler, regionRect } from './desktop-observation.mjs';

const actions = ['click', 'double_click', 'hover', 'scroll', 'type', 'key'];
const pace = ['auto', 'fast', 'normal', 'careful'];
const integer = { type: 'integer' };
const activity = { type: 'string', maxLength: 32, description: '向用户简述当前动作，勿含推理、输入值、路径或隐私' };
export const sequenceProperties = {
  activity,
  region: { type: 'object', description: '相对整窗的截图区域。后续坐标从局部图左上角起算', required: ['x','y','width','height'],
    additionalProperties: false, properties: { x: integer, y: integer, width: integer, height: integer } },
  pace: { type: 'string', enum: pace, description: '默认 auto，稳定操作与 draw 自动提速。放慢用 normal 或 careful' },
  steps: { type: 'array', minItems: 1,
    description: '同一前台窗口。手动逐格用 type，换格或换行用 key，不用 fill 或公式填充，无需逐格截图。鼠标用图内 x/y 或紧接同窗 inspect+observeAfter 的 ref。依赖新画面时先观察。', items: {
      type: 'object', required: ['action'], additionalProperties: false,
      properties: { action: { type: 'string', enum: actions }, x: integer, y: integer, activity,
        ref: { type: 'string', maxLength: 16 }, deltaX: integer, deltaY: integer,
        key: { type: 'string', enum: batchKeys }, text: { type: 'string', minLength: 1 },
        inputMode: { type: 'string', enum: ['keyboard'], description: '批次 type 只用键盘' },
        waitFor: { type: 'string', maxLength: 150, description: '回执须完整匹配可见控件名称或值，忽略首尾空白。超时即停。' },
        pace: { type: 'string', enum: pace } },
    } },
};

function plan(args, frame, resolve) {
  if (!Array.isArray(args.steps) || !args.steps.length) throw Error('批量操作至少需要一步');
  const area = regionRect(frame.rect, frame.region);
  return Array.from(args.steps, (item, index) => {
    const invalid = () => Error('批量操作第 ' + (index + 1) + ' 步参数无效');
    if (!Object.hasOwn(args.steps, index) || !item || ![Object.prototype, null].includes(Object.getPrototypeOf(item))) throw invalid();
    const step = { ...item };
    if (!actions.includes(step.action) || (step.pace !== undefined && !pace.includes(step.pace)) ||
        (step.waitFor !== undefined && (typeof step.waitFor !== 'string' || !step.waitFor.trim() ||
          step.waitFor.length > 150 || step.waitFor.includes('\0')))) throw invalid();
    const input = step.action === 'type' || step.action === 'key';
    const fields = step.action === 'type' ? ['text', 'inputMode'] : step.action === 'key' ? ['key'] : ['x','y','ref'];
    if (step.action === 'scroll') fields.push('deltaX','deltaY');
    if (Object.keys(step).some(key => !['action','activity','waitFor','pace',...fields].includes(key))) throw invalid();
    if (input) {
      validateBatchInput(step);
      return { step };
    }
    if (!frame.png) throw Error('鼠标操作需要最新的前台截图');
    if (step.action === 'scroll') {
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
  sampleLive = undefined,
  isGrid = undefined, onFocus = undefined, handoff = undefined, recover = undefined, focusedText = undefined }) {
  const steps = plan(args, frame, resolve);
  const timingsMs = [];
  let lastYield = performance.now();
  const completedByUser = [];
  let cursor = handoff ? undefined : pointer.checkpoint(), completed = 0, attempted = 0;
  let expectedFocus = frame.focus;
  function guard(point = undefined) {
    if (signal.aborted) throw Error('桌面操作已停止');
    handoff?.guard();
    validate(point);
  }
  function check(point = undefined) {
    guard(point);
    const actual = pointer.checkpoint(handoff ? undefined : cursor);
    if (handoff) cursor = actual;
  }
  async function observe(patch, point) {
    if (sampleLive) {
      const result = await sampleLive(patch);
      if (result) return result;
      guard(point);
    }
    const live = await capture(patch.rect);
    return { live, ...await comparePatch(patch, live) };
  }
  async function waitFor(text) {
    const until = performance.now() + 2000;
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
    const inGrid = isGrid?.(expectedFocus);
    // A browser may reuse one native child for every field. If the switch
    // can't be verified, observe again instead of guessing where keys go.
    for (let i = 0; i < 6; i++) {
      await wait(32, undefined, { signal });
      check();
      const next = focus();
      // A worksheet navigates within a single native grid. Do not require a
      // new child HWND for each cell, or extend this exception to other fields.
      if (next && (inGrid ? next === expectedFocus : next !== expectedFocus)) {
        await wait(24, undefined, { signal });
        check();
        if (next === focus()) return next;
      }
    }
    throw Error('无法确认 Tab 切换后的输入焦点，请重新观察并点击目标输入框');
  }
  try {
    const sample = steps.some(s => s.point) ? await createFrameSampler(frame.png, frame.rect, frame.region) : undefined;
    for (const { step, point } of steps) {
      // Short SendInput calls can complete synchronously. Keep stop and
      // handoff events responsive without a model round-trip or a screenshot.
      if (performance.now() - lastYield >= 16) {
        await yieldControl(undefined, { signal });
        lastYield = performance.now();
      }
      const start = performance.now();
      let sent = false, attemptedStep = false, done = false, receiptBefore;
      const markAttempt = () => { if (!attemptedStep) attempted++; attemptedStep = true; };
      const onCommit = () => { sent = true; };
      const execute = async () => {
        check(point);
        if (handoff && step.waitFor && step.action !== 'type' && receiptBefore === undefined) {
          receiptBefore = await hasText(step.waitFor, 1400);
          check(point);
        }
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
            const diff = await observe(patch, point);
            live = diff.live;
            check(point);
            if (!diff.changed) break;
            if (attempt) throw Error('目标区域发生变化，请重新观察');
            await wait(85, undefined, { signal });
          }
          markAttempt();
          // Keep the first cue and deliberate steps intact. Only adjacent
          // auto-paced clicks over a stable local layout can shorten the pause.
          const previous = steps[completed - 1]?.step;
          const continuous = requested === 'auto' && step.action === 'click' && !step.waitFor &&
            previous?.action === 'click' && !previous.waitFor && (previous.pace ?? args.pace ?? 'auto') === 'auto' &&
            Math.hypot(point.x - cursor.x, point.y - cursor.y) <= 240;
          await pointer.perform({ args: step, from: point, signal, expectedPoint: cursor, reuseOverlay: true,
            pace: speed, continuous, handoff, onCommit, validate: () => guard(point), beforePress: async () => {
              // Compare with the accepted live patch so a text-rendering
              // transition already checked above doesn't invalidate the crop.
              const center = (await createFrameSampler(live, patch.rect))(point, true);
              guard(point);
              if ((await observe(center, point)).changed) {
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
          markAttempt();
          await input({ args: step, hwnd, signal, validate: validateInput, handoff, onCommit });
        }
      };
      onStep?.(step, completed + 1, steps.length, point);
      // A batch may stay alive while the user helps. Only an uncommitted
      // step is eligible to retry. Never rewind the completed prefix.
      for (;;) {
        try {
          if (!done) {
            await execute();
            done = true;
          }
          if (completed + 1 < steps.length) {
            if (['tab', 'shift+tab'].includes(step.key)) expectedFocus = await afterTab();
            if (['enter', 'escape'].includes(step.key)) await wait(32, undefined, { signal });
          }
          if (step.waitFor) await waitFor(step.waitFor);
          break;
        } catch (error) {
          if (signal.aborted) throw error;
          if (!handoff || (!(error instanceof Handoff) && !handoff.pending)) {
            if (done) { completed++; timingsMs.push(Math.round(performance.now() - start)); }
            throw error;
          }
          pointer.clear();
          const resumed = await recover(async edited => {
            validate(undefined);
            if (step.action === 'type' && expectedFocus && focus() === expectedFocus &&
                await focusedText(step.text) === true) return 'confirmed';
            if (step.action !== 'type' && step.waitFor && receiptBefore === false &&
                await hasText(step.waitFor, 1400)) return 'confirmed';
            // Tab was delivered. Resume only the pending grid focus check,
            // never the key itself, if the user simply moved the pointer.
            if (done && !edited && ['tab', 'shift+tab'].includes(step.key) &&
                expectedFocus && focus() === expectedFocus && isGrid?.(expectedFocus)) return 'retry';
            if (sent || done || edited || error.partialInput) return 'review';
            validate(point);
            if (!point && (!expectedFocus || expectedFocus !== focus())) return 'review';
            return 'retry';
          });
          if (resumed.result === 'review') {
            if (done) { completed++; timingsMs.push(Math.round(performance.now() - start)); }
            throw new Handoff();
          }
          cursor = undefined;
          if (resumed.result === 'confirmed') {
            if (!sent && !done) completedByUser.push(completed + 1);
            // User may have selected an unrelated field after producing
            // the receipt. Only an explicit subsequent click rebinds focus.
            if (point) expectedFocus = 0;
            if (step.action === 'type' && step.waitFor && step.waitFor !== step.text) {
              done = true;
              continue;
            }
            break;
          }
        }
      }
      completed++;
      timingsMs.push(Math.round(performance.now() - start));
    }
    // Don't turn an already delivered final click into an unexecuted step.
    const endsWithInput = !steps.at(-1).point;
    if (endsWithInput) await wait(45, undefined, { signal });
    if (!handoff?.pending) check();
    onFocus?.(endsWithInput ? expectedFocus : undefined);
    return { performed: true, action: 'batch', completed, timingsMs,
      ...(completedByUser.length ? { completedByUser } : {}) };
  } catch (error) {
    if (signal.aborted) throw error;
    return { performed: false, action: 'batch', completed, attempted, timingsMs, stoppedReason: error.message,
      ...(handoff ? { needsReview: true, completedByUser } : {}),
      message: '已停止，先核对界面和已完成的步骤。不要自动重复本批操作。' };
  } finally {
    pointer.clear();
  }
}
