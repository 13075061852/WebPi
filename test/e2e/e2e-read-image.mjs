// Real Pi read results and saved sessions, no model requests or user profile.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchElectronApp, waitUntil } from '../helpers/electron-app.mjs';

const fixture = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'halo-read-image-')));
const dir = name => { const folder = path.join(fixture, name); fs.mkdirSync(folder); return folder; };
const project = dir('Project'), profile = dir('profile'), agent = dir('agent');
const root = process.env.SystemRoot || 'C:/Windows';
const env = {
  SystemRoot: root, WINDIR: root, ComSpec: path.join(root, 'System32/cmd.exe'),
  PATH: [path.dirname(process.execPath), path.join(root, 'System32'), path.join(root, 'System32/WindowsPowerShell/v1.0')].join(path.delimiter),
  USERPROFILE: fixture, HOME: fixture, APPDATA: dir('roaming'), LOCALAPPDATA: dir('local'), TEMP: fixture, TMP: fixture,
  PI_CODING_AGENT_DIR: agent, PI_OFFLINE:'1', GH_CONFIG_DIR: dir('gh'), GIT_CONFIG_GLOBAL: path.join(fixture, 'gitconfig'),
  GIT_CONFIG_NOSYSTEM:'1', GIT_TERMINAL_PROMPT:'0',
};
fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');
Object.assign(process.env, env);
const { SessionManager, createReadTool } = await import('@earendil-works/pi-coding-agent');
const photo = path.join(fixture, '星环品牌标志-演示文稿封面-透明背景-高清大图.png');
fs.copyFileSync('assets/icon-rounded.png', photo);
const localFile = '@封面　素材 #1.png';
fs.copyFileSync(photo, path.join(project, localFile));
const localRead = await createReadTool(project).execute('local', {path:localFile});
const namedNote = localRead.content.filter(item => item.type === 'text');
assert.equal(namedNote[0].text, 'Read image file ' + localFile + ' [image/png]');
const read = await createReadTool(project).execute('photo', {path:photo});
const image = read.content.find(item => item.type === 'image');
assert.ok(image?.data, 'Pi must return the actual file image');
fs.unlinkSync(photo); // A temporary file outside the workspace is gone before the app opens.

const saved = SessionManager.create(project), other = SessionManager.create(project);
const text = text => ({type:'text', text});
let timestamp = 1735000000000;
const add = (session, role, content, extra = {}) => session.appendMessage({role, content, timestamp:timestamp+=1000, ...extra});
for (let i=1; i<=13; i++) {
  add(saved, 'user', [text('检查第 ' + i + ' 页')]);
  add(saved, 'assistant', [text('已检查。')]);
}
add(saved, 'user', [text('查看封面图片')]);
add(saved, 'assistant', [{type:'toolCall', id:'photo', name:'read', arguments:{path:photo}}]);
add(saved, 'toolResult', read.content, {toolCallId:'photo', toolName:'read', isError:false});
add(saved, 'assistant', [text('已读取星环标志。')]);
add(other, 'user', [text('检查素材')]);
add(other, 'assistant', [text('请指定需要查看的图片。')]);
fs.writeFileSync(path.join(profile, 'halo-settings.json'), JSON.stringify({
  cwd:project, projects:[{cwd:project, lastSession:saved.getSessionFile()}], globalProxy:{mode:'direct'},
}));

