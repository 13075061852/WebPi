import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { isRecord, PrivateJsonFile } from "./private-json.mjs";

function validVault(data) {
  return (data.version == null || data.version === 1) &&
    (data.active == null || isRecord(data.active)) && isRecord(data.accounts) &&
    Object.values(data.accounts).every(rows => Array.isArray(rows) && rows.every(entry =>
      isRecord(entry) && (entry.credential == null || isRecord(entry.credential))));
}

/**
 * 多账户凭据保管库（~/.pi/agent/halo-accounts.json）
 * 每个供应商可保存多个登录身份；「切换账户」= 把保存的凭据写回
 * auth.json（走 pi 的文件锁写入路径）+ 刷新模型快照，与 pi CLI 完全互通。
 */
export class HaloAuthVault {
  #storage;
  #locked = new WeakMap();
  #legacyCredentials = false;

  /** @param file 保管库文件路径
   *  @param seal  (plaintext:string) => encrypted string|null（来自主进程 safeStorage）
   *  @param unseal (encrypted:string) => plaintext string|null
   *  @param {{memoryOnly?: boolean}} options 无系统密钥服务的独立 SDK 测试仅在内存操作 */
  constructor(file = path.join(os.homedir(), ".pi", "agent", "halo-accounts.json"), seal = null, unseal = null, { memoryOnly = false } = {}) {
    this.file = file;
    this.seal = seal;
    this.unseal = unseal;
    this.data = { version: 1, active: {}, accounts: {} };
    if (memoryOnly) return;
    this.#storage = new PrivateJsonFile(file, '多账户保管库');
    const raw = this.#storage.read(validVault);
    if (!raw) return;
    this.data = { ...raw, version: 1, active: isRecord(raw.active) ? raw.active : {} };
    // The bridge may be constructed before Electron's key service is ready.
    // Keep the original envelope out of the SDK and unlock on first access.
    for (const rows of Object.values(raw.accounts)) {
      for (const entry of rows) {
        if (!entry.credential) continue;
        if (!entry.credential.__enc) {
          this.#legacyCredentials = true;
          continue;
        }
        this.#locked.set(entry, entry.credential);
        entry.credential = null;
      }
    }
  }

  onError(listener) {
    this.#storage?.onError(listener);
  }

