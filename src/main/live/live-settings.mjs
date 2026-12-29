import { isRecord, PrivateJsonFile } from '../private-json.mjs';
import { isLivePreferences, liveDefaults } from '../../shared/live-voices.mjs';

/** @typedef {import('../../shared/live-voices.mjs').LivePreferences} LivePreferences */
const providers = {
  minimax: { label: 'MiniMax', env: 'MINIMAX_API_KEY' },
  doubao: { label: '豆包', env: 'DOUBAO_API_KEY' },
};
/** @param {unknown} value @returns {value is keyof typeof providers} */
const isProvider = value => typeof value === 'string' && Object.hasOwn(providers, value);
const isEncryptedKey = value => typeof value === 'string' && /^[a-z0-9+/]+=*$/i.test(value);

// This ID becomes a single DNS label in the Beijing workspace endpoint.
export function liveWorkspace(value) {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(id) || /^(?:sk-|xn--)/i.test(id)) {
    throw Error('请填写百炼北京地域的业务空间 ID');
  }
  return id;
}

export function liveApiKey(value) {
  const key = typeof value === 'string' ? value.trim() : '';
  if (!key || key.length > 8192 || !/^[a-z0-9._~+/-]+=*$/i.test(key)) throw Error('语音 API Key 格式无效');
  return key;
}

