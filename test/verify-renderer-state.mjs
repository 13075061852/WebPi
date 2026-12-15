import assert from 'node:assert/strict';
import { createAuthModal } from '../src/renderer/js/auth-modal.mjs';
import { isDeletedPath } from '../src/renderer/js/file-tree.mjs';
import { createUsagePanel } from '../src/renderer/js/usage-panel.mjs';

// Preview, selection and inline creation follow only the removed subtree.
assert.ok(isDeletedPath('C:/work/foo', 'C:\\work\\foo'));
assert.ok(isDeletedPath('C:/work/foo/child.txt', 'C:\\work\\foo\\'));
for (const path of ['C:/work/foobar', 'C:/work/foo.txt', 'C:/work', null]) {
  assert.equal(isDeletedPath(path, 'C:/work/foo'), false);
}

{
  const S = { usageDays: 7, usageCache: new Map() };
  const pending = [], classes = new Set();
  const box = { classList: { add: name => classes.add(name), remove: name => classes.delete(name) } };
  const usage = createUsagePanel({
    S, $: () => box, esc: String, fmtTokens: String, toast: assert.fail,
    api: { usageSummary: days => new Promise(resolve => pending.push({ days, resolve })) },
  });
  const first = usage.loadUsage();
  S.usageDays = 30;
  const second = usage.loadUsage();
  assert.deepEqual(pending.map(item => item.days), [7, 30]);
  pending[1].resolve({ ok: true, data: { totals: { totalTokens: 3000 } } });
  await second;
  const view = box.innerHTML;
  assert.match(view, /3000/);
  pending[0].resolve({ ok: true, data: { totals: { totalTokens: 700 } } });
  await first;
  assert.equal(box.innerHTML, view);
  assert.equal(S.usageCache.get(30).totals.totalTokens, 3000);
  const force = usage.loadUsage(true);
  assert.ok(classes.has('refreshing'));
  S.usageDays = 7;
  S.usageCache.set(7, { totals: { totalTokens: 701 } });
  await usage.loadUsage();
  assert.ok(!classes.has('refreshing'));
  pending[2].resolve({ ok: false, error: 'stale error' });
  await force;
  assert.equal(S.usageCache.get(7).totals.totalTokens, 701);
  assert.match(box.innerHTML, /701/);

  const tz = process.env.TZ, now = Date.now;
  try {
    process.env.TZ = 'Asia/Taipei';
    Date.now = () => Date.parse('2026-01-01T00:30:00+08:00');
    usage.renderUsage({ daily: [{ date: '2026-01-01', totalTokens: 42, calls: 1 }] });
    assert.match(box.innerHTML, /1\/1 · 42 Token/);
  } finally {
    Date.now = now;
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  }
}

{
  const notices = [], states = [];
  const model = { provider: 'test', id: 'new', name: 'New' };
  const S = { state: { model: { provider: 'test', id: 'old' } }, models: [model] };
  const api = {
    authLogout: async () => ({ ok: false, error: 'offline' }),
    setModel: async () => ({ ok: false, error: 'model unavailable' }),
  };
  const auth = createAuthModal({
    S, api, toast: (message, level) => notices.push({ message, level }), applyState: state => states.push(state),
  });
  auth.onAuthListClick({ target: {
    closest: selector => selector === '[data-auth-logout]' ? { dataset: { authLogout: 'test' } } : null,
  } });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(notices, [{ message: '登出失败：offline', level: 'err' }]);
  await auth.ensureModelAvailable();
  assert.match(notices.at(-1).message, /model unavailable/);
  api.setModel = async () => { throw Error('IPC disconnected'); };
  await auth.ensureModelAvailable();
  assert.match(notices.at(-1).message, /IPC disconnected/);
  assert.ok(notices.every(item => item.level === 'err'));
  assert.equal(states.length, 0);
  api.setModel = async () => ({ ok: true, data: { model } });
  await auth.ensureModelAvailable();
  assert.deepEqual(states, [{ model }]);
  assert.equal(notices.at(-1).level, 'ok');
}
console.log('PASS deleted subtree boundaries, usage request ordering and local dates, logout and model switch results');
