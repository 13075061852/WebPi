import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { captionCommand, captionReply } from '../src/main/live/live-caption-command.mjs';
import { createLiveSession } from '../src/main/live/live-session.mjs';
import { liveDefaults } from '../src/shared/live-voices.mjs';

for (const [text, position] of [
  ['把字幕移到左上角', 'top-left'], ['字幕放在屏幕上方', 'top'], ['把字幕挪到右上角', 'top-right'],
  ['字幕放左边', 'left'], ['字幕移到正中间', 'center'], ['把悬浮窗放到屏幕右侧', 'right'],
  ['星环，请你把悬浮字幕移到左下角。', 'bottom-left'], ['字幕放在底部居中', 'bottom'],
  ['把这个对话的位置调到右下角', 'bottom-right'], ['请把字幕放在屏幕中间', 'center'],
  ['字幕移动到屏幕中央', 'center'], ['字幕居中', 'center'],
]) assert.deepEqual(captionCommand(text), { action: 'place', position }, text);

for (const [text, expected] of [
  ['把字幕往上挪一点', { action: 'move', x: 0, y: -48 }],
  ['字幕向右移动一百二十个像素', { action: 'move', x: 120, y: 0 }],
  ['把字幕左移 50 像素', { action: 'move', x: -50, y: 0 }],
  ['字幕往下挪点', { action: 'move', x: 0, y: 48 }],
  ['这个对话框的位置往上挪一点儿', { action: 'move', x: 0, y: -48 }],
  ['把这个对话框放大一点', { action: 'scale', factor: 1.2 }],
  ['对话放小一点', { action: 'scale', factor: 1 / 1.2 }],
  ['字幕再大一点', { action: 'scale', factor: 1.2 }],
  ['把字幕字体放大百分之五十', { action: 'scale', factor: 1.5 }],
  ['请把字幕缩小25%', { action: 'scale', factor: .75 }],
  ['字幕调宽', { action: 'resize', width: 80, height: 0 }],
  ['字幕调窄一点', { action: 'resize', width: -80, height: 0 }],
  ['把字幕调高', { action: 'resize', width: 0, height: 28 }],
  ['字幕调矮一点', { action: 'resize', width: 0, height: -28 }],
  ['把字幕调成八百乘一百六十', { action: 'size', width: 800, height: 160 }],
  ['字幕大小 900 × 180', { action: 'size', width: 900, height: 180 }],
  ['字幕宽度调成九百', { action: 'size', width: 900 }],
  ['字幕高度设为180', { action: 'size', height: 180 }],
  ['把这个对话放到任务栏中', { action: 'taskbar' }],
  ['把字幕放到任务栏里', { action: 'taskbar' }],
  ['把对话框固定到任务栏左侧', { action: 'taskbar', side: 'left' }],
  ['把字幕固定在任务栏右边的空白区域', { action: 'taskbar', side: 'right' }],
  ['请把字幕固定显示在任务栏左边的空白位置', { action: 'taskbar', side: 'left' }],
  ['将字幕放在 Windows 任务栏的左边', { action: 'taskbar', side: 'left' }],
  ['字幕固定在任务栏左边，不对，右边', { action: 'taskbar', side: 'right' }],
  ['最小化字幕窗口', { action: 'minimize' }],
  ['隐藏字幕', { action: 'minimize' }],
  ['把字幕收进任务栏', { action: 'minimize' }],
  ['把字幕最小化到任务栏中', { action: 'minimize' }],
  ['取消字幕固定', { action: 'restore' }],
  ['把字幕移出任务栏', { action: 'restore' }],
  ['把字幕从任务栏取消固定', { action: 'restore' }],
  ['从任务栏移除字幕', { action: 'restore' }],
  ['把字幕从任务栏恢复', { action: 'restore' }],
  ['恢复字幕', { action: 'restore' }],
  ['把字幕拿出来', { action: 'restore' }],
  ['字幕恢复默认位置和大小', { action: 'reset' }],
  ['请将字幕调回默认大小', { action: 'reset' }],
]) assert.deepEqual(captionCommand(text), expected, text);

for (const [text, action] of [
  ['往上挪一点', 'move'], ['移动到屏幕中央', 'place'], ['放在屏幕中间', 'place'],
  ['放大一点', 'scale'], ['缩小一点', 'scale'], ['把他放到任务栏中', 'taskbar'],
  ['放到任务栏中', 'taskbar'], ['把它放到任务栏里面', 'taskbar'], ['把它从任务栏还原', 'restore'],
  ['把它从任务栏里面还原', 'restore'],
  ['固定到任务栏', 'taskbar'], ['把它固定在任务栏上', 'taskbar'], ['移出任务栏', 'restore'],
  ['取消固定', 'restore'], ['取消任务栏固定', 'restore'], ['把它从任务栏移出来', 'restore'],
  ['收起来', 'minimize'], ['隐藏到任务栏', 'minimize'], ['把它最小化', 'minimize'],
]) {
  assert.equal(captionCommand(text, true)?.action, action, text);
  assert.equal(captionCommand(text), undefined, text);
}
for (const [text, side] of [
  ['切换到任务栏左边', 'left'], ['切换到任务栏右边', 'right'], ['固定到任务栏左侧', 'left'],
  ['任务栏右边', 'right'], ['把它放到任务栏左侧空白处', 'left'], ['把他固定到任务栏右侧', 'right'],
]) {
  assert.deepEqual(captionCommand(text, true), { action: 'taskbar', side }, text);
  assert.equal(captionCommand(text), undefined, text);
}
for (const text of ['帮我把浏览器放到任务栏中', '把微信窗口放到左上角', '把星环放到任务栏中',
  '把浏览器固定到任务栏', '把微信固定到任务栏右边', '把微信移出任务栏', '把浏览器从任务栏取消固定',
  '把星环固定到任务栏', '把记事本最小化', '不要固定字幕到任务栏', '任务栏左侧有什么', '怎么取消固定字幕',
  '请把视频字幕放大一点', '帮我开发一个字幕移动功能', '字幕怎么放到任务栏', '不要缩小字幕',
  '问一下字幕放在屏幕中间会挡住内容吗', '你认为字幕应该放哪里', '读一下这段话，字幕放大一点',
  '把字幕移到右边然后删除文件', '把音量调大一点', '把它翻译成英语', '先改代码\n不对放大一点']) {
  assert.equal(captionCommand(text, true, true), undefined, text);
}
assert.equal(captionCommand('字体调大点', true), undefined);
assert.equal(captionCommand('字体调大点', false, true).action, 'scale');
for (const language of ['zh', 'yue', 'en', 'ja', 'ko']) {
  assert.notEqual(captionReply('taskbar', true, language), captionReply('minimize', true, language));
  assert.notEqual(captionReply('taskbar', true, language), captionReply('taskbar', false, language));
}

