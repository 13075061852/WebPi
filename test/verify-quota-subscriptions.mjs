import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isolatePi } from './helpers/isolated-pi.mjs';

const fixture = isolatePi('halo-subscription-quota-');
const original = { fetch: globalThis.fetch, now: Date.now, offline: process.env.PI_OFFLINE };
process.env.PI_OFFLINE = '1';
const { PiBridge, HaloStore } = await import('../src/main/pi-bridge.mjs');
const bridge = new PiBridge(new HaloStore(path.join(fixture.dir, 'settings.json')));
const authFile = path.join(fixture.dir, '.pi', 'agent', 'auth.json');
const read = () => fs.existsSync(authFile) ? JSON.parse(fs.readFileSync(authFile, 'utf8')) : {};
const write = (id, credential) => fs.writeFileSync(authFile, JSON.stringify({ ...read(), [id]: credential }));
const capture = (id, credential, label) => {
  write(id, credential);
  return bridge.authAccountCapture(id, label);
};
const kimi = 'kimi-coding', copilot = 'github-copilot';
const urls = {
  [kimi]: 'https://api.kimi.com/coding/v1/usages',
  [copilot]: 'https://api.github.com/copilot_internal/user',
};
let now = original.now();
Date.now = () => now;
const oauth = (access, refresh, expires = now + 3600000) => ({ type: 'oauth', access, refresh, expires });
const apiKey = key => ({ type: 'api_key', key });
const rotations = [], calls = [];
const nextCredentials = new Map();
bridge.modelRuntime = {
  credentials: {
    async modify(id, update) {
      const next = await update(read()[id]);
      write(id, next);
      return next;
    },
  },
  refresh: async () => {},
  getProviders: () => [kimi, copilot, 'anthropic', 'google-ai-ultra'].map(id => ({
    id, auth: { oauth: { async refresh(current) {
      rotations.push([id, current.refresh]);
      const fresh = nextCredentials.get(current.refresh);
      if (!fresh) throw Error('Unexpected token refresh');
      nextCredentials.delete(current.refresh);
      return fresh;
    } } },
  })),
};

const kimiBody = used => ({ usages: { limit_5h: { used_ratio: used }, limit_7d: { used_ratio: 0.5 } } });
const copilotBody = remaining => ({
  token_based_billing: true,
  quota_snapshots: { premium_interactions: {
    entitlement: 1500, percent_remaining: remaining, unlimited: false, has_quota: false, quota_reset_at: 1800000000,
  } },
});
const replies = new Map([
  ['kimi-home-2', kimiBody(.25)], ['kimi-work-2', kimiBody(.75)], ['kimi-key', kimiBody(0)],
  ['github-home', copilotBody(62.5)], ['github-work', copilotBody(10)],
]);
const failures = new Map();
globalThis.fetch = async (url, init) => {
  const auth = new Headers(init.headers).get('authorization');
  calls.push([String(url), auth]);
  const token = auth?.slice('Bearer '.length);
  const status = failures.get(token) ?? 200;
  const body = status === 200 ? replies.get(token) : { error: 'request rejected' };
  return new Response(JSON.stringify(body), { status });
};

// Check outside fetch: the bridge deliberately catches network exceptions.
function requests(id, ...tokens) {
  const expected = tokens.map(token => [urls[id], 'Bearer ' + token]);
  assert.deepEqual(calls.splice(0).sort(), expected.sort(), 'Wrong endpoint, identity, cache or request count');
}
const quotas = async id => new Map((await bridge.authAccountsQuota(id)).map(row => [row.id, row.quota]));
const expired = { kind: 'windows', error: true, authExpired: true };
const context = { kind: 'context' };