export function createLiveSettings({ file, safeStorage, env = process.env }) {
  function read() {
    const store = new PrivateJsonFile(file, '实时语音配置');
    const data = store.read(row => {
      // Upgrade older v1 preferences only in memory. Keep the IPC validator strict.
      if (isRecord(row.preferences) && !Object.hasOwn(row.preferences, 'mode')) row.preferences.mode = liveDefaults.mode;
      return row.version === 1 && typeof row.workspaceId === 'string'
        && (!row.workspaceId || liveWorkspace(row.workspaceId) === row.workspaceId)
        && (row.preferences === undefined || isLivePreferences(row.preferences))
        && (row.encryptedApiKey === undefined || (Boolean(row.workspaceId) && isEncryptedKey(row.encryptedApiKey)))
        && (row.encryptedProviderKeys === undefined || (isRecord(row.encryptedProviderKeys)
          && Object.entries(row.encryptedProviderKeys).every(([id, key]) => isProvider(id) && isEncryptedKey(key))));
    });
    if (store.lastError) throw Error(store.lastError);
    // Older v1 files contain only credentials. Reading them must not rewrite the key.
    const preferences = /** @type {LivePreferences} */ (data?.preferences ?? structuredClone(liveDefaults));
    const encryptedProviderKeys = /** @type {Partial<Record<keyof typeof providers, string>>} */ (data?.encryptedProviderKeys ?? {});
    return { store, workspaceId: String(data?.workspaceId || ''), encryptedApiKey: String(data?.encryptedApiKey || ''),
      encryptedProviderKeys, preferences };
  }

  function write({ store, workspaceId, encryptedApiKey, encryptedProviderKeys, preferences }) {
    store.write({ version: 1, workspaceId, ...(encryptedApiKey ? { encryptedApiKey } : {}),
      ...(Object.keys(encryptedProviderKeys).length ? { encryptedProviderKeys } : {}), preferences });
  }

  function preferences() {
    return read().preferences;
  }

  /** @param {LivePreferences} input */
  function savePreferences(input) {
    if (!isLivePreferences(input)) throw Error('实时语音偏好设置无效');
    // Only merge local fields. Never copy environment credentials into the file.
    const saved = structuredClone(input);
    write({ ...read(), preferences: saved });
    return saved;
  }

  // Never combine a saved secret with a workspace from a different account.
  function envCredentials() {
    if (!env.DASHSCOPE_WORKSPACE_ID || !env.DASHSCOPE_API_KEY) return null;
    return { workspaceId: liveWorkspace(env.DASHSCOPE_WORKSPACE_ID), apiKey: liveApiKey(env.DASHSCOPE_API_KEY) };
  }

  function providerEnvKey(provider) {
    const value = env[providers[provider].env];
    return value ? liveApiKey(value) : '';
  }

  function checkStorage() {
    if (!safeStorage?.isEncryptionAvailable() ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
      throw Error('系统密钥加密不可用');
    }
  }

  function encrypt(value) {
    const key = liveApiKey(value);
    try {
      checkStorage();
      const sealed = safeStorage.encryptString(key);
      if (!Buffer.isBuffer(sealed) || !sealed.length || safeStorage.decryptString(sealed) !== key) throw Error();
      return sealed.toString('base64');
    } catch { throw Error('系统密钥加密不可用，未保存语音 API Key'); }
  }

  function decrypt(value) {
    try {
      checkStorage();
      return liveApiKey(safeStorage.decryptString(Buffer.from(value, 'base64')));
    } catch { throw Error('语音 API Key 无法解密，请重新配置'); }
  }

  async function get() {
    const local = read();
    let environment;
    if (!local.encryptedApiKey) {
      try { environment = envCredentials(); } catch { /* Keep settings editable even with an invalid environment. */ }
    }
    const workspaceId = environment?.workspaceId || local.workspaceId;
    const hasKey = Boolean(local.encryptedApiKey || environment);
    function status(provider) {
      const saved = Boolean(local.encryptedProviderKeys[provider]);
      let fromEnv = false;
      if (!saved) {
        try { fromEnv = Boolean(providerEnvKey(provider)); } catch { /* Ignore invalid environment settings here. */ }
      }
      return { hasKey: saved || fromEnv, fromEnv };
    }
    return { workspaceId, hasKey, configured: hasKey && Boolean(workspaceId), fromEnv: Boolean(environment),
      preferences: local.preferences, providers: { minimax: status('minimax'), doubao: status('doubao') } };
  }

  async function save(input) {
    if (!isRecord(input) || (input.clearKey !== undefined && typeof input.clearKey !== 'boolean')
      || (input.apiKey !== undefined && typeof input.apiKey !== 'string')) throw Error('语音配置格式无效');
    const previous = read();
    if (Object.hasOwn(input, 'provider')) {
      const { provider } = input;
      if (!isProvider(provider) || Object.keys(input).length !== 2) throw Error('语音配置格式无效');
      if (input.clearKey === true) delete previous.encryptedProviderKeys[provider];
      else if (typeof input.apiKey === 'string') previous.encryptedProviderKeys[provider] = encrypt(input.apiKey);
      else throw Error('语音配置格式无效');
      write(previous);
      return get();
    }
    const workspaceId = input.clearKey ? previous.workspaceId : liveWorkspace(input.workspaceId);
    let encryptedApiKey = input.clearKey ? '' : previous.encryptedApiKey;
    if (!input.clearKey && typeof input.apiKey === 'string' && input.apiKey.trim()) {
      encryptedApiKey = encrypt(input.apiKey);
    }
    write({ ...previous, workspaceId, encryptedApiKey });
    return get();
  }

  async function credentials(provider = 'bailian') {
    if (provider !== 'bailian' && !isProvider(provider)) throw Error('不支持的语音服务');
    const state = read();
    if (provider !== 'bailian') {
      const sealed = state.encryptedProviderKeys[provider];
      const apiKey = sealed ? decrypt(sealed) : providerEnvKey(provider);
      if (!apiKey) throw Error(`请先在设置中配置 ${providers[provider].label} 语音 API Key`);
      return { apiKey };
    }
    if (!state.encryptedApiKey) {
      const environment = envCredentials();
      if (environment) return environment;
      throw Error('请先在设置中配置实时语音');
    }
    return { workspaceId: state.workspaceId, apiKey: decrypt(state.encryptedApiKey) };
  }

  return { get, save, credentials, preferences, savePreferences };
}
