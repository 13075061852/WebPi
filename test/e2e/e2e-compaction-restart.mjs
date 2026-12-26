// Restore a historical SDK compaction without issuing a prompt or calling a provider.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchElectronApp, waitUntil } from '../helpers/electron-app.mjs';

const fixture = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'halo-compaction-restart-')));
const dir = name => { const folder = path.join(fixture, name); fs.mkdirSync(folder); return folder; };
const profile = dir('profile'), project = dir('project');
const root = process.env.SystemRoot || 'C:/Windows';
const env = {
  USERPROFILE: fixture, HOME: fixture, TEMP: fixture, TMP: fixture, APPDATA: dir('roaming'), LOCALAPPDATA: dir('local'),
  PI_CODING_AGENT_DIR: dir('agent'), PI_OFFLINE: '1', GH_CONFIG_DIR: dir('gh'),
  GIT_CONFIG_GLOBAL: path.join(fixture, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
  ...(process.platform === 'win32' ? {
    SystemRoot: root, WINDIR: root, ComSpec: path.join(root, 'System32/cmd.exe'),
    PATH: [path.dirname(process.execPath), path.join(root, 'System32'), path.join(root, 'System32/WindowsPowerShell/v1.0')].join(path.delimiter),
  } : { PATH: '/usr/bin:/bin', DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY }),
};
fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');
Object.assign(process.env, env);
const { SessionManager, estimateTokens } = await import('@earendil-works/pi-coding-agent');
const saved = SessionManager.create(project), other = SessionManager.create(project);
let timestamp = Date.now() - 10000;
const add = (session, role, text) => session.appendMessage({role, timestamp: timestamp += 1000, content: [{type:'text', text}]});
add(saved, 'user', '检查项目进度');
add(saved, 'assistant', '第一阶段完成。');
const kept = add(saved, 'user', '确认验收范围');
add(saved, 'assistant', '保留原始文件。');
// This legacy entry has no stored estimate. Compute the SDK count now, before
// later messages can change the projected context used by a reopened session.
saved.appendCompaction('## Goal\n核对交付清单。\n\n### Done\n- [x] 备份原稿', kept, 1200);
const after = saved.buildSessionProjection().messages.reduce((sum, message) => sum + estimateTokens(message), 0);
assert.ok(after > 0 && after < 1000);
timestamp = Date.now();
add(saved, 'user', '生成交付报告');
add(saved, 'assistant', '报告已生成。');
add(other, 'user', '另一个对话');
fs.writeFileSync(path.join(profile, 'halo-settings.json'), JSON.stringify({
  cwd: project, projects: [{cwd: project, lastSession: other.getSessionFile()}], globalProxy: {mode: 'direct'},
}));

let app;
const until = (expression, message) => waitUntil(() => app.evaluate(expression), message);
const ready = text => until(`document.querySelector('#conversationWaiting').hidden &&
  document.querySelector('#messages').textContent.includes(${JSON.stringify(text)})`, 'Missing conversation: ' + text);
async function choose(session, text) {
  const button = `[...document.querySelectorAll('#projList .project-conversation-name')].find(el =>
    el.dataset.conversationFile === ${JSON.stringify(session.getSessionFile())})`;
  await until('!!' + button, 'Missing sidebar entry: ' + text);
  await app.evaluate(button + '.click()');
  await ready(text);
}
async function shot(name) {
  await app.evaluate(`Promise.all(document.querySelector('#messages').getAnimations({subtree:true})
    .filter(a => Number.isFinite(a.effect.getComputedTiming().endTime)).map(a => a.finished))`);
  const { result } = await app.send('Page.captureScreenshot', {format:'png'});
  fs.writeFileSync(path.join(fixture, name + '.png'), Buffer.from(result.data, 'base64'));
}
async function checkRestored() {
  const result = await app.evaluate(`(() => {
    const chat = document.querySelector('#messages');
    const items = chat.querySelectorAll('.compaction-result');
    return { text: chat.innerText, count: items.length, open: items[0]?.open,
      pending: !!chat.querySelector('.compaction-notice.is-compacting'),
      title: items[0]?.querySelector('summary')?.innerText };
  })()`);
  assert.equal(result.count, 1, 'Expected one completed compaction in the reopened conversation');
  assert.equal(result.pending, false);
  assert.equal(result.open, false);
  assert.match(result.text, /检查项目进度.*第一阶段完成。.*确认验收范围.*保留原始文件。.*上下文压缩完成.*生成交付报告.*报告已生成。/s);
  const title = result.title.replace(/\s+/g, '');
  assert.ok(title.includes(`1.2k→约${after}tokens`), result.title);
  assert.ok(title.includes(`降低约${Math.round((1200 - after) / 1200 * 1000) / 10}%`), result.title);
}

console.log('Compaction restart fixture:', fixture);
try {
  app = await launchElectronApp({ fixture, profile, env });
  await ready('另一个对话');
  await choose(saved, '报告已生成。');
  await app.close(); app = null;

  app = await launchElectronApp({ fixture, profile, env });
  await app.send('Page.bringToFront');
  await ready('报告已生成。');
  await shot('restored');
  await checkRestored();
  await app.evaluate("document.querySelector('.compaction-result summary').click()");
  await until(`(() => {
    const body = document.querySelector('.compaction-result[open] .compaction-body');
    return body?.checkVisibility() && body.innerText.includes('核对交付清单。') &&
      body.innerText.includes('备份原稿') && !!body.querySelector('input:checked');
  })()`, 'Reopened summary did not expand');
  await shot('expanded');
  for (let i = 0; i < 2; i++) {
    await choose(other, '另一个对话');
    assert.equal(await app.evaluate("!!document.querySelector('#messages .compaction-notice')"), false);
    await choose(saved, '报告已生成。');
    await checkRestored();
  }
  await app.close(); app = null;
  console.log('PASS restart, legacy SDK estimate, placement, expansion and repeated switches');
} finally { await app?.stop(); }
