function waitForAudio(until, signal) {
  return new Promise(resolve => {
    const timer = setTimeout(finish, Math.max(0, until - performance.now()) + 150);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve(undefined);
    }
    signal.addEventListener('abort', finish, { once: true });
  });
}

// A menu is scoped to a single call. Its samples are local catalog entries,
// never user-supplied synthesis text or a temporary write to saved settings.
export function createLivePicker({ choices, emit, speak, silence, play, confirm, resume, valid }) {
  let menu, expires, playing, lastHeard, autoplay;
  function state(index, error = '') {
    if (menu) emit('choice-play', { menuId: menu.id, index, error });
  }
  function pause() {
    if (playing) silence();
  }
  function close() {
    clearTimeout(expires);
    pause();
    menu = lastHeard = undefined;
  }
  function audition(index, sequence) {
    if (!choices.get().volume) {
      state(0, '请先调高音量');
      return;
    }
    const owner = menu;
    play(async signal => {
      if (signal.aborted || choices.menu()?.id !== owner.id) return;
      playing = signal;
      const stop = (error = '') => {
        if (playing !== signal) return;
        playing = undefined;
        state(0, error);
        queueMicrotask(resume);
      };
      const abort = () => stop();
      signal.addEventListener('abort', abort, { once: true });
      try {
        const last = sequence ? owner.items.length : index;
        for (let i = index; i <= last; i++) {
          if (signal.aborted || !valid() || choices.menu()?.id !== owner.id) break;
          const sample = choices.sample(i);
          if (!sample) break;
          state(i);
          // Synthesis can finish far ahead of audible playback. Advance the
          // highlight only when the preceding 24 kHz mono PCM has drained.
          let until = 0;
          await speak(sample, signal, bytes => {
            // A late frame from an old synthesis provider must not identify
            // an item in the new menu as the voice the user just heard.
            if (playing !== signal || signal.aborted || menu !== owner) return;
            lastHeard = { index: i, name: owner.items[i - 1].name };
            until = Math.max(until, performance.now()) + bytes.byteLength / 48;
          });
          if (signal.aborted) return;
          await waitForAudio(until, signal);
        }
        stop();
      } catch {
        if (!signal.aborted) stop('试听失败，请重试');
      } finally {
        signal.removeEventListener('abort', abort);
      }
    });
  }

  function sync(auto = true) {
    const next = choices.menu();
    if (menu?.id === next?.id) return;
    close();
    menu = next;
    autoplay = auto;
    emit('choice', { menu });
    if (!menu) return;
    expires = setTimeout(() => {
      choices.dismiss();
      sync();
    }, 90000);
    if (autoplay && menu.items.length && choices.get().volume) audition(1, true);
  }

  function choose({ menuId, action, index, filter, kind }, busy = false) {
    if (action === 'open') {
      if (!['voice', 'language'].includes(kind) || menuId !== undefined || index !== undefined || filter !== undefined) return false;
      choices.apply({ action: kind === 'voice' ? 'voices' : 'languages', target: 'all' });
      sync(false);
      return true;
    }
    if (!menu || menu.id !== menuId || choices.menu()?.id !== menuId) return false;
    if (busy && action !== 'pause' && action !== 'dismiss' && !(action === 'filter' && !autoplay)) {
      state(0, '请等本次回复生成后再试');
      return false;
    }
    if (action === 'dismiss') {
      choices.dismiss();
      sync();
    } else if (action === 'filter' && menu.kind === 'voice' && ['all', 'female', 'male'].includes(filter)) {
      choices.apply({ action: 'voices', target: filter });
      sync(autoplay);
    } else if (action === 'pause') pause();
    else if (action === 'play' && menu.items.length) audition(1, true);
    else if (Number.isSafeInteger(index) && index > 0 && index <= menu.items.length) {
      if (action === 'preview') audition(index, false);
      else if (action === 'choose') {
        pause();
        let reply;
        try { reply = choices.apply({ action: menu.kind, target: menu.items[index - 1].id }); }
        catch { state(0, '语音设置保存失败'); return false; }
        sync();
        confirm(reply);
      } else return false;
    } else return false;
    return true;
  }
  return { sync, choose, close, playing: () => !!playing, heard: () => lastHeard };
}
