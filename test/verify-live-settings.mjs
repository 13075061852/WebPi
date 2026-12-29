// Exercise storage and the real ws client with a loopback-only handshake.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { createLiveSettings } from '../src/main/live/live-settings.mjs';
import { createLiveSocket } from '../src/main/live/live-socket.mjs';
import { liveDefaults, localRecognitionLanguage, switchSynthesis } from '../src/shared/live-voices.mjs';

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-live-settings-'));
const file = path.join(folder, 'live.json');
const workspaceId = 'llm-voice-test', apiKey = 'sk-offline-fixture';
const minimax = 'sk-minimax-fixture', doubao = 'doubao-fixture';
const keys = new Map([[apiKey, 'private-fixture'], [minimax, 'private-mini'], [doubao, 'private-doubao']]);
const safeStorage = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'fixture',
  encryptString(value) { return Buffer.from(keys.get(value)); },
  decryptString(bytes) { return [...keys].find(([, ciphertext]) => ciphertext === bytes.toString())[0]; },
};
const env = {};
const config = () => createLiveSettings({file, safeStorage, env});
const missing = {hasKey: false, fromEnv: false};
const present = {hasKey: true, fromEnv: false};
const fromEnv = {hasKey: true, fromEnv: true};
const providers = {minimax: missing, doubao: missing};
const empty = {workspaceId: '', hasKey: false, configured: false, fromEnv: false, preferences: liveDefaults, providers};
const saved = {workspaceId, hasKey: true, configured: true, fromEnv: false, preferences: liveDefaults, providers};
try {
  const settings = config();
  assert.deepEqual(await settings.get(), empty);
  const defaults = settings.preferences();
  assert.deepEqual(defaults, liveDefaults);
  assert.equal(localRecognitionLanguage(defaults), 'zh');
  assert.equal(defaults.mode, 'smart');
  assert.equal(defaults.volume, 50);
  defaults.voices.zh = 'changed-by-caller';
  assert.notEqual(config().preferences().voices.zh, defaults.voices.zh);
  assert.equal(fs.existsSync(file), false, 'Opening settings does not create a file');
  await assert.rejects(settings.credentials(), /配置/);
  assert.deepEqual(await settings.save({workspaceId, apiKey}), saved);
  assert.deepEqual(await config().get(), saved);
  assert.deepEqual(await config().credentials(), {workspaceId, apiKey});
  const stored = fs.readFileSync(file, 'utf8');
  assert.ok(!stored.includes(apiKey) && !stored.includes('private-fixture'));
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o077, 0);

  for (const invalid of ['', 'other.host', 'demo:443', 'name@host', 'foo/bar', 'id?query', 'wrong#test',
    'a'.repeat(64), '-bad', 'bad-', 'bad\nkey', 'xn--illegal', apiKey, ['test']]) {
    await assert.rejects(settings.save({workspaceId: invalid, apiKey}), /业务空间/);
    assert.throws(() => createLiveSocket({workspaceId: invalid, apiKey}), /业务空间/);
  }
  for (const invalid of ['k\r\nX-Example: test', 'bad key', 'x'.repeat(8193), true]) {
    await assert.rejects(settings.save({workspaceId, apiKey: invalid}), /格式/);
    assert.throws(() => createLiveSocket({workspaceId, apiKey: invalid}), /格式/);
  }
  const unavailable = createLiveSettings({file, env, safeStorage: {isEncryptionAvailable: () => false}});
  await assert.rejects(unavailable.save({workspaceId, apiKey}), /加密不可用/);
  await assert.rejects(unavailable.credentials(), /无法解密/);
  const broken = createLiveSettings({file, env, safeStorage: {...safeStorage, decryptString: () => 'wrong'}});
  await assert.rejects(broken.save({workspaceId, apiKey}), /加密不可用/);
  assert.equal(fs.readFileSync(file, 'utf8'), stored);
  const other = 'ws-another';
  assert.deepEqual(await settings.save({workspaceId: other, apiKey: '  '}), {...saved, workspaceId: other});
  assert.deepEqual(await config().credentials(), {workspaceId: other, apiKey});
  env.DASHSCOPE_API_KEY = 'sk-env-only';
  assert.deepEqual(await settings.save({clearKey: true}), {...empty, workspaceId: other});
  await assert.rejects(settings.credentials(), /配置/);
  env.DASHSCOPE_WORKSPACE_ID = 'llm-env';
  assert.deepEqual(await settings.get(), {...saved, fromEnv: true, workspaceId: env.DASHSCOPE_WORKSPACE_ID});
  assert.deepEqual(await config().credentials(), {workspaceId: env.DASHSCOPE_WORKSPACE_ID, apiKey: env.DASHSCOPE_API_KEY});
  assert.deepEqual(await settings.save({workspaceId, apiKey}), saved);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('env-only'));
  env.DASHSCOPE_WORKSPACE_ID = 'untrusted.host';
  assert.deepEqual(await settings.save({clearKey: true}), {...empty, workspaceId});
  await assert.rejects(settings.credentials(), /业务空间/);
  assert.deepEqual(await settings.save({workspaceId, apiKey}), saved);

  // A v1 file written before voice preferences existed stays untouched until save.
  const encryptedApiKey = JSON.parse(stored).encryptedApiKey;
  const legacy = JSON.stringify({version: 1, workspaceId, encryptedApiKey});
  fs.writeFileSync(file, legacy, 'utf8');
  assert.deepEqual(await config().get(), saved);
  assert.deepEqual(await config().credentials(), {workspaceId, apiKey});
  assert.equal(fs.readFileSync(file, 'utf8'), legacy);
  const legacyPreferences = {language: 'en', rate: 1.2, volume: 36,
    voices: {...liveDefaults.voices, zh: 'longwan_v3', en: 'loongdavid_v3', yue: 'longanyue_v3', ja: 'loongriko_v3'}};
  const beforeModes = JSON.stringify({version: 1, workspaceId, encryptedApiKey, preferences: legacyPreferences});
  fs.writeFileSync(file, beforeModes, 'utf8');
  const upgraded = {...legacyPreferences, mode: 'smart'};
  assert.deepEqual(config().preferences(), upgraded);
  assert.equal(localRecognitionLanguage(upgraded), 'auto');
  assert.deepEqual(await config().get(), {...saved, preferences: upgraded});
  assert.equal(fs.readFileSync(file, 'utf8'), beforeModes, 'Reading older preferences must not rewrite the file');
  const preferred = {...legacyPreferences, mode: 'deep'};
  const input = structuredClone(preferred);
  // Changing playback settings does not decrypt or re-encrypt a saved key.
  const result = unavailable.savePreferences(input);
  assert.deepEqual(result, preferred);
  input.voices.en = 'changed-by-caller';
  assert.deepEqual(result, preferred);
  assert.deepEqual(config().preferences(), preferred);
  assert.deepEqual(await config().get(), {...saved, preferences: preferred});
  assert.deepEqual(await config().credentials(), {workspaceId, apiKey});
  const migrated = fs.readFileSync(file, 'utf8');
  assert.deepEqual(JSON.parse(migrated), {version: 1, workspaceId, encryptedApiKey, preferences: preferred});
  assert.ok(!JSON.stringify(await settings.get()).includes(encryptedApiKey));
  for (const invalid of [undefined, null, [], {}, legacyPreferences, {...preferred, mode: 'invalid'},
    ...[undefined, null, '', {}, ['fixture', 'voice'], {provider: 'demo', id: ''}, {provider: '', id: 'voice'},
      {provider: 'demo', id: 'voice\nother'}, {provider: 'demo', id: 'x'.repeat(513)},
      {provider: 'demo', id: 'voice', apiKey}].map(model => ({...preferred, model})),
    {...preferred, network: 'proxy'}, {...preferred, network: null}, {...preferred, network: ['direct']},
    {...preferred, localLanguage: 'en'}, {...preferred, localLanguage: null}, {...preferred, localLanguage: ['zh']},
    {...preferred, localLanguage: undefined}, {...preferred, localLanguage: 'constructor'},
    {...preferred, mode: null}, {...preferred, language: 'unknown'},
    {...preferred, voices: {}}, {...preferred, voices: {...preferred.voices, en: 'unknown-voice'}},
    {...preferred, voices: {...preferred.voices, yue: preferred.voices.ja}},
    {...preferred, rate: 0.49}, {...preferred, rate: 2.1}, {...preferred, rate: NaN},
    {...preferred, volume: -1}, {...preferred, volume: 101}, {...preferred, volume: 33.5}, {...preferred, volume: '50'},
    {...preferred, apiKey}, {...preferred, voices: {...preferred.voices, apiKey}}]) {
    assert.throws(() => settings.savePreferences(invalid), /偏好/);
  }
  assert.equal(fs.readFileSync(file, 'utf8'), migrated, 'Invalid preferences must not replace a working configuration');
  assert.deepEqual(await settings.save({workspaceId: other, apiKey: ''}), {...saved, workspaceId: other, preferences: preferred});
  assert.deepEqual(await settings.save({clearKey: true}), {...empty, workspaceId: other, preferences: preferred});
  assert.deepEqual(await settings.save({workspaceId, apiKey}), {...saved, preferences: preferred});
  assert.deepEqual(config().preferences(), preferred);

  // Local keys are independent, survive changes to other providers and stay out of IPC replies.
  const providerFile = path.join(folder, 'providers.json');
  const providerEnv = {};
  const multiple = (storage = safeStorage) => createLiveSettings({file: providerFile, env: providerEnv, safeStorage: storage});
  const readProviders = () => JSON.parse(fs.readFileSync(providerFile, 'utf8'));
  for (const provider of ['minimax', 'doubao']) {
    await assert.rejects(multiple().credentials(provider), /配置/);
    for (const bad of [{}, {apiKey: ''}, {apiKey: ' '}, {apiKey: 'bad key'}, {apiKey: true}, {clearKey: false},
      {apiKey, clearKey: true}, {apiKey, workspaceId}, {apiKey, url: 'https://example.org'}]) {
      await assert.rejects(multiple().save({provider, ...bad}), /格式/);
    }
  }
  for (const provider of [null, '', 'other', 'constructor', '__proto__', ['minimax']]) {
    await assert.rejects(multiple().credentials(provider), /不支持/);
    await assert.rejects(multiple().save({provider, apiKey}), /格式/);
  }
  assert.equal(fs.existsSync(providerFile), false);
  assert.deepEqual(await multiple().save({provider: 'minimax', apiKey: minimax}),
    {...empty, providers: {minimax: present, doubao: missing}});
  assert.deepEqual(await multiple().save({provider: 'doubao', apiKey: doubao}),
    {...empty, providers: {minimax: present, doubao: present}});
  const sealed = readProviders().encryptedProviderKeys;
  assert.deepEqual(sealed, {minimax: Buffer.from(keys.get(minimax)).toString('base64'),
    doubao: Buffer.from(keys.get(doubao)).toString('base64')});
  assert.deepEqual(await multiple().save({workspaceId, apiKey}), {...saved, providers: {minimax: present, doubao: present}});
  let selection = {...preferred, asr: 'sensevoice', model: {provider: 'demo', id: 'vendor/voice'}};
  for (const localLanguage of ['auto', 'zh']) {
    selection = {...selection, localLanguage};
    assert.deepEqual(multiple(null).savePreferences(selection), selection);
    assert.deepEqual(multiple().preferences(), selection);
    assert.equal(localRecognitionLanguage(multiple().preferences()), localLanguage);
    assert.deepEqual(readProviders().encryptedProviderKeys, sealed);
    assert.equal(readProviders().encryptedApiKey, encryptedApiKey);
  }
  for (const network of ['smart', 'direct', 'global']) {
    selection = {...selection, network};
    assert.deepEqual(multiple(null).savePreferences(selection), selection);
    assert.deepEqual(multiple().preferences(), selection);
    assert.deepEqual(readProviders().encryptedProviderKeys, sealed);
    assert.equal(readProviders().encryptedApiKey, encryptedApiKey);
  }
  for (const tts of ['minimax', 'doubao', 'doubao3', 'doubao']) {
    selection = switchSynthesis(selection, tts);
    assert.deepEqual(multiple(null).savePreferences(selection), selection);
    assert.deepEqual(multiple().preferences(), selection);
    assert.deepEqual(readProviders().encryptedProviderKeys, sealed);
    assert.equal(readProviders().encryptedApiKey, encryptedApiKey);
  }
  assert.deepEqual(multiple(null).savePreferences(preferred), preferred);
  assert.deepEqual(readProviders(), {version: 1, workspaceId, encryptedApiKey, preferences: preferred, encryptedProviderKeys: sealed});
  providerEnv.MINIMAX_API_KEY = 'sk-env-minimax';
  providerEnv.DOUBAO_API_KEY = 'env-doubao';
  assert.deepEqual(await multiple().credentials('bailian'), {workspaceId, apiKey});
  assert.deepEqual(await multiple().credentials('minimax'), {apiKey: minimax});
  assert.deepEqual(await multiple().credentials('doubao'), {apiKey: doubao});
  assert.deepEqual(await multiple().get(), {...saved, preferences: preferred, providers: {minimax: present, doubao: present}});
  await assert.rejects(multiple(null).credentials('minimax'), /无法解密/);
  await assert.rejects(multiple(null).save({provider: 'doubao', apiKey: doubao}), /加密不可用/);
  assert.deepEqual(readProviders().encryptedProviderKeys, sealed);
  await multiple(null).save({clearKey: true});
  assert.deepEqual(readProviders().encryptedProviderKeys, sealed);
  assert.deepEqual(await multiple(null).save({provider: 'minimax', clearKey: true}),
    {...empty, workspaceId, preferences: preferred, providers: {minimax: fromEnv, doubao: present}});
  assert.deepEqual(readProviders().encryptedProviderKeys, {doubao: sealed.doubao});
  assert.deepEqual(await multiple().credentials('doubao'), {apiKey: doubao});
  assert.deepEqual(await multiple(null).credentials('minimax'), {apiKey: providerEnv.MINIMAX_API_KEY});
  assert.deepEqual(await multiple(null).save({provider: 'doubao', clearKey: true}),
    {...empty, workspaceId, preferences: preferred, providers: {minimax: fromEnv, doubao: fromEnv}});
  assert.deepEqual(await multiple(null).credentials('doubao'), {apiKey: providerEnv.DOUBAO_API_KEY});
  multiple(null).savePreferences(liveDefaults);
  assert.deepEqual(readProviders(), {version: 1, workspaceId, preferences: liveDefaults});
  providerEnv.DOUBAO_API_KEY = 'bad key';
  assert.deepEqual((await multiple().get()).providers, {minimax: fromEnv, doubao: missing});
  await assert.rejects(multiple().credentials('doubao'), /格式/);

  // An environment-only account must not materialize its workspace or key locally.
  const envFile = path.join(folder, 'env-only.json');
  const external = {DASHSCOPE_WORKSPACE_ID: 'llm-env-only', DASHSCOPE_API_KEY: 'sk-env-only'};
  const environmentSettings = () => createLiveSettings({file: envFile, env: external, safeStorage: null});
  for (const [rate, volume] of [[0.5, 0], [2, 100]]) {
    const playback = {...preferred, mode: 'fast', language: 'ja', rate, volume};
    assert.deepEqual(environmentSettings().savePreferences(playback), playback);
    assert.deepEqual(await environmentSettings().get(), {...saved, fromEnv: true,
      workspaceId: external.DASHSCOPE_WORKSPACE_ID, preferences: playback});
    assert.deepEqual(await environmentSettings().credentials(),
      {workspaceId: external.DASHSCOPE_WORKSPACE_ID, apiKey: external.DASHSCOPE_API_KEY});
    assert.deepEqual(JSON.parse(fs.readFileSync(envFile, 'utf8')), {version: 1, workspaceId: '', preferences: playback});
    assert.deepEqual(await createLiveSettings({file: envFile, env: {}}).get(), {...empty, preferences: playback});
  }

  const invalidFile = JSON.stringify({...JSON.parse(migrated), preferences: {...preferred, apiKey}});
  const invalidMode = JSON.stringify({...JSON.parse(migrated), preferences: {...preferred, mode: null}});
  const invalidProviders = [null, [], {doubao: 'bad key'}, {minimax: null}, {other: sealed.minimax}]
    .map(encryptedProviderKeys => JSON.stringify({...JSON.parse(migrated), encryptedProviderKeys}));
  for (const corrupt of ['{broken', invalidFile, invalidMode, ...invalidProviders]) {
    fs.writeFileSync(file, corrupt, 'utf8');
    await assert.rejects(config().get(), error => /配置/.test(error.message) && !error.message.includes(apiKey));
    await assert.rejects(config().save({workspaceId, apiKey}), /配置/);
    await assert.rejects(config().save({provider: 'doubao', apiKey: doubao}), /配置/);
    assert.throws(() => config().savePreferences(preferred), /配置/);
    assert.equal(fs.readFileSync(file, 'utf8'), corrupt);
  }
} finally {
  fs.rmSync(folder, {recursive: true, force: true});
}

