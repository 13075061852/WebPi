// Preview text stays in this catalog so a renderer cannot submit arbitrary
// synthesis requests. Model endpoints and credentials stay in the main process.
export const liveLanguages = [
  { id: 'zh', name: '普通话', sample: '你好，我是星环。今天想一起做点什么？' },
  { id: 'en', name: '英语', sample: 'Hi, this is Halo. What would you like to work on today?' },
  { id: 'yue', name: '粤语', sample: '你好，我係星環。今日想一齊做啲咩呀？' },
  { id: 'ja', name: '日语', sample: 'こんにちは、ハローです。今日は何をしましょうか？' },
  { id: 'ko', name: '韩语', sample: '안녕하세요, 헤일로입니다. 오늘은 무엇을 같이 해 볼까요?' },
];

/**
 * @param {string} id
 * @param {string} name
 * @param {'女'|'男'} gender
 * @param {string} style
 * @param {string[]} [languages]
 */
function voice(id, name, gender, style, languages = ['zh', 'en']) {
  return { id, name, gender, style, languages };
}
export const liveVoices = [
  voice('longxiaochun_v3', '龙小淳', '女', '知性明快'),
  voice('longanling_v3', '龙安灵', '女', '轻快灵动'),
  voice('longyingjing_v3', '龙应静', '女', '冷静干练'),
  voice('longanya_v3', '龙安雅', '女', '优雅沉静'),
  voice('longwan_v3', '龙婉', '女', '轻柔细腻'),
  voice('longanrou_v3', '龙安柔', '女', '温柔亲切'),
  voice('longhua_v3', '龙华', '女', '活泼甜美'),
  voice('longtian_v3', '龙天', '男', '理性磁性'),
  voice('longanzhi_v3', '龙安智', '男', '成熟睿智'),
  voice('longsanshu_v3', '龙三叔', '男', '沉稳厚实'),
  voice('longcheng_v3', '龙橙', '男', '清爽青年'),
  voice('longze_v3', '龙泽', '男', '温暖阳光'),
  voice('loongabby_v3', 'Abby', '女', '美式英语', ['en']),
  voice('loongdavid_v3', 'David', '男', '美式英语', ['en']),
  voice('loongemily_v3', 'Emily', '女', '英式英语', ['en']),
  voice('loongeric_v3', 'Eric', '男', '英式英语', ['en']),
  voice('longjiayi_v3', '龙嘉怡', '女', '知性粤语', ['yue']),
  voice('longjiaxin_v3', '龙嘉欣', '女', '优雅粤语', ['yue']),
  voice('longanyue_v3', '龙安粤', '男', '活泼粤语', ['yue']),
  voice('loongtomoka_v3', 'Tomoka', '女', '成熟日语', ['ja']),
  voice('loongriko_v3', 'Riko', '女', '元气日语', ['ja']),
  voice('loongkyong_v3', 'Kyong', '女', '韩语', ['ko']),
];

/** @typedef {'fun'|'qwen'|'paraformer'|'sensevoice'} Recognition */
/** @typedef {'cosy'|'qwen'|'minimax'|'doubao'|'doubao3'} Synthesis */
/** @typedef {{mode: 'fast'|'smart'|'deep', language: string, voices: Record<string, string>, rate: number, volume: number,
 *   model?: {provider: string, id: string},
 *   network?: keyof typeof liveNetworks, asr?: Recognition, tts?: Synthesis, localLanguage?: 'zh'|'auto',
 *   voiceSets?: Partial<Record<Synthesis, Record<string, string>>>}} LivePreferences */

