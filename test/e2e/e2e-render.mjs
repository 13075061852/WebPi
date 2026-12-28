/**
 * E2E render test: boots the real Electron app, then injects synthetic
 * pi event streams through window.__haloDispatch and captures screenshots.
 * Verifies the full renderer pipeline without depending on network/model access.
 */
import assert from 'node:assert/strict';
import { spawn } from "node:child_process";
import { writeFileSync, mkdtempSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import net from 'node:net';
import { pathToFileURL } from 'node:url';
import { resolvePiSdkEntry } from '../../src/main/pi-runtime.mjs';
import { devElectronExecutable } from '../../scripts/dev-electron-icon.mjs';

const probe = net.createServer();
await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
const PORT = probe.address().port;
await new Promise(resolve => probe.close(resolve));
const fixture = mkdtempSync(path.join(tmpdir(), 'halo-render-'));
const profile = path.join(fixture, 'profile'), workspace = path.join(fixture, 'workspace'), agent = path.join(fixture, 'agent');
for (const dir of [profile, workspace, agent]) mkdirSync(dir);
writeFileSync(path.join(profile, 'halo-settings.json'), JSON.stringify({ cwd:workspace, projects:[{cwd:workspace}] }));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/(?:TOKEN|SECRET|PASSWORD|API_KEY|CREDENTIAL|ELECTRON_RUN_AS_NODE)/i.test(key)));
// Keep the actual SDK and bridge. The provider deliberately never finishes
// either response, so only a real abort + resumed request can pass this test.
const sdkUrl = JSON.stringify(pathToFileURL(resolvePiSdkEntry()).href);
env.PI_HALO_PI_PATH = path.join(fixture, 'steering-sdk.mjs');
writeFileSync(env.PI_HALO_PI_PATH, `
export * from ${sdkUrl};
import * as sdk from ${sdkUrl};
import { readFile } from 'node:fs/promises';
import { createAssistantMessageEventStream } from ${JSON.stringify(import.meta.resolve('@earendil-works/pi-ai'))};
export async function createAgentSessionRuntime(...args) {
  const runtime = await sdk.createAgentSessionRuntime(...args);
  const session = runtime.session;
  session.compact = async outcome => {
    const file = new URL('./compact-' + outcome + '.json', import.meta.url);
    for (let i = 0; i < 600; i++) {
      try {
        const result = JSON.parse(await readFile(file, 'utf8'));
        if (result.error) throw new Error(result.error);
        return result;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    }
    throw new Error('Compaction fixture timed out');
  };
  const original = session.prompt.bind(session);
  session.prompt = (prompt, ...options) => {
    if (prompt !== '测试即时介入') return original(prompt, ...options);
    session.agent.streamFunction = (model, context, {signal}) => {
      const stream = createAssistantMessageEventStream();
      const text = context.messages.filter(m => m.role === 'user').at(-1).content[0].text === '直接介入'
        ? '正在按新指令处理' : '正在处理原指令';
      const partial = { role:'assistant', model:model.id, api:model.api, provider:model.provider,
        timestamp:Date.now(), content:[{type:'text', text}], stopReason:'stop',
        usage:{input:1,output:1,totalTokens:2,cacheWrite:0,cacheRead:0,cost:{total:0}} };
      stream.push({type:'start',partial});
      stream.push({type:'text_delta',contentIndex:0,delta:text,partial});
      const stop = () => stream.push({type:'error',reason:'aborted',error:{...partial,stopReason:'aborted'}});
      if (signal.aborted) stop(); else signal.addEventListener('abort',stop,{once:true});
      return stream;
    };
    return session._startRun({messageType:'user',prompt});
  };
  return runtime;
}`);
Object.assign(env, { USERPROFILE:fixture, HOME:fixture, APPDATA:path.join(fixture,'roaming'), LOCALAPPDATA:path.join(fixture,'local'), PI_CODING_AGENT_DIR:agent, PI_OFFLINE:'1', GH_CONFIG_DIR:path.join(fixture,'gh'), GCM_CREDENTIAL_STORE:'plaintext', GCM_PLAINTEXT_STORE_PATH:path.join(fixture,'empty-gcm-store') });
const electron = spawn(
  process.platform === "win32" ? await devElectronExecutable(path.resolve('.')) : "node_modules/.bin/electron",
  [".", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`],
  { env, windowsHide:true, stdio: ["ignore", "pipe", "pipe"] }
);
electron.stderr.on("data", () => {});
electron.on("exit", (c) => console.log("electron exited", c));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function findMainPage() {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const main = list.find((t) => t.type === "page" && t.url.endsWith("index.html"));
      if (main) return main;
    } catch {}
    await sleep(500);
  }
  throw new Error("main window not found");
}

const main = await findMainPage();
console.log("connected:", main.title);
const ws = new WebSocket(main.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let msgId = 0;
const pending = new Map();
const consoleLogs = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
    consoleLogs.push(m.params.args.map((a) => a.value ?? a.description).join(" "));
  }
};
function send(method, params = {}, sessionId) {
  return new Promise((res) => {
    const id = ++msgId;
    pending.set(id, res);
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
}
async function evalJS(expression) {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error("page exception: " + JSON.stringify(r.result.exceptionDetails).slice(0, 400));
  return r.result?.result?.value;
}
async function screenshot(file, directory = fixture) {
  const r = await send("Page.captureScreenshot", { format: "png" });
  const output = path.join(directory, path.basename(file));
  writeFileSync(output, Buffer.from(r.result.data, "base64"));
  console.log("saved", output);
}

await send("Runtime.enable");
await send("Page.enable");

// wait for the app + debug hook + initial workspace ready so startup restore doesn't clear Scenario A mid-stream
let ready = false;
for (let i = 0; i < 60; i++) {
  try {
    ready = await evalJS("!!window.__haloDispatch && document.querySelector('#btnSend') && !document.querySelector('#btnSend').disabled");
  } catch {}
  if (ready) break;
  await sleep(250);
}
if (!ready) throw new Error("__haloDispatch or workspace ready not available");
await sleep(300);
// Base themes and legacy-theme migration are exercised in isolated e2e-themes.mjs.
console.log("app ready, injecting scenarios...");

// make the layout deterministic for the shot
await evalJS(`
  document.body.classList.add('enter');
`);

// ---- Scenario A: happy path with tool call, streaming, queue chip ----
await evalJS(`(async () => {
  const d = window.__haloDispatch;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  d({ type: "agent_start" });
  await sleep(250);
  d({ type: "message_start", message: { role: "assistant", content: [] } });
  for (const ch of ["用户想让我了解项目。", "先查看目录结构。"]) {
    d({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: ch } });
    await sleep(120);
  }
  const text = "我先看一下项目的目录结构，再决定怎么做。";
  for (const w of text.split("")) {
    d({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: w } });
    if (Math.random() < 0.2) await sleep(25);
  }
  d({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text }], stopReason: "toolUse" } });
  await sleep(200);
  d({ type: "tool_execution_start", toolCallId: "t1", toolName: "ls", args: { path: "." } });
  await sleep(700);
  d({ type: "tool_execution_update", toolCallId: "t1", partial: { args: { path: "." } } });
  d({ type: "tool_execution_end", toolCallId: "t1", isError: false,
      result: { content: [{ type: "text", text: "src/\\nassets/\\npackage.json\\nREADME.md\\nOPTIMIZATIONS.md" }] } });
  await sleep(250);
  d({ type: "message_start", message: { role: "assistant", content: [] } });
  const t2 = "**项目结构** 很清晰：\\n\\n- src/ —— 主进程与渲染层\\n- assets/ —— 图标资源\\n\\n需要我继续优化 UI 吗？";
  let buf = "";
  for (const w of t2.split("")) {
    buf += w;
    d({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: w } });
    await sleep(12);
  }
  d({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: t2 }],
      stopReason: "endTurn", usage: { input: 1200, output: 340, cacheRead: 8200, cacheWrite: 260, cost: { total: 0.0123 } } } });
  d({ type: "agent_end", messages: [], willRetry: false });
  d({ type: "agent_settled" });
  d({ type: "queue_update", steering: ["把发送按钮改成渐变色"], followUp: [""],
    steeringAttachments: [["参考图.png"]], followUpAttachments: [["截图.png"]] });
})()`);
await sleep(600);
await screenshot("test/shot-happy.png");

// ---- DOM 结构断言（不只截图，验证渲染结果） ----
const domCheck = await evalJS(`({
  turns: document.querySelectorAll("#messages > .turn").length,
  mdText: [...document.querySelectorAll("#messages .md")].map(n => n.textContent).join("|"),
  hasBold: !!document.querySelector("#messages .md b"),
  toolCards: document.querySelectorAll("#messages .tool").length,
  toolDone: !!document.querySelector("#messages .tool.done"),
  queueChips: document.querySelectorAll("#queueRow .queue-chip").length,
  queueImages: [...document.querySelectorAll('#queueRow .queue-summary')].map(row => row.title).join('|').includes('参考图.png') &&
    [...document.querySelectorAll('#queueRow .queue-summary')].map(row => row.title).join('|').includes('截图.png'),
  stats: document.querySelector("#chatStats")?.textContent || "",
})`);
console.log("dom check:", JSON.stringify(domCheck));
if (!domCheck.turns || !domCheck.mdText.includes("项目结构") || !domCheck.hasBold || !domCheck.toolCards || !domCheck.toolDone || domCheck.queueChips !== 2 || !domCheck.queueImages || !domCheck.stats) {
  console.log("DOM VERIFY FAILED");
  electron.kill();
  process.exit(1);
}
console.log("DOM VERIFY OK");
// Exercise the real preload/IPC/SDK queue, not just a synthetic queue event.
let sessionReady = false;
for (let i = 0; i < 60; i++) {
  sessionReady = await evalJS('(async () => !!(await window.halo.getState()).data?.ready)()');
  if (sessionReady) break;
  await sleep(250);
}
if (!sessionReady) { electron.kill(); throw new Error('Queue removal test requires an initialized session'); }
const queueStarted = await evalJS(`(async () => {
  window.__steeringRun = window.halo.prompt('测试即时介入');
  for (let i = 0; i < 60 && !document.querySelector('#messages').textContent.includes('正在处理原指令'); i++) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return document.querySelector('#messages').textContent.includes('正在处理原指令');
})()`);
if (!queueStarted) { electron.kill(); throw new Error('Could not start the real queue scenario'); }

// Preview attachments on a real pending SDK message. The file has never been
// sent, so the pending message alone must confer (and release) read access.
async function verifyQueuedPreviews() {
  const file = path.join(fixture, '封面设计清单.txt');
  const content = '旅行手册 · 封面设计清单\n\n横版封面    1600 × 900\n竖版封面    1080 × 1440\n安全边距    64 px\n\n保留晨光与暮色两套配色，使用相同的主标题和版式。';
  writeFileSync(file, content);
  const instruction = '请比较两张封面的构图和色彩，按清单导出横版与竖版，检查小窗口下的标题和图片裁切效果，完成后把两套方案放在一起给我看。';
  const text = instruction + '\n@"' + file.replaceAll('\\', '/') + '"';
  const check = async (condition, reason) => {
    for (let attempt = 0; attempt < 75; attempt++) {
      if (await evalJS(`(async () => !!(${condition}))()`)) return;
      await sleep(60);
    }
    throw Error('Queue preview: ' + reason);
  };
  const click = async selector => {
    const point = await evalJS(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      const rect = el.getBoundingClientRect(), x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
      return el.contains(document.elementFromPoint(x,y)) && {x,y};
    })()`);
    if (!point) throw Error('Queue control obscured: ' + selector);
    for (const type of ['mousePressed','mouseReleased']) await send('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
  };
  const resize = async (width, height, theme) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor:1, mobile:false });
    await evalJS(`document.documentElement.dataset.theme='${theme}'`);
    await sleep(450);
  };
  mkdirSync('test/results', {recursive:true});
  const shot = name => screenshot('queue-' + name + '.png', 'test/results');
  const denied = `(await window.halo.attachmentPreview(${JSON.stringify(file)})).ok === false`;
  await send('Page.bringToFront');
  await resize(1150,830,'dark');
  await check(denied, 'unqueued file is readable');
  const submitted = await evalJS(`(async () => {
    const makeImage = (sky, sun, hill, water) => {
      const canvas = document.createElement('canvas'); canvas.width=640; canvas.height=360;
      const g = canvas.getContext('2d'), gradient = g.createLinearGradient(0,0,0,300);
      gradient.addColorStop(0,sky); gradient.addColorStop(1,sun); g.fillStyle=gradient; g.fillRect(0,0,640,360);
      g.fillStyle=sun; g.beginPath(); g.arc(420,143,66,0,2*Math.PI); g.fill();
      g.fillStyle=hill; g.fill(new Path2D('M0 212L146 112L298 204L350 161L455 224L565 156L640 187V360H0Z'));
      g.fillStyle=water; g.fillRect(0,243,640,117);
      g.fillStyle=sun;
      for(let i=0;i<12;i++) g.fillRect(382+i*3,248+i*8,80-i*6,2);
      return {type:'image',mimeType:'image/png',data:canvas.toDataURL().split(',')[1]};
    };
    const images = [makeImage('#55adc8','#fff4c3','#315b70','#619ba4'),makeImage('#876297','#ffc170','#523d68','#af646c')];
    window.__queueSample = {images, names:['湖畔晨光.png','山间暮色.png']};
    const reply = await window.halo.followUp(${JSON.stringify(text)}, window.__queueSample);
    input.value='记得保留一份可编辑的源文件。'; input.dispatchEvent(new Event('input',{bubbles:true}));
    return reply.ok;
  })()`);
  if (!submitted) throw Error('Queue preview submission rejected');
  await check(`queueRow.querySelectorAll('button.queue-image img').length === 2 &&
    [...queueRow.querySelectorAll('button.queue-image img')].every(img=>img.naturalWidth>0 && img.naturalWidth<=96) &&
    queueRow.querySelector('button.queue-file .message-file-name')?.textContent === '封面设计清单.txt' &&
    queueRow.querySelector('button.queue-file .message-file-type')?.textContent === 'TXT · ${Buffer.byteLength(content)} B'`, 'missing real attachment thumbnails or metadata');
  const snapshot = () => evalJS(`(async () => {
    const { queued, state } = (await window.halo.snapshotView()).data;
    return {queued, active:state.isStreaming && btnSend.classList.contains('streaming'), draft:input.value};
  })()`);
  const before = await snapshot();
  if (!before.active || !before.draft || before.queued.followUp.length !== 1 || before.queued.followUp[0] !== text)
    throw Error('Unexpected queue state before preview');
  const layout = `[queueRow,...queueRow.querySelectorAll('.queue-chip,.queue-actions,.queue-edit,.queue-promote,.queue-remove,.queue-file,.queue-image')].every(el=>{
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight && el.scrollWidth<=el.clientWidth+1;
  }) && queueRow.querySelector('.queue-summary').title.includes(${JSON.stringify(instruction)}) &&
    !queueRow.querySelector('.queue-text').textContent.includes('@"')`;
  await check(layout,'desktop controls overflow'); await shot('desktop');
  await resize(520,600,'light');
  await check(layout,'short-window controls overflow'); await shot('short');
  const folded = await evalJS("queueRow.querySelector('.queue-text').offsetHeight");
  await click('#queueRow .queue-summary');
  await check(`queueRow.querySelector('.queue-summary[aria-expanded=true] .queue-text')?.offsetHeight > ${folded} &&
    queueRow.querySelector('.queue-text').textContent === ${JSON.stringify(instruction)}`, 'long message cannot expand');
  await click('#queueRow .queue-summary');
  await check(`queueRow.querySelector('.queue-text').offsetHeight === ${folded}`, 'long message cannot collapse');
  await resize(1150,830,'dark');
  await click('#queueRow button.queue-image');
  const visibleImage = i => `document.querySelector('dialog.image-viewer[open] .image-counter')?.textContent === '${i+1} / 2' &&
    document.querySelector('dialog.image-viewer img').naturalWidth === 640 &&
    document.querySelector('dialog.image-viewer img').src.endsWith(window.__queueSample.images[${i}].data)`;
  await check(visibleImage(0), 'full-size first image did not open');
  await sleep(300); await shot('image');
  for (const type of ['keyDown','keyUp']) await send('Input.dispatchKeyEvent',{type,key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
  await check(visibleImage(1), 'keyboard image navigation failed');
  await click('dialog.image-viewer .image-prev');
  await check(visibleImage(0), 'previous-image navigation failed');
  await click('dialog.image-viewer header button');
  await check("!document.querySelector('dialog.image-viewer')", 'viewer did not close');
  await click('#queueRow button.queue-file');
  await check(`pvBody.querySelector('.attachment-text')?.textContent === ${JSON.stringify(content)} &&
    btnOpenFile.hidden && !document.body.classList.contains('preview-collapsed') &&
    !localStorage.getItem('halo-session-preview-state')?.includes('封面设计清单.txt')`, 'queued read-only file preview failed');
  await sleep(450); await shot('file');
  await click('#btnPreviewToggle');
  await check("document.body.classList.contains('preview-collapsed')", 'could not close file preview');
  if (JSON.stringify(await snapshot()) !== JSON.stringify(before)) throw Error('Preview changed the draft, queue or running task');
  await sleep(350);

  // Exercise actual pointer capture, keyboard controls and the SDK queue. The
  // original attachment message must survive every reorder, including editing below.
  const queueKey = async (key, windowsVirtualKeyCode) => {
    for (const type of ['keyDown','keyUp']) await send('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode});
  };
  const addTasks = async tasks => {
    for (const task of tasks) assert.ok(await evalJS(`window.halo.followUp(${JSON.stringify(task)}).then(r=>r.ok)`));
  };
  const order = async tasks => {
    const labels = tasks.map(t => t === text ? instruction : t);
    await check(`JSON.stringify([...queueRow.querySelectorAll('.queue-chip .queue-text')].map(el=>el.textContent)) === JSON.stringify(${JSON.stringify(labels)})`,
      'visible tasks in the wrong order');
    const current = await snapshot();
    assert.deepEqual(current.queued.followUp, tasks);
    assert.deepEqual(current.queued.followUpAttachments, tasks.map(t => t === text ? ['湖畔晨光.png','山间暮色.png'] : []));
    assert.deepEqual(current.queued.steering, []);
    assert.ok(current.active && current.draft === before.draft, 'Reordering interrupted the running task or changed the draft');
    return current;
  };
  const drag = async (from, to, edge = false, selector = '.queue-grip') => {
    const start = await evalJS(`(() => {
      const rows = queueRow.querySelectorAll('.queue-chip'), grip = rows[${from}].querySelector(${JSON.stringify(selector)});
      const r = grip.getBoundingClientRect(), target = rows[${to}].getBoundingClientRect();
      const x = r.x+r.width/2, y = r.y+r.height/2;
      return grip.contains(document.elementFromPoint(x,y)) && {x,y, end:${edge}
        ? queueRow.getBoundingClientRect().bottom - 4
        : target.y + target.height * ${from < to ? .76 : .24}};
    })()`);
    assert.ok(start, 'Queue grip must be visible and reachable');
    const {x,y,end} = start;
    await send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});
    for (let step=1; step<=6; step++) {
      await send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y:y+(end-y)*step/6,button:'left',buttons:1});
      await sleep(20);
    }
    return () => send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y:end,button:'left',buttons:0,clickCount:1});
  };
  const first = '统一章节标题和页码样式', second = '校对目录并补齐缺少的书签';
  await addTasks([first,second]);
  await order([text,first,second]);
  await check("queueRow.querySelectorAll('.queue-grip').length === 3 && queueRow.querySelectorAll('.queue-image img').length === 2",
    'missing grips or images before dragging');
  const release = await drag(0,2);
  await sleep(150); await shot('dragging');
  await release();
  const moved = await order([first,second,text]);
  await check("queueRow.querySelectorAll('.queue-chip')[2].querySelectorAll('.queue-image img').length === 2 && queueRow.querySelectorAll('.queue-chip')[2].querySelector('.queue-file')",
    'attachments did not move with their task');
  await sleep(250); await shot('reordered');
  const cancel = await drag(2,0);
  await queueKey('Escape',27);
  await cancel();
  await sleep(150);
  assert.deepEqual(await order([first,second,text]), moved, 'Escape must leave the queue revision unchanged');
  await evalJS("queueRow.querySelector('.queue-file').closest('.queue-chip').querySelector('.queue-grip').focus()");
  for (const [key, code, expected] of [['ArrowUp',38,[first,text,second]],['ArrowDown',40,[first,second,text]]]) {
    await queueKey(key, code);
    await order(expected);
    await check("document.activeElement === queueRow.querySelector('.queue-file').closest('.queue-chip').querySelector('.queue-grip')", 'keyboard focus lost on reorder');
  }
  await click('#queueRow button.queue-image');
  await check(visibleImage(0), 'reordered image no longer opens the original');
  await click('dialog.image-viewer header button');
  await check("!document.querySelector('dialog.image-viewer')", 'reordered image did not close');

  // Hold the pointer just inside the lower edge, without wheel events. Drop
  // past rows that were initially outside the queue viewport.
  const extra = ['更新扉页','校对后记','生成索引','检查插图','导出打印版'];
  await resize(520,600,'light');
  await evalJS('queueRow.scrollTop = 0');
  const dragText = await drag(0,1,false,'.queue-text');
  await dragText();
  await order([second,first,text]);
  await check("queueRow.scrollWidth <= queueRow.clientWidth && queueRow.querySelector('.queue-file').checkVisibility()", 'narrow queue layout overflow');
  await sleep(200); await shot('reordered-short');
  const moveBack = await drag(1,0);
  await moveBack();
  await order([first,second,text]);
  const outdated = await drag(0,1);
  await addTasks(extra.slice(0,1));
  await check("!queueRow.classList.contains('queue-sorting')", 'new queue did not cancel an outdated drag');
  await outdated();
  await order([first,second,text,extra[0]]);
  await resize(1150,830,'dark');
  await addTasks(extra.slice(1));
  await order([first,second,text,...extra]);
  await evalJS('queueRow.scrollTop = 0');
  await check('queueRow.scrollTop === 0 && queueRow.scrollHeight > queueRow.clientHeight + 100', 'long queue did not overflow');
  const dropLast = await drag(0,extra.length + 2,true);
  await check('queueRow.scrollTop + queueRow.clientHeight >= queueRow.scrollHeight - 2', 'drag did not auto-scroll to the queue end');
  await sleep(80);
  await dropLast();
  await order([second,text,...extra,first]);
  for (let count=extra.length + 2;count>0;count--) {
    await evalJS("queueRow.querySelector('.queue-chip:not(:has(.queue-file)) .queue-remove').click()");
    await check(`queueRow.querySelectorAll('.queue-chip').length === ${count}`, 'failed to withdraw extra task');
  }
  await order([text]);
  assert.ok(await evalJS("!queueRow.querySelector('.queue-grip')"), 'one task has nothing to reorder');
  console.log('PASS queue drag, Escape cancellation, keyboard movement, original attachment and edge auto-scroll');

  await click('#queueRow .queue-edit');
  await check(`queueRow.hidden && input.value === ${JSON.stringify(before.draft + '\n' + text)} &&
    attachRow.querySelectorAll('img').length === 2 &&
    [...attachRow.querySelectorAll('img')].every((img,i)=>img.src.endsWith(window.__queueSample.images[i].data))`, 'editing lost queue data');
  await check(denied, 'removed file still has queue access');
  await check("!pvBody.querySelector('.attachment-text') && !pvName.textContent.includes('封面设计清单.txt')", 'removed attachment preview still visible');
  await evalJS(`while(attachRow.querySelector('.attach-remove')) attachRow.querySelector('.attach-remove').click();
    input.value=''; input.dispatchEvent(new Event('input',{bubbles:true}));`);
  await evalJS(`window.halo.followUp('检查四张图', { images: [...window.__queueSample.images, ...window.__queueSample.images],
    names:['晨光.png','暮色.png','晨光小图.png','暮色小图.png'] })`);
  await check("queueRow.querySelector('.queue-more')?.checkVisibility()", 'no overflow disclosure');
  await click('#queueRow .queue-more');
  await check("[...queueRow.querySelectorAll('button.queue-image img')].filter(img=>img.checkVisibility() && img.naturalWidth).length === 4",
    'cannot reveal additional attachments');
  await click('#queueRow .queue-remove');
  await check("queueRow.hidden && btnSend.classList.contains('streaming')", 'withdrawal interrupted the original task');
  await evalJS(`window.halo.followUp('请帮我看看这张图的配色，做成封面是否合适？', {
    images:[window.__queueSample.images[0]], names:['湖畔晨光.png']
  })`);
  await check("queueRow.querySelector('button.queue-image img')?.naturalWidth && queueRow.querySelector('.queue-image-name')?.textContent === '湖畔晨光.png'", 'single image preview missing');
  await shot('single');
  await resize(400, 560, 'light');
  await shot('single-narrow');
  await check("queueRow.scrollWidth <= queueRow.clientWidth && queueRow.querySelector('button.queue-remove').getBoundingClientRect().right <= innerWidth", 'single image overflow');
  await click('.queue-image-name');
  await check("document.querySelector('dialog.image-viewer[open] img')?.naturalWidth === 640", 'image name did not open the photo');
  await click('dialog.image-viewer header button');
  await check("!document.querySelector('dialog.image-viewer')", 'single viewer did not close');
  await click('#queueRow .queue-remove');
  await check("queueRow.hidden", 'single withdrawal failed');
  await resize(1150,830,'dark');
  await evalJS('delete window.__queueSample');
  console.log('PASS real queued attachments, read-only preview, image gallery, preserved draft, editing and withdrawal');
}
try { await verifyQueuedPreviews(); }
catch (error) { electron.kill(); throw error; }
const queueSetup = await evalJS(`(async () => {
  const first = await window.halo.followUp('等待撤回');
  const second = await window.halo.followUp('继续等待');
  const third = await window.halo.followUp('直接介入');
  return first.ok && second.ok && third.ok;
})()`);
if (!queueSetup) { electron.kill(); throw new Error('Could not create real queued messages'); }
await send('Emulation.setDeviceMetricsOverride', { width: 720, height: 580, deviceScaleFactor: 1, mobile: false });
await sleep(300);
await evalJS("document.querySelector('#queueRow').style.width = '400px'");
const queueVisible = await evalJS(`(() => {
  const button = document.querySelector('.queue-promote');
  if (button.closest('details') || document.querySelector('#queueRow summary, #queueRow .queue-expand')) return false;
  if (!button.getBoundingClientRect().width || !document.querySelector('.queue-remove').getBoundingClientRect().width) return false;
  const row = button.closest('.queue-chip');
  if (row.scrollWidth > row.clientWidth || row.parentElement.scrollWidth > row.parentElement.clientWidth) return false;
  return button.textContent === '介入当前任务' && !!document.querySelector('.queue-edit') && !document.querySelector('.queue-promote-cancel, .queue-confirm-hint') && ![...document.querySelectorAll('#queueRow small')].some(n => n.textContent.includes('等待执行'));
})()`);
if (!queueVisible) { electron.kill(); throw new Error('Queue actions must be directly visible without confirmation controls'); }
await screenshot('test/shot-queue-compact.png');
await evalJS("document.querySelector('#queueRow').style.width = ''");

