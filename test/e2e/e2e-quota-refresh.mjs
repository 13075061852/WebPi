// Real renderer/IPC/session handlers in an isolated profile. Quotas and remote
// server replies are local fixtures; no personal account or provider is used.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-quota-refresh-'));
const profile = path.join(fixture, 'profile'), agent = path.join(fixture, 'agent'), workspace = path.join(fixture, 'workspace');
for (const directory of [profile, agent, workspace]) fs.mkdirSync(directory);
fs.writeFileSync(path.join(profile, 'halo-settings.json'), JSON.stringify({ cwd: workspace, projects: [{ cwd: workspace }], splashed: true }));
fs.writeFileSync(path.join(agent, 'auth.json'), '{}');
const controlFile = path.join(fixture, 'control.json'), callsFile = path.join(fixture, 'calls.ndjson');
let control = { quota: { kind: 'points', label: '积分', value: 81 } };
const configure = patch => {
  control = { ...control, ...patch };
  fs.writeFileSync(controlFile + '.tmp', JSON.stringify(control));
  fs.renameSync(controlFile + '.tmp', controlFile);
};
configure({});
fs.writeFileSync(callsFile, '');
const calls = channel => fs.readFileSync(callsFile, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse).filter(item => !channel || item.channel === channel);
const bootstrap = path.join(fixture, 'bootstrap.cjs');
fs.writeFileSync(bootstrap, `
const fs = require('node:fs');
const { ipcMain } = require('electron');
const handlers = new Map(), register = ipcMain.handle.bind(ipcMain);
const read = () => JSON.parse(fs.readFileSync(${JSON.stringify(controlFile)}, 'utf8'));
const record = (channel,args) => fs.appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify({channel,args})+'\\n');
ipcMain.handle = (channel,handler) => {
  handlers.set(channel,handler);
  register(channel,async(event,...args) => {
    const control = read();
    if (['halo:model-quota','halo:new-session','halo:server-new-session','halo:usage-summary','halo:video-balance'].includes(channel)) record(channel,args);
    if (channel === 'halo:model-quota') return {ok:true,data:control.quota};
    if (channel === 'halo:open-external') {
      record(channel, args);
      return {ok:true,data:true};
    }
    if (channel === 'halo:get-state' && control.provider) {
      const state = await handler(event, ...args);
      event.sender.send('halo:state', { ...state.data, model: { ...state.data.model, provider: control.provider } });
      return state;
    }
    if (channel === 'halo:auth-providers' && control.providers) return {ok:true,data:control.providers};
    if (channel === 'halo:auth-account-quotas' && control.providers) {
      const provider = control.providers.find(row => row.id === args[0]);
      if (control.delayedQuotas?.[args[0]]) {
        while (read().holdQuotas) await new Promise(resolve => setTimeout(resolve,30));
        return {ok:true,data:control.delayedQuotas[args[0]]};
      }
      return {ok:true,data:provider.accounts};
    }
    if (channel === 'halo:new-session' && control.localFailure) return {ok:false,error:'Fixture local create failed'};
    if (channel === 'halo:server-new-session') {
      if (control.serverFailure) return {ok:false,error:'Fixture server create failed'};
      // Exercise the server entry's UI continuation with a real isolated session,
      // while keeping SSH/network out of this renderer regression.
      return handlers.get('halo:new-session')(event);
    }
    if (channel === 'halo:server-list') return {ok:true,data:{items:[{id:'fixture-server',name:'Offline server',username:'fixture',host:'fixture.invalid',connected:true}],conversations:[],selected:null}};
    if (channel === 'halo:server-latencies') return {ok:true,data:[]};
    if (channel === 'halo:server-ports') return {ok:true,data:{items:[],updated:Date.now()}};
    if (channel === 'halo:auth-providers') return {ok:true,data:[{id:'fixture',name:'Fixture account',configured:true,currentId:'fixture-account',accounts:[{id:'fixture-account',label:'Offline account',quota:control.quota}]}]};
    if (channel === 'halo:auth-account-quotas') return {ok:true,data:[{id:'fixture-account',quota:control.quota}]};
    return handler(event,...args);
  });
};
Object.defineProperty(globalThis,'fetch',{configurable:true,get:()=>async()=>{throw Error('Network disabled by quota regression');},set:()=>{}});
import(${JSON.stringify(pathToFileURL(path.join(root, 'src/main/main.mjs')).href)}).catch(error=>{console.error(error);process.exitCode=1;});
`);
const probe = net.createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
const system = process.env.SystemRoot || 'C:/Windows';
const env = { SystemRoot: system, WINDIR: system, ComSpec: path.join(system, 'System32/cmd.exe'),
  PATH: [path.join(system, 'System32'), path.join(system, 'System32/WindowsPowerShell/v1.0')].join(path.delimiter),
  USERPROFILE: fixture, HOME: fixture, APPDATA: path.join(fixture, 'roaming'), LOCALAPPDATA: path.join(fixture, 'local'),
  TEMP: fixture, TMP: fixture, PI_CODING_AGENT_DIR: agent, PI_HALO_PI_PATH: path.join(root, 'test/fixtures/pi-sdk.js'), PI_OFFLINE: '1', NO_PROXY: '*' };
