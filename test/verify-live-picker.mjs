import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { createLiveSession } from '../src/main/live/live-session.mjs';
import { createVoiceChoices } from '../src/main/live/live-choices.mjs';
import { createLivePicker } from '../src/main/live/live-picker.mjs';
import { liveDefaults, liveVoices, switchSynthesis, voicesFor } from '../src/shared/live-voices.mjs';

// Simulate a provider that delivers a late frame after its request was aborted.
{
  const choices = createVoiceChoices({ preferences: liveDefaults, persist: value => value });
  const clips = [];
  let owner;
  const picker = createLivePicker({
    choices, valid: () => true, emit() {}, resume() {}, confirm() {},
    play(run) { owner?.abort(); owner = new AbortController(); void run(owner.signal); },
    silence() { owner?.abort(); },
    async speak(sample, signal, onAudio) {
      clips.push({ sample, signal, onAudio });
      onAudio(new Uint8Array(48));
    },
  });
  try {
    choices.apply({ action: 'voices' });
    picker.sync();
    const old = choices.menu();
    const selected = switchSynthesis(liveDefaults, 'qwen');
    choices.replace(selected);
    picker.sync();
    assert.equal(clips[0].signal.aborted, true);
    assert.equal(picker.heard(), undefined);
    assert.equal(picker.choose({ menuId: old.id, action: 'choose', index: 1 }), false);
    choices.apply({ action: 'voices' });
    picker.sync();
    assert.equal(clips[1].sample.preferences.tts, 'qwen');
    const first = voicesFor(selected).find(v => v.languages.includes(selected.language));
    assert.equal(choices.menu().items[0].id, first.id);
    const heard = picker.heard();
    assert.equal(heard.name, first.name);
    clips[0].onAudio(new Uint8Array(48));
    assert.equal(picker.heard(), heard, 'A stale frame cannot change the current audition');
  } finally { picker.close(); }
}

const events = [], spoken = [], saved = [];
let speech, decision, auditioning;
const callId = 'picker';
const live = createLiveSession({
  bridge: { session: { sessionId: 'one', model: { provider: 'fake', id: 'test' }, messages: [] },
    assertCurrentSession(id) { assert.equal(id, 'one'); } },
  settings: { credentials: async () => ({}), preferences: () => saved.at(-1) ?? liveDefaults,
    savePreferences(value) { saved.push(structuredClone(value)); return saved.at(-1); } },
  async decide({ text, preferences }) {
    if (text !== '就这个') return decision;
    auditioning = preferences.auditioning;
    return { action: 'voice', target: String(auditioning?.index) };
  },
  turnDelayMs: 0, notify: event => events.push(event),
  createVad: () => ({ close() {} }),
  createSpeech(callbacks) {
    speech = callbacks;
    return { async start() {}, close() {}, async speak(text, { signal, preferences, onAudio }) {
      const { language, voices } = preferences;
      spoken.push({ text, language, voice: voices[language], signal, onAudio });
      onAudio(new Uint8Array([1, 2]));
    } };
  },
});
const last = type => events.findLast(event => event.type === type);
const menu = () => last('choice')?.menu;
const command = (id, action, data = {}) => live.choose({ callId, menuId: id, action, ...data });
const open = (kind, id = callId) => live.choose({ callId: id, action: 'open', kind });
async function turn(action, target = undefined) {
  decision = { action, target, reply: '接着聊吧。' };
  speech.onSpeechStart();
  speech.onFinal('请处理下一项请求');
  await flush();
  return menu();
}
async function advance(ms = 500) {
  mock.timers.tick(ms);
  await flush();
}
function checkStopped(clip) {
  assert.equal(clip.signal.aborted, true);
  const before = events.length;
  clip.onAudio(new Uint8Array([9, 9]));
  assert.equal(events.length, before, 'late PCM from a cancelled preview must be discarded');
}

