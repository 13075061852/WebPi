// The app uses real Pi credentials, vault, usage reader, IPC and renderer in an
// isolated profile. Source mocks the vendor quota endpoint. A packaged process
// uses an offline provider override and exercises the no-quota UI instead.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import { once } from 'node:events';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { HaloAuthVault } from '../../src/main/auth-vault.mjs';
import { launchElectronApp, waitUntil } from '../helpers/electron-app.mjs';

const packaged = !!process.env.HALO_PACKAGED_EXE;
const fixture = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'halo-usage-accounts-')));
const folder = name => { const dir = path.join(fixture, name); fs.mkdirSync(dir); return dir; };
const agent = folder('agent'), project = folder('Atlas'), profile = folder('profile');
const system = process.env.SystemRoot || 'C:/Windows';
const env = {
  USERPROFILE: fixture, HOME: fixture, TMP: fixture, TEMP: fixture, APPDATA: folder('roaming'), LOCALAPPDATA: folder('local'),
  PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1', GH_CONFIG_DIR: folder('gh'),
  GIT_CONFIG_GLOBAL: path.join(fixture, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
  ...(process.platform === 'win32' ? {
    SystemRoot: system, WINDIR: system, ComSpec: path.join(system, 'System32/cmd.exe'),
    PATH: [path.dirname(process.execPath), path.join(system, 'System32'), path.join(system, 'System32/WindowsPowerShell/v1.0')].join(path.delimiter),
  } : { PATH: '/usr/bin:/bin', DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY }),
};
fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');
const provider = 'openai-codex', model = 'gpt-6.3-astra', now = Date.now();
const account = (id, label, plan) => {
  const credential = { type:'oauth', accountId:id, access:'fixture-token-' + id, refresh:'fixture-refresh-' + id, expires:now + 86400000 };
  return { id, type:'oauth', label, plan, userNamed:true, savedAt:now, fingerprint:HaloAuthVault.fingerprint(credential),
    credential:plan ? credential : null, credentialLost:!plan };
};
const accounts = [account('personal', '个人账户', 'Plus'), account('team', '设计团队', 'Pro'), account('lost', '旧账户')];
const auth = path.join(agent, 'auth.json'), vault = path.join(agent, 'halo-accounts.json');
fs.writeFileSync(auth, JSON.stringify({ [provider]:accounts[0].credential }));
// Stale selection metadata must not override the live credential.
fs.writeFileSync(vault, JSON.stringify({ version:1, active:{ [provider]:'team' }, accounts:{ [provider]:accounts } }));
const offline = net.createServer(socket => socket.destroy());
let globalProxy = { mode:'direct' };
if (packaged) {
  offline.listen(0, '127.0.0.1');
  await once(offline, 'listening');
  offline.unref();
  const port = offline.address().port;
  globalProxy = { mode:'proxy', port };
  fs.writeFileSync(path.join(agent, 'models.json'), JSON.stringify({
    providers:{ [provider]:{ baseUrl:'http://127.0.0.1:' + port + '/v1' } },
  }));
}
fs.writeFileSync(path.join(profile, 'halo-settings.json'), JSON.stringify({
  cwd:project, projects:[{ cwd:project }], defaultModel:provider + '/' + model, splashed:true, globalProxy,
}));
const source = path.join(fixture, 'main.cjs');
if (!packaged) fs.writeFileSync(source, `
const {app} = require('electron');
app.on('session-created', session => session.webRequest.onBeforeRequest({ urls:['http://*/*','https://*/*'] }, (_request, done) => done({ cancel:true })));
const vendor = async (url, init) => {
  const id = init?.headers?.['ChatGPT-Account-Id'];
  if (url !== 'https://chatgpt.com/backend-api/wham/usage' || !['personal','team'].includes(id) ||
      init.headers.Authorization !== 'Bearer fixture-token-' + id) throw Error('Network disabled by usage regression');
  const start = Math.floor(Date.now()/1000);
  return Response.json({ rate_limit:{
    primary_window:{ used_percent:id === 'personal' ? 28 : 7, reset_at:start + 10800 },
    secondary_window:{ used_percent:id === 'personal' ? 54 : 16, reset_at:start + 259200 }
  }, rate_limit_reset_credits:{ available_count:id === 'personal' ? 1 : 2 } });
};
Object.defineProperty(globalThis, 'fetch', { configurable:true, get:()=>vendor, set:()=>{} });
import(${JSON.stringify(pathToFileURL(path.resolve('src/main/main.mjs')).href)}).catch(error => { console.error(error); process.exitCode = 1; });
`);

const titles = [
  '调整首页导航和快捷操作布局', '检查项目文档的断点布局与小窗口阅读体验', '整理本周设计评审记录',
  '为资料库增加按标签、创建时间和文件类型筛选的能力，保留最近一次搜索和排序条件并支持清空',
  '修复图片批量导入后预览顺序错误', '生成月度报表和对比图', '优化地图标注颜色', '同步项目成员头像',
  '检查回收站恢复流程', '迁移旧版表格组件', '更新帮助页面', '核对商品目录和缺货状态',
  '整理客户反馈', '更新文档目录', '检查深色主题下的按钮对比度', '导出活动页素材',
];
const sessions = path.join(agent, 'sessions');
fs.mkdirSync(sessions);
for (const [i, name] of titles.entries()) {
  const date = new Date(now);
  date.setDate(date.getDate() - Math.floor(i / 4));
  date.setMilliseconds(999 - i);
  const timestamp = date.toISOString();
  const cwd = path.join(fixture, ['Atlas','轻舟','Planbook'][i % 3]);
  const usage = { input:32000 + 1800*i, output:3800 + 215*i, cacheRead:145000 - i*5800, cacheWrite:0 };
  fs.writeFileSync(path.join(sessions, i + '.jsonl'), [
    { type:'session', cwd, id:'fixture-' + i, timestamp },
    { type:'session_info', name },
    { type:'message', timestamp, message:{ role:'assistant', provider, model, usage } },
  ].map(row => JSON.stringify(row)).join('\n') + '\n');
}

fs.mkdirSync('test/results', { recursive:true });
const app = await launchElectronApp({ fixture, profile, env, source });
const { evaluate, send } = app;
const until = (expression, message) => waitUntil(() => evaluate(expression), message);
const resize = async (width, height, theme) => {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor:1, mobile:false });
  await evaluate(`document.documentElement.dataset.theme='${theme}'`);
  await evaluate('new Promise(resolve=>setTimeout(resolve,400))');
};
const click = async selector => {
  const point = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    return el.contains(document.elementFromPoint(x,y)) && {x,y};
  })()`);
  assert.ok(point, 'Control obscured: ' + selector);
  for (const type of ['mousePressed','mouseReleased']) {
    await send('Input.dispatchMouseEvent', {type,...point,button:'left',clickCount:1});
  }
};
const save = async name => {
  await evaluate('new Promise(resolve=>setTimeout(resolve,350))');
  assert.ok(await evaluate(`[usageDetailModal.querySelector('.modal-panel'),usageDetailBody,usageSessionRows,usageAccountToggle]
    .every(el=>el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1 &&
      el.getBoundingClientRect().bottom <= innerHeight + 1)`), 'Overflow in ' + name);
  assert.ok(!await evaluate('usageDetailModal.innerHTML.includes("fixture-token-")'));
  const shot = await send('Page.captureScreenshot', {format:'png'});
  fs.writeFileSync('test/results/usage-' + (packaged ? 'packaged-' : '') + name + '.png', Buffer.from(shot.result.data,'base64'));
};
const visibleRows = '[...usageSessionRows.querySelectorAll(".usage-session-row")].filter(row=>row.checkVisibility())';
const open = async label => {
  await click('#ctxQuota');
  await until(`usageDetailModal.classList.contains('show') && getComputedStyle(usageDetailModal.querySelector('.modal-panel')).transform === 'none'
    && document.querySelector('#usageAccountToggle')?.textContent.includes('${label}') && usageDetailBody.innerText.includes('今日用量')
    && document.querySelector('#usageSessionRows') && ${visibleRows}.length === ${titles.length}`, 'Usage panel missing account or session history');
};
const list = '#usageAccountList button[data-usage-account]';
const composerQuota = (personal = false) => packaged ? 'ctxQuota.hasAttribute("data-empty") && !ctxQuotaText.textContent.includes("%")'
  : personal ? 'ctxQuotaText.textContent.includes("72%") && ctxQuotaText.textContent.includes("46%")'
    : 'ctxQuotaText.textContent.includes("93%") && ctxQuotaText.textContent.includes("84%")';
const accountQuota = (personal = false) => packaged ? 'usageAllowance.innerText.includes("平台暂未提供额度数据") && !usageAllowance.querySelector(".usage-window")'
  : personal ? 'usageAllowance.innerText.includes("72%") && usageAllowance.innerText.includes("46%")'
    : 'usageAllowance.innerText.includes("93%") && usageAllowance.innerText.includes("84%") && !usageAllowance.innerText.includes("46%")';
try {
  await send('Page.bringToFront');
  await resize(1150,830,'dark');
  if (packaged) await until('window.halo.authProviders().then(r=>r.data?.some(p=>p.id==="openai-codex" && p.currentId==="personal" && p.quotaKind==="context"))',
    'Isolated provider or initial credential missing');
  await until(composerQuota(true), 'Incorrect initial Codex quota');
  await open('个人账户');
  assert.ok(await evaluate(accountQuota(true)));
  await save('desktop');
  await click('[data-usage-range=today]');
  await until(visibleRows + '.length === 4', 'Today filter should follow the local calendar day');
  const row = '#usageSessionRows details.usage-session-row';
  await click(row + ' > summary');
  await until(`document.querySelector('${row}').open && document.querySelector('${row}').innerText.includes('输入')`,
    'No token breakdown after disclosure');
  await save('breakdown');
  await click(row + ' > summary');
  await click('[data-usage-range=all]');
  await until(visibleRows + '.length === ' + titles.length, 'All history should include older sessions');
  await click('#usageAccountToggle');
  await until(`document.querySelectorAll('${list}').length === 3 && usageAccountList.checkVisibility()`, 'Saved accounts missing');
  assert.equal(await evaluate(`document.querySelector('${list}[aria-current=true]')?.dataset.usageAccount`), 'personal');
  assert.ok(await evaluate(`document.querySelector('${list}[data-usage-account=lost]').disabled`));
  await save('accounts');
  for (const type of ['keyDown','keyUp']) await send('Input.dispatchKeyEvent', {type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  assert.ok(await evaluate('usageAccountMenu.hidden && !usageDetailModal.hidden && document.activeElement === usageAccountToggle'));
  await click('#usageAccountToggle');
  await click(list + '[data-usage-account=team]');
  await until(`usageAccountToggle.textContent.includes('设计团队') && !document.querySelector('#usageAccountMenu')?.checkVisibility()
    && !usageAccountToggle.disabled && ${composerQuota()}`, 'Account or composer quota did not switch');
  assert.equal(JSON.parse(fs.readFileSync(auth,'utf8'))[provider].accountId, 'team');
  assert.equal(JSON.parse(fs.readFileSync(vault,'utf8')).active[provider], 'team');
  assert.ok(await evaluate(accountQuota()));
  assert.equal(await evaluate(visibleRows + '.length'), titles.length, 'Local usage is independent of the current account');
  await save('switched');
  await click('#usageDetailModal [data-close]');
  await until('usageDetailModal.hidden', 'Cannot close usage panel');
  await resize(520,600,'light');
  await open('设计团队');
  await save('short');
  await click('#usageSearch');
  await send('Input.insertText',{text:'断点布局'});
  await until(visibleRows + '.length === 1', 'History did not filter');
  assert.ok(await evaluate(visibleRows + '[0].innerText.includes("断点布局")'));
  await evaluate('usageSearch.value="空结果"; usageSearch.dispatchEvent(new Event("input",{bubbles:true}))');
  assert.ok(await evaluate('usageSessionRows.innerText.includes("没有匹配")'));
  await evaluate('usageSearch.value=""; usageSearch.dispatchEvent(new Event("input",{bubbles:true}))');
  await until(visibleRows + '.length === ' + titles.length, 'Clearing history filter failed');
  assert.ok(await evaluate(`(() => {
    let el = usageSessionRows;
    while (el && el.scrollHeight <= el.clientHeight + 1) el = el.parentElement;
    if (!el || !/auto|scroll/.test(getComputedStyle(el).overflowY)) return false;
    el.scrollTop = el.scrollHeight;
    const scrolled = el.scrollTop > 0;
    el.scrollTop = 0;
    return scrolled;
  })()`), 'History must scroll on short windows');
  await click('#usageAccountToggle');
  await until(`document.querySelector('${list}[aria-current=true]')?.dataset.usageAccount === 'team'`, 'Reopened account selection stale');
  await evaluate('usageSearch.value="Atlas"; usageSearch.dispatchEvent(new Event("input",{bubbles:true}))');
  await click(list + '[data-usage-account=personal]');
  await until(composerQuota(true) + ' && !usageAccountToggle.disabled && usageAccountToggle.textContent.includes("个人账户")', 'Cannot switch back');
  assert.equal(await evaluate(visibleRows + '.length'), 6, 'Account change must keep the project filter');
  assert.equal(JSON.parse(fs.readFileSync(auth,'utf8'))[provider].accountId,'personal');
  await click('[data-usage-range=today]');
  await until(visibleRows + '.length === 2', 'Today and Atlas filters should both apply');
  // A different Pi client can change the effective login between opens, even
  // though the provider and last-active vault entry stay the same.
  await click('#usageDetailModal [data-close]');
  await until('usageDetailModal.hidden', 'Cannot close short dialog');
  fs.writeFileSync(auth, JSON.stringify({ [provider]:accounts[1].credential }));
  fs.appendFileSync(path.join(sessions, '0.jsonl'), [
    { type:'session_info', name:'更新后的导航设计' },
    { type:'message', timestamp:new Date().toISOString(), message:{ role:'assistant', provider, model, usage:{ input:300, output:100 } } },
  ].map(line => JSON.stringify(line)).join('\n') + '\n');
  // Record the real click synchronously after the app's handler and before any
  // usage IPC reply can arrive. No wall-clock threshold or artificial delay.
  await evaluate(`ctxQuota.addEventListener('click', () => {
    window.usageOnReopen = {
      visible: usageLocal.checkVisibility(),
      rows: ${visibleRows}.length,
      first: ${visibleRows}[0]?.innerText.includes(${JSON.stringify(titles[0])}),
      calls: usageMetrics.textContent.includes('4 次'),
      query: usageSearch.value,
      range: document.querySelector('[data-usage-range][aria-pressed=true]')?.dataset.usageRange,
    };
  }, { once:true })`);
  await open('设计团队');
  assert.deepEqual(await evaluate('window.usageOnReopen'), {
    visible:true, rows:titles.length, first:true, calls:true, query:'', range:'all',
  }, 'Reopening should immediately show the previous metrics and unfiltered history');
  await until(`${visibleRows}[0]?.innerText.includes('更新后的导航设计') && usageMetrics.textContent.includes('5 次')`,
    'Background refresh did not pick up the renamed session and additional call');
  await until(accountQuota(), 'Stale quota was attached to a different account');
  await until(composerQuota(), 'External login change did not reach composer');
  // Include records beyond the mounted rows. Refresh must preserve the
  // expanded session and search must see records not yet scrolled into view.
  await click(row + ' > summary');
  const extra = 60;
  for (let i = 0; i < extra; i++) {
    const timestamp = new Date(now - 7 * 86400000 - i * 1000).toISOString();
    fs.writeFileSync(path.join(sessions, 'archive-' + i + '.jsonl'), [
      { type:'session', cwd:project, id:'archive-' + i, timestamp },
      { type:'session_info', name:'归档设计稿 ' + (i + 1) },
      { type:'message', timestamp, message:{ role:'assistant', provider, model, usage:{ input:50, output:20 } } },
    ].map(line => JSON.stringify(line)).join('\n'));
  }
  await click('#refreshUsageDetail');
  await until(composerQuota() + ' && !refreshUsageDetail.disabled', 'Manual refresh should also update the composer');
  const total = titles.length + extra;
  await until('Number(usageCount.textContent) === ' + total, 'Incomplete total across history batches');
  assert.ok(await evaluate('usageSessionRows.firstElementChild.open && usageSessionRows.children.length < ' + total));
  await evaluate('usageSearch.value="归档设计稿 60"; usageSearch.dispatchEvent(new Event("input"))');
  await until('usageCount.textContent === "1" && usageSessionRows.innerText.includes("归档设计稿 60")',
    'Search missed a session outside the initial batch');
  await evaluate('usageSearch.value=""; usageSearch.dispatchEvent(new Event("input"))');
  await until('(() => { usageSessionRows.scrollTop = usageSessionRows.scrollHeight; return usageSessionRows.innerText.includes("归档设计稿 60"); })()',
    'Scrolling did not load the last session');
  await evaluate('usageSessionRows.scrollTop=0');
  // A stale target can be removed while the user is choosing it. The real
  // switch must fail without displaying it as the current login.
  await click('#usageAccountToggle');
  await until(packaged ? 'usageAccountList.innerText.includes("个人账户") && !usageAccountList.innerText.includes("%")'
    : 'usageAccountList.innerText.includes("46%")', 'Second account quota incorrect');
  assert.ok(await evaluate('window.halo.authAccountRemove("openai-codex","personal").then(r=>r.ok && r.data.removed)'));
  await click(list + '[data-usage-account=personal]');
  await until(composerQuota() + ' && !usageAccountToggle.disabled && usageAccountToggle.innerText.includes("设计团队") && toasts.innerText.includes("切换失败")', 'Failed switch did not preserve current account');
  assert.equal(JSON.parse(fs.readFileSync(auth,'utf8'))[provider].accountId,'team');
  await click('#usageAccountToggle');
  assert.equal(await evaluate(`!!document.querySelector('${list}[data-usage-account=personal]')`), false);
  await click('#usageManageAccounts');
  await until('usageDetailModal.hidden && authModal.classList.contains("show")', 'Cannot manage accounts from usage');
  // Control reply order in a detached copy, without altering the real IPC
  // bridge or clock. The first result simulates a scan finishing after midnight.
  assert.deepEqual(await evaluate(`(async () => {
    const { createUsagePanel } = await import('./js/usage-panel.mjs');
    const modal = usageDetailModal.cloneNode(true), notices = [];
    const $ = selector => modal.matches(selector) ? modal : modal.querySelector(selector);
    const reply = (date, calls) => ({ok:true, data:{today:{date,calls}, totals:{}, sessionDetails:[]}});
    let release, scans = 0;
    const panel = createUsagePanel({ $, S:{quota:{provider:null, data:null}}, openModal:()=>{}, toast:text=>notices.push(text), esc:String, fmtTokens:String,
      api:{usageSummary:async () => {
        if (++scans === 1) return new Promise(resolve=>{release=resolve});
        if (scans === 2) return reply(usageDate.textContent, 42);
        throw Error('offline');
      }} });
    const first = panel.openUsageDetails();
    panel.closeUsageDetails();
    const second = panel.openUsageDetails();
    const pending = scans;
    release(reply('2000-01-01', 999));
    await Promise.all([first,second]);
    const today = $('#usageMetrics').textContent.includes('42 次');
    await panel.refreshUsageDetails();
    return {pending, scans, today, retained:$('#usageMetrics').textContent.includes('42 次'), notices:notices.length};
  })()`), {pending:1, scans:3, today:true, retained:true, notices:1});
  await app.close();
  console.log('PASS saved account switching, unavailable account, instant reopen, background refresh, history search and narrow window,',
    packaged ? 'packaged offline quota fallback' : 'synced simulated Codex quota');
} finally {
  if (offline.listening) offline.close();
  if (app.connected()) await app.stop();
}