export const liveNetworks = { smart: '智能分流', direct: '强制直连', global: '跟随全局' };
export const recognitionModels = {
  fun: 'Fun-ASR Realtime', qwen: 'Qwen-Audio 3.1 Flash', paraformer: 'Paraformer Realtime V2', sensevoice: 'SenseVoice 本地',
};
export const synthesisModels = {
  cosy: 'CosyVoice V3 Flash', qwen: 'Qwen-Audio 3.1 Flash', minimax: 'MiniMax Speech 2.8 Turbo',
  doubao3: '豆包语音 3.0', doubao: '豆包语音 2.0',
};
/** @type {Record<string, {name:string, asr:Recognition, tts:Synthesis}>} */
export const livePresets = {
  balanced: { name: '日常均衡', asr: 'fun', tts: 'cosy' },
  smart: { name: '智能增强', asr: 'qwen', tts: 'qwen' },
  natural: { name: '拟人助理', asr: 'qwen', tts: 'minimax' },
  expressive3: { name: '情感交流 · 3.0', asr: 'fun', tts: 'doubao3' },
  expressive: { name: '情感交流 · 2.0', asr: 'fun', tts: 'doubao' },
  economy: { name: '经济节能', asr: 'sensevoice', tts: 'cosy' },
};
const languages = liveLanguages.map(l => l.id);
const catalogs = {
  cosy: liveVoices,
  qwen: [
    voice('longanhuan_v3.1', '龙安欢', '女', '明快自然', languages),
    voice('longanlingxin_v3.1', '龙安灵心', '女', '温暖亲切', languages),
    voice('longanfengyue_v3.1', '龙安风悦', '女', '清亮活泼', languages),
    voice('xunanchuan_v3.1', '许南川', '男', '沉稳从容', languages),
  ],
  minimax: [
    voice('Chinese (Mandarin)_Warm_Bestie', '温暖闺蜜', '女', '亲切自然', ['zh']),
    voice('Chinese (Mandarin)_Gentleman', '温润男声', '男', '温和沉稳', ['zh']),
    voice('English_Trustworthy_Man', 'Trustworthy Man', '男', '可靠英语', ['en']),
    voice('Cantonese_GentleLady', '温柔女声', '女', '柔和粤语', ['yue']),
    voice('Japanese_CalmLady', 'Calm Lady', '女', '沉静日语', ['ja']),
    voice('Korean_SoothingLady', 'Soothing Lady', '女', '舒缓韩语', ['ko']),
  ],
  doubao: [
    voice('zh_female_vv_uranus_bigtts', 'Vivi 2.0', '女', '活泼自然', languages),
    voice('zh_female_xiaohe_uranus_bigtts', '小何 2.0', '女', '亲和日常', languages),
    voice('zh_male_m191_uranus_bigtts', '云舟 2.0', '男', '沉稳清晰', languages),
    voice('zh_male_taocheng_uranus_bigtts', '小天 2.0', '男', '阳光青年', languages),
  ],
  // V3 requires its own voice IDs in the URL. These presets support cross-language synthesis.
  doubao3: [
    voice('multi_female_tuanzi_v3_uranus_bigtts', '团子 3.0', '女', '温润舒缓', languages),
    voice('multi_female_zhixingnv_v3_uranus_bigtts', '知性女声 3.0', '女', '知性自然', languages),
    voice('multi_female_wenrouxiaoya_v3_uranus_bigtts', '温柔小雅 3.0', '女', '轻柔亲切', languages),
    voice('multi_female_huoliyingxiao_nv_v3_uranus_bigtts', '活力小满 3.0', '女', '活力明快', languages),
    voice('multi_male_taocheng_v3_uranus_bigtts', '小天 3.0', '男', '阳光青年', languages),
    voice('multi_male_m191_v3_uranus_bigtts', '云舟 3.0', '男', '沉稳清晰', languages),
    voice('multi_male_youyoujunzi_v3_uranus_bigtts', '悠悠君子 3.0', '男', '温文儒雅', languages),
    voice('multi_male_shenyeboke_v3_uranus_bigtts', '深夜播客 3.0', '男', '低沉叙述', languages),
    voice('multi_female_cantonesefemalevoicedb_4_v3_uranus_bigtts', '粤语小洁 3.0', '女', '香港粤语', languages),
    voice('multi_male_cantonesemalevoicedb_3_v3_uranus_bigtts', '粤语小滨 3.0', '男', '香港粤语', languages),
    voice('multi_female_sarah_v3_uranus_bigtts', 'Sarah 3.0', '女', '美式英语', languages),
    voice('multi_male_jamie_v3_uranus_bigtts', 'Jamie 3.0', '男', '美式英语', languages),
  ],
};
export const allLiveVoices = Object.values(catalogs).flat();

/** @param {Pick<LivePreferences, 'tts'>} preferences */
export function voicesFor(preferences) { return catalogs[preferences.tts ?? 'cosy']; }

/** @param {Pick<LivePreferences, 'tts'>} preferences */
export function languagesFor(preferences) {
  return liveLanguages.filter(l => voicesFor(preferences).some(v => v.languages.includes(l.id)));
}

/** @param {Pick<LivePreferences, 'language'|'localLanguage'>} preferences @returns {'zh'|'auto'} */
export function localRecognitionLanguage(preferences) {
  return preferences.localLanguage ?? (preferences.language === 'zh' ? 'zh' : 'auto');
}

