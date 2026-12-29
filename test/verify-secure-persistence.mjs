import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isolatePi } from './helpers/isolated-pi.mjs';
import { renameConversation } from '../src/main/conversation/conversation-meta.mjs';

const fixture = isolatePi('halo-secure-persistence-');
const { PiBridge, HaloStore, HaloAuthVault } = await import('../src/main/pi-bridge.mjs');
const agent = path.join(fixture.dir, '.pi', 'agent');
const vaultFile = path.join(agent, 'halo-accounts.json');
const authFile = path.join(agent, 'auth.json');
const settings = path.join(fixture.dir, 'settings.json');
const read = file => fs.readFileSync(file, 'utf8');
const parse = file => JSON.parse(read(file));
const key = { type: 'api_key', key: 'synthetic-key-for-storage-test' };
const codebook = new Map();
const seal = value => {
  const token = 'opaque-' + codebook.size;
  codebook.set(token, value);
  return token;
};
const unseal = token => codebook.get(token);
const originalRename = fs.renameSync, originalRead = fs.readFileSync, originalFetch = globalThis.fetch;
const originalOffline = process.env.PI_OFFLINE;
process.env.PI_OFFLINE = '1';
let bridge;
try {
  // No plaintext fallback, no rejected edit left for a later save to commit.
  for (const failed of [null, () => null, () => { throw Error(key.key); }]) {
    const vault = new HaloAuthVault(vaultFile, failed, unseal);
    assert.throws(() => vault.upsert('test', key), /加密不可用/);
    assert.equal(vault.list('test').length, 0);
    assert.ok(!fs.existsSync(vaultFile));
  }
  const original = new HaloAuthVault(vaultFile, seal, unseal);
  const id = original.upsert('test', key).id;
  assert.ok(!read(vaultFile).includes(key.key));
  const ciphertext = parse(vaultFile).accounts.test[0].credential;
  const warnings = [];
  let available = false;
  const locked = new HaloAuthVault(vaultFile, seal, token => available ? unseal(token) : null);
  locked.onError(message => warnings.push(message));
  assert.equal(locked.find('test', id).credential, null);
  assert.throws(() => locked.upsert('test', key), /保留原密文/);
  locked.rename('test', id, 'new name');
  locked.upsert('another', { type: 'api_key', key: 'secondary' });
  assert.deepEqual(parse(vaultFile).accounts.test[0].credential, ciphertext);
  assert.equal(warnings.length, 1);
  available = true;
  assert.deepEqual(locked.find('test', id).credential, key, 'Unlock retries without a restart');
  const restarted = new HaloAuthVault(vaultFile, seal, unseal);
  assert.deepEqual(restarted.find('test', id).credential, key);
  assert.equal(restarted.find('test', id).label, 'new name');
  const prior = read(vaultFile);
  const cannotSeal = new HaloAuthVault(vaultFile, () => null, unseal);
  assert.throws(() => cannotSeal.rename('test', id, 'discard'), /加密不可用/);
  assert.equal(cannotSeal.find('test', id).label, 'new name');
  assert.equal(read(vaultFile), prior);

  // Existing unencrypted files are readable and upgrade at first account access.
  const legacy = path.join(agent, 'legacy.json');
  fs.writeFileSync(legacy, JSON.stringify({ accounts: { test: [{ id, credential: key }] } }));
  const migrated = new HaloAuthVault(legacy, seal, unseal);
  assert.deepEqual(migrated.find('test', id).credential, key);
  assert.equal(parse(legacy).accounts.test[0].credential.__enc, 'v1');
  migrated.rename('test', id, 'migrated');
  assert.equal(parse(legacy).accounts.test[0].credential.__enc, 'v1');
  assert.ok(!read(legacy).includes(key.key));

  const store = new HaloStore(settings);
  store.set('projects', [{ cwd: fixture.dir, name: 'project' }]);
  bridge = new PiBridge(store, { seal, unseal });
  const messages = [];
  bridge.onEvent((channel, payload) => { if (channel === 'halo:error') messages.push(payload.message); });
  fs.renameSync = () => { throw Object.assign(Error('busy'), { code: 'EPERM' }); };
  try {
    assert.throws(() => bridge.renameProject(fixture.dir, 'discard'), /设置保存失败/);
    assert.throws(() => renameConversation(store, 'test.jsonl', 'discard'), /设置保存失败/);
    assert.equal(store.data.projects[0].name, 'project');
    assert.equal(store.data.conversationNames, undefined);
    assert.throws(() => bridge.vault.remove('test', id), /保管库保存失败/);
    assert.deepEqual(bridge.vault.find('test', id).credential, key);
    assert.equal(read(vaultFile), prior);
    assert.ok(![...fs.readdirSync(agent), ...fs.readdirSync(fixture.dir)].some(f => f.endsWith('.tmp')));
    store.set('cwd', fixture.dir, { bestEffort: true });
    store.set('turnTimings', { a: 1 }, { defer: true });
    assert.equal(store.flush(), false);
    assert.equal(store.flush(), false, 'No pending timer must not mask a failed write');
    assert.equal(messages.length, 2, 'One warning per failing store');
  } finally { fs.renameSync = originalRename; }
  assert.equal(store.flush(), true);
  assert.equal(parse(settings).cwd, fixture.dir);
  assert.equal(parse(settings).projects[0].name, 'project');
  assert.deepEqual(parse(settings).turnTimings, { a: 1 });
  assert.equal(parse(settings).conversationNames, undefined);
  await bridge.dispose();

  // Boot must not overwrite unreadable data with defaults, even after migration.
  for (const malformed of ['{"raw":"' + key.key, 'null', '[]', '{"projects":42,"accounts":[]}']) {
    fs.writeFileSync(settings, malformed);
    fs.writeFileSync(vaultFile, malformed);
    bridge = new PiBridge(new HaloStore(settings), { seal, unseal });
    const startup = [];
    bridge.onEvent((channel, payload) => { if (channel === 'halo:error') startup.push(payload.message); });
    assert.equal(startup.length, 2);
    assert.ok(!startup.join('').includes(key.key));
    assert.throws(() => bridge.vault.upsert('test', key), /停止写入/);
    assert.throws(() => bridge.store.set('defaultModel', 'x'), /停止写入/);
    await bridge.dispose();
    assert.equal(read(settings), malformed);
    assert.equal(read(vaultFile), malformed);
  }
  fs.writeFileSync(settings, '{"cwd":"kept"}');
  fs.readFileSync = (...args) => {
    if (args[0] === settings) throw Object.assign(Error('locked'), { code: 'EACCES' });
    return originalRead(...args);
  };
  const blocked = new HaloStore(settings);
  fs.readFileSync = originalRead;
  assert.equal(blocked.save(), false);
  assert.equal(new HaloStore(settings).data.cwd, 'kept');

  // The SDK's rotated token remains authoritative when the extra vault fails.
  const provider = 'openai-codex';
  const expired = { type: 'oauth', accountId: 'test', access: 'old', refresh: 'old', expires: 1 };
  const fresh = { ...expired, access: 'new', refresh: 'new', expires: Date.now() + 3600000 };
  fs.writeFileSync(vaultFile, prior);
  fs.writeFileSync(authFile, JSON.stringify({ [provider]: expired }));
  bridge = new PiBridge(new HaloStore(settings), { seal: () => null, unseal });
  const alerts = [];
  bridge.onEvent((channel, payload) => { if (channel === 'halo:error') alerts.push(payload.message); });
  bridge.modelRuntime = {
    credentials: { async modify(id, update) {
      const value = await update(parse(authFile)[id]);
      fs.writeFileSync(authFile, JSON.stringify({ [id]: value }));
    } },
    getProviders: () => [{ id: provider, auth: { oauth: { refresh: async () => fresh } } }],
  };
  globalThis.fetch = async () => Response.json({ rate_limit: { primary_window: { used_percent: 25 } } });
  await bridge.modelQuota(provider, true);
  assert.deepEqual(parse(authFile)[provider], fresh);
  assert.equal(read(vaultFile), prior);
  assert.match(alerts[0], /加密不可用/);
  delete bridge.modelRuntime.credentials;
  fs.writeFileSync(authFile, '{broken');
  await assert.rejects(bridge.authAccountSwitch('test', id), /auth.json/);
  assert.equal(read(authFile), '{broken');
  console.log('PASS encrypted vault recovery, migration, atomic settings rollback, retryable background saves, malformed-file protection and SDK rotation');
} finally {
  fs.renameSync = originalRename;
  fs.readFileSync = originalRead;
  globalThis.fetch = originalFetch;
  if (originalOffline === undefined) delete process.env.PI_OFFLINE;
  else process.env.PI_OFFLINE = originalOffline;
  await bridge?.dispose();
  fixture.cleanup();
}