await send('Emulation.clearDeviceMetricsOverride');
const queuePromote = await evalJS(`(async () => {
  const target = [...document.querySelectorAll('#queueRow .queue-chip')].find(row => row.querySelector('.queue-text')?.textContent === '直接介入');
  target.querySelector('.queue-promote').click();
  for (let i = 0; i < 30; i++) {
    await new Promise(resolve => setTimeout(resolve, 50));
    const messages = document.querySelector('#messages');
    if (messages.textContent.includes('正在按新指令处理')) {
      return messages.textContent.split('直接介入').length === 2 && !messages.querySelector('.error-card') &&
        document.querySelector('#btnSend').classList.contains('streaming') &&
        !document.querySelector('#queueRow').textContent.includes('直接介入');
    }
  }
  return false;
})()`);
if (!queuePromote) { electron.kill(); throw new Error('One click must promote the real queued message immediately'); }
console.log('QUEUE DIRECT PROMOTE UI OK');
await sleep(500);
await screenshot('test/shot-queue-remove.png');
const queueRemove = await evalJS(`(async () => {
  const rows = [...document.querySelectorAll('#queueRow .queue-chip')];
  const target = rows.find(row => row.querySelector('.queue-text')?.textContent === '等待撤回');
  if (!target) return false;
  const button = target.querySelector('.queue-remove');
  if (!button || button.textContent !== '撤回') return false;
  button.click();
  for (let i = 0; i < 30; i++) {
    await new Promise(resolve => setTimeout(resolve, 50));
    const text = document.querySelector('#queueRow').textContent;
    if (!text.includes('等待撤回') && text.includes('继续等待')) return true;
  }
  return false;
})()`);
if (!queueRemove) { electron.kill(); throw new Error('Removing one real queued message must preserve the other'); }
console.log('QUEUE REMOVE UI OK');

