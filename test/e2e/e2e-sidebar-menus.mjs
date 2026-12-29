import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchElectronApp, waitUntil } from '../helpers/electron-app.mjs';

// Exercise real menus in the three scrolling lists without personal projects or credentials.
const fixture = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'halo-sidebar-menus-')));
const folder = name => { const dir = path.join(fixture, name); fs.mkdirSync(dir); return dir; };
const profile = folder('profile'), agent = folder('agent');
const rows = Array.from({ length: 16 }, (_, i) => i + 1);
const projects = rows.map(i => ({ cwd: folder('project-' + i), name: '设计项目 ' + i }));
const githubRepositories = Object.fromEntries(rows.map(i => {
  const fullName = 'demo/site-' + i;
  const displayName = ['产品官网与运营后台的长名称示例', 'WebPi', '站点文档', '新产品', '项目后台', '多语言文档站', '数据服务', '运营门户'][i - 1] || '官网仓库 ' + i;
  return ['demo:' + fullName, { fullName, account: 'demo', displayName, localPath: folder('site-' + i) }];
}));
const servers = rows.map(i => ({ id: String(i), name: '本地测试 ' + i, host: '127.0.0.1', port: 1, username: 'demo', auth: 'password' }));
fs.writeFileSync(path.join(profile, 'halo-settings.json'), JSON.stringify({ cwd: projects[0].cwd, projects, servers,
  githubRepositories, splashed: true, globalProxy: { mode: 'direct' } }));
