import assert from 'node:assert/strict';
import { quotaAuthExpired, quotaFailure } from '../src/main/quota/quota-auth.mjs';
import { fetchKimiQuota } from '../src/main/quota/quota-kimi.mjs';

const oauth = { type: 'oauth', access: 'fixture-access', refresh: 'fixture-refresh' };
const apiKey = { type: 'api_key', key: 'fixture-key' };
const query = (data, cred = oauth, status = 200) => fetchKimiQuota(cred, async (url, init) => {
  assert.equal(url, 'https://api.kimi.com/coding/v1/usages');
  assert.equal(init.method ?? 'GET', 'GET');
  assert.equal(init.body, undefined);
  assert.equal(init.redirect, 'error');
  assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual(init.headers, {
    Authorization: cred === oauth ? 'Bearer fixture-access' : 'Bearer fixture-key',
    Accept: 'application/json',
  });
  return new Response(JSON.stringify(data), { status });
});

const full = await query({
  usages: {
    limit_5h: { used_ratio: 0.25, reset_time: '2026-09-11T18:00:00.999Z' },
    limit_7d: { used_ratio: '0.5', reset_time: '2026-09-17T08:00:00+08:00' },
    limit_month_total: { used_ratio: 1, reset_time: '2026-10-01T00:00:00Z' },
    limit_month_code: { used_ratio: 0.1 },
  },
  usage: { used: 0, limit: 100 },
});
assert.deepEqual(full, { kind: 'windows', windows: [
  { label: '5h', remaining: .75, resetAt: Date.UTC(2026, 8, 11, 18) / 1000 },
  { label: '7d', remaining: .5, resetAt: Date.UTC(2026, 8, 17) / 1000 },
  { label: '月', remaining: 0, resetAt: Date.UTC(2026, 9, 1) / 1000 },
] });
assert.deepEqual(await query({ usages: {
  limit_5h: { used_ratio: 0, reset_time: 'unknown' },
  limit_7d: { used_ratio: 1.1 },
  limit_month_total: { used_ratio: '' },
} }, apiKey), { kind: 'windows', windows: [
  { label: '5h', remaining: 1, resetAt: 0 },
  { label: '7d', remaining: 0, resetAt: 0 },
] });

assert.deepEqual(await query({
  usage: { limit: '200', used: '50', resetTime: '2026-09-17T00:00:00Z' },
  limits: [
    null,
    { window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' }, detail: { limit: 400, remaining: '100' } },
    { window: { duration: 5, timeUnit: 'HOUR' }, detail: { limit: 0 } },
    { limit: 10, remaining: 0 },
  ],
}, apiKey), { kind: 'windows', windows: [
  { label: '5h', remaining: .25, resetAt: 0 },
  { label: '7d', remaining: .75, resetAt: Date.UTC(2026, 8, 17) / 1000 },
] });
assert.deepEqual((await query({
  limits: [{ timeUnit: 'HOUR', duration: '5', limit: 10, used: '13' }],
})).windows, [{ label: '5h', remaining: 0, resetAt: 0 }]);

assert.deepEqual((await query({
  usages: { limit_month_total: { used_ratio: 1 } },
  boosterWallet: { balance: { type: 'BOOSTER', amount: '200000000', amountLeft: '50000000' } },
})).windows, [{ label: '月', remaining: 0, resetAt: 0 }, { label: '加量包', remaining: .25, resetAt: 0 }]);
for (const data of [null, {}, { usage: { limit: 10 } }, { usage: { used: 2 } },
  { boosterWallet: { balance: { type: 'BOOSTER', amount: 20 } } },
  { boosterWallet: { balance: { type: 'OTHER', amount: 20, amountLeft: 10 } } },
  { usages: { limit_month_code: { used_ratio: 0.1 } } },
  ...[null, ' ', 'foo', 'Infinity', -1, '0x1', false, []].map(used_ratio => ({ usages: { limit_5h: { used_ratio } } }))]) {
  await assert.rejects(query(data), /额度数据缺失/);
}
await assert.rejects(fetchKimiQuota(oauth, async () => new Response('bad json')), /额度数据缺失/);
for (const cred of [null, {}, { type: 'api_key', key: ' ' }, { type: 'oauth', refresh: 'only' },
  { type: 'api_key', key: 'line\nbreak' }, { type: 'oauth', key: 'wrong-field' }]) {
  await assert.rejects(fetchKimiQuota(cred, () => assert.fail('Missing credential sent')), quotaAuthExpired);
}
for (const [status, code, expired] of [[401, 'denied', true], [403, 'invalid_token', true],
  [403, 'forbidden', false], [429, 'invalid_token', false], [503, 'invalid_token', false]]) {
  await assert.rejects(query({ error: { code, message: 'fixture-access' } }, oauth, status), error => {
    assert.doesNotMatch(error.message + JSON.stringify(error), /fixture-access/);
    assert.equal(quotaAuthExpired(error), expired);
    assert.deepEqual(quotaFailure(error, 'windows', full),
      expired ? { kind: 'windows', error: true, authExpired: true } : full);
    return true;
  });
}
console.log('PASS Kimi Code OAuth/API key, quota windows, legacy counts, invalid data and auth errors');