const queueEdit = await evalJS(`(async () => {
  const text = '重新编辑内容 @"C:/report.pdf"';
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aG1kAAAAASUVORK5CYII=';
  const added = await window.halo.followUp(text, { images: [{ type:'image', mimeType:'image/png', data:png }], names:['编辑.png'] });
  if (!added.ok) return false;
  await new Promise(resolve => setTimeout(resolve, 100));
  const input = document.querySelector('#input');
  input.value = '已有草稿'; input.dispatchEvent(new Event('input', { bubbles:true }));
  const target = [...document.querySelectorAll('#queueRow .queue-chip')].find(row => row.querySelector('.queue-text')?.textContent === text);
  target.querySelector('.queue-edit').click();
  for (let i = 0; i < 30; i++) {
    await new Promise(resolve => setTimeout(resolve, 50));
    if (input.value === '已有草稿\\n' + text && document.querySelector('#attachRow')?.textContent.includes('编辑.png') && ![...document.querySelectorAll('#queueRow .queue-text')].some(n => n.textContent === text)) {
      return document.querySelector('#queueRow').textContent.includes('继续等待') && document.activeElement === input;
    }
  }
  return false;
})()`);
if (!queueEdit) { electron.kill(); throw new Error('Editing must restore text, file references and images, preserving the existing draft and other queued messages'); }
await screenshot('test/shot-queue-edit.png');
await evalJS(`(async () => {
  await window.halo.abort();
  await window.__steeringRun;
  delete window.__steeringRun;
})()`);
if (!await evalJS("document.querySelector('#queueRow .queue-promote')?.hidden")) {
  electron.kill(); throw new Error('Stopped tasks must not offer steering');
}
await evalJS(`document.querySelector('#input').value = ''; document.querySelector('#input').dispatchEvent(new Event('input', { bubbles:true })); document.querySelector('#attachRow .attach-remove').click()`);
console.log('QUEUE EDIT UI OK (text, file reference, image and existing draft)');

