import { queuedTextEditor, trackSubmittedMessage } from '../queue-promotion.mjs';
import { speakable, visibleText } from './live-turn.mjs';
import { createLiveDesktopHistory } from './live-desktop.mjs';
import { taskReplies } from './live-task-language.mjs';

const phases = {
  read: '查看文件', write: '写入文件', edit: '修改文件', bash: '运行命令',
  desktop_control: '操作电脑', preview_control: '操作预览', office_document: '处理文档',
  image_generate: '生成图片', video_generate: '处理视频', video_subtitles: '制作字幕',
};

function spokenResult(message, work, language) {
  const words = taskReplies(language);
  if (message.stopReason === 'error') return words.failed;
  if (message.stopReason === 'aborted') return words.aborted;
  if (work.readOnlyDesktop && !work.observed) return words.unverified;
  if (work.language !== language) return words.notice;
  const text = speakable(visibleText(message), language);
  if (text.length <= 400) return text || words.notice;
  const lead = text.slice(0, 360).replace(/[^。！？.!?\n]*$/, '').trim();
  return (lead || text.slice(0, 220) + '…') + (['en', 'ko'].includes(language) ? ' ' : '') + words.details;
}

// One task queue per Pi session. Foreground voice turns never await a full
// project run. Only voice-submitted work receives automatic spoken receipts.
export function createLiveTasks({ bridge, sessionId, report, revokeDesktop, getLanguage = () => 'zh' }) {
  const pending = new Map();
  const desktop = createLiveDesktopHistory();
  const canInspect = () => typeof bridge.controlDesktop === 'function' &&
    !!bridge.session?.getActiveToolNames?.().includes('desktop_control');
  let seq = 0, revision = 0, current, lastAnswer, phase = '', recent = '';
  const running = () => !!bridge.session?.isStreaming || !!current || [...pending.values()].some(work => !work.queued);
  function status() {
    const queued = [...pending].filter(([, w]) => w.queued).slice(0, 12)
      .map(([id, w]) => ({ id, text: w.text.slice(0, 320) }));
    return { running: running(), phase, recent, queued, waiting: bridge.session?.pendingMessageCount || 0,
      current: pending.get(current)?.text.slice(0, 400), revision,
      desktopAvailable: canInspect(), desktopRecent: desktop.snapshot() };
  }
  function finish(id, text) {
    if (!pending.delete(id)) return;
    if (id === current) { current = undefined; lastAnswer = undefined; }
    if (text) report(text);
  }
  function observe(event) {
    const returned = desktop.observe(event);
    const work = pending.get(current);
    if (work?.readOnlyDesktop && event.toolName === 'desktop_control') {
      if (event.type === 'tool_execution_start' && ['inspect', 'screenshot'].includes(event.args?.action)) {
        work.checks.add(event.toolCallId);
      }
      if (event.type === 'tool_execution_end' && work.checks.delete(event.toolCallId) && returned) {
        work.observed = true;
      }
    }
    if (event.type === 'agent_start') { phase = ''; recent = ''; }
    if (event.type === 'tool_execution_start') phase = '正在' + (phases[event.toolName] || '使用工具') + '。';
    if (event.type === 'tool_execution_end') {
      phase = '';
      recent = (phases[event.toolName] || '工具调用') + (event.isError ? '遇到问题。' : '已返回结果。');
    }
    if (event.type === 'message_start' && event.message?.role === 'user') {
      revision++;
      if (current && lastAnswer) finish(current, spokenResult(lastAnswer, work, getLanguage()));
      // Typed and spoken requests may have identical text. An unrecognized
      // message must never attach its eventual answer to the speech service.
      const entry = [...pending].find(([, work]) => work.message === event.message);
      current = entry?.[0];
      if (entry) {
        entry[1].queued = false;
        // A queued task may begin after a language change.
        entry[1].language = getLanguage();
      }
      lastAnswer = undefined;
      recent = '';
    }
    if (event.type === 'message_end' && current && event.message?.role === 'assistant') {
      lastAnswer = event.message.stopReason === 'toolUse' ? undefined : event.message;
    }
    if (event.type === 'agent_settled') {
      revision++;
      phase = '';
      recent = event.aborted ? '当前任务已中止。' : '上一轮执行已经结束。';
      const language = getLanguage(), words = taskReplies(language);
      if (current) finish(current, event.aborted ? words.cancelled : lastAnswer ? spokenResult(lastAnswer, work, language) : words.finished);
      for (const id of pending.keys()) finish(id, words.pending);
    }
  }

  async function apply(decision, original, snapshot) {
    bridge.assertCurrentSession(sessionId);
    const { action, target, reply } = decision;
    if (action === 'reply') return reply;
    if (action === 'quiet') return '';
    const language = getLanguage(), words = taskReplies(language);
    if ((action === 'steer' || action === 'stop') && (!snapshot.running || !running() || snapshot.revision !== revision)) {
      return words.changed;
    }
    if (action === 'stop') {
      // Only a stop decision from the selected model can cancel project work.
      // A barge-in and a hang-up never reach this branch.
      if (current) finish(current, '');
      revokeDesktop();
      await bridge.abort();
      return reply || words.stop;
    }
    let instruction = decision.instruction?.trim() || original;
    if (!instruction || instruction.length > 8000 || /^[!/]/.test(instruction)) {
      return words.review;
    }
    if (action === 'revise') {
      const work = pending.get(target);
      if (work?.readOnlyDesktop) return words.readOnly;
      if (!work?.queued || !decision.instruction || !work.edit?.(instruction)) return words.stale;
      work.text = instruction;
      work.language = language;
      return reply || words.revised;
    }
    if (!['start', 'steer', 'inspect'].includes(action)) throw Error('语音操作无效');
    const readOnlyDesktop = action === 'inspect';
    if (readOnlyDesktop) {
      if (!snapshot.desktopAvailable || !canInspect()) return words.unavailable;
      if (!decision.instruction?.trim()) return words.which;
      instruction = '只查看指定窗口，根据当前画面回答，不要点击、切换窗口或输入。' + instruction;
    }
    const steer = action === 'steer';
    const queued = !steer && running();
    const id = 'v' + ++seq;
    const work = { text: instruction, language, queued, message: undefined, edit: undefined, readOnlyDesktop,
      checks: readOnlyDesktop ? new Set() : undefined, observed: false };
    if (steer && current) finish(current, '');
    pending.set(id, work);
    try {
      const method = queued ? 'followUp' : steer ? 'steer' : 'prompt';
      const submitted = trackSubmittedMessage(bridge.session, work, () => bridge[method](instruction, {}, sessionId));
      if (queued || steer) {
        await submitted;
        if (work.queued && bridge.session?.sessionId === sessionId) {
          work.edit = queuedTextEditor(bridge.session, work.message, instruction);
        }
      } else {
        // Pi resolves prompt only after the entire run, including queued work.
        void Promise.resolve(submitted).catch(() => {
          finish(id, taskReplies(getLanguage()).rejected);
        });
      }
    } catch (error) {
      pending.delete(id);
      throw error;
    }
    if (readOnlyDesktop) return queued ? words.later : words.inspect;
    return reply || (steer ? words.steer : queued ? words.queue : words.start);
  }
  return { apply, observe, status };
}
