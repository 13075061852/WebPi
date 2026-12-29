import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { detectEnvironment, refreshProcessPath } from './environment-detection.mjs';
import { ensureUserPath, installOfficialTool, officialInstallAvailable } from './environment-fallback.mjs';
import { redactDiagnostics } from '../../shared/environment-diagnostics.mjs';
import { environmentRepairPrompt } from './environment-repair.mjs';

const PACKAGES = Object.freeze({ python: 'Python.Python.3.14', node: 'OpenJS.NodeJS.LTS', git: 'Git.Git' });
const cleanOutput = value => redactDiagnostics(value).trim();
const needsSetup = tool => !tool.installed || Boolean(tool.problem);
const allReady = tools => Object.keys(PACKAGES).every(id => tools.some(tool => tool.id === id && !needsSetup(tool)));

/** @typedef {{only?: string[], pathOnly?: boolean, preferOfficial?: boolean, signal?: AbortSignal}} ConfigurationOptions */

const httpProxy = env => env.https_proxy || env.HTTPS_PROXY || env.http_proxy || env.HTTP_PROXY || env.all_proxy || env.ALL_PROXY;
export function supportsWinGetProxy(version) {
  const [major, minor] = String(version || '').replace(/^v/, '').split('.').map(Number);
  return major > 1 || (major === 1 && minor >= 8);
}

/**
 * @param {string} id
 * @param {NodeJS.ProcessEnv} [env]
 * @param {Partial<Awaited<ReturnType<typeof detectEnvironment>>['installer']>} [installer]
 */
