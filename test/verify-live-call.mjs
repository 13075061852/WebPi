import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as flush } from 'node:timers/promises';
import { initLiveCall } from '../src/renderer/js/live/live-call.mjs';
import { showLiveAvatar } from '../src/renderer/js/live/live-avatar.mjs';
import { allLiveVoices, liveDefaults, switchSynthesis } from '../src/shared/live-voices.mjs';

// Decode local sprite sheets in a controlled order. Never open a real window.
const sheets = new Map();
globalThis.Image = class {
  naturalWidth = 1536;
  naturalHeight = 1024;
  decode() {
    const url = new URL(this.src);
    assert.equal(url.protocol, 'file:');
    assert.match(url.pathname, /\/renderer\/assets\/live\/(?:voices-\d+\.jpg|doubao3\/(?:voices-4\.jpg|\w+\.png))$/);
    if (url.pathname.includes('/doubao3/')) {
      assert.ok(readFileSync(url).length > 1000);
      this.naturalHeight = this.naturalWidth;
    }
    const file = url.pathname.split('/').at(-1);
    assert.ok(!sheets.has(file), 'Load each sheet only once');
    const deferred = Promise.withResolvers();
    sheets.set(file, deferred);
    return deferred.promise;
  }
};

class Element extends EventTarget {
  attributes = new Map();
  children = [];
  textContent = '';
  style = {};
  scrollHeight = 0;
  scrollTop = 0;
  clientHeight = 0;
  hasAttribute(key) { return this.attributes.has(key); }
  getAttribute(key) { return this.attributes.get(key) ?? null; }
  setAttribute(key, value) { this.attributes.set(key, value); }
  removeAttribute(key) { this.attributes.delete(key); }
  toggleAttribute(key, enabled) { if (enabled) this.setAttribute(key, ''); else this.removeAttribute(key); }
  append(...nodes) {
    for (const node of nodes) node.parentNode = this;
    this.children.push(...nodes);
  }
  remove() {
    const siblings = this.parentNode.children;
    siblings.splice(siblings.indexOf(this), 1);
    this.parentNode = null;
  }
  replaceChildren(...nodes) {
    for (const node of this.children) node.parentNode = null;
    this.children.length = 0;
    this.append(...nodes);
  }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  focus() { root.activeElement = this; }
  scrollIntoView() { this.scrolled = true; }
  showModal() { assert.ok(!this.open); this.open = true; }
  close() { this.open = false; }
  get firstElementChild() { return this.children[0]; }
  get lastElementChild() { return this.children.at(-1); }
  get lastChild() { return this.children.at(-1); }
  get childElementCount() { return this.children.length; }
  querySelectorAll() { return this.children; }
  click() { this.dispatchEvent(new Event('click')); }
}
const root = new EventTarget();
root.defaultView = new EventTarget();
const elements = {};
root.getElementById = id => elements[id] ??= new Element();
root.createElement = root.createTextNode = () => new Element();
let session = 'one', configured = false, opened = 0, receive, handshake;
let preferences = liveDefaults, providers = {}, senseVoiceReady = false;
let choiceReply;
const choiceRequests = [];
const media = [], errors = [], starts = [], stops = [], sent = [];
const mirrored = [];
const api = {
  onLiveEvent(cb) { receive = cb; },
  liveCaptions(id, lines) { mirrored.push({ id, lines }); },
  liveSettings: async () => ({ ok: true, data: { configured, providers, senseVoiceReady, preferences } }),
  liveStart: async request => {
    starts.push(request);
    return handshake?.promise ?? { ok: true, data: { connected: true } };
  },
  liveAudio: (callId, bytes, muted) => sent.push({ callId, bytes, muted }),
  liveChoice: async input => {
    choiceRequests.push(input);
    return choiceReply?.promise ?? { ok: true, data: true };
  },
  liveInterrupt: id => { assert.equal(id, starts.at(-1).callId); },
  liveStop: async id => stops.push(id),
};
const liveCall = initLiveCall({
  root, api, getSessionId: () => session, configure: () => opened++, showError: message => errors.push(message),
  makeMedia: callbacks => {
    const peer = {
      ...callbacks, closed: false, prepare: async () => peer.onState('connecting'),
      start() { peer.onState('connected'); },
      play(bytes) { peer.played = bytes; },
      clear() { peer.played = undefined; },
      mute(value) { peer.muted = value; },
      close() { peer.closed = true; },
    };
    media.push(peer);
    return peer;
  },
});
const { btnLive, livePanel, liveStatus, liveTranscript, liveMute, liveCaptions, liveExpand, liveDuration,
  liveVoicePick, liveLanguagePick, liveProfile, liveAvatar } = elements;
