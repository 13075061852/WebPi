import { isLivePreferences, languagesFor, liveLanguages, voicesFor } from '../../shared/live-voices.mjs';

export const choiceActions = ['languages', 'language', 'voices', 'voice', 'rate', 'volume', 'cancel_choice'];

// The model decides intent. The app supplies the actual order of the menu,
// confirms only persisted changes, and never submits a setting to the Pi queue.
const wording = {
  zh: {
    languages: liveLanguages.map(item => item.name),
    pickLanguage: '想用哪种语言？', pickVoice: '选一个喜欢的声音吧。', empty: '没有匹配的声音。',
    languageSample: '你好，我说普通话。', voiceSample: name => '你好，我是' + name + '。',
    switched: '好的，接下来用普通话。', cancel: '好的，保持原来的设置。', voice: '已切换音色。',
    rate: '语速已调整。', volume: '音量已调整。', invalid: '这个数值不可用，请换一个。',
  },
  en: {
    languages: ['Mandarin', 'English', 'Cantonese', 'Japanese', 'Korean'],
    pickLanguage: 'Which language would you like?', pickVoice: 'Choose a voice you like.', empty: 'No matching voices.',
    languageSample: 'Hi, I speak English.', voiceSample: name => "Hi, I'm " + name + '.',
    switched: "I'll speak English from now on.", cancel: "Okay, I'll keep the current settings.", voice: 'Voice changed.',
    rate: 'Speaking speed updated.', volume: 'Volume updated.', invalid: 'Please choose a value in range.',
  },
  yue: {
    languages: ['普通話', '英文', '廣東話', '日文', '韓文'],
    pickLanguage: '想講邊種話？', pickVoice: '揀把你鍾意嘅聲啦。', empty: '搵唔到合適嘅聲。',
    languageSample: '你好，我講廣東話。', voiceSample: name => '你好，我係' + name + '。',
    switched: '好呀，之後我會講廣東話。', cancel: '好，照舊唔改。', voice: '換咗把聲喇。',
    rate: '調好語速喇。', volume: '調好音量喇。', invalid: '呢個數唔適用，請揀過。',
  },
  ja: {
    languages: ['中国語の標準語', '英語', '広東語', '日本語', '韓国語'],
    pickLanguage: 'どの言語にしますか？', pickVoice: '好きな声を選んでください。', empty: '該当する声がありません。',
    languageSample: 'こんにちは、日本語でお話しします。', voiceSample: name => 'こんにちは、' + name + 'です。',
    switched: 'これから日本語でお話しします。', cancel: '今の設定を維持します。', voice: '声を変更しました。',
    rate: '話す速度を変更しました。', volume: '音量を変更しました。', invalid: '範囲内の値を選んでください。',
  },
  ko: {
    languages: ['표준 중국어', '영어', '광둥어', '일본어', '한국어'],
    pickLanguage: '어떤 언어로 할까요?', pickVoice: '원하는 목소리를 골라 주세요.', empty: '조건에 맞는 목소리가 없어요.',
    languageSample: '안녕하세요, 한국어로 이야기할게요.', voiceSample: name => '안녕하세요, ' + name + '입니다.',
    switched: '이제부터 한국어로 대화할게요.', cancel: '현재 설정을 유지할게요.', voice: '목소리를 바꿨어요.',
    rate: '말하기 속도를 변경했어요.', volume: '음량을 변경했어요.', invalid: '범위 안의 값을 선택해 주세요.',
  },
};

function voiceFilter(value, fallback = 'all') {
  if (/^(female|女[声聲生性]?)$/i.test(value)) return 'female';
  if (/^(male|男[声聲生性]?)$/i.test(value)) return 'male';
  return fallback;
}
function spokenName(value) {
  return value?.toLowerCase().replace(/[\s。，！？.!?,]/gu, '');
}
// The model version identifies a catalog, not part of the speaker's name.
function speakerName(name) { return name.replace(/ [23]\.0$/, ''); }
function matchesSpeaker(name, target) {
  return spokenName(name) === target || spokenName(speakerName(name)) === target;
}
function languageFor(preferences, value) {
  const name = spokenName(value);
  // Localized aliases follow the full catalog, not the provider's subset.
  const language = liveLanguages.find((item, i) => item.id === name ||
    Object.values(wording).some(copy => spokenName(copy.languages[i]) === name));
  return languagesFor(preferences).find(item => item.id === language?.id);
}