export function installArguments(id, env = process.env, { version } = {}) {
  if (!Object.hasOwn(PACKAGES, id)) throw Error('不支持的环境');
  const args = ['install', '--id', PACKAGES[id], '--exact', '--source', 'winget', '--scope', id === 'node' ? 'machine' : 'user',
    '--silent', '--accept-package-agreements', '--accept-source-agreements'];
  // Python's launcher defaults to all users independently of InstallAllUsers.
  // Keep the interpreter and pip user-scoped without a separate launcher UAC prompt.
  if (id === 'python') args.push('--override', '/quiet /norestart InstallAllUsers=0 PrependPath=1 Include_launcher=0 Include_test=0');
  // WinGet uses its own HTTP stack, so pass the user's configured HTTP proxy.
  // This flag was added in 1.8; older clients use the official download fallback.
  const proxy = httpProxy(env);
  if (proxy && /^https?:\/\//i.test(proxy) && supportsWinGetProxy(version)) args.push('--proxy', proxy);
  return args;
}

// HRESULTs from Microsoft's AppInstallerErrors.h. Preserve cancellation, policy,
// integrity and reboot boundaries; these must never trigger another installer.
export function installerFailure(result = {}) {
  const code = result.code >>> 0;
  if (result.cancelled || [0x800704c7, 0x8a15010c, 0x8a150005, 0x8a150077, 1602].includes(code)) return { stop: true, reason: '已取消安装，后续配置已停止。' };
  if (result.timedOut) return { stop: true, reason: '安装超时，已停止后续配置。请检查是否仍有安装窗口，完成后重新检测。' };
  if (result.code === null) return { stop: true, reason: '安装进程异常中止，请检查安装状态后重新检测。' };
  if (result.rebootRequired || [3010, 1641, 0x80070bc2, 0x8a150109, 0x8a15010a, 0x8a15010b].includes(code)) return { stop: true, reason: '安装程序要求重启 Windows。请重启后重新检测。' };
  if ([1618, 0x8a150102].includes(code)) return { stop: true, reason: '另一个安装程序正在运行，请等待其结束后重试。' };
  if (result.integrityFailure || [0x8a15000a, 0x8a150011, 0x8a15002d, 0x8a15002e, 0x8a15003f, 0x8a15005e, 0x8a150060].includes(code)) return { stop: true, reason: '安装源或安装包安全校验失败，已停止配置。请检查网络或安全软件后重试。' };
  if ([1625, 0x800704ec, 0x8a15001b, 0x8a15001c, 0x8a15003a, 0x8a15010f, 0x8a15006c].includes(code)) return { stop: true, reason: '系统或组织策略禁止安装，请联系此电脑的管理员。' };
  if ([112, 0x80070070, 0x8a150105].includes(code)) return { stop: true, reason: '磁盘空间不足，请清理空间后重试。' };
  if ([1633, 0x8a150113].includes(code)) return { stop: true, reason: '当前 Windows 版本或系统架构不受此安装包支持。' };
  if (result.code === 0) return { stop: false, reason: '安装程序已结束，但尚未检测到可用命令。请重新检测或查看详细日志。' };
  if (result.error) return { stop: false, reason: cleanOutput(result.error).slice(0, 350) };
  const suffix = Number.isInteger(result.code) ? `（退出码 ${result.code} / 0x${code.toString(16).toUpperCase().padStart(8, '0')}）` : '';
  return { stop: false, reason: `配置失败${suffix}，请检查下载网络、代理连接或安装日志。` };
}

function checkResult(result, signal) {
  signal?.throwIfAborted();
  const failure = installerFailure(result);
  if (failure.stop) throw Object.assign(Error(failure.reason), result);
}

/**
 * @param {string} executable
 * @param {string[]} args
 * @param {{onOutput?: (message: string) => void, timeout?: number, env?: NodeJS.ProcessEnv, cwd?: string}} [options]
 * @returns {Promise<{code: number | null, output: string, stdout?: string, error?: string, timedOut?: boolean}>}
 */
export function runEnvironmentInstaller(executable, args, { onOutput = () => {}, timeout = 20 * 60 * 1000, env = process.env, cwd } = {}) {
  return new Promise(resolve => {
    let child, output = '', settled = false, timer, timingOut = false;
    const finish = result => {
      if (settled) return;
      settled = true; clearTimeout(timer); resolve({ ...result, output: cleanOutput(output).slice(-3000) });
    };
    try { child = spawn(executable, args, { env, cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (error) { finish({ code: -1, error: error.message }); return; }
    for (const stream of [child.stdout, child.stderr]) {
      // A credential header can arrive in multiple chunks. Redact complete
      // lines before publishing or retaining them, even on the final line.
      let pending = '';
      const flush = () => {
        const message = cleanOutput(pending);
        pending = '';
        if (!message || /^[\s\-\\|/]+$/.test(message)) return;
        output = (output + message + '\n').slice(-8000);
        onOutput(message.slice(-1000));
      };
      stream.setEncoding('utf8');
      stream.on('data', text => {
        if (settled) return;
        const lines = text.split(/[\r\n]+/);
        for (let i = 0; i < lines.length; i++) {
          pending = (pending + lines[i]).slice(0, 16384);
          if (i < lines.length - 1) flush();
        }
      });
      stream.on('end', () => { if (!settled) flush(); });
    }
    timer = setTimeout(() => {
      timingOut = true;
      const timedOut = () => finish({ code: -1, timedOut: true, error: '配置超时，请检查 Windows 安装程序状态后重新检测' });
      // Killing only winget leaves its installer child running into the next retry.
      if (process.platform === 'win32' && child.pid) {
        const killer = spawn(path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
        killer.on('error', () => { try { child.kill(); } catch {} timedOut(); });
        killer.on('close', timedOut);
        timer = setTimeout(timedOut, 5000);
      } else { try { child.kill(); } catch {} timedOut(); }
    }, timeout);
    child.on('error', error => finish({ code: -1, error: error.message }));
    child.on('close', code => { if (!timingOut) finish({ code }); });
  });
}

export class EnvironmentManager {
  /**
   * @param {{detect?: typeof detectEnvironment, refreshPath?: typeof refreshProcessPath,
   *   run?: typeof runEnvironmentInstaller, fallback?: typeof installOfficialTool,
   *   repairPath?: typeof ensureUserPath, fallbackAvailable?: typeof officialInstallAvailable,
   *   fetcher?: typeof fetch, env?: NodeJS.ProcessEnv, arch?: NodeJS.Architecture, platform?: NodeJS.Platform,
   *   onChange?: (state: ReturnType<EnvironmentManager['snapshot']>) => void}} [options]
   */
  constructor({ detect = detectEnvironment, refreshPath = refreshProcessPath, run = runEnvironmentInstaller, fallback = installOfficialTool, repairPath = ensureUserPath, fallbackAvailable = officialInstallAvailable, fetcher, env = process.env, arch = os.arch(), platform = process.platform, onChange = () => {} } = {}) {
    this.detect = detect;
    this.refreshPath = refreshPath;
    this.run = run;
    this.fallback = fallback;
    this.repairPath = repairPath;
    this.fallbackAvailable = fallbackAvailable;
    this.fetcher = fetcher;
    this.env = env;
    this.arch = arch;
    this.platform = platform;
    this.onChange = onChange;
    this.state = { platform, installer: { available: false, name: 'WinGet' }, tools: [], installing: false, progress: [], updatedAt: null, revision: 0, repair: null };
    this.job = null;
    this.scan = null;
  }
  snapshot() { return structuredClone(this.state); }
  async repairPrompt() {
    if (this.state.installing) throw Error('请等待自动配置结束后再使用 AI 修复');
    return environmentRepairPrompt(await this.status());
  }
  publish() { this.state.revision++; this.onChange(this.snapshot()); }
  progress(id, state, message, details, blocked = false) {
    this.state.progress.push({ id, state, message: cleanOutput(message), ...(details ? { details: cleanOutput(details).slice(-3000) } : {}), ...(blocked ? { blocked: true } : {}), at: Date.now() });
    this.state.progress = this.state.progress.slice(-60);
    this.publish();
  }
  async detectCurrent() {
    // Keep the environment inherited by new terminals and Pi in sync with the
    // detection result, including when another installer changed PATH recently.
    const options = { env: this.env, platform: this.platform, arch: this.arch };
    await this.refreshPath(options);
    const result = await this.detect({ ...options, pathRefreshed: true });
    const fallback = this.fallbackAvailable({ platform: result.platform, arch: this.arch, env: this.env });
    const download = Boolean((result.installer.available && result.installer.path) || fallback);
    const automaticAvailable = result.tools.some(tool => needsSetup(tool) && tool.problem !== 'conflict' &&
      (tool.problem === 'path' ? Boolean(tool.repairPaths?.length) : download));
    return { ...result, arch: this.arch, osRelease: os.release(), installer: { ...result.installer, automaticAvailable } };
  }
  async status() {
    if (this.state.installing) return this.snapshot();
    if (!this.scan) {
      this.scan = this.detectCurrent().then(result => {
        // A manual rescan may observe a fix made outside the app. Never show a
        // previous repair outcome next to a different set of available tools.
        if (this.state.repair && this.state.repair.status !== 'running' &&
            JSON.stringify(result.tools) !== JSON.stringify(this.state.tools)) this.state.repair = null;
        Object.assign(this.state, result); this.publish();
      }).finally(() => { this.scan = null; });
    }
    await this.scan;
    return this.snapshot();
  }
  /** @param {ConfigurationOptions} [options] */
  start(options = {}) {
    if (this.job) return this.snapshot();
    if (this.state.repair?.status !== 'running') this.state.repair = null;
    this.state.installing = true; this.state.progress = [];
    this.progress(null, 'checking', '正在检测系统环境，仅配置缺失项…');
    this.job = this.configure(options).catch(error => {
      if (options.signal?.aborted) return;
      const failure = installerFailure(error);
      this.progress(null, 'error', failure.stop ? failure.reason : error.message || '环境配置失败', error.output, failure.stop);
    }).finally(() => {
      this.state.installing = false; this.job = null; this.publish();
    });
    return this.snapshot();
  }
  async rescan(signal) {
    signal?.throwIfAborted();
    Object.assign(this.state, await this.detectCurrent());
    signal?.throwIfAborted();
  }
  async verify(tool, signal) {
    signal?.throwIfAborted();
    let current = this.state.tools.find(item => item.id === tool.id);
    if (!current) throw Error('无法确认当前环境，请重新检测。');
    if (current.problem === 'conflict') throw Error(current.error || 'PATH 优先匹配的命令不可用，请检查 PATH 顺序。');
    // An installer can succeed without updating the command path. Never use
    // another installer to work around a located runtime or a failed PATH write.
    if (current.problem === 'path') {
      if (!current.repairPaths?.length) throw Error('无法确认需要添加的 PATH 目录。');
      this.progress(tool.id, 'installing', `正在将 ${tool.name} 加入当前用户 PATH…`);
      signal?.throwIfAborted();
      const result = await this.repairPath(current.repairPaths, { run: this.run, env: this.env, signal });
      checkResult(result, signal);
      if (result.code !== 0) throw Object.assign(Error(result.error || '无法更新当前用户 PATH，请查看系统权限设置。'), result);
      await this.rescan(signal);
      current = this.state.tools.find(item => item.id === tool.id);
      if (!current || needsSetup(current)) throw Error(`${tool.name} 已安装，但 PATH 修复后仍不可用，请查看系统环境变量。`);
    }
    return current;
  }
  /** @param {ConfigurationOptions} [options] */
  async configure({ only, signal, preferOfficial = false, pathOnly = false } = {}) {
    const allowed = new Set(only === undefined ? Object.keys(PACKAGES) : Array.isArray(only) ? only : []);
    if (this.scan) await this.scan;
    await this.rescan(signal);
    const missing = this.state.tools.filter(needsSetup);
    if (allReady(this.state.tools)) { this.progress(null, 'done', 'Python、Node.js、Git 均已安装，无需重复配置'); return; }
    for (const tool of missing) {
      if (!Object.hasOwn(PACKAGES, tool.id) || !allowed.has(tool.id) || (pathOnly && tool.problem !== 'path')) continue;
      let result = {}, installed;
      try {
        // Reuse the initial scan or the full recheck following the last action.
        if (pathOnly && !this.state.tools.some(item => item.id === tool.id && item.problem === 'path')) continue;
        installed = await this.verify(tool, signal);
        if (installed.installed) { this.progress(tool.id, 'installed', `${tool.name} ${installed.version} 已可用`); continue; }
        if (pathOnly) continue;
        const canFallback = this.fallbackAvailable({ platform: this.state.platform, arch: this.arch, env: this.env });
        const installer = this.state.installer;
        const canUseWinGet = installer.available && installer.path;
        if (!canUseWinGet && !canFallback) throw Error(installer.error || '此电脑暂不支持自动安装，请查看安装说明。');
        // Node's WinGet MSI needs elevation. Its official ZIP includes npm/npx
        // and can be installed for the current user without administrator access.
        const direct = canFallback && (preferOfficial || !canUseWinGet || tool.id === 'node' || (httpProxy(this.env) && !supportsWinGetProxy(installer.version)));
        let lastOutput = 0;
        const onOutput = text => {
          if (signal?.aborted || Date.now() - lastOutput < 500) return;
          lastOutput = Date.now(); this.progress(tool.id, 'installing', text);
        };
        if (!direct) {
          this.progress(tool.id, 'installing', `正在通过 WinGet 安装 ${tool.name}…`);
          signal?.throwIfAborted();
          result = await this.run(installer.path, installArguments(tool.id, this.env, installer), { onOutput, env: this.env });
          checkResult(result, signal);
          await this.rescan(signal);
          installed = await this.verify(tool, signal);
        }
        if (direct || (!installed.installed && canFallback && result.code !== 0)) {
          signal?.throwIfAborted();
          if (!direct) this.progress(tool.id, 'retrying', 'WinGet 未完成配置，改用官方安装包。', result.output);
          signal?.throwIfAborted();
          this.progress(tool.id, 'installing', `正在为当前用户配置 ${tool.name}…`);
          signal?.throwIfAborted();
          result = await this.fallback(tool.id, { run: this.run, env: this.env, platform: this.state.platform, arch: this.arch, fetcher: this.fetcher, onOutput, signal });
          checkResult(result, signal);
          await this.rescan(signal);
          installed = await this.verify(tool, signal);
        }
      } catch (error) {
        signal?.throwIfAborted();
        result = { ...error, error: error.message };
        installed = null;
      }
      if (installed?.installed) this.progress(tool.id, 'installed', `${tool.name} ${installed.version} 已可用`);
      else {
        const failure = installerFailure(result);
        this.progress(tool.id, 'error', `${tool.name}：${failure.reason}`, result.output, failure.stop);
        // A reboot request can follow a successful installation. Refresh the
        // snapshot without running another installer or masking the stop reason.
        if (failure.stop) return this.rescan(signal);
      }
    }
    await this.rescan(signal);
    const failed = !allReady(this.state.tools);
    this.progress(null, failed ? 'error' : 'done', failed
      ? '部分环境未配置成功，可查看上方原因后重试；已安装的环境会自动跳过。'
      : '缺失环境已配置完成。新终端和本地 Pi 均可使用；已打开的终端请重新打开。');
  }
}