const folders = ['assets', 'config', 'docs', 'examples', 'lib', 'public', 'scripts', 'src', 'styles', 'test'];
for (const name of folders) fs.mkdirSync(path.join(projects[0].cwd, name));
const system = process.env.SystemRoot || 'C:/Windows';
const env = { SystemRoot: system, WINDIR: system, ComSpec: path.join(system, 'System32/cmd.exe'),
  PATH: [path.dirname(process.execPath), path.join(system, 'System32')].join(path.delimiter),
  USERPROFILE: fixture, HOME: fixture, APPDATA: folder('roaming'), LOCALAPPDATA: folder('local'),
  TEMP: fixture, TMP: fixture, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1', GH_CONFIG_DIR: folder('gh'),
  GIT_CONFIG_GLOBAL: path.join(fixture, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');
const app = await launchElectronApp({ fixture, profile, env });
const { send, evaluate } = app;
const screenshot = async (name, clip) => {
  const shot = await send('Page.captureScreenshot', { format: 'png', clip });
  fs.writeFileSync(path.join(fixture, name + '.png'), Buffer.from(shot.result.data, 'base64'));
};
const settle = () => evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
const mouse = async (selector, wheel = 0) => {
  const { x, y } = await evaluate(`(()=>{const r=document.querySelector('${selector}').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  if (wheel) return send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: wheel });
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
};
const key = async (key, code, modifiers = 0) => {
  for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code, modifiers,
    ...(key === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}) });
};
const opened = '.server-group-menu[open]';
const closed = async () => {
  await settle();
  assert.equal(await evaluate(`!!document.querySelector('${opened},.server-group-menu :popover-open')`), false);
};
async function openAndDismiss(action, modal) {
  await mouse(opened + ' ' + action);
  await waitUntil(() => evaluate(`document.querySelector('${modal}').classList.contains('show')`), 'menu command opens ' + modal);
  await closed();
  await key('Escape', 27);
  await waitUntil(() => evaluate(`document.querySelector('${modal}').hidden`), 'dismiss ' + modal);
}
async function viewport(width, height) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await settle();
  if (await evaluate('document.querySelector("#sidebar").inert')) await mouse('#btnChatSidebar');
  await waitUntil(() => evaluate('!document.querySelector("#sidebar").inert'), 'sidebar visible');
}
async function selectTab(tab) {
  const list = { git: '#gitRepositoryList', skills: '[data-pane=skills]', chat: '[data-pane=chat]' }[tab];
  const group = { git: '#gitRepositoryList', skills: '#serverList', chat: '#projList' }[tab];
  if (!await evaluate(`document.querySelector('[data-tab=${tab}]').classList.contains('active')`)) await mouse('[data-tab=' + tab + ']');
  await waitUntil(() => evaluate(`document.querySelectorAll('${group} summary').length===${rows.length} && !document.querySelector('.side-section.active').getAnimations().length`), 'list loaded');
  return { list, group };
}
async function checkScrollbar(tab, fileWidth) {
  const { list, group } = await selectTab(tab);
  const samples = await evaluate(`(async()=>{
    const scroller=document.querySelector('${list}'), rows=document.querySelector('${group}');
    const frames=[];
    function measure(){
      const rect=s=>rows.querySelector(s).getBoundingClientRect();
      frames.push({overflow:scroller.scrollHeight>scroller.clientHeight,
        edge:scroller.getBoundingClientRect().right, fileEdge:document.querySelector('.side-files').getBoundingClientRect().right,
        row:rect('.server-group-head').width, more:rect('summary').x, create:rect('.server-group-new').x,
        horizontal:scroller.scrollWidth-scroller.clientWidth});
    }
    measure();
    for(let i=0;i<2;i++){
      rows.querySelectorAll('.conversation-fold').forEach(button=>button.click());
      do {
        await new Promise(requestAnimationFrame);
        measure();
      } while(rows.getAnimations({subtree:true}).some(a=>a.effect.target.matches('.server-conversations')&&a.playState==='running'));
      await new Promise(requestAnimationFrame);
      measure();
    }
    return frames;
  })()`);
  const compact = samples.find(frame => !frame.overflow);
  console.log('Scrollbar', tab, samples.length, 'frames', samples[0], compact);
  assert.ok(samples[0].overflow && compact && samples.at(-1).overflow, 'Folding must hide and restore the scrollbar');
  assert.equal(compact.row, fileWidth, 'The upper and lower lists should use the same available width');
  assert.ok(samples.every(frame => frame.row === compact.row && frame.more === compact.more && frame.create === compact.create),
    tab + ' row width and action positions must stay fixed throughout folding');
  assert.ok(samples.every(frame => frame.horizontal <= 1 && Math.abs(frame.edge - frame.fileEdge) <= 1), 'Scrollbars align without horizontal overflow');
}
// Vary counts on real sidebar controls without creating thousands of changed files.
async function checkInlineStatus(name) {
  await selectTab('git');
  const foldAll = () => evaluate("document.querySelectorAll('#gitRepositoryList .conversation-fold').forEach(b=>b.click())");
  await foldAll();
  await waitUntil(() => evaluate("!document.querySelector('#gitRepositoryList .project-conversations:not([hidden])')"), 'Repositories folded');
  const metrics = await evaluate(`(async()=>{
    const {renderGitStatusBadges}=await import(new URL('js/git-repositories.mjs',location.href));
    const {mountRunningIndicator}=await import(new URL('js/conversation/conversation-list.mjs',location.href));
    const list=document.querySelector('#gitRepositoryList');
    list.scrollTop=0;
    const cases=[{filesCount:10},{filesCount:99},{ahead:1},{behind:3},{conflicts:2},
      {ahead:2,behind:4},{filesCount:12345,behind:1234},{conflicts:11,behind:2},{}];
    const groups=[...list.querySelectorAll('.project-group')];
    const result=cases.map((summary,i)=>{
      const g=groups[i], head=g.querySelector('.project-group-head'), toggle=g.querySelector('.project-toggle');
      const button=g.querySelector('.git-local-badges'), label=toggle.querySelector('span');
      const rect=el=>el.getBoundingClientRect(), actions=()=>[rect(head).height,rect(g.querySelector('summary')).x,rect(g.querySelector('.project-new')).x];
      const before=actions();
      if((i===1||i===6) && !toggle.querySelector('.folder-running')) mountRunningIndicator(toggle,Array(i===1?1:12).fill({running:true}));
      renderGitStatusBadges(button,{hasRepository:true,...summary});
      const h=rect(head), b=rect(button);
      return {text:button.textContent,hidden:button.hidden,full:button.getAttribute('aria-label'),width:rect(label).width,
        same:JSON.stringify(before)===JSON.stringify(actions()),
        inline:button.hidden || (b.top>=h.top && b.bottom<=h.bottom && b.left>=rect(toggle).right &&
          b.right<=rect(g.querySelector('summary')).left && button.scrollWidth<=button.clientWidth+1),
        running:!!toggle.querySelector('.folder-running')?.checkVisibility()};
    });
    return {rows:result,overflow:list.scrollWidth-list.clientWidth};
  })()`);
  await screenshot(name, { x: 0, y: 44, width: 248, height: name === 'inline' ? 442 : 346, scale: 1 });
  await foldAll();
  await waitUntil(() => evaluate("!document.querySelector('#gitRepositoryList .project-conversations').getAnimations().length"), 'Repositories expanded');
  console.log(name, metrics.rows.map(r=>[r.text,r.width]));
  assert.ok(metrics.overflow<=1 && metrics.rows.every(r=>r.same && r.inline && r.width>=32));
  assert.deepEqual(metrics.rows.slice(0,5).map(r=>r.text), ['待提交 10','待提交 99','待推送 1','待更新 3','冲突 2']);
  assert.ok(metrics.rows[1].running && metrics.rows[6].running && metrics.rows[8].hidden);
  assert.match(metrics.rows[6].full,/待提交 12345 .*待更新 1234 /);
}
async function check(tab, edge, name) {
  const { list, group } = await selectTab(tab);
  const trigger = group + ' > .server-group:' + edge + '-child summary';
  await evaluate(`document.querySelector('${list}').scrollTop=${edge === 'last' ? '1e6' : '0'}`);
  // The final row also has a conversation list below its summary. At the
  // minimum splitter height, scrolling to the very end can hide the trigger.
  await evaluate(`document.querySelector('${trigger}').scrollIntoView({ block:'nearest' })`);
  await settle();
  assert.ok(await evaluate(`(()=>{const el=document.querySelector('${trigger}'),r=el.getBoundingClientRect();
    return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el})()`), 'Menu trigger visible before clicking');
  const metrics = () => evaluate(`(()=>{const e=document.querySelector('${list}');return [e.scrollTop,e.scrollHeight,e.clientHeight]})()`);
  const before = await metrics();
  assert.ok(before[1] > before[2]);
  await mouse(trigger);
  await settle();
  const result = await evaluate(`(()=>{
    const menu=document.querySelector('${opened}'),panel=menu?.querySelector('div');
    if (!panel) return null;
    const r=panel.getBoundingClientRect(),s=menu.querySelector('summary').getBoundingClientRect();
    const items=[...panel.querySelectorAll('button')];
    const upper=document.querySelector('${list}'), lower=document.querySelector('#wsTree:not([hidden]), #serverPorts:not([hidden])');
    return {top:r.top,bottom:r.bottom,offset:r.right-s.right,up:r.bottom<=s.top,down:r.top>=s.bottom,
      widths:[upper.querySelector('.server-group-head'),lower.firstElementChild].map(el=>el.getBoundingClientRect().width),
      horizontal:Math.max(...[upper,upper.closest('.side-section'),lower].map(el=>el.scrollWidth-el.clientWidth)),
      hits:items.map(b=>{const t=b.getBoundingClientRect();return b.contains(document.elementFromPoint(t.x+t.width/2,t.y+t.height/2))}),
      divider:document.querySelector('#sideHeightHandle').getBoundingClientRect().top,viewport:innerHeight};
  })()`);
  console.log(name, result);
  await screenshot(name);
  assert.ok(result && result.hits.length === (tab === 'git' ? 5 : 3) && result.hits.every(Boolean), 'Every command must receive real clicks');
  assert.ok(result.horizontal <= 1 && result.widths[0] === result.widths[1], 'Both lists stay aligned without horizontal overflow');
  assert.ok(Math.abs(result.offset) <= 1 && result.top >= 0 && result.bottom <= result.viewport);
  if (name !== 'minimum') assert.ok((edge === 'last' ? result.up : result.down) && result.bottom < result.divider);
  assert.deepEqual(await metrics(), before, 'Opening a menu must not shift or extend the list');
}
console.log('Sidebar test screenshots:', fixture);
try {
  await send('Page.bringToFront');
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  // Fit all 16 folded groups in the upper 70%, while the 10 file rows
  // below still need to scroll at the divider's lower stop.
  await viewport(1920, 1200);
  await waitUntil(() => evaluate(`document.querySelectorAll("#wsTree .trow").length===${folders.length}`), 'file tree ready');
  const fileRow = () => evaluate(`(()=>{const tree=document.querySelector('#wsTree');return {
    overflow:tree.scrollHeight>tree.clientHeight,width:tree.querySelector('.trow').getBoundingClientRect().width
  }})()`);
  const wideFiles = await fileRow();
  await evaluate('document.querySelector("#sideHeightHandle").focus()');
  await key('End', 35);
  await settle();
  const shortFiles = await fileRow();
  await screenshot('files-minimum', { x:0, y:0, width:248, height:1200, scale:1 });
  console.log('File tree before and after splitter resize', wideFiles, shortFiles);
  assert.ok(!wideFiles.overflow && shortFiles.overflow && wideFiles.width === shortFiles.width, 'File rows stay fixed when the tree starts scrolling');
  for (const tab of ['git', 'chat', 'skills']) await checkScrollbar(tab, wideFiles.width);
  await checkInlineStatus('inline');
  await evaluate('document.querySelector("#sideHeightHandle").dispatchEvent(new MouseEvent("dblclick"))');
  await viewport(1366, 768);
  await selectTab('git');
  await screenshot('scrollbars');
  await check('git', 'last', 'repository');
  await mouse(opened + ' .git-repository-remove');
  await waitUntil(() => evaluate('document.querySelector("#gitRepositoryDialog").open && !!document.querySelector("#gitRemoveCancel")'), 'bottom action reachable');
  await mouse('#gitRemoveCancel');
  await waitUntil(() => evaluate('!document.querySelector("#gitRepositoryDialog").open'), 'cancel closes dialog');
  await closed();
  // An update can finish in the background while a sidebar menu has focus.
  await mouse('#gitRepositoryList > .server-group:last-child summary');
  await settle();
  assert.ok(await evaluate('!!document.querySelector("#gitRepositoryList details[open] > :popover-open")'));
  await evaluate('document.querySelector("#appUpdateDialog").showModal()');
  await closed();
  assert.ok(await evaluate('document.querySelector("#appUpdateDialog").open'));
  await key('Escape', 27);
  await settle();
  assert.equal(await evaluate('document.querySelector("#appUpdateDialog").open'), false, 'First Escape must dismiss the foreground update dialog');
  await closed();
  await check('git', 'first', 'top');
  await mouse('#gitRepositoryList .server-group:first-child .project-toggle', 240);
  await waitUntil(() => evaluate('document.querySelector("#gitRepositoryList").scrollTop>0'), 'wheel scrolls list');
  await closed();
  await check('chat', 'last', 'project');
  await key('Escape', 27);
  await closed();
  assert.equal(await evaluate('document.activeElement.matches("#projList summary")'), true);
  await key('Enter', 13);
  await settle();
  assert.ok(await evaluate('!!document.querySelector("#projList details[open] > :popover-open")'), 'Enter opens anchored menu');
  await key('Tab', 9);
  assert.equal(await evaluate('document.activeElement.matches("#projList .project-rename")'), true);
  await key('Tab', 9, 8);
  await key('Tab', 9, 8);
  await closed();
  await mouse('#projList > .server-group:last-child summary');
  await settle();
  await openAndDismiss('.project-rename', '#projectRenameModal');
  await check('skills', 'last', 'server');
  await mouse('#sideFilesTitle');
  await closed();
  await mouse('#serverList > .server-group:last-child summary');
  await settle();
  await openAndDismiss('.server-group-edit', '#serverModal');
  await viewport(520, 720);
  await evaluate('document.documentElement.dataset.theme="dark"');
  await checkInlineStatus('inline-drawer');
  await check('git', 'last', 'drawer');
  await key('Escape', 27);
  await closed();
  assert.equal(await evaluate('document.body.classList.contains("sb-drawer-open")'), true);
  await viewport(760, 600);
  await evaluate('document.querySelector("#sideHeightHandle").focus()');
  await key('Home', 36);
  await settle();
  await screenshot('groups-minimum', { x:0, y:0, width:248, height:600, scale:1 });
  await check('git', 'last', 'minimum');
  await mouse(opened + ' .git-repository-remove');
  await waitUntil(() => evaluate('document.querySelector("#gitRepositoryDialog").open'), 'minimal pane bottom action');
  await key('Escape', 27);
  await app.close();
  console.log('PASS desktop, drawer, short pane, all sidebar menus, scroll, Escape, outside click and removal cancellation');
} catch (error) {
  await screenshot('failure').catch(() => {});
  await app.stop();
  throw error;
}
