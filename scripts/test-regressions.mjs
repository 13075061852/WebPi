import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Local regressions: bundled/offline Pi only; no saved accounts, GUI or Office installation required.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Longest-running tests are listed first so worker pool scheduling minimizes tail latency.
const tests = [
  'verify-git-repositories',
  'verify-store-proxy', 'verify-startup-runtime', 'verify-environment-fallback', 'verify-preview-performance',
  'verify-release-workflow', 'verify-fixture-portability', 'verify-release-preflight', 'verify-release-upload', 'verify-release-inputs', 'verify-release-local',
  'verify-desktop-control', 'verify-desktop-app', 'verify-desktop-opening', 'verify-desktop-status', 'verify-desktop-engine', 'verify-desktop-handoff',
  'verify-desktop-frames', 'verify-desktop-uia', 'verify-system-reader',
  'verify-desktop-strokes', 'verify-desktop-pace', 'verify-desktop-keyboard',
  'verify-desktop-observation', 'verify-desktop-targets', 'verify-ipc-parity', 'verify-logger', 'verify-renderer-modules', 'verify-workspace-switcher', 'verify-naive-session', 'verify-stepfun-session', 'verify-dynamic-models',
  'verify-workspace-engine', 'verify-workspace-import', 'verify-workspace-memory', 'verify-installer-native', 'verify-installer-progress', 'verify-installer-process',
  'verify-installer-dependencies', 'verify-window-state', 'verify-terminal-memory', 'verify-terminal-command-history',
  'verify-secure-persistence', 'verify-conversation-pages', 'verify-renderer-state',
  'verify-conversation-index', 'verify-session-engine', 'verify-ipc-contracts', 'verify-write-recovery', 'verify-session-retention',
  'verify-release-history', 'verify-release-history-ui', 'verify-release-history-fetch',
  'verify-live-settings', 'verify-live-settings-ui', 'verify-live-network', 'verify-live-network-relay',
  'verify-live-speech', 'verify-live-vad', 'verify-live-input', 'verify-live-media',
  'verify-live-bailian', 'verify-live-minimax', 'verify-live-doubao', 'verify-live-doubao3',
  'verify-live-sensevoice', 'verify-live-sensevoice-turn', 'verify-live-providers',
  'verify-live-captions', 'verify-live-caption-window', 'verify-live-caption-controls', 'verify-live-caption-command',
  'verify-live-call', 'verify-live-choices', 'verify-live-desktop', 'verify-live-events', 'verify-live-stream', 'verify-live-session', 'verify-live-pi',
  'verify-live-project-query', 'verify-live-lookups', 'verify-live-picker',
  'verify-live-web', 'verify-live-search-results', 'verify-live-weather-query', 'verify-live-weather',
  'verify-app-updates', 'verify-update-notes', 'verify-update-tasks', 'verify-image-generation', 'verify-image-progress', 'verify-image-card-timing', 'verify-artifact-files',
  'verify-turn-cost', 'verify-subscription-usage', 'verify-quota-refresh', 'verify-quota-auth',
  'verify-quota-kimi', 'verify-quota-copilot', 'verify-quota-claude', 'verify-quota-subscriptions',
  'verify-quota-google-ultra', 'verify-quota-platforms', 'verify-quota-accounts',
  'verify-context-rate', 'verify-compaction-feedback', 'verify-compaction-queue', 'verify-completion-notifications', 'verify-app-identity',
  'verify-package-search', 'verify-package-updates', 'verify-package-removal', 'verify-tree-watch', 'verify-store-batching', 'verify-usage-cache',
  'verify-subagent-delegation', 'verify-subagent-runner', 'verify-next-prompt',
  'verify-connectivity', 'verify-cloudflare', 'verify-global-proxy', 'verify-windows-proxy',
  'verify-icon-library', 'verify-file-icons', 'verify-text-file-editor', 'verify-file-snapshot',
  'verify-git-commit-message',
  'verify-pi-command', 'verify-bundled-pi', 'verify-kernel-prompts', 'verify-builtin-lifecycle', 'verify-builtin-skills', 'verify-server-prompt', 'verify-environment-detection', 'verify-environment-manager', 'verify-environment-repair', 'verify-github-auth', 'verify-video-generation',
  'verify-video-domestic', 'verify-video-international', 'verify-video-platforms', 'verify-video-apimart', 'verify-video-pricing', 'verify-video-workflow', 'verify-video-billing', 'verify-video-confirmations', 'verify-video-progress',
  'verify-video-history', 'verify-video-history-ui', 'verify-video-subtitles',
  'verify-theme-images',
  'verify-session-integrity', 'verify-session-files', 'verify-conversation-meta', 'verify-conversation-switch', 'verify-startup', 'verify-project-selection', 'verify-account-integrity', 'verify-auth-device-id', 'verify-server-tools', 'verify-server-delete',
  'verify-project-concurrency', 'verify-project-focus', 'verify-session-models', 'verify-server-exec',
  'verify-server-groups', 'verify-server-history', 'verify-server-latency', 'verify-server-ports', 'verify-server-workspace', 'verify-servers', 'verify-server-tool', 'verify-office-runtime',
  'verify-mentions', 'verify-project-new-session', 'verify-conversation-history', 'verify-history-render', 'verify-session-delete-ui', 'verify-session-preview-state', 'verify-project-groups',
  'verify-composer-events', 'verify-queue-images', 'verify-queue-promotion', 'verify-immediate-steering', 'verify-queue-remove', 'verify-queue-reorder', 'verify-office-protocol', 'verify-ipc-sender',
  'verify-session-queue', 'verify-preview-races', 'verify-preview-refresh', 'verify-preview-motion',
  'verify-server-preview', 'verify-preview-cleanup', 'verify-preview-file', 'verify-preview-inspection', 'verify-workspace-path', 'verify-website-address',
  'verify-trusted-ui-url', 'verify-thinking-batch', 'verify-user-message', 'verify-attachment-preview',
  'verify-office', 'verify-office-failures', 'verify-office-efficiency', 'verify-document-resize',
].map(name => `test/${name}.mjs`);
tests.push('test/check-touch-script.mjs', 'test/e2e/verify-stream-render.mjs', 'scripts/verify-theme-cloud.mjs');

