// All positions use the original mono 24 kHz PCM16 stream. A socket closing
// marks the end of synthesis, which may be many seconds ahead of playback.
const bytesPerSecond = 48000;

// Use whole Latin words and single CJK characters between available timing
// anchors. Punctuation lengthens the pause without creating a separate cue.
function units(text, rate) {
  const result = [];
  const pattern = /[\p{Script=Latin}\p{M}]+(?:['’][\p{Script=Latin}\p{M}]+)*|[\p{L}\p{N}]|[^\p{L}\p{N}]+/gu;
  for (const { 0: part, index } of text.matchAll(pattern)) {
    const until = index + part.length;
    if (!/[\p{L}\p{N}]/u.test(part)) {
      const last = result.at(-1);
      if (last) {
        last.until = until;
        if (/[。！？.!?\n]/u.test(part)) last.bytes += .22 * bytesPerSecond / rate;
        else if (/[，、：；,:;]/u.test(part)) last.bytes += .12 * bytesPerSecond / rate;
      }
      continue;
    }
    const seconds = /\p{Script=Latin}/u.test(part) ? .17 + Math.min(12, part.length) * .035 : .21;
    result.push({ until, bytes: seconds * bytesPerSecond / rate });
  }
  return result;
}

function position(job, elapsed) {
  let from = 0, start = 0, until = job.limit, end = job.end - job.start, complete = job.done;
  for (const sentence of job.sentences) {
    if (sentence.start <= elapsed) {
      from = sentence.from;
      start = sentence.start;
      until = job.done && sentence === job.sentences.at(-1) ? job.limit : sentence.until;
    } else {
      until = sentence.from;
      end = sentence.start;
      complete = true;
      break;
    }
  }
  // A timestamp can arrive after the first audio packet. Never undo words
  // already shown. Leave silence between two timed words intact.
  for (const mark of job.timings) {
    if (mark.until <= from) continue;
    if (mark.until > until) break;
    if (elapsed < mark.start) {
      // A number or abbreviation may have been normalized by the provider.
      // Interpolate the unmatched words only up to the next known timestamp.
      if (!(mark.from > from)) return from;
      until = mark.from;
      end = mark.start;
      complete = true;
      break;
    }
    from = mark.until;
    start = mark.end;
    if (elapsed < start) return from;
  }
  if (from >= until || elapsed < start) return from;
  const segment = job.units.filter(u => u.until > from && u.until <= until);
  const expected = segment.reduce((sum, u) => sum + u.bytes, 0);
  const duration = complete ? end - start : Math.max(expected, end - start);
  let progress = (elapsed - start) * expected / Math.max(1, duration);
  for (const unit of segment) {
    if (progress < 0) break;
    from = unit.until;
    progress -= unit.bytes;
  }
  return from;
}

export function createCaptionPlayback(show) {
  const jobs = new Map();
  let queued = 0, played = 0;

  function update() {
    for (const [id, job] of jobs) {
      if (job.done && (job.start === undefined || played >= job.end)) {
        jobs.delete(id);
        show('output', job.text);
        continue;
      }
      if (job.start === undefined || played <= job.start) break;
      const until = position(job, played - job.start);
      if (until > job.shown) {
        job.shown = until;
        show('output-partial', job.spoken.slice(0, until));
      }
      break;
    }
  }

  /** @param {LiveEvent} event */
  function accept(event) {
    const id = event.speechId;
    let job = jobs.get(id);
    if (event.type === 'output' || event.type === 'output-partial') {
      if (!event.spokenText || !id) {
        if (id && event.type === 'output' && !job && jobs.size) {
          // A caption-only receipt must not overwrite a reply still playing.
          jobs.set(id, { text: event.text, final: true, done: true });
          return;
        }
        jobs.delete(id);
        show(event.type, event.text);
        return;
      }
      if (!job) {
        job = { shown: 0, limit: 0, sentences: [], timings: [], done: false };
        jobs.set(id, job);
      }
      job.text = event.text;
      job.final = event.type === 'output';
      job.spoken = event.spokenText;
      job.units = units(job.spoken, event.rate || 1);
    } else if (event.type === 'audio') {
      const offset = queued;
      queued += event.bytes.byteLength; // Includes menu samples without a caption.
      if (!job) return;
      job.start ??= offset;
      job.end = queued;
      job.limit = event.spokenLength ?? job.spoken.length;
      if (event.sentenceEnd) {
        const from = event.sentenceStart ?? job.sentences.at(-1)?.until ?? 0;
        job.sentences.push({ start: offset - job.start, from, until: event.sentenceEnd });
      }
      return;
    } else if (event.type === 'alignment' && job) {
      job.timings.push(...event.timings);
    } else if (event.type === 'answered' && job && !job.final) {
      // A tool-only or quiet action can supersede a provisional text delta
      // before it reaches the first stable phrase.
      jobs.delete(id);
    } else if (event.type === 'audio-end' || event.type === 'warning') {
      if (job) job.done = true;
      else if (event.type === 'warning') {
        for (const [key, pending] of jobs) if (!pending.final) jobs.delete(key);
      }
    }
    update();
  }

  function playback(bytes) {
    if (bytes <= played) return;
    played = bytes;
    if (jobs.size) update();
  }
  function clear(keepCaption) {
    if (keepCaption) {
      for (const job of jobs.values()) show(job.final ? 'output' : 'output-partial', job.text);
    }
    jobs.clear();
    queued = played = 0;
  }
  return { accept, playback, clear, pending: () => jobs.size > 0 };
}
