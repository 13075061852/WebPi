import assert from 'node:assert/strict';
import { createLiveDesktopHistory } from '../src/main/live/live-desktop.mjs';

const toolName = 'desktop_control';
const start = (toolCallId, action, args = {}) => ({
  type: 'tool_execution_start', toolName, toolCallId, args: { action, ...args },
});
const end = (toolCallId, flags = {}, isError = false) => ({
  type: 'tool_execution_end', toolName, toolCallId, isError,
  result: { content: [{ type: 'text', text: JSON.stringify(flags) }] },
});
const privateText = '仅限本地的示例数据';

{
  const { observe, snapshot } = createLiveDesktopHistory();
  for (const event of [
    undefined, { type: 'agent_start' }, start('r', 'revoke'), end('r'),
    start('unknown', privateText), start('bad', '__proto__'),
    { ...start('other', 'list'), toolName: 'bash' }, end('unmatched'),
  ]) observe(event);
  assert.equal(snapshot(), undefined);

  observe(start(privateText, 'open', { app: 'paint', activity: privateText, title: privateText }));
  const initial = snapshot();
  assert.match(initial.scope, /记录.*无法证明.*当前画面/);
  assert.deepEqual(initial.actions, [{ action: '打开画图', status: '已发起' }]);
  const result = end(privateText, { focused: true, hwnd: 998899, title: privateText, message: privateText });
  result.result.content.push({ type: 'image', mimeType: 'image/png', data: privateText });
  observe(result);
  observe(start('second', 'focus', { hwnd: 111222, app: 'paint', activity: privateText }));
  observe(start('third', 'batch', { hwnd: 111222, steps: [{ text: privateText, selector: privateText }] }));
  observe(end('third', { performed: false, stoppedReason: privateText }));
  observe(end('second', { message: privateText }, true));
  observe(start('revoke', 'revoke'));
  observe(end('revoke'));
  observe({ type: 'agent_settled' });
  assert.deepEqual(snapshot().actions, [
    { action: '打开画图', status: '调用已返回' },
    { action: '切换到目标窗口', status: '调用出错' },
    { action: '连续操作', status: '需复核' },
  ]);
  assert.equal(initial.actions[0].status, '已发起', 'A turn keeps its own snapshot');
  assert.doesNotMatch(JSON.stringify(snapshot()), /仅限本地|998899|111222|image\/png/);

  observe(start('4', 'open', { app: privateText, activity: privateText }));
  observe(end('4', { pending: true, candidates: [{ processName: privateText }] }));
  assert.equal(snapshot().actions.length, 3);
  assert.deepEqual(snapshot().actions.at(-1), { action: '打开应用', status: '需复核' });
  assert.ok(!JSON.stringify(snapshot()).includes('画图'), 'A new target cannot inherit the previous app');
  assert.equal(createLiveDesktopHistory().snapshot(), undefined, 'Separate calls do not share history');
}

{
  const { observe, snapshot } = createLiveDesktopHistory();
  for (const flags of [{ needsReview: true }, { observed: false }, { focused: false },
    { timedOut: true }, { verified: false }]) {
    observe(start('check', 'inspect'));
    observe(end('check', flags));
    assert.equal(snapshot().actions.at(-1).status, '需复核');
  }
  observe(start('list', 'list'));
  observe(end('list', [{ processName: privateText }]));
  observe(start('shot', 'screenshot'));
  observe({ type: 'agent_settled', aborted: true });
  observe(end('shot'));
  assert.equal(snapshot().actions.at(-1).status, '需复核', 'Late results cannot change an interrupted call');
  assert.ok(!JSON.stringify(snapshot()).includes(privateText));
}

console.log('PASS bounded desktop call history, target changes, private payloads, errors and unverified results');