try {
  // Neither of these providers gives Pi a stable accountId. A bridge-controlled
  // token rotation must update the matching account without duplicating it.
  const key = await capture(kimi, apiKey('kimi-key'), 'Key');
  const work = await capture(kimi, oauth('kimi-work-1', 'work-refresh-1', now - 1), '工作');
  const home = await capture(kimi, oauth('kimi-home-1', 'home-refresh-1', now - 1), '个人');
  const homeNext = oauth('kimi-home-2', 'home-refresh-2');
  const workNext = oauth('kimi-work-2', 'work-refresh-2');
  nextCredentials.set('home-refresh-1', homeNext);
  nextCredentials.set('work-refresh-1', workNext);
  const current = await bridge.modelQuota(kimi, true);
  assert.deepEqual(current.windows.map(w => [w.label, w.remaining]), [['5h', .75], ['7d', .5]]);
  assert.deepEqual(await bridge.modelQuota(kimi), current);
  requests(kimi, 'kimi-home-2');
  assert.deepEqual(read()[kimi], homeNext);
  assert.deepEqual(bridge.vault.find(kimi, home.id).credential, homeNext);
  assert.equal(bridge.vault.list(kimi).length, 3, 'Active token refresh duplicated an opaque account');
  const rows = await quotas(kimi);
  assert.deepEqual(rows.get(home.id), current);
  assert.equal(rows.get(work.id).windows[0].remaining, .25);
  assert.equal(rows.get(key.id).windows[0].remaining, 1);
  assert.deepEqual(bridge.vault.find(kimi, work.id).credential, workNext);
  assert.deepEqual(read()[kimi], homeNext, 'A dormant token refresh must leave the live account untouched');
  assert.deepEqual(rotations.splice(0), [[kimi, 'home-refresh-1'], [kimi, 'work-refresh-1']]);
  assert.deepEqual(await quotas(kimi), rows);
  requests(kimi, 'kimi-work-2', 'kimi-key');

  failures.set('kimi-home-2', 503);
  assert.deepEqual(await bridge.modelQuota(kimi, true), current);
  failures.set('kimi-home-2', 401);
  assert.deepEqual(await bridge.modelQuota(kimi, true), expired);
  assert.deepEqual((await quotas(kimi)).get(home.id), expired);
  failures.clear();
  assert.deepEqual(await bridge.modelQuota(kimi, true), current);
  assert.deepEqual((await quotas(kimi)).get(home.id), current);
  requests(kimi, 'kimi-home-2', 'kimi-home-2', 'kimi-home-2');
  const switched = await bridge.authAccountSwitch(kimi, key.id);
  assert.deepEqual(switched.quota, rows.get(key.id));
  assert.deepEqual(await bridge.modelQuota(kimi), switched.quota);
  requests(kimi, 'kimi-key');
  write(kimi, apiKey('other-key'));
  failures.set('other-key', 503);
  assert.deepEqual(await bridge.modelQuota(kimi), { kind: 'windows', error: true },
    'A different API key cannot inherit the active key’s quota');
  requests(kimi, 'other-key');
  failures.clear();

  // Copilot uses the GitHub credential stored in refresh. Its expired inference
  // token and the unrelated API key must never be sent to the GitHub endpoint.
  const githubKey = await capture(copilot, apiKey('inference-key'), 'Key');
  const second = await capture(copilot, oauth('inference-b', 'github-work', now - 1), '工作');
  const first = await capture(copilot, oauth('inference-a', 'github-home', now - 1), '个人');
  const credits = await bridge.modelQuota(copilot);
  assert.deepEqual(credits, { kind: 'windows', windows: [{ label: 'AI 积分', remaining: .625, resetAt: 1800000000 }] });
  const githubRows = await quotas(copilot);
  assert.deepEqual(githubRows.get(first.id), credits);
  assert.equal(githubRows.get(second.id).windows[0].remaining, .1);
  assert.equal(githubRows.get(githubKey.id), null);
  assert.deepEqual(await bridge.modelQuota(copilot), credits);
  assert.deepEqual(await quotas(copilot), githubRows);
  requests(copilot, 'github-home', 'github-work');
  now += 61_000;
  failures.set('github-work', 401);
  failures.set('github-home', 429);
  const failed = await quotas(copilot);
  assert.deepEqual(failed.get(first.id), credits);
  assert.deepEqual(failed.get(second.id), expired);
  requests(copilot, 'github-home', 'github-work');
  assert.deepEqual(await bridge.modelQuota(copilot, true), credits, 'Forced refresh honors throttling');
  requests(copilot);
  failures.clear();
  now += 61_000;
  assert.deepEqual(await quotas(copilot), githubRows);
  requests(copilot, 'github-home', 'github-work');
  write(copilot, apiKey('inference-key'));
  assert.deepEqual(await bridge.modelQuota(copilot, true), context);
  requests(copilot);
  assert.deepEqual(rotations, [], 'Copilot quota checks cannot require inference token refresh');

  // Unsupported providers and Claude before the first real response must
  // not trigger a model request, an OAuth refresh or an invented percentage.
  for (const id of ['google', 'google-ai-ultra']) {
    await capture(id, id === 'google' ? apiKey('google-key') : oauth('ultra', 'ultra-refresh'), id);
    assert.deepEqual(await bridge.modelQuota(id, true), context);
    await bridge.authAccountsQuota(id);
  }
  const claudeKey = await capture('anthropic', apiKey('anthropic-key'), 'Key');
  const claude = await capture('anthropic', oauth('claude', 'claude-refresh'), 'Claude');
  assert.deepEqual(await bridge.modelQuota('anthropic', true), context);
  assert.deepEqual(await quotas('anthropic'), new Map([[claude.id, null], [claudeKey.id, null]]));
  assert.deepEqual(calls, []);
  assert.deepEqual(rotations, []);

  // A pending rotation for a saved, inactive account isn't owned by Pi's
  // live credential store. Closing must wait for that vault update too.
  const pending = Promise.withResolvers(), started = Promise.withResolvers();
  const retired = bridge.vault.upsert(kimi, oauth('old', 'pending', now - 1));
  const selected = read()[kimi];
  const rotated = oauth('new', 'rotated');
  bridge.modelRuntime.getProviders = () => [{ id: kimi, auth: { oauth: {
    refresh: () => { started.resolve(); return pending.promise; },
  } } }];
  const lookup = bridge.authAccountsQuota(kimi);
  await started.promise;
  let finished = false;
  const closing = bridge.dispose().then(() => { finished = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(finished, false);
  pending.resolve(rotated);
  await closing;
  assert.deepEqual(bridge.vault.find(kimi, retired.id).credential, rotated);
  assert.deepEqual(read()[kimi], selected);
  await lookup;
  assert.ok(!calls.some(([, token]) => token === 'Bearer new'), 'No new quota request after shutdown');
  console.log('PASS subscription quota account switching, token rotation, cache, API keys and passive providers');
} finally {
  Date.now = original.now;
  globalThis.fetch = original.fetch;
  if (original.offline === undefined) delete process.env.PI_OFFLINE;
  else process.env.PI_OFFLINE = original.offline;
  await bridge.dispose();
  fixture.cleanup();
}