// Keep the real renderer, IPC, session pool and history restoration path.
// Only the provider-backed compaction itself is held by the offline fixture.
async function waitForCompactionUI(condition, label) {
  for (let i = 0; i < 100; i++) {
    if (await evalJS(`(async () => !!(${condition}))()`)) return;
    await sleep(50);
  }
  await screenshot('shot-compaction-failed.png');
  electron.kill();
  throw new Error(label);
}
const summaryText = [
  '## Goal', '使用 Windows 画图绘制一只赛博虎，并保存成品。',
  '## Constraints & Preferences', '- 保留像素风格和霓虹配色。',
  '## Progress', '### Done', '- [x] 完成机械虎头与装甲。', '- [x] 保存为 `output/赛博虎.png`。',
  '### In Progress', '- [ ] 补充夜景背景。', '## Key Decisions', '- **图像格式**  使用 PNG 保留细节。',
  '## Next Steps', '1. 核对成品。', '## Critical Context', '<img src=x onerror=alert(1)>',
  '![缩略图](https://example.invalid/preview.png)', '', '```', '## Goal', '```', '',
  '<modified-files>', 'output/' + '长路径'.repeat(40) + '/赛博虎.png', '</modified-files>',
].join('\n');
const compactionSizes = [[684, 754, 'light'], [520, 580, 'dark']];
await evalJS("document.querySelector('#queueRow .queue-remove').click()");
await waitForCompactionUI("document.querySelector('#queueRow').hidden", 'Could not clear the stopped run queue');
const owner = await evalJS("(async () => (await window.halo.getState()).data)()");
const ownerId = JSON.stringify(owner.sessionId);
const ownerButton = `[...document.querySelectorAll('.project-conversation-name')].find(el => el.dataset.conversationFile === ${JSON.stringify(owner.sessionFile)})`;
async function startCompaction(outcome) {
  await evalJS(`(() => {
    const input = document.querySelector('#input');
    input.value = '/compact ${outcome}';
    input.dispatchEvent(new Event('input', { bubbles:true }));
    document.querySelector('#btnSend').click();
  })()`);
  await waitForCompactionUI("(await window.halo.getState()).data.isCompacting && document.querySelector('.compaction-notice.is-compacting')", 'Compaction did not start');
  await evalJS("window.__compactTest = document.querySelector('.compaction-notice.is-compacting'); true");
}
async function switchAway() {
  await evalJS("document.querySelector('#btnChatNewSession').click()");
  await waitForCompactionUI(`(await window.halo.getState()).data.sessionId !== ${ownerId} &&
    document.querySelector('#conversationWaiting').hidden && ${ownerButton}`, 'Could not switch away from the compacting session');
  if (await evalJS("!!document.querySelector('.compaction-notice')")) {
    electron.kill(); throw new Error('Compaction notice leaked to another session');
  }
}
async function restoreOwner() {
  await evalJS(`${ownerButton}.click()`);
  await waitForCompactionUI(`(await window.halo.getState()).data.sessionId === ${ownerId} &&
    document.querySelector('#conversationWaiting').hidden && document.querySelector('#messages .msg.user')`, 'Could not restore the compacting session');
}
async function finishCompaction(outcome) {
  const resultFile = path.join(fixture, 'compact-' + outcome + '.json');
  writeFileSync(resultFile + '.tmp', JSON.stringify(outcome === 'failure'
    ? { error: '测试失败' }
    : { summary: summaryText, tokensBefore: 139047, estimatedTokensAfter: 27074 }));
  renameSync(resultFile + '.tmp', resultFile);
  await waitForCompactionUI(`window.__compactTest.isConnected === ${outcome !== 'background'} && !window.__compactTest.hasAttribute('aria-busy') &&
    !document.querySelector('.compaction-notice.is-compacting') &&
    window.__compactTest.textContent.includes('${outcome === 'failure' ? '压缩失败' : '上下文压缩完成'}')`, 'Compaction animation must stop on ' + outcome);
  await evalJS("delete window.__compactTest");
}
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
for (const outcome of ['success', 'failure']) {
  await startCompaction(outcome);
  for (let visit = 0; visit < (outcome === 'success' ? 2 : 1); visit++) {
    await switchAway();
    await restoreOwner();
    if (!await evalJS(`(async () => {
      const notes = document.querySelectorAll('#messages .compaction-notice.is-compacting');
      return (await window.halo.getState()).data.isCompacting && notes.length === 1 &&
        notes[0].checkVisibility() && notes[0].innerText.includes('正在生成上下文摘要');
    })()`)) {
      await screenshot('shot-compaction-restore-failed.png');
      electron.kill(); throw new Error('Restoring a compacting conversation must display one waiting notice');
    }
  }
  const waiting = await evalJS(`(() => {
    const note = document.querySelector('.compaction-notice.is-compacting');
    const style = getComputedStyle(note.querySelector('span'), '::before');
    return getComputedStyle(note).borderBottomWidth === '0px' && note.getAttribute('aria-busy') === 'true' &&
      style.animationName === 'spin' && style.animationPlayState === 'running' && style.content !== 'none';
  })()`);
  if (!waiting) { electron.kill(); throw new Error('Compaction must show a running animation without a bottom divider'); }
  if (outcome === 'success') await screenshot('test/shot-compaction-waiting.png');
  await finishCompaction(outcome);
  if (outcome === 'success') {
    const folded = await evalJS(`(() => {
      const d = document.querySelector('.compaction-result');
      return d && !d.open && d.offsetHeight <= 30 && !d.querySelector('.compaction-body').hasChildNodes();
    })()`);
    if (!folded) { electron.kill(); throw new Error('Summary should start folded on one line'); }
    await screenshot('shot-compaction-folded.png');
    for (const [width, height, theme] of compactionSizes) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await evalJS(`document.documentElement.dataset.theme = '${theme}';
        if (innerHeight < 640) window.__haloDispatch({type:'queue_update', steering:['调整方向'], followUp:['继续等待']});
        document.querySelector('#chatJump').click()`);
      await evalJS("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
      const title = await evalJS("document.querySelector('.compaction-result summary').innerText");
      const compactTitle = title.replace(/\s+/g, '');
      if (!compactTitle.includes('139k→约27.1ktokens') || !compactTitle.includes('降低约80.5%')) {
        electron.kill(); throw new Error('Invalid compaction counts or reduction in ' + theme + ': ' + title);
      }
      await evalJS("document.querySelector('.compaction-result summary').click()");
      await sleep(420);
      const valid = await evalJS(`(() => {
        const body = document.querySelector('.compaction-body'), head = document.querySelector('.compaction-result summary');
        const chat = document.querySelector('#messages').getBoundingClientRect();
        body.scrollTop = body.scrollHeight;
        const fits = head.parentElement.open && body.scrollTop > 0 && body.scrollWidth <= body.clientWidth + 1 && head.offsetHeight <= 30 &&
          head.getBoundingClientRect().top >= chat.top && body.getBoundingClientRect().bottom <= chat.bottom &&
          document.querySelector('#chatJump').hidden;
        body.scrollTop = 0;
        const probe = body.appendChild(document.createElement('span'));
        probe.style.cssText = 'color:var(--ok);background-color:var(--txt-dim)';
        const { color: green, backgroundColor: dim } = getComputedStyle(probe);
        probe.remove();
        const [done, active] = body.querySelectorAll('h3');
        const boxes = [...body.querySelectorAll('input[type=checkbox]')];
        const colors = done?.textContent === '已完成' && getComputedStyle(done).color === green &&
          active?.textContent === '进行中' && getComputedStyle(active).color === dim &&
          boxes.length === 3 && boxes.filter(box => box.checked).length === 2 &&
          boxes.every(box => (getComputedStyle(box).backgroundColor === green) === box.checked &&
            getComputedStyle(box.parentElement).color === getComputedStyle(body).color);
        return fits && colors && body.querySelector('h2')?.textContent === '目标' &&
          body.querySelector('b')?.textContent === '图像格式' && !body.querySelector('img') &&
          body.querySelector('pre code')?.textContent === '## Goal' && body.innerText.includes('已修改文件');
      })()`);
      await screenshot('shot-compaction-' + theme + '.png');
      if (!valid) { electron.kill(); throw new Error('Invalid summary layout or content at ' + width); }
      await evalJS("document.querySelector('.compaction-result summary').click()");
      await evalJS("Promise.all(document.querySelector('.compaction-result').getAnimations({subtree:true}).map(a => a.finished))");
    }
    await evalJS("document.documentElement.dataset.theme = 'light'; window.__haloDispatch({type:'queue_update', steering:[], followUp:[]})");
    await send('Emulation.clearDeviceMetricsOverride');
  }
}
await startCompaction('background');
await switchAway();
await finishCompaction('background');
await restoreOwner();
if (await evalJS("!!document.querySelector('.compaction-notice.is-compacting')")) {
  electron.kill(); throw new Error('Background completion left stale compaction progress on return');
}
console.log('COMPACTION UI OK (session switching, background finish, folding, formatted summary, small window and failure cleanup)');