  /* 落盘前加密 credential（内存中保持明文，与 auth.json 同生命周期） */
  #encEntry(entry) {
    const original = this.#locked.get(entry);
    if (original && !entry.credential) {
      const { credentialLost: _lost, ...metadata } = entry;
      return { ...metadata, credential: original };
    }
    if (entry.credential == null) return entry;
    let sealed;
    try { sealed = this.seal?.(JSON.stringify(entry.credential)); } catch { /* Never log keys. */ }
    if (typeof sealed !== 'string' || !sealed) {
      const message = '系统加密不可用，多账户保管库未写入。请恢复系统加密后重试。';
      this.#storage.report(message);
      throw Error(message);
    }
    return { ...entry, credential: { __enc: "v1", data: sealed } };
  }

  #unlock(entry) {
    const envelope = this.#locked.get(entry);
    if (!envelope) return;
    try {
      const plain = envelope.__enc === 'v1' && JSON.parse(this.unseal?.(envelope.data) || 'null');
      if (isRecord(plain) && plain.type && !plain.__enc) {
        entry.credential = plain;
        delete entry.credentialLost;
        this.#locked.delete(entry);
        return;
      }
    } catch { /* A temporary key-service error must not destroy the envelope. */ }
    if (!entry.credentialLost) {
      this.#storage.report('部分账户暂时无法解密，已保留原密文。请恢复系统加密后重试。');
    }
    entry.credentialLost = true;
  }

  save() {
    if (!this.#storage) return;
    const accounts = Object.fromEntries(Object.entries(this.data.accounts)
      .map(([provider, rows]) => [provider, rows.map(a => this.#encEntry(a))]));
    this.#storage.write({ ...this.data, accounts });
    this.#legacyCredentials = false;
  }

  list(providerId) {
    // The first account request happens after startup. Upgrade old plaintext
    // files then, without dropping the original if the key service is offline.
    if (this.#legacyCredentials) {
      this.#legacyCredentials = false;
      try { this.save(); } catch { /* Reported by storage. A later save will retry. */ }
    }
    const rows = this.data.accounts[providerId] || [];
    if (!Array.isArray(rows)) return [];
    for (const entry of rows) this.#unlock(entry);
    return rows;
  }

  find(providerId, accountId) {
    return this.list(providerId).find((a) => a.id === accountId) || null;
  }

  /** 保存/更新一个账户（同身份去重：oauth 优先按 accountId，其次令牌指纹） */
  upsert(providerId, credential, label) {
    if (!credential || !credential.type) return null;
    const fp = HaloAuthVault.fingerprint(credential);
    if (!fp) return null;
    const meta = HaloAuthVault.jwtMeta(credential);
    const accounts = this.list(providerId);
    let entry = accounts.find((a) => a.fingerprint === fp) || null;
    if (!entry && credential.type === "oauth" && credential.accountId) {
      entry = accounts.find((a) => a.credential?.type === "oauth" && a.credential?.accountId === credential.accountId) || null;
    }
    const previous = entry;
    if (previous && this.#locked.has(previous)) {
      throw Error('账户暂时无法解密，已保留原密文。请恢复系统加密后重试。');
    }
    if (entry) {
      entry = { ...entry, credential, fingerprint: fp, savedAt: Date.now() };
      delete entry.credentialLost;
      if (label) { entry.label = String(label); entry.userNamed = true; }
      if (meta?.email) entry.email = meta.email;
      if (meta?.plan) entry.plan = meta.plan;
      if (!entry.userNamed && meta?.email) entry.label = meta.email; // 默认名升级为邮箱
    } else {
      entry = {
        id: `acc_${crypto.randomBytes(5).toString("hex")}`,
        label: String(label || meta?.email || HaloAuthVault.defaultLabel(credential)),
        type: credential.type,
        fingerprint: fp,
        savedAt: Date.now(),
        email: meta?.email || null,
        plan: meta?.plan || null,
        credential,
      };
    }
    const next = previous ? accounts.map(item => item === previous ? entry : item) : [...accounts, entry];
    this.#commit(providerId, next, entry.id);
    // The quota refresh path and SDK consumers retain references to entries.
    if (previous) {
      Object.assign(previous, entry);
      delete previous.credentialLost;
      next[next.indexOf(entry)] = previous;
      return previous;
    }
    return entry;
  }

  // Explicit edits are transactional. Preserve the previous in-memory rows if
  // encryption or disk I/O fails so the next save cannot apply a rejected edit.
  #commit(providerId, rows, active) {
    const previous = this.data;
    const accounts = { ...previous.accounts, [providerId]: rows };
    const selected = { ...previous.active, [providerId]: active };
    if (!rows.length) delete accounts[providerId];
    if (!active) delete selected[providerId];
    this.data = { ...previous, accounts, active: selected };
    try { this.save(); }
    catch (error) { this.data = previous; throw error; }
  }

  remove(providerId, accountId) {
    const accounts = this.list(providerId);
    const idx = accounts.findIndex((a) => a.id === accountId);
    if (idx < 0) return false;
    const active = this.data.active[providerId];
    this.#commit(providerId, accounts.filter((_, index) => index !== idx), active === accountId ? null : active);
    return true;
  }

  rename(providerId, accountId, label) {
    const entry = this.find(providerId, accountId);
    if (!entry) return false;
    const edited = { ...entry, label: String(label || "").trim() || entry.label, userNamed: true };
    if (this.#locked.has(entry)) this.#locked.set(edited, this.#locked.get(entry));
    const rows = this.data.accounts[providerId].map(item => item === entry ? edited : item);
    this.#commit(providerId, rows, this.data.active[providerId]);
    return true;
  }

  setActive(providerId, accountId) {
    this.data.active[providerId] = accountId;
    this.save();
  }

  /** 凭据指纹：oauth 优先用 accountId（刷新令牌轮换后身份仍稳定） */
  static fingerprint(credential) {
    try {
      const base = credential.type === "oauth"
        ? (credential.accountId ? `aid:${credential.accountId}` : `t:${credential.refresh || ""}|${credential.access || ""}`)
        : `k:${credential.key || ""}|env:${JSON.stringify(credential.env || {})}`;
      return crypto.createHash("sha256").update(`${credential.type}::${base}`).digest("hex").slice(0, 16);
    } catch {
      return null;
    }
  }

  /** 从 OAuth access token（JWT）本地解码账号元信息（邮箱 / 订阅类型），不联网 */
  static jwtMeta(credential) {
    try {
      if (credential?.type !== "oauth" || typeof credential.access !== "string") return null;
      const b64 = credential.access.split(".")[1];
      if (!b64) return null;
      const payload = JSON.parse(Buffer.from(b64.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
      const auth = payload?.["https://api.openai.com/auth"] || {};
      const profile = payload?.["https://api.openai.com/profile"] || {};
      const email = String(profile.email || payload.email || "").trim() || null;
      const plan = String(auth.chatgpt_plan_type || "").trim() || null;
      return { email, plan };
    } catch {
      return null;
    }
  }

  static defaultLabel(credential) {
    if (credential.type === "oauth") {
      const aid = credential.accountId ? String(credential.accountId) : "";
      return aid ? `OAuth · ${aid.slice(0, 8)}` : `OAuth · ${HaloAuthVault.fingerprint(credential)?.slice(0, 6) || "?"}`;
    }
    return `Key · ${HaloAuthVault.fingerprint(credential)?.slice(0, 8) || "?"}`;
  }
}