const app = await launchElectronApp({fixture, profile, env});
const ui = app.evaluate;
const until = (expr, reason) => waitUntil(() => ui(expr), reason);
const viewport = (width, height) => app.send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor:1, mobile:false});
const shot = async name => {
  const capture = await app.send('Page.captureScreenshot', {format:'png'});
  fs.mkdirSync('test/results', {recursive:true});
  fs.writeFileSync('test/results/read-image-' + name + '.png', Buffer.from(capture.result.data, 'base64'));
};
const card = "document.querySelector('#messages .tool')";
const preview = async (name, control) => {
  await ui(`${card}.querySelector('.tool-line').click()`);
  await until(`${card}.querySelector('.td-read-image img')?.naturalWidth>1 && ${card}.querySelector('.tool-image-thumb')?.naturalWidth>1`, 'Missing ' + name + ' image');
  await ui(`Promise.allSettled(${card}.querySelector('.tool-details').getAnimations().map(a=>a.finished)).then(()=>true)`);
  await ui(`${card}.scrollIntoView({block:'center',behavior:'instant'})`);
  assert.ok(await ui(`(()=>{
    const c=${card}, p=c.querySelector('.td-read-image img'), box=p.getBoundingClientRect();
    return p.checkVisibility() && box.width>60 && box.left>=0 && box.right<=innerWidth &&
      c.querySelector('.tool-out').scrollWidth<=c.querySelector('.tool-out').clientWidth+1 &&
      !c.innerText.includes('Read image file') && p.src===c.querySelector('.tool-image-thumb').src;
  })()`), 'Photo and thumbnail must fit and replace the SDK note');
  await shot(name);
  await ui(`${card}.querySelector('${control}').click()`);
  await until("document.querySelector('.image-viewer img')?.naturalWidth>1", 'Photo did not open');
  assert.equal(await ui("document.querySelector('.image-viewer img').src") === 'data:' + image.mimeType + ';base64,' + image.data, true);
  await ui("document.querySelector('.image-viewer header button').click()");
  await until("!document.querySelector('.image-viewer')", 'Viewer did not close');
};
try {
  await app.send('Page.bringToFront');
  await viewport(1366, 768);
  await until(`document.querySelector('#conversationWaiting').hidden && !!${card} && !!document.querySelector('.history-more')`, 'Saved photo missing');
  const page = await ui('window.halo.snapshotView(true).then(r=>r.data)');
  assert.ok(page.before>0);
  const part = page.messages.find(m=>m.role==='toolResult').content.find(c=>c.type==='image');
  assert.deepEqual(part, {type:'image', part:read.content.indexOf(image), mimeType:image.mimeType});
  assert.equal(await ui(`${card}.closest('.process-group').open || !!${card}.querySelector('img')`), false, 'Folded history loaded a picture');
  await until(`(()=>{const m=document.querySelector('#messages');m.scrollTop=m.scrollHeight;
    const s=${card}.closest('.process-group').querySelector('summary');return s.getBoundingClientRect().bottom<m.getBoundingClientRect().bottom})()`,
    'Latest turn stayed outside the visible messages');
  await ui(`${card}.closest('.process-group').querySelector('summary').click()`);
  await until(`${card}.getBoundingClientRect().height>0`, 'History did not open');
  await ui(`${card}.scrollIntoView({block:'center', behavior:'instant'})`);
  await until(`${card}.querySelector('.tool-image-thumb')?.naturalWidth>1`, 'History thumbnail missing');
  await preview('history', '.td-read-image');
  const pick = `[...document.querySelectorAll('#projList .project-conversation-name')].find(b=>b.dataset.conversationFile===${JSON.stringify(other.getSessionFile())})`;
  await until('!!'+pick, 'Other conversation missing');
  await ui(pick+'.click()');
  await until(`document.querySelector('#conversationWaiting').hidden && document.querySelector('#messages').textContent.includes('检查素材') && !${card}`, 'Photo leaked across sessions');

  await viewport(520, 580);
  const state = await ui('window.halo.getState().then(r=>r.data)');
  const dispatch = event => ui(`window.__haloDispatch(${JSON.stringify(event)})`);
  async function live(content, isError=false, file=photo) {
    await ui(`window.__haloRestoreView({state:${JSON.stringify(state)},messages:[{role:'user',content:[{type:'text',text:'查看这张图片'}]}]})`);
    await dispatch({type:'agent_start'});
    await dispatch({type:'tool_execution_start', toolCallId:'photo', toolName:'read', args:{path:file}});
    await dispatch({type:'tool_execution_end', toolCallId:'photo', result:{content}, isError});
  }
  await live(read.content);
  await preview('narrow', '.td-head button');
  for (const note of [[text('Read image file [image/png]')], namedNote]) {
    await live(note, false, localFile);
    await until(`${card}.querySelector('.tool-image-thumb')?.naturalWidth>1`, 'Text-only note did not find the local project file');
    assert.ok(await ui(`${card}.querySelector('.td-read-image img').naturalWidth>1`));
  }
  for (const value of ['Read image file other.png [image/png]', namedNote[0].text + '\n[Image omitted: conversion failed.]']) {
    await live([text(value)], false, localFile);
    assert.equal(await ui(`${card}.querySelector('.tool-out').textContent`), value);
    assert.equal(await ui(`${card}.classList.contains('has-read-image')`), false);
  }
  await live([text('Read image file [image/png]')]);
  await until(`${card}.querySelector('.tool-out').textContent.includes('无法预览')`, 'Missing original should be explained');
  for (const [value, isError] of [['普通文本内容',false], ['文件读取失败',true]]) {
    await live(isError ? [text(value),image] : [text(value)], isError);
    assert.equal(await ui(`${card}.querySelector('.tool-out').textContent`), value);
    assert.equal(await ui(`!!${card}.querySelector('img')`), false);
  }
  await live([{...image, data:'bm90LWFuLWltYWdl'}]);
  await until(`${card}.querySelector('.tool-out').textContent.includes('无法预览')`, 'Corrupt photo had no fallback');
  assert.equal(await ui(`!!${card}.querySelector('img')`), false);
  await dispatch({type:'agent_settled'});
  await app.close();
  console.log('PASS Pi read, deleted temporary image, paged history, thumbnail, lightbox, session switch, old and named notes, narrow live result and invalid images');
} finally {
  if (app.connected()) await app.stop();
}
