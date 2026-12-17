// Real Pi sessions with an offline Electron profile. No provider calls or saved identities.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { launchElectronApp, waitUntil } from '../helpers/electron-app.mjs';

const fixture = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'halo-workspace-safety-')));
const dir = name => { const folder = path.join(fixture, name); fs.mkdirSync(folder); return folder; };
const a = dir('Project-A'), b = dir('Project-B'), missing = dir('Unavailable');
const profile = dir('profile'), agent = dir('agent');
const system = process.env.SystemRoot || 'C:/Windows';
const env = { SystemRoot: system, WINDIR: system, ComSpec: path.join(system, 'System32/cmd.exe'),
  PATH: [path.dirname(process.execPath), path.join(system, 'System32'), path.join(system, 'System32/WindowsPowerShell/v1.0')].join(path.delimiter),
  USERPROFILE: fixture, HOME: fixture, APPDATA: dir('roaming'), LOCALAPPDATA: dir('local'),
  TEMP: fixture, TMP: fixture, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1',
  GH_CONFIG_DIR: dir('gh'), GIT_CONFIG_GLOBAL: path.join(fixture, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');
process.env.PI_CODING_AGENT_DIR = agent;
const { SessionManager } = await import('@earendil-works/pi-coding-agent');
function create(cwd, text) {
  const session = SessionManager.create(cwd);
  session.appendMessage({ role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() });
  return session.getSessionFile();
}
const first = create(a, '项目 A 的历史');
for (let i = 1; i <= 45; i++) create(b, '会话编号 ' + i);
const file = path.join(a, 'draft-A.txt'), image = path.join(a, 'image-A.png');
fs.writeFileSync(file, 'fixture');
fs.copyFileSync('assets/icon-rounded.png', image);
fs.writeFileSync(path.join(profile, 'halo-settings.json'), JSON.stringify({
  cwd: a, projects: [{ cwd: a, lastSession: first }, { cwd: b }, { cwd: missing }], globalProxy: { mode: 'direct' },
}));

const app = await launchElectronApp({ fixture, profile, env });
const ui = app.evaluate;
const until = (expression, label) => waitUntil(() => ui(expression), label);
const idle = "document.querySelector('#conversationWaiting').hidden && !document.querySelector('#btnSend').disabled";
const hasOriginal = "document.querySelector('#messages').textContent.includes('项目 A 的历史')";
const draft = "({text:document.querySelector('#input').value, files:[...document.querySelectorAll('#attachRow .attach-chip')].map(n=>n.title).filter(Boolean), images:document.querySelectorAll('#attachRow img').length})";
const select = name => ui(`[...document.querySelectorAll('#projList .project-toggle')].find(n=>n.textContent.includes('${name}')).click()`);
const shot = async name => {
  const snap = await app.send('Page.captureScreenshot', {format:'png'});
  fs.writeFileSync(path.join(fixture, name + '.png'), Buffer.from(snap.result.data, 'base64'));
};
async function press(key, windowsVirtualKeyCode, expected) {
  for (const type of ['keyDown','keyUp']) {
    await app.send('Input.dispatchKeyEvent', {type,key,code:key,windowsVirtualKeyCode,
      ...(key==='Enter' && type==='keyDown' ? { text:'\r', unmodifiedText:'\r' } : {})});
  }
  if (expected) {
    const actual = await ui("document.activeElement.id || document.activeElement.className");
    assert.ok(await ui(`document.activeElement.matches('${expected}')`), `${key} expected ${expected}, found ${actual}`);
  }
}
const escape = async target => {
  await app.send('Page.bringToFront');
  await ui(`document.querySelector('${target}').focus()`);
  await until(`document.visibilityState==='visible' && document.hasFocus() && document.activeElement===document.querySelector('${target}')`, 'Missing keyboard focus ' + target);
  await press('Escape', 27);
};
try {
  await until(`${hasOriginal} && ${idle} && document.querySelectorAll('#projList .project-toggle').length === 3`, 'Startup incomplete');
  await until("document.querySelector('#modelChipName').textContent==='配置模型'", 'No account setup prompt');
  await ui("document.querySelector('#btnModel').click()");
  await until("document.querySelector('#modelList .model-empty button')?.checkVisibility()", 'No account setup action');
  await ui("document.querySelector('#modelList .model-empty button').click()");
  await until("document.querySelector('#modelModal').hidden && document.querySelector('#authList .auth-row')?.checkVisibility()", 'Provider list did not open');
  await escape('#authSearch');
  await until("document.querySelector('#authModal').hidden", 'Escape did not close provider list');
  await ui(`localStorage.setItem('halo.toasts','all');
    const field=document.querySelector('#input');field.value='draft-A';field.dispatchEvent(new Event('input',{bubbles:true}));
    const picker=document.createElement('input');picker.id='tempPicker';picker.type='file';picker.multiple=true;picker.hidden=true;document.body.appendChild(picker);true`);
  const root = (await app.send('DOM.getDocument')).result.root;
  const picker = (await app.send('DOM.querySelector',{nodeId:root.nodeId,selector:'#tempPicker'})).result.nodeId;
  await app.send('DOM.setFileInputFiles',{nodeId:picker,files:[file,image]});
  await ui(`(()=>{const dt=new DataTransfer(); for(const f of document.querySelector('#tempPicker').files)dt.items.add(f);
    document.querySelector('#input').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}))})()`);
  await until("document.querySelectorAll('#attachRow .attach-chip').length===2", 'Drop failed');
  const original = await ui(draft);
  const sourceSession = await ui("window.halo.getState().then(r=>r.data.sessionId)");
  assert.deepEqual(original, {text:'draft-A', files:[file], images:1});
  // Simulate a removable drive disappearing after the project list has loaded.
  fs.rmdirSync(missing);
  await select('Unavailable');
  await until("document.querySelector('#toasts').textContent.includes('不存在')", 'Missing folder did not fail');
  assert.ok(await ui(hasOriginal), 'A failed switch must leave the old history intact');
  assert.deepEqual(await ui(draft), original);
  await shot('unavailable-preserved');
  await ui("document.querySelector('#toasts').replaceChildren()");
  await select('Project-B');
  await until(`${idle} && document.querySelector('#messages').textContent.includes('会话编号')`, 'Project B not selected');
  assert.deepEqual(await ui(draft), {text:'',files:[],images:0});
  const stale = await ui(`Promise.all(['prompt','followUp','steer'].map(method=>window.halo[method]('stale submission',{},${JSON.stringify(sourceSession)}))
    .concat(window.halo.abort(${JSON.stringify(sourceSession)}),window.halo.compact(undefined,${JSON.stringify(sourceSession)})))`);
  assert.equal(stale.length, 5);
  for (const reply of stale) {
    assert.equal(reply.ok, false);
    assert.match(reply.error,/会话已切换/);
  }
  assert.equal(await ui("window.halo.ptyHistoryClear('true').then(r=>r.ok)"), false);
  assert.equal(await ui("window.halo.snapshotView().then(r=>r.data.messages.length)"), 1);
  await shot('isolated-B');
  const names = '#projList .project-conversation-name';
  await until("!!document.querySelector('#projList .conversation-more')", 'Long history not paged');
  await ui(`const more=document.querySelector('#projList .conversation-more');
    const fold=more.closest('.project-group').querySelector('.conversation-fold');
    if(fold.getAttribute('aria-expanded')==='false')fold.click()`);
  await until("document.querySelector('#projList .conversation-more').checkVisibility()", 'Load more is not visible');
  await ui("document.querySelector('#projList .conversation-more').click()");
  const last = await ui(`[...document.querySelectorAll('${names}')].filter(n=>n.textContent.includes('会话编号')).at(-1).dataset.conversationFile`);
  assert.equal(await ui(`document.querySelectorAll('${names}').length`), 46);
  await ui(`[...document.querySelectorAll('${names}')].find(n=>n.dataset.conversationFile===${JSON.stringify(last)}).closest('.project-conversation').querySelector('.server-conversation-rename').click();
    document.querySelector('#conversationName').value='远期记录 Alpha';document.querySelector('#conversationRenameForm').requestSubmit()`);
  await until("document.querySelector('#projList').textContent.includes('远期记录 Alpha')", 'Rename outside page one failed');
  await until("document.querySelector('#conversationRenameModal').hidden", 'Rename dialog still owns focus');
  await ui("document.querySelector('#chatWorkspace').focus()");
  await press('ArrowDown',40,'.chat-ws-tab.is-active');
  await press('ArrowDown',40,'.chat-ws-target.is-selected');
  await press('ArrowRight',39,'.conversation-search');
  await ui("document.activeElement.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))");
  await press('Enter',13,'.conversation-search');
  await press('Escape',27,'.conversation-search');
  await ui("document.activeElement.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}))");
  await press('ArrowDown',40,'.chat-session-item');
  await press('End',35,'.conversation-more');
  await press('Enter',13,'.chat-session-item');
  assert.equal(await ui("[...document.querySelectorAll('#chatSessionMenu .chat-session-item')].indexOf(document.activeElement)"),40);
  await press('Escape',27,'#chatWorkspace');
  await app.send('Emulation.setDeviceMetricsOverride', {width:560,height:540,deviceScaleFactor:1,mobile:false});
  await until("innerWidth===560 && document.body.classList.contains('sb-auto-collapsed') && !document.documentElement.classList.contains('layout-motion')", 'Compact layout did not settle');
  await press('Enter',13,'.chat-ws-tab.is-active');
  await until("(()=>{const r=document.querySelector('#chatSessionMenu').getBoundingClientRect();return r.left>=8 && r.right<=innerWidth-8 && r.bottom<=innerHeight-8})()", 'Menu overflows compact viewport');
  await shot('compact-workspace');
  // A hosted Windows desktop can be narrower than the preview breakpoint.
  // Test Escape with a visible desktop pane, independently of monitor capacity.
  await app.send('Emulation.setDeviceMetricsOverride', {width:1280,height:800,deviceScaleFactor:1,mobile:false});
  await until("innerWidth===1280 && !document.body.classList.contains('preview-auto-collapsed')", 'Desktop layout not restored');
  await until("!!document.querySelector('#chatSessionMenu .conversation-search')", 'No title search');
  await ui(`const search=document.querySelector('.conversation-search');search.focus();search.value='alpha';search.dispatchEvent(new Event('input'));true`);
  assert.equal(await ui("document.querySelectorAll('.chat-session-item').length"), 1);
  assert.equal(await ui("document.querySelector('.chat-session-item').dataset.conversationFile"), last);
  await shot('history-search');
  await ui("document.querySelector('.chat-session-item').click()");
  await until(`window.halo.getState().then(r=>r.data.sessionFile===${JSON.stringify(last)} && ${idle})`, 'Hidden conversation could not be opened');
  await select('Project-A');
  await until(`${idle} && ${hasOriginal}`, 'Project A not selected');
  assert.deepEqual(await ui(draft), original);
  await shot('restored-A');

  await until("!document.documentElement.classList.contains('layout-motion')", 'Workspace layout did not settle');
  await ui("if(document.body.classList.contains('preview-collapsed')) document.querySelector('#btnPreviewToggle').click()");
  await until("!document.body.classList.contains('preview-collapsed') && !document.querySelector('#center').inert && document.querySelector('#btnBrowser').checkVisibility()", 'Preview not visible');
  for (const [button,target,layer] of [['#btnBrowser','#previewAddress','#previewAddressForm'], ['#chatWorkspace','#chatWorkspace','#chatSessionMenu']]) {
    await ui(`window.__haloDispatch({type:'agent_start'});document.querySelector('#toasts').replaceChildren();document.querySelector('${button}').click()`);
    await until(`!document.querySelector('${layer}').hidden`, 'Layer did not open ' + layer);
    await escape(target);
    assert.ok(await ui(`document.querySelector('${layer}').hidden`));
    const aborted = "document.querySelector('#toasts').textContent.includes('已请求中止')";
    assert.equal(await ui(aborted), false, 'Closing a layer must not abort the active task');
    await escape('#input');
    assert.equal(await ui(aborted), true, 'Standalone Escape must still abort');
    await ui("window.__haloDispatch({type:'agent_end',messages:[],willRetry:false});window.__haloDispatch({type:'agent_settled'})");
  }
  await app.send('Emulation.clearDeviceMetricsOverride');
  const metrics = await ui(`(()=>{
    const inner = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
    function bench(n) {
      const el = document.createElement('div');
      const insert = el.insertAdjacentHTML.bind(el);
      let chars=0, resets=0, text='', first;
      Object.defineProperty(el,'innerHTML',{set(s){ chars+=s.length;resets++;inner.set.call(this,s) },get(){return inner.get.call(this)}});
      el.insertAdjacentHTML = (where,s) => {chars+=s.length;insert(where,s)};
      const start=performance.now();
      for(let i=0;i<n;i++){
        text+='x'.repeat(48)+'\\n\\n';
        window.streamRender(el,text);
        first ||= el.firstElementChild;
      }
      const ms=performance.now()-start;
      return {n,chars,resets,ms:+ms.toFixed(2),stable:first===el.firstElementChild,same:el.innerHTML===window.rich(text)};
    }
    bench(50);return [100,200,400,400,200,100,100,200,400].map(bench);
  })()`);
  for (const m of metrics) {
    assert.ok(m.same && m.stable && m.resets === 1 && m.chars === 55*m.n, JSON.stringify(m));
  }
  await ui("document.querySelector('#toasts').replaceChildren();document.querySelector('#btnSettings').click()");
  await until("document.querySelector('#settingsModal').checkVisibility()", 'Settings did not open');
  assert.equal(await ui("document.querySelectorAll('#settingsModal .set-nav[data-pane=terminal], #setPane-terminal').length"), 0,
    'Terminal history should stay out of settings');
  for (const pane of ['proxy', 'appearance']) {
    await ui(`document.querySelector('#settingsModal .set-nav[data-pane=${pane}]').click()`);
    await until(`document.querySelector('#settingsModal .set-nav.active')?.dataset.pane === '${pane}' &&
      document.querySelector('#setPane-${pane}.active')?.checkVisibility()`, 'Settings navigation failed: ' + pane);
  }
  await until("document.querySelector('#settingsModal').getAnimations({subtree:true}).every(x=>x.effect.getTiming().iterations===Infinity || x.playState!=='running')", 'Settings did not settle');
  await shot('settings-navigation');
  // Use the real SDK and a non-empty conversation. Toggling and reloading a
  // skill must change discovery without replacing the message list or draft.
  const click = selector => ui(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const type = (selector, text) => ui(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    input.value = ${JSON.stringify(text)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const session = () => ui("window.halo.getState().then(r=>r.data.sessionId)");
  const retainedSession = await session();
  const savedDraft = await ui(draft);
  const history = await ui("document.querySelector('#messages').textContent");
  assert.ok(history.includes('项目 A 的历史'));
  await click('#pkgTabs [data-t=builtin]');
  await click('.set-nav[data-pane=pkgs]');
  const toggle = '[data-builtin-name="halo-project-debug"]';
  const debug = "document.querySelector('[data-builtin-name=halo-project-debug]')";
  await until(debug + "?.getAttribute('aria-checked')==='true'",'Missing debug skill');
  await type('#pkgSearchInput','开发与验证');
  await until("document.querySelectorAll('#pkgBuiltin .pkg-row').length===3",'Missing developer skills');
  await click('details[data-skill=halo-project-debug] summary');
  const expanded = "document.querySelector('details[data-skill=halo-project-debug]')?.open";
  assert.ok(await ui(expanded));
  await shot('builtin-development');
  const pending = "!document.querySelector('#pkgPendingBar').hidden";
  const hasSkill = "window.halo.listResources().then(r=>r.data.skills.some(s=>s.name==='halo-project-debug'))";
  for (const enable of [false, true]) {
    await click(toggle);
    await until(`${debug}?.getAttribute('aria-checked')==='${enable}' && !${debug}.disabled && ${pending}`, 'Pending skill toggle missing');
    assert.ok(await ui(expanded),'Toggling should preserve the open example');
    assert.equal(await ui(hasSkill), !enable, 'Active session should keep its previous skill set until reload');
    await click('#pkgApply');
    await until("document.querySelector('#pkgPendingBar').hidden",'Reload did not finish');
    assert.equal(await ui(hasSkill), enable);
    assert.equal(await session(),retainedSession);
    assert.equal(await ui("document.querySelector('#messages').textContent"),history);
    assert.deepEqual(await ui(draft), savedDraft);
  }
  await click('#settingsModal [data-close]');
  await until("document.querySelector('#settingsModal').hidden",'Unable to close settings');
  await ui("document.querySelector('#input').focus()");
  await type('#input','/排错');
  await until("document.querySelector('#mentionOptions .mention-option b')?.textContent==='/skill:halo-project-debug'",'Chinese skill discovery failed');
  await click('#mentionOptions .mention-option');
  assert.equal(await ui("document.querySelector('#input').value"), '/skill:halo-project-debug ');
  assert.equal(await session(),retainedSession);
  console.log('PASS real skill changes, retained history/draft, examples and Chinese command discovery');
  const bottom = "(()=>{const m=document.querySelector('#messages');return m.scrollHeight-m.clientHeight-m.scrollTop<=2})()";
  const jump = "document.querySelector('#chatJump')";
  async function clickJump(name) {
    const point = await ui(`(()=>{const r=${jump}.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    const clip = { x: point.x-145, y: point.y-53, width: 290, height: 104, scale: 1 };
    const snap = await app.send('Page.captureScreenshot', { format: 'png', clip });
    fs.writeFileSync(path.join(fixture, name + '.png'), Buffer.from(snap.result.data, 'base64'));
    for (const type of ['mousePressed','mouseReleased']) {
      await app.send('Input.dispatchMouseEvent', { type, ...point, button:'left', clickCount:1 });
    }
  }
  const stream = (line, count) => ui(`window.__haloDispatch({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:${JSON.stringify((line+'\n\n').repeat(count))}}})`);
  const readEarlier = async () => {
    await ui("document.querySelector('#messages').scrollBy({top:-80,behavior:'instant'})");
    await until(`!(${bottom}) && ${jump}.checkVisibility()`, 'Return control missing');
    return ui("document.querySelector('#messages').scrollTop");
  };
  await ui("window.__haloDispatch({type:'agent_start'});window.__haloDispatch({type:'message_start',message:{role:'assistant'}})");
  await stream('正在整理项目中的文件和对话记录。', 45);
  const pinned = `${bottom} && ${jump}.hidden && !${jump}.checkVisibility()`;
  await until(`document.querySelector('#messages').scrollTop>500 && ${pinned}`, 'Streaming should follow with the button hidden');
  await readEarlier();
  assert.ok(await ui(`${jump}.textContent.includes('正在输出')`));
  await ui("document.querySelector('#messages').scrollTo({top:document.querySelector('#messages').scrollHeight,behavior:'instant'})");
  await until(pinned, 'Scrolling back to the bottom should hide the streaming button');
  const reading = await readEarlier();
  await stream('新增内容', 8);
  await until("document.querySelector('#messages').textContent.includes('新增内容')", 'Missing delta');
  assert.equal(await ui("document.querySelector('#messages').scrollTop"), reading);
  await clickJump('streaming-jump');
  await until(pinned, 'Streaming jump failed');
  await stream('继续输出', 10);
  await until(`document.querySelector('#messages').textContent.includes('继续输出') && ${pinned}`, 'Jump did not resume following');
  await readEarlier();
  await ui("window.__haloDispatch({type:'agent_end',messages:[],willRetry:false});window.__haloDispatch({type:'agent_settled'})");
  await until(`${jump}.checkVisibility() && ${jump}.textContent.includes('回到底部')`, 'Idle return control missing');
  await ui("document.documentElement.dataset.theme='dark'");
  await clickJump('idle-jump');
  await until(`${bottom} && ${jump}.hidden`, 'Idle jump did not hide at the bottom');
  console.log('PASS streaming indicator, manual reading position, resume follow and idle jump');
  console.log(JSON.stringify({fixture,metrics}));
  await app.close();
  console.log('PASS model setup entry, failed switch, cross-project draft isolation and recovery, history paging/search/rename, Escape ownership and incremental Markdown');
} catch (error) {
  console.error('Fixture:',fixture);
  if (app.connected()) await shot('failure').catch(()=>{});
  await app.stop();
  throw error;
}