// Long tool errors in a narrow chat must never overlap the live status row.
await evalJS(`
  document.querySelector('#messages').innerHTML = '';
  document.querySelector('#messages').style.height = '340px';
  document.querySelector('#messages').style.flex = 'none';
  document.querySelector('#messages').style.width = '460px';
  const d = window.__haloDispatch;
  d({ type: 'agent_start' });
  d({ type: 'tool_execution_start', toolCallId: 'steered-command', toolName: 'powershell', args: { command: 'Start-Sleep 12' } });
  d({ type: 'tool_execution_end', toolCallId: 'steered-command', isError: true,
    result: { content: [{ type: 'text', text: 'started-now\\n\\nCommand aborted' }] } });
  d({ type: 'tool_execution_start', toolCallId: 'layout-error', toolName: 'bash', args: { command: 'python -c "import matplotlib"' } });
  d({ type: 'tool_execution_end', toolCallId: 'layout-error', isError: true,
    result: { content: [{ type: 'text', text: 'Traceback (most recent call last):\\n' + '    diagnostic output\\n'.repeat(24) + "ModuleNotFoundError: No module named 'matplotlib'" }] } });
`);
await sleep(700);
const errorCollapsed = await evalJS("document.querySelector('.tool.error .tool-out').hidden");
if (!await evalJS("document.querySelectorAll('.tool.error').length === 1 && !!document.querySelector('.tool.cancelled')")) {
  electron.kill(); throw new Error('A cancelled command must not be displayed as a failed one');
}
if (!errorCollapsed) { electron.kill(); throw new Error('Failed tools should start collapsed'); }
await evalJS("const errorTool=document.querySelector('.tool.error');const history=errorTool.closest('.tool-history');if(history)history.open=true;errorTool.querySelector('.tool-line').click()");
await evalJS("Promise.all(document.querySelector('.tool.error .tool-details').getAnimations().map(animation => animation.finished))");
for (const theme of ['light', 'dark']) {
  await evalJS(`document.documentElement.dataset.theme = '${theme}'`);
  const layout = await evalJS(`(() => {
    const messages = document.querySelector('#messages');
    const tool = messages.querySelector('.tool.error');
    const status = messages.querySelector('.turn-status');
    return { separated: status.getBoundingClientRect().bottom <= tool.getBoundingClientRect().top,
      scrolls: messages.scrollHeight > messages.clientHeight,
      fits: messages.scrollWidth <= messages.clientWidth,
      logScrolls: tool.querySelector('.tool-out').scrollHeight > tool.querySelector('.tool-out').clientHeight };
  })()`);
  if (Object.values(layout).some(v => !v)) {
    electron.kill();
    throw new Error('Chat layout regression: ' + JSON.stringify(layout));
  }
  await screenshot('test/shot-output-' + theme + '.png');
}
await evalJS(`
  window.__haloDispatch({ type: 'agent_end', messages: [], willRetry: false });
  window.__haloDispatch({ type: 'agent_settled' });
  document.querySelector('#messages').removeAttribute('style');
`);