/** @param {Pick<LivePreferences, 'tts'>} preferences */
export function synthesisProvider(preferences) {
  if (preferences.tts === 'doubao3') return 'doubao';
  return preferences.tts === 'minimax' || preferences.tts === 'doubao' ? preferences.tts : 'bailian';
}

/** @typedef {{configured:boolean, senseVoiceReady?:boolean, providers?: Partial<Record<'minimax'|'doubao', {hasKey:boolean}>>, preferences?:LivePreferences}} VoiceStatus */
/** @param {VoiceStatus} settings @param {LivePreferences} [prefs] */
export function synthesisReady(settings, prefs = settings.preferences ?? liveDefaults) {
  const provider = synthesisProvider(prefs);
  return provider === 'bailian' ? settings.configured : !!settings.providers?.[provider]?.hasKey;
}

/** @param {VoiceStatus} settings */
export function liveReady(settings) {
  const local = settings.preferences?.asr === 'sensevoice';
  return (local ? !!settings.senseVoiceReady : settings.configured) && synthesisReady(settings);
}

/** @type {Readonly<LivePreferences>} */
export const liveDefaults = Object.freeze({
  mode: 'smart', language: 'zh', rate: 1, volume: 50,
  voices: Object.freeze({ zh: 'longxiaochun_v3', en: 'loongabby_v3', yue: 'longjiayi_v3',
    ja: 'loongtomoka_v3', ko: 'loongkyong_v3' }),
});

// Only inactive catalogs are remembered. The active map remains compatible
// with voice commands and the original per-language v1 preference format.
/** @param {LivePreferences} prefs @param {Synthesis} tts @returns {LivePreferences} */
export function switchSynthesis(prefs, tts) {
  const previous = prefs.tts ?? 'cosy';
  if (previous === tts) return prefs;
  const voiceSets = { ...prefs.voiceSets, [previous]: prefs.voices };
  const voices = voiceSets[tts] ?? Object.fromEntries(languages.map(id =>
    [id, catalogs[tts].find(item => item.languages.includes(id))?.id ?? '']));
  if (tts === 'doubao3' && !voiceSets[tts]) {
    voices.en = 'multi_female_sarah_v3_uranus_bigtts';
    voices.yue = 'multi_female_cantonesefemalevoicedb_4_v3_uranus_bigtts';
  }
  delete voiceSets[tts];
  return { ...prefs, tts, voiceSets, voices: { ...voices }, language: voices[prefs.language] ? prefs.language : 'zh' };
}

/** @param {unknown} value @param {string[]} keys */
function exact(value, keys) {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

/** @param {any} values @param {Synthesis} tts */
function validVoices(values, tts) {
  return exact(values, languages) && languages.every(id =>
    catalogs[tts].some(v => v.id === values[id] && v.languages.includes(id)));
}

/** @param {any} value @returns {value is LivePreferences} */
export function isLivePreferences(value) {
  const optional = ['model', 'network', 'asr', 'tts', 'voiceSets', 'localLanguage'].filter(key => value && Object.hasOwn(value, key));
  if (!exact(value, ['mode', 'language', 'voices', 'rate', 'volume', ...optional])) return false;
  if (optional.includes('model') && (!exact(value.model, ['provider', 'id']) ||
      ![value.model.provider, value.model.id].every(key => typeof key === 'string' && key.length > 0 &&
        key.length <= 512 && key === key.trim() && !/\p{Cc}/u.test(key)))) return false;
  if (optional.includes('network') && (typeof value.network !== 'string' || !Object.hasOwn(liveNetworks, value.network))) return false;
  if (optional.includes('asr') && (typeof value.asr !== 'string' || !Object.hasOwn(recognitionModels, value.asr))) return false;
  if (optional.includes('localLanguage') && !['zh', 'auto'].includes(value.localLanguage)) return false;
  if (optional.includes('tts') && (typeof value.tts !== 'string' || !Object.hasOwn(catalogs, value.tts))) return false;
  const tts = value.tts ?? 'cosy';
  const sets = value.voiceSets;
  if (optional.includes('voiceSets') && (!sets || typeof sets !== 'object' || Array.isArray(sets) ||
      !Object.keys(sets).every(key => Object.hasOwn(catalogs, key) && key !== tts &&
        validVoices(sets[key], /** @type {Synthesis} */ (key))))) return false;
  return validVoices(value.voices, tts) &&
    ['fast', 'smart', 'deep'].includes(value.mode) &&
    liveLanguages.some(l => l.id === value.language) &&
    Number.isFinite(value.rate) && value.rate >= .5 && value.rate <= 2 &&
    Number.isInteger(value.volume) && value.volume >= 0 && value.volume <= 100;
}
