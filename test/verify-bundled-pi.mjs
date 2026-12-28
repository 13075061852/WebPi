import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';

// Use the real production SDK with no global Pi, credentials, user extensions,
// Git Bash or Node on PATH. No model request is made by this regression.
const originalEnv = { ...process.env };
const originalHome = os.homedir;
const originalTmpdir = os.tmpdir;
const originalFetch = globalThis.fetch;
const fixture = fs.mkdtempSync(path.join(originalTmpdir(), 'halo-bundled-pi-'));
const agentDir = path.join(fixture, '.pi', 'agent');
const project = path.join(fixture, 'project');
const windowsRoot = originalEnv.SystemRoot || originalEnv.WINDIR || 'C:\\Windows';
const allowedEnv = new Set(['SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'OS', 'PROCESSOR_ARCHITECTURE']);
// Hosted Windows runners take ~29s to initialize PowerShell with a fresh HOME.
// Keep the desktop deadline strict; only this integration fixture gets CI headroom.
const shellTimeoutSeconds = process.platform === 'win32' && originalEnv.GITHUB_ACTIONS === 'true' ? 60 : 15;
let bridge;
let networkRequests = 0;

try {
  for (const key of Object.keys(process.env)) {
    if (!allowedEnv.has(key.toUpperCase())) delete process.env[key];
  }
  Object.assign(process.env, {
    USERPROFILE: fixture,
    HOME: fixture,
    APPDATA: path.join(fixture, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(fixture, 'AppData', 'Local'),
    TEMP: fixture,
    TMP: fixture,
    PI_CODING_AGENT_DIR: agentDir,
    PI_OFFLINE: '1',
    PATH: process.platform === 'win32'
      ? [path.join(windowsRoot, 'System32'), path.join(windowsRoot, 'System32', 'WindowsPowerShell', 'v1.0')].join(path.delimiter)
      : '/usr/bin:/bin',
  });
  os.homedir = () => fixture;
  os.tmpdir = () => fixture;
  syncBuiltinESMExports();
  globalThis.fetch = async () => {
    networkRequests++;
    throw new Error('Bundled Pi regression must stay offline');
  };
  for (const dir of [agentDir, project, process.env.APPDATA, process.env.LOCALAPPDATA]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(path.join(agentDir, 'auth.json'), '{}');

  const { resolvePiEntry, resolvePiSdkEntry, resolvePiCli } = await import('../src/main/pi-runtime.mjs');
  const sdkRoot = fileURLToPath(new URL('../node_modules/@earendil-works/pi-coding-agent/', import.meta.url));
  assert.equal(resolvePiEntry(), path.join(sdkRoot, 'dist', 'index.js'));
  assert.equal(resolvePiSdkEntry(), path.join(sdkRoot, 'dist', 'bundle', 'index.js'));
  assert.equal(resolvePiCli(), path.join(sdkRoot, 'dist', 'bundle', 'cli.js'));
  const manifest = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const sdkManifest = JSON.parse(fs.readFileSync(path.join(sdkRoot, 'package.json'), 'utf8'));
  assert.equal(manifest.dependencies['@earendil-works/pi-coding-agent'], sdkManifest.version, 'Production SDK version must be pinned');
  const lock = JSON.parse(fs.readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
  for (const name of ['pi-coding-agent', 'pi-agent-core', 'pi-ai', 'pi-tui', 'pi-codemode', 'pi-mcp', 'pi-schema', 'pi-telemetry']) {
    const installed = JSON.parse(fs.readFileSync(path.join(sdkRoot, '..', name, 'package.json'), 'utf8'));
    assert.equal(installed.version, sdkManifest.version, name + ' must match the SDK');
    assert.equal(lock.packages['node_modules/@earendil-works/' + name].version, installed.version, name + ' must match the lockfile');
  }

  const { PiBridge, HaloStore, loadPi } = await import('../src/main/pi-bridge.mjs');
  const sdk = await loadPi();
  assert.equal(sdk.getAgentDir(), agentDir);
  assert.equal(sdk.VERSION, sdkManifest.version);
  assert.equal(sdk.CURRENT_SESSION_VERSION, 3);
  bridge = new PiBridge(new HaloStore(path.join(fixture, 'halo.json')), {}, { sessionDir: path.join(fixture, 'sessions') });
  bridge.modelRuntime = await sdk.ModelRuntime.create({ allowModelNetwork: false });
  const state = await bridge.start(project);
  assert.equal(state.ready, true);
  assert.ok(bridge.session.sessionId);
  assert.ok(bridge.services.resourceLoader.getSkills().skills.length > 0, 'Bundled Office skills remain discoverable');
  assert.ok(bridge.services.resourceLoader.getSkills().skills.some(skill => skill.name === 'halo-video-prompt'), 'Video prompt enhancement must be discoverable by the real agent');
  const expectedTools = ['read', process.platform === 'win32' ? 'powershell' : 'bash', 'edit', 'write'];
  assert.deepEqual(bridge.session.getActiveToolNames().filter(name => ['read', 'powershell', 'bash', 'edit', 'write'].includes(name)), expectedTools);
  assert.equal(bridge.services.settingsManager.getGlobalSettings().defaultTools, undefined, 'Windows defaults must not overwrite shared Pi settings');

  const tools = new Map(bridge.session.agent.state.tools.map(tool => [tool.name, tool]));
  // Validate the actual registered schemas through Pi's production validator:
  // direct execute() calls below bypass the argument-validation boundary.
  const { validateToolArguments } = await import('@earendil-works/pi-ai');
  const validate = (name, args) => validateToolArguments(tools.get(name), {
    type: 'toolCall', id: 'schema-fixture', name, arguments: args,
  });
  assert.deepEqual(validate('write', { path: 'fixture.txt', content: 'bundled SDK works\n' }),
    { path: 'fixture.txt', content: 'bundled SDK works\n' });
  const readArgs = { path: 'fixture.txt', offset: '1', limit: '2' };
  assert.deepEqual(validate('read', readArgs), { path: 'fixture.txt', offset: 1, limit: 2 });
  assert.equal(readArgs.limit, '2', 'Validation must not mutate persisted model arguments');
  assert.throws(() => validate('write', { content: 'missing path' }), /path/);
  assert.throws(() => validate('video_generate', { action: 'not-an-action' }), /action/);
  assert.deepEqual(validate('video_generate', { action: 'list' }), { action: 'list' });
  assert.deepEqual(validate('video_generate', { action: 'models', full: true }), { action: 'models', full: true });
  assert.deepEqual(validate('list_agent_models', { verbose: true }), { verbose: true });
  assert.ok(tools.has('icon_library'), 'Active tools include icons alongside collaboration tools');
  assert.throws(() => validate('image_generate', { prompt:'fixture', aspect_ratio:'unknown' }), /aspect_ratio/);
  assert.equal(validate('image_generate', { prompt:'fixture', aspect_ratio:'16:9' }).aspect_ratio, '16:9');
  if (process.platform === 'win32') {
    assert.equal(validate('powershell', { command: 'Write-Output fixture', timeout: '15' }).timeout, 15);
  }
  console.log('PASS real Pi tool schemas: built-in and custom tools, coercion, invalid arguments and transcript isolation');
  assert.ok(tools.has('video_generate'), 'Video generation must be available to the actual Pi agent');
  bridge.video = { run: async (_id, args, cwd) => ({ tasks: [], action: args.action, cwd }) };
  const video = await tools.get('video_generate').execute('video-fixture', { action: 'list' });
  assert.deepEqual(JSON.parse(video.content[0].text), { tasks: [] });
  assert.equal(path.resolve(video.details.cwd), path.resolve(project));
  await tools.get('write').execute('write-fixture', { path: 'fixture.txt', content: 'bundled SDK works\n' });
  const read = await tools.get('read').execute('read-fixture', { path: 'fixture.txt' });
  assert.match(read.content.map(part => part.text || '').join('\n'), /bundled SDK works/);
  assert.equal(fs.readFileSync(path.join(project, 'fixture.txt'), 'utf8'), 'bundled SDK works\n');
  // Pi preserves leading @ and full-width spaces. Verify the path on disk
  // independently so symmetric normalization by both tools cannot mask a bug.
  const literalPath = '@types/项目　说明.txt';
  await tools.get('write').execute('write-literal', { path: literalPath, content: 'literal path' });
  assert.equal(fs.readFileSync(path.join(project, literalPath), 'utf8'), 'literal path');
  const literal = await tools.get('read').execute('read-literal', { path: literalPath });
  assert.equal(literal.content[0].text, 'literal path');
  if (process.platform === 'win32') {
    const shellStartedAt = performance.now();
    const result = await tools.get('powershell').execute('shell-fixture', {
      command: "[IO.File]::ReadAllText((Join-Path (Get-Location) 'fixture.txt'))",
      timeout: shellTimeoutSeconds,
    });
    assert.match(result.content.map(part => part.text || '').join('\n'), /bundled SDK works/);
    console.log(`PASS isolated PowerShell read in ${Math.round(performance.now() - shellStartedAt)}ms (deadline ${shellTimeoutSeconds}s)`);
  }

  // Explicit choices, including a read-only configuration, survive restart.
  const firstCatalog = bridge.modelRuntime;
  assert.equal(typeof firstCatalog.dispose, 'function');
  await bridge.dispose();
  fs.writeFileSync(path.join(agentDir, 'settings.json'), JSON.stringify({ defaultTools: ['read'] }));
  await bridge.start(project);
  assert.notEqual(bridge.modelRuntime, firstCatalog, 'Pi must start with a fresh catalog after shutdown');
  assert.equal(bridge.session.getActiveToolNames().includes('powershell'), false);
  assert.equal(bridge.session.getActiveToolNames().includes('bash'), false);
  assert.deepEqual(bridge.services.settingsManager.getDefaultTools(), ['read']);

  // Confirm the bundled extension loader exposes the same SDK to a user
  // extension and that resume doesn't initialize a throwaway blank session.
  const events = path.join(fixture, 'extension-events.txt');
  const extensions = path.join(agentDir, 'extensions');
  fs.mkdirSync(extensions, { recursive: true });
  fs.writeFileSync(path.join(extensions, 'fixture.ts'), `
    import { appendFileSync } from 'node:fs';
    import { VERSION } from '@earendil-works/pi-coding-agent';
    export default function extension(api: any) {
      appendFileSync(${JSON.stringify(events)}, VERSION + '\\n');
      api.on('session_start', event => { appendFileSync(${JSON.stringify(events)}, event.reason + '\\n'); });
    }
  `);
  const { sessionManager } = bridge.session;
  sessionManager.appendMessage({ role: 'user', content: 'resume fixture', timestamp: Date.now() });
  const previous = bridge.session.sessionId;
  bridge.store.set('projects', [{ cwd: project, lastSession: bridge.session.sessionFile }]);
  await bridge.start(project);
  assert.equal(bridge.session.sessionId, previous);
  assert.equal(bridge.session.messages[0].content, 'resume fixture');
  assert.deepEqual(fs.readFileSync(events, 'utf8').trim().split('\n'), [sdk.VERSION, 'resume']);
  const vanished = path.join(fixture, 'vanished');
  fs.mkdirSync(vanished);
  const missing = sdk.SessionManager.create(vanished, path.join(fixture, 'sessions'));
  missing.appendMessage({ role: 'user', content: 'missing workspace', timestamp: Date.now() });
  fs.rmdirSync(vanished);
  await assert.rejects(bridge.openSession(missing.getSessionFile()), /会话工作目录不存在/);
  assert.equal(bridge.session.sessionId, previous, 'A missing workspace cannot replace the active chat');
  assert.equal(networkRequests, 0, 'Cold startup and local tools must not need a model request');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(agentDir, 'auth.json'), 'utf8')), {});
  console.log('PASS bundled Pi cold start, pinned SDK, isolated credentials, local read/write, Windows PowerShell and preserved settings');
} finally {
  await bridge?.dispose();
  globalThis.fetch = originalFetch;
  os.homedir = originalHome;
  os.tmpdir = originalTmpdir;
  syncBuiltinESMExports();
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, originalEnv);
  const resolvedFixture = path.resolve(fixture);
  assert.equal(path.dirname(resolvedFixture), path.resolve(originalTmpdir()));
  assert.ok(path.basename(resolvedFixture).startsWith('halo-bundled-pi-'));
  fs.rmSync(resolvedFixture, { recursive: true, force: true });
}