const relay = new WebSocketServer({host: '127.0.0.1', port: 0});
const request = https.request;
let connections = 0;
try {
  await once(relay, 'listening');
  // No DNS, external connection, API credential or local TLS certificate is needed.
  https.request = options => {
    assert.equal(options.host, workspaceId + '.cn-beijing.maas.aliyuncs.com');
    assert.equal(options.port, 443);
    assert.equal(options.path, '/api-ws/v1/inference');
    assert.notEqual(options.agent, https.globalAgent);
    assert.deepEqual(options.agent.options.proxyEnv, {});
    assert.ok(options.timeout > 0);
    return http.request({host: '127.0.0.1', port: relay.address().port, agent: false,
      path: options.path, headers: options.headers});
  };
  relay.on('connection', (peer, req) => {
    assert.equal(req.headers.authorization, 'Bearer ' + apiKey);
    assert.equal(req.url, '/api-ws/v1/inference');
    connections++;
    peer.on('message', message => peer.send(message.toString()));
  });
  for (const method of ['close', 'terminate']) {
    const socket = createLiveSocket({workspaceId, apiKey});
    await once(socket, 'open');
    const echo = once(socket, 'message');
    const payload = JSON.stringify({header: {action: 'run-task'}, fixture: '离线验证'});
    socket.send(payload);
    assert.equal((await echo)[0].toString(), payload);
    const closed = once(socket, 'close');
    socket[method]();
    await closed;
  }
  assert.equal(connections, 2);
} finally {
  https.request = request;
  for (const client of relay.clients) client.terminate();
  await new Promise(resolve => relay.close(resolve));
}
console.log('PASS live settings, provider key isolation, voice preferences, v1 migration, workspace validation and loopback WebSocket');
