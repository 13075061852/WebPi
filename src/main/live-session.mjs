import { createLiveTasks } from './live-tasks.mjs';
import { createLiveLookups } from './live-lookups.mjs';
import { createLivePicker } from './live-picker.mjs';
import { decideVoiceTurn, speakable } from './live-turn.mjs';
import { createLiveSpeech } from './live-speech.mjs';
import { createLiveStream } from './live-stream.mjs';
import { createLiveVad } from './live-vad.mjs';
import { createLiveInput } from './live-input.mjs';
import { createInterruptionFilter } from './live-interruption.mjs';
import { choiceActions, createVoiceChoices } from './live-choices.mjs';
import { taskNotice } from './live-task-language.mjs';
import { liveDefaults, synthesisModels, synthesisProvider } from '../shared/live-voices.mjs';

function sameModel(a, b) {
  return !!a && !!b && a.id === b.id && a.provider === b.provider;
}

// Independent lifetimes: microphone, foreground response, lookups, project run.
// Only an explicit model action may stop project work. Closing a call detaches
// its observers without aborting a run or replaying its pending instructions.
export function createLiveSession({ bridge, settings, createSocket, notify, revokeDesktop, modelDir = undefined,
  createSpeech = createLiveSpeech, createVad = createLiveVad, decide = decideVoiceTurn,
  idleMs = 300000, handshakeMs = 30000, turnDelayMs = 250, modelTimeoutMs = 45000, onsetGraceMs = 1200 }) {
  let active;

  function savePreferences(input) {
    const saved = settings.savePreferences(input);
    active?.updatePreferences(saved);
    return saved;
  }

  function stop(callId = undefined, reason = '') {
    const call = active;
    if (!call || (callId !== undefined && callId !== call.id)) return;
    active = undefined;
    clearTimeout(call.handshake);
    clearTimeout(call.idle);
    clearTimeout(call.resume);
    call.request?.abort();
    call.speaker?.abort();
    call.picker?.close();
    call.lookups?.close();
    call.speech?.close();
    call.microphone?.close();
    if (call.ready) notify({ type: 'closed', callId: call.id, error: reason });
    else call.reject(Error(reason || '通话已结束'));
  }
  function valid(call) {
    if (!call || active !== call) return false;
    if (bridge.session?.sessionId === call.sessionId) return true;
    stop(call.id, '切换对话，语音已结束');
    return false;
  }
  function observe(channel, payload) {
    const call = active;
    if (!call?.ready || !valid(call)) return;
    if (channel === 'pi:event' && payload?.sessionId === call.sessionId && payload.event) {
      call.tasks.observe(payload.event);
    }
  }
  function audio(callId, bytes, muted = false) {
    const call = active;
    if (!call?.ready || call.id !== callId || !valid(call)) return;
    if (!(bytes instanceof Uint8Array) || bytes.length !== 640 || typeof muted !== 'boolean') return;
    call.microphone.audio(bytes, muted);
  }
  function interrupt(callId) {
    const call = active;
    if (call?.ready && callId === call.id && valid(call)) call.microphone.onset();
  }
  function choose(input) {
    const call = active;
    if (!call?.ready || call.id !== input?.callId || !valid(call)) return false;
    return call.picker.choose(input, !!call.request);
  }

  function start({ callId, sessionId }) {
    bridge.assertCurrentSession(sessionId);
    if (active) throw Error('已有语音通话正在进行');
    if (!bridge.session?.model) throw Error('请先选择对话模型');
    const initialPreferences = settings.preferences?.() ?? liveDefaults;
    return new Promise((resolve, reject) => {
      const call = active = { id: callId, sessionId, ready: false, reject, tasks: null, lookups: null, picker: null, microphone: null,
        speech: null, request: null, speaker: null, idle: null, resume: null,
        handshake: null, interrupt: null, updatePreferences: null };
      const emit = (type, data = {}) => { if (active === call) notify({ type, callId, ...data }); };
      const fail = message => { if (call === active) stop(call.id, message); };
      const touch = () => {
        clearTimeout(call.idle);
        call.idle = setTimeout(() => fail('长时间未交谈，语音已断开'), idleMs);
      };
      const history = [], receipts = [];
      const interruption = createInterruptionFilter(onsetGraceMs);
      const choices = createVoiceChoices({
        preferences: initialPreferences,
        persist(value) {
          const preferences = settings.savePreferences(value);
          emit('preferences', { preferences });
          return preferences;
        },
      });
      call.updatePreferences = preferences => {
        if (!valid(call)) return;
        // A provider change requires a fresh connection and an explicit start
        // before any microphone audio is sent to the newly selected service.
        if ((preferences.asr ?? 'fun') !== (initialPreferences.asr ?? 'fun') ||
            (preferences.tts ?? 'cosy') !== (initialPreferences.tts ?? 'cosy')) {
          return stop(call.id, '语音服务已切换，请重新连接');
        }
        if ((preferences.network ?? 'smart') !== (initialPreferences.network ?? 'smart')) {
          return stop(call.id, '语音网络已切换，请重新连接');
        }
        const changedLanguage = preferences.language !== choices.get().language;
        choices.replace(preferences);
        call.picker.sync();
        emit('active-preferences', { preferences });
        if (call.speaker && (!preferences.volume || changedLanguage)) silence(!changedLanguage);
      };
      let input = '', speaking = false, provisional = false, playback = Promise.resolve(), resumeDecision, heardAtOnset;
      function remember(role, text) {
        history.push({ role, text: text.slice(0, 1600) });
        if (history.length > 16) history.shift();
      }

      // An abort also removes audio already buffered by the renderer. A late
      // chunk from a cancelled TTS connection must not enter the new queue.
      function silence(keepCaption = false) {
        call.speaker?.abort();
        call.speaker = null;
        interruption.clearAudio();
        playback = Promise.resolve();
        emit('clear', { keepCaption });
      }
      function audioSink(voice, signal, model = undefined, onFrame = undefined) {
        const record = interruption.playback(voice);
        return (bytes, sentence) => {
          if (signal.aborted || !valid(call)) return;
          if (model && !sameModel(model, bridge.session.model)) return silence();
          onFrame?.(bytes);
          record(bytes, sentence);
          emit('audio', { bytes });
        };
      }
      function say(text, stream = undefined, captionOnly = false) {
        if (!text || !valid(call)) return;
        const caption = text.trim().slice(0, 2000);
        remember('assistant', caption);
        emit('output', { text: caption });
        if (captionOnly) return;
        const preferences = choices.get();
        const voice = speakable(caption, preferences.language).slice(0, 500);
        if (!voice || !preferences.volume || (stream?.started && !call.speaker)) return;
        const owner = call.speaker ??= new AbortController();
        const { signal } = owner;
        // Queue spoken task results behind the final packet of this response.
        const complete = stream?.started ? stream.finish(voice) : playback.then(async () => {
          if (signal.aborted || !valid(call)) return;
          await call.speech.speak(voice, { signal, preferences, onAudio: audioSink(voice, signal) });
        });
        playback = complete.catch(() => {
          if (!signal.aborted && valid(call)) {
            emit('warning', { error: '语言输出失败，请检查 ' + synthesisModels[preferences.tts ?? 'cosy'] + ' 权限和网络' });
          }
        });
      }
      function flushReceipts() {
        if (speaking || input || call.request || call.picker?.playing() || !valid(call)) return;
        const language = choices.get().language;
        for (const receipt of receipts.splice(0)) {
          if (receipt.lookup) {
            if (receipt.lookup.take()) say(receipt.text, undefined, receipt.lookup.language !== language);
          } else say(receipt.language === language ? receipt.text : taskNotice(language));
        }
      }
      function report(text, lookup = undefined) {
        if (!valid(call)) return;
        receipts.push({ text, language: choices.get().language, lookup });
        flushReceipts();
      }
      const getLanguage = () => choices.get().language;
      call.tasks = createLiveTasks({ bridge, sessionId, revokeDesktop, getLanguage, report });
      call.lookups = createLiveLookups({ bridge, sessionId, getLanguage, report });
      call.picker = createLivePicker({
        choices, emit, silence, valid: () => valid(call), confirm: say, resume: flushReceipts,
        play(run) {
          silence();
          const owner = call.speaker = new AbortController();
          playback = run(owner.signal);
        },
        speak({ text, preferences }, signal, onFrame) {
          return call.speech.speak(text, { signal, preferences, onAudio: audioSink(text, signal, undefined, onFrame) });
        },
      });

      function waitForTurn(signal) {
        return new Promise(resolveTurn => {
          resumeDecision = () => resolveTurn(undefined);
          signal.addEventListener('abort', resumeDecision, { once: true });
        });
      }
      async function respond() {
        if (speaking || !input || call.request || !valid(call)) return;
        const text = input;
        const model = bridge.session.model;
        const thinkingLevel = bridge.session.thinkingLevel;
        const preferences = choices.get();
        const menuId = choices.menu()?.id;
        const voiceContext = { ...choices.context(), auditioning: menuId ? heardAtOnset : undefined };
        const status = { ...call.tasks.status(), lookups: call.lookups.status() };
        const request = call.request = new AbortController();
        const { signal } = request;
        let timeout, mergeTimer, committed = false, tool = false;
        const previous = history.slice();
        const current = () => call.request === request && !signal.aborted && valid(call);
        const stream = createLiveStream({
          language: preferences.language,
          caption: text => emit('output-partial', { text }),
          open(voice) {
            const prefs = choices.get();
            if (!prefs.volume || !call.speech.openStream) return;
            const owner = call.speaker ??= new AbortController();
            return call.speech.openStream({ signal: owner.signal, preferences: prefs,
              onAudio: audioSink(voice, owner.signal, model) });
          },
        });
        function publish() {
          if (committed && !speaking && !tool && current() && sameModel(model, bridge.session.model) &&
              preferences.language === choices.get().language) stream.publish();
        }
        function onTool() {
          if (tool || !current()) return;
          tool = true;
          if (stream.started) silence();
        }
        // Start inference immediately, but keep input mergeable and withhold
        // audio, captions and actions until the correction window has closed.
        function commit() {
          if (!current() || speaking || committed) return;
          committed = true;
          input = '';
          remember('user', text);
          publish();
        }
        const merge = new Promise(resolveMerge => {
          function ready() {
            if (current()) {
              commit();
              resumeDecision = () => committed ? publish() : commit();
            }
            resolveMerge(undefined);
          }
          if (turnDelayMs) {
            mergeTimer = setTimeout(ready, turnDelayMs);
            signal.addEventListener('abort', () => resolveMerge(undefined), { once: true });
          } else ready();
        });
        emit('thinking');
        try {
          if (preferences.volume) call.speech.warmup?.({ signal, preferences });
          const decision = await Promise.race([
            decide({ runtime: bridge.services?.modelRuntime || bridge.modelRuntime, model, text, status,
              preferences: voiceContext,
              mode: preferences.mode ?? liveDefaults.mode,
              onText(delta) {
                if (tool || !current()) return;
                stream.append(delta);
                publish();
              },
              onTool,
              thinkingLevel,
              availableLevels: bridge.session.getAvailableThinkingLevels?.(),
              isCurrent: () => current() && sameModel(model, bridge.session.model) &&
                thinkingLevel === bridge.session.thinkingLevel && preferences.language === choices.get().language &&
                preferences.mode === choices.get().mode,
              project: bridge.workspaceDisplayName?.(bridge.cwd, bridge.serverTargets?.get(sessionId)),
              messages: bridge.session.messages, history: previous, signal }),
            new Promise((_, rejectTurn) => {
              timeout = setTimeout(() => {
                rejectTurn(Error('timeout'));
                request.abort();
              }, modelTimeoutMs);
              signal.addEventListener('abort', () => rejectTurn(Error('cancelled')), { once: true });
            }),
          ]);
          clearTimeout(timeout);
          // Some providers only identify the tool on the final event.
          if (decision.action !== 'reply') onTool();
          await merge;
          // A local onset arrives before the ASR text. Do not submit an old
          // instruction during that gap, even if the model has already replied.
          if (speaking && !signal.aborted) await waitForTurn(signal);
          if (!current()) return;
          commit();
          if (!sameModel(model, bridge.session.model)) {
            if (stream.started) silence();
            return emit('warning', { error: '对话模型已切换，请核对后重发', text });
          }
          const isSetting = choiceActions.includes(decision.action);
          if (preferences.language !== choices.get().language || (isSetting && preferences !== choices.get())) {
            return emit('warning', { error: '语音设置已更改，请核对后重发', text });
          }
          let reply;
          if (isSetting) {
            if (menuId !== choices.menu()?.id) return emit('answered');
            try { reply = choices.apply(decision); }
            catch { return emit('warning', { error: '语音设置保存失败', text }); }
          } else {
            // A shortcut may have opened a new picker while this turn was in flight.
            if (menuId === choices.menu()?.id) {
              choices.dismiss();
              call.picker.sync();
            }
            if (decision.action === 'lookup' || decision.action === 'cancel_lookup') {
              reply = call.lookups.apply(decision, text, status.lookups);
            } else reply = await call.tasks.apply(decision, text, status);
          }
          if (speaking && !signal.aborted) await waitForTurn(signal);
          if (call.request !== request || signal.aborted || !valid(call)) return;
          emit('answered');
          if (decision.action === 'quiet') {
            for (const receipt of receipts.splice(0)) receipt.lookup?.take();
          }
          const menu = isSetting && choices.menu();
          if (!speaking) say(reply, decision.action === 'reply' ? stream : undefined, !!menu && menu.id !== menuId);
          if (isSetting) call.picker.sync();
        } catch (error) {
          if (call.request !== request || !valid(call)) return;
          if (stream.started) silence();
          if (!committed) input = '';
          emit('warning', { text, error: error?.message === 'timeout' ? '当前模型回复超时' : '当前模型未能处理，请检查模型和权限' });
        } finally {
          clearTimeout(timeout);
          clearTimeout(mergeTimer);
          if (call.request === request) {
            resumeDecision = undefined;
            call.request = null;
            flushReceipts();
          }
        }
      }

      function cancelResponse() {
        const request = call.request;
        call.request = null;
        resumeDecision = undefined;
        request?.abort();
      }
      function release() {
        clearTimeout(call.resume);
        interruption.reset();
        if (!speaking) return;
        speaking = provisional = false;
        resumeDecision?.();
        flushReceipts();
      }
      function armRelease() {
        clearTimeout(call.resume);
        call.resume = setTimeout(() => {
          // A slow wake may take longer than the normal onset grace. Wait
          // until ASR has received the buffered interruption before timing it.
          if (!call.speech.recovering && !interruption.awaitingFinal()) release();
        }, onsetGraceMs);
      }
      // Energy, VAD onset and sentence_begin are only hints. Let the audio
      // processor duck reversibly and hold uncommitted actions during the gap.
      call.interrupt = () => {
        if (!call.ready || !valid(call) || provisional) return;
        // Resolve “就这个” against the voice heard at speech onset, even if
        // autoplay advances to the next row before the transcript is final.
        if (!speaking) heardAtOnset = call.picker.heard();
        speaking = true;
        armRelease();
      };
      function sustainedSpeech() {
        if (!call.ready || !valid(call) || provisional) return;
        touch();
        call.interrupt();
        const candidate = interruption.sustained();
        if (candidate) partial(candidate);
      }
      function partial(text) {
        if (!call.ready || !valid(call) || !text?.trim()) return;
        if (!provisional) {
          call.interrupt();
          if (!interruption.partial(text)) return;
          if (call.speaker) silence();
        }
        touch();
        provisional = true;
        cancelResponse();
        clearTimeout(call.resume);
        emit('partial', { text });
      }
      function unconfirmed(text) {
        if (!call.ready || !valid(call)) return;
        if (!provisional) return release();
        interruption.reset();
        speaking = provisional = false;
        const draft = input ? input + '\n' + text : text;
        input = '';
        flushReceipts();
        emit('warning', { text: draft, error: '识别未确认，请核对后发送' });
      }
      function final(text) {
        if (!call.ready || !valid(call) || !text?.trim()) return;
        if (!interruption.final(text, choices.matchesChoice(text))) return release();
        if (!speaking) heardAtOnset = call.picker.heard();
        interruption.reset();
        touch();
        clearTimeout(call.resume);
        speaking = provisional = false;
        cancelResponse();
        silence();
        const phrase = text.trim();
        emit('input', { text: phrase });
        input = input ? input + '\n' + phrase : phrase;
        if (input.length > 8000) {
          emit('warning', { text: input, error: '这段语音较长，请核对后发送' });
          input = '';
          return;
        }
        void respond();
      }
      const local = initialPreferences.asr === 'sensevoice';
      const provider = synthesisProvider(initialPreferences);
      call.handshake = setTimeout(() => fail(local ? '本地识别加载超时' : '语音识别连接超时，请检查网络和业务空间'), handshakeMs);
      void (async () => {
        const credentials = local ? undefined : await settings.credentials('bailian');
        if (!valid(call)) return;
        const synthesisCredentials = provider === 'bailian' && credentials ? credentials : await settings.credentials(provider);
        if (!valid(call)) return;
        call.speech = createSpeech({ credentials, synthesisCredentials, createSocket, modelDir,
          preferences: initialPreferences, isPlaying: interruption.playing,
          onCaughtUp() { if (speaking && !provisional && valid(call)) armRelease(); },
          onPartial: partial, onFinal: final, onUnconfirmed: unconfirmed, onSpeechStart: call.interrupt, onError: fail });
        call.microphone = createLiveInput({ speech: call.speech, createVad,
          onSpeechStart: call.interrupt, onSpeechConfirmed: sustainedSpeech,
          onStandby: local => emit('standby', { local }) });
        await call.speech.start();
        if (!valid(call)) return;
        clearTimeout(call.handshake);
        call.ready = true;
        touch();
        resolve({ connected: true });
      })().catch(() => fail(local ? '无法启动语音，请检查本地模型及输出服务配置' : '无法启动语音，请检查识别与输出服务的密钥及权限'));
    });
  }
  return { start, stop, observe, audio, interrupt, choose, savePreferences };
}
