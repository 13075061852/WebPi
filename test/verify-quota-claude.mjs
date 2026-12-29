import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseClaudeQuotaHeaders } from '../src/main/quota/quota-claude.mjs';
import { isolatePi } from './helpers/isolated-real-pi.mjs';

const hour = 'anthropic-ratelimit-unified-5h-utilization';
const week = 'anthropic-ratelimit-unified-7d-utilization';
const hourReset = 'anthropic-ratelimit-unified-5h-reset';
const weekReset = 'anthropic-ratelimit-unified-7d-reset';
const quota = (...windows) => ({ kind: 'windows', windows });
const one = (label, remaining, resetAt = 0) => ({ label, remaining, resetAt });
const observed = Object.freeze({
  [week]: '0.7370692663445869',
  [weekReset]: '1764615600',
  [hour.toUpperCase()]: '0.018416969696969696',
  [hourReset]: '1764554400',
  'anthropic-ratelimit-unified-fallback-percentage': '0.2',
  'anthropic-organization-id': 'fixture-only',
});
for (const headers of [observed, new Headers(observed)]) {
  assert.deepEqual(parseClaudeQuotaHeaders(headers), quota(
    one('5h', 1 - 0.018416969696969696, 1764554400),
    one('7d', 1 - 0.7370692663445869, 1764615600)));
}

const ordinary = {
  'anthropic-ratelimit-requests-limit': '100',
  'anthropic-ratelimit-requests-remaining': '8',
  'anthropic-ratelimit-tokens-remaining': '5000',
  'anthropic-ratelimit-tokens-reset': '2026-10-12T06:30:00Z',
  'retry-after': '30',
};
for (const missing of [null, undefined, {}, ordinary, { [hourReset]: '1764554400' },
  { 'anthropic-ratelimit-unified-status': 'rejected', 'anthropic-ratelimit-unified-overage-utilization': '0.05' },
  { [hour]: '0.3', [hour.toUpperCase()]: '0.6' }]) {
  assert.equal(parseClaudeQuotaHeaders(missing), null);
}
for (const bad of ['', ' ', '-0.1', '12', '10%', '0x1', '0.1, 0.2', 'NaN', 'Infinity', '1e309', false, null, ['0.25']]) {
  assert.deepEqual(parseClaudeQuotaHeaders({ [hour]: bad, [week]: '0' }), quota(one('7d', 1)));
}
for (const reset of ['', 'invalid', '-30', '1764554400000', '1764554400.9', '2026-10-12T06:30:00Z']) {
  assert.deepEqual(parseClaudeQuotaHeaders({ [hour]: '1.00', [hourReset]: reset }), quota(one('5h', 0)));
}
assert.deepEqual(parseClaudeQuotaHeaders({ [week]: ' 1e-5 ' }), quota(one('7d', 1 - 0.00001)));

// Exercise the installed Pi adapter with a mocked transport, including its error-response callback.
const isolated = isolatePi('quota-claude');
const realNow = Date.now;
let bridge;
try {
  const { PiBridge, HaloStore } = await import('../src/main/pi-bridge.mjs');
  bridge = new PiBridge(new HaloStore(path.join(isolated.fixture, 'settings.json')));
  await bridge.start(isolated.project);
  const { agent } = bridge.session;
  const live = credential => fs.writeFileSync(path.join(isolated.agentDir, 'auth.json'), JSON.stringify({ anthropic: credential }));
  const a = { type: 'oauth', access: 'offline-a', refresh: 'a', expires: Date.now() + 3600000 };
  const b = { ...a, access: 'offline-b', refresh: 'b' };
  const saved = bridge.vault.upsert('anthropic', a);
  bridge.vault.upsert('anthropic', b);
  live(a);
  const { anthropicProvider } = await import('@earendil-works/pi-ai/providers/anthropic');
  const { streamSimple } = await import('@earendil-works/pi-ai/api/anthropic-messages');
  const model = anthropicProvider().getModels()[0];
  const read = () => bridge.modelQuota('anthropic', true);
  const empty = { kind: 'context' };
  assert.deepEqual(await read(), empty);
  for (const status of [200, 429]) {
    const calls = [];
    const body = status === 200
      ? 'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n'
      : '{"type":"error","error":{"type":"rate_limit_error","message":"fixture"}}';
    const result = await streamSimple(model, { messages: [{ role: 'user', content: 'fixture' }] }, {
      apiKey: 'fixture', maxRetries: 0,
      fetch: async () => new Response(body, { status, headers: {
        'content-type': status === 200 ? 'text/event-stream' : 'application/json',
        [hour]: status === 200 ? '0.25' : '1',
      } }),
      onPayload: (payload, model) => {
        calls.push(['request', model.provider]);
        return agent.onPayload(payload, model);
      },
      onResponse: (response, model) => {
        calls.push(['response', model.provider, response.status, parseClaudeQuotaHeaders(response.headers)]);
        return agent.onResponse(response, model);
      },
    }).result();
    assert.deepEqual(calls, [
      ['request', 'anthropic'],
      ['response', 'anthropic', status, quota(one('5h', status === 200 ? 0.75 : 0))],
    ]);
    assert.equal(result.stopReason, status === 200 ? 'stop' : 'error');
    const data = quota(one('5h', status === 200 ? .75 : 0));
    assert.deepEqual(await read(), data);
    const rows = await bridge.authAccountsQuota('anthropic');
    for (const row of rows) assert.deepEqual(row.quota, row.id === saved.id ? data : null);
    const provider = (await bridge.authProviders()).find(row => row.id === 'anthropic');
    assert.deepEqual(provider.accounts.find(row => row.id === saved.id).quota, data);
  }
  await agent.onPayload({}, model);
  live(b);
  const response = { status: 200, headers: { [hour]: '.5' } };
  await agent.onResponse(response, model);
  assert.deepEqual(await read(), empty, 'A late response must not populate another account');
  for (const other of [{ ...model, provider: 'another' }, { ...model, baseUrl: 'https://api.anthropic.com.invalid' }]) {
    await agent.onPayload({}, other);
    await agent.onResponse(response, other);
    assert.deepEqual(await read(), empty);
  }
  live({ type: 'api_key', key: 'offline' });
  await agent.onPayload({}, model);
  await agent.onResponse(response, model);
  assert.deepEqual(await read(), empty, 'API key throughput is not a subscription');
  live(a);
  await agent.onPayload({}, model);
  await agent.onResponse({ status: 401, headers: { [hour]: '0' } }, model);
  assert.deepEqual(await read(), empty, 'An auth failure clears previous readings');
  const now = realNow(), reset = Math.floor(now / 1000) + 60;
  await agent.onPayload({}, model);
  await agent.onResponse({ status: 200, headers: { [hour]: '.25', [hourReset]: String(reset), [week]: '.5' } }, model);
  assert.deepEqual(await read(), quota(one('5h', .75, reset), one('7d', .5)));
  Date.now = () => now + 61_000;
  assert.deepEqual(await read(), quota(one('7d', .5)));
  Date.now = () => now + 16 * 60_000;
  assert.deepEqual(await read(), empty, 'Older responses must not remain live indefinitely');
  assert.equal(isolated.networkRequests, 0);
} finally {
  Date.now = realNow;
  await bridge?.dispose();
  isolated.restore();
}
console.log('PASS Claude subscription response windows, invalid or absent headers, Pi success and 429 callbacks');