const bars = elements.liveWave.children;
const middle = Math.floor(bars.length / 2);
assert.equal(bars.length, 35);
btnLive.click();
await flush();
assert.equal(opened, 1);
assert.equal(media.length, 0, 'No microphone request until configured');
assert.equal(livePanel.hidden, true);
configured = true;
btnLive.click();
await flush();
assert.equal(starts[0].sessionId, session);
assert.deepEqual(Object.keys(starts[0]).sort(), ['callId', 'sessionId']);
assert.equal(livePanel.hidden, false);
assert.equal(liveStatus.textContent, '正在聆听');
const { callId } = starts[0];
assert.equal(livePanel.attributes.get('data-state'), 'listening');
const standby = (local, id = callId) => receive({ callId: id, type: 'standby', local });
standby(true);
assert.equal(liveStatus.textContent, '本地聆听');
assert.equal(livePanel.attributes.get('data-state'), 'listening');
standby(false, 'other');
assert.equal(liveStatus.textContent, '本地聆听', 'A standby change belongs to one call');
standby(false);
assert.equal(liveStatus.textContent, '正在聆听');
media[0].onState('disconnected');
standby(true);
assert.equal(liveStatus.textContent, '正在连接');
media[0].onState('connected');
assert.equal(liveStatus.textContent, '本地聆听');
liveMute.click();
standby(false);
standby(true);
assert.equal(liveStatus.textContent, '已静音');
assert.equal(media[0].muted, true);
liveMute.click();
assert.equal(liveStatus.textContent, '本地聆听');
assert.match(liveDuration.textContent, /^00:\d\d$/);
assert.equal(liveExpand.hidden, true);
assert.equal(liveProfile.hidden, false);
assert.equal(elements.liveVoiceName.textContent, '龙小淳');
assert.equal(elements.liveLanguageName.textContent, '普通话');
assert.ok(liveAvatar.attributes.has('data-live-avatar'));
assert.ok(!liveAvatar.attributes.has('data-avatar-ready'), 'Keep the original emblem while loading');
liveVoicePick.click();
liveLanguagePick.click();
await flush();
assert.deepEqual(choiceRequests.splice(0), [
  { callId, action: 'open', kind: 'voice' }, { callId, action: 'open', kind: 'language' },
]);
receive({ callId, type: 'preferences', preferences: { ...liveDefaults, language: 'en' } });
assert.equal(elements.liveVoiceName.textContent, 'Abby');
assert.equal(elements.liveLanguageName.textContent, '英语');
sheets.get('voices-2.jpg').resolve();
await flush();
assert.ok(liveAvatar.attributes.has('data-avatar-ready'));
assert.match(liveAvatar.style.backgroundImage, /voices-2\.jpg/);
const abby = { ...liveAvatar.style };
sheets.get('voices-1.jpg').resolve();
await flush();
assert.deepEqual(liveAvatar.style, abby, 'Slow previous image cannot replace a newer voice');
receive({ callId, type: 'active-preferences', preferences: { ...liveDefaults, language: 'ja' } });
await flush();
assert.equal(elements.liveVoiceName.textContent, 'Tomoka');
assert.equal(elements.liveLanguageName.textContent, '日语');
assert.equal(liveAvatar.style.backgroundImage, abby.backgroundImage);
assert.notEqual(liveAvatar.style.backgroundPosition, abby.backgroundPosition, 'Distinct portraits share a sheet');
receive({ callId: 'other', type: 'preferences', preferences: liveDefaults });
assert.equal(elements.liveLanguageName.textContent, '日语');
assert.deepEqual(errors, []);
const bytes = new Uint8Array(640).fill(1);
media[0].onAudio(bytes);
assert.deepEqual(sent, [{ callId, bytes, muted: false }]);
function checkAudioFlag(muted) {
  const silentFrame = new Uint8Array(640);
  media[0].onAudio(silentFrame);
  assert.deepEqual(sent.pop(), { callId, bytes: silentFrame, muted });
}
checkAudioFlag(false);
receive({ callId, type: 'audio', bytes });
assert.equal(media[0].played, bytes);
media[0].onLevel(0, .8);
standby(false);
standby(true);
assert.equal(liveStatus.textContent, '正在说话');
assert.equal(media[0].played, bytes);
standby(false);
assert.equal(livePanel.attributes.get('data-state'), 'speaking');
assert.ok(parseInt(bars[middle].style.height) > 20);
assert.equal(bars[0].style.height, bars.at(-1).style.height);
media[0].onLevel(.8, .4);
assert.equal(liveStatus.textContent, '正在聆听');
assert.equal(livePanel.attributes.get('data-state'), 'listening');
media[0].onSpeechStart();
const continuing = new Uint8Array(320);
receive({ callId, type: 'audio', bytes: continuing });
assert.equal(media[0].played, continuing, 'A local sound alone must not lose the rest of the reply');
receive({ callId, type: 'clear' });
assert.equal(media[0].played, undefined);
receive({ callId, type: 'partial', text: '项目' });
assert.equal(liveExpand.hidden, false);
assert.equal(liveTranscript.firstElementChild.attributes.get('data-speaker'), 'user');
assert.equal(liveTranscript.firstElementChild.attributes.has('data-streaming'), true);
standby(true);
assert.equal(liveTranscript.firstElementChild.lastChild.textContent, '项目');
assert.equal(liveTranscript.firstElementChild.attributes.has('data-streaming'), true);
standby(false);
receive({ callId, type: 'partial', text: '项目进' });
receive({ callId, type: 'input', text: '项目进度' });
receive({ callId, type: 'output', text: '<b>正在处理</b>' });
assert.deepEqual(liveTranscript.children.map(row => row.lastChild.textContent), ['项目进度', '<b>正在处理</b>']);
assert.equal(liveTranscript.firstElementChild.attributes.has('data-streaming'), false);
assert.equal(liveTranscript.lastElementChild.attributes.get('data-speaker'), 'assistant');
assert.deepEqual(mirrored.at(-1), { id: callId, lines: [
  { speaker: 'user', text: '项目进度' }, { speaker: 'assistant', text: '<b>正在处理</b>' },
] });
const caption = (type, text) => receive({ callId, type, text });
const rows = () => liveTranscript.children.map(row => [row.firstElementChild.textContent, row.lastChild.textContent]);
caption('input', '其他任务呢？');
liveTranscript.scrollHeight = 240;
liveTranscript.clientHeight = 60;
liveTranscript.scrollTop = 30;
liveExpand.click();
assert.equal(liveExpand.attributes.get('aria-expanded'), 'true');
assert.ok(liveTranscript.attributes.has('data-expanded'));
assert.equal(liveTranscript.scrollTop, 30, 'Expansion respects readers browsing older captions');
caption('output-partial', '还有');
const answer = liveTranscript.lastElementChild;
assert.ok(answer.attributes.has('data-streaming'));
receive({ callId, type: 'clear', keepCaption: true });
caption('output-partial', '还有两项');
assert.equal(liveTranscript.childElementCount, 4);
assert.equal(liveTranscript.lastElementChild, answer);
assert.deepEqual(rows().at(-1), ['星环', '还有两项'], 'Replace cumulative snapshots without repeating prefixes');
assert.equal(liveTranscript.scrollTop, 30, 'Do not pull readers away from earlier captions');
liveTranscript.scrollTop = 180;
caption('output', '还有三项。');
assert.ok(!answer.attributes.has('data-streaming'));
assert.equal(liveTranscript.lastElementChild, answer);
assert.equal(answer.lastChild.textContent, '还有三项。', 'The final text may revise a streaming reply');
assert.equal(liveTranscript.scrollTop, 240, 'Follow captions at the bottom');
liveExpand.click();
assert.equal(liveExpand.attributes.get('aria-expanded'), 'false');
assert.equal(liveTranscript.attributes.has('data-expanded'), false);
assert.equal(liveTranscript.scrollTop, 240);
caption('output', '任务已完成。');
assert.notEqual(liveTranscript.lastElementChild, answer, 'A standalone announcement has its own row');
caption('output-partial', '第一项');
caption('partial', '请');
caption('output-partial', '第一项已完成');
caption('partial', '请继续');
assert.deepEqual(rows().slice(-2), [['星环', '第一项已完成'], ['我', '请继续']], 'Provisional ASR and speech can overlap');
caption('input', '请继续。');
caption('output-partial', '第二项');
caption('clear');
assert.equal(liveTranscript.lastElementChild.attributes.has('data-streaming'), false);
caption('output-partial', '第三项');
receive({ callId, type: 'warning', error: '回复中断' });
caption('output-partial', '进度');
caption('output', '进度已更新。');
assert.deepEqual(rows().slice(-5), [
  ['星环', '第一项已完成'], ['我', '请继续。'], ['星环', '第二项'], ['星环', '第三项'], ['星环', '进度已更新。'],
], 'Input, clear and warnings preserve the interrupted text and end its stream');
liveCaptions.click();
assert.equal(liveTranscript.hidden, true);
assert.deepEqual(mirrored.at(-1).lines, []);
const hiddenCount = mirrored.length;
assert.ok(liveExpand.hidden);
liveTranscript.scrollTop = 0;
caption('output-partial', '后台');
caption('output-partial', '后台任务');
assert.equal(mirrored.length, hiddenCount, 'No live text sent to the overlay when hidden');
assert.equal(liveTranscript.scrollTop, 0);
liveCaptions.click();
assert.equal(liveTranscript.hidden, false);
assert.equal(liveExpand.hidden, false);
assert.equal(liveTranscript.scrollTop, 240);
assert.deepEqual(rows().at(-1), ['星环', '后台任务']);
assert.equal(mirrored.at(-1).lines.at(-1).text, '后台任务');
caption('output', '后台任务完成。');
caption('clear');
caption('input', '开始测试');
const timed = (type, extra = {}) => receive({ type, callId, speechId: 9, ...extra });
const reply = { text: '你好，世界。', spokenText: '你好，世界。', rate: 1 };
timed('output-partial', reply);
timed('output', reply);
timed('audio', { bytes: new Uint8Array(48000), spokenLength: reply.text.length });
timed('alignment', { timings: [{ from: 0, until: 3, start: 2400, end: 18000 }, { from: 3, until: 6, start: 28000, end: 46000 }] });
timed('audio-end');
assert.deepEqual(rows().at(-1), ['我', '开始测试'], 'Synthesis alone cannot advance captions');
media[0].onPlayback(12000);
assert.deepEqual(rows().at(-1), ['星环', '你好，']);
assert.deepEqual(mirrored.at(-1).lines, [
  { speaker: 'user', text: '开始测试' }, { speaker: 'assistant', text: '你好，' },
]);
const inProgress = liveTranscript.lastElementChild;
assert.ok(inProgress.hasAttribute('data-streaming'));
media[0].onPlayback(22000);
assert.equal(inProgress.lastChild.textContent, '你好，', 'A pause between words holds the current caption');
media[0].onPlayback(30000);
assert.equal(inProgress.lastChild.textContent, reply.text);
media[0].onPlayback(48000);
assert.equal(inProgress, liveTranscript.lastElementChild);
assert.ok(!inProgress.hasAttribute('data-streaming'));
assert.equal(mirrored.at(-1).lines.at(-1).text, reply.text);
for (let i = 0; i < 85; i++) caption('output', '记录' + i);
assert.equal(liveTranscript.childElementCount, 80);
assert.equal(rows()[0][1], '记录5');
caption('output-partial', '新');
caption('output-partial', '新回复');
assert.equal(liveTranscript.childElementCount, 80);
assert.equal(rows()[0][1], '记录6', 'Updating an existing stream must not evict more rows');
liveCaptions.click();
liveCall.preview(true);
assert.equal(media[0].muted, true);
checkAudioFlag(true);
liveCall.preview(false);
assert.equal(media[0].muted, false);
checkAudioFlag(false);
liveMute.click();
assert.equal(media[0].muted, true);
checkAudioFlag(true);
liveCall.preview(true);
liveCall.preview(false);
assert.equal(media[0].muted, true, 'Stopping a preview cannot unmute the user');
checkAudioFlag(true);
assert.equal(liveStatus.textContent, '已静音');
assert.equal(livePanel.attributes.get('data-state'), 'muted');
assert.equal(liveMute.title, '取消麦克风静音');
media[0].onState('disconnected');
assert.equal(livePanel.attributes.get('data-state'), 'connecting');
assert.ok(liveVoicePick.disabled && liveLanguagePick.disabled);
media[0].onState('connected');
assert.equal(liveStatus.textContent, '已静音');
assert.equal(livePanel.attributes.get('data-state'), 'muted');
liveMute.click();
assert.equal(media[0].muted, false);
liveCall.preview(true);
liveMute.click();
liveMute.click();
assert.equal(media[0].muted, true, 'A user toggle cannot send the preview to ASR');
checkAudioFlag(true);
liveCall.preview(false);
assert.equal(media[0].muted, false);
checkAudioFlag(false);
const voiceMenu = {
  id: 1, kind: 'voice', filter: 'all', current: liveDefaults.voices.zh,
  items: [{ id: liveDefaults.voices.zh, name: '龙小淳', detail: '女声 · 知性明快' },
    { id: 'longtian_v3', name: '龙天', detail: '男声 · 理性磁性' }],
};
const languageMenu = { id: 3, kind: 'language', filter: 'all', current: 'zh',
  items: [{ id: 'zh', name: '普通话', detail: '龙小淳', voiceId: liveDefaults.voices.zh },
    { id: 'en', name: '英语', detail: 'Abby', voiceId: liveDefaults.voices.en }] };
