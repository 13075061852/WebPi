import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export async function until(condition, label) {
  for (let i = 0; i < 160; i++) {
    // File.Replace can briefly make the old state unavailable on Windows.
    try { if (condition()) return; } catch (error) {
      if (!['ENOENT', 'EBUSY'].includes(error.code)) throw error;
    }
    await sleep(50);
  }
  throw Error('Timed out: ' + label);
}

export async function startDesktopTarget(dir) {
  const { default: koffi } = await import('koffi');
  const user = koffi.load('user32.dll');
  const foreground = user.func('uintptr_t GetForegroundWindow()');
  const previous = user.func('uintptr_t GetWindow(uintptr_t, uint)');
  const owner = user.func('uint GetWindowThreadProcessId(uintptr_t, void*)');
  const style = user.func('int GetWindowLongW(uintptr_t, int)');
  const getRect = user.func('int GetWindowRect(uintptr_t, void*)');
  const statePath = path.join(dir, 'state.json');
  const state = () => JSON.parse(fs.readFileSync(statePath, 'utf8')).windows;
  const command = name => fs.writeFileSync(path.join(dir, 'command.txt'), name);
  const fixture = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
    '-File', path.resolve('test/fixtures/desktop-target.ps1'), '-Directory', dir], { cwd: dir, windowsHide: true,
    env: { ...process.env, PSModuleAnalysisCachePath: path.join(dir, 'module-cache') }, stdio: 'inherit' });
  const exit = once(fixture, 'exit');
  async function stop() {
    if (fixture.exitCode !== null) return;
    command('quit');
    const timeout = setTimeout(() => fixture.kill(), 3000);
    try { assert.equal((await exit)[0], 0); } finally { clearTimeout(timeout); }
  }
  function border(hwnd, pid = process.pid) {
    const overlay = previous(hwnd, 3);
    const processId = new Uint32Array(1);
    const rect = new Int32Array(4);
    if (!overlay || !owner(overlay, processId) || processId[0] !== pid ||
        (style(overlay, -20) & 0x080800a0) !== 0x080800a0 || !getRect(overlay, rect)) return null;
    return { x: rect[0], y: rect[1], width: rect[2] - rect[0], height: rect[3] - rect[1],
      pinned: !!(style(overlay, -20) & 8) };
  }
  try {
    await until(() => fs.existsSync(statePath) && state().length === 2, 'two native target windows');
    // A hidden launcher can leave both fixtures behind the previous app.
    // Establish focus during setup only. Never reclaim it during a gesture.
    if (foreground() !== state()[0].hwnd) {
      command('minimize0');
      await until(() => state()[0].state === 'Minimized', 'initial fixture minimize');
      command('restore0');
      await until(() => state()[0].state === 'Normal', 'initial fixture restore');
    }
    if (foreground() !== state()[0].hwnd) {
      // Form.ContainsFocus can be true while Windows still has another
      // foreground process. Click only the test window's empty text field.
      const { createDesktopPointer } = await import('../../src/main/desktop/desktop-pointer.mjs');
      const { createDesktopWindow } = await import('../../src/main/desktop/desktop-window.mjs');
      const native = createDesktopWindow();
      const win = state()[0], pid = new Uint32Array(1);
      const from = { x: win.x + win.buttonX, y: win.y + win.buttonY - 46 };
      command('pin0');
      await until(() => style(win.hwnd, -20) & 8, 'visible fixture field');
      const validate = () => {
        assert.ok(owner(win.hwnd, pid) && pid[0] === fixture.pid && native.hit(win.hwnd, from.x, from.y),
          'Refusing to activate an obscured or replaced fixture');
      };
      await createDesktopPointer().perform({ args: { action: 'click' }, from, validate, signal: AbortSignal.timeout(2000) });
      command('unpin0');
      await until(() => !(style(win.hwnd, -20) & 8), 'restore fixture z-order');
    }
    await until(() => state()[0].focused && foreground() === state()[0].hwnd, 'initial visible fixture focus');
    // Keep the second fixture next in the activation order so minimizing
    // the primary later does not send focus back to a user's application.
    command('focus1');
    await until(() => state()[1].focused && foreground() === state()[1].hwnd, 'visible secondary fixture');
    command('focus0');
    await until(() => state()[0].focused && foreground() === state()[0].hwnd, 'active primary fixture');
    return { state, command, border, stop, pid: fixture.pid };
  } catch (error) {
    await stop();
    throw error;
  }
}

// Capture just the disposable fixture's client area, including the layered
// pointer windows. Never store a desktop-wide screenshot.
export async function createFixtureCapture(nativeImage) {
  const { default: koffi } = await import('koffi');
  const user = koffi.load('user32.dll'), gdi = koffi.load('gdi32.dll');
  const get = user.func('uintptr_t GetDC(uintptr_t)');
  const release = user.func('int ReleaseDC(uintptr_t, uintptr_t)');
  const flush = koffi.load('dwmapi.dll').func('int DwmFlush()');
  const dc = gdi.func('uintptr_t CreateCompatibleDC(uintptr_t)');
  const bitmap = gdi.func('uintptr_t CreateCompatibleBitmap(uintptr_t, int, int)');
  const select = gdi.func('uintptr_t SelectObject(uintptr_t, uintptr_t)');
  const copy = gdi.func('int BitBlt(uintptr_t, int, int, int, int, uintptr_t, int, int, uint)');
  const read = gdi.func('int GetDIBits(uintptr_t, uintptr_t, uint, uint, void*, void*, uint)');
  const free = gdi.func('int DeleteObject(uintptr_t)');
  const close = gdi.func('int DeleteDC(uintptr_t)');
  return (win, x, y, width, height) => {
    assert.ok(win.focused && x >= 0 && y >= 0 && x + width <= win.width && y + height <= win.height);
    flush();
    const screen = get(0), dest = dc(screen), image = bitmap(screen, width, height);
    try {
      assert.ok(screen && dest && image);
      const old = select(dest, image);
      const ok = copy(dest, 0, 0, width, height, screen, win.x + x, win.y + y, 0x40cc0020);
      select(dest, old);
      assert.ok(ok);
      const info = new Int32Array(10), buffer = Buffer.alloc(width * height * 4);
      info.set([40, width, -height, 1 | (32 << 16)]);
      assert.equal(read(dest, image, 0, height, buffer, info, 0), height);
      for (let i = 3; i < buffer.length; i += 4) buffer[i] = 255;
      return nativeImage ? nativeImage.createFromBitmap(buffer, { width, height }) : { buffer, width, height };
    } finally {
      free(image);
      close(dest);
      release(0, screen);
    }
  };
}
