// Cold start the packaged app (or source with --electron) without global Pi,
// Node, Bash or accounts.
// A local mock provider drives real SDK write/PowerShell tools and streamed UI.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { spawnPi } from '../../src/main/pi-command.mjs';

const useElectron = process.argv.includes('--electron');
const mode = useElectron ? 'source' : 'packaged';
const desktopExpected = process.platform === 'win32';
const exe = path.resolve(useElectron ? 'node_modules/electron/dist/electron.exe' : process.env.HALO_PACKAGED_EXE || 'dist/win-unpacked/Pi Halo.exe');
const fileContent = 'bundled-pi-ok\n' + '中文与转义 " \\ 🍉\n'.repeat(2048);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-bundled-pi-'));
const workspace = path.join(dir, 'workspace'), agentDir = path.join(dir, 'agent'), userData = path.join(dir, 'user-data');
for (const p of [workspace, agentDir, userData]) fs.mkdirSync(p, { recursive: true });
const calls = [], sockets = new Set();
let child, ws, output = '';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const server = http.createServer(async (req, res) => {
  if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) { res.writeHead(404); res.end(); return; }
  let raw = ''; for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw); calls.push(body);
  const completed = body.messages.filter(m => m.role === 'tool').length;
  const action = completed === 0 ? { name: 'write', arguments: JSON.stringify({ path: 'engine-check.txt', content: fileContent }) }
    : completed === 1 ? { name: 'powershell', arguments: JSON.stringify({ command: "Get-Content -LiteralPath './engine-check.txt' -TotalCount 1" }) }
    : completed === 2 && desktopExpected ? { name: 'desktop_control', arguments: JSON.stringify({ action: 'list' }) } : null;
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const chunk = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
  if (action) {
    chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `tool-${completed}`, type: 'function', function: { name: action.name, arguments: '' } }] });
    // Split in the middle of strings, escapes and surrogate pairs. Exercise the
    // real provider parser and agent loop, rather than invoking tools directly.
    for (let offset = 0; offset < action.arguments.length; offset += 137) {
      chunk({ tool_calls: [{ index: 0, function: { arguments: action.arguments.slice(offset, offset + 137) } }] });
      if (offset % (137 * 32) === 0) await sleep(1);
    }
    chunk({}, 'tool_calls');
  } else { chunk({ role: 'assistant', content: 'BUNDLED_PI_READY' }); chunk({}, 'stop'); }
  res.end('data: [DONE]\n\n');
});
server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
try {
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  fs.writeFileSync(path.join(agentDir, 'models.json'), JSON.stringify({ providers: {
    'halo-fixture': { baseUrl, api: 'openai-completions', apiKey: 'fixture-only', models: [{ id: 'fixture', name: 'Offline fixture', contextWindow: 32000, maxTokens: 2048 }] },
  } }));
  fs.writeFileSync(path.join(agentDir, 'settings.json'), JSON.stringify({ defaultProvider: 'halo-fixture', defaultModel: 'fixture' }));
  const agentPrompt = 'HALO_KERNEL_CUSTOM_AGENT: preserve this role verbatim.';
  const projectRule = 'HALO_KERNEL_PROJECT_RULE: preserve the project instructions.';
  fs.mkdirSync(path.join(workspace, '.pi', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(workspace, '.pi', 'agents', 'kernel-fixture.md'), `---\nname: kernel-fixture\n---\n${agentPrompt}\n`);
  fs.writeFileSync(path.join(workspace, 'AGENTS.md'), projectRule + '\n');
  fs.writeFileSync(path.join(userData, 'halo-settings.json'), JSON.stringify({ cwd: workspace, modelKey: 'halo-fixture/fixture', projects: [{ cwd: workspace }], defaultAgent: 'kernel-fixture', splashed: true }));
  const probe = net.createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const system = process.env.SystemRoot || 'C:/Windows';
  const env = {
    SystemRoot: system, WINDIR: system, ComSpec: path.join(system, 'System32', 'cmd.exe'),
    PATH: [path.join(system, 'System32'), path.join(system, 'System32', 'WindowsPowerShell', 'v1.0')].join(path.delimiter),
    USERPROFILE: dir, HOME: dir, APPDATA: path.join(dir, 'roaming'), LOCALAPPDATA: path.join(dir, 'local'),
    TEMP: dir, TMP: dir, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: '1', NO_PROXY: '*',
  };
  child = spawn(exe, [...(useElectron ? ['.'] : []), `--user-data-dir=${userData}`, `--remote-debugging-port=${port}`], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output = (output + chunk).slice(-5000); });
  let page;
  for (let n = 0; n < 120 && !page; n++) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(2000) })).json();
      page = pages.find(p => p.type === 'page' && p.url.endsWith('index.html'));
    } catch {}
    if (!page) await sleep(250);
  }
  assert.ok(page, `Packaged app did not open: ${output}`);
  ws = new WebSocket(page.webSocketDebuggerUrl); await once(ws, 'open');
  let messageId = 0; const pending = new Map();
  ws.addEventListener('message', event => {
    const data = JSON.parse(event.data); const request = pending.get(data.id);
      if (request) { pending.delete(data.id); clearTimeout(request.timer); request.resolve(data); }
  });
  async function evaluate(expression, deadline = 15000) {
    const reply = await new Promise((resolve, reject) => {
      const id = ++messageId;
      const timer = setTimeout(() => { pending.delete(id); reject(Error(`Packaged app stopped responding after ${deadline}ms: ${output}`)); }, deadline);
      pending.set(id, { resolve, timer });
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    });
    assert.equal(reply.result?.exceptionDetails, undefined, JSON.stringify(reply));
    return reply.result?.result?.value;
  }
  let state;
  for (let n = 0; n < 160; n++) {
    state = await evaluate('window.halo?.getState()');
    if (state?.data?.ready) break;
    await sleep(250);
  }
  assert.equal(state?.data?.ready, true, `Bundled SDK failed to start: ${output}`);
  assert.equal(state.data.model?.provider, 'halo-fixture');
  const auth = await evaluate('window.halo.authProviders()');
  assert.equal(auth.ok, true, 'Bundled provider login implementation is available');
  // This promise includes a real PowerShell launch with a fresh isolated HOME.
  // Hosted Windows initialization took ~29s; ordinary IPC keeps its 15s deadline.
  const promptDeadline = process.platform === 'win32' && process.env.GITHUB_ACTIONS === 'true' ? 60000 : 15000;
  const promptStartedAt = performance.now();
  const result = await evaluate('window.halo.prompt("Run the offline engine verification")', promptDeadline);
  assert.equal(result.ok, true, JSON.stringify(result));
  console.log(`PASS ${mode} write/PowerShell turn in ${Math.round(performance.now() - promptStartedAt)}ms (deadline ${promptDeadline}ms)`);
  assert.equal(fs.readFileSync(path.join(workspace, 'engine-check.txt'), 'utf8'), fileContent);
  assert.equal(calls.length, desktopExpected ? 4 : 3, 'Real SDK must execute all requested tools before the final answer');
  assert.ok(calls[0].tools.some(t => t.function.name === 'powershell'));
  assert.ok(!calls[0].tools.some(t => t.function.name === 'bash'));
  const policy = fs.readFileSync('assets/delivery-policy.md', 'utf8');
  const skills = ['halo-word', 'halo-excel', 'halo-powerpoint', 'halo-pdf', 'halo-imagegen', 'halo-video-prompt',
    'halo-video-subtitles', 'halo-ui-design', 'halo-project-debug', 'halo-preview-test'];
  // Check the actual provider payload from the packaged session, not just the
  // resource inventory or a separately invoked extension handler.
  for (const call of calls) {
    const prompt = call.messages.filter(message => ['system', 'developer'].includes(message.role))
      .map(message => typeof message.content === 'string' ? message.content : message.content.map(part => part.text || '').join('\n')).join('\n');
    assert.ok(prompt.includes(policy), 'The complete delivery policy must reach the provider unchanged');
    assert.equal(prompt.split(policy).length - 1, 1, 'The delivery policy must not duplicate across tool turns');
    assert.ok(prompt.includes(agentPrompt), 'The selected custom agent must reach every provider request');
    assert.ok(prompt.includes(projectRule), 'Project AGENTS.md must reach the provider');
    for (const skill of skills) assert.equal(prompt.split(`<name>${skill}</name>`).length - 1, 1, `${mode} must expose ${skill} exactly once in the skill list`);
  }
  fs.mkdirSync('test/results', { recursive: true });
  fs.writeFileSync(`test/results/${mode}-kernel-prompts.json`, JSON.stringify({
    passed: true, sdkVersion: JSON.parse(fs.readFileSync('package.json', 'utf8')).dependencies['@earendil-works/pi-coding-agent'],
    provider: 'local-fixture', requests: calls.length, verbatimPolicy: true, customAgent: true, projectRules: true, skills,
  }, null, 2));
  console.log(`PASS ${mode} provider payload preserves delivery policy, custom agent, project rules and all ${skills.length} bundled skills`);
  const toolResults = calls.at(-1).messages.filter(m => m.role === 'tool');
  assert.ok(toolResults.some(m => String(m.content).includes('bundled-pi-ok')), 'Native PowerShell read must succeed');
  if (desktopExpected) {
    assert.ok(calls[0].tools.some(t => t.function.name === 'desktop_control'));
    const message = toolResults.find(m => m.tool_call_id === 'tool-2');
    const windows = JSON.parse(typeof message?.content === 'string' ? message.content : message?.content[0]?.text);
    assert.ok(Array.isArray(windows), 'WinApp CLI must enumerate windows with an isolated Windows user directory');
    console.log(`PASS ${mode} desktop control using the included WinApp CLI`);
  }
  await sleep(300);
  assert.ok(await evaluate('document.querySelector("#messages").textContent.includes("BUNDLED_PI_READY")'), 'Streamed response should render');
  const cliPath = useElectron
    ? path.resolve('node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js')
    : path.join(path.dirname(exe), 'resources/app.asar.unpacked/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js');
  const cli = await spawnPi(['--version'], { executable: exe, cliPath, env, cwd: workspace, timeout: 15000 });
  assert.equal(cli.ok, true, JSON.stringify(cli));
  assert.ok(cli.output.includes(JSON.parse(fs.readFileSync('package.json', 'utf8')).dependencies['@earendil-works/pi-coding-agent']));
  console.log(`PASS ${mode} Pi cold start, provider loading, chunked large Unicode write/PowerShell tools, streamed conversation and bundled CLI without global Pi/Node/Bash`);
} finally {
  ws?.close();
  if (child && child.exitCode === null) {
    const exited = once(child, 'exit'); child.kill(); await Promise.race([exited, sleep(5000)]);
  }
  for (const socket of sockets) socket.destroy();
  await new Promise(resolve => server.close(resolve));
  const target = path.resolve(dir);
  assert.equal(path.dirname(target), path.resolve(os.tmpdir()));
  assert.ok(path.basename(target).startsWith('halo-bundled-pi-'));
  await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
