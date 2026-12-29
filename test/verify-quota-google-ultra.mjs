import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isolatePi } from './helpers/isolated-real-pi.mjs';
import { quotaAuthExpired, quotaFailure } from '../src/main/quota/quota-auth.mjs';
import { fetchGoogleUltraQuota } from '../src/main/quota/quota-google-ultra.mjs';

const cred = {
  type: 'oauth', access: 'fixture-access', refresh: 'fixture-refresh', dpopKey: { d: 'fixture-private' },
  expires: Date.now() + 3600_000, baseUrl: 'https://non-google.invalid',
};
const query = (body, status = 200) => fetchGoogleUltraQuota(cred, async (url, init) => {
  assert.equal(url, 'https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota');
  assert.equal(init.method, 'GET');
  assert.equal(init.body, undefined);
  assert.equal(init.redirect, 'error');
  assert.equal(init.credentials, 'omit');
  assert.equal(init.cache, 'no-store');
  assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual(Object.keys(init.headers).sort(), ['Accept', 'Authorization', 'User-Agent']);
  assert.equal(init.headers.Authorization, 'Bearer ' + cred.access);
  assert.equal(init.headers.Accept, 'application/json');
  assert.match(init.headers['User-Agent'], /^Pi-Halo\/\d+\.\d+\.\d+/);
  return new Response(JSON.stringify(body), { status });
});

const monthly = (remaining, resetAt = 0) => ({ kind: 'windows', windows: [{ label: '月度', remaining, resetAt }] });
const modelUsages = [
  { modelId: 'gemini-4-hydrogen', usedPercentage: 24.5, token: cred.access },
  { modelId: 'models/gemini-4-carbon', usedPercentage: 75.5 },
  { modelId: 'gemini-4-neon', usedPercentage: 0 },
  { modelId: 'bad value', usedPercentage: 20 },
  { modelId: '<svg>', usedPercentage: 100 },
  { modelId: cred.access, usedPercentage: 79 },
  { modelId: 'x'.repeat(161), usedPercentage: 30 },
  { modelId: 'no-percentage' }, null, {}, false,
  ...[-1, 101, '9', null, false].map(usedPercentage => ({ modelId: 'gemini', usedPercentage })),
];
const reading = await query({
  remainingPercentage: 62.5, resetTime: '2027-01-01T08:00:00.500+08:00', modelUsages, accountInfo: cred,
});
assert.deepEqual(reading, {
  ...monthly(.625, Date.UTC(2027, 0, 1) / 1000),
  modelUsages: [
    { modelId: 'models/gemini-4-carbon', usedPercentage: 75.5 },
    { modelId: 'gemini-4-hydrogen', usedPercentage: 24.5 },
  ],
});
assert.deepEqual(await query({ remainingPercentage: 100, modelUsages }), monthly(1));
assert.deepEqual(await query({ remainingPercentage: 0, modelUsages: {} }), monthly(0));
assert.deepEqual(await query({ remainingPercentage: 1 }), monthly(.01));
for (const resetTime of [undefined, false, 'invalid', 1798761600, '2027-01-01T00:00:00', '2027-01-01']) {
  assert.deepEqual(await query({ remainingPercentage: 50, resetTime }), monthly(.5));
}
for (const body of [null, {}, { modelUsages }, { quotaItems: [] },
  ...[-1, 101, 1e9, '0', '10%', '', null, true, []].map(remainingPercentage => ({ remainingPercentage })),
]) await assert.rejects(query(body), /额度数据缺失/);
await assert.rejects(fetchGoogleUltraQuota(cred, async () => new Response('<html>')), /额度数据缺失/);

const noRequest = () => assert.fail('No quota request without a valid OAuth access token');
for (const value of [undefined, null, {}, { type: 'api_key', key: 'test', access: 'test' }, { access: 'test' }, { ...cred, access: 'AIza-fixture' }]) {
  assert.equal(await fetchGoogleUltraQuota(value, noRequest), null);
}
for (const access of [null, undefined, false, '', ' ', 'a\nb', 'a\rb', 'a\0b']) {
  await assert.rejects(fetchGoogleUltraQuota({ ...cred, access }, noRequest), quotaAuthExpired);
}
await assert.rejects(fetchGoogleUltraQuota({ ...cred, expires: 1 }, noRequest), quotaAuthExpired);
await assert.rejects(fetchGoogleUltraQuota(cred, async () => { throw Error('Timeout ' + cred.access); }), error => {
  assert.equal(quotaAuthExpired(error), false);
  assert.ok(!String(error).includes(cred.access));
  return true;
});

