import { createLiveMedia } from './live-media.mjs';
import { createCaptionPlayback } from './live-caption-playback.mjs';
import { createLiveChoiceDialog } from './live-choice-dialog.mjs';
import { showLiveAvatar } from './live-avatar.mjs';
import { languagesFor, voicesFor, liveReady } from '../../../shared/live-voices.mjs';

const states = { connecting: '正在连接', listening: '正在聆听', speaking: '正在说话', waiting: '等待回复', muted: '已静音' };

// A mirrored history of real 20 ms audio blocks. Keep the newest peak at
// the center so narrowing the panel only clips older samples at the edges.
function createWave(root, wave) {
  const bars = Array.from({ length: 35 }, () => root.createElement('i'));
  wave.replaceChildren(...bars);
  const center = (bars.length - 1) / 2;
  const peaks = new Float32Array(center + 1);
  const taper = peaks.map((_, i) => 1 - (i / peaks.length) ** 1.4);
  const rest = [11, 7, 4, 8, 6, 4, 5, 7, 4];
  let next = 0, peak = 0;
  function draw() {
    for (let i = 0; i <= center; i++) {
      const base = rest[i] ?? 3;
      const height = Math.round(base + (32 - base) * taper[i] * Math.sqrt(peaks[i])) + 'px';
      if (bars[center + i].style.height === height) continue;
      bars[center + i].style.height = height;
      if (i) bars[center - i].style.height = height;
    }
  }
  return {
    clear() {
      peak = next = 0;
      peaks.fill(0);
      draw();
    },
    sample(value, now) {
      peak = Math.max(peak, value);
      if (now < next) return;
      next = now + 40;
      peaks.copyWithin(1, 0);
      peaks[0] = Math.min(1, peak);
      peak = 0;
      draw();
    },
  };
}

