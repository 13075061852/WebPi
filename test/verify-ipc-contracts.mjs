import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { isolatePi } from './helpers/isolated-pi.mjs';
import { checkedRequests, checkedReplies, checkIpcRequest, checkIpcReply, repairProgress } from '../src/shared/ipc-contracts.mjs';
import { liveDefaults, switchSynthesis } from '../src/shared/live-voices.mjs';

const calls = new Map();
const sent = [];
assert.deepEqual(repairProgress({type:'tool_execution_start',toolName:'test',args:{secret:'private'}}),
  {type:'tool_execution_start',toolName:'test'});
assert.equal(repairProgress({type:'tool_execution_end',output:'private'}), null);
assert.deepEqual(repairProgress({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:'ready',partial:'private'}}),
  {type:'message_update',assistantMessageEvent:{type:'text_delta',delta:'ready'}});
let api;
const electron = {
  contextBridge: { exposeInMainWorld(name, value) { assert.equal(name,'halo'); api = value; } },
  webUtils: { getPathForFile(file) { return file.path; } },
  ipcRenderer: Object.assign(new EventEmitter(), {
    invoke(channel, ...args) {
      checkIpcRequest(channel, args);
      calls.set(channel,args);
      if (channel === 'halo:live-start') return Promise.resolve({ok:true,data:{connected:true}});
    },
    send(...args) { sent.push(structuredClone(args)); },
  }),
};
vm.runInNewContext(fs.readFileSync('src/preload/preload.cjs','utf8'), {
  require(module) { assert.equal(module,'electron'); return electron; }
});
const id='session-1', project='C:/项目', file=project+'/草稿.md';
const image={ type:'image', data:'AA==', mimeType:'image/png' };
const queued={ sessionId:id, index:0, queue:['follow-up'], revision:0 };
const reorder={ ...queued, kind:'followUp', toIndex:1, queue:['first','second'] };
const queueImage={ sessionId:id, kind:'followUp', index:0, revision:1, imageIndex:0 };
const saved={ path:file, content:'', revision:'f'.repeat(64) };
const state={ ready:true, sessionId:id, cwd:project };
const history={ enabled:false, blocked:false };
const callId = 'cb555033-1a9d-4f74-aadf-e10cf144d629';
const liveStart = { callId, sessionId:id };
const liveMenu = {callId,menuId:1};
const liveChoice = {...liveMenu,action:'choose',index:1};
const preferences = structuredClone(liveDefaults);
const providers = {minimax:{hasKey:true,fromEnv:true},doubao:{hasKey:false,fromEnv:false}};
const liveSettings = {workspaceId:'demo',hasKey:true,configured:true,fromEnv:false,preferences,providers};
const valid = {
  installAppUpdate:['1.0.35'], skipAppUpdate:['1.0.35'],
  liveSettings:[], saveLiveSettings:[{workspaceId:'demo',apiKey:'fixture'}], liveStart:[liveStart], liveStop:[callId],
  saveLivePreferences:[preferences], previewLiveVoice:[preferences], cancelLivePreview:[],
  liveChoice:[liveChoice], installSenseVoice:[],
  prompt:['', {images:[image],preview:null}, id], steer:['instruction',undefined,id], followUp:['next',{names:['A'],images:[image]},id],
  abort:[id], compact:[undefined,id], promoteQueued:[queued], removeQueued:[{...queued,kind:'followUp',revision:0,edit:false}],
  queueImage:[queueImage], reorderQueued:[reorder],
  subagentControl:[{sessionId:id,toolCallId:'batch',jobId:'job',action:'stop'}],
  nextPrompt:[{sessionId:id,seq:9}],
  getState:[], snapshotView:[true], historyPage:[id,12], historyImages:[id,12], listSessions:[], openSession:[file], newSession:[], deleteSession:[file], renameSession:[file,'Name'],
  historyIndex:[id,12], historyImage:[id,{ message:0, part:1 }],
  projectSwitch:[project], projectOpenFolder:[project], projectAdd:[project], projectRemove:[project], projectRename:[project,'My project'], projectReorder:[[project]],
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
assert.deepEqual(calls.get('halo:live-start'), [liveStart]);
assert.deepEqual(await api.liveStart(liveStart), {ok:true,data:{connected:true}});
assert.deepEqual(calls.get('halo:live-stop'), [callId]);
assert.deepEqual(calls.get('halo:live-choice'), [liveChoice]);
const openChoice = {callId,action:'open'};
for (const kind of ['voice','language']) {
  api.liveChoice({...openChoice,kind});
  assert.deepEqual(calls.get('halo:live-choice'), [{...openChoice,kind}]);
}
assert.throws(() => api.liveChoice(openChoice), /请求参数无效/);
for (const bad of [{callId:'other'}, {kind:'other'}, {menuId:1}, {menuId:undefined}, {index:1}, {filter:'all'}, {text:'音色'}]) {
  assert.throws(() => api.liveChoice({...openChoice,kind:'voice',...bad}), /请求参数无效/);
}
for (const bad of [{callId:'other'}, {action:'other'}, {text:'第二个'}, {url:'https://example.org'},
  {filter:'male'}, {filter:undefined}, {kind:'voice'}]) {
  assert.throws(() => api.liveChoice({...liveChoice,...bad}), /请求参数无效/);
}
for (const menuId of [0, -1, 1.5, '1', undefined, Number.MAX_SAFE_INTEGER + 1]) {
  assert.throws(() => api.liveChoice({...liveChoice,menuId}), /请求参数无效/);
}
for (const action of ['choose','preview']) {
  api.liveChoice({...liveMenu,action,index:50});
  assert.throws(() => api.liveChoice({...liveMenu,action}), /请求参数无效/);
  for (const index of [-1, 0, 1.5, 51, Infinity, '1', null]) {
    assert.throws(() => api.liveChoice({...liveMenu,action,index}), /请求参数无效/);
  }
}
for (const action of ['pause','play','dismiss']) {
  api.liveChoice({...liveMenu,action});
  assert.throws(() => api.liveChoice({...liveMenu,action,index:1}), /请求参数无效/);
  assert.throws(() => api.liveChoice({...liveMenu,action,filter:'all'}), /请求参数无效/);
}
const filterRequest = {...liveMenu,action:'filter'};
for (const filter of ['female','male','all']) api.liveChoice({...filterRequest,filter});
assert.throws(() => api.liveChoice(filterRequest), /请求参数无效/);
assert.throws(() => api.liveChoice({...filterRequest,filter:'其他'}), /请求参数无效/);
assert.throws(() => api.liveChoice({...filterRequest,filter:'all',index:1}), /请求参数无效/);
for (const bad of [{callId:id}, {sessionId:' '}, {sdp:'obsolete'}]) {
  assert.throws(() => api.liveStart({...liveStart,...bad}), /请求参数无效/);
}
// Simulate a PCM view from a different renderer realm and IPC's structured clone.
const frame = vm.runInNewContext('new Uint8Array(644).subarray(2, 642)');
frame.set([0, 127, 128, 255]);
const bytes = Uint8Array.from(frame);
assert.equal(api.liveAudio(callId, frame), undefined);
assert.equal(api.liveAudio(callId, frame, true), undefined);
assert.equal(api.liveAudio(callId, frame, false), undefined);
for (const invalid of [null, 0, 1, 'false', 'true', {}]) api.liveAudio(callId, frame, invalid);
assert.equal(api.liveInterrupt(callId), undefined);
const captions = [{speaker:'assistant',text:'收到。'}];
assert.equal(api.liveCaptions(callId, captions), undefined);
assert.equal(api.liveCaptions(callId, []), undefined);
frame.fill(0);
assert.deepEqual(sent, [
  ['halo:live-audio',callId,bytes,false],
  ['halo:live-audio',callId,bytes,true],
  ['halo:live-audio',callId,bytes,false],
  ['halo:live-interrupt',callId],
  ['halo:live-captions',callId,captions],
  ['halo:live-captions',callId,[]],
]);
assert.throws(() => api.liveStop('invalid'), /请求参数无效/);
api.saveLiveSettings({workspaceId:'demo'});
api.saveLiveSettings({workspaceId:'',clearKey:true});
for (const bad of [{workspaceId:null}, {apiKey:42}, {clearKey:'true'}, {preferences}, {url:'https://example.org'}]) {
  assert.throws(() => api.saveLiveSettings({workspaceId:'demo',...bad}), /请求参数无效/);
}
for (const provider of ['minimax','doubao']) {
  for (const request of [{provider,apiKey:'fixture'}, {provider,clearKey:true}]) {
    api.saveLiveSettings(request);
    assert.deepEqual(calls.get('halo:live-settings-save'), [request]);
  }
  for (const bad of [{}, {apiKey:42}, {apiKey:' '}, {clearKey:false}, {clearKey:'true'}, {apiKey:'fixture',clearKey:true},
    {apiKey:'fixture',workspaceId:'demo'}, {apiKey:'fixture',preferences}, {clearKey:true,url:'https://example.org'}]) {
    assert.throws(() => api.saveLiveSettings({provider,...bad}), /请求参数无效/);
  }
}
for (const provider of ['bailian','other','constructor',null,undefined]) {
  assert.throws(() => api.saveLiveSettings({provider,apiKey:'fixture'}), /请求参数无效/);
}
assert.deepEqual(calls.get('halo:live-sensevoice-install'), []);
assert.deepEqual(calls.get('halo:live-preferences-save'), [preferences]);
assert.deepEqual(calls.get('halo:live-preview'), [preferences]);
assert.deepEqual(calls.get('halo:live-preview-stop'), []);
for (const network of ['smart','direct','global']) {
  const selection = {...preferences,network};
  api.saveLivePreferences(selection);
  api.previewLiveVoice(selection);
  checkIpcReply('halo:live-preferences-save', selection);
}
for (const tts of ['minimax','doubao']) {
  const selection = switchSynthesis({...preferences,asr:'sensevoice'}, tts);
  api.saveLivePreferences(selection);
  api.previewLiveVoice(selection);
  checkIpcReply('halo:live-settings', {...liveSettings,preferences:selection,senseVoiceReady:true});
}
for (const bad of [
  {text:'自带文本'}, {url:'https://example.org'}, {apiKey:'fixture'}, {rate:NaN}, {volume:-1}, {language:'unknown'},
  {asr:'unknown'}, {tts:'other'}, {voiceSets:{minimax:{apiKey:'fixture'}}},
  {network:'constructor'}, {network:['global']}, {network:null}, {network:'http://localhost'}, {network:undefined},
  {rate:2.1}, {volume:100.5}, {voices:undefined}, {mode:null}, {mode:'unknown'},
  {voices:{...preferences.voices, unknown:'test'}}, {voices:{...preferences.voices,[preferences.language]:'https://example.org'}},
]) {
  const invalid = {...preferences,...bad};
  assert.throws(() => api.saveLivePreferences(invalid), /请求参数无效/);
  assert.throws(() => api.previewLiveVoice(invalid), /请求参数无效/);
  assert.throws(() => checkIpcReply('halo:live-preferences-save', invalid), /返回数据/);
}
const received = [];
const unsubscribe = api.onLiveEvent((...args) => received.push(args));
const updates = [
  {callId,type:'preferences',preferences},
  {callId,type:'choice',menu:{id:1,kind:'voice',filter:'all',current:'a',items:[{id:'a',name:'音色',detail:'自然',voiceId:'a'}]}},
  {callId,type:'choice-play',menuId:1,index:1,error:''}, {callId,type:'choice-play',menuId:1,index:0,error:''},
  {callId,type:'choice',menu:null},
  {callId,type:'partial',text:'查'}, {callId,type:'input',text:'查进度'}, {callId,type:'thinking'},
  {callId,type:'output',text:'正在执行'}, {callId,type:'audio',bytes}, {callId,type:'clear',keepCaption:true},
  {callId,type:'answered'}, {callId,type:'warning',error:'请重试',text:'查进度'}, {callId,type:'closed',error:'已断开'},
];
for (const update of updates) electron.ipcRenderer.emit('halo:live-event', {sender:'private'}, structuredClone(update));
unsubscribe();
electron.ipcRenderer.emit('halo:live-event', {}, updates[0]);
assert.deepEqual(received, updates.map(update => [update]), 'Only forward the payload, and stop on unsubscribe');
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
assert.deepEqual(calls.get('halo:queue-reorder'), [reorder]);
api.reorderQueued({...reorder,kind:'steering'});
assert.deepEqual(calls.get('halo:queue-reorder'), [{...reorder,kind:'steering'}]);
for (const bad of [{ sessionId:'' }, { kind:'other' }, { index:-1 }, { toIndex:undefined }, { toIndex:1.5 },
  { toIndex:-1 }, { toIndex:'1' }, { toIndex:2 ** 53 }, { revision:undefined }, { queue:[1] }, { toKind:'steering' }]) {
  assert.throws(() => api.reorderQueued({...reorder,...bad}), /请求参数/);
}
assert.deepEqual(calls.get('halo:queue-image'), [queueImage]);
const child = { sessionId:id, toolCallId:'batch', jobId:'job' };
await api.nextPrompt({ sessionId:id, seq:9, cancel:true });
for (const bad of [{sessionId:''}, {seq:-1}, {seq:NaN}, {cancel:'yes'}, {text:'arbitrary'}, {model:'other'}]) {
  assert.throws(() => api.nextPrompt({sessionId:id,seq:9,...bad}), /请求参数/);
}
await api.subagentControl({...child, action:'instruct', text:'补充操作'});
await api.subagentControl({...child, action:'retry'});
for (const bad of [{action:'instruct'}, {action:'stop',text:'a'}, {action:'spawn'}, {action:'retry',jobId:''}]) {
  assert.throws(() => api.subagentControl({...child,...bad}), /请求参数/);
}
api.queueImage({...queueImage,kind:'steering',thumbnail:true});
assert.deepEqual(calls.get('halo:queue-image'), [{...queueImage,kind:'steering',thumbnail:true}]);
for (const bad of [{ sessionId:' ' }, { kind:'other' }, { revision:undefined }, { revision:-1 }, { index:1.2 },
  { imageIndex:undefined }, { imageIndex:'0' }, { imageIndex:-1 }, { imageIndex:2 ** 53 }, { thumbnail:1 }, { file }]) {
  assert.throws(() => api.queueImage({...queueImage,...bad}), /请求参数/);
}
checkIpcReply('halo:queue-image', '');
for (const bad of ['file:///image.png', 'data:image/svg+xml;base64,AA==', 'data:image/png;base64,!?', { data:'AAAA' }]) {
  assert.throws(() => checkIpcReply('halo:queue-image', bad), /返回数据/);
}
assert.throws(() => api.ptyResize({id,cols:Infinity,rows:24}), /请求参数/);
assert.throws(() => api.prompt('next',{images:[{...image,data:42}]},id), /请求参数/);
assert.throws(() => api.saveEditableFile({...saved,revision:''}), /请求参数/);
assert.throws(() => api.projectReorder([project,null]), /请求参数/);
for (const cwd of [null, ' ', 'bad\0path', { cwd: project }]) {
  assert.throws(() => api.projectOpenFolder(cwd), /请求参数/);
}
assert.throws(() => checkIpcRequest('halo:project-open-folder', [{cwd:project, path:file}]), /请求参数/);
assert.throws(() => api.authAccountRename('secret-account',null,'name'), error => !error.message.includes('secret-account'));
const replies = {
  'halo:next-prompt':'检查一下窄窗口里的布局',
  'halo:live-settings':liveSettings, 'halo:live-settings-save':liveSettings,
  'halo:live-sensevoice-install':true,
  'halo:live-preferences-save':preferences, 'halo:live-preview':bytes, 'halo:live-preview-stop':undefined,
  'halo:live-choice':true,
  'halo:project-open-folder':true,
  'halo:read-editable-file':saved, 'halo:read-tree':{root:project,tree:[],total:0}, 'halo:get-state':state,
  'halo:snapshot-view':{state,messages:[]}, 'halo:list-sessions':[{name:'Example',file,running:false}],
  'halo:history-page':{before:0,messages:[],turnTimings:{}},
  'halo:history-index':[{offset:1,question:'Example',answer:''},{offset:2,question:'Timestamped',answer:'',timestamp:123}],
  'halo:history-images':[],
  'halo:history-image':'data:image/png;base64,AAA',
  'halo:queue-image':'data:image/png;base64,AA==',
  'halo:pty-history-status':history, 'halo:pty-list':{terminals:[],history},
};
assert.deepEqual(Object.keys(replies).sort(), [...checkedReplies].sort());
for (const channel of ['halo:live-settings','halo:live-settings-save']) {
  checkIpcReply(channel, {...liveSettings,senseVoiceReady:false});
  assert.throws(() => checkIpcReply(channel, {...liveSettings,senseVoiceReady:'true'}), /返回数据/);
  for (const invalid of [undefined, {}, {...providers,other:providers.doubao},
    {...providers,minimax:{...providers.minimax,apiKey:'fixture'}},
    {...providers,doubao:{...providers.doubao,encryptedApiKey:'fixture'}},
    {...providers,doubao:{hasKey:'true',fromEnv:false}}]) {
    assert.throws(() => checkIpcReply(channel, {...liveSettings,providers:invalid}), /返回数据/);
  }
  assert.throws(() => checkIpcReply(channel, {...liveSettings,apiKey:'fixture'}), /返回数据/);
  assert.throws(() => checkIpcReply(channel, {...liveSettings,preferences:undefined}), /返回数据/);
  assert.throws(() => checkIpcReply(channel, {...liveSettings,preferences:{...preferences,text:'private'}}), /返回数据/);
}
checkIpcReply('halo:live-sensevoice-install', false);
assert.throws(() => checkIpcReply('halo:live-sensevoice-install', 'true'), /返回数据/);
checkIpcReply('halo:live-preview', new Uint8Array(1440000));
checkIpcReply('halo:live-choice', false);
assert.throws(() => checkIpcReply('halo:live-choice', 'true'), /返回数据/);
for (const invalid of [new Uint8Array(), new Uint8Array(3), new Uint8Array(1440002), new Int16Array(4), 'https://example.org']) {
  assert.throws(() => checkIpcReply('halo:live-preview', invalid), /返回数据/);
}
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
console.log('PASS', checkedRequests.length, 'preload requests,', checkedReplies.length, 'responses, delayed cross-session submission rejected');
