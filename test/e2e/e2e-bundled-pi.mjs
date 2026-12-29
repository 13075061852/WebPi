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
import { createFixtureCapture, startDesktopTarget, until } from './desktop-target.mjs';

const useElectron = process.argv.includes('--electron');
const mode = useElectron ? 'source' : 'packaged';
const desktopExpected = process.platform === 'win32';
const desktopTarget = process.argv.includes('--desktop-target');
const exe = path.resolve(useElectron ? 'node_modules/electron/dist/electron.exe' : process.env.HALO_PACKAGED_EXE || 'dist/win-unpacked/Pi Halo.exe');
const fileContent = 'bundled-pi-ok\n' + '中文与转义 " \\ 🍉\n'.repeat(2048);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-bundled-pi-'));
const workspace = path.join(dir, 'workspace'), agentDir = path.join(dir, 'agent'), userData = path.join(dir, 'user-data');
for (const p of [workspace, agentDir, userData]) fs.mkdirSync(p, { recursive: true });
const calls = [], sockets = new Set();
let child, ws, output = '';
let fixture, hwnd, drag, drawing, batch, sawBorder = false, capturePad, trajectory, ink;
const activityFrames = new Map();
const batchText = 'Hello 星环 Test 2026!';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const server = http.createServer(async (req, res) => {
  if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) { res.writeHead(404); res.end(); return; }
  let raw = ''; for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw); calls.push(body);
  const completed = body.messages.filter(m => m.role === 'tool').length;
  const action = completed === 0 ? { name: 'write', arguments: JSON.stringify({ path: 'engine-check.txt', content: fileContent }) }
    : completed === 1 ? { name: 'powershell', arguments: JSON.stringify({ command: "Get-Content -LiteralPath './engine-check.txt' -TotalCount 1" }) }
    : completed === 2 && desktopExpected ? { name: 'desktop_control', arguments: JSON.stringify({ action: 'list' }) }
    : completed === 3 && fixture ? { name: 'desktop_control', arguments: JSON.stringify({ action: 'inspect', hwnd }) }
    : completed === 4 && fixture ? { name: 'desktop_control', arguments: JSON.stringify(drag) }
    : completed === 5 && fixture ? { name: 'desktop_control', arguments: JSON.stringify({ action: 'focus', hwnd, observeAfter: true }) }
    : completed === 6 && fixture ? { name: 'desktop_control', arguments: JSON.stringify(drawing) }
    : completed === 7 && fixture ? { name: 'desktop_control', arguments: JSON.stringify(batch) } : null;
  if (completed === 4 && fixture) {
    sawBorder = !!fixture.border(hwnd, child.pid);
    trajectory = observeDrag().catch(error => ({ error }));
  }
  if (completed === 5 && fixture) {
    fixture.command('ink0');
    await until(() => fixture.state()[0].inkMode, 'drawing mode');
  }
  if (completed === 7 && fixture) {
    const win = fixture.state()[0];
    if (win.focused) ink = capturePad(win, win.padX - 205, win.padY - 80, 410, 160);
    captureActivity(win, 'draw');
  }
  if (completed === 8 && fixture) captureActivity(fixture.state()[0], 'batch');
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const chunk = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
  if (action) {
    chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `tool-${completed}`, type: 'function', function: { name: action.name, arguments: '' } }] });
    // Split in the middle of strings, escapes and surrogate pairs. Exercise the
    // real provider parser and agent loop, rather than invoking tools directly.
    for (let offset = 0; offset < action.arguments.length; offset += 137) {
      chunk({ tool_calls: [{ index: 0, function: { arguments: action.arguments.slice(offset, offset + 137) } }] });
      if (fixture && completed === 6 && offset === 0) {
        // Observe the tool's public activity while the provider still has
        // strokes left to send, before any of them have been executed.
        await sleep(300);
        captureActivity(fixture.state()[0], 'prepare');
      }
      if (offset % (137 * 32) === 0) await sleep(1);
    }
    chunk({}, 'tool_calls');
  } else { chunk({ role: 'assistant', content: 'BUNDLED_PI_READY' }); chunk({}, 'stop'); }
  res.end('data: [DONE]\n\n');
});
server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });

// Capture the user-visible activity strip from the disposable form, separate
// from the model's post-action image and the underlying drawing surface.
function captureActivity(win, name) {
  const border = fixture.border(hwnd, child.pid);
  if (!win.focused || !border) return;
  const strip = capturePad(win, border.x - win.x, border.y - win.y, border.width, Math.min(border.height, 180));
  activityFrames.set(name, strip);
}

// Observe pixels from the real running app, including the extracted release.
// Only sample the fixture's pad and status while it owns a live OLE drag.
async function observeDrag() {
  let frame;
  await until(() => {
    const win = fixture.state()[0];
    if (!win.focused || !win.dragStarts || win.dragEnds) return false;
    const snap = capturePad(win, win.padX - 218, win.padY - 74, 436, 148);
    let pointer = 0, origin = 0, destination = 0;
    for (let i = 0; i < snap.buffer.length; i += 4) {
      const color = snap.buffer.readUInt32LE(i) & 0xffffff;
      if (color === 0x733bdd && Math.abs((i / 4) % snap.width - snap.width / 2) < 32) pointer++;
      if (color === 0x3266dc) origin++;
      if (color === 0x7344dd) destination++;
    }
    if (pointer < 80 || origin < 40 || destination < 40) return false;
    frame = snap;
    captureActivity(win, 'drag');
    return true;
  }, 'visible pointer and both drag markers');
  return frame;
}

async function saveCapture(frame, name) {
  const { default: sharp } = await import('sharp');
  for (let i = 0; i < frame.buffer.length; i += 4) {
    const b = frame.buffer[i];
    frame.buffer[i] = frame.buffer[i + 2];
    frame.buffer[i + 2] = b;
  }
  await sharp(frame.buffer, { raw: { width: frame.width, height: frame.height, channels: 4 } })
    .png().toFile(`test/results/${mode}-desktop-${name}.png`);
}

