import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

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
 *   [key: string]: unknown,
 * }} HaloStoreData
 */
export class HaloStore {
  /** @type {ReturnType<typeof setTimeout>|null} */
  #saveTimer = null;

  /** @param {string} file */
  constructor(file) {
    /** @type {string} */
    this.file = file;
    /** @type {HaloStoreData} */
    this.data = { cwd: null, modelKey: null, thinkingLevel: null, splashed: false };
    try {
      Object.assign(this.data, JSON.parse(fs.readFileSync(file, "utf8")));
    } catch { /* Fresh or corrupted store starts from defaults. */ }
  }

  /** @returns {boolean} */
  save() {
    clearTimeout(this.#saveTimer);
    this.#saveTimer = null;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      // 原子写：先写 tmp 再 rename，崩溃/断电不会留下半截文件
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
      return true;
    } catch {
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
    return this.#saveTimer ? this.save() : true;
  }

  /**
   * Persist a top-level setting key.
   * @param {string} k
   * @param {unknown} v
   * @param {{ defer?: boolean }} [options]
   */
  set(k, v, { defer = false } = {}) {
    this.data[k] = v;
    if (defer) this.saveSoon();
    else this.save();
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
