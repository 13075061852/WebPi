import crypto from "node:crypto";
import { isRecord, PrivateJsonFile } from "./private-json.mjs";

/** @param {Record<string, unknown>} data */
function validSettings(data) {
  return (data.cwd == null || typeof data.cwd === 'string') &&
    (data.projects == null || (Array.isArray(data.projects) && data.projects.every(p => typeof p?.cwd === 'string'))) &&
    (data.servers == null || (Array.isArray(data.servers) && data.servers.every(isRecord))) &&
    (data.conversationOrder == null || (Array.isArray(data.conversationOrder) && data.conversationOrder.every(v => typeof v === 'string'))) &&
    (data.conversationNames == null || (isRecord(data.conversationNames) && Object.values(data.conversationNames).every(v => typeof v === 'string'))) &&
    (data.disabledExtensions == null || Array.isArray(data.disabledExtensions)) &&
    ['serverSessions', 'serverTargets', 'serverLastSessions', 'turnTimings', 'githubRepositories']
      .every(key => data[key] == null || isRecord(data[key]));
}

/**
 * Small JSON app settings store in userData with atomic tmp+rename durability
 * and optional deferred batching during streaming turns.
 *
 * @typedef {{
 *   cwd: string|null,
 *   modelKey: string|null,
 *   thinkingLevel: string|null,
 *   splashed: boolean,
 *   deviceId?: string,
 *   conversationOrder?: string[],
 *   conversationNames?: Record<string,string>,
 *   [key: string]: unknown,
 * }} HaloStoreData
 */
export class HaloStore {
  /** @type {ReturnType<typeof setTimeout>|null} */
  #saveTimer = null;
  #pending = false;
  #storage;

  /** @param {string} file */
  constructor(file) {
    /** @type {string} */
    this.file = file;
    /** @type {HaloStoreData} */
    this.data = { cwd: null, modelKey: null, thinkingLevel: null, splashed: false };
    this.#storage = new PrivateJsonFile(file, '应用设置');
    Object.assign(this.data, this.#storage.read(validSettings));
  }

  /** @param {(message:string)=>void} listener */
  onError(listener) {
    this.#storage.onError(listener);
  }

  /** @returns {boolean} */
  save() {
    if (this.#saveTimer) clearTimeout(this.#saveTimer);
    this.#saveTimer = null;
    try {
      this.#storage.write(this.data);
      this.#pending = false;
      return true;
    } catch {
      this.#pending = true;
      return false;
    }
  }

  saveSoon() {
    // Batch assistant/tool metadata during a turn. Critical settings, device
    // identity and settled turns still use the synchronous durability boundary.
    this.#saveTimer ||= setTimeout(() => this.save(), 250);
    this.#saveTimer.unref?.();
  }

  /** @returns {boolean} */
  flush() {
    return this.#saveTimer || this.#pending ? this.save() : true;
  }

  /**
   * Persist a top-level setting key.
   * @param {string} k
   * @param {unknown} v
   * @param {{ defer?: boolean, bestEffort?: boolean }} [options]
   */
  set(k, v, { defer = false, bestEffort = false } = {}) {
    const existed = Object.hasOwn(this.data, k);
    const previous = this.data[k];
    this.data[k] = v;
    if (defer) return this.saveSoon();
    if (this.save() || bestEffort) return;
    // A rejected setting must not silently reappear when an unrelated save succeeds.
    if (existed) this.data[k] = previous;
    else delete this.data[k];
    throw Error(this.#storage.lastError || '应用设置保存失败');
  }

  /** @returns {string} */
  getDeviceId() {
    const previous = this.data.deviceId;
    if (typeof previous === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(previous)) {
      return previous;
    }
    this.data.deviceId = crypto.randomUUID();
    if (!this.save()) {
      this.data.deviceId = previous;
      throw new Error('无法保存登录设备标识，请检查应用配置目录是否可写');
    }
    return this.data.deviceId;
  }
}
