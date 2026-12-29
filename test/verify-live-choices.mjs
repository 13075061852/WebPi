import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { createVoiceChoices } from '../src/main/live/live-choices.mjs';
import { createLiveSession } from '../src/main/live/live-session.mjs';
import { createInterruptionFilter } from '../src/main/live/live-interruption.mjs';
import { liveLanguages, liveDefaults, liveVoices, isLivePreferences, languagesFor, voicesFor, switchSynthesis } from '../src/shared/live-voices.mjs';

let now = 100;
const prefs = createVoiceChoices({ preferences: liveDefaults, persist: value => value, now: () => now });
assert.ok(isLivePreferences(liveDefaults));
assert.equal(prefs.menu(), null);
assert.equal(prefs.sample(1), null);
let lastId = 0;
for (const lang of liveLanguages) {
  const voices = liveVoices.filter(voice => voice.languages.includes(lang.id));
  assert.ok(voices.length);
  prefs.apply({ action: 'language', target: lang.id });
  assert.equal(prefs.get().language, lang.id);
  const list = prefs.apply({ action: 'languages' });
  assert.ok(list.length < 50 && !list.includes('1.'));
  const menu = prefs.menu();
  assert.ok(menu.id > lastId);
  lastId = menu.id;
  assert.equal(menu.kind, 'language');
  assert.equal(menu.filter, 'all');
  assert.equal(menu.current, lang.id);
  assert.deepEqual(menu.items.map(({ id, name }) => ({ id, name })), liveLanguages.map(({ id, name }) => ({ id, name })));
  const expected = [/普通话/, /English/, /廣東話/, /日本語/, /한국어/];
  for (const [i, item] of menu.items.entries()) {
    const sample = prefs.sample(i + 1);
    assert.match(sample.text, expected[i]);
    assert.deepEqual(sample.preferences, { ...prefs.get(), language: item.id });
    assert.equal(item.voiceId, prefs.get().voices[item.id]);
    assert.equal(item.detail, liveVoices.find(v => v.id === prefs.get().voices[item.id]).name);
  }
  assert.equal(prefs.get().language, lang.id);
  assert.equal(prefs.context().selecting, 'language');
  prefs.apply({ action: 'cancel_choice' });
  assert.equal(prefs.menu(), null);
  assert.equal(prefs.context().selecting, undefined);
  const before = structuredClone(prefs.get());
  const voiceList = prefs.apply({ action: 'voices' });
  assert.ok(voiceList.length < 50 && !voiceList.includes('1.'));
  assert.deepEqual(prefs.menu().items.map(item => item.id), voices.map(v => v.id));
  for (const [i, voice] of voices.entries()) {
    const { text, preferences } = prefs.sample(i + 1);
    assert.ok(text.includes(voice.name));
    assert.equal(preferences.voices[lang.id], voice.id);
    assert.ok(isLivePreferences(preferences));
    preferences.voices[lang.id] = 'edited-preview';
  }
  assert.deepEqual(prefs.get(), before, 'Auditions never change the active voice');
  for (const voice of voices) {
    prefs.apply({ action: 'voice', target: voice.name });
    assert.equal(prefs.get().voices[lang.id], voice.id);
    assert.ok(isLivePreferences(prefs.get()));
  }
}
prefs.apply({ action: 'languages' });
now += 90000;
assert.equal(prefs.menu(), null);
assert.equal(prefs.sample(1), null);
assert.equal(prefs.context().selecting, undefined);
prefs.apply({ action: 'language', target: '2' });
assert.equal(prefs.get().language, 'ko', 'An expired number cannot change the language');
prefs.apply({ action: 'language', target: 'de' });
assert.equal(prefs.get().language, 'ko');
prefs.apply({ action: 'voice', target: 'longwan_v3' });
assert.equal(prefs.get().voices.ko, liveDefaults.voices.ko);
prefs.apply({ action: 'voices', target: 'male' });
assert.equal(prefs.menu().filter, 'male');
assert.deepEqual(prefs.menu().items, []);
assert.equal(prefs.sample(1), null);
prefs.apply({ action: 'voice', target: '1' });
assert.equal(prefs.get().voices.ko, liveDefaults.voices.ko);
assert.deepEqual(prefs.menu().items, []);
prefs.apply({ action: 'language', target: 'English' });
prefs.apply({ action: 'languages' });
const filter = createInterruptionFilter(1200, () => now);
const japanese = prefs.sample(4).text;
filter.playback(japanese)(new Uint8Array(48000));
assert.equal(filter.final('日本語', prefs.matchesChoice('日本語')), false, 'Ignore sample echo');
filter.sustained();
assert.equal(filter.final('日本語。', prefs.matchesChoice('日本語。')), true, 'Allow choosing an option during its sample');
assert.equal(filter.final(japanese, prefs.matchesChoice(japanese)), false, 'Still ignore a complete self-introduction');
assert.equal(prefs.matchesChoice('Japanese.'), true);
prefs.apply({ action: 'cancel_choice' });
assert.equal(prefs.matchesChoice('Japanese.'), false);