for (const [status, message, expired] of [
  [401, 'unauthorized', true], [403, 'invalid_token', true], [403, 'permission denied', false],
  [302, 'redirect', false], [429, 'invalid_token', false], [503, 'invalid_token', false],
]) {
  await assert.rejects(query({ error: { message: message + ' ' + cred.access } }, status), error => {
    assert.equal(quotaAuthExpired(error), expired);
    assert.ok(!(String(error) + JSON.stringify(error)).includes(cred.access));
    assert.deepEqual(quotaFailure(error, 'windows', reading), expired ? { kind: 'windows', error: true, authExpired: true } : reading);
    return true;
  });
}
// Verify the app's own provider in the real Pi runtime, without contacting Google.
const isolated = isolatePi('ultra-quota');
let bridge;
try {
  const id = 'google-ai-ultra';
  const clientId = 'offline-test.apps.googleusercontent.com';
  process.env.PI_HALO_GOOGLE_ULTRA_CLIENT_ID = clientId;
  process.env.PI_HALO_GOOGLE_ULTRA_CLIENT_SECRET = 'local-client-fixture';
  const { PiBridge, HaloStore } = await import('../src/main/pi-bridge.mjs');
  bridge = new PiBridge(new HaloStore(path.join(isolated.fixture, 'settings.json')));
  await bridge.start(isolated.project);
  const providers = await bridge.authProviders();
  const ultra = providers.find(p => p.id === id);
  assert.equal(ultra.name, 'Google AI Ultra plan');
  assert.ok(ultra.subscription && ultra.canOAuth && !ultra.canApiKey);
  const key = providers.find(p => p.id === 'google');
  assert.ok(key.canApiKey && !key.canOAuth);
  const oauth = bridge.modelRuntime.getProvider(id).auth.oauth;
  const grant = { ...cred, haloUltraClientId: clientId };
  const auth = await oauth.toAuth(grant);
  assert.equal(auth.headers.Authorization, 'Bearer ' + cred.access);
  assert.match(auth.headers['User-Agent'], /^Pi-Halo\//);
  await assert.rejects(oauth.toAuth(cred), quotaAuthExpired);
  const file = path.join(isolated.agentDir, 'auth.json');
  const live = value => fs.writeFileSync(file, JSON.stringify({ [id]: value }));
  live(cred);
  assert.deepEqual(await bridge.modelQuota(id, true), { kind: 'context' });
  assert.match((await bridge.authProviders()).find(p => p.id === id).quotaNotice, /其他应用/);
  assert.equal(isolated.networkRequests, 0);
  const blocked = bridge.vault.upsert(id, { ...cred, access: 'unrelated', expires: 1 });
  const account = bridge.vault.upsert(id, grant);
  const other = bridge.vault.upsert(id, { ...grant, access: 'other-token', refresh: 'other-refresh' });
  live(grant);
  const calls = [];
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota');
    const token = init.headers.Authorization;
    calls.push(token);
    return Response.json({ remainingPercentage: token === 'Bearer other-token' ? 38 : 68 });
  };
  assert.deepEqual(await bridge.modelQuota(id), monthly(.68));
  const results = new Map((await bridge.authAccountsQuota(id)).map(row => [row.id, row.quota]));
  assert.deepEqual(results.get(account.id), monthly(.68));
  assert.deepEqual(results.get(other.id), monthly(.38));
  assert.equal(results.get(blocked.id), null);
  live({ ...grant, haloUltraClientId: 'other-client' });
  assert.deepEqual(await bridge.modelQuota(id, true), { kind: 'context' });
  delete process.env.PI_HALO_GOOGLE_ULTRA_CLIENT_SECRET;
  live(grant);
  assert.deepEqual(await bridge.modelQuota(id, true), { kind: 'context' });
  const unavailable = (await bridge.authProviders()).find(p => p.id === id);
  assert.match(unavailable.quotaNotice, /独立授权/);
  assert.ok(unavailable.accounts.every(row => !row.quota));
  assert.deepEqual(calls, ['Bearer ' + cred.access, 'Bearer other-token']);
} finally {
  await bridge?.dispose();
  isolated.restore();
}
console.log('PASS Google AI Ultra subscription, per-account monthly allowance, model shares, API key and client isolation');
