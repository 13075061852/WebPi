// A shared PCM engine for the audio worklet and the file:// compatibility path.
// Both run at 48 kHz. A 20 ms block is 960 device, 320 input or 480 reply samples.
const noiseFloor = 10 ** (-58 / 20);
const onsetPeak = 10 ** (-48 / 20);
export const maxPlaybackBytes = 24_000 * 2 * 120; // Two minutes of mono PCM16LE.

export function createLiveProcessor(emit, localRecognition = false) {
  // CosyVoice can synthesize many seconds ahead of the playhead. Store the
  // original PCM bytes and copy each packet at most twice, even on wraparound.
  const ring = new Uint8Array(maxPlaybackBytes);
  const pcm = new DataView(ring.buffer);
  let head = 0, queued = 0, bufferDelay = 0, second = false;
  let playbackEpoch = 0, written = 0, skipped = 0;
  const pendingSkips = [];
  let frame = new DataView(new ArrayBuffer(640)), offset = 0, sum = 0, count = 0;
  let inputEnergy = 0, outputEnergy = 0, muted = false, voiceFrames = 0, duck = false, gain = 1;
  let inputPeak = 0, quietFrames = 0;
  let speaking = false, pauseFrames = 0, recentOutput = 0, crossings = 0, previous = 0;
  let lastPeak = 0, lastCrossings = 0, toneFrames = 0;

  function mute(value) {
    muted = value;
    quietFrames = 0;
    if (muted) {
      // Discard any unsubmitted speech in the current block without interrupting the clock.
      new Uint8Array(frame.buffer).fill(0);
      sum = inputEnergy = inputPeak = voiceFrames = 0;
      duck = speaking = false;
      lastPeak = lastCrossings = toneFrames = 0;
      pauseFrames = crossings = previous = 0;
    }
  }

  function clear() {
    // Do not reset the microphone clock or the current utterance.
    head = queued = bufferDelay = outputEnergy = 0;
    playbackEpoch++;
    written = skipped = pendingSkips.length = 0;
    second = duck = false;
    gain = 1;
  }

  function skipSilence(size) {
    // Subtitle positions refer to the original stream. Overflowing silence
    // belongs after the audio already in the ring, even if more PCM arrives.
    if (!queued) {
      skipped += size;
      return;
    }
    const last = pendingSkips.at(-1);
    if (last?.after === written) last.size += size;
    else pendingSkips.push({ after: written, size });
  }

  function play(bytes) {
    const size = bytes.byteLength;
    if (size % 2) return false;
    // Preserve pauses within speech. Idle silence cannot delay the first word,
    // and overflowing silence can never evict samples waiting to be heard.
    if ((!queued || queued + size > ring.length) && bytes.every(b => b === 0)) {
      skipSilence(size);
      return true;
    }
    if (queued + size > ring.length) return false;
    if (!queued) bufferDelay = 48 * 40;
    const tail = (head + queued) % ring.length;
    const first = Math.min(size, ring.length - tail);
    ring.set(bytes.subarray(0, first), tail);
    if (first < size) ring.set(bytes.subarray(first));
    queued += size;
    written += size;
    return true;
  }

  function detectStart(input, output) {
    // AEC handles the acoustic path. Keep a short residual echo margin.
    recentOutput = Math.max(output, recentOutput * .85);
    const threshold = Math.max(.022, Math.min(.09, recentOutput * .15));
    // Clicks have a large peak-to-RMS ratio. A steady tone keeps the same
    // peak and zero-crossing rate, unlike most speech over successive frames.
    const stable = crossings > 0 && Math.abs(crossings - lastCrossings) <= 1 &&
      Math.abs(inputPeak - lastPeak) <= inputPeak * .03;
    toneFrames = stable ? toneFrames + 1 : 0;
    lastCrossings = crossings;
    lastPeak = inputPeak;
    const voiced = !muted && input >= threshold && crossings < 115 && inputPeak < input * 4 && toneFrames < 3;
    voiceFrames = voiced ? voiceFrames + 1 : 0;
    // A local hint may be wrong. Keep playing every sample, reduce gain for
    // at most 300 ms, and release as soon as the voice candidate disappears.
    duck = voiceFrames >= 2 && voiceFrames <= 16;
    if (speaking) {
      pauseFrames = voiced ? 0 : pauseFrames + 1;
      if (pauseFrames >= 24) speaking = false;
      return false;
    }
    if (voiceFrames < 4) return false;
    speaking = true;
    pauseFrames = 0;
    return true;
  }

  function process(input, output) {
    for (let i = 0; i < output.length; i++) {
      // Only the reply can reach the speakers. Keep capturing during model speech.
      let sample = 0;
      if (bufferDelay) bufferDelay--;
      else if (queued) {
        sample = pcm.getInt16(head, true) / 32768;
        if (second) {
          head = (head + 2) % ring.length;
          queued -= 2;
          if (queued) sample = (sample + pcm.getInt16(head, true) / 32768) * .5;
        }
        second = !second;
      }
      gain += ((duck ? .45 : 1) - gain) * .003;
      output[i] = sample * gain;
      outputEnergy += output[i] * output[i];

      // Average each triplet across render-quantum boundaries. Silence is sent too.
      if (!muted && input) sum += input[i];
      if (++count !== 3) continue;
      const value = Math.min(1, Math.max(-1, sum / 3));
      sum = count = 0;
      inputEnergy += value * value;
      inputPeak = Math.max(inputPeak, Math.abs(value));
      if ((value < 0) !== (previous < 0)) crossings++;
      previous = value;
      frame.setInt16(offset, Math.round(value * (value < 0 ? 32768 : 32767)), true);
      offset += 2;
      if (offset !== 640) continue;

      let rms = Math.sqrt(inputEnergy / 320);
      const bytes = new Uint8Array(frame.buffer);
      // Only gate cloud uploads. The local detector needs the original
      // samples, including sustained speech below the upload noise floor.
      quietFrames = !localRecognition && rms < noiseFloor && inputPeak < onsetPeak ? quietFrames + 1 : 0;
      if (quietFrames >= 13) { // 260 ms at 20 ms per frame
        bytes.fill(0);
        rms = 0;
      }
      // Only an explicit clear from the main process can discard playback.
      const speaker = Math.sqrt(outputEnergy / 960);
      const speechStart = detectStart(rms, speaker);
      frame = new DataView(new ArrayBuffer(640));
      offset = inputEnergy = inputPeak = outputEnergy = crossings = 0;
      // A sample leaves the queue only after both 48 kHz output samples.
      // The jitter buffer and underruns never advance this 24 kHz clock.
      const consumed = written - queued;
      while (pendingSkips.length && pendingSkips[0].after <= consumed) skipped += pendingSkips.shift().size;
      emit({ bytes, input: Math.min(1, rms * 5), output: Math.min(1, speaker * 5), speechStart,
        playbackEpoch, playedBytes: consumed + skipped });
    }
  }
  return { process, play, skipSilence, mute, clear };
}

// The renderer also imports this module for the fallback. Only the worklet has this API.
if (typeof globalThis.registerProcessor === 'function') {
  class LiveProcessor extends globalThis.AudioWorkletProcessor {
    constructor(options) {
      super();
      this.engine = createLiveProcessor(data => this.port.postMessage(data, [data.bytes.buffer]),
        options?.processorOptions?.localRecognition);
      this.port.onmessage = ({ data }) => {
        if (data.type === 'play' && !this.engine.play(data.bytes)) {
          this.port.postMessage({ overflow: true });
        }
        if (data.type === 'skip') this.engine.skipSilence(data.size);
        if (data.type === 'clear') this.engine.clear();
        if (data.type === 'mute') this.engine.mute(data.value);
        if (data.type === 'start') this.active = true;
      };
    }
    process(inputs, outputs) {
      if (this.active) this.engine.process(inputs[0]?.[0], outputs[0][0]);
      return true;
    }
  }
  globalThis.registerProcessor('halo-live-pcm', LiveProcessor);
}