const committed = [];
const choices = createVoiceChoices({ preferences: liveDefaults, persist(value) { committed.push(value); return value; }, now: () => now });
choices.apply({ action: 'voice', target: '女生' });
assert.equal(choices.menu().filter, 'female');
assert.equal(committed.length, 0);
for (const [target, gender] of [['male', '男'], ['女声', '女'], ['female', '女'], ['男声', '男']]) {
  const previous = choices.menu()?.id || 0;
  choices.apply({ action: 'voices', target });
  const menu = choices.menu();
  const expected = liveVoices.filter(v => v.languages.includes('zh') && v.gender === gender);
  assert.ok(menu.id > previous);
  assert.equal(menu.current, liveDefaults.voices.zh);
  assert.equal(menu.filter, gender === '男' ? 'male' : 'female');
  assert.deepEqual(menu.items.map(item => item.id), expected.map(v => v.id));
  assert.equal(choices.context().filter, menu.filter);
  assert.equal(choices.context().selecting, 'voice');
  assert.deepEqual(choices.context().choices, menu.items.map((item, i) => (i + 1) + '. ' + item.name + ' · ' + item.detail));
  assert.equal(choices.matchesChoice(expected[0].name), true);
  assert.equal(choices.sample(1).text, '你好，我是' + expected[0].name + '。');
  for (const index of [0, -1, 1.5, '1', expected.length + 1]) assert.equal(choices.sample(index), null);
}
choices.apply({ action: 'language', target: '1' });
choices.apply({ action: 'voice', target: '99' });
assert.equal(committed.length, 0);
const second = choices.menu().items[1];
choices.apply({ action: 'voice', target: '2' });
assert.equal(committed.at(-1).voices.zh, second.id);
assert.equal(choices.menu(), null);
choices.apply({ action: 'voices', target: 'female' });
choices.apply({ action: 'voice', target: '龙天' });
assert.equal(committed.at(-1).voices.zh, 'longtian_v3');
choices.apply({ action: 'voices', target: 'female' });
choices.apply({ action: 'voice', target: 'longze_v3' });
assert.equal(committed.at(-1).voices.zh, 'longze_v3');
choices.apply({ action: 'voices', target: 'all' });
assert.equal(choices.menu().filter, 'all');
now += 90000;
choices.apply({ action: 'voice', target: '1' });
assert.equal(committed.length, 3);
assert.equal(choices.menu(), null);
choices.apply({ action: 'voices' });
choices.replace(liveDefaults);
assert.equal(choices.menu(), null);

{
  const picker = createVoiceChoices({ preferences: switchSynthesis(liveDefaults, 'doubao3'), persist: value => value });
  picker.apply({ action: 'voices' });
  assert.equal(picker.matchesChoice('团子。'), true);
  assert.equal(picker.sample(1).text, '你好，我是团子。');
  picker.apply({ action: 'voice', target: '云舟' });
  assert.equal(picker.get().voices.zh, 'multi_male_m191_v3_uranus_bigtts');
  picker.apply({ action: 'voice', target: '小天 2.0' });
  assert.equal(picker.get().voices.zh, 'multi_male_m191_v3_uranus_bigtts');
}

