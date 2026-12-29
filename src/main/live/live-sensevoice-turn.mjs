// PCM16 at 16 kHz, 20 ms per microphone frame. Keep the original pre-roll
// independently of the level used for speech detection.
const frameSize = 320;
const lead = 64 * frameSize;
const samplesPerMs = 16;
export const localVadOptions = {
  threshold: .3, minSpeechDuration: .1, minSilenceDuration: .45, maxSpeechDuration: 18, windowSize: 512,
};
const key = text => text.normalize('NFKC').toLowerCase().trim().replace(/[。.!?，,、\s]+$/u, '');
const han = text => /\p{Script=Han}/u.test(text);
const otherScript = text => /[\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text);
// In particular, “别删除…” can become “也删除…” as more audio arrives.
// A lost prohibition must not turn into an instruction, even on a later retry.
const prohibition = text => /^(?:请|先|你|千万|暂时|现在|麻烦|帮我)*(?:别(?!的|人|处|名)|勿)|不要|不用|不必|不许|禁止|无需|(?:别|不)(?:删除|执行|运行|发送|提交|保存|覆盖)|\b(?:do not|don['’]t|never)\b/iu.test(text);

function transcript(result) {
  if (result.lang === '<|nospeech|>') return { text: '', rejected: 'no-speech' };
  if (result.event && result.event !== '<|Speech|>') return { text: '', rejected: 'non-speech' };
  const text = result.text.replace(/<\|[^|>]*\|>/gu, '').trim();
  return { text: /[\p{L}\p{N}]/u.test(text) ? text : '', rejected: '' };
}

// Compare frame powers, not absolute volume. A quiet microphone can still
// deliver a clean signal. Ignore isolated peaks and the loudest tail frames.
function powerContrast(samples) {
  const levels = [];
  for (let i = 0; i < samples.length; i += frameSize) {
    let power = 0;
    for (let j = i; j < i + frameSize; j++) power += samples[j] * samples[j];
    if (power || levels.length) levels.push(power / frameSize);
  }
  levels.sort((a, b) => a - b);
  const floor = levels[Math.floor(levels.length * .12)];
  return floor > .001 ** 2 ? levels[Math.floor(levels.length * .95)] / floor : Infinity;
}

// An early stretch of stationary broadband noise can move the model's
// feature windows. Stop at the first change in level or sample correlation.
// Always keep 120 ms before that change and 320 ms before Silero's onset.
function backgroundLength(samples, onset) {
  const limit = onset - 16 * frameSize;
  if (limit <= 0) return 0;
  let floor = 0, i = 0;
  for (; i < limit + 6 * frameSize; i += frameSize) {
    let power = 0, difference = 0;
    for (let j = i; j < i + frameSize; j++) {
      power += samples[j] ** 2;
      difference += (samples[j] - (samples[j - 1] ?? 0)) ** 2;
    }
    if (!i) floor = power;
    if (floor < .001 ** 2 * frameSize || power < .7 * floor || power > 1.35 * floor ||
        Math.abs(difference / (2 * power) - 1) > .2) break;
  }
  return Math.max(0, i - 6 * frameSize);
}

// Retry only complete utterances. Neither the live caption nor a model's
// language tag is a confidence score. Never manufacture a command by joining
// two hypotheses or by falling back to an earlier prefix.
export function resolveUtterance({ samples, voiceEnd, snapshots, language, weak, decode }) {
  let attempts = 0;
  function read(end) {
    attempts++;
    return transcript(decode(samples.subarray(0, end), language));
  }
  const negative = snapshots.some(snapshot => prohibition(snapshot.text));
  function decision(text, reason) {
    if (text && negative && !prohibition(text)) return { text: '', reason: 'negation', attempts };
    return { text, reason, attempts };
  }
  const primary = read(samples.length);
  if (primary.rejected) return decision('', primary.rejected);
  const first = key(primary.text);
  const last = key(snapshots.at(-1)?.text ?? '');
  if (first && first === last) return decision(primary.text, 'full');
  if (!first && !last) return decision('', 'empty');
  const stable = !!last && key(snapshots.at(-2)?.text ?? '') === last;
  const complete = snapshots.at(-1)?.end >= voiceEnd;
  // A changed quantity in an otherwise identical, complete command is not
  // a wording change. Wait for review instead of acting on the new number.
  if (first && complete && first.replace(/\d+/g, '#') === last.replace(/\d+/g, '#')) {
    return decision('', 'quantity');
  }
  const switched = language === 'zh' && han(last) && !otherScript(last) && (!han(first) || otherScript(first));
  // A growing caption often revises a word or drops a filler. Only a
  // substantial loss, a language flip or an unsafe change can veto a full
  // reading. In particular, an intermediate caption is not a second vote.
  const collapsed = last.length > 1 && (first.length * 2 <= last.length ||
    (last.endsWith(first) && last.length - first.length >= 2));
  const conflict = switched || collapsed;
  const short = Math.max(first.length, last.length) <= 6;
  if (first && !conflict && !weak && (!short || (!stable && !complete))) return decision(primary.text, 'full');

  // The detector's endpoint excludes its ~450 ms silence. Keep a margin for
  // trailing consonants. On a forced flush there may be no safe trim at all.
  const trim = voiceEnd + 120 * samplesPerMs;
  if (samples.length - trim < 160 * samplesPerMs || samples.length > 8 * 16000) {
    return decision(first && !conflict ? primary.text : '', first ? 'unverified' : 'empty');
  }
  const check = read(weak ? samples.length - 100 * samplesPerMs : voiceEnd + 240 * samplesPerMs);
  if (check.rejected) return decision('', check.rejected);
  const second = key(check.text);
  if (second && second === first && !conflict) return decision(primary.text, 'verified');

  // A late snapshot can break a tie only when it covers the end of speech.
  if (second && second === last && complete && !conflict && first && !weak) {
    return decision(check.text, 'tail-verified');
  }
  const review = read(trim);
  if (review.rejected) return decision('', review.rejected);
  const third = key(review.text);
  if (first && first === third && !conflict) return decision(primary.text, 'verified');
  if (second && second === third && last && (!first || !weak || !conflict || stable) &&
      (second === last || (!first && second.startsWith(last)))) {
    return decision(review.text, 'recovered');
  }
  return decision('', first ? 'conflict' : 'empty');
}

export function createLocalTranscriber({ detector, decode, send }) {
  const frame = new Float32Array(frameSize);
  const history = new Float32Array(26 * 16000);
  const snapshots = [];
  let size = 0, elapsed = 0, next = 0, onset = 0, active = false, language = 'auto', endpoint;
  let peak = 0, silent = 0;

  function finish() {
    if (!active) return;
    const end = endpoint?.end ?? size;
    const start = performance.now();
    // Keep the full lead for short commands and when the louder frames
    // have less than twice the RMS of the background.
    const offset = endpoint?.contrast >= 4 && snapshots.length > 1 ? backgroundLength(history, onset) : 0;
    const result = resolveUtterance({ samples: history.subarray(offset, end), voiceEnd: (endpoint?.voiceEnd ?? end) - offset,
      weak: endpoint?.contrast < 10, snapshots: snapshots.map(s => ({ ...s, end: s.end - offset })), language, decode });
    send({ type: result.text ? 'final' : 'unconfirmed', text: result.text || snapshots.at(-1)?.text || '',
      reason: result.reason, attempts: result.attempts, audioMs: end / samplesPerMs,
      decodeMs: Math.round(performance.now() - start) });
    // Any extra frames heard while checking a pause belong to the next turn.
    history.copyWithin(0, end, size);
    size -= end;
    // A loud speaker finishing one sentence must not suppress a quiet
    // follow-up. Preserve the audio of a new onset, not the previous gain.
    peak = silent = 0;
    active = false;
    snapshots.length = 0;
    endpoint = undefined;
  }

  function standby() {
    if (active) finish();
    detector.reset();
    elapsed = size = peak = silent = 0;
  }

  function audio(bytes, playing, preference) {
    // A long digital silence outside a turn needs no inference. Re-anchor
    // Silero's windows to the next onset, regardless of how long we waited.
    if (!bytes.some(Boolean)) {
      if (!elapsed) return;
      // Provide a bounded endpoint even if a detector remains latched after
      // speech. One second exceeds both endpoint silence and continuation.
      if (++silent >= (active ? 50 : 12)) return standby();
    } else silent = 0;
    const pcm = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // Fast attack and slow release keep soft voices audible to Silero. Cap
    // the boost and leave normal levels alone. Never clip a sudden loud word.
    // Once speech starts, never turn up the microphone during the trailing
    // pause. Boosting the noise floor there can glue two sentences together.
    if (!active) peak *= .965;
    for (let i = 0; i < frame.length; i++) {
      frame[i] = pcm.getInt16(2 * i, true) / 32768;
      peak = Math.max(peak, Math.abs(frame[i]));
    }
    if (!active && size >= lead) {
      history.copyWithin(0, size - lead + frameSize, size);
      size = lead - frameSize;
    }
    history.set(frame, size);
    size += frameSize;
    elapsed += frameSize;
    if (peak > 0 && peak < .03) {
      const gain = Math.min(24, .06 / peak - 1);
      for (let i = 0; i < frame.length; i++) frame[i] *= gain;
    }
    detector.acceptWaveform(frame);
    if (!detector.isEmpty()) {
      const segment = detector.front(false);
      detector.pop();
      if (active) {
        const last = segment.start + segment.samples.length - (elapsed - size);
        const voiceEnd = last > 0 && last < size ? last : size;
        const contrast = powerContrast(history.subarray(0, size));
        // Preserve a natural pause in low-contrast speech. Do not add delay
        // to clear short commands or extend the detector's maximum duration.
        const hold = contrast < 10 && size < 18 * 16000 ? 14 * frameSize : 0;
        endpoint = { voiceEnd, end: size, until: size + hold, contrast };
      }
    } else if (detector.isDetected()) {
      endpoint = undefined;
      if (!active) {
        active = true;
        onset = size;
        language = preference;
        send({ type: 'start' });
        next = size + (playing ? 10 : 18) * frameSize;
      }
    }
    if (!active) return;
    if (size === history.length) return standby();
    if (endpoint) {
      if (size >= endpoint.until) finish();
      return;
    }
    if (size < next) return;
    next = size + Math.max(11200, size / 4);
    const { text } = transcript(decode(history.subarray(0, size), language));
    if (!text) return;
    const changed = snapshots.at(-1)?.text !== text;
    snapshots.push({ text, end: size });
    // The utterance and snapshot cadence bound this list. Retain early
    // prohibitions until the endpoint even if subsequent captions lose them.
    if (changed) send({ type: 'partial', text });
  }

  return { audio, standby };
}