const chooseMenu = (menu, id = callId) => receive({ callId: id, type: 'choice', menu });
const playing = (menuId, index, error) => receive({ callId, type: 'choice-play', menuId, index, error });
chooseMenu(voiceMenu);
await flush();
const { liveChoiceDialog: dialog, liveChoiceTitle: title, liveChoiceList: list, liveChoiceFilters: filters,
  liveChoiceSequence: sequence, liveChoiceClose: close, liveChoiceError: error } = elements;
assert.equal(dialog.open, true);
assert.equal(title.textContent, '选择音色');
assert.equal(filters.hidden, false);
assert.equal(elements['liveChoice-all'].attributes.get('aria-pressed'), 'true');
assert.equal(list.children.length, 2);
const [first, second] = list.children;
assert.equal(first.attributes.get('aria-current'), 'true');
const avatarOf = row => row.firstElementChild.firstElementChild;
assert.equal(first.firstElementChild.lastChild.textContent, '01');
assert.equal(avatarOf(first).attributes.get('aria-hidden'), 'true');
assert.match(avatarOf(first).style.backgroundImage, /voices-1\.jpg/);
assert.notEqual(avatarOf(first).style.backgroundPosition, avatarOf(second).style.backgroundPosition);
assert.equal(first.children[1].firstElementChild.textContent, '龙小淳');
assert.equal(first.children[1].lastChild.textContent, '女声 · 知性明快');
const preview = second.children[2];
choiceReply = Promise.withResolvers();
preview.click();
playing(1, 0, '请等本次回复生成后再试');
choiceReply.resolve({ ok: true, data: false });
choiceReply = null;
await flush();
assert.equal(error.textContent, '请等本次回复生成后再试');
assert.equal(dialog.open, true);
preview.click();
assert.equal(error.hidden, true);
assert.deepEqual(choiceRequests.at(-1), { callId, menuId: 1, action: 'preview', index: 2 });
assert.equal(preview.textContent, '试听', 'Await authoritative playback events');
playing(1, 2);
assert.ok(second.attributes.has('data-playing') && second.scrolled);
assert.equal(preview.textContent, '暂停');
preview.click();
assert.deepEqual(choiceRequests.at(-1), { callId, menuId: 1, action: 'pause' });
playing(1, 0, '试听失败，请重试');
assert.equal(error.textContent, '试听失败，请重试');
assert.equal(error.hidden, false);
sequence.click();
assert.deepEqual(choiceRequests.at(-1), { callId, menuId: 1, action: 'play' });
playing(1, 1);
assert.ok(first.attributes.has('data-playing') && !second.attributes.has('data-playing'));
assert.equal(error.hidden, true);
playing(1, 2);
assert.ok(!first.attributes.has('data-playing') && second.attributes.has('data-playing'));
sequence.click();
assert.deepEqual(choiceRequests.at(-1), { callId, menuId: 1, action: 'pause' });
playing(1, 0);
choiceReply = Promise.withResolvers();
elements['liveChoice-male'].click();
assert.deepEqual(choiceRequests.at(-1), { callId, menuId: 1, action: 'filter', filter: 'male' });
chooseMenu({ ...voiceMenu, id: 2, filter: 'male', items: [voiceMenu.items[1]] });
choiceReply.resolve({ ok: false, error: '上一个菜单的错误' });
choiceReply = null;
await flush();
assert.equal(error.hidden, true);
assert.equal(elements['liveChoice-male'].attributes.get('aria-pressed'), 'true');
assert.equal(list.firstElementChild.firstElementChild.lastChild.textContent, '01');
assert.deepEqual(avatarOf(list.firstElementChild).style, avatarOf(second).style, 'Filtering changes numbers, not portraits');
const beforeStale = choiceRequests.length;
preview.click();
assert.equal(choiceRequests.length, beforeStale, 'Detached rows cannot act on a different menu');
chooseMenu(voiceMenu);
playing(1, 1);
playing(2, 4);
assert.equal(list.children.length, 1);
assert.ok(!list.firstElementChild.attributes.has('data-playing'));
list.firstElementChild.lastChild.click();
assert.deepEqual(choiceRequests.at(-1), { callId, menuId: 2, action: 'choose', index: 1 });
chooseMenu(null);
assert.equal(dialog.open, false);
chooseMenu(languageMenu);
await flush();
assert.equal(title.textContent, '选择语言');
assert.equal(filters.hidden, true);
assert.deepEqual(avatarOf(list.children[1]).style, abby, 'Language preview uses its configured voice');
list.children[1].children[2].click();
assert.deepEqual(choiceRequests.at(-1), { callId, menuId: 3, action: 'preview', index: 2 });
const escape = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' });
dialog.dispatchEvent(escape);
assert.ok(escape.defaultPrevented);
assert.deepEqual(choiceRequests.at(-1), { callId, menuId: 3, action: 'dismiss' });
assert.ok(dialog.open, 'Only the backend closes the active menu');
chooseMenu(null);
chooseMenu(languageMenu);
assert.ok(!dialog.open, 'An old menu cannot reopen after dismissal');
chooseMenu({ ...voiceMenu, id: 4, items: [] });
assert.ok(sequence.disabled && !elements.liveChoiceEmpty.hidden);
choiceReply = Promise.withResolvers();
close.click();
choiceReply.reject(Error('IPC unavailable'));
await flush();
choiceReply = null;
assert.equal(error.hidden, false);
assert.equal(media[0].muted, false, 'Picker playback does not mute voice commands');
const markup = readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
for (const id of Object.keys(elements).filter(id => id.startsWith('live'))) {
  assert.ok(markup.includes('id="' + id + '"'), 'Missing voice element ' + id);
}
standby(true);
btnLive.click();
assert.ok(!dialog.open && !list.childElementCount, 'Hanging up closes the picker');
assert.equal(media[0].closed, true);
assert.ok(!liveAvatar.attributes.has('data-live-avatar'));
assert.equal(liveAvatar.style.backgroundImage, '');
assert.deepEqual(stops, [callId]);
assert.deepEqual(mirrored.at(-1), { id: callId, lines: [] });
assert.equal(liveTranscript.children.length, 0);