// ---- Scenario B: error path with retry ----
await evalJS(`(async () => {
  const d = window.__haloDispatch;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  d({ type: "agent_start" });
  await sleep(200);
  const em = '429: {"code":"1113","message":"余额不足或无可用资源包,请充值。"}';
  d({ type: "message_start", message: { role: "assistant", content: [], provider: "zai-coding-cn", model: "glm-5.3-flash", stopReason: "error", errorMessage: em } });
  d({ type: "message_end", message: { role: "assistant", content: [], provider: "zai-coding-cn", model: "glm-5.3-flash", stopReason: "error", errorMessage: em } });
  d({ type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: em });
  d({ type: "agent_end", messages: [], willRetry: true });
})()`);
await sleep(500);
const groupedErrors = await evalJS(`(() => {
  const d = window.__haloDispatch;
  const em = '429: {"code":"1113","message":"余额不足或无可用资源包,请充值。"}';
  for (let i = 0; i < 2; i++) d({type:'message_end',message:{role:'assistant',content:[],provider:'zai-coding-cn',model:'glm-5.3-flash',stopReason:'error',errorMessage:em}});
  const card = document.querySelector('.error-card');
  if (!card || card.open || card.querySelector('.ec-details').checkVisibility() ||
      !card.parentElement.querySelector('.turn-status-text').textContent.includes('自动重试中…')) return false;
  card.querySelector('summary').click();
  d({type:'message_end',message:{role:'assistant',content:[],provider:'zai-coding-cn',model:'glm-5.3-flash',stopReason:'error',errorMessage:em}});
  d({type:'message_end',message:{role:'assistant',content:[],provider:'zai-coding-cn',model:'glm-5.3-flash',stopReason:'error',errorMessage:'fetch failed'}});
  d({type:'message_end',message:{role:'assistant',content:[],provider:'zai-coding-cn',model:'different-model',stopReason:'error',errorMessage:em}});
  d({type:'auto_retry_end',success:false,finalError:em});
  const cards = [...card.parentElement.querySelectorAll(':scope > .error-card')];
  return cards.length === 3 && cards[0] === card && card.open && card.querySelector('.ec-raw').textContent === em &&
    cards.every(n => !n.querySelector('.ec-count') && n.querySelector('summary').offsetHeight <= 30) &&
    cards[1].querySelector('summary').textContent.includes('网络连接异常') &&
    cards[2].querySelector('.ec-meta').textContent.includes('different-model');
})()`);
if (!groupedErrors) { electron.kill(); throw new Error('Repeated errors must merge without counts and preserve distinct errors and open details'); }
await evalJS(`document.querySelector('.error-card[open] .ec-model').click()`);
if (!await evalJS(`!document.querySelector('#modelModal').hidden`)) { electron.kill(); throw new Error('Quota details must still open the model picker'); }
await evalJS(`document.querySelector('#modelModal [data-close]').click()`);
await sleep(350);
await screenshot("test/shot-error.png");

// ---- zoom clamp sanity（nebula.js 已于 4c0d779 移除，画布不再存在于 UI 中，跳过） ----

console.log("console errors during test:", consoleLogs.length ? consoleLogs : "none");

