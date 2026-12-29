import { isLivePreferences } from '../../shared/live-voices.mjs';

// These models share DashScope's duplex run-task protocol. Qwen3 Realtime
// uses different events and base64 audio, and is not an alias for Qwen-Audio.
const recognizers = {
  fun: 'fun-asr-realtime',
  paraformer: 'paraformer-realtime-v2',
  qwen: 'qwen-audio-3.1-asr-flash-streaming',
};
const synthesizers = {
  cosy: 'cosyvoice-v3-flash',
  qwen: 'qwen-audio-3.1-tts-flash',
};

export function recognitionSpec(asr = 'fun') {
  if (typeof asr !== 'string' || !Object.hasOwn(recognizers, asr)) throw Error('不支持的百炼语音识别模型');
  // Auto-detect the speaker's language independently of the reply language.
  // Paraformer's silence threshold only applies when semantic endpointing is off.
  return {
    task_group: 'audio', task: 'asr', function: 'recognition', model: recognizers[asr],
    parameters: {
      format: 'pcm', sample_rate: 16000, heartbeat: true, max_sentence_silence: 450,
      ...(asr === 'paraformer' ? { semantic_punctuation_enabled: false } : {}),
      ...(asr === 'qwen' ? { keep_dialect: true } : {}),
    },
  };
}

export function synthesisSpec(tts = 'cosy') {
  if (typeof tts !== 'string' || !Object.hasOwn(synthesizers, tts)) throw Error('不支持的百炼语言输出模型');
  return {
    task_group: 'audio', task: 'tts', function: 'SpeechSynthesizer', model: synthesizers[tts],
    parameters: { text_type: 'PlainText', format: 'pcm', sample_rate: 24000 },
  };
}

// The two Bailian voice catalogs list timestamp support per voice. In
// particular, CosyVoice's dedicated English, Japanese and Korean voices
// cannot request it, even though they share a model with the Chinese voices.
const timedVoices = new Set([
  'longxiaochun_v3', 'longanling_v3', 'longyingjing_v3', 'longanya_v3', 'longwan_v3', 'longanrou_v3',
  'longhua_v3', 'longtian_v3', 'longanzhi_v3', 'longsanshu_v3', 'longcheng_v3', 'longze_v3',
  'longjiayi_v3', 'longjiaxin_v3', 'longanyue_v3',
  'longanhuan_v3.1', 'longanlingxin_v3.1', 'longanfengyue_v3.1', 'xunanchuan_v3.1',
]);

export function voiceParameters(preferences, timed = false) {
  if (!isLivePreferences(preferences)) throw Error('语音设置无效');
  const { tts, language, voices, rate, volume } = preferences;
  // Qwen's multilingual voices use zh-yue for Cantonese, not the ASR code yue.
  // Mandarin and English need no hint. Leave CosyVoice's native voices alone.
  const hint = tts === 'qwen' && ({ yue: 'zh-yue', ja: 'ja', ko: 'ko' })[language];
  return {
    ...synthesisSpec(tts).parameters, voice: voices[language], rate, volume,
    ...(hint ? { language_hints: [hint] } : {}),
    ...(timed && timedVoices.has(voices[language]) ? { word_timestamp_enabled: true } : {}),
  };
}

// Both duplex APIs can repeat part or all of the current sentence on
// sentence-begin, sentence-synthesis and sentence-end. Only publish new
// words, in seconds from the beginning of the 24 kHz mono PCM16 stream.
export function createBailianAlignment(onAlignment) {
  let index = -1, baseMs = 0, offsetMs, lastPosition = -1, lastStart = -1;
  return (output, pcmBytes) => {
    const { index: next, words } = output?.sentence ?? {};
    if (Number.isInteger(next) && next < index) return;
    if (Number.isInteger(next) ? next > index : output?.type === 'sentence-begin') {
      if (Number.isInteger(next)) index = next;
      baseMs = pcmBytes / 48;
      offsetMs = undefined;
      lastPosition = lastStart = -1;
    }
    if (!Array.isArray(words)) return;
    const added = [];
    for (const item of words) {
      const { text, begin_index: position, begin_time: start, end_time: end } = item ?? {};
      if (typeof text !== 'string' || !text || !Number.isSafeInteger(start) || start < 0 ||
          !Number.isSafeInteger(end) || end <= start || start < lastStart) continue;
      if (Number.isSafeInteger(position) ? position <= lastPosition : start === lastStart) continue;
      // Some responses restart timestamps at each sentence. Avoid adding
      // the PCM offset twice when the service already supplies task time.
      offsetMs ??= start < Math.floor(baseMs) ? baseMs : 0;
      if (Number.isSafeInteger(position)) lastPosition = position;
      lastStart = start;
      added.push({ word: text, startTime: (offsetMs + start) / 1000, endTime: (offsetMs + end) / 1000 });
    }
    if (added.length) onAlignment(added);
  };
}
