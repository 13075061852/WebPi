import { isLivePreferences } from '../shared/live-voices.mjs';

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

export function voiceParameters(preferences) {
  if (!isLivePreferences(preferences)) throw Error('语音设置无效');
  const { tts, language, voices, rate, volume } = preferences;
  // Qwen's multilingual voices use zh-yue for Cantonese, not the ASR code yue.
  // Mandarin and English need no hint. Leave CosyVoice's native voices alone.
  const hint = tts === 'qwen' && ({ yue: 'zh-yue', ja: 'ja', ko: 'ko' })[language];
  return {
    ...synthesisSpec(tts).parameters, voice: voices[language], rate, volume,
    ...(hint ? { language_hints: [hint] } : {}),
  };
}