// Windows Markdown documents: real headings and readable document layout.
// The preview starts collapsed; open it before measuring document geometry.
await evalJS("if(document.body.classList.contains('preview-collapsed'))document.querySelector('#btnPreviewToggle').click()");
for (let attempt = 0; attempt < 40; attempt++) {
  if (await evalJS("!document.documentElement.classList.contains('layout-motion') && document.querySelector('#pvBody').clientWidth > 0")) break;
  await sleep(50);
}
await evalJS(`
  const source = ['# AI 模型能力排行榜汇总', '', '> 数据抓取时间：**2026-09-11** ｜ 来源：示例数据', '', '## 1. 综合能力', '', '这是一份用于检查文档排版的示例，**并非真实排名**。', '', '### 1.1 文本综合', '', '| 排名 | 模型 | 分数 | 机构 |', '| ---: | --- | ---: | --- |', '| 1 | Example Alpha | 1507.2 | 示例机构 |', '| 2 | Example Beta | 1488.7 | 示例机构 |', '', '## 2. 使用说明', '', '- 标题层级清晰', '- 表格在窄窗口内滚动', '', '\`\`\`python', 'print("Hello, Markdown")', '\`\`\`'].join('\\r\\n');
  document.querySelector('#pvBody').innerHTML = '<div class="md-view">' + mdRender(source) + '</div>';
`);
for (const theme of ['light', 'dark']) {
  await evalJS(`document.documentElement.dataset.theme = '${theme}'`);
  const valid = await evalJS(`(() => {
    const doc = document.querySelector('.md-view');
    return doc.querySelectorAll('h1').length === 1 && doc.querySelectorAll('h2').length === 2 &&
      doc.querySelectorAll('td').length === 8 && doc.scrollWidth <= doc.clientWidth;
  })()`);
  if (!valid) { electron.kill(); throw new Error('Markdown preview regression'); }
  await screenshot('test/shot-document-' + theme + '.png');
}
await evalJS(`document.querySelector('#btnSettings').click(); document.querySelector('[data-pane="proxy"].set-nav').click();`);
await sleep(300);
// Replace form listeners with a fixture: UI tests must never modify the host system proxy.
await evalJS(`(async () => {
  const old = document.querySelector('#setPane-proxy'); old.replaceWith(old.cloneNode(true));
  window.__proxyFixture = {mode:'direct',port:7890,system:{flags:1,server:''}};
  window.__connectivityCalls = [];
  const {initProxySettings} = await import('./js/proxy-settings.mjs');
  const controller = initProxySettings({api:{
    connectivityTest:async(id)=>{window.__connectivityCalls.push(id);return {ok:true,data:{status:'available',ms:42}};},
    proxyGet:async()=>({ok:true,data:window.__proxyFixture}),
    proxySet:async(value)=>{await new Promise(resolve=>setTimeout(resolve,150));return {ok:true,data:window.__proxyFixture={...value,port:Number(value.port),system:{flags:value.mode==='proxy'?3:1,server:value.mode==='proxy'?'127.0.0.1:'+value.port:''}}};}
  }});
  await controller.refresh();
})()`);
const switching = await evalJS(`(() => {
  const form=document.querySelector('#proxyForm'), button=document.querySelector('#proxyApply');
  const height=form.offsetHeight;
  document.querySelector('#proxyPort').value='65534';button.click();
  return button.classList.contains('is-switching') && button.getAttribute('aria-busy')==='true' &&
    button.parentElement.dataset.mode==='direct' && form.offsetHeight===height &&
    !document.querySelector('#proxyResult').textContent && !document.querySelector('#proxyStatus');
})()`);
if (!switching) { electron.kill(); throw Error('Proxy switch must spin inline and retain the previous selection without changing card height'); }
await sleep(400);
const proxyState = await evalJS('window.__proxyFixture');
if (proxyState?.mode !== 'proxy' || proxyState.port !== 65534) { electron.kill(); throw Error('Proxy UI did not apply'); }
if (!await evalJS(`document.querySelector('.proxy-mode-tabs').dataset.mode==='proxy' && !document.querySelector('#proxyApply').classList.contains('is-switching')`)) {
  electron.kill(); throw Error('Proxy selection must move only after success and clear the spinner');
}
for (const theme of ['light', 'dark']) {
  await evalJS(`document.documentElement.dataset.theme='${theme}'`);
  await sleep(350);
  await screenshot('test/shot-proxy-' + theme + '.png');
}
await evalJS(`document.querySelector('#proxyReset').click()`);
await sleep(400);
if (await evalJS('window.__proxyFixture.mode') !== 'direct') { electron.kill(); throw Error('Proxy reset failed'); }
console.log('PASS proxy settings UI applies a port and restores direct');
await evalJS(`document.querySelector('#connectivityDomesticTab').click();document.querySelector('#connectivityTest').click();`);
await sleep(100);
const networkTabs = await evalJS(`(() => {
  const panel=document.querySelector('#connectivityResults');
  const domestic=panel.textContent.includes('百度') && !panel.textContent.includes('Google');
  const calls=[...window.__connectivityCalls];
  document.querySelector('#connectivityForeignTab').click();
  const foreign=panel.textContent.includes('Google') && !panel.textContent.includes('百度') && panel.textContent.includes('未测试');
  document.querySelector('#connectivityDomesticTab').click();
  const retained=panel.querySelectorAll('[data-status="available"]').length===6;
  document.querySelector('#connectivityForeignTab').click();
  return {domestic,foreign,retained,calls};
})()`);
if (!networkTabs.domestic || !networkTabs.foreign || !networkTabs.retained ||
    networkTabs.calls.join(',') !== 'baidu,bingcn,qq,bilibili,taobao,jd') {
  electron.kill(); throw Error('Connectivity tabs failed: '+JSON.stringify(networkTabs));
}
console.log('PASS network tabs isolate tests and retain category results');
// Generated files stay in the file list until explicitly opened. Exercise URL
// encoding and dependent assets through that real preview entry.
await evalJS(`document.querySelector('#settingsModal [data-close]').click()`);
writeFileSync(path.join(workspace, '页面 #%.html'), '<!doctype html><script src="./preview-game.js"></script>');
writeFileSync(path.join(workspace, 'preview-game.js'), 'parent.postMessage({previewRelativeReady:true},"*");');
const beforeWrite = await evalJS(`({name:document.querySelector('#pvName').textContent,collapsed:document.body.classList.contains('preview-collapsed')})`);
await evalJS(`window.__relativePreviewReady=false; addEventListener('message',e=>{if(e.data?.previewRelativeReady)window.__relativePreviewReady=true;});
window.__haloDispatch({type:'agent_start'});
window.__haloDispatch({type:'tool_execution_start',toolCallId:'relative-preview',toolName:'write',args:{path:'页面 #%.html'}});
window.__haloDispatch({type:'tool_execution_end',toolCallId:'relative-preview',isError:false,result:{content:[{type:'text',text:'File written'}]}});
window.__haloDispatch({type:'agent_settled'});`);
for(let attempt=0;attempt<40;attempt++) {
  if(await evalJS(`[...document.querySelectorAll('#wsTree .fname')].some(node=>node.textContent==='页面 #%.html')`)) break;
  await sleep(100);
}
const afterWrite = await evalJS(`({name:document.querySelector('#pvName').textContent,collapsed:document.body.classList.contains('preview-collapsed')})`);
if(JSON.stringify(afterWrite)!==JSON.stringify(beforeWrite)||await evalJS('window.__relativePreviewReady')){
  electron.kill();throw Error('Background HTML generation changed the selected preview or opened it');
}
await evalJS(`[...document.querySelectorAll('#wsTree .fname')].find(node=>node.textContent==='页面 #%.html').closest('.trow').click()`);
let relativeReady=false;
for(let attempt=0;attempt<40;attempt++) {
  relativeReady=await evalJS('window.__relativePreviewReady');
  if(relativeReady)break;
  await sleep(100);
}
if(!relativeReady){electron.kill();throw Error('Explicit file preview did not load HTML and its relative script');}
console.log('PASS background HTML stays unselected; explicit preview loads Chinese/special-character paths and relative scripts');
for (const theme of ['light','dark']) {
  await evalJS(`document.documentElement.dataset.theme='${theme}'`);
  await sleep(350);
  await screenshot('test/shot-preview-actions-'+theme+'.png');
}
// Render actual attachment code against an isolated draft in the real window.
const appSource = readFileSync('src/renderer/js/app.js', 'utf8');
const attachmentRenderer = appSource.slice(appSource.indexOf('function renderAttachments()'), appSource.indexOf('/* ---- project (A9'));
const attachmentResult = await evalJS(`(() => {
  const S = {images:[], files:[{name:'产品说明.pdf',path:'C:/files/产品说明.pdf'},{name:'数据表.xlsx',path:'C:/files/数据表.xlsx'}],composerRevision:0};
  const $ = (selector, root=document) => root.querySelector(selector);
  const esc = text => text.replaceAll('&','&amp;').replaceAll('<','&lt;');
  const trunc = text => text;
  const fileIconFor = () => '<span class="ic"></span>';
  const formatFileSize = n => (n ? n + ' B' : '');
  ${attachmentRenderer}
  renderAttachments();
  const row = $('#attachRow');
  if (row.hidden || row.children.length !== 2) return false;
  row.querySelector('.attach-remove').click();
  if (row.children.length !== 1 || S.files[0].name !== '数据表.xlsx') return false;
  return row.scrollWidth <= row.clientWidth;
})()`);
if (!attachmentResult) { electron.kill(); throw Error('File attachment chip layout/removal failed'); }
await screenshot('test/shot-file-attachments.png');
console.log('PASS ordinary file chips render and remove in Electron');
// Native File objects exercise the real chat drop event, preload and main IPC.
const documentFiles = ['说明.docx', '数据.xlsx', '参考.pdf'].map(name => path.join(workspace,name));
for(const file of documentFiles) writeFileSync(file,'attachment transport fixture');
await evalJS(`document.querySelector('#attachRow').innerHTML='';
  const picker=document.createElement('input');picker.id='nativeAttachmentFixture';picker.type='file';picker.multiple=true;picker.hidden=true;document.body.appendChild(picker);`);
