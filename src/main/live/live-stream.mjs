import { speakable } from './live-turn.mjs';

// A delta can stop in the middle of a word, a decimal, a link or a credential.
// Only hand off stable phrases, keeping the tail for the next delta or finish.
function phraseEnd(text) {
  let end = 0;
  for (const match of text.matchAll(/[。！？!?；;\n]|\.(?=\s)|(?<![\d.])\.$|[，,、]/gu)) {
    const next = match.index + 1;
    if (/[，,、]/.test(match[0]) && next - end < 24) continue;
    end = next;
  }
  return end;
}

// A partial Markdown link can still lose its brackets and URL. Keep the
// whole link out of synthesis until its label is stable.
function stablePrefix(text) {
  const start = text.lastIndexOf('[');
  if (start < 0) return text;
  const tail = text.slice(start);
  if (/^\[[^\]]*(?:\](?:\([^)]*)?)?$/.test(tail)) {
    return text.slice(0, text[start - 1] === '!' ? start - 1 : start);
  }
  return text;
}

// A single foreground turn owns at most one synthesis job. The foreground
// model can finish well before its final audio packet arrives.
export function createLiveStream({ language, caption, open }) {
  let text = '', sent = '', lastCaption = '', nextCaption = 0;
  let stream, failed = false, boundary = false;

  function speak(voice, final) {
    if (failed || !voice.startsWith(sent)) return;
    const tail = voice.slice(sent.length, 500);
    const chunk = final ? tail : tail.slice(0, phraseEnd(tail));
    if (!chunk.trim()) return;
    try {
      stream ??= open(() => sent);
      if (!stream) return;
      sent += chunk;
      stream.write(chunk);
    } catch { failed = true; }
  }

  function publish() {
    const now = performance.now();
    if (!text || (now < nextCaption && !boundary)) return;
    boundary = false;
    const clean = speakable(text, language);
    if (!clean || clean === lastCaption) return;
    lastCaption = clean;
    nextCaption = now + 45;
    caption(clean);
    if (sent.length < 500) {
      const stable = stablePrefix(text);
      speak(stable === text ? clean : speakable(stable, language), false);
    }
  }

  function append(delta) {
    if (text.length >= 2000) return;
    text += delta.slice(0, 2000 - text.length);
    boundary ||= /[。！？!?.；;\n，,、]/.test(delta);
  }

  function finish(voice) {
    if (!stream && !failed) return;
    speak(voice, true);
    if (failed) return Promise.reject(Error('语言输出失败'));
    return stream.finish();
  }

  return { append, publish, finish, get started() { return !!stream || failed; } };
}
