import assert from 'node:assert/strict';
import { quotaAuthExpired, quotaFailure } from '../src/main/quota/quota-auth.mjs';
import { fetchCopilotQuota } from '../src/main/quota/quota-copilot.mjs';

const github = { type: 'oauth', refresh: 'fixture-github', access: 'fixture-inference', expires: 1 };
const tenant = { ...github, enterpriseUrl: 'example-co.ghe.com', refresh: 'fixture-tenant' };
const noRequest = () => assert.fail('unexpected quota request');
const query = (body, cred = github, status = 200) => fetchCopilotQuota(cred, async (url, init) => {
  const host = cred === tenant ? 'api.example-co.ghe.com' : 'api.github.com';
  assert.equal(url, 'https://' + host + '/copilot_internal/user');
  assert.equal(init.method ?? 'GET', 'GET');
  assert.equal(init.body, undefined);
  assert.equal(init.credentials, 'omit');
  assert.equal(init.redirect, 'error');
  assert.equal(init.cache, 'no-store');
  assert.ok(init.signal instanceof AbortSignal);
  assert.equal(init.headers.Authorization, 'Bearer ' + cred.refresh);
  assert.equal(init.headers.Accept, 'application/json');
  assert.ok(!JSON.stringify(init.headers).includes(cred.access));
  return new Response(JSON.stringify(body), { status });
});

// A short-lived inference token can expire while the GitHub token remains valid.
const metered = await query({
  token_based_billing: true, quota_reset_date_utc: '2027-01-01T00:00:00Z',
  quota_snapshots: {
    premium_interactions: {
      percent_remaining: 62.5, entitlement: 1500, quota_reset_at: 1800000000,
      unlimited: false, has_quota: false, remaining: 937,
    },
    chat: { unlimited: true, percent_remaining: 100 },
    completions: { unlimited: true, percent_remaining: 0 },
  },
});
assert.deepEqual(metered, { kind: 'windows', windows: [
  { label: 'AI 积分', remaining: 0.625, resetAt: 1800000000 },
] });
const premium = (snapshot) => ({ quota_snapshots: { premium_interactions: snapshot } });
assert.deepEqual(await query({
  ...premium({ entitlement: '300', quota_remaining: '37.5', remaining: 37, quota_reset_at: 0 }),
  quota_reset_date_utc: '2026-09-01T01:00:00Z', quota_reset_date: '2026-08-31',
}), { kind: 'windows', windows: [
  { label: '高级请求', remaining: 0.125, resetAt: Date.UTC(2026, 8, 1, 1) / 1000 },
] });
assert.deepEqual(await query({
  ...premium({ entitlement: 300, remaining: 0, token_based_billing: true }),
  copilot_plan: 'business', quota_reset_date: '2026-12-01',
}, tenant), { kind: 'windows', windows: [
  { label: 'AI 积分', remaining: 0, resetAt: Date.UTC(2026, 11, 1) / 1000 },
] });

// Free accounts can have independent chat and completion allowances. The
// zero-entitlement premium placeholder is not a third, exhausted allowance.
assert.deepEqual(await query({
  token_based_billing: true,
  quota_snapshots: {
    premium_interactions: { entitlement: 0, percent_remaining: 0 },
    chat: { entitlement: 200, percent_remaining: '75', has_quota: false },
    completions: { entitlement: 2000, percent_remaining: 0 },
  },
}), { kind: 'windows', windows: [
  { label: '对话', remaining: 0.75, resetAt: 0 },
  { label: '代码补全', remaining: 0, resetAt: 0 },
] });
const legacy = {
  monthly_quotas: { chat: 50, completions: 2000 },
  limited_user_quotas: { chat: 30, completions: 0 },
  limited_user_reset_date: '2026-12-01',
};
assert.deepEqual(await query(legacy), { kind: 'windows', windows: [
  { label: '对话', remaining: 0.6, resetAt: Date.UTC(2026, 11, 1) / 1000 },
  { label: '代码补全', remaining: 0, resetAt: Date.UTC(2026, 11, 1) / 1000 },
] });
assert.equal(await query({
  ...legacy, quota_snapshots: { chat: { unlimited: true }, completions: { unlimited: true } },
}), null);

for (const body of [
  { copilot_plan: 'business', token_based_billing: true },
  { copilot_plan: 'business', ...premium({ percent_remaining: 100, credits_used: 42 }) },
  { copilot_plan: 'enterprise', ...premium({ entitlement: 0, percent_remaining: 100 }) },
  { access_type_sku: 'subscription_ended', ...premium({ entitlement: 300, remaining: 300 }) },
  premium({ unlimited: true, credits_used: 300, percent_remaining: 100 }),
  premium({ token_based_billing: true, credits_used: 0, overage_count: 3, entitlement: 1500, percent_remaining: 100 }),
  premium({ entitlement: 300, percent_remaining: 101 }),
  premium({ entitlement: 'unknown', percent_remaining: 100 }),
  premium({ entitlement: 300, percent_remaining: null, remaining: '' }),
  premium({ entitlement: 300, remaining: false }),
]) assert.equal(await query(body), null);

for (const enterpriseUrl of [
  'ghe.com', 'evil.com', 'github.com.evil.test', 'a.ghe.com.evil.test', 'a.b.ghe.com',
  'https://user@a.ghe.com', 'http://a.ghe.com', 'a.ghe.com:8443', 'a.ghe.com/path',
  'https://github.com?host=evil.test', 'a.ghe.com#fragment', 'a.ghe.com\n', [], {},
]) assert.equal(await fetchCopilotQuota({ ...github, enterpriseUrl }, noRequest), null);
assert.equal(await fetchCopilotQuota({ type: 'api_key', key: 'fixture-key' }, noRequest), null);
for (const refresh of [null, undefined, '', ' ', 'token\ninjection', 'token\0injection']) {
  await assert.rejects(fetchCopilotQuota({ ...github, refresh }, noRequest), quotaAuthExpired);
}

for (const [status, message, expired] of [
  [401, 'Bad credentials', true], [403, 'The access token expired', true],
  [403, 'Organization policy', false], [429, 'invalid_token', false],
  [502, 'invalid_token', false], [302, 'Moved', false],
]) {
  await assert.rejects(query({ message: message + ' ' + github.refresh }, github, status), error => {
    assert.equal(quotaAuthExpired(error), expired);
    assert.ok(!(String(error) + JSON.stringify(error)).includes(github.refresh));
    assert.deepEqual(quotaFailure(error, 'windows', metered),
      expired ? { kind: 'windows', error: true, authExpired: true } : metered);
    return true;
  });
}
await assert.rejects(query({}), /额度数据缺失/);
await assert.rejects(fetchCopilotQuota(github, async () => new Response('<html>')), /额度数据缺失/);
console.log('GitHub Copilot quota mocks passed');
