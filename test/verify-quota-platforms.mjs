import assert from 'node:assert/strict';
import { quotaAuthExpired } from '../src/main/quota/quota-auth.mjs';
import { fetchProviderQuota } from '../src/main/quota/quota-providers.mjs';

const key = value => ({ type: 'api_key', key: value });
const reply = (url, body, status = 200) => ({ url, body, status });

// Check the wire contract outside the fetch mock, even when an adapter catches errors.
async function query(provider, credential, ...responses) {
  const requests = [];
  const fetchImpl = async (url, init) => {
    const fixture = responses[requests.length];
    requests.push({ url: String(url), method: init.method ?? 'GET', redirect: init.redirect,
      authorization: new Headers(init.headers).get('authorization') });
    return Response.json(fixture?.body ?? {}, { status: fixture?.status ?? 500 });
  };
  try {
    return await fetchProviderQuota(provider, credential, { fetchImpl });
  } finally {
    assert.deepEqual(requests, responses.map(({ url }) => ({
      url, method: 'GET', redirect: 'error', authorization: 'Bearer ' + (credential.access ?? credential.key),
    })), provider);
  }
}

function balance(q, value, currency = 'USD') {
  assert.equal(q.kind, 'balance');
  assert.equal(q.currency, currency);
  assert.equal(q.value, value);
}

function windows(q, expected) {
  assert.equal(q.kind, 'windows');
  assert.deepEqual(q.windows.map(w => w.label), expected.map(([label]) => label));
  for (const [i, [label, remaining, resetAt]] of expected.entries()) {
    assert.ok(Math.abs(q.windows[i].remaining - remaining) < 1e-9, label + ' remaining');
    if (resetAt !== undefined) assert.equal(q.windows[i].resetAt, resetAt, label + ' reset');
  }
}

// MiniMax M Plan usage-rules and MiniMax-AI/cli test/sdk/quota.test.ts.
const success = { status_code: 0, status_msg: 'success' };
const general = {
  model_name: 'general',
  current_interval_used_percent: '8%', current_interval_total_percent: '100%',
  current_interval_status: 1, end_time: 1796731215319,
  current_weekly_used_percent: '19%', current_weekly_total_percent: '100%',
  current_weekly_status: 1, weekly_end_time: 1797274352477,
};
for (const [provider, region, currency] of [['minimax', 'io', 'USD'], ['minimax-cn', 'cn', 'CNY']]) {
  const base = 'https://api.minimax.' + region;
  const wallet = amount => query(provider, key('sk-api-fixture'), reply(base + '/account/query_balance', {
    base_resp: success, available_amount: amount, cash_balance: '0.00', voucher_balance: amount,
    credit_balance: '0.00', owed_amount: '0.00',
  }));
  balance(await wallet('98.00'), 98, currency);
  balance(await wallet('0.00'), 0, currency);
  const plan = body => query(provider, key('sk-cp-fixture'),
    reply(base + '/backend/account/token_plan/remains_percent', body));
  windows(await plan({ base_resp: success, model_remains: [general] }),
    [['5h', .92, 1796731215], ['7d', .81, 1797274352]]);
  windows(await plan({ base_resp: success, model_remains: [{
    ...general, current_interval_status: 3, current_weekly_status: 2, current_weekly_used_percent: '100%',
  }] }), [['7d', 0, 1797274352]]);
  assert.equal(await plan({ base_resp: { status_code: 1003 } }), null);
  await assert.rejects(plan({ base_resp: { status_code: 1016 } }), quotaAuthExpired);
}

// mimo.mi.com/docs/en-US/api/asset/{balance-get,credits-get}. Period times are UTC.
const mimo = frozen => query('xiaomi', key('sk-fixture'), reply('https://api.xiaomimimo.com/v1/platform/balance', {
  object: 'balance', is_available: Number(frozen) < 500.50,
  balance_infos: [{ currency: 'CNY', cash_balance: '100.50', gift_balance: '20.00',
    frozen_balance: frozen, credit_limit: '500.00', credit_available: '380.00', total_available: '500.50' }],
}));
balance(await mimo('10.25'), 490.25, 'CNY');
balance(await mimo('500.50'), 0, 'CNY');
for (const region of ['cn', 'sgp', 'ams']) {
  const provider = 'xiaomi-token-plan-' + region;
  const url = 'https://token-plan-' + region + '.xiaomimimo.com/v1/platform/token_plan';
  const plan = remaining => query(provider, key('tp-fixture'), reply(url, {
    object: 'token_plan', plan_code: 'pro', auto_renew: false, claw_enabled: false,
    period: { start_at: '2026-09-21 23:59:59', end_at: '2027-09-21 23:59:59' },
    quota: { total_credits: 10000000, used_credits: 10000000 - remaining, remaining_credits: remaining },
  }));
  const reset = Date.UTC(2027, 8, 21, 23, 59, 59) / 1000;
  windows(await plan(8500000), [['套餐', .85, reset]]);
  windows(await plan(0), [['套餐', 0, reset]]);
  assert.equal(await query(provider, key('ttp-team-fixture')), null);
}