const child = spawn(path.join(root, 'node_modules/electron/dist/electron.exe'), [bootstrap, `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
let output = '', exitCode, ws, sequence = 0;
for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output = (output + data).slice(-30000); });
child.on('exit', code => { exitCode = code; });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(fn, message, timeout = 25000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await fn(); if (value) return value;
    if (exitCode !== undefined) throw Error(`Electron exited ${exitCode}: ${output}`);
    await sleep(50);
  }
  throw Error(`${message}\n${output}`);
}
const pending = new Map();
async function command(method, params = {}) {
  const id = ++sequence;
  const response = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(Error(`CDP timeout: ${method} ${params.expression?.slice(0, 120) || ''}`)); }, 10000);
    pending.set(id, { resolve, timer }); ws.send(JSON.stringify({ id, method, params }));
  });
  assert.equal(response.error, undefined, JSON.stringify(response.error));
  return response.result;
}
async function evaluate(expression) {
  const response = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  assert.equal(response.exceptionDetails, undefined, JSON.stringify(response.exceptionDetails));
  return response.result?.value;
}
const quotaText = () => evaluate('document.querySelector("#ctxQuotaText")?.textContent');
const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
const state = () => evaluate('window.halo.getState().then(r=>r.data)');
const tickMinute = () => evaluate('for(const tick of window.__minuteTimers.values()) tick(); true');
async function assertRefresh(trigger, expected) {
  const before = calls('halo:model-quota').length;
  await trigger();
  await waitFor(() => calls('halo:model-quota').length > before, 'Expected quota refresh');
  await waitFor(async () => (await quotaText()) === expected, `Expected quota text: ${expected}`);
  assert.ok(calls('halo:model-quota').slice(before).every(call => call.args[0] === 'fixture' && call.args[1] === true), 'All refreshes must skip the quota cache');
}

async function checkComposer(expected) {
  const layout = await evaluate(`(() => {
    const controls = [...document.querySelectorAll('.composer-bar button, .composer-bar .ctx-stat')]
      .filter(el => el.getClientRects().length).map(el => {
        const r = el.getBoundingClientRect();
        return { id: el.id || el.className, x: r.left, right: r.right, y: r.top + r.height / 2 };
      });
    return { controls, text: ctxQuotaText.innerText.replace(/\\s/g, ''), model: modelChipName.clientWidth,
      fits: ctxQuotaText.scrollWidth <= ctxQuotaText.clientWidth + 1 && btnSend.getBoundingClientRect().right <= innerWidth };
  })()`);
  const items = layout.controls;
  assert.ok(['btnAttach','btnModel','ctxQuota','btnThink','btnSend'].every(id => items.some(el => el.id === id)));
  assert.ok(layout.fits && layout.model > 35 && items.every((el,i) => Math.abs(el.y - items[0].y) <= 1 &&
    (!i || el.x >= items[i-1].right - 1)), JSON.stringify(layout));
  assert.ok(layout.text.includes(expected), JSON.stringify(layout));
}

try {
  const page = await waitFor(async () => { try { return (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(page => page.type === 'page' && page.url.endsWith('index.html')); } catch {} }, 'Main page did not load');
  ws = new WebSocket(page.webSocketDebuggerUrl); await once(ws, 'open');
  ws.addEventListener('message', event => { const response = JSON.parse(event.data), item = pending.get(response.id); if (item) { clearTimeout(item.timer); pending.delete(response.id); item.resolve(response); } });
  await command('Page.enable');
  await waitFor(() => evaluate('window.halo?.startupState().then(r=>r.data.ready)'), 'Initial startup did not complete');
  // The renderer polls every two minutes and skips hidden windows. Control
  // visibility explicitly so an occluded Electron window is deterministic.
  await command('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__minuteTimers=new Map();let id=-1;
    window.__quotaHidden=false;
    Object.defineProperty(document,'hidden',{get:()=>window.__quotaHidden});
    const schedule=window.setInterval,clear=window.clearInterval;
    window.setInterval=(callback,delay,...args)=>{if(delay===120000){const key=id--;window.__minuteTimers.set(key,()=>callback(...args));return key;}return schedule(callback,delay,...args);};
    window.clearInterval=key=>{if(!window.__minuteTimers.delete(key))clear(key);};
  ` });
  // Page.reload may acknowledge before the old renderer context is detached.
  let reloaded = false;
  const onLoad = event => { if (JSON.parse(event.data).method === 'Page.loadEventFired') reloaded = true; };
  ws.addEventListener('message', onLoad);
  await command('Page.reload');
  await waitFor(() => reloaded, 'Renderer did not reload');
  ws.removeEventListener('message', onLoad);
  await waitFor(() => evaluate('!!window.__haloDispatch && !!window.__minuteTimers && document.querySelector("#ctxQuotaText")?.textContent === "积分 81"'), 'Renderer/initial quota did not become ready').catch(async error => { throw Error(error.message + '\n' + JSON.stringify(await evaluate('({hook:!!window.__haloDispatch,timers:window.__minuteTimers?.size,quota:document.querySelector("#ctxQuotaText")?.textContent})'))); });
  await waitFor(async () => (await state())?.ready, 'Isolated session did not become ready');
  await sleep(200); // settle initial duplicate startup state notifications

  const beforeHidden = calls('halo:model-quota').length;
  await evaluate('window.__quotaHidden=true');
  await tickMinute();
  await sleep(100);
  assert.equal(calls('halo:model-quota').length, beforeHidden);
  await evaluate('window.__quotaHidden=false');
  configure({ quota: { kind: 'points', label: '积分', value: 82 } });
  await assertRefresh(tickMinute, '积分 82');
  configure({ quota: { kind: 'points', label: '积分', value: 83 } });
  await assertRefresh(tickMinute, '积分 83');

  const localCreates = calls('halo:new-session').length;
  configure({ quota: { kind: 'points', label: '积分', value: 84 } });
  await assertRefresh(() => click('#btnNewSession'), '积分 84');
  assert.equal(calls('halo:new-session').length, localCreates + 1, 'Local creation must call the real session handler');
  assert.ok((await state()).sessionId, 'The existing empty draft may be reused, but must still refresh quota');
  configure({ localFailure: true });
  let before = calls('halo:model-quota').length;
  await click('#btnNewSession');
  await waitFor(() => evaluate('document.body.textContent.includes("Fixture local create failed")'), 'Local creation failure was not shown');
  await sleep(100);
  assert.equal(calls('halo:model-quota').length, before, 'Failed local creation must not refresh quota');
  configure({ localFailure: false });

  await click('#sideNav [data-tab="skills"]');
  await waitFor(() => evaluate('!!document.querySelector("#serverList .server-group-new")'), 'Offline server entry missing');
  const serverCreates = calls('halo:server-new-session').length;
  configure({ quota: { kind: 'points', label: '积分', value: 85 } });
  await assertRefresh(() => click('#serverList .server-group-new'), '积分 85');
  assert.equal(calls('halo:server-new-session').length, serverCreates + 1, 'Server entry must call its new-session handler');
  configure({ serverFailure: true });
  before = calls('halo:model-quota').length;
  await click('#serverList .server-group-new');
  await waitFor(() => evaluate('document.body.textContent.includes("Fixture server create failed")'), 'Server creation failure was not shown');
  await sleep(100);
  assert.equal(calls('halo:model-quota').length, before, 'Failed server creation must not refresh quota');
  configure({ serverFailure: false });

  configure({ quota: { error: true, authExpired: true } });
  await assertRefresh(tickMinute, '账户过期');
  await click('#authBtn');
  await waitFor(() => evaluate('document.querySelector(".acc-quota")?.textContent === "账户过期"'), 'Saved account should show account-expired status too');
  await click('#authModal [data-close]');
  configure({ quota: { kind: 'points', label: '积分', value: 86 } });
  await assertRefresh(tickMinute, '积分 86');
  configure({ quota: { error: true } });
  await assertRefresh(tickMinute, '额度 —');
  assert.doesNotMatch(await quotaText(), /账户过期/);

  configure({ quota: { kind: 'points', label: '积分', value: 87 } });
  await assertRefresh(() => evaluate('window.__haloDispatch({type:"tool_execution_end",toolCallId:"quota-fixture-tool",toolName:"read",result:{content:[]}})'), '积分 87');
  configure({ quota: { kind: 'points', label: '积分', value: 88 } });
  await assertRefresh(() => evaluate('window.__haloDispatch({type:"agent_settled"})'), '积分 88');

  await click('#ctxQuota');
  await waitFor(() => evaluate('document.querySelector("#usageDetailBody")?.textContent.includes("今日用量")'), 'Quota click must still open usage details');
  const usageBefore = calls('halo:usage-summary').length;
  await click('#refreshUsageDetail');
  await waitFor(() => calls('halo:usage-summary').length > usageBefore, 'Existing manual usage refresh must remain available');
  await click('#usageDetailModal [data-close]');

  const windows = (...entries) => ({ kind: 'windows', windows: entries.map(([label, remaining]) => ({ label, remaining })) });
  const provider = (id, name, quota) => ({
    id, name, configured: true, canOAuth: id !== 'google', subscription: id !== 'google',
    canApiKey: !['github-copilot', 'google-ai-ultra'].includes(id),
    currentId: 'personal', accounts: ['personal', 'work'].map((key, i) => ({
      id: key, type: id === 'google' ? 'api_key' : 'oauth', label: i ? '工作账户' : '个人账户',
      quota: i ? null : quota,
    })),
  });
  const providers = [
    provider('kimi-coding', 'Kimi Code', windows(['5h', .74], ['7d', .46], ['月', .53], ['加量包', .25])),
    provider('github-copilot', 'GitHub Copilot', windows(['AI 积分', .38])),
    provider('anthropic', 'Anthropic', windows(['5h', 0], ['7d', .78])),
    provider('google-ai-ultra', 'Google AI Ultra plan', { ...windows(['月度', .68]), modelUsages: [
      { modelId: 'gemini-4-neon', usedPercentage: 72.5 }, { modelId: 'gemini-4-hydrogen', usedPercentage: 27.5 },
    ] }),
    provider('google', 'Google', null),
  ];
  const screenshot = async name => {
    await sleep(300);
    fs.writeFileSync(path.join(fixture, name + '.png'), Buffer.from((await command('Page.captureScreenshot')).data, 'base64'));
  };
  const viewport = (width, height) => command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await viewport(1366, 768);
  configure({ providers });
  await click('#authBtn');
  await waitFor(() => evaluate('!!document.querySelector("[data-gemini-limits]")'), 'Google project limit action missing');
  await waitFor(() => evaluate('authList.textContent.includes("未提供个人额度")'), 'Copilot account refresh');
  const labels = await evaluate('Array.from(document.querySelectorAll("#authList .acc-quota:not(:empty)"), el => el.textContent)');
  assert.deepEqual(labels, ['剩余 5h 74% · 7d 46% · 月 53% · 加量包 25%', '剩余 AI 积分 38%', '未提供个人额度', '剩余 5h 0% · 7d 78%', '随对话更新', '剩余 月度 68%']);
  await waitFor(() => evaluate('!document.body.textContent.includes("Fixture server create failed")'), 'Test notices did not dismiss');
  await click('[data-af="oauth"]');
  assert.ok(await evaluate('!!document.querySelector("[data-auth-oauth=google-ai-ultra]") && !document.querySelector("[data-auth-key=google-ai-ultra], [data-gemini-limits]")'));
  await screenshot('accounts');
  await click('#authModal [data-close]');
  const ultra = providers.find(item => item.id === 'google-ai-ultra');
  configure({ providers: [{ ...ultra, configured: false, accounts: [], currentId: null,
    quotaNotice: 'Google 试点仅限获批应用。星环尚未配置独立授权，暂时无法查询月度额度。' }] });
  await click('#authBtn');
  await waitFor(() => evaluate('document.querySelector(".auth-quota-note")?.textContent.includes("独立授权")'), 'Missing unconfigured Ultra notice');
  assert.ok(await evaluate('document.querySelector(".auth-name").textContent.includes("未登录") && !document.querySelector("[data-auth-key], .acc-quota, [data-gemini-limits]")'));
  await screenshot('ultra-unconfigured');
  await click('#authModal [data-close]');
  configure({ providers });
  await click('#authBtn');
  await waitFor(() => evaluate('!!document.querySelector("[data-gemini-limits]")'), 'Google project limit action missing after reopen');
  await click('[data-af="key"]');
  assert.ok(await evaluate('!!document.querySelector("[data-auth-key=google]") && !document.querySelector("[data-auth-row=google-ai-ultra]")'));
  assert.ok(await evaluate('document.querySelector("[data-gemini-limits]").getBoundingClientRect().bottom < document.querySelector("#authList").getBoundingClientRect().bottom'));
  await click('[data-af="all"]');
  await viewport(1000, 600);
  await evaluate('document.querySelector("[data-gemini-limits]").scrollIntoView({block:"center"})');
  await screenshot('accounts-short');
  assert.ok(await evaluate('Array.from(document.querySelectorAll(".auth-row,.acc-chip")).every(el=>el.scrollWidth<=el.clientWidth+1)'));
  await click('[data-gemini-limits]');
  await click('#authModal [data-close]');
  for (const row of providers) {
    configure({ provider: row.id, quota: row.accounts[0].quota || { kind: 'context' } });
    await state();
    const expected = row.id === 'google' ? '项目限额' : row.accounts[0].quota.windows[0].label;
    await waitFor(async () => (await quotaText()).includes(expected), 'Missing footer for ' + row.id);
    if (row.id === 'kimi-coding') await screenshot('kimi-footer');
    if (row.id === 'anthropic') assert.ok(await evaluate('document.querySelector("#ctxQuota").classList.contains("low")'));
    if (row.id === 'google-ai-ultra') {
      assert.match(await quotaText(), /月度 68%/);
      await click('#ctxQuota');
      await waitFor(() => evaluate('document.querySelector(".ultra-usage")?.textContent.includes("gemini-4-neon 72.5%")'), 'Shared Google AI Ultra allowance and model shares');
      assert.ok(await evaluate('!document.querySelector("#usageDetailBody .usage-summary-heading button")'));
      await screenshot('google-ultra');
      await click('#usageDetailModal [data-close]');
    }
  }
  await click('#ctxQuota');
  await waitFor(() => evaluate('!!document.querySelector("#usageDetailBody .usage-summary-heading button")'), 'Missing AI Studio link');
  assert.ok(await evaluate('!document.querySelector(".ultra-usage")'));
  await screenshot('google-usage');
  await click('#usageDetailBody .usage-summary-heading button');
  await waitFor(() => calls('halo:open-external').length >= 2, 'External links must use the desktop bridge');
  assert.deepEqual(calls('halo:open-external').map(call => call.args), Array(2).fill(['https://aistudio.google.com/rate-limit']));
  await click('#usageDetailModal [data-close]');
  await waitFor(() => evaluate('usageDetailModal.hidden'), 'Close usage details');
  const wallet = (value, currency = 'CNY') => ({ kind: 'balance', label: '余额', value, currency });
  const apiRow = (id, name, quotaKind, ...quotas) => ({
    id, name, quotaKind, canApiKey:true, configured:true, currentId:'primary',
    accounts:quotas.map((quota, i) => ({ id:i ? 'secondary' : 'primary', type:'api_key', label:i ? '工作密钥' : '个人密钥', quota })),
  });
  const platformRows = [
    apiRow('deepseek', 'DeepSeek', 'balance', null, null),
    apiRow('minimax', 'MiniMax', 'balance', windows(['5h', .92], ['7d', .81]), wallet(18, 'USD')),
    apiRow('minimax-cn', 'MiniMax CN', 'balance', wallet(7.17)),
    apiRow('naive', 'NaiveAI', 'context', null),
    apiRow('stepfun', 'StepFun', 'balance', { ...wallet(2.83), stepPlan: { label:'Step Plan', remaining:.61 } }),
    apiRow('private', '私有网关', 'context', null),
  ];
  configure({ providers: platformRows, holdQuotas:true,
    delayedQuotas: { deepseek:[{ id:'secondary',quota:wallet(0) },{ id:'primary',quota:wallet(287.81) }] } });
  await viewport(1100, 780);
  await click('#authBtn');
  await waitFor(() => evaluate('!!document.querySelector("[data-auth-key=minimax]")'), 'API key rows missing');
  await click('[data-auth-key=minimax]');
  await evaluate(`window.testKey = document.querySelector('[data-auth-input=minimax]'); testKey.focus(); testKey.value = "fixture-only"`);
  assert.ok(await evaluate('authList.textContent.includes("查询中")'));
  configure({ holdQuotas:false });
  await waitFor(() => evaluate('authList.textContent.includes("¥287.81")'), 'API key balance did not update');
  assert.ok(await evaluate('testKey.isConnected && testKey.value === "fixture-only" && document.activeElement === testKey'));
  const accountText = () => evaluate('Array.from(document.querySelectorAll("#authList .acc-quota"), el => el.textContent)');
  assert.deepEqual(await accountText(), ['¥287.81','¥0','剩余 5h 92% · 7d 81%','$18','¥7.17','官网用量 ↗','¥2.83 · Step Plan 61%','暂不可查']);
  assert.ok(await evaluate('!document.querySelector("[data-auth-row=private] [data-key-link]")'));
  await screenshot('platforms');
  await click('[data-auth-keyrow=minimax] [data-key-link="0"]');
  await click('[data-auth-keyrow=minimax] [data-key-link="1"]');
  await click('[data-auth-key=minimax-cn]');
  await click('[data-auth-keyrow=minimax-cn] [data-key-link="0"]');
  await click('[data-auth-row=naive] [data-usage-link]');
  await waitFor(() => calls('halo:open-external').length === 6, 'Key and usage links');
  assert.deepEqual(calls('halo:open-external').slice(2).map(c => c.args), [
    ['https://platform.minimax.io/console/keys'], ['https://platform.minimax.io/console/plan'],
    ['https://platform.minimax.cn/console/keys'], ['https://platform.naive.ai/usage?lang=zh'],
  ]);
  await viewport(520, 600);
  await evaluate('authList.scrollTop = 0');
  await screenshot('platforms-short');
  assert.ok(await evaluate('Array.from(document.querySelectorAll(".auth-row,.acc-chip,.auth-keyrow")).every(el=>el.scrollWidth<=el.clientWidth+1)'));
  await click('#authModal [data-close]');
  await waitFor(() => evaluate('authModal.hidden'), 'Close account dialog');
  if (await evaluate('!sidebar.inert')) await click('#btnChatSidebar');
  const showQuota = async (provider, name, quota, chat = false, id = 'example') => {
    configure({ provider, quota });
    const view = { state: { ready: true, isStreaming: false, thinkingLevel:'high',
      model: { provider, name, id, reasoning: true, contextWindow: 32000 },
      contextTokens: chat ? 8400 : 0, usage: chat ? { input: 500, output: 240, cacheRead: 2800 } : {} },
      messages: chat ? [{ role:'user', content:'请帮我整理项目文档。' }] : [] };
    await evaluate(`window.__haloRestoreView(${JSON.stringify(view)})`);
    await waitFor(() => evaluate(`btnModel.dataset.provider === ${JSON.stringify(provider)} && !ctxQuota.hasAttribute("data-empty")`), 'Quota should appear');
    await sleep(350);
  };
  await viewport(520, 1030);
  await showQuota('minimax', 'MiniMax-M2.7', windows(['5h',.92],['7d',.81]));
  await checkComposer('7d81%');
  await screenshot('minimax');
  await showQuota('minimax', 'MiniMax-M4', windows(['5h',.92],['7d',.81]), false, 'MiniMax-M4');
  assert.doesNotMatch(await quotaText(), /5h/);
  await checkComposer('7d81%');
  await showQuota('openrouter', 'OpenRouter', { ...wallet(12.8,'USD'), label:'Key 额度' });
  await checkComposer('Key$12.80');
  await showQuota('deepseek', 'DeepSeek V4.1 Flash', { kind:'balance', currency:'CNY', value:314.34, label:'余额' });
  await checkComposer('¥314.34');
  await screenshot('balance');
  await command('Page.bringToFront');
  await command('Emulation.setFocusEmulationEnabled', { enabled:true });
  assert.ok(await evaluate('ctxQuota.focus(); document.activeElement === ctxQuota'));
  for (const type of ['keyDown', 'keyUp']) await command('Input.dispatchKeyEvent', {
    type, key:'Enter', code:'Enter', windowsVirtualKeyCode:13, text:type === 'keyDown' ? '\r' : '',
  });
  await waitFor(() => evaluate('usageDetailModal.classList.contains("show")'), 'Keyboard opens quota details');
  await click('#usageDetailModal [data-close]');
  await waitFor(() => evaluate('usageDetailModal.hidden'), 'Close keyboard-opened details');
  // The saved account snapshot and the background lookup arrive separately.
  // Wait for a sibling update to prove the empty result was actually processed.
  configure({ providers: [apiRow('deepseek', 'DeepSeek', 'balance', wallet(314.34), null)],
    delayedQuotas:{deepseek:[{id:'primary',quota:null},{id:'secondary',quota:wallet(1)}]} });
  await click('#authBtn');
  await waitFor(() => evaluate('document.querySelector("[data-acc-id=secondary] .acc-quota")?.textContent === "¥1"'), 'Late account response');
  assert.equal(await evaluate('document.querySelector("[data-acc-id=primary] .acc-quota").textContent'), '¥314.34');
  assert.equal(await quotaText(), '¥314.34');
  await click('#authModal [data-close]');
  await waitFor(() => evaluate('authModal.hidden'), 'Close account dialog after late response');
  configure({ delayedQuotas:{deepseek:[{id:'primary',quota:{kind:'balance',error:true,authExpired:true}}]} });
  await click('#authBtn');
  await waitFor(async () => (await quotaText()) === '账户过期', 'Explicit expiry must replace the composer balance');
  assert.equal(await evaluate('document.querySelector("[data-acc-id=primary] .acc-quota").textContent'), '账户过期');
  await click('#authModal [data-close]');
  await waitFor(() => evaluate('authModal.hidden'), 'Close account dialog after expiry');
  await evaluate('document.querySelector("#input").focus()');
  await viewport(520, 720);
  await showQuota('openai-codex', 'GPT-6.3 Astra', { ...windows(['5h', .88], ['7d', .02]), resetCredits: 0 });
  await checkComposer('7d2%');
  assert.ok(await evaluate('ctxQuota.title.includes("5h") && ctxQuota.title.includes("重置卡") && ctxQuota.classList.contains("low")'));
  await screenshot('subscription');
  await showQuota('kimi-coding', 'Kimi Code - Long Model Name', windows(['5h', .74], ['7d', .46], ['月', .53], ['加量包', 0]), true);
  await evaluate('btnDigitalHuman.hidden = false');
  await checkComposer('7d46%');
  assert.ok(await evaluate('chatStats.querySelector(".ctx-ring").getClientRects().length && !ctxQuota.classList.contains("low")'));
  const quotaPoint = await evaluate('(() => { const r = ctxQuota.getBoundingClientRect(); return { x:r.x+r.width/2, y:r.y+r.height/2 }; })()');
  await command('Input.dispatchMouseEvent', { type:'mouseMoved', ...quotaPoint });
  await waitFor(() => evaluate('document.querySelector("#halo-tooltip:popover-open")?.innerText.includes("加量包 剩余 0%")'), 'Show full quota on hover');
  await command('Input.dispatchMouseEvent', { type:'mouseMoved', x:20, y:155 });
  await screenshot('narrow-chat');
  await viewport(1366, 768);
  await screenshot('wide-chat');
  await checkComposer('5h74%');
  assert.equal(calls('halo:video-balance').length, 0, 'The composer must not request video balances');
  await command('Emulation.clearDeviceMetricsOverride');

  assert.ok(await evaluate('window.__minuteTimers.size > 0'));
  await evaluate('dispatchEvent(new Event("pagehide"))');
  assert.equal(await evaluate('window.__minuteTimers.size'), 0, 'Quota and server latency polling must be cleared on page exit');
  console.log(JSON.stringify({ ok: true, fixture, checks: ['two-minute polling, hidden pause', 'real local new session success/failure', 'server new-session UI success/failure with fake server IPC', 'expired footer and saved-account status', 'quota recovery and network-error distinction', 'tool and settled refreshes', 'manual usage refresh', 'subscription chips and footer', 'both Gemini links', 'timer cleanup'], quotaRequests: calls('halo:model-quota').length }));
} finally {
  if (ws?.readyState === 1 && exitCode === undefined) {
    ws.send(JSON.stringify({ id: ++sequence, method: 'Runtime.evaluate', params: { expression: 'window.halo.close()' } }));
    await Promise.race([once(child, 'exit'), sleep(1500)]);
  }
  fs.writeFileSync(path.join(fixture, 'process.log'), output);
  ws?.close(); if (exitCode === undefined) child.kill();
}
