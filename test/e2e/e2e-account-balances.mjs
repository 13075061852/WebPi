// Run the real Pi runtime, bridge, IPC and renderer. Only vendor HTTP is simulated.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { HaloAuthVault } from '../../src/main/auth-vault.mjs';
import { launchElectronApp, waitUntil } from '../helpers/electron-app.mjs';

assert.ok(!process.env.HALO_PACKAGED_EXE, 'Requires the isolated source bootstrap');
const fixture = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'halo-account-balances-')));
const dir = name => { const folder = path.join(fixture, name); fs.mkdirSync(folder); return folder; };
const profile = dir('profile'), project = dir('project'), agent = dir('agent');
const root = process.env.SystemRoot || 'C:/Windows';
const env = {
  USERPROFILE: fixture, HOME: fixture, TEMP: fixture, TMP: fixture, APPDATA: dir('roaming'), LOCALAPPDATA: dir('local'),
  PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1', GH_CONFIG_DIR: dir('gh'),
  GIT_CONFIG_GLOBAL: path.join(fixture, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
  ...(process.platform === 'win32' ? {
    SystemRoot: root, WINDIR: root, ComSpec: path.join(root, 'System32/cmd.exe'),
    PATH: [path.dirname(process.execPath), path.join(root, 'System32'), path.join(root, 'System32/WindowsPowerShell/v1.0')].join(path.delimiter),
  } : { PATH: '/usr/bin:/bin', DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY }),
};
const key = id => ({ type: 'api_key', key: 'fixture-' + id });
const lost = (id, label) => ({
  id, label, type: 'api_key', savedAt: Date.now(), fingerprint: HaloAuthVault.fingerprint(key(id)),
  credentialLost: true, credential: null,
});
const vault = path.join(agent, 'halo-accounts.json');
const original = JSON.stringify({
  version: 1, active: { deepseek: 'first', stepfun: 'step' },
  accounts: { deepseek: [lost('first', '个人密钥'), lost('second', '工作密钥')], stepfun: [lost('step', '测试密钥')] },
});
fs.writeFileSync(vault, original);
fs.writeFileSync(path.join(profile, 'halo-settings.json'), JSON.stringify({
  cwd: project, projects: [{ cwd: project }], splashed: true, defaultModel: 'deepseek/deepseek-flash',
}));
const source = path.join(fixture, 'main.mjs');
fs.writeFileSync(source, `
const vendor = async (url, init) => {
  const token = init?.headers?.Authorization;
  if (url === 'https://api.deepseek.com/user/balance' && token === 'Bearer fixture-' + process.env.TEST_KEY) {
    const total_balance = process.env.TEST_KEY === 'first' ? '287.78' : '0';
    return Response.json({balance_infos: [{currency:'CNY', total_balance}]});
  }
  if (url === 'https://api.stepfun.com/v1/accounts' && token === 'Bearer fixture-step') return Response.json({balance:8});
  if (url === 'https://api.stepfun.com/step_plan/v1/usage' && token === 'Bearer fixture-step') {
    return Response.json({plan:{state:'known', family:'token'},quota:{state:'known',credit_buckets:[
      {type:'subscription',total:'1000',remaining:'610',resets_at_ms:null,expires_at_ms:Date.now()+86400000}
    ]}});
  }
  throw Error('Network disabled by account regression');
};
Object.defineProperty(globalThis,'fetch',{get:()=>vendor, set:()=>{}, configurable:true});
await import(${JSON.stringify(pathToFileURL(path.resolve('src/main/main.mjs')).href)});
`);

console.log('Isolated profile:', fixture);
for (const [id, amount, width, height] of [['first','¥287.78',1100,780], ['second','¥0',520,600]]) {
  // A CLI login change can leave the saved active id pointing at the previous key.
  fs.writeFileSync(path.join(agent, 'auth.json'), JSON.stringify({deepseek:key(id), stepfun:key('step')}));
  const app = await launchElectronApp({ fixture, profile, env:{ ...env, TEST_KEY:id }, source });
  try {
    const { evaluate, send } = app;
    await send('Emulation.setDeviceMetricsOverride', {width,height,deviceScaleFactor:1,mobile:false});
    const composer = () => evaluate('ctxQuotaText.textContent');
    await waitUntil(async () => (await composer()) === (amount === '¥0' ? '¥0.00' : amount), 'Initial composer balance missing');
    const before = await composer();
    await evaluate('authBtn.click()');
    await waitUntil(() => evaluate(`['deepseek','stepfun'].every(p => {
      const el = document.querySelector('[data-auth-row='+p+'] .on .acc-quota');
      return el && !el.textContent.includes('查询中');
    })`), 'Saved accounts did not finish loading');
    const deep = await evaluate('window.halo.authAccountQuotas("deepseek")');
    await waitUntil(() => evaluate('getComputedStyle(authModal).opacity === "1" && getComputedStyle(authModal.querySelector(".modal-panel")).transform === "none"'), 'Dialog not settled');
    const snapshot = await send('Page.captureScreenshot', {format:'png'});
    fs.writeFileSync(path.join(fixture, id+'.png'),Buffer.from(snapshot.result.data, 'base64'));
    const rows = await evaluate(`Array.from(document.querySelectorAll('[data-acc-chip]'), el =>
      [el.dataset.accId, el.classList.contains('on'), el.querySelector('.acc-quota').textContent])`);
    console.log({before, after:await composer(), rows});
    assert.equal(await composer(), before);
    assert.equal(deep.data.find(a => a.id === id).quota?.value, Number(amount.slice(1)));
    assert.equal(deep.data.find(a => a.id !== id).quota, null);
    assert.deepEqual(rows.find(r => r[0] === id), [id,true,amount]);
    assert.deepEqual(rows.find(r => r[0] === 'step'), ['step',true,'¥8 · Step Plan 61%']);
    const other = id === 'first' ? 'second' : 'first';
    assert.deepEqual(rows.find(r => r[0] === other), [other,false,'凭据不可用']);
    await evaluate('document.querySelector("[data-acc-chip=deepseek].on").click()');
    assert.equal(await composer(), before);
    assert.ok(await evaluate('Array.from(document.querySelectorAll(".acc-chip")).every(el=>el.scrollWidth<=el.clientWidth+1)'));
    await evaluate('document.querySelector("#authModal [data-close]").click()');
    await waitUntil(() => evaluate('authModal.hidden'), 'Close account dialog');
    assert.equal(await composer(), before);
    await app.close();
  } finally {
    if (app.connected()) await app.stop();
  }
  assert.equal(fs.readFileSync(vault, 'utf8'), original, 'Quota queries must not rewrite the vault');
}
console.log('PASS legacy accounts, same balance from login and composer, restart and key isolation');