const dom = await send('DOM.getDocument');
const nativePicker = await send('DOM.querySelector',{nodeId:dom.result.root.nodeId,selector:'#nativeAttachmentFixture'});
await send('DOM.setFileInputFiles',{nodeId:nativePicker.result.nodeId,files:documentFiles});
await evalJS(`(() => { const transfer=new DataTransfer();
  for(const file of document.querySelector('#nativeAttachmentFixture').files) transfer.items.add(file);
  document.querySelector('#input').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
})()`);
let nativeChips=[];
for(let attempt=0;attempt<30;attempt++) {
  nativeChips=await evalJS(`Array.from(document.querySelectorAll('#attachRow .attach-chip')).map(n=>n.title)`);
  if(nativeChips.length===3) break;
  await sleep(100);
}
if(documentFiles.some(file=>!nativeChips.includes(file))) {electron.kill();throw Error('Native chat file drop failed: '+JSON.stringify(nativeChips));}
await screenshot('test/shot-native-document-attachments.png');
await evalJS(`while(document.querySelector('#attachRow .attach-remove')) document.querySelector('#attachRow .attach-remove').click();`);
const importTarget=path.join(workspace,'imported');mkdirSync(importTarget);
await evalJS(`document.querySelector('#treeRefresh').click()`);
let targetReady=false;
for(let attempt=0;attempt<30;attempt++) {
  targetReady=await evalJS(`Array.from(document.querySelectorAll('#wsTree .trow.dir')).some(n=>n.title===${JSON.stringify(importTarget)})`);
  if(targetReady)break;
  await sleep(100);
}
if(!targetReady){electron.kill();throw Error('Import target folder did not render');}
await evalJS(`(() => {
  const transfer=new DataTransfer();
  for(const file of document.querySelector('#nativeAttachmentFixture').files)transfer.items.add(file);
  const target=Array.from(document.querySelectorAll('#wsTree .trow.dir')).find(n=>n.title===${JSON.stringify(importTarget)});
  target.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
})()`);
let importedReady=false;
for(let attempt=0;attempt<30;attempt++) {
  importedReady=await evalJS(`document.querySelector('#wsTree').getAttribute('aria-busy')!=='true' && Array.from(document.querySelectorAll('#wsTree .trow.file')).filter(n=>n.title.startsWith(${JSON.stringify(importTarget)})).length===3`);
  if(importedReady)break;
  await sleep(100);
}
if(!importedReady){electron.kill();throw Error('Tree import did not refresh its destination');}
for(const source of documentFiles) {
  if(readFileSync(path.join(importTarget,path.basename(source)),'utf8')!==readFileSync(source,'utf8')){electron.kill();throw Error('Imported content differs');}
}
if(await evalJS(`document.querySelectorAll('#attachRow .attach-chip').length`)){electron.kill();throw Error('Tree drop leaked into chat attachments');}
await screenshot('test/shot-tree-import.png');
await evalJS(`document.querySelector('#nativeAttachmentFixture').remove()`);
const deleteFixture=path.join(importTarget,'参考.pdf');
await evalJS(`(() => {
  const tree=document.querySelector('#wsTree');
  Array.from(tree.querySelectorAll('.trow.file')).find(n=>n.title===${JSON.stringify(deleteFixture)}).click();
  const editor=document.createElement('input');tree.appendChild(editor);editor.focus();
  editor.dispatchEvent(new KeyboardEvent('keydown',{key:'Delete',bubbles:true,cancelable:true}));
  if(tree.querySelector('.trow.selected .trow-del').classList.contains('confirm')) throw Error('Delete intercepted text editing');
  editor.remove();tree.focus();
  tree.dispatchEvent(new KeyboardEvent('keydown',{key:'Delete',bubbles:true,cancelable:true}));
  if(!tree.querySelector('.trow.selected .trow-del').classList.contains('confirm')) throw Error('Delete did not request confirmation');
  tree.dispatchEvent(new KeyboardEvent('keydown',{key:'Delete',repeat:true,bubbles:true,cancelable:true}));
})()`);
// Key auto-repeat must not count as confirmation.
if(readFileSync(deleteFixture,'utf8')!=='attachment transport fixture'){electron.kill();throw Error('Delete auto-repeat modified file');}
await evalJS(`document.querySelector('#wsTree').dispatchEvent(new KeyboardEvent('keydown',{key:'Delete',bubbles:true,cancelable:true}));`);
let deleted=false;
for(let attempt=0;attempt<30;attempt++) {
  deleted=await evalJS(`!Array.from(document.querySelectorAll('#wsTree .trow.file')).some(n=>n.title===${JSON.stringify(deleteFixture)})`);
  if(deleted)break;
  await sleep(100);
}
if(!deleted){electron.kill();throw Error('Confirmed Delete did not refresh file tree');}
console.log('PASS Delete confirms removal, ignores text editing and ignores held-key repeats');
console.log('PASS native tree drop imports files into the folder, refreshes tree and does not attach to chat');
console.log('PASS Word/Excel/PDF native drop into chat through preload and main IPC');
// Use the production loading markup without issuing a marketplace request.
const { marketLoadingMarkup: loadingMarkup } = await import('../../src/renderer/js/package-panel.mjs');
await evalJS(`document.querySelector('#settingsModal').hidden=false; document.querySelector('#settingsModal').classList.add('show');
  document.querySelectorAll('.set-pane').forEach(p=>p.classList.toggle('active',p.id==='setPane-pkgs'));
  document.querySelectorAll('.set-nav').forEach(p=>p.classList.toggle('active',p.dataset.pane==='pkgs'));
  document.querySelector('#pkgInstalledSec').hidden=true;
  document.querySelector('#pkgMarketSec').hidden=false;
  document.querySelector('#pkgMarket').innerHTML=${JSON.stringify(loadingMarkup)};
  document.documentElement.dataset.theme='light';`);
await sleep(250);
const loadingGeometry = await evalJS(`(() => {
  const box=document.querySelector('#pkgMarket').getBoundingClientRect();
  const loading=document.querySelector('.pkg-loading').getBoundingClientRect();
  const spinner=document.querySelector('.pkg-loading-spinner');
  return {dx:Math.abs(box.x+box.width/2-loading.x-loading.width/2),
    dy:Math.abs(box.y+box.height/2-loading.y-loading.height/2),height:box.height,
    spinning:spinner.getAnimations().some(a=>a.playState==='running'),border:getComputedStyle(spinner).borderTopWidth};
})()`);
if(loadingGeometry.dx>1 || loadingGeometry.dy>1 || loadingGeometry.height<200 || !loadingGeometry.spinning || loadingGeometry.border==='0px') {
  electron.kill(); throw Error('Marketplace loading alignment/motion: '+JSON.stringify(loadingGeometry));
}
await screenshot('test/shot-market-loading.png');
console.log('PASS marketplace loading centered with active spinner',loadingGeometry);
await evalJS(`document.querySelector('#settingsModal').hidden=true;document.querySelector('#settingsModal').style.display='none';document.querySelector('#settingsModal').classList.remove('show')`);
const rateHistory = await evalJS(`(async () => {
  const start = 1700000000000;
  const messages = [
    {role:'user',timestamp:start,content:[{type:'text',text:'速率历史恢复'}]},
    {role:'assistant',timestamp:start+1000,durationMs:4000,usage:{output:100},content:[{type:'text',text:'第一段说明'}]},
    {role:'assistant',timestamp:start+5000,durationMs:1000,usage:{output:20},content:[{type:'text',text:'最终回复'}]},
  ];
  const view = {state:{isStreaming:false},messages,turnTimings:{[start]:{start,end:start+11000,outputRate:{tokens:120,ms:2000,estimated:false}}}};
  await window.__haloRestoreView(view);
  const exact = document.querySelector('.process-label').textContent;
  await window.__haloRestoreView(JSON.parse(JSON.stringify(view)));
  const reopened = document.querySelector('.process-label').textContent;
  delete view.turnTimings[start];
  await window.__haloRestoreView(view);
  const legacy = document.querySelector('.process-label').textContent;
  messages.forEach(message => delete message.durationMs);
  await window.__haloRestoreView(view);
  const unknown = document.querySelector('.process-label').textContent;
  view.turnTimings[start] = {start,end:start+11000,outputRate:{tokens:120,ms:2000,estimated:false}};
  await window.__haloRestoreView(view);
  return {exact,reopened,legacy,unknown};
})()`);
if (!rateHistory.exact.includes('60.0 token/s') || rateHistory.exact !== rateHistory.reopened || !rateHistory.legacy.includes('约 24.0 token/s') || rateHistory.unknown.includes('token/s')) {
  electron.kill(); throw Error('Historical token rate recovery: '+JSON.stringify(rateHistory));
}
console.log('PASS saved generation rate after reopening, legacy duration estimate and unknown timing', rateHistory);
await sleep(250);
await screenshot('test/shot-history-rate.png');
// Automatic compaction has no renderer-owned /compact promise to reattach.
const autoCompaction = await evalJS(`(async () => {
  const state = (await window.halo.getState()).data;
  await window.__haloRestoreView({state:{...state, isCompacting:true}, messages:[], seq:0});
  const pending = () => document.querySelectorAll('#messages .compaction-notice.is-compacting').length;
  if (pending() !== 1) return false;
  window.__haloDispatch({type:'compaction_end', reason:'threshold'}, state.sessionId);
  return pending() === 0;
})()`);
if (!autoCompaction) { electron.kill(); throw Error('Automatic compaction progress must restore and clear on completion'); }
console.log('PASS automatic compaction snapshot and end event');
ws.close();
electron.kill();
process.exit(0);
