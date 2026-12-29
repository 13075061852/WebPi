import fs from 'node:fs';
import path from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { writePrivateFile } from '../private-json.mjs';
import { transcriptBytes } from '../../shared/terminal-retention.mjs';

const format = 'pi-halo-terminal-v2';
const slots = 64;
const slotBytes = transcriptBytes / slots;
const payloadBytes = slotBytes - 4 - 12 - 16; // sequence, GCM nonce and tag
const suffix = /^\.(?:[0-9]|[1-5][0-9]|6[0-3])\.log\.enc$/;

export class TerminalDataError extends Error {
  constructor(message = '终端记录无法解密或校验失败，已停止写入以保护原文件。请使用原系统账号并检查记录文件后重启。') { super(message); }
}

// The OS only wraps one random key. Bind each encrypted value to its purpose,
// terminal and position so ciphertext from another file cannot be replayed here.
export class TerminalVault {
  #key;
  #wrappedKey;
  /** @type {Map<string, number>} */
  #latest = new Map();

  /**
   * @param {string} directory
   * @param {{seal:(value:string)=>string|null, unseal:(value:string)=>string|null}} codec
   * @param {{format:string, wrappedKey:string, ciphertext:string}} [envelope]
   */
  constructor(directory, codec, envelope) {
    this.directory = directory;
    try {
      if (envelope) {
        if (envelope.format !== format || typeof envelope.wrappedKey !== 'string') throw new TerminalDataError();
        this.#wrappedKey = envelope.wrappedKey;
        const decoded = codec.unseal(this.#wrappedKey);
        if (!decoded) throw new TerminalDataError();
        this.#key = Buffer.from(decoded, 'base64');
        if (this.#key.length !== 32 || this.#key.toString('base64') !== decoded) throw new TerminalDataError();
      } else {
        this.#key = randomBytes(32);
        const encoded = this.#key.toString('base64');
        const wrapped = codec.seal(encoded);
        if (!wrapped || wrapped === encoded || codec.unseal(wrapped) !== encoded) throw Error();
        this.#wrappedKey = wrapped;
      }
    } catch {
      if (envelope) throw new TerminalDataError();
      throw new TerminalDataError('系统加密不可用，已暂停终端记录。请检查系统密钥服务后重启。');
    }
  }
  /** @param {string} context @param {Buffer} bytes */
  #seal(context, bytes) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.#key, nonce);
    cipher.setAAD(Buffer.from(format + ':' + context));
    const body = cipher.update(bytes);
    return Buffer.concat([nonce, body, cipher.final(), cipher.getAuthTag()]);
  }
  /** @param {string} context @param {Buffer} bytes */
  #open(context, bytes) {
    try {
      if (bytes.length < 28) throw Error();
      const decipher = createDecipheriv('aes-256-gcm', this.#key, bytes.subarray(0, 12));
      decipher.setAAD(Buffer.from(format + ':' + context));
      decipher.setAuthTag(bytes.subarray(-16));
      const plaintext = decipher.update(bytes.subarray(12, -16));
      decipher.final(); // Authenticate before releasing any plaintext.
      return plaintext;
    } catch { throw new TerminalDataError(); }
  }
  /** @param {object} data */
  encodeIndex(data) {
    const ciphertext = this.#seal('index', Buffer.from(JSON.stringify(data))).toString('base64');
    return JSON.stringify({ format, wrappedKey: this.#wrappedKey, ciphertext });
  }
  /** @param {{ciphertext:string}} envelope */
  decodeIndex(envelope) {
    try {
      const bytes = Buffer.from(envelope.ciphertext, 'base64');
      if (bytes.toString('base64') !== envelope.ciphertext) throw Error();
      return JSON.parse(this.#open('index', bytes).toString('utf8'));
    } catch { throw new TerminalDataError(); }
  }
  /** @param {string} id @param {readonly string[]} commands */
  archive(id, commands) {
    const file = path.join(this.directory, id + '.commands.enc');
    if (fs.existsSync(file)) {
      this.#open('commands:' + id, fs.readFileSync(file));
      return;
    }
    writePrivateFile(file, this.#seal('commands:' + id, Buffer.from(JSON.stringify(commands))));
  }
  /** @param {string} id */
  #files(id) {
    return fs.readdirSync(this.directory)
      .filter(name => name.startsWith(id + '.') && suffix.test(name.slice(id.length)))
      .map(name => path.join(this.directory, name));
  }
  /** @param {string} id @param {number} sequence */
  #file(id, sequence) {
    return path.join(this.directory, id + '.' + sequence % slots + '.log.enc');
  }
  /** @param {string} id @param {string} file */
  #read(id, file) {
    const size = fs.statSync(file).size;
    if (size <= 32 || size > slotBytes) throw new TerminalDataError();
    const block = fs.readFileSync(file);
    const sequence = block.readUInt32BE(0);
    if (file !== this.#file(id, sequence)) throw new TerminalDataError();
    const bytes = this.#open('output:' + id + ':' + sequence, block.subarray(4));
    return { sequence, bytes };
  }
  /** @param {string} id @param {number} limit */
  tail(id, limit) {
    // Verify every slot but keep only enough plaintext to restore the visible
    // tail. All except the newest block are full, regardless of wrap position.
    const blocks = [], files = this.#files(id);
    const needed = limit ? Math.ceil(limit / payloadBytes) + 1 : 0;
    let latest = -1, first = Infinity;
    for (const file of files) {
      const block = this.#read(id, file);
      latest = Math.max(latest, block.sequence);
      first = Math.min(first, block.sequence);
      if (!needed) continue;
      blocks.push(block);
      blocks.sort((a, b) => b.sequence - a.sequence);
      if (blocks.length > needed) blocks.pop();
    }
    // Sequence modulo slots is checked against the file name in #read.
    // Unique slots within this range therefore form one contiguous window.
    if (files.length !== Math.min(slots, latest + 1) || first < latest + 1 - files.length) throw new TerminalDataError();
    this.#latest.set(id, latest);
    const result = [];
    for (const { bytes } of blocks) {
      if (limit <= 0) break;
      result.unshift(bytes.subarray(-limit));
      limit -= bytes.length;
    }
    return Buffer.concat(result);
  }
  /** @param {string} id @param {string} output */
  append(id, output) {
    // Commit one authenticated slot at a time. On interruption the previous
    // files remain readable, without a half-written record at the end of a log.
    if (!this.#latest.has(id)) this.tail(id, 0);
    let sequence = this.#latest.get(id) ?? -1;
    let pending = Buffer.from(output).subarray(-slots * payloadBytes);
    if (sequence >= 0) {
      const last = this.#read(id, this.#file(id, sequence));
      if (last.sequence !== sequence) throw new TerminalDataError();
      if (last.bytes.length < payloadBytes) pending = Buffer.concat([last.bytes, pending]);
      else sequence++;
    } else sequence = 0;
    while (pending.length) {
      const file = this.#file(id, sequence);
      // Verify a slot before evicting it, including after external file changes.
      if (sequence !== this.#latest.get(id) && sequence >= slots
        && this.#read(id, file).sequence !== sequence - slots) throw new TerminalDataError();
      const header = Buffer.alloc(4);
      header.writeUInt32BE(sequence);
      const body = this.#seal('output:' + id + ':' + sequence, pending.subarray(0, payloadBytes));
      writePrivateFile(file, Buffer.concat([header, body]));
      this.#latest.set(id, sequence++);
      pending = pending.subarray(payloadBytes);
    }
  }
  /** @param {string} id */
  remove(id) {
    this.#latest.delete(id);
    for (const file of this.#files(id)) fs.unlinkSync(file);
  }
}
