import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { isolatePi } from './helpers/isolated-pi.mjs';
import { checkedRequests, checkedReplies, checkIpcRequest, checkIpcReply, repairProgress } from '../src/shared/ipc-contracts.mjs';

const calls = new Map();
assert.deepEqual(repairProgress({type:'tool_execution_start',toolName:'test',args:{secret:'private'}}),
  {type:'tool_execution_start',toolName:'test'});
assert.equal(repairProgress({type:'tool_execution_end',output:'private'}), null);
assert.deepEqual(repairProgress({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:'ready',partial:'private'}}),
  {type:'message_update',assistantMessageEvent:{type:'text_delta',delta:'ready'}});
let api;
const electron = {
  contextBridge: { exposeInMainWorld(name, value) { assert.equal(name,'halo'); api = value; } },
  webUtils: { getPathForFile(file) { return file.path; } },
  ipcRenderer: { invoke(channel, ...args) {
    checkIpcRequest(channel, args);
    calls.set(channel,args);
  } },
};
vm.runInNewContext(fs.readFileSync('src/preload/preload.cjs','utf8'), {
  require(module) { assert.equal(module,'electron'); return electron; }
});
const id='session-1', project='C:/项目', file=project+'/草稿.md';
const image={ type:'image', data:'AA==', mimeType:'image/png' };
const queued={ sessionId:id, index:0, queue:['follow-up'], revision:0 };
const saved={ path:file, content:'', revision:'f'.repeat(64) };
const state={ ready:true, sessionId:id, cwd:project };
const history={ enabled:false, blocked:false };
const valid = {
  installAppUpdate:['1.0.35'], skipAppUpdate:['1.0.35'],
  prompt:['', {images:[image],preview:null}, id], steer:['instruction',undefined,id], followUp:['next',{names:['A'],images:[image]},id],
  abort:[id], compact:[undefined,id], promoteQueued:[queued], removeQueued:[{...queued,kind:'followUp',revision:0,edit:false}],
  getState:[], snapshotView:[true], historyPage:[id,12], historyImages:[id,12], listSessions:[], openSession:[file], newSession:[], deleteSession:[file], renameSession:[file,'Name'],
  historyIndex:[id,12], historyImage:[id,{ message:0, part:1 }],
  projectSwitch:[project], projectAdd:[project], projectRemove:[project], projectRename:[project,'My project'], projectReorder:[[project]],
  readTree:[], readFile:[file], readEditableFile:[file], saveEditableFile:[saved], createEntry:[{parent:null,name:'A',kind:'file'}],
  deleteEntry:[file], importFiles:[[{path:file}],project], copyFile:[file], copyImage:[file], openPath:[file],
  openExternal:['https://example.org/'], setModel:['fixture','test'], authLogout:['fixture'], authAccountCapture:['fixture'],
  authAccountSwitch:['fixture',id], authAccountRename:['fixture',id,'Guest'], authAccountRemove:['fixture',id],
  authAccountQuotas:['fixture'], serverDisconnect:[id], serverRemove:[id], serverReorder:[[id]],
  ptyStart:[{id,cols:80,rows:24}], ptyList:[], ptyView:[{project,open:true,tiled:false,activeId:null}], ptyCommand:[{id,command:'echo hello'}],
  ptyWrite:[{id,data:'text'}], ptyResize:[{id,cols:80,rows:24}], ptyAck:[{id,size:42}], ptyKill:[id],
  ptyHistoryStatus:[], ptyHistoryClear:[true], ptyHistoryRecording:[false],
};
for (const [method,args] of Object.entries(valid)) api[method](...args);
assert.deepEqual([...calls.keys()].sort(), [...checkedRequests].sort());
for (const [channel,args] of calls) {
  assert.throws(() => checkIpcRequest(channel, [...args, false]), /请求参数无效/);
  for (let i=0;i<args.length;i++) {
    const broken = [...args];
    broken[i] = 42;
    assert.throws(() => checkIpcRequest(channel, broken), /请求参数无效/, channel);
  }
}
assert.throws(() => api.ptyHistoryClear('true'), /请求参数/);
assert.throws(() => api.historyIndex(' ', 0), /请求参数/);
for (const before of [-1, 1.5, NaN, undefined, '1']) assert.throws(() => api.historyIndex(id, before), /请求参数/);
assert.throws(() => api.historyImage(id,{message:-1,part:0}), /请求参数/);
assert.throws(() => api.historyImage(id,{message:0,part:0,inline:-1}), /请求参数/);
const readRef = {message:0,part:2,toolCallId:'photo'};
api.historyImage(id,readRef);
assert.equal(calls.get('halo:history-image')[0].ref.toolCallId,'photo');
for (const toolCallId of [42,'',' ','a\0b',null]) assert.throws(() => api.historyImage(id,{...readRef,toolCallId}), /请求参数/);
assert.throws(() => api.historyImage(id,{...readRef,inline:0}), /请求参数/);
assert.throws(() => api.ptyResize({id,cols:Infinity,rows:24}), /请求参数/);
assert.throws(() => api.prompt('next',{images:[{...image,data:42}]},id), /请求参数/);
assert.throws(() => api.saveEditableFile({...saved,revision:''}), /请求参数/);
assert.throws(() => api.projectReorder([project,null]), /请求参数/);
assert.throws(() => api.authAccountRename('secret-account',null,'name'), error => !error.message.includes('secret-account'));
const replies = {
  'halo:read-editable-file':saved, 'halo:read-tree':{root:project,tree:[],total:0}, 'halo:get-state':state,
  'halo:snapshot-view':{state,messages:[]}, 'halo:list-sessions':[{name:'Example',file,running:false}],
  'halo:history-page':{before:0,messages:[],turnTimings:{}},
  'halo:history-index':[{offset:1,question:'Example',answer:''},{offset:2,question:'Timestamped',answer:'',timestamp:123}],
  'halo:history-images':[],
  'halo:history-image':'data:image/png;base64,AAA',
  'halo:pty-history-status':history, 'halo:pty-list':{terminals:[],history},
};
assert.deepEqual(Object.keys(replies).sort(), [...checkedReplies].sort());
for (const bad of [{offset:-1}, {question:null}, {answer:{}}, {timestamp:'123'}]) {
  assert.throws(() => checkIpcReply('halo:history-index', [{...replies['halo:history-index'][0], ...bad}]), /返回数据/);
}
for (const [channel,data] of Object.entries(replies)) {
  checkIpcReply(channel,data);
  assert.throws(() => checkIpcReply(channel,{}), /返回数据/);
}
const fixture = isolatePi('halo-late-submission-');
try {
  const {PiBridge,HaloStore}=await import('../src/main/pi-bridge.mjs');
  const bridge=new PiBridge(new HaloStore(path.join(fixture.dir,'settings.json')));
  try {
    await bridge.start(fixture.dir);
    const original = bridge.session.sessionId;
    assert.deepEqual(bridge.historyIndex(original, 0), []);
    assert.throws(() => bridge.historyIndex(original, 1), /历史记录已变化/);
    const photo = {role:'toolResult',toolName:'read',toolCallId:'photo',isError:false,
      content:[{type:'omitted'}, {type:'text',text:'Read image file [image/png]'}, {...image,data:'AAA'.repeat(100000)}]};
    bridge.session.messages.push(photo);
    const page = bridge.historyPage(original);
    assert.deepEqual(page.messages[0].content, [photo.content[1], {type:'image',part:2,mimeType:'image/png'}]);
    assert.ok(JSON.stringify(page).length<1000, 'History pages should only carry references for read snapshots');
    assert.equal(bridge.historyImage(original, readRef), 'data:image/png;base64,' + photo.content[2].data);
    assert.throws(() => bridge.historyImage('other-session', readRef), /会话已切换/);
    assert.throws(() => bridge.historyImage(original, {...readRef,part:1}), /图片已不可用/);
    bridge.session.messages.pop();
    let release;
    bridge.startingPromise = new Promise(resolve => {release=resolve;});
    const pending = bridge.prompt('must never reach the new session', {}, original);
    bridge.session.sessionId='switched-session';
    assert.throws(() => bridge.historyIndex(original, 0), /会话已切换/);
    release();
    await assert.rejects(pending,/会话已切换/);
    bridge.startingPromise=null;
    for (const action of ['followUp','steer']) await assert.rejects(bridge[action]('stale', {}, original),/会话已切换/);
    assert.equal(bridge.session.messages.length,0);
  } finally { await bridge.dispose(); }
} finally { fixture.cleanup(); }
console.log('PASS', checkedRequests.length, 'preload requests,', checkedReplies.length, 'read responses, delayed cross-session submission rejected');
