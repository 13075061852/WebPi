import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

/**
 * 多账户凭据保管库（~/.pi/agent/halo-accounts.json）
 * 每个供应商可保存多个登录身份；「切换账户」= 把保存的凭据写回
 * auth.json（走 pi 的文件锁写入路径）+ 刷新模型快照，与 pi CLI 完全互通。
 */
export class HaloAuthVault {
  /** @param file 保管库文件路径
   *  @param seal  (plaintext:string) => encrypted string|null（来自主进程 safeStorage）
   *  @param unseal (encrypted:string) => plaintext string|null；两者缺省 = 明文存储（回退） */
  constructor(file = path.join(os.homedir(), ".pi", "agent", "halo-accounts.json"), seal = null, unseal = null) {
    this.file = file;
    this.seal = seal;
    this.unseal = unseal;
    this.data = { version: 1, active: {}, accounts: {} };
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      if (raw && typeof raw === "object") {
        if (raw.active && typeof raw.active === "object") this.data.active = raw.active;
        if (raw.accounts && typeof raw.accounts === "object") {
          this.data.accounts = {};
          for (const [k, arr] of Object.entries(raw.accounts)) {
            this.data.accounts[k] = Array.isArray(arr) ? arr.map((a) => this.#decEntry(a)) : arr;
          }
        }
      }
    } catch { /* Start empty when missing or unreadable. */ }
  }

  /* 落盘前加密 credential（内存中保持明文，与 auth.json 同生命周期） */
  #encEntry(entry) {
    const c = entry?.credential;
    if (!c || typeof c !== "object" || c.__enc || !this.seal) return entry;
    const sealed = this.seal(JSON.stringify(c));
    return sealed ? { ...entry, credential: { __enc: "v1", data: sealed } } : entry;
  }

  /* 读入时解密；解密失败（密钥环境变化）则标记凭据丢失，避免把密文当明文写回 auth.json */
  #decEntry(entry) {
    const c = entry?.credential;
    if (c && c.__enc === "v1" && this.unseal) {
      try {
        const plain = JSON.parse(this.unseal(String(c.data)) || "null");
        if (plain && typeof plain === "object") return { ...entry, credential: plain };
      } catch { /* Mark credential lost below. */ }
      return { ...entry, credential: null, credentialLost: true };
    }
    return entry;
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const out = { ...this.data, accounts: {} };
      for (const [k, arr] of Object.entries(this.data.accounts)) {
        out.accounts[k] = Array.isArray(arr) ? arr.map((a) => this.#encEntry(a)) : arr;
      }
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(out, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch { /* Best effort durability; caller handles next read. */ }
  }

  list(providerId) {
    return Array.isArray(this.data.accounts[providerId]) ? this.data.accounts[providerId] : [];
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
    const accounts = (this.data.accounts[providerId] = this.list(providerId));
    let entry = accounts.find((a) => a.fingerprint === fp) || null;
    if (!entry && credential.type === "oauth" && credential.accountId) {
      entry = accounts.find((a) => a.credential?.type === "oauth" && a.credential?.accountId === credential.accountId) || null;
      if (entry) entry.fingerprint = fp;
    }
    if (entry) {
      entry.credential = credential; // 令牌可能已刷新，始终保留最新
      entry.savedAt = Date.now();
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
      accounts.push(entry);
    }
    this.data.active[providerId] = entry.id;
    this.save();
    return entry;
  }

  remove(providerId, accountId) {
    const accounts = this.list(providerId);
    const idx = accounts.findIndex((a) => a.id === accountId);
    if (idx < 0) return false;
    accounts.splice(idx, 1);
    if (!accounts.length) delete this.data.accounts[providerId];
    if (this.data.active[providerId] === accountId) delete this.data.active[providerId];
    this.save();
    return true;
  }

  rename(providerId, accountId, label) {
    const entry = this.find(providerId, accountId);
    if (!entry) return false;
    entry.label = String(label || "").trim() || entry.label;
    entry.userNamed = true; // 用户自定义名：后续不再被邮箱自动覆盖
    this.save();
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
    const k = String(credential.key || "");
    return k.length > 12 ? `Key · ${k.slice(0, 6)}…${k.slice(-4)}` : `Key · ${HaloAuthVault.fingerprint(credential)?.slice(0, 6) || "?"}`;
  }
}
