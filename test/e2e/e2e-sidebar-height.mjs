// Run with Electron; uses the real sidebar markup and styles, isolated storage.
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const dir = path.resolve('tmp/sidebar-height');
fs.mkdirSync(dir, { recursive: true });
app.setPath('userData', path.join(dir, 'profile'));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 500, height: 820, show: false, webPreferences: { backgroundThrottling: false } });
  win.setMenu(null);
  const evaluate = script => win.webContents.executeJavaScript(script);
  const pause = () => new Promise(resolve => setTimeout(resolve, 100));
  try {
    const source = fs.readFileSync('src/renderer/index.html', 'utf8');
    const sidebar = source.match(/<aside id="sidebar"[\s\S]*?<\/aside>/)[0];
    const html = path.join(dir, 'fixture.html');
    fs.writeFileSync(html, `<html data-theme="light"><link rel="stylesheet" href="${pathToFileURL(path.resolve('src/renderer/css/app.css'))}"><style>body{display:block}#sidebar{height:100vh;width:248px}.side-section.active{animation:none}</style><body>${sidebar}</body></html>`);
    await win.loadFile(html);
    const moduleURL = pathToFileURL(path.resolve('src/renderer/js/sidebar-height.mjs')).href;
    await evaluate(`localStorage.clear();window.init=async()=>{const m=await import(${JSON.stringify(moduleURL)});m.initSidebarHeight()};init()`);
    await pause();
    const geometry = () => evaluate(`(()=>{
      const rect=s=>{const r=document.querySelector(s).getBoundingClientRect();return {top:r.top,height:r.height,bottom:r.bottom}};
      const handle=document.querySelector('#sideHeightHandle');
      return {top:rect('.side-section.active'),handle:rect('#sideHeightHandle'),files:rect('.side-files'),
        footer:rect('#modelCard'),viewport:innerHeight,
        aria:['min','now','max'].map(key=>Number(handle.getAttribute('aria-value'+key)))}
    })()`);
    const drag = async distance => {
      const y = Math.round((await geometry()).handle.top + 4);
      const to = Math.min(await evaluate('innerHeight') - 80, Math.max(80, y + distance));
      win.webContents.sendInputEvent({ type: 'mouseMove', x: 120, y });
      await pause();
      for (const type of ['mouseDown','mouseMove','mouseUp']) {
        win.webContents.sendInputEvent({ type, x: 120, y: type === 'mouseDown' ? y : to, button: 'left',
          modifiers: type === 'mouseMove' ? ['leftButtonDown'] : [], clickCount: 1 });
        await pause();
        if (type === 'mouseDown') assert.ok(await evaluate('document.body.classList.contains("sidebar-height-dragging")'), 'Divider did not receive mouse down');
      }
      assert.ok(await evaluate('!document.body.classList.contains("sidebar-height-dragging")'), 'Divider did not release drag');
    };
    const key = value => evaluate(`sideHeightHandle.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(value)},bubbles:true}))`);
    const atLimit = async side => {
      const g = await geometry();
      const available = g.viewport - g.top.top - g.footer.height - g.handle.height;
      const limit = Math.min(available / 2, Math.max(200, available * .3));
      assert.ok(Math.abs(g[side].height - limit) < 1, JSON.stringify(g));
      assert.equal(g.footer.bottom, g.viewport);
      assert.ok(Math.abs(g.top.height + g.files.height - available) < 1);
      assert.equal(g.aria[1], g.aria[side === 'top' ? 0 : 2]);
      assert.equal(g.aria[1], Math.round(100 * g.top.height / available));
    };
    const before = await geometry();
    await drag(110);
    const after = await geometry();
    assert.ok(Math.abs(after.top.height - before.top.height - 110) < 2);
    assert.ok(Math.abs(before.files.height - after.files.height - 110) < 2);
    assert.equal(after.footer.bottom, before.footer.bottom);
    const saved = await evaluate(`localStorage.getItem('halo-sidebar-height-ratio')`);
    assert.ok(Number(saved) > .5);
    await win.reload(); await new Promise(resolve => win.webContents.once('did-finish-load', resolve));
    await evaluate(`(async()=>{const m=await import(${JSON.stringify(moduleURL)});m.initSidebarHeight()})()`); await pause();
    assert.ok(Math.abs((await geometry()).top.height - after.top.height) < 2);
    await drag(-1000);
    await atLimit('top');
    await drag(1000);
    await atLimit('files');
    win.setSize(500,560); await pause();
    await atLimit('files');
    await key('ArrowDown');
    await atLimit('files');
    await key('Home');
    await atLimit('top');
    await key('ArrowUp');
    await atLimit('top');
    await key('End');
    await atLimit('files');
    win.setSize(500,820); await pause();
    await evaluate(`localStorage.setItem('halo-sidebar-height-ratio','0.12')`);
    const loaded = new Promise(resolve => win.webContents.once('did-finish-load', resolve));
    win.reload(); await loaded;
    await evaluate(`(async()=>{const m=await import(${JSON.stringify(moduleURL)});m.initSidebarHeight()})()`); await pause();
    await atLimit('top');
    await evaluate(`document.querySelector('#sideHeightHandle').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);
    assert.equal(await evaluate(`localStorage.getItem('halo-sidebar-height-ratio')`), '0.5');
    win.setSize(500,420); await pause();
    const small = await geometry();
    await key('End');
    assert.ok(Math.abs(small.top.height - small.files.height) < 1);
    await atLimit('files');
    assert.ok(small.footer.bottom <= small.viewport);
    await evaluate(`document.querySelector('.side-section.active').classList.remove('active');document.querySelector('[data-pane=skills]').classList.add('active')`);
    assert.ok(Math.abs((await geometry()).top.height - small.top.height) < 2);
    win.setSize(500,820); await pause();
    fs.writeFileSync(path.join(dir,'sidebar.png'),(await win.webContents.capturePage()).toPNG());
    console.log('PASS sidebar height: drag, storage restore, keyboard limits, reset, small window, server tab, fixed footer');
  } catch (error) { console.error(error); process.exitCode = 1; }
  finally { win.destroy(); app.exit(process.exitCode || 0); }
});