handshake = Promise.withResolvers();
btnLive.click();
await flush();
chooseMenu(voiceMenu, starts[1].callId);
assert.ok(dialog.open, 'Menu numbering can restart with a new call');
session = 'two';
root.dispatchEvent(new Event('projectstatechange'));
assert.equal(media[1].closed, true);
assert.equal(dialog.open, false);
const late = handshake;
handshake = null;
btnLive.click();
await flush();
receive({ callId: starts[1].callId, type: 'closed', error: '旧会话' });
late.resolve({ ok: false, error: '迟到的错误' });
media[0].onError('迟到的设备错误');
await flush();
assert.deepEqual(errors, []);
assert.equal(media[2].closed, false);
standby(true, callId);
assert.equal(liveStatus.textContent, '正在聆听', 'New calls start fresh and ignore old standby notifications');
media[0].onAudio(bytes);
receive({ callId, type: 'audio', bytes });
caption('output-partial', '上次通话的迟到字幕');
caption('output', '上次通话的迟到回复');
assert.equal(liveTranscript.childElementCount, 0, 'Old streams cannot write to a new call');
assert.equal(media[2].played, undefined);
assert.equal(sent.length, 1);
const activeId = starts[2].callId, greeting = '哈喽哈喽，能听到我讲话吗。';
chooseMenu(languageMenu, activeId);
chooseMenu(null, starts[1].callId);
playing(3, 1);
assert.ok(dialog.open && !list.firstElementChild.attributes.has('data-playing'), 'Ignore cross-call menu messages');
chooseMenu(null, activeId);
const input = root.getElementById('input');
let edits = 0;
input.addEventListener('input', () => edits++);
input.value = '原来的草稿';
input.setRangeText = (text, start, end) => { input.value = input.value.slice(0, start) + text + input.value.slice(end); };
input.focus = () => {};
receive({ callId: activeId, type: 'input', text: greeting });
standby(true, activeId);
assert.equal(liveStatus.textContent, '等待回复');
assert.equal(livePanel.attributes.get('data-state'), 'waiting');
receive({ callId: activeId, type: 'thinking' });
media[2].onLevel(0, 0);
assert.equal(liveStatus.textContent, '等待回复');
receive({ callId: activeId, type: 'output-partial', text: '听得' });
standby(false, activeId);
assert.equal(liveStatus.textContent, '正在回复');
assert.ok(liveTranscript.lastElementChild.attributes.has('data-streaming'));
media[2].onLevel(0, .6);
assert.equal(liveStatus.textContent, '正在说话');
receive({ callId: activeId, type: 'clear' });
receive({ callId: activeId, type: 'warning', text: greeting, error: '当前模型回复超时' });
standby(true, activeId);
media[2].onLevel(.1, 0);
assert.equal(liveStatus.textContent, '当前模型回复超时');
assert.equal(livePanel.attributes.get('data-state'), 'warning');
assert.equal(liveStatus.title, '当前模型回复超时');
assert.equal(elements.liveToDraft.hidden, false);
assert.equal(input.value, '原来的草稿');
elements.liveToDraft.click();
elements.liveToDraft.click();
assert.equal(input.value, '原来的草稿\n' + greeting);
assert.equal(edits, 1);
assert.equal(elements.liveToDraft.hidden, true);
standby(false, activeId);
receive({ callId: activeId, type: 'answered' });
receive({ callId: activeId, type: 'output', text: '听得到。' });
assert.equal(liveStatus.attributes.has('data-warning'), false);
assert.equal(liveStatus.title, '');
assert.equal(liveStatus.textContent, '正在聆听');
assert.deepEqual(errors, []);
assert.equal(media[2].closed, false);
const tentative = (text, id = activeId) => receive({ callId: id, type: 'partial', text });
const review = (text, id = activeId) => receive({
  callId: id, type: 'warning', reason: 'unconfirmed', text, error: '识别未确认，请核对后发送',
});
const reviewButton = elements.liveToDraft;
const original = input.value;
tentative('第一句');
review('第一句');
const pendingRow = liveTranscript.lastElementChild;
assert.equal(pendingRow.hasAttribute('data-streaming'), false);
assert.ok(pendingRow.hasAttribute('data-review'));
assert.deepEqual(rows().at(-1), ['待核对', '第一句']);
assert.ok(liveTranscript.hidden);
assert.equal(reviewButton.hidden, false);
assert.match(reviewButton.textContent, /待核对.*转为草稿/, 'The review action remains visible with captions off');
assert.equal(liveStatus.hasAttribute('data-warning'), false);
assert.equal(liveStatus.title, '');
assert.equal(livePanel.attributes.get('data-state'), 'listening');
standby(true, activeId);
assert.equal(liveStatus.textContent, '本地聆听');
liveMute.click();
assert.equal(liveStatus.textContent, '已静音');
liveMute.click();
standby(false, activeId);
media[2].onLevel(.8, 0);
assert.equal(liveStatus.textContent, '正在聆听');
tentative('继续');
receive({ callId: activeId, type: 'input', text: '继续吧' });
receive({ callId: activeId, type: 'thinking' });
receive({ callId: activeId, type: 'output', text: '好的。' });
assert.equal(reviewButton.hidden, false, 'A successful new turn must not discard an earlier draft');
tentative('第二句');
review('未提交的前文\n第二句');
assert.equal(rows().at(-1)[1], '第二句', 'Merged context belongs in the draft without duplicating earlier captions');
assert.match(reviewButton.textContent, /2 条/);
review('其他通话', callId);
assert.equal(input.value, original);
session = 'elsewhere';
reviewButton.click();
assert.equal(input.value, original, 'A stale control cannot write into a different conversation');
session = 'two';
reviewButton.click();
reviewButton.click();
assert.equal(input.value, original + '\n第一句\n未提交的前文\n第二句');
assert.equal(edits, 2);
assert.equal(reviewButton.hidden, true);
assert.equal(pendingRow.hasAttribute('data-review'), false);
assert.equal(pendingRow.firstElementChild.textContent, '草稿');
assert.equal(liveStatus.textContent, '正在聆听');
tentative('第三句');
review('第三句');
for (let i = 0; i < 82; i++) receive({ callId: activeId, type: 'output', text: String(i) });
receive({ callId: activeId, type: 'input', text: '检查进度' });
receive({ callId: activeId, type: 'warning', text: '检查进度', error: '当前模型回复超时' });
assert.equal(liveStatus.textContent, '当前模型回复超时');
assert.match(reviewButton.textContent, /2 条/);
reviewButton.click();
assert.ok(input.value.endsWith('\n第三句\n检查进度'), 'Caption eviction and unrelated errors cannot erase pending turns');
assert.equal(edits, 3);
tentative('通话结束');
review('通话结束');
receive({ callId: starts[2].callId, type: 'closed', error: '网络断开' });
assert.equal(media[2].closed, true);
assert.equal(livePanel.hidden, true);
assert.ok(liveProfile.hidden && liveExpand.hidden);
assert.equal(liveTranscript.childElementCount, 0);
assert.deepEqual(errors, ['网络断开']);
preferences = switchSynthesis(liveDefaults, 'minimax');
btnLive.click();
await flush();
assert.equal(opened, 2, 'A configured Bailian account does not supply MiniMax synthesis');
assert.equal(media.length, 3, 'Do not open the microphone with missing provider credentials');
configured = false;
senseVoiceReady = true;
preferences = { ...preferences, asr: 'sensevoice' };
providers = { minimax: { hasKey: true } };
btnLive.click();
await flush();
assert.equal(starts.length, 4, 'Local ASR and a configured alternate provider work without Bailian');
assert.equal(media[3].localRecognition, true);
assert.equal(media[0].localRecognition, false);
review('迟到的草稿');
assert.equal(reviewButton.hidden, true);
assert.equal(reviewButton.hasAttribute('data-review'), false);
reviewButton.click();
assert.equal(edits, 3, 'Unsent recognition drafts belong only to their original call');
assert.equal(elements.liveVoiceName.textContent, '温暖闺蜜');
sheets.get('voices-3.jpg').resolve();
await flush();
assert.match(liveAvatar.style.backgroundImage, /voices-3\.jpg/);
for (const [tts, name] of [['qwen', '龙安欢'], ['doubao', 'Vivi 2.0'], ['doubao3', '团子 3.0']]) {
  receive({ callId: starts[3].callId, type: 'active-preferences', preferences: switchSynthesis(preferences, tts) });
  if (tts === 'doubao3') sheets.get('tuanzi.png').resolve();
  await flush();
  assert.equal(elements.liveVoiceName.textContent, name);
  assert.ok(liveAvatar.attributes.has('data-avatar-ready'));
}
assert.match(liveAvatar.style.backgroundImage, /doubao3\/tuanzi\.png/);
root.defaultView.dispatchEvent(new Event('pagehide'));
assert.equal(media[3].closed, true);
assert.deepEqual(stops, starts.map(s => s.callId));