// A local adjustment uses the same final-transcript and correction barriers
// as project actions. No provisional text or command reaches an external model.
const events = [], adjusted = [], requests = [], spoken = [];
let mic, visible = false, available = true, fail = false;
const bridge = {
  session: { sessionId: 's', model: { id: 'local' }, isStreaming: true },
  assertCurrentSession() {}, abort: assert.fail, prompt: assert.fail, steer: assert.fail,
};
const live = createLiveSession({
  bridge, settings: { credentials: () => ({}), preferences: () => liveDefaults },
  turnDelayMs: 250, notify: event => events.push(event), createVad: () => ({ close() {} }),
  createSpeech(callbacks) {
    mic = callbacks;
    return { async start() {}, close() {}, async speak(text) { spoken.push(text); } };
  },
  captionsVisible: () => visible,
  adjustCaptions(command) {
    if (fail) throw Error('PRIVATE');
    if (available) adjusted.push(command);
    return available;
  },
  async decide(input) {
    requests.push(input);
    return { action: 'reply', reply: '你好。' };
  },
});
async function tick(ms = 250) {
  mock.timers.tick(ms);
  await flush();
}
mock.timers.enable({ apis: ['setTimeout'] });
try {
  await live.start({ sessionId: 's', callId: 'c' });
  mic.onPartial('把字幕移到左上角');
  await tick();
  mic.onUnconfirmed('把字幕移到左上角');
  assert.equal(events.at(-1).reason, 'unconfirmed');
  mic.onFinal('把字幕移到右上角');
  await tick(249);
  assert.deepEqual(adjusted, []);
  mic.onSpeechStart();
  await tick(5);
  assert.deepEqual(adjusted, []);
  mic.onFinal('不对，移到右下角');
  await tick();
  assert.deepEqual(adjusted.splice(0), [{ action: 'place', position: 'bottom-right' }]);
  assert.deepEqual(spoken.splice(0), ['字幕已调整。']);
  mic.onFinal('再大一点');
  await tick();
  assert.equal(adjusted.pop().action, 'scale');
  mic.onFinal('字幕往下移一点');
  mic.onPartial('先别动');
  mic.onUnconfirmed('先别动');
  await tick();
  assert.equal(events.at(-1).reason, 'unconfirmed');
  assert.deepEqual(adjusted, []);
  mic.onFinal('把字幕放到任务栏中');
  mic.onFinal('算了');
  await tick();
  assert.deepEqual(adjusted, []);
  assert.equal(requests.length, 0);

  mic.onFinal('今天天气如何');
  await tick();
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].history, []);
  mic.onFinal('把他放到任务栏中');
  await tick();
  assert.equal(requests.length, 2, 'An invisible overlay does not claim unrelated requests');
  visible = true;
  mic.onFinal('把他放到任务栏中');
  await tick();
  mic.onFinal('把字幕从任务栏恢复');
  await tick();
  assert.deepEqual(adjusted.splice(0), [{ action: 'taskbar' }, { action: 'restore' }]);
  assert.deepEqual(spoken.slice(-2), ['字幕已固定到任务栏。', '字幕已恢复。']);
  mic.onFinal('固定到任务栏左侧');
  await tick();
  mic.onFinal('切换到任务栏右边');
  await tick();
  mic.onFinal('取消固定');
  await tick();
  mic.onFinal('最小化字幕');
  await tick();
  assert.deepEqual(adjusted.splice(0), [{ action: 'taskbar', side: 'left' },
    { action: 'taskbar', side: 'right' }, { action: 'restore' }, { action: 'minimize' }]);
  assert.equal(spoken.at(-1), '字幕已最小化。');
  available = false;
  mic.onFinal('把字幕固定到任务栏');
  await tick();
  assert.match(spoken.at(-1), /空位/);
  mic.onFinal('请把字幕调大一点');
  await tick();
  assert.match(spoken.at(-1), /打开字幕/);
  fail = true;
  mic.onFinal('把字幕放到右上角');
  await tick();
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE/);
  assert.equal(requests.length, 2);
  assert.ok(bridge.session.isStreaming);
  fail = false;
  available = true;
  mic.onFinal('字幕恢复默认大小');
  live.stop();
  await tick();
  assert.deepEqual(adjusted, [], 'A pending control cannot outlive its call');
} finally {
  live.stop();
  mock.timers.reset();
}
console.log('PASS voice caption commands, size, placement, taskbar, contextual references, corrections and isolation');
