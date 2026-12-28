// The microphone clock never stops, even during playback. Only cloud uploads
// need a wake gate. A wake hint is not evidence for cancelling a reply.
const HISTORY = 32; // 640 ms, including the VAD worker's 320 ms backlog.
const TAIL = 50; // 1 s, comfortably beyond the 450 ms server endpoint.
const silence = new Uint8Array(640);

function level(bytes) {
  const pcm = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let energy = 0;
  for (let i = 0; i < 640; i += 2) energy += pcm.getInt16(i, true) ** 2;
  return Math.sqrt(energy / 320) / 32768;
}

export function createLiveInput({ speech, createVad, onSpeechStart, onSpeechConfirmed, onStandby, localRecognition = false }) {
  const history = [];
  let tail = 0, noise = .001, above = 0, sinceScore = Infinity;
  let local = false, muted = false, closed = false, detector;

  function standby(value) {
    if (local === value || closed) return;
    local = value;
    if (value) speech.standby();
    onStandby(value);
  }
  function wake() {
    if (muted || closed || localRecognition) return;
    tail = TAIL;
    standby(false);
    // Trim only bit-exact leading silence, keeping 120 ms of context before
    // the first nonzero sample. Never trim breathing or soft consonants.
    let start = 0;
    while (start < history.length && history[start].every(byte => byte === 0)) start++;
    for (let i = Math.max(0, start - 6); i < history.length; i++) speech.audio(history[i]);
    history.length = 0;
  }
  function onset() {
    if (muted || closed) return;
    wake();
    onSpeechStart();
  }
  function fallback() {
    sinceScore = Infinity;
    if (history.some(frame => frame.some(byte => byte !== 0))) wake();
  }
  try {
    detector = createVad({
      onProbability(value) {
        sinceScore = 0;
        // Be more sensitive to soft/short speech than the interruption filter.
        if (value >= .12) wake();
      },
      onSpeechStart: onset,
      onSpeechConfirmed() { if (!muted && !closed) onSpeechConfirmed(); },
      onGap: fallback,
      onError() {
        detector?.close();
        detector = undefined;
        fallback();
      },
    });
  } catch { fallback(); }

  function audio(bytes, isMuted = false) {
    if (closed) return;
    muted = isMuted;
    if (localRecognition) {
      // SenseVoice does its own continuous detection. A low score or a pause
      // in the interruption detector must never cut its input or replay PCM.
      if (!muted) {
        tail = TAIL;
        speech.audio(bytes);
      } else if (tail) {
        speech.audio(silence);
        if (!--tail) speech.standby();
      }
      detector?.audio(muted ? silence : bytes);
      return;
    }
    if (muted) {
      history.length = above = 0;
      bytes = silence;
    } else {
      const rms = level(bytes);
      // An independent fast path covers quiet onsets, including short "停".
      // Adapt to a steady fan. If Silero is loading, stalled or unavailable,
      // pass all nonzero audio through rather than rejecting a soft word.
      above = rms > Math.max(.002, noise * 2.4) ? above + 1 : 0;
      noise += (rms - noise) * (rms < noise ? .12 : .04);
      // A late partial can arrive after the tail ran out. Flush the local
      // history before the current frame, just as for a new onset.
      if ((rms > 0 && sinceScore > 16) || above >= 2 || (local && speech.pending)) wake();
    }
    sinceScore++;
    if (tail || (!muted && speech.pending)) {
      standby(false);
      if (tail) tail--;
      speech.audio(bytes);
    } else {
      standby(true);
      if (!muted) {
        if (history.length === HISTORY) history.shift();
        history.push(new Uint8Array(bytes));
      }
    }
    detector?.audio(bytes);
  }
  function close() {
    closed = true;
    history.length = 0;
    detector?.close();
  }
  return { audio, onset, close };
}