const portraits = allLiveVoices.map(({ id }) => {
  const el = new Element();
  assert.equal(showLiveAvatar(el, id), true);
  return el;
});
await flush();
assert.equal(sheets.size, 12);
for (const deferred of sheets.values()) deferred.resolve();
await flush();
assert.equal(new Set(portraits.map(el => {
  assert.ok(el.attributes.has('data-avatar-ready'));
  if (el.style.backgroundSize === 'cover') return el.style.backgroundImage;
  const [width, height] = el.style.backgroundSize.split(' ').map(parseFloat);
  const ratio = el.style.backgroundImage.includes('voices-4.jpg') ? 1 : 1.5;
  assert.ok(Math.abs(width / height - ratio) < .001, 'Preserve the original sheet proportions');
  return el.style.backgroundImage + el.style.backgroundPosition;
})).size, allLiveVoices.length, 'Every voice has a separate tile');
assert.equal(showLiveAvatar(portraits[0], 'unrecognized'), false);
assert.equal(portraits[0].style.backgroundImage, '');

globalThis.Image = class { async decode() { throw Error('Unavailable sheet'); } };
const fallback = await import('../src/renderer/js/live/live-avatar.mjs?missing-sheet');
const placeholder = new Element();
fallback.showLiveAvatar(placeholder, liveDefaults.voices.en);
await flush();
assert.equal(placeholder.attributes.get('data-live-avatar'), 'A');
assert.ok(!placeholder.attributes.has('data-avatar-ready'));
console.log('PASS voice controls, streaming captions, multi-provider readiness, portraits, pickers, mute, hang-up and session changes');