for (const tts of ['qwen', 'minimax', 'doubao', 'doubao3']) {
  const settings = switchSynthesis(liveDefaults, tts);
  const catalog = voicesFor(settings), languages = languagesFor(settings);
  const journal = [];
  const picker = createVoiceChoices({ preferences: liveDefaults, persist(value) {
    assert.ok(isLivePreferences(value));
    journal.push(value);
    return value;
  } });
  picker.apply({ action: 'language', target: 'en' });
  picker.apply({ action: 'voices' });
  picker.replace(settings);
  assert.equal(picker.menu(), null);
  assert.equal(picker.sample(1), null);
  assert.equal(picker.context().previous, undefined);
  assert.deepEqual(picker.context().languages, languages.map(l => l.id + ' ' + l.name));
  picker.apply({ action: 'voice', target: '1' });
  picker.apply({ action: 'voice', target: '龙小淳' });
  picker.apply({ action: 'voice', target: 'longxiaochun_v3' });
  assert.equal(journal.length, 1, 'A previous provider cannot supply a name, ID or stale number');
  for (const unsupported of liveLanguages.filter(l => !languages.some(item => item.id === l.id))) {
    picker.apply({ action: 'language', target: unsupported.name });
    assert.equal(picker.matchesChoice(unsupported.name), false);
    assert.equal(journal.length, 1);
  }
  for (const [i, language] of languages.entries()) {
    picker.apply({ action: 'languages' });
    assert.deepEqual(picker.menu().items.map(item => item.id), languages.map(l => l.id));
    const item = picker.menu().items[i];
    const sample = picker.sample(i + 1);
    assert.equal(sample.preferences.tts, tts);
    assert.equal(sample.preferences.language, language.id);
    assert.equal(item.voiceId, sample.preferences.voices[language.id]);
    assert.equal(item.detail, catalog.find(v => v.id === item.voiceId).name);
    picker.apply({ action: 'language', target: String(i + 1) });
    assert.equal(journal.at(-1).language, language.id);
    const available = catalog.filter(v => v.languages.includes(language.id));
    picker.apply({ action: 'voices' });
    assert.deepEqual(picker.menu().items.map(v => v.id), available.map(v => v.id));
    assert.equal(picker.context().voice, item.detail);
    const last = available.at(-1);
    assert.equal(picker.sample(available.length).preferences.voices[language.id], last.id);
    picker.apply({ action: 'voice', target: String(available.length) });
    assert.equal(journal.at(-1).voices[language.id], last.id);
    picker.apply({ action: 'voices' });
    assert.equal(picker.matchesChoice(available[0].name + '。'), true);
    picker.apply({ action: 'voice', target: available[0].name });
    assert.equal(journal.at(-1).voices[language.id], available[0].id);
    assert.equal(journal.at(-1).tts, tts);
  }
  assert.deepEqual(switchSynthesis(picker.get(), 'cosy').voices, liveDefaults.voices);
  picker.apply({ action: 'languages' });
  picker.replace({ ...picker.get(), asr: 'sensevoice' });
  assert.equal(picker.menu(), null);
  assert.equal(picker.context().previous, undefined);
}

