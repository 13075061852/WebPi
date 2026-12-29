// Character positions refer to the text we sent, never to text supplied by
// the TTS server. Only numeric offsets go back across the renderer boundary.
const letters = /[\p{L}\p{N}]/u;
function searchable(text) {
  let key = '', offset = 0;
  const ends = [];
  for (const char of text) {
    offset += char.length;
    if (letters.test(char)) {
      key += char.normalize('NFKC').toLowerCase();
    }
    // Attach punctuation and spaces to the preceding word.
    ends[key.length] = offset;
  }
  return { key, ends };
}

export function createCaptionTiming(voice, send) {
  let source, index, previous, sentenceCursor = 0, wordCursor = 0, lastStart = 0;
  function current() {
    const text = typeof voice === 'function' ? voice() : voice;
    if (source !== text) {
      source = text;
      index = searchable(text);
    }
    return index;
  }
  function match(text, cursor) {
    if (typeof text !== 'string' || !text || text.length > 2000) return;
    const { key, ends } = current();
    const needle = searchable(text).key;
    if (!needle) return;
    const start = key.indexOf(needle, cursor);
    if (start < 0) return;
    const next = start + needle.length;
    if (ends[next]) return { next, from: ends[start] ?? 0, until: ends[next] };
  }
  function packet(sentence) {
    current();
    const spokenLength = source.length;
    if (sentence && previous !== sentence) {
      previous = sentence;
      const hit = match(sentence.text, sentenceCursor);
      if (hit) {
        sentenceCursor = hit.next;
        return { spokenLength, sentenceStart: hit.from, sentenceEnd: hit.until };
      }
    }
    return { spokenLength };
  }
  function alignment(words) {
    if (!Array.isArray(words) || words.length > 2000) return;
    const timings = [];
    for (const item of words) {
      if (!item) continue;
      const { word, startTime, endTime } = item;
      if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || startTime < lastStart ||
          endTime < startTime || endTime > 600) continue;
      const hit = match(word, wordCursor);
      if (!hit) continue;
      wordCursor = hit.next;
      lastStart = startTime;
      timings.push({ from: hit.from, until: hit.until, start: Math.round(startTime * 48000), end: Math.round(endTime * 48000) });
    }
    if (timings.length) send(timings);
  }
  return { packet, alignment };
}