mock.timers.enable({ apis: ['setTimeout', 'Date'] });
try {
  assert.equal(open('voice'), false);
  const joining = live.start({ callId, sessionId: 'one' });
  assert.equal(open('language'), false);
  await joining;
  assert.equal(open('voice', 'old'), false);
  assert.equal(open('invalid'), false);
  assert.equal(command(1, 'open', { kind: 'language' }), false);
  assert.equal(menu(), undefined);
  const voices = await turn('voices', 'female');
  assert.equal(voices.kind, 'voice');
  assert.equal(voices.filter, 'female');
  assert.equal(voices.current, liveDefaults.voices.zh);
  assert.ok(Number.isSafeInteger(voices.id) && voices.id > 0);
  for (const [i, item] of voices.items.slice(0, 2).entries()) {
    if (i) await advance();
    assert.equal(spoken.length, i + 1, 'only introductions should be synthesized');
    assert.ok(spoken[i].text.includes(item.name));
    assert.equal(spoken[i].voice, item.id);
    assert.equal(last('choice-play').menuId, voices.id);
    assert.equal(last('choice-play').index, i + 1);
  }
  assert.equal(events.filter(event => event.type === 'output').length, 1);
  assert.match(last('output').text, /^[^\n]{1,40}$/);
  assert.equal(command(voices.id, 'pause'), true);
  checkStopped(spoken[1]);
  await advance();
  assert.equal(last('choice-play').index, 0);
  assert.equal(spoken.length, 2);
  assert.equal(command(voices.id, 'preview', { index: 1 }), true);
  await flush();
  assert.equal(spoken[2].voice, voices.items[0].id);
  assert.equal(saved.length, 0);
  assert.equal(command(voices.id, 'choose', { index: 3 }), true);
  await flush();
  checkStopped(spoken[2]);
  assert.equal(menu(), null);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].voices.zh, voices.items[2].id);
  await turn('reply');
  assert.equal(spoken.at(-1).voice, saved[0].voices.zh);

  // The shortcut and its filters must not bill for TTS or interrupt a reply.
  const before = spoken.length, reply = spoken.at(-1);
  assert.equal(open('voice'), true);
  assert.equal(menu().current, saved[0].voices.zh);
  assert.equal(command(menu().id, 'filter', { filter: 'male' }), true);
  await advance();
  assert.equal(menu().filter, 'male');
  assert.equal(spoken.length, before);
  assert.equal(reply.signal.aborted, false);
  assert.equal(command(menu().id, 'preview', { index: 1 }), true);
  await flush();
  assert.equal(spoken.at(-1).voice, menu().items[0].id);
  assert.equal(open('language'), true);
  assert.equal(menu().kind, 'language');
  await advance();
  assert.equal(spoken.length, before + 1);
  assert.equal(command(menu().id, 'play'), true);
  await flush();
  await advance();
  assert.equal(spoken.at(-1).language, menu().items[1].id);
  assert.equal(command(menu().id, 'dismiss'), true);
  assert.equal(saved.length, 1);

  const delayed = Promise.withResolvers();
  decision = delayed.promise;
  speech.onFinal('请继续回答');
  await flush();
  assert.equal(open('voice'), true);
  assert.equal(command(menu().id, 'filter', { filter: 'female' }), true);
  const manual = menu();
  assert.equal(command(manual.id, 'play'), false);
  assert.equal(last('choice-play').menuId, manual.id);
  assert.equal(last('choice-play').error, '请等本次回复生成后再试');
  delayed.resolve({ action: 'reply', reply: '我接着说。' });
  await flush();
  assert.equal(menu().id, manual.id);
  assert.equal(spoken.at(-1).text, '我接着说。');
  assert.equal(command(manual.id, 'preview', { index: 1 }), true);
  await flush();
  assert.equal(last('choice-play').error, '');
  assert.equal(spoken.at(-1).voice, manual.items[0].id);
  assert.equal(command(manual.id, 'dismiss'), true);

  const all = await turn('voices', 'all');
  assert.equal(command(voices.id, 'choose', { index: 1 }), false);
  assert.equal(command(all.id, 'filter', { filter: 'male' }), true);
  await flush();
  const male = menu();
  assert.equal(male.filter, 'male');
  assert.ok(male.items.length && male.items.every(item => liveVoices.find(v => v.id === item.id)?.gender === '男'));
  assert.equal(command(male.id, 'dismiss'), true);
  assert.equal(menu(), null);
  assert.equal(saved.length, 1);

  const start = spoken.length;
  const languages = await turn('languages');
  assert.equal(languages.kind, 'language');
  for (const [i, item] of languages.items.entries()) {
    assert.equal(spoken[start + i].language, item.id);
    assert.equal(spoken[start + i].voice, saved[0].voices[item.id]);
    await advance();
  }
  assert.equal(spoken.length, start + languages.items.length);
  assert.equal(last('choice-play').index, 0);
  assert.equal(command(languages.id, 'play'), true);
  await flush();
  const clip = spoken.at(-1);
  await turn('reply');
  checkStopped(clip);
  const count = spoken.length;
  await advance();
  assert.equal(spoken.length, count, 'barge-in must stop autoplay');
  assert.equal(spoken.at(-1).text, '接着聊吧。');
  assert.equal(spoken.at(-1).voice, saved[0].voices.zh);
  assert.equal(saved.length, 1);

  const expired = await turn('voices', 'male');
  await advance(91000);
  assert.equal(command(expired.id, 'choose', { index: 1 }), false);

  const female = await turn('voices', 'female');
  await advance();
  const second = female.items[1];
  assert.equal(spoken.at(-1).voice, second.id);
  speech.onSpeechStart();
  await advance();
  assert.equal(spoken.at(-1).voice, female.items[2].id, 'Recognition may arrive after autoplay has advanced');
  speech.onFinal('就这个');
  await flush();
  assert.equal(auditioning.index, 2);
  assert.equal(auditioning.name, second.name);
  assert.equal(menu(), null);
  assert.equal(saved[1].voices.zh, second.id);
  assert.equal(spoken.at(-1).voice, second.id);
  assert.deepEqual(last('preferences').preferences, saved[1]);
  assert.equal(last('active-preferences'), undefined);

  const pending = await turn('languages');
  live.stop(callId);
  checkStopped(spoken.at(-1));
  assert.equal(command(pending.id, 'play'), false);
  assert.equal(open('voice'), false);
  assert.equal(saved.length, 2);

  live.savePreferences({ ...saved.at(-1), volume: 0 });
  const muted = spoken.length;
  await live.start({ callId, sessionId: 'one' });
  assert.equal((await turn('voices', 'all')).kind, 'voice');
  await advance();
  assert.equal(spoken.length, muted);
  const previous = last('preferences');
  const changed = live.savePreferences({ ...saved.at(-1), language: 'en',
    voices: { ...saved.at(-1).voices, en: 'loongdavid_v3' } });
  assert.equal(last('preferences'), previous, 'settings saves must not re-enter the preferences queue');
  assert.deepEqual(last('active-preferences'), { callId, type: 'active-preferences', preferences: changed });
  assert.equal(open('language'), true);
  assert.equal(menu().current, changed.language);
  assert.equal(open('voice'), true);
  assert.equal(menu().current, changed.voices.en);
  assert.equal(spoken.length, muted);
  assert.ok(!events.some(event => event.type === 'warning'));
} finally {
  live.stop();
  mock.timers.reset();
}
console.log('PASS live picker autoplay, replay, selection, stale controls, barge-in, hangup and mute');
