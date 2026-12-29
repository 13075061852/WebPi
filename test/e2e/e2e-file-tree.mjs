// Real Pi sessions with an offline Electron profile. No provider calls or saved identities.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { launchElectronApp, waitUntil } from '../helpers/electron-app.mjs';

const fixture = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'halo-file-tree-')));
const dir = name => { const folder = path.join(fixture, name); fs.mkdirSync(folder); return folder; };
const a = dir('Project-A'), b = dir('Project-B');
const profile = dir('profile'), agent = dir('agent');
const system = process.env.SystemRoot || 'C:/Windows';
const env = { SystemRoot: system, WINDIR: system, ComSpec: path.join(system, 'System32/cmd.exe'),
  PATH: [path.dirname(process.execPath), path.join(system, 'System32'), path.join(system, 'System32/WindowsPowerShell/v1.0')].join(path.delimiter),
  USERPROFILE: fixture, HOME: fixture, APPDATA: dir('roaming'), LOCALAPPDATA: dir('local'),
  TEMP: fixture, TMP: fixture, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1',
  GH_CONFIG_DIR: dir('gh'), GIT_CONFIG_GLOBAL: path.join(fixture, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');
const bulk = dir('Project-A/assets');
dir('Project-A/node_modules');
dir('Project-A/空目录');
for (let i = 0; i < 1301; i++) fs.writeFileSync(path.join(bulk, String(i).padStart(4,'0')+'.txt'), 'data');
const levels = Array.from({length:12}, (_,i) => 'level'+i);
const deep = path.join(a, ...levels);
fs.mkdirSync(deep, {recursive:true});
fs.writeFileSync(path.join(deep, 'deep-leaf.txt'), 'hello');
fs.writeFileSync(path.join(a, 'README.md'), 'read');
fs.writeFileSync(path.join(a, '.hidden'), '');
fs.writeFileSync(path.join(b, 'other.md'), '');
for (let i = 0; i < 207; i++) fs.writeFileSync(path.join(b,'z'+i+'.md'),'');
const source = path.join(fixture, 'imported.txt');
fs.writeFileSync(source,'drag');
fs.writeFileSync(path.join(profile, 'halo-settings.json'), JSON.stringify({
  cwd:a, projects:[{cwd:a},{cwd:b}], globalProxy:{mode:'direct'},
}));
const app = await launchElectronApp({ fixture, profile, env });
const ui = app.evaluate;
const native = process.argv.includes('--native');
function helperPid() {
  assert.ok(Number.isSafeInteger(app.pid));
  return Number(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `(Get-CimInstance Win32_Process -Filter "ParentProcessId=${app.pid} AND Name='halo-workspace.exe'").ProcessId`],
  { windowsHide: true, timeout: 10000, encoding: 'utf8' }).trim());
}
async function search(query) {
  const result = await ui(`window.halo.readTree({query:${JSON.stringify(query)}})`);
  assert.ok(result.ok, result.error);
  return result.data.tree.map(entry => entry.name);
}
const until = (expression, label) => waitUntil(() => ui(expression), label);
const shot = async name => {
  const snap = await app.send('Page.captureScreenshot', {format:'png'});
  fs.writeFileSync(path.join(fixture, name + '.png'), Buffer.from(snap.result.data, 'base64'));
};
const row = name => `[...document.querySelectorAll('#wsTree .fname')].find(n=>n.textContent===${JSON.stringify(name)})?.closest('.trow')`;
const click = async name => {
  await until('!!'+row(name), name);
  await ui(row(name)+'.click()');
};
console.log(fixture);
try {
  await app.send('Page.bringToFront');
  await until('!!'+row('README.md'), 'root');
  const root = await ui('window.halo.readTree()');
  assert.ok(root.ok);
  assert.ok(root.data.tree.every(n => !n.children));
  assert.equal(root.data.total,fs.readdirSync(a).length);
  assert.ok(await ui(`!!${row('.hidden')} && !!${row('node_modules')} && !${row('0000.txt')}`));
  assert.equal(await ui(`window.halo.readTree({dir:${JSON.stringify(b)}}).then(r=>r.ok)`), false);
  await ui("input.value='@deep-leaf'; input.dispatchEvent(new Event('input',{bubbles:true}))");
  await until("document.querySelector('#mentionOptions').textContent.includes('deep-leaf.txt')", 'search');
  await ui("input.value=''; input.dispatchEvent(new Event('input',{bubbles:true}))");
  const firstPid = native && helperPid();
  if (native) assert.ok(firstPid > 0, 'Expected the native workspace process');
  // Warm the index, then modify an unexpanded deep directory from another process.
  const prefix = 'watch-新', added = prefix + '增.txt', renamed = prefix + '名.txt';
  assert.deepEqual(await search(prefix), []);
  const changes = [];
  for (const [action, expectedNames] of [
    [() => fs.writeFileSync(path.join(deep, added), ''), [added]],
    [() => fs.renameSync(path.join(deep, added), path.join(deep, renamed)), [renamed]],
    [() => fs.unlinkSync(path.join(deep, renamed)), []],
  ]) {
    const start = performance.now();
    action();
    await waitUntil(async () => JSON.stringify(await search(prefix)) === JSON.stringify(expectedNames),
      'Stale search after filesystem event');
    changes.push(Math.round(performance.now() - start));
  }
  console.log('External create/rename/delete to updated search results (ms)', changes);
  if (native) assert.equal(helperPid(), firstPid, 'The same engine should survive index invalidation');
  await app.send('Emulation.setDeviceMetricsOverride',{width:1366,height:768,deviceScaleFactor:1,mobile:false});
  await shot('root');
  fs.rmdirSync(path.join(a,'空目录'));
  await click('空目录');
  await until("document.querySelector('#wsTree .tree-more')?.textContent.includes('重试')",'retry message');
  fs.mkdirSync(path.join(a,'空目录'));
  await ui("document.querySelector('#wsTree .tree-more').click()");
  await until("document.querySelector('#wsTree').textContent.includes('空文件夹')",'retry success');
  await click('空目录');
  await click('assets');
  const more = "document.querySelector('#wsTree .tree-more')";
  await until('!!'+more,'first page');
  assert.equal(await ui("document.querySelectorAll('.tree-kids .trow.file').length"),200);
  await ui(more+".scrollIntoView({block:'center'})");
  await new Promise(resolve=>setTimeout(resolve,300));
  await shot('page');
  fs.renameSync(path.join(bulk,'0001.txt'),path.join(bulk,'zzzz.txt'));
  for (const end of [400,600,800,1000,1200,'zzzz']) {
    await ui(more+'.click()');
    await until('!!'+row(String(end).padStart(4,'0')+'.txt'), 'page '+end);
  }
  assert.deepEqual(await ui("[...document.querySelectorAll('.tree-kids .fname')].map(n=>n.textContent)"),fs.readdirSync(bulk).sort());
  await click('1300.txt');
  await until("document.querySelector('#pvName').textContent.includes('1300.txt')",'preview');
  await ui("document.querySelector('.trow.selected').dataset.old='1';document.querySelector('#treeRefresh').click()");
  await until("!document.querySelector('.trow[data-old]')",'manual refresh');
  assert.ok(await ui("document.querySelector('.trow.selected')?.dataset.path.endsWith('1300.txt')"),'selection');
  await click('assets');
  await until('!'+row('1300.txt'),'collapse');
  for (const level of levels) await click(level);
  await until('!!'+row('deep-leaf.txt'),'deep');
  await app.send('Emulation.setDeviceMetricsOverride',{width:520,height:720,deviceScaleFactor:1,mobile:false});
  await ui("document.documentElement.dataset.theme='dark'");
  await until("document.body.classList.contains('sb-auto-collapsed')", 'narrow layout');
  await ui("document.querySelector('#btnChatSidebar').click()");
  await until("document.body.classList.contains('sb-drawer-open')", 'drawer');
  await ui(row('deep-leaf.txt')+".scrollIntoView({block:'center'})");
  await new Promise(resolve=>setTimeout(resolve,400));
  await shot('deep');
  await ui(row('deep-leaf.txt')+".querySelector('.trow-attach').click()");
  await until("!!document.querySelector('#attachRow .attach-chip')",'attachment');
  await click('空目录');
  await until("document.querySelector('#wsTree').textContent.includes('空文件夹')",'empty');
  await ui("document.querySelector('#btnNewFile').click()");
  await until("document.activeElement.matches('.create-input')",'create focus');
  await app.send('Input.insertText',{text:'新文件.txt'});
  await until("document.activeElement.value==='新文件.txt'",'typing');
  await ui("document.activeElement.dataset.old='1';document.querySelector('#treeRefresh').click()");
  await until("document.activeElement.matches('.create-input:not([data-old])') && document.activeElement.value==='新文件.txt'",'preserve draft on refresh');
  for (const type of ['keyDown','keyUp']) await app.send('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await until('!!'+row('新文件.txt'),'created');
  await ui(`{const del=${row('新文件.txt')}.querySelector('.trow-del');del.click();del.click()}`);
  await until('!'+row('新文件.txt'),'deleted');
  assert.equal(fs.existsSync(path.join(a,'空目录','新文件.txt')),false);
  await click('空目录');
  await ui("document.body.insertAdjacentHTML('beforeend','<input type=file hidden id=treeFixture>')");
  const doc = (await app.send('DOM.getDocument')).result.root;
  const picker = (await app.send('DOM.querySelector',{nodeId:doc.nodeId,selector:'#treeFixture'})).result.nodeId;
  await app.send('DOM.setFileInputFiles',{nodeId:picker,files:[source]});
  await ui(`{const t=new DataTransfer(); t.items.add(document.querySelector('#treeFixture').files[0]);
    const folder=${row('空目录')};folder.removeAttribute('title');
    folder.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:t}))}`);
  await until('!!'+row('imported.txt'),'import');
  assert.equal(fs.readFileSync(path.join(a,'空目录','imported.txt'),'utf8'),'drag');
  fs.writeFileSync(path.join(deep,'external.txt'),'watch');
  await until('!!'+row('external.txt'),'watch');
  fs.writeFileSync(path.join(a,'.new-hidden'),'hidden');
  await until('!!'+row('.new-hidden'),'hidden watch');
  // Project B is empty. Folding it in the drawer must leave A's tree and attachment alone.
  const other = `[...document.querySelectorAll('#projList .project-group')].find(g=>g.querySelector('.project-toggle span').textContent==='Project-B')`;
  await ui(`${other}.querySelector('.project-toggle').click()`);
  await until(`${other}.querySelector('.project-conversations').hidden`, 'Empty project did not fold');
  assert.ok(await ui(`!!${row('external.txt')} && !${row('other.md')} && !!document.querySelector('#attachRow .attach-chip')`));
  await ui(`${other}.querySelector('.project-new').click()`);
  await until('!!'+row('other.md'),'switch');
  assert.deepEqual(await search('deep-leaf'), []);
  assert.deepEqual(await search('other.md'), ['other.md']);
  if (native) {
    const nextPid = helperPid();
    assert.ok(nextPid > 0 && nextPid !== firstPid, 'The previous project helper should be closed');
  }
  await until(`${other}.querySelector('.project-toggle').getAttribute('aria-expanded')==='true'`, 'New chat did not expand its project');
  assert.ok(await ui('!'+row('README.md')));
  assert.equal(await ui("document.querySelectorAll('#wsTree .fname').length"),200);
  await ui(more+'.click()');
  await until("document.querySelectorAll('#wsTree .fname').length===208",'root page');
  assert.deepEqual(await ui("[...document.querySelectorAll('#wsTree .fname')].map(n=>n.textContent).sort()"),fs.readdirSync(b).sort());
  await app.close();
  if (native) assert.equal(helperPid(), 0, 'Helper survived app shutdown');
  console.log('PASS lazy tree, paging, search, preview, attachment, CRUD, watcher and project switch');
} catch (error) {
  await shot('failure').catch(()=>{});
  await app.stop();
  throw error;
}