const sandbox = mkdtempSync(path.join(os.tmpdir(), 'halo-regressions-'));
// No inherited account, API key or user plugin can make a local test pass
// when the same test would fail on a clean CI runner.
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/(?:TOKEN|SECRET|PASSWORD|API_KEY|CREDENTIAL)/i.test(key)));

function runSingleTest(file, index) {
  const started = Date.now();
  const home = path.join(sandbox, `t-${index}`);
  const testEnv = {
    ...baseEnv,
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, 'roaming'),
    LOCALAPPDATA: path.join(home, 'local'),
    PI_CODING_AGENT_DIR: path.join(home, 'agent'),
    PI_OFFLINE: '1',
  };
  for (const dir of [testEnv.APPDATA, testEnv.LOCALAPPDATA, testEnv.PI_CODING_AGENT_DIR]) mkdirSync(dir, { recursive: true });
  return new Promise(resolve => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const child = spawn(process.execPath, [file], { cwd: root, env: testEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const finish = (code, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ index, file, code, error, durationMs: Date.now() - started, stdout, stderr });
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(null, `Timed out after 150s`);
    }, 150000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', error => finish(null, error.message));
    child.on('close', code => finish(code, undefined));
  });
}

const results = [];
const concurrency = Math.max(1, Math.min(4, Number(process.env.HALO_REGRESSION_JOBS) || os.availableParallelism()));
let nextIndex = 0;
let failed = false;
const wallStarted = Date.now();

try {
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (!failed && nextIndex < tests.length) {
      const idx = nextIndex++;
      const file = tests[idx];
      const outcome = await runSingleTest(file, idx);
      const ok = outcome.code === 0 && !outcome.error;
      const prefix = ok ? 'PASS' : 'FAIL';
      process.stdout.write(`${prefix} ${file} (${(outcome.durationMs / 1000).toFixed(2)}s)\n`);
      if (!ok) {
        if (outcome.stdout) process.stdout.write(outcome.stdout);
        if (outcome.stderr) process.stderr.write(outcome.stderr);
        if (outcome.error) console.error(outcome.error);
        failed = true;
      }
      results.push({ file: outcome.file, code: outcome.code, error: outcome.error, durationMs: outcome.durationMs, _index: outcome.index });
    }
  }));
} finally {
  if (path.dirname(path.resolve(sandbox)) !== path.resolve(os.tmpdir()) || !path.basename(sandbox).startsWith('halo-regressions-')) throw Error('Unsafe test cleanup');
  rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

results.sort((a, b) => a._index - b._index);
const serialized = results.map(({ _index, ...rest }) => rest);
const passed = serialized.filter(result => result.code === 0 && !result.error).length;
const wallMs = Date.now() - wallStarted;
mkdirSync(path.join(root, 'test/results'), { recursive: true });
writeFileSync(path.join(root, 'test/results/regressions.json'), JSON.stringify({
  at: new Date().toISOString(), isolated: true, concurrency, wallMs, skipped: tests.length - serialized.length, results: serialized,
}, null, 2));
console.log(`REGRESSIONS ${passed}/${tests.length} passed in ${(wallMs / 1000).toFixed(1)}s (concurrency=${concurrency})`);
process.exitCode = passed === tests.length ? 0 : 1;