const spoken = [], events = [], requests = [], saves = [];
let speech, response, failed = false;
const settings = {
  credentials: async () => ({}),
  preferences: () => saves.at(-1) || liveDefaults,
  savePreferences(value) {
    if (failed) throw Error('PRIVATE_STORAGE');
    assert.ok(isLivePreferences(value));
    saves.push(structuredClone(value));
    return saves.at(-1);
  },
};
const model = { provider: 'fixture', id: 'selected' };
const bridge = {
  session: { sessionId: 'one', model, messages: [], isStreaming: true },
  assertCurrentSession(id) { assert.equal(id, 'one'); },
  modelRuntime: { completeSimple(selected, context) {
    assert.equal(selected, model);
    const data = JSON.parse(context.messages[0].content[0].text.split('\n')[1]);
    requests.push({ prompt: context.systemPrompt, preferences: data.语音设置 });
    return response;
  } },
  followUp() { assert.fail('A setting must never become a project task'); },
  abort() { assert.fail('Language changes cannot cancel running work'); },
};
const live = createLiveSession({
  settings, bridge, turnDelayMs: 0, notify(event) { events.push(event); },
  createVad: () => ({ close() {} }),
  createSpeech: callbacks => {
    speech = callbacks;
    return { async start() {}, close() {}, async speak(text, { preferences }) {
      spoken.push({ text, ...preferences });
    } };
  },
});
const tool = (action, target) => ({ stopReason: 'toolUse', content: [{
  type: 'toolCall', name: 'voice_action', arguments: { action, target, reply: '不要使用未确认的口头承诺' },
}] });
async function turn(text, action, target = undefined) {
  response = tool(action, target);
  speech.onSpeechStart();
  speech.onFinal(text);
  await flush();
}
try {
  await live.start({ callId: 'first', sessionId: 'one' });
  await turn('换个语言吧', 'languages');
  assert.ok(spoken.at(-1).text.length < 50);
  assert.doesNotMatch(spoken.at(-1).text, /普通话.*英语|1\./);
  assert.equal(saves.length, 0);
  await turn('那就第二个', 'language', '2');
  assert.equal(requests.at(-1).preferences.selecting, 'language');
  assert.equal(spoken.at(-1).language, 'en');
  assert.match(spoken.at(-1).text, /English/);
  assert.equal(saves.at(-1).language, 'en');
  assert.equal(events.find(e => e.type === 'preferences').preferences.language, 'en');
  await turn('Use David', 'voice', 'David');
  assert.match(requests.at(-1).prompt, /当前回答语言是英语/);
  assert.equal(spoken.at(-1).voices.en, 'loongdavid_v3');
  await turn('Speak a bit slower', 'rate', '0.8');
  assert.equal(spoken.at(-1).rate, .8);
  await turn('Switch back', 'language', 'previous');
  assert.equal(spoken.at(-1).language, 'zh');
  assert.equal(spoken.at(-1).voices.zh, 'longxiaochun_v3');
  await turn('换成龙安灵', 'voice', '龙安灵');
  await turn('给我换成粤语', 'language', 'yue');
  assert.match(spoken.at(-1).text, /廣東話/);
  await turn('换回普通话', 'language', 'zh');
  assert.equal(spoken.at(-1).voices.zh, 'longanling_v3');
  const before = spoken.length;
  await turn('播报音量调成零', 'volume', '0');
  assert.equal(spoken.length, before, 'Muted replies must skip synthesis');
  assert.equal(events.at(-1).type, 'output');
  await turn('恢复音量', 'volume', '55');
  assert.equal(spoken.at(-1).volume, 55);
  failed = true;
  await turn('换韩语', 'language', 'ko');
  assert.equal(events.at(-1).type, 'warning');
  assert.doesNotMatch(events.at(-1).error, /PRIVATE_STORAGE/);
  assert.equal(saves.at(-1).language, 'zh');
  failed = false;
  const late = Promise.withResolvers();
  response = late.promise;
  speech.onFinal('换成日语吧');
  live.savePreferences({ ...saves.at(-1), language: 'en' });
  late.resolve(tool('language', 'ja'));
  await flush();
  assert.equal(saves.at(-1).language, 'en', 'A late model result cannot override a manual choice');
  live.stop('first');
  await live.start({ callId: 'second', sessionId: 'one' });
  response = { stopReason: 'stop', content: [{ type: 'text', text: 'Good morning!' }] };
  speech.onFinal('早上好');
  await flush();
  const last = spoken.at(-1);
  assert.equal(last.text, 'Good morning!');
  assert.equal(last.language, 'en');
  assert.equal(last.voices.en, 'loongdavid_v3');
  assert.equal(last.rate, .8);
  assert.equal(last.volume, 55);
  assert.ok(!spoken.some(row => row.text.includes('未确认的口头承诺')));
} finally { live.stop(); }
console.log('PASS multilingual voice choices, numbered replies, rollback, language memory, in-call adjustments and mute');
