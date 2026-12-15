import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/** @param {unknown} value @returns {value is Record<string,unknown>} */
export const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** @param {string} file @param {unknown} value */
export function writePrivateJson(file, value) {
  writePrivateFile(file, JSON.stringify(value, null, 2));
}

// Private files never use a shared temporary name. Keep the old file intact
// until the complete replacement is ready, including on a failed rename.
/** @param {string} file @param {string|Uint8Array} bytes */
export function writePrivateFile(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, bytes, { mode: 0o600, flag: 'wx', flush: true });
    fs.renameSync(temporary, file);
  } catch (error) {
    if (!isRecord(error) || error.code !== 'EEXIST') {
      try { fs.unlinkSync(temporary); } catch { /* May not have been created. */ }
    }
    throw error;
  }
}

// Both stores are opened before the renderer listens for warnings. Remember
// the first read failure and never let startup defaults replace unread data.
export class PrivateJsonFile {
  /** @type {string|null} */
  #readError = null;
  /** @type {((message:string)=>void)|null} */
  #listener = null;
  /** @type {string|null} */
  lastError = null;

  /** @param {string} file @param {string} label */
  constructor(file, label) {
    this.file = file;
    this.label = label;
  }

  /** @param {(message:string)=>void} listener */
  onError(listener) {
    this.#listener = listener;
    if (this.lastError) listener(this.lastError);
  }

  /** @param {string} message */
  report(message) {
    if (message === this.lastError) return;
    this.lastError = message;
    this.#listener?.(message);
  }

  /** @param {(data:Record<string, unknown>)=>boolean} validate */
  read(validate) {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!isRecord(data) || !validate(data)) throw new SyntaxError();
      return data;
    } catch (error) {
      if (isRecord(error) && error.code === 'ENOENT') return null;
      const problem = error instanceof SyntaxError ? '格式有误' : '读取失败';
      this.#readError = `${this.label}${problem}，已停止写入以保护原文件。请检查 ${path.basename(this.file)} 并重启应用。`;
      this.report(this.#readError);
      return null;
    }
  }

  /** @param {unknown} data */
  write(data) {
    if (this.#readError) throw Error(this.#readError);
    try {
      writePrivateJson(this.file, data);
      this.lastError = null;
    } catch {
      // Raw JSON parse errors and OS errors can include credentials or paths.
      const message = `${this.label}保存失败，请检查磁盘空间和写入权限后重试。`;
      this.report(message);
      throw Error(message);
    }
  }
}
