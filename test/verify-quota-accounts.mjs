// Real Pi provider registry, login flow and Halo account store, with isolated
// homes and deterministic fixtures in place of vendor responses.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isolatePi } from './helpers/isolated-real-pi.mjs';
import { keyLinks, usageLink } from '../src/renderer/js/provider-portals.mjs';
import { formatQuotaShort } from '../src/renderer/js/quota-ui.mjs';
import { quotaRoute } from '../src/main/quota/quota-platforms.mjs';

const fixture = isolatePi('account-platforms');
const alternate = path.join(fixture.fixture, 'alternate');
process.env.PI_CODING_AGENT_DIR = alternate;
fs.mkdirSync(alternate);
let bridge;
try {
  const { PiBridge, HaloStore, HaloAuthVault } = await import('../src/main/pi-bridge.mjs');
  bridge = new PiBridge(new HaloStore(path.join(fixture.fixture, 'settings.json')));
  await bridge.start(fixture.project);
  const providers = await bridge.authProviders();
  const apiKeys = providers.filter(p => p.canApiKey);
  assert.ok(apiKeys.length >= 43);
  for (const p of apiKeys) {
    const links = keyLinks(p.portalId);
    assert.ok(links.length, 'Missing API key link for ' + p.id);
    for (const link of links) {
      const url = new URL(link.url);
      assert.equal(url.protocol, 'https:');
      assert.equal(url.username + url.password, '');
    }
  }
  assert.deepEqual(keyLinks('__proto__'), []);
  assert.deepEqual(keyLinks('private-gateway'), []);
  assert.equal(usageLink('anthropic', 'oauth'), undefined);
  assert.ok(usageLink('anthropic', 'api_key'));
  assert.notEqual(usageLink('qwen-token-plan-cn'), usageLink('qwen-token-plan-individual-cn'));
  assert.equal(quotaRoute('stepfun', 'https://api.novita.ai/v1'), null);
  assert.equal(quotaRoute('kimi-coding', 'https://gateway.example/'), null);
  assert.equal(quotaRoute('minimax', 'https://api.minimax.io.example'), null);
  assert.equal(quotaRoute('novita', null), null);
  assert.equal(quotaRoute('novita', 'https://api.novita.ai/v3/openai'), 'novita');
  assert.equal(quotaRoute('aimlapi', 'https://api.aimlapi.com/v1'), 'aimlapi');
  assert.equal(quotaRoute('xiaomi', 'http://api.xiaomimimo.com'), null);
  for (const id of ['minimax','minimax-cn','openrouter','opencode-go','vercel-ai-gateway','huggingface','xiaomi',
    'xiaomi-token-plan-ams','xiaomi-token-plan-sgp','xiaomi-token-plan-cn','zai','zai-coding-cn','stepfun','deepseek']) {
    assert.equal(providers.find(p => p.id === id)?.portalId, id);
  }

  const calls = [];
  let status = 200;
  globalThis.fetch = async (url, init) => {
    const token = init.headers.Authorization;
    calls.push([url, token]);
    if (url === 'https://api.deepseek.com/user/balance') {
      const total_balance = token === 'Bearer second-fixture' ? '0' : '287.81';
      return Response.json({ balance_infos: [{ currency:'CNY', total_balance }] }, { status });
    }
    if (url === 'https://api.stepfun.com/v1/accounts') return Response.json({ balance: 8 });
    if (url === 'https://api.stepfun.com/step_plan/v1/usage') return Response.json({
      plan: { state:'known', family:'token' }, quota:{ state:'known', credit_buckets:[
        { type:'subscription', total:'1600000000', remaining:'983000000', resets_at_ms:null, expires_at_ms:1769875200000 },
      ] },
    });
    throw Error('Unexpected network request');
  };
  let input;
  bridge.onEvent((_channel, payload) => {
    if (payload.event?.phase === 'prompt') {
      assert.equal(payload.event.prompt.type, 'secret');
      bridge.authPromptRespond(input);
    }
  });
  for (input of ['first-fixture', 'second-fixture']) await bridge.authLogin('deepseek', 'api_key');
  const current = async id => (await bridge.authProviders()).find(p => p.id === id);
  const accounts = (await current('deepseek')).accounts;
  assert.equal(accounts.length, 2);
  assert.equal((await current('deepseek')).currentId, accounts[1].id);
  assert.equal((await bridge.modelQuota('deepseek')).value, 0);
  const fetched = await bridge.authAccountsQuota('deepseek');
  assert.deepEqual(fetched.map(a => formatQuotaShort(a.quota)), ['¥287.81','¥0']);
  assert.deepEqual((await current('deepseek')).accounts.map(a => a.quota.value), [287.81, 0]);
  assert.equal(calls.length, 2, 'An active key must share its result with the account panel');
  assert.equal((await bridge.authAccountSwitch('deepseek', accounts[0].id)).quota.value, 287.81);
  status = 429;
  assert.equal((await bridge.modelQuota('deepseek', true)).value, 287.81);
  assert.equal((await bridge.modelQuota('deepseek', true)).value, 287.81);
  assert.equal(calls.length, 4, 'Honor 429 cooldown, even on forced refresh');
  status = 200;
  assert.equal((await bridge.authAccountSwitch('deepseek', accounts[1].id)).quota.value, 0);
  assert.equal(calls.length, 5, 'Throttling one key must not suppress another');

  // Simulate an older profile. The vault's last active id is stale and both
  // copies are missing. Only the second fingerprint matches the live key.
  const saved = bridge.vault.list('deepseek');
  for (const account of saved) Object.assign(account, { credential: null, credentialLost: true });
  bridge.vault.setActive('deepseek', saved[0].id);
  assert.equal((await current('deepseek')).currentId, saved[1].id);
  assert.deepEqual((await current('deepseek')).accounts.map(a => a.quota?.value), [undefined, 0]);
  assert.deepEqual((await bridge.authAccountsQuota('deepseek')).map(a => a.quota?.value), [undefined, 0]);
  assert.equal(calls.length, 5, 'Opening the account panel reuses the live zero balance');
  status = 401;
  assert.equal((await bridge.modelQuota('deepseek', true)).authExpired, true);
  assert.equal((await bridge.authAccountsQuota('deepseek'))[1].quota.authExpired, true);
  status = 200;
  assert.equal((await bridge.modelQuota('deepseek', true)).value, 0);
  assert.ok(saved.every(a => a.credential === null), 'An optional lookup never writes a key back into a missing copy');

  input = 'step-fixture';
  await bridge.authLogin('stepfun', 'api_key');
  const activeStep = bridge.vault.list('stepfun')[0];
  Object.assign(activeStep, { credential: null, credentialLost: true });
  const beforeStep = calls.length;
  const step = (await bridge.authAccountsQuota('stepfun'))[0].quota;
  assert.equal(formatQuotaShort(step), '¥8 · Step Plan 61%');
  assert.equal(step.stepPlan.resetAt, 0);
  assert.equal((await bridge.modelQuota('stepfun')).stepPlan, undefined, 'Plan does not fund the PAYG model route');
  assert.deepEqual((await current('stepfun')).accounts[0].quota, step);
  assert.equal(calls.length, beforeStep + 2, 'Cold account lookup obtains both readings and warms the composer');
  assert.ok(calls.slice(beforeStep).every(([, token]) => token === 'Bearer step-fixture'));
  assert.equal(activeStep.credential, null);
  for (const key of ['$MY_API_KEY', '${MY_API_KEY}', '!read-key']) {
    bridge.vault.upsert('stepfun', { type:'api_key', key });
  }
  await bridge.authAccountsQuota('stepfun');
  assert.equal(calls.length, beforeStep + 2, 'Do not submit command or environment references as keys');
  const ready = Promise.withResolvers();
  bridge.onEvent((_channel, payload) => {
    if (payload.event?.phase === 'prompt') ready.resolve();
  });
  const login = bridge.authLogin('minimax', 'api_key');
  await ready.promise;
  await assert.rejects(bridge.authLogin('minimax-cn', 'api_key'), /待填写/);
  bridge.authPromptRespond('sk-api-login-fixture');
  await login;
  assert.ok((await current('minimax')).currentId);
  assert.equal((await current('minimax-cn')).accounts.length, 0);
  const lockedFile = path.join(alternate, 'locked-test.json');
  const locked = JSON.stringify({ version: 1, accounts: { deepseek: [{
    ...accounts[1], id: 'locked', credential: { __enc: 'v1', data: 'unavailable' },
  }] } });
  fs.writeFileSync(lockedFile, locked);
  bridge.vault = new HaloAuthVault(lockedFile, null, () => null);
  const beforeLocked = calls.length;
  assert.equal((await current('deepseek')).accounts[0].quota.value, 0);
  assert.deepEqual((await bridge.authAccountsQuota('deepseek')).map(a => a.quota.value), [0]);
  assert.equal(calls.length, beforeLocked, 'Same key in a locked vault uses the live cache even with a different row id');
  assert.equal(bridge.vault.find('deepseek','locked').credential, null);
  assert.equal(fs.readFileSync(lockedFile,'utf8'), locked);
  assert.equal(fs.readFileSync(path.join(fixture.agentDir, 'auth.json'), 'utf8'), '{}');
  assert.ok(fs.existsSync(path.join(alternate, 'auth.json')));
  assert.equal(fixture.networkRequests, 0);
  console.log(`PASS real Pi API key login and registry (${apiKeys.length} providers), saved accounts, profile separation, retries and links`);
} finally {
  await bridge?.dispose();
  fixture.restore();
}
