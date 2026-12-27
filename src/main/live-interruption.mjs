const normalized = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

// Treat isolated short fragments as provisional noise, not as a command.
// Confirmed speech can still be a single syllable, in any language.
function substantial(text) {
  const tokens = text.match(/[\p{Script=Latin}\d]+|[\p{L}\p{N}]/gu);
  return !!tokens && (tokens.length >= 2 || tokens[0].length >= 5);
}

export function createInterruptionFilter(graceMs, now = () => performance.now()) {
  const clips = [];
  let candidate = '', brief = false, confirmedUntil = 0, audioUntil = 0;

  // CosyVoice can finish long before the speakers drain the 24 kHz PCM.
  // Compare recognition only against the audio currently due to be heard.
  function playback(text) {
    let clip, previous;
    return (bytes, sentence = undefined) => {
      audioUntil = Math.max(now(), audioUntil);
      if (!clip || previous !== sentence) {
        previous = sentence;
        clip = { start: audioUntil, words: '', end: 0 };
        clips.push(clip);
        if (clips.length > 12) clips.shift();
      }
      // A streaming synthesis job acquires new sentences while audio plays.
      const phrase = sentence?.text || (typeof text === 'function' ? text() : text);
      if (clip.text !== phrase) {
        clip.text = phrase;
        clip.words = normalized(phrase);
      }
      audioUntil += bytes.byteLength / 48;
      clip.end = audioUntil;
    };
  }
  function clearAudio() {
    audioUntil = 0;
    clips.length = 0;
  }
  function echo(words) {
    if (words.length < 2) return false;
    const time = now();
    return clips.some(clip => clip.start <= time && time < clip.end + 850 && clip.words.includes(words));
  }
  function partial(text) {
    const words = normalized(text);
    const feedback = echo(words);
    brief = !!words && !feedback && !substantial(text);
    if (!words || brief || feedback) {
      candidate = '';
      return false;
    }
    const previous = normalized(candidate);
    const progressing = !!previous && words.startsWith(previous) && words.length > previous.length;
    candidate = text;
    // During playback require both sustained local speech and useful text.
    // A developing transcript also works if VAD is slow or unavailable.
    return !clips.length || now() >= audioUntil + 400 || now() < confirmedUntil || progressing;
  }
  function sustained() {
    confirmedUntil = now() + graceMs;
    return candidate;
  }
  function reset() {
    candidate = '';
    brief = false;
    confirmedUntil = 0;
  }
  // Local speech plus a short provisional word can be "停". Let ASR's
  // bounded final/retire path resolve it before releasing a pending action.
  const awaitingFinal = () => brief && confirmedUntil > 0;
  function final(text, menuChoice = false) {
    const words = normalized(text);
    // A user may repeat an option while the menu itself is still playing.
    return !!words && ((menuChoice && now() < confirmedUntil) || !echo(words));
  }
  return { playback, clearAudio, reset, partial, sustained, final, awaitingFinal, playing: () => now() < audioUntil };
}
