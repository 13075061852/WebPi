import { desktopActivity } from '../../shared/desktop-activity.mjs';

// Keep labels independent of window metadata and free-form activity captions.
const actions = new Set([
  'open', 'list', 'authorize', 'inspect', 'focus', 'window', 'screenshot', 'batch',
  'invoke', 'fill', 'click', 'double_click', 'right_click', 'hover', 'long_press',
  'scroll', 'drag', 'draw', 'type', 'key',
]);
const apps = new Set(['paint', 'notepad', 'calculator']);

function needsReview(flags) {
  return flags?.needsReview === true || flags?.pending === true || flags?.timedOut === true ||
    flags?.performed === false || flags?.observed === false || flags?.focused === false ||
    flags?.verified === false;
}

function outcome(event) {
  if (event.isError) return '调用出错';
  if (needsReview(event.result?.details)) return '需复核';
  // Desktop control can return a normal tool result after an interrupted
  // operation. Check only top-level booleans in its bounded JSON header.
  const header = event.result?.content?.[0];
  if (header?.type === 'text' && typeof header.text === 'string' && header.text.startsWith('{')) {
    if (header.text.length > 512 * 1024) return '需复核';
    try {
      if (needsReview(JSON.parse(header.text))) return '需复核';
    } catch { return '需复核'; }
  }
  return '调用已返回';
}

// Per-call observer. Never request desktop access or retain tool payloads.
export function createLiveDesktopHistory() {
  const recent = [];
  function observe(event) {
    if (event?.type === 'agent_settled') {
      for (const item of recent) {
        if (item.id) { item.id = undefined; item.status = '需复核'; }
      }
      return;
    }
    if (event?.toolName !== 'desktop_control') return;
    const id = event.toolCallId;
    if (typeof id !== 'string' || !id || id.length > 256) return;
    const item = recent.find(entry => entry.id === id);
    if (event.type === 'tool_execution_start' && !item) {
      const { action, app } = event.args ?? {};
      if (!actions.has(action)) return;
      const label = desktopActivity({ action, app: action === 'open' && apps.has(app) ? app : undefined });
      recent.push({ id, action: label, status: '已发起' });
      if (recent.length > 3) recent.shift();
    } else if (event.type === 'tool_execution_end' && item) {
      item.id = undefined;
      item.status = outcome(event);
      return item.status === '调用已返回' && event.result?.content?.some(part =>
        (part.type === 'image' && !!part.data) || (part.type === 'text' && !!part.text?.trim()));
    }
  }
  function snapshot() {
    if (!recent.length) return;
    return {
      scope: '近期桌面工具调用记录，无法证明任务成功或当前画面。',
      actions: recent.map(({ action, status }) => ({ action, status })),
    };
  }
  return { observe, snapshot };
}
