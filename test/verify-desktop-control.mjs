import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createDesktopControl } from '../src/main/desktop-control.mjs';

const sampleWindows = [
  { hwnd: 1001, title: 'Notepad - secret.txt', processName: 'notepad.exe', processId: 4242, className: 'Notepad', width: 800, height: 600, isForeground: true },
  { hwnd: 1002, title: 'Pi Halo', processName: 'electron.exe', processId: process.pid, className: 'Chrome_WidgetWin_1', width: 1200, height: 800, isForeground: false },
];

function mockRun(args) {
  if (args[0] === 'list-windows') return Promise.resolve(sampleWindows);
  if (args[0] === 'inspect') return Promise.resolve({ windows: [{ hwnd: 1001, elements: [{ x: 0, y: 0, width: 800, height: 600 }] }] });
  throw Error(`Unexpected CLI call: ${args.join(' ')}`);
}

// 1. Missing confirmation hook must fail closed.
{
  const desktop = createDesktopControl({ getSessionId: () => 'S1', run: mockRun, platform: 'win32' });
  const listed = JSON.parse((await desktop.control('S1', { action: 'list' })).content[0].text);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].hwnd, 1001, 'Self PID window must be excluded');
  await assert.rejects(
    desktop.control('S1', { action: 'authorize', hwnd: 1001 }),
    /确认/,
  );
  await assert.rejects(
    desktop.control('S1', { action: 'inspect', hwnd: 1001 }),
    /先授权/,
  );
}

// 2. Declined confirmation must not grant access.
{
  let asked = 0;
  const desktop = createDesktopControl({
    getSessionId: () => 'S1',
    run: mockRun,
    platform: 'win32',
    confirmAuthorize: async (info) => {
      asked++;
      assert.equal(info.hwnd, 1001);
      assert.equal(info.processName, 'notepad.exe');
      assert.equal(info.title, 'Notepad - secret.txt');
      return false;
    },
  });
  const reply = JSON.parse((await desktop.control('S1', { action: 'authorize', hwnd: 1001 })).content[0].text);
  assert.equal(asked, 1);
  assert.equal(reply.authorized, false);
  assert.equal(reply.cancelled, true);
  await assert.rejects(
    desktop.control('S1', { action: 'inspect', hwnd: 1001 }),
    /先授权/,
  );
}

// 3. Approved confirmation grants access for this session, avoids duplicate prompts, and revokes cleanly.
{
  let sessionId = 'S1';
  let asked = 0;
  const desktop = createDesktopControl({
    getSessionId: () => sessionId,
    run: mockRun,
    platform: 'win32',
    confirmAuthorize: async () => { asked++; return true; },
  });
  const first = JSON.parse((await desktop.control('S1', { action: 'authorize', hwnd: 1001 })).content[0].text);
  assert.equal(first.authorized, true);
  assert.equal(asked, 1);

  const repeat = JSON.parse((await desktop.control('S1', { action: 'authorize', hwnd: 1001 })).content[0].text);
  assert.equal(repeat.authorized, true);
  assert.equal(asked, 1, 'Already authorized window in same session should not re-prompt');

  const inspected = JSON.parse((await desktop.control('S1', { action: 'inspect', hwnd: 1001 })).content[0].text);
  assert.equal(inspected.windows[0].hwnd, 1001);

  // Switching session revokes effective authorization.
  sessionId = 'S2';
  await assert.rejects(desktop.control('S2', { action: 'inspect', hwnd: 1001 }), /先授权/);

  // Explicit revoke clears all grants.
  sessionId = 'S1';
  desktop.revoke();
  await assert.rejects(desktop.control('S1', { action: 'inspect', hwnd: 1001 }), /先授权/);
}

// 4. Verify markdown.js separates <a> and <img> data:image URL policy.
{
  const code = fs.readFileSync('src/renderer/js/markdown.js', 'utf8');
  const { mdRender } = new Function('window', 'document', code + '\n;return { mdRender };')(
    {},
    { documentElement: { dataset: { projectCwd: '' } } },
  );
  const imgHtml = mdRender('![pic](data:image/png;base64,AAAA)');
  assert.match(imgHtml, /<img src="data:image\/png;base64,AAAA"/);
  const svgImgHtml = mdRender('![svg](data:image/svg+xml;base64,AAAA)');
  assert.doesNotMatch(svgImgHtml, /<img /, 'SVG data URLs must not be rendered as inline images');
  const linkDataHtml = mdRender('[click](data:image/png;base64,AAAA)');
  assert.doesNotMatch(linkDataHtml, /<a /, 'Links must not accept data: URLs');
  const linkHttpHtml = mdRender('[ok](https://example.com)');
  assert.match(linkHttpHtml, /<a href="https:\/\/example\.com"/);
  const anglePdfHtml = mdRender('[下载 PDF](<C:/Users/demo/My Docs/Q1 & Q2｜手册 (终版).pdf>)', 'C:/Users/demo/__chat__.md');
  assert.match(anglePdfHtml, /<a href="halo-preview:\/\/local\/C%3A\/Users\/demo\/My%20Docs\/Q1%20%26%20Q2%EF%BD%9C%E6%89%8B%E5%86%8C%20\(%E7%BB%88%E7%89%88\)\.pdf"/);
  assert.doesNotMatch(anglePdfHtml, /%26lt%3B|%26gt%3B/, 'Angle-bracket Markdown destinations must not be double-escaped into relative paths');
  const angleXssHtml = mdRender('[bad](<javascript:alert(1)>)');
  assert.doesNotMatch(angleXssHtml, /<a /, 'Angle-bracket links must still enforce URL allowlist');
}

console.log('PASS desktop_control human confirmation gate, session revocation and markdown URL allowlist separation');
