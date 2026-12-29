import { fileURLToPath } from 'node:url';
import { isTrustedUIURL } from '../trusted-ui-url.mjs';
import { adjustCaptionBounds, dragCaptionBounds, restoreCaptionBounds } from './live-caption-bounds.mjs';
import { captionSlots } from './live-caption-dock.mjs';
import { createDesktopEngine } from '../desktop/desktop-engine.mjs';

const page = new URL('../../renderer/live-captions.html', import.meta.url);
const preload = fileURLToPath(new URL('../../preload/live-captions.cjs', import.meta.url));
const edges = new Set(['move', 'n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']);
const opposite = side => side === 'left' ? 'right' : 'left';

// Keep a previous placement but bring oversized pre-compact panels down to
// the new default. Once edited, the new layout retains the exact user size.
function previousPlacement(bounds) {
  if (!bounds || !(bounds.width > 420 || bounds.height > 76)) return bounds;
  const width = Math.min(420, bounds.width), height = Math.min(76, bounds.height);
  return { x: Math.round(bounds.x + (bounds.width - width) / 2), y: bounds.y + bounds.height - height, width, height };
}

// A separate non-activating window survives minimization. It only receives the
// most recent plain text, never the workspace preload, audio or call history.
export function createLiveCaptionWindow({ BrowserWindow, screen, mainWindow, store = undefined, nativeTheme = undefined,
  icon = undefined, appId = undefined, taskbars = process.platform === 'win32'
    ? createDesktopEngine({ timeoutMs: 1800, retryMs: 3000 }) : undefined }) {
  let rows = [], popup, ready = false, failed = false, mode = 'floating';
  const layout = store?.data.liveCaptionLayout;
  let saved = layout ? layout.bounds : previousPlacement(store?.data.liveCaptionBounds);
  let preferred = taskbars && ['left', 'right'].includes(layout?.side) ? layout.side : null;
  let drag, interactive = false, monitor, dock;

  function remember(bounds, side = null) {
    saved = bounds;
    preferred = side;
    store?.set('liveCaptionLayout', { bounds, side }, { bestEffort: true });
  }
  function finishDrag() {
    if (!drag) return;
    drag = undefined;
    remember(popup.getBounds());
  }
  function mouse(value) {
    interactive = value;
    if (value) popup.setIgnoreMouseEvents(false);
    else popup.setIgnoreMouseEvents(true, { forward: true });
  }
  function suspend() {
    finishDrag();
    mouse(false);
    popup.webContents.send('halo:caption-rows', []);
  }

  function destroy() {
    stopWatching();
    dock = undefined;
    const previous = popup;
    popup = undefined;
    drag = undefined;
    mode = 'floating';
    ready = false;
    if (previous && !previous.isDestroyed()) previous.destroy();
  }
  function clear() {
    rows = [];
    failed = false;
    destroy();
  }
  function unavailable() {
    // A failed caption surface must not interrupt the call or respawn on
    // every audio progress event. Retry after returning to the main window.
    failed = true;
    destroy();
  }
  function background() {
    return !mainWindow.isFocused() || !mainWindow.isVisible() || mainWindow.isMinimized();
  }
  function visible() {
    return !!rows.length && (mode !== 'floating' || (ready && popup.isVisible()));
  }
  function stopWatching(reuse = false) {
    if (!monitor) return;
    clearTimeout(monitor.timer);
    monitor.controller.abort();
    if (!reuse) taskbars.dispose();
    monitor = undefined;
  }
  function placeWindow() {
    if (!dock) return popup.setBounds(restoreCaptionBounds(screen, saved));
    const target = dock.bounds;
    popup.setBounds(target);
    // A short taskbar can still be smaller than the native minimum height.
    // Center the actual client rather than nudging by a fixed pixel offset.
    const actual = popup.getBounds();
    if (actual.height > target.height + 1) {
      popup.setBounds({ ...actual, y: target.y + Math.round((target.height - actual.height) / 2) });
    }
  }
  function setDock(slot) {
    const before = dock?.bounds, after = slot?.bounds;
    if (slot?.side === dock?.side && (!after ||
        ['x', 'y', 'width', 'height'].every(key => after[key] === before[key]))) return;
    const changed = slot?.side !== dock?.side;
    dock = slot;
    if (ready) {
      if (changed) {
        mouse(false);
        popup.setAlwaysOnTop(true, dock ? 'pop-up-menu' : 'floating');
      }
      placeWindow();
    }
    sync();
  }
  function pin(side, resume = false) {
    if (!taskbars || (side && !['left', 'right'].includes(side))) return false;
    const anchor = ready && popup.isVisible() ? popup.getBounds() : restoreCaptionBounds(screen, saved);
    stopWatching(true);
    const watch = monitor = { controller: new AbortController(), timer: undefined, starting: true };
    const { signal } = watch.controller;
    let requested = side || preferred || 'left';
    async function sample(first = false) {
      let slots = {};
      try {
        const bars = await taskbars.taskbars(signal);
        if (signal.aborted) return false;
        slots = captionSlots(screen, bars, anchor);
      } catch { /* Explorer can restart or hide its taskbar mid-call. */ }
      if (signal.aborted || mainWindow.isDestroyed()) return false;
      watch.starting = false;
      const ok = !!slots[requested] || (!side && !!slots[opposite(requested)]);
      try {
        if (first && !resume) {
          if (!ok && !preferred) { stopWatching(); return false; }
          if (ok) {
            if (!slots[requested]) requested = opposite(requested);
            remember(saved, requested);
            restore();
          } else requested = preferred;
        }
        // Move back to the preferred gap when it is free again.
        const chosen = slots[requested] ? requested : opposite(requested);
        setDock(slots[chosen] ? { side: chosen, bounds: slots[chosen] } : undefined);
        if (first && !dock) sync();
        if (monitor === watch) watch.timer = setTimeout(() => void sample(), 1500).unref();
        return ok;
      } catch { unavailable(); return false; }
    }
    return sample(true);
  }
  function restore() {
    const minimized = mode === 'minimized';
    mode = 'floating';
    if (minimized) {
      popup.setSkipTaskbar(true);
      popup.setFocusable(false);
      if (popup.isMinimized()) popup.restore();
      popup.setBounds(restoreCaptionBounds(screen, saved));
    }
  }
  function adjust(command) {
    if (!rows.length || mainWindow.isDestroyed() || !command) return false;
    try {
      finishDrag();
      if (command.action === 'taskbar') return pin(command.side);
      stopWatching();
      if (preferred) remember(saved);
      if (dock) setDock(undefined);
      if (command.action === 'minimize') {
        if (mode === 'floating') mode = 'parking';
      } else {
        if (command.action !== 'restore') {
          const current = ready && mode === 'floating' && popup.isVisible()
            ? popup.getBounds() : restoreCaptionBounds(screen, saved);
          const area = screen.getDisplayMatching(current).workArea;
          const next = adjustCaptionBounds(area, current, command);
          if (!next) return false;
          remember(command.action === 'reset' ? null : next);
          if (ready && mode === 'floating') popup.setBounds(next);
        }
        restore();
      }
      failed = false;
      sync();
      return !failed;
    } catch { unavailable(); return false; }
  }
  // The caption preload can only operate its own visible window. Coordinates
  // come from the OS cursor, never from a renderer-supplied rectangle.
  function control(win, event, input) {
    if (win !== popup || !ready || mode !== 'floating' || !win.isVisible() ||
        event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame ||
        !isTrustedUIURL(event.senderFrame?.url, page.href)) return;
    try {
      const action = input?.action;
      if (action === 'interactive' && !drag && typeof input.value === 'boolean') {
        mouse(input.value);
      } else if (action === 'begin' && interactive && !drag && edges.has(input.edge)) {
        if (dock) return;
        stopWatching();
        drag = { bounds: win.getBounds(), point: screen.getCursorScreenPoint(), edge: input.edge };
      } else if (drag && (action === 'drag' || action === 'end')) {
        const point = screen.getCursorScreenPoint();
        const display = drag.edge === 'move' ? screen.getDisplayNearestPoint(point) : screen.getDisplayMatching(drag.bounds);
        win.setBounds(dragCaptionBounds(display.workArea, drag, point));
        if (action === 'end') finishDrag();
      } else if (!drag && interactive) {
        if (dock) {
          if (action === 'switch-side') void adjust({ action: 'taskbar', side: opposite(dock.side) });
          if (action === 'restore') adjust({ action });
          return;
        }
        if (['taskbar', 'minimize', 'reset'].includes(action)) void adjust({ action });
        if (action === 'smaller' || action === 'larger') adjust({ action: 'scale', factor: action === 'larger' ? 1.2 : 1 / 1.2 });
      }
    } catch { unavailable(); }
  }
  function create() {
    const win = popup = new BrowserWindow({
      ...restoreCaptionBounds(screen, saved), title: '星环字幕', icon, frame: false, show: false,
      focusable: false, alwaysOnTop: true, skipTaskbar: true, hasShadow: false,
      minimizable: true, maximizable: false, fullscreenable: false,
      transparent: true, backgroundColor: '#00000000', resizable: false, movable: false,
      webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false,
        devTools: false, spellcheck: false },
    });
    if (appId) win.setAppDetails({ appId });
    mouse(false);
    win.webContents.ipc.on('halo:caption-control', (event, input) => control(win, event, input));
    win.on('restore', () => {
      if (popup === win && mode === 'minimized') adjust({ action: 'restore' });
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    const fail = () => { if (popup === win) unavailable(); };
    win.webContents.once('render-process-gone', fail);
    win.webContents.once('preload-error', fail);
    win.once('closed', fail);
    win.loadFile(fileURLToPath(page)).then(() => {
      if (popup !== win) return;
      ready = true;
      if (dock) win.setAlwaysOnTop(true, 'pop-up-menu');
      sync();
    }).catch(fail);
  }
  function sync() {
    if (!rows.length || mainWindow.isDestroyed()) return;
    try {
      if (mode === 'floating' && !dock && !background()) {
        failed = false;
        if (ready && popup.isVisible()) {
          suspend();
          popup.hide();
        }
        return;
      }
      if (failed || (preferred && monitor?.starting && !popup)) return;
      if (!popup) return create();
      if (!ready || mode === 'minimized') return;
      // Windows excludes non-focusable windows from the taskbar. Change
      // these flags only while minimized. New words cannot reopen the panel.
      if (mode === 'parking') {
        mode = 'minimized';
        suspend();
        popup.setFocusable(true);
        popup.setSkipTaskbar(false);
        if (!popup.isVisible()) popup.showInactive();
        popup.minimize();
        return;
      }
      popup.webContents.send('halo:caption-rows', rows, { dock: dock?.side ?? null, canDock: !!taskbars,
        light: !!dock && nativeTheme?.shouldUseDarkColorsForSystemIntegratedUI === false });
      if (!popup.isVisible()) {
        placeWindow();
        popup.showInactive();
      }
    } catch { unavailable(); }
  }
  function update(value) {
    if (!Array.isArray(value) || value.length > 2) return;
    if (!value.length) return clear();
    const next = [];
    for (const row of value) {
      if (!['user', 'assistant'].includes(row?.speaker) ||
          typeof row.text !== 'string' || row.text.length > 2000 || !row.text.trim()) return;
      next.push({ speaker: row.speaker, text: row.text });
    }
    const first = !rows.length;
    rows = next;
    if (first && preferred) void pin(preferred, true);
    sync();
  }
  function reposition() {
    if (monitor && preferred) { void pin(preferred, true); return; }
    if (!ready || mode !== 'floating' || !popup.isVisible()) return;
    try {
      finishDrag();
      popup.setBounds(restoreCaptionBounds(screen, saved));
    } catch { unavailable(); }
  }
  const displays = ['display-added', 'display-removed', 'display-metrics-changed'];
  for (const event of displays) screen.on(event, reposition);
  nativeTheme?.on('updated', sync);
  for (const event of ['blur', 'focus', 'minimize', 'restore', 'show', 'hide']) mainWindow.on(event, sync);
  mainWindow.once('closed', () => {
    for (const event of displays) screen.off(event, reposition);
    nativeTheme?.off('updated', sync);
    clear();
  });
  return { update, clear, adjust, visible };
}