// One call is owned by one conversation. Never touch the textarea, the user's
// unsent draft, or the chat stop button when ending a voice connection.
export function initLiveCall({ getSessionId, configure, showError, api = window.halo,
  root = document, makeMedia = createLiveMedia }) {
  const byId = id => root.getElementById(id);
  const button = byId('btnLive'), panel = byId('livePanel');
  const mute = /** @type {HTMLButtonElement} */ (byId('liveMute'));
  const captions = byId('liveCaptions'), log = byId('liveTranscript');
  const toDraft = byId('liveToDraft');
  const status = byId('liveStatus'), duration = byId('liveDuration');
  const wave = createWave(root, byId('liveWave'));
  const profile = byId('liveProfile'), expand = byId('liveExpand');
  const avatar = byId('liveAvatar');
  const voicePick = /** @type {HTMLButtonElement} */ (byId('liveVoicePick'));
  const languagePick = /** @type {HTMLButtonElement} */ (byId('liveLanguagePick'));
  let active, choices, previewing = false, expanded = false;

  function label(element, text) {
    element.title = text;
    element.setAttribute('aria-label', text);
  }
  function showProfile(preferences) {
    const language = preferences && languagesFor(preferences).find(item => item.id === preferences.language);
    const voice = language && voicesFor(preferences).find(item => item.id === preferences.voices?.[language.id]);
    showLiveAvatar(avatar, voice?.id);
    profile.hidden = !voice || !language;
    if (profile.hidden) return;
    byId('liveVoiceName').textContent = voice.name;
    byId('liveLanguageName').textContent = language.name;
    label(voicePick, '选择音色，当前为' + voice.name);
    label(languagePick, '选择语言，当前为' + language.name);
  }
  async function openPicker(kind) {
    const call = active;
    if (!call?.connected) return;
    const result = await api.liveChoice({ callId: call.id, action: 'open', kind }).catch(() => null);
    if (active !== call) return;
    if (!result?.ok || !result.data) showError(result?.error || '暂时无法打开选择窗口');
  }
  function captionControls() {
    expand.hidden = log.hidden || !log.childElementCount;
    expand.setAttribute('aria-expanded', String(expanded));
    log.toggleAttribute('data-expanded', expanded);
    label(expand, expanded ? '收起字幕' : '展开字幕');
    captions.setAttribute('aria-expanded', String(!log.hidden));
    label(captions, log.hidden ? '显示字幕' : '隐藏字幕');
  }
  function draftControl(call) {
    const pending = call?.review.length ?? 0;
    const count = pending + (call?.unanswered ? 1 : 0);
    toDraft.hidden = !count;
    toDraft.toggleAttribute('data-review', !!pending);
    toDraft.textContent = !pending ? '转为草稿' :
      count === 1 ? '待核对 · 转为草稿' : `待核对 ${count} 条 · 转为草稿`;
  }
  function connection(connected) {
    voicePick.disabled = languagePick.disabled = mute.disabled = !connected;
    if (!connected) {
      panel.setAttribute('data-state', 'connecting');
      status.textContent = states.connecting;
      wave.clear();
    }
  }

  function toggle(isOpen) {
    label(button, isOpen ? '结束通话' : '实时语音');
    button.setAttribute('aria-expanded', String(isOpen));
    panel.hidden = !isOpen;
    log.replaceChildren();
    expanded = false;
    captionControls();
    profile.hidden = true;
    showLiveAvatar(avatar, null);
    draftControl(active);
    status.removeAttribute('data-warning');
    status.title = '';
    duration.textContent = '';
    mute.setAttribute('aria-pressed', 'false');
    label(mute, '麦克风静音');
    connection(false);
  }
  function end(call, message = '') {
    if (!call || active !== call) return;
    if (call.started) api.liveCaptions(call.id, []);
    active = null;
    clearInterval(call.timer);
    choices?.reset();
    call.media?.close();
    toggle(false);
    if (call.started) void api.liveStop(call.id).catch(() => {});
    if (message) showError(message);
  }
  function render(call) {
    if (call !== active || !call.connected) return;
    const now = performance.now();
    const seconds = Math.floor((now - call.since) / 1000);
    const pad = n => String(n).padStart(2, '0');
    const elapsed = pad(Math.floor(seconds / 60)) + ':' + pad(seconds % 60);
    if (duration.textContent !== elapsed) duration.textContent = elapsed;
    const state = call.warning ? 'warning' : !call.muted && call.inputUntil > now ? 'listening' :
      call.outputUntil > now ? 'speaking' : call.muted ? 'muted' : call.waiting ? 'waiting' : 'listening';
    if (call.state !== state) {
      call.state = state;
      panel.setAttribute('data-state', state);
    }
    const text = call.warning || (state === 'waiting' && (call.outputPartial || call.cues.pending()) ? '正在回复' :
      state === 'listening' && call.localListening ? '本地聆听' : states[state]);
    if (status.textContent !== text) status.textContent = text;
  }

  function levels(call, input, output) {
    if (active !== call || !call.connected) return;
    const now = performance.now();
    if (input > .09 && !call.muted) call.inputUntil = now + 220;
    if (output > .035) {
      call.outputUntil = now + 320;
      call.waiting = false;
    }
    wave.sample(Math.max(call.muted ? 0 : input, output), now);
    render(call);
  }

  const atBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 12;
  function mirror(call) {
    if (!call?.started || call !== active) return;
    /** @type {Parameters<MediaApi['liveCaptions']>[1]} */
    const rows = [];
    if (!log.hidden) {
      for (let i = Math.max(0, log.childElementCount - 2); i < log.childElementCount; i++) {
        const row = log.children[i];
        const text = row.lastChild.textContent.slice(-2000);
        const speaker = row.getAttribute('data-speaker');
        if (text.trim() && (speaker === 'user' || speaker === 'assistant')) rows.push({ speaker, text });
      }
    }
    api.liveCaptions(call.id, rows);
  }
  function transcript(call, type, text) {
    const follow = !log.hidden && atBottom();
    // ASR and reply snapshots can overlap. Each side updates its own row
    // until the final text arrives, even when the other side spoke last.
    const input = type === 'partial' || type === 'input';
    let row = input ? call.partial : call.outputPartial;
    if (!row || row.parentNode !== log) {
      row = root.createElement('div');
      row.setAttribute('data-speaker', input ? 'user' : 'assistant');
      const name = root.createElement('span');
      name.className = 'live-speaker';
      name.textContent = input ? '我' : '星环';
      const words = root.createElement('span');
      words.className = 'live-words';
      row.append(name, words);
      log.append(row);
      if (log.childElementCount === 1) captionControls();
      if (log.childElementCount > 80) log.firstElementChild.remove();
    }
    row.lastChild.textContent = text;
    row.toggleAttribute('data-streaming', type === 'partial' || type === 'output-partial');
    if (input) call.partial = type === 'partial' ? row : null;
    else call.outputPartial = type === 'output-partial' ? row : null;
    if (follow && !log.hidden) log.scrollTop = log.scrollHeight;
    if (!log.hidden) mirror(call);
  }

  api.onLiveEvent(event => {
    const call = active;
    if (!call || event.callId !== call.id) return;
    if (event.type === 'standby') {
      call.localListening = event.local === true;
      return render(call);
    }
    if (event.type === 'preferences' || event.type === 'active-preferences') return showProfile(event.preferences);
    if (event.type === 'closed') return end(call, event.error);
    if (event.type === 'choice' || event.type === 'choice-play') {
      choices ??= createLiveChoiceDialog(root, api);
      return choices.update(event);
    }
    if (event.type === 'warning' || event.type === 'answered') call.cues.accept(event);
    if (event.type === 'input' || (event.type === 'warning' && !event.speechId) || (event.type === 'clear' && !event.keepCaption)) {
      call.outputPartial?.removeAttribute('data-streaming');
      call.outputPartial = null;
    }
    if (event.type === 'clear') {
      call.cues.clear(event.keepCaption);
      call.media.clear();
      call.outputUntil = 0;
      wave.clear();
      render(call);
      return;
    }
    if (event.type === 'audio') {
      call.cues.accept(event);
      call.media.play(event.bytes);
      return;
    }
    if (event.type === 'alignment' || event.type === 'audio-end') {
      call.cues.accept(event);
      if (!call.cues.pending()) call.waiting = false;
      return;
    }
    if (event.type !== 'output-partial') call.waiting = event.type === 'input' || event.type === 'thinking';
    const review = event.type === 'warning' && event.reason === 'unconfirmed' && !!event.text;
    if (event.type === 'warning' && event.text) {
      if (review) {
        // A failed transcription belongs to its caption. Keep the microphone
        // status live and preserve all unsent turns, even when captions are off.
        if (call.partial?.parentNode !== log) transcript(call, 'partial', event.text);
        call.partial.setAttribute('data-review', '');
        call.partial.firstElementChild.textContent = '待核对';
        if (event.error) call.partial.setAttribute('title', event.error);
        call.review.push(event.text);
      } else call.unanswered = event.text;
      call.partial?.removeAttribute('data-streaming');
      call.partial = null;
      draftControl(call);
    } else if (call.unanswered && (event.type === 'input' || event.type === 'partial')) {
      call.unanswered = '';
      draftControl(call);
    }
    call.warning = event.type === 'warning' && !review ? event.error : '';
    status.toggleAttribute('data-warning', !!call.warning);
    status.title = call.warning || '';
    if (event.type === 'partial' || event.type === 'input') transcript(call, event.type, event.text);
    if (event.type === 'output-partial' || event.type === 'output') {
      call.cues.accept(event);
      if (call.cues.pending()) call.waiting = true;
    }
    render(call);
  });

  async function start() {
    const sessionId = getSessionId();
    if (!sessionId) return showError('请等待对话就绪');
    const call = active = { id: crypto.randomUUID(), sessionId, state: 'connecting', muted: false, localListening: false,
      inputUntil: 0, outputUntil: 0, waiting: false, warning: '', unanswered: '', review: [], partial: null, outputPartial: null,
      started: false, connected: false, media: null, since: performance.now(), timer: null,
      cues: createCaptionPlayback((type, text) => transcript(call, type, text)) };
    toggle(true);
    try {
      const settings = await api.liveSettings();
      if (call !== active) return;
      if (!settings.ok) return end(call, settings.error);
      if (!liveReady(settings.data)) {
        end(call);
        configure();
        return;
      }
      showProfile(settings.data.preferences);
      call.media = makeMedia({
        localRecognition: settings.data.preferences.asr === 'sensevoice',
        onSpeechStart() {
          if (active !== call || !call.connected || call.muted || previewing) return;
          api.liveInterrupt(call.id);
        },
        onAudio(bytes) {
          if (active === call && call.connected) api.liveAudio(call.id, bytes, call.muted || previewing);
        },
        onLevel: (input, output) => levels(call, input, output),
        onPlayback(bytes) {
          if (active !== call) return;
          if (call.cues.pending()) call.waiting = false;
          call.cues.playback(bytes);
        },
        onError: message => end(call, message),
        onState(state) {
          if (active !== call) return;
          call.connected = state === 'connected';
          connection(call.connected);
          if (!call.connected) {
            call.state = 'connecting';
            return;
          }
          call.timer ??= setInterval(() => render(call), 250);
          render(call);
        },
      });
      await call.media.prepare();
      if (active !== call) return;
      if (getSessionId() !== sessionId) return end(call);
      call.started = true;
      const result = await api.liveStart({ callId: call.id, sessionId });
      if (active !== call) return;
      if (!result.ok) return end(call, result.error || '语音连接失败');
      if (getSessionId() !== sessionId) return end(call);
      call.since = performance.now();
      if (previewing) call.media.mute(true);
      call.media.start();
    } catch (error) {
      end(call, error?.message || '语音连接失败');
    }
  }

  button.addEventListener('click', () => active ? end(active) : void start());
  voicePick.addEventListener('click', () => void openPicker('voice'));
  languagePick.addEventListener('click', () => void openPicker('language'));
  toDraft.addEventListener('click', () => {
    if (!active || active.sessionId !== getSessionId() || (!active.review.length && !active.unanswered)) return;
    const input = /** @type {HTMLTextAreaElement} */ (byId('input'));
    const end = input.value.length;
    const separator = end && !input.value.endsWith('\n') ? '\n' : '';
    const draft = [...active.review, active.unanswered].filter(Boolean).join('\n');
    input.setRangeText(separator + draft, end, end, 'end');
    if (active.review.length) {
      for (const row of log.children) {
        if (!row.hasAttribute('data-review')) continue;
        row.removeAttribute('data-review');
        row.firstElementChild.textContent = '草稿';
        row.removeAttribute('title');
      }
      active.review.length = 0;
    }
    active.unanswered = '';
    draftControl(active);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
  });
  mute.addEventListener('click', () => {
    if (!active?.connected) return;
    active.muted = !active.muted;
    active.media.mute(active.muted || previewing);
    mute.setAttribute('aria-pressed', String(active.muted));
    label(mute, active.muted ? '取消麦克风静音' : '麦克风静音');
    if (active.muted) wave.clear();
    render(active);
  });
  expand.addEventListener('click', () => {
    const follow = atBottom();
    expanded = !expanded;
    captionControls();
    if (follow) log.scrollTop = log.scrollHeight;
  });
  captions.addEventListener('click', () => {
    log.hidden = !log.hidden;
    captionControls();
    if (!log.hidden) log.scrollTop = log.scrollHeight;
    mirror(active);
  });
  root.addEventListener('projectstatechange', () => {
    if (active && active.sessionId !== getSessionId()) end(active);
  });
  root.defaultView.addEventListener('pagehide', () => end(active));
  // Never recognize the preview as an incoming voice command. Preserve the
  // user's own mute selection, including changes made while previewing.
  return {
    preview(value) {
      previewing = value;
      if (active?.connected) active.media.mute(previewing || active.muted);
    },
  };
}