// opencode.ai/docs/console/go reports used percentages, including exhausted windows.
const go = reply('https://opencode.ai/inference/go/v1/usage', { usage: {
  rolling: { status: 'ok', percent: 30, resetsAt: '2026-11-21T15:00:00.000Z' },
  weekly: { status: 'rate-limited', percent: 100, resetsAt: '2026-11-23T00:00:00.000Z' },
  monthly: { status: 'ok', percent: 50, resetsAt: '2026-12-01T00:00:00.000Z' },
} });
windows(await query('opencode-go', key('oc_sk_fixture'), go), [
  ['5h', .7, Date.UTC(2026, 10, 21, 15) / 1000],
  ['7d', 0, Date.UTC(2026, 10, 23) / 1000],
  ['月', .5, Date.UTC(2026, 11, 1) / 1000],
]);

const hf = (body, status) => query('huggingface', key('hf_fixture'),
  reply('https://huggingface.co/api/settings/billing/credits', body, status));
balance(await hf({ balanceUsd: 5.25, balances: [{ type: 'included', balanceUsd: 2 }] }), 5.25);
balance(await hf({ balanceUsd: 0, balances: [] }), 0);
await assert.rejects(hf({}, 401), quotaAuthExpired);
await assert.rejects(hf({}, 429), error => !quotaAuthExpired(error));

// vercel.com/docs/ai-gateway/sdks-and-apis/rest-api excludes Token Pass from balance.
const gateway = body => query('vercel-ai-gateway', key('vck_fixture'),
  reply('https://ai-gateway.vercel.sh/v1/credits', body));
const credits = await gateway({
  balance: '95.50', total_used: '4.50',
  token_pass: { remaining: '12.34', resets_at: '2026-12-01T00:00:00.000Z',
    window: { limit: '4.00', used: '1.25', started_at: '2026-11-15T12:00:00.000Z', resets_at: '2026-11-15T17:00:00.000Z' } },
});
balance(credits, 95.50);
assert.equal(credits.pass.remaining, 12.34);
const empty = await gateway({ balance: '0', token_pass: { remaining: '0', window: null } });
balance(empty, 0);
assert.equal(empty.pass.remaining, 0);
assert.notEqual((await gateway({ balance: '10', token_pass: { remaining: null } })).pass?.remaining, 0);

// openrouter.ai/docs/api_reference/limits distinguishes account credits and per-key limits.
const routerCredits = 'https://openrouter.ai/api/v1/credits';
const routerKey = key('sk-or-fixture');
const oauth = { type: 'oauth', access: 'fixture-access', refresh: 'fixture-refresh' };
balance(await query('openrouter', routerKey, reply(routerCredits, { data: { total_credits: 100, total_usage: 25 } })), 75);
for (const [credential, remaining] of [[routerKey, 0], [oauth, 12.5]]) {
  const q = await query('openrouter', credential, reply(routerCredits, {}, 403),
    reply('https://openrouter.ai/api/v1/key', { data: { limit: 50, limit_remaining: remaining } }));
  balance(q, remaining);
  assert.equal(q.label, 'Key 额度');
}
await assert.rejects(query('openrouter', routerKey, reply(routerCredits, {}, 401)), quotaAuthExpired);
await assert.rejects(query('openrouter', routerKey, reply(routerCredits, { data: { total_credits: 20 } })), /额度/);
assert.equal(await query('openrouter', routerKey, reply(routerCredits, {}, 403),
  reply('https://openrouter.ai/api/v1/key', { data: { limit_remaining:null } })), null);
const regular = key('fixture');
balance(await query('novita', regular, reply('https://api.novita.ai/openapi/v1/billing/balance/detail',
  { availableBalance:'1000000', cashBalance:'800000' })), 100);
balance(await query('aimlapi', regular, reply('https://api.aimlapi.com/v2/billing',
  { current_balance:0.004, currency:'USD' })), 0.004);
for (const [id, region, currency] of [['moonshotai','ai','USD'], ['moonshotai-cn','cn','CNY']]) {
  const url = 'https://api.moonshot.' + region + '/v1/users/me/balance';
  balance(await query(id, regular, reply(url, { data:{ available_balance:11, voucher_balance:10, cash_balance:1 } })), 11, currency);
}
for (const invalid of [null, false, {}, '', '  ', 'invalid']) {
  await assert.rejects(query('deepseek', regular, reply('https://api.deepseek.com/user/balance',
    { balance_infos:[{ total_balance:invalid, currency:'CNY' }] })), /额度/);
}
for (const [id, host] of [['zai','api.z.ai'], ['zai-coding-cn','open.bigmodel.cn']]) {
  const limits = [{ type:'TOKENS_LIMIT', percentage:12 }, { type:'TIME_LIMIT', percentage:100 },
    { type:'TOKENS_LIMIT', unit:6, number:1, percentage:90, nextResetTime:1797274352477 }];
  for (const body of [{ limits }, { data:{ limits } }]) {
    const quota = await fetchProviderQuota(id, regular, { fetchImpl:async (url, init) => {
      assert.equal(url, 'https://' + host + '/api/monitor/usage/quota/limit');
      assert.equal(init.headers.Authorization, regular.key);
      return Response.json(body);
    } });
    windows(quota, [['5h', .88], ['周', .1, 1797274352]]);
  }
}
console.log('PASS provider balance and subscription fixtures, regions, zeroes, permissions and credential handling');