try {
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  fs.writeFileSync(path.join(agentDir, 'models.json'), JSON.stringify({ providers: {
    'halo-fixture': { baseUrl, api: 'openai-completions', apiKey: 'fixture-only', models: [{ id: 'fixture', name: 'Offline fixture',
      ...(desktopTarget ? { input: ['text', 'image'] } : {}), contextWindow: 32000, maxTokens: 2048 }] },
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
  if (desktopTarget) {
    assert.ok(desktopExpected);
    capturePad = await createFixtureCapture();
    fixture = await startDesktopTarget(dir);
    const target = fixture.state()[0];
    hwnd = target.hwnd;
    drag = { action: 'drag', activity: '拖动便笺到接收区', hwnd, x: target.padX - 150, y: target.padY,
      toX: target.padX + 150, toY: target.padY, durationMs: 1200, verifyText: 'Received 1' };
    const at = (x, y) => (target.padX + x) + ' ' + (target.padY + y);
    drawing = { action: 'draw', activity: '绘制两段曲线和椭圆', hwnd, observeAfter: true, strokes: [
      'M ' + at(-165, 30) + ' Q ' + at(-100, -90) + ' ' + at(-35, 30),
      'M ' + at(-5, 25) + ' C ' + at(15, -95) + ' ' + at(65, 95) + ' ' + at(85, -25),
      'E ' + at(145, 0) + ' 32 45',
    ] };
    // The fixture uses physical pixels with AutoScale disabled. Anchor the
    // field at client y=61 to the measured Apply center at client y=107.
    const { buttonX, buttonY } = target;
    batch = { action: 'batch', activity: '填写图画说明', hwnd, observeAfter: true,
      region: { x: buttonX - 56, y: buttonY - 64, width: 320, height: 88 },
      steps: [
        { action: 'click', x: buttonX + 160, y: buttonY - 46 },
        { action: 'key', key: 'ctrl+a' },
        ...Array.from(batchText, text => ({ action: 'type', inputMode: 'keyboard', text })),
        { action: 'click', activity: '确认图画说明', x: buttonX, y: buttonY },
      ] };
  }
  // This promise includes a real PowerShell launch with a fresh isolated HOME.
  // Hosted Windows initialization took ~29s; ordinary IPC keeps its 15s deadline.
  const promptDeadline = process.platform === 'win32' && process.env.GITHUB_ACTIONS === 'true' ? 60000 : fixture ? 30000 : 15000;
  if (fixture) await evaluate(`(() => {
    window.testDesktopStages = [];
    window.halo.onPiEvent(({event}) => {
      if (event.type === 'desktop_progress') window.testDesktopStages.push([event.toolCallId,event.message]);
    });
  })()`);
  const promptStartedAt = performance.now();
  const result = await evaluate('window.halo.prompt("Run the offline engine verification")', promptDeadline);
  assert.equal(result.ok, true, JSON.stringify(result));
  if (fixture) {
    const stages = await evaluate('window.testDesktopStages');
    assert.ok(stages.some(([id, message]) => id && message === '正在获取窗口画面'), 'Expected real Pi desktop progress in the renderer');
    console.log('PASS desktop focus progress from SDK through IPC');
  }
  console.log(`PASS ${mode} write/PowerShell turn in ${Math.round(performance.now() - promptStartedAt)}ms (deadline ${promptDeadline}ms)`);
  assert.equal(fs.readFileSync(path.join(workspace, 'engine-check.txt'), 'utf8'), fileContent);
  assert.equal(calls.length, fixture ? 9 : desktopExpected ? 4 : 3, 'Real SDK must execute all requested tools before the final answer');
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
    const desktop = calls[0].tools.find(t => t.function.name === 'desktop_control')?.function;
    assert.ok(desktop?.parameters.properties.action.enum.includes('drag'));
    assert.ok(desktop?.parameters.properties.action.enum.includes('draw'));
    assert.ok(desktop?.parameters.properties.action.enum.includes('open'));
    const message = toolResults.find(m => m.tool_call_id === 'tool-2');
    const windows = JSON.parse(typeof message?.content === 'string' ? message.content : message?.content[0]?.text);
    assert.ok(Array.isArray(windows), 'The desktop engine must enumerate windows with an isolated Windows user directory');
    if (fixture) {
      const properties = desktop.parameters.properties;
      assert.equal(properties.activity?.type, 'string');
      assert.equal(properties.steps.items.properties.activity?.type, 'string');
      assert.equal(properties.steps.maxItems, undefined);
      assert.equal(properties.steps.items.properties.text.maxLength, undefined);
      assert.equal(properties.strokes.maxItems, undefined);
      assert.ok(windows.some(win => win.hwnd === hwnd));
      assert.ok(JSON.stringify(toolResults.find(m => m.tool_call_id === 'tool-3')?.content || '').includes('NoteInput'));
      assert.ok(sawBorder, 'Pi desktop tool must mark its target until the agent settles');
      const result = toolResults.find(m => m.tool_call_id === 'tool-4')?.content;
      const gesture = JSON.parse(typeof result === 'string' ? result : result?.[0]?.text);
      assert.ok(gesture.verified && gesture.samples > 5 && gesture.released, JSON.stringify(gesture));
      await until(() => fixture.state()[0].drops === 1 && fixture.state()[0].dragResult === 'Copy', 'real SDK OLE drop');
      const frame = await trajectory;
      if (frame.error) throw frame.error;
      await saveCapture(frame, 'drag');
      console.log(`PASS ${mode} live pointer, drag start and destination visible`);
      const reply = toolResults.find(m => m.tool_call_id === 'tool-6')?.content;
      const text = typeof reply === 'string' ? reply : reply?.[0]?.text;
      assert.ok(text?.includes('"strokeCount":3') && text.includes('"observed":true'), text?.slice(0, 180));
      assert.ok(ink, 'Drawing fixture should remain in foreground');
      const drawn = fixture.state()[0];
      assert.ok(drawn.inkStarts === 3 && drawn.inkEnds === 3 && drawn.inkPoints > 60);
      const painted = (x, y) => {
        for (let i = x - 3; i <= x + 3; i++) for (let j = y - 3; j <= y + 3; j++) {
          if ((ink.buffer.readUInt32LE(((80 + j) * ink.width + 205 + i) * 4) & 0xffffff) === 0x2155aa) return true;
        }
        return false;
      };
      assert.ok(painted(-100, -30) && !painted(-100, 30), 'visible quadratic arc rather than a chord');
      assert.ok(painted(40, 0) && painted(145, -45) && painted(145, 45) && !painted(145, 0), 'cubic curve and ellipse');
      await saveCapture(ink, 'ink');
      console.log(`PASS ${mode} three separate strokes, curve geometry and post-action screenshot`);
      assert.ok(desktop.parameters.properties.action.enum.includes('batch'));
      const content = toolResults.find(m => m.tool_call_id === 'tool-7')?.content;
      const summary = JSON.parse(typeof content === 'string' ? content : content?.[0]?.text);
      assert.ok(summary.action === 'batch' && summary.performed && summary.completed === batch.steps.length,
        summary.stoppedReason || 'Real SDK must complete every batch step');
      assert.ok(summary.observed && summary.clickable, 'Expected a usable post-batch observation');
      assert.ok(summary.completed > 12);
      assert.deepEqual(summary.region, batch.region);
      await until(() => {
        const win = fixture.state()[0];
        return win.text === batchText && win.clicks === 1;
      }, 'exact mixed-language text echo and one Apply click');
      // The OpenAI-compatible SDK attaches tool images as a user message.
      // Decode the actual final region sent to the local provider.
      const image = calls.at(-1).messages.flatMap(m => Array.isArray(m.content) ? m.content : [])
        .findLast(part => part.type === 'image_url')?.image_url?.url;
      assert.ok(image?.startsWith('data:image/png;base64,'), 'Missing post-batch PNG at provider');
      const { default: sharp } = await import('sharp');
      const crop = await sharp(Buffer.from(image.split(',')[1], 'base64')).png().toFile(`test/results/${mode}-desktop-batch.png`);
      assert.deepEqual([crop.width, crop.height], [batch.region.width, batch.region.height]);
      console.log(`PASS ${mode} SDK batch, Unicode echo, Apply and regional screenshot (${summary.completed} steps)`);
      const labels = new Set();
      for (const stage of ['drag', 'prepare', 'draw', 'batch']) {
        const strip = activityFrames.get(stage);
        assert.ok(strip, 'Missing activity strip for ' + stage);
        let chip = 0;
        const strokes = [];
        for (let i = 0; i < strip.buffer.length; i += 4) {
          // Antialiased navy text on the light status strip. The fixture
          // records BGRA, and saveCapture swaps red and blue in place.
          const red = strip.buffer[i + 2], green = strip.buffer[i + 1], blue = strip.buffer[i];
          if (red === 0x20 && green === 0x5a && blue === 0xd0) chip++;
          if (red >= 23 && red < 84 && Math.abs(green - red - 21) < 8 && Math.abs(blue - green - 38) < 14) strokes.push(i);
        }
        await saveCapture(strip, 'status-' + stage);
        assert.ok(chip > 250 && strokes.length > 32, 'Activity label must be legible for ' + stage);
        labels.add(strokes.join(','));
      }
      assert.equal(labels.size, 4, 'The visible label must change with each SDK action');
      console.log(`PASS ${mode} visible activity changes across drag, drawing and batch confirmation`);
      await until(() => !fixture.border(hwnd, child.pid), 'desktop border removed by real agent_settled');
      console.log('PASS Pi desktop inspect, real drag with receipt and automatic border cleanup without revoke');
    }
    console.log(`PASS ${mode} desktop control with bundled native engine`);
  }
  await sleep(300);
  assert.ok(await evaluate('document.querySelector("#messages").textContent.includes("BUNDLED_PI_READY")'), 'Streamed response should render');
  if (fixture) {
    const captions = await evaluate('Array.from(document.querySelectorAll("#messages .tool-arg"), node => node.title)');
    for (const tool of [drag, drawing, batch]) assert.ok(captions.includes(tool.activity), 'Missing tool description: ' + tool.activity);
  }
  const cliPath = useElectron
    ? path.resolve('node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js')
    : path.join(path.dirname(exe), 'resources/app.asar.unpacked/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js');
  const cli = await spawnPi(['--version'], { executable: exe, cliPath, env, cwd: workspace, timeout: 15000 });
  assert.equal(cli.ok, true, JSON.stringify(cli));
  assert.ok(cli.output.includes(JSON.parse(fs.readFileSync('package.json', 'utf8')).dependencies['@earendil-works/pi-coding-agent']));
  console.log(`PASS ${mode} Pi cold start, provider loading, chunked large Unicode write/PowerShell tools, streamed conversation and bundled CLI without global Pi/Node/Bash`);
} finally {
  ws?.close();
  await fixture?.stop();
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