export function createVoiceChoices({ preferences, persist, now = () => Date.now() }) {
  let current = preferences, previous, selection = null, until = 0, sequence = 0;
  function dismiss() {
    selection = null;
  }
  function replace(next) {
    if ((next.tts ?? 'cosy') !== (current.tts ?? 'cosy') || (next.asr ?? 'fun') !== (current.asr ?? 'fun')) previous = undefined;
    else if (next.language !== current.language) previous = current.language;
    current = next;
    dismiss();
  }
  function options() {
    return voicesFor(current).filter(voice => voice.languages.includes(current.language));
  }
  function menu() {
    if (selection && now() >= until) dismiss();
    return selection;
  }
  function matchesChoice(text) {
    const active = menu();
    if (!active) return false;
    const trimmed = spokenName(text);
    return active.items.some(({ name }, i) => String(i + 1) === trimmed || matchesSpeaker(name, trimmed)) ||
      (active.kind === 'language' && !!languageFor(current, trimmed));
  }
  function context() {
    const { language, voices, rate, volume } = current;
    const available = options();
    const active = menu();
    return {
      language, previous, rate, volume, selecting: active?.kind, filter: active?.filter,
      choices: active?.items.map(({ name, detail }, i) => (i + 1) + '. ' + name + ' · ' + detail),
      languages: languagesFor(current).map(l => l.id + ' ' + l.name),
      voice: available.find(v => v.id === voices[language]).name,
      voices: available.map(v => [v.name, v.gender, v.style].join(' ')),
    };
  }
  function list(kind, filter = 'all') {
    const copy = wording[current.language];
    const language = kind === 'language';
    const gender = filter === 'female' ? '女' : filter === 'male' ? '男' : '';
    const items = language
      ? languagesFor(current).map(({ id, name }) => {
        const voiceId = current.voices[id];
        return { id, name, voiceId, detail: voicesFor(current).find(v => v.id === voiceId).name };
      })
      : options().filter(v => !gender || v.gender === gender)
        .map(({ id, name, gender, style }) => ({ id, name, detail: gender + '声 · ' + style }));
    selection = Object.freeze({ id: ++sequence, kind, filter, items: Object.freeze(items.map(Object.freeze)),
      current: language ? current.language : current.voices[current.language] });
    until = now() + 90000;
    return language ? copy.pickLanguage : items.length ? copy.pickVoice : copy.empty;
  }
  function sample(index) {
    const active = menu();
    const item = Number.isInteger(index) && active?.items[index - 1];
    if (!item) return null;
    const preferences = structuredClone(current);
    if (active.kind === 'language') {
      preferences.language = item.id;
      return { text: wording[item.id].languageSample, preferences };
    }
    preferences.voices[preferences.language] = item.id;
    return { text: wording[preferences.language].voiceSample(speakerName(item.name)), preferences };
  }
  function apply({ action, target }) {
    const copy = wording[current.language];
    let value = typeof target === 'string' ? target.trim() : '';
    if (action === 'languages') return list('language');
    if (action === 'voices') return list('voice', voiceFilter(value));
    if (action === 'cancel_choice') {
      dismiss();
      return copy.cancel;
    }
    // Numbers refer only to the visible menu. Explicit names and IDs can
    // still pick any voice supported by this language, even across filters.
    if ((action === 'language' || action === 'voice') && /^\d+$/.test(value)) {
      const active = menu();
      const item = active?.kind === action && active.items[Number(value) - 1];
      if (!item) return copy.invalid;
      value = item.id;
    }
    let next = { ...current };
    if (action === 'language') {
      const language = languageFor(current, value === 'previous' ? previous : value);
      if (!language) return list('language');
      next.language = language.id;
    } else if (action === 'voice') {
      const voice = options().find(v => matchesSpeaker(v.name, spokenName(value)) || v.id === value);
      if (!voice) return list('voice', voiceFilter(value, menu()?.filter));
      next.voices = { ...current.voices, [current.language]: voice.id };
    } else if (action === 'volume' || action === 'rate') {
      if (!/^\d+(\.\d+)?$/.test(value)) return copy.invalid;
      next[action] = Number(value);
      if (!isLivePreferences(next)) return copy.invalid;
      if (action === 'rate') next.rate = Number(next.rate.toFixed(2));
    } else throw Error('无效的语音设置操作');
    next = persist(next);
    replace(next);
    return action === 'language' ? wording[next.language].switched : copy[action];
  }
  return { get: () => current, context, matchesChoice, replace, apply, dismiss, menu, sample };
}
