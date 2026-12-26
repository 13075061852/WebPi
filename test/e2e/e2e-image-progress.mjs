// Real renderer feedback; synthetic tool events never submit a paid generation.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { launchElectronApp, waitUntil } from '../helpers/electron-app.mjs';

const fixture=fs.mkdtempSync(path.join(os.tmpdir(),'halo-image-progress-ui-'));
for(const name of ['profile','workspace','agent','roaming','local','gh']) fs.mkdirSync(path.join(fixture,name));
const workspace=path.join(fixture,'workspace'),profile=path.join(fixture,'profile');
const system=process.env.SystemRoot||'C:/Windows';
const env={SystemRoot:system,WINDIR:system,ComSpec:path.join(system,'System32/cmd.exe'),
  PATH:[path.join(system,'System32'),path.join(system,'System32/WindowsPowerShell/v1.0')].join(path.delimiter),
  USERPROFILE:fixture,HOME:fixture,APPDATA:path.join(fixture,'roaming'),LOCALAPPDATA:path.join(fixture,'local'),
  TEMP:fixture,TMP:fixture,PI_CODING_AGENT_DIR:path.join(fixture,'agent'),PI_OFFLINE:'1',
  GH_CONFIG_DIR:path.join(fixture,'gh'),GIT_CONFIG_GLOBAL:path.join(fixture,'gitconfig'),GIT_CONFIG_NOSYSTEM:'1'};
fs.writeFileSync(env.GIT_CONFIG_GLOBAL,'');
fs.writeFileSync(path.join(profile,'halo-settings.json'),JSON.stringify({cwd:workspace,projects:[{cwd:workspace}],globalProxy:{mode:'direct'}}));
const file=path.join(workspace,'test-image.png');
fs.writeFileSync(file,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aG1sAAAAASUVORK5CYII=','base64'));
let app;
try {
  app=await launchElectronApp({fixture,profile,env});
  await app.send('Page.bringToFront');
  await app.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
  const state=await app.evaluate('window.halo.getState().then(r=>r.data)');
  assert.ok((await app.evaluate('document.title')).includes('Halo') || (await app.evaluate('document.title')).includes('星环'));
  const dispatch=event=>app.evaluate(`window.__haloDispatch(${JSON.stringify(event)})`);
  const reset=(request='')=>app.evaluate(`window.__haloRestoreView(${JSON.stringify({state:{...state,isStreaming:false},
    messages:request?[{role:'user',content:[{type:'text',text:request}],timestamp:Date.now()}]:[]})})`);
  const imagePrompt='一只柯基趴在木质露台上吃西瓜，耳朵竖起，身边放着两片切开的西瓜，背景是夏日的绿色庭院。自然光，低机位，浅景深，画面清新，保留毛发细节。';
  const videoPrompt='傍晚的小猫坐在窗台上望向远处的灯塔，镜头从窗帘后缓慢推进，海浪拍在礁石上，灯塔的光扫过水面，最后停在小猫被微风吹起的胡须上。保持镜头连贯，不添加字幕。';
  const start=async(id='image')=>{
    await reset('画一只夏天吃西瓜的小狗。');
    await dispatch({type:'agent_start'});
    await dispatch({type:'tool_execution_start',toolCallId:id,toolName:'image_generate',args:{prompt:imagePrompt}});
  };
  const animations=kind=>app.evaluate(`(async () => {
    const card=document.querySelector('.${kind}-generation-progress');
    const track=card.querySelector('.media-progress-track');
    const loops=card.getAnimations({subtree:true}).filter(a=>
      a.animationName?.startsWith('media-') || a.effect.getTiming().iterations===Infinity);
    if (!loops.length) return [];
    const inside=track?.getAnimations({subtree:true}) || [];
    if (!track?.checkVisibility() || loops.some(a=>!inside.includes(a) || !a.animationName?.startsWith('media-') ||
      a.effect.getTiming().iterations!==Infinity)) throw Error('Unexpected ${kind} progress animation');
    await Promise.all(loops.map(a=>a.ready));
    const times=loops.map(a=>a.currentTime);
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    if (!loops.every((a,i)=>a.playState==='running' && times[i]!==null && a.currentTime>times[i]))
      throw Error('Frozen ${kind} progress illustration');
    return [...new Set(loops.map(a=>a.animationName))].sort();
  })()`);
  const still=[];
  async function narrowShot(kind,theme,name) {
    await app.send('Emulation.setDeviceMetricsOverride',{width:520,height:580,deviceScaleFactor:1,mobile:false});
    await app.evaluate(`document.documentElement.dataset.theme='${theme}'`);
    await app.evaluate(`Promise.all(document.getAnimations().filter(a=>a.effect.getTiming().iterations!==Infinity)
      .map(a=>a.finished.catch(()=>{}))).then(()=>true)`);
    await waitUntil(()=>app.evaluate(`(() => {
      const card=document.querySelector('.${kind}-generation-progress'),messages=document.querySelector('#messages');
      const r=card.getBoundingClientRect(),area=messages.getBoundingClientRect();
      return r.width>0 && r.left>=area.left-1 && r.right<=area.right+1 && r.top>=area.top-1 && r.bottom<=area.bottom+1 &&
        card.scrollWidth<=card.clientWidth+1 && messages.scrollWidth<=messages.clientWidth+1 &&
        messages.querySelector('.msg.user')?.checkVisibility({opacityProperty:true}) && !messages.querySelector('.turn-status')?.checkVisibility() &&
        !messages.querySelector('.tool.running')?.checkVisibility();
    })()`),kind+' progress must fit the chat without duplicating the status or tool');
    await screenshot(name);
  }
  const stage=()=>app.evaluate("document.querySelector('.image-generation-stage')?.textContent");
  await start();
  assert.equal(await stage(),'正在准备图片');
  assert.equal(await app.evaluate("document.querySelector('[aria-label=图片生成进度]').hasAttribute('aria-valuenow')"),false,'Unknown percentage must remain indeterminate');
  await dispatch({type:'tool_execution_update',toolCallId:'image',partialResult:{details:{imageProgress:{stage:'submitting'}}}});
  assert.equal(await stage(),'正在提交图片');
  await dispatch({type:'tool_execution_update',toolCallId:'image',partialResult:{details:{imageProgress:{stage:'generating',startedAt:Date.now()-5000}}}});
  assert.equal(await stage(),'正在生成图片');
  assert.equal(await app.evaluate("document.querySelector('.image-generation-prompt').textContent"),imagePrompt);
  await waitUntil(()=>app.evaluate("parseInt(document.querySelector('.image-generation-elapsed').textContent)>=6"),'Elapsed time did not advance');
  assert.equal(await app.evaluate("document.querySelector('.turn-status').checkVisibility()"),false,'Image progress replaces the turn status');
  assert.equal(await app.evaluate("document.querySelector('.tool.running').getBoundingClientRect().height"),0,'Duplicate running tool row must stay hidden while image progress card is active');
  const imageMotion=await animations('image');
  assert.ok(imageMotion.length,'Image illustration must animate');
  async function screenshot(name) {
    const shot=await app.send('Page.captureScreenshot',{format:'png'});
    fs.writeFileSync(path.join(fixture,name),Buffer.from(shot.result.data,'base64'));
  }
  await screenshot('generating-light.png');
  const clip=await app.evaluate("(()=>{const r=document.querySelector('.image-generation-progress').getBoundingClientRect();return {x:r.x-8,y:r.y-8,width:r.width+16,height:r.height+16,scale:1}})()");
  const detail=await app.send('Page.captureScreenshot',{format:'png',clip});
  fs.writeFileSync(path.join(fixture,'progress-detail.png'),Buffer.from(detail.result.data,'base64'));
  await app.evaluate("document.documentElement.dataset.theme='dark'");
  await screenshot('generating-dark.png');
  await narrowShot('image','light','generating-narrow-light.png');
  await narrowShot('image','dark','generating-narrow-dark.png');
  await app.send('Emulation.setDeviceMetricsOverride',{width:760,height:700,deviceScaleFactor:1,mobile:false});
  assert.equal(await app.evaluate("(()=>{const r=document.querySelector('.image-generation-progress').getBoundingClientRect();return r.width>0&&r.left>=0&&r.right<=innerWidth})()"),true);
  await app.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  assert.deepEqual(await animations('image'),still);
  await app.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
  await dispatch({type:'tool_execution_end',toolCallId:'image',isError:true,result:{content:[{type:'text',text:'HTTP 429'}]}});
  assert.equal(await stage(),'生成失败');
  assert.equal(await app.evaluate("document.querySelector('.image-generation-progress').getAttribute('aria-busy')"),'false');
  assert.equal(await app.evaluate("document.querySelectorAll('.image-generation-track').length"),0);
  assert.deepEqual(await animations('image'),still);
  await start('cancel');
  await dispatch({type:'tool_execution_end',toolCallId:'cancel',isError:true,result:{content:[{type:'text',text:'AbortError: cancelled'}]}});
  assert.equal(await stage(),'已取消');
  assert.deepEqual(await animations('image'),still);
  await start('complete');
  await dispatch({type:'tool_execution_update',toolCallId:'complete',partialResult:{details:{imageProgress:{stage:'saving',startedAt:Date.now()-8000}}}});
  assert.equal(await stage(),'正在保存图片');
  const result={file,timing:{totalMs:8000}};
  await dispatch({type:'tool_execution_end',toolCallId:'complete',isError:false,result:{content:[{type:'text',text:JSON.stringify(result)}],details:result}});
  await waitUntil(()=>app.evaluate("!!document.querySelector('.artifact-image')&&!document.querySelector('.image-generation-progress')"),'Completed image did not replace the progress card');
  const replyText=`已生成火麒麟图片：\n\n[点击查看火麒麟](${file.replaceAll('\\','/')})`;
  const finalMsg={role:'assistant',content:[{type:'text',text:replyText}],stopReason:'stop'};
  await dispatch({type:'message_start',message:{role:'assistant',content:[]}});
  await dispatch({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:replyText}});
  await dispatch({type:'message_end',message:finalMsg});
  await dispatch({type:'agent_end',messages:[finalMsg],willRetry:false});
  await dispatch({type:'agent_settled'});
  await waitUntil(()=>app.evaluate("document.querySelector('.turn > .md')?.innerText.includes('已生成火麒麟图片')"),'Image reply prose did not render');
  assert.equal(await app.evaluate("Boolean(document.querySelector('.turn > .md').compareDocumentPosition(document.querySelector('.turn > .turn-artifacts')) & Node.DOCUMENT_POSITION_FOLLOWING)"),true,'Image card must sit below prose');
  const gap=await app.evaluate("(()=>{const m=document.querySelector('.turn > .md').getBoundingClientRect(),a=document.querySelector('.turn > .turn-artifacts').getBoundingClientRect();return Math.round(a.top-m.bottom);})()");
  assert.ok(gap>=4 && gap<=14,`Unexpected prose-to-artifact gap: ${gap}px`);
  assert.equal(await app.evaluate("[...document.querySelectorAll('.turn > .md a')].filter(a=>a.getClientRects().length).length"),0,'Redundant image link must be hidden when card is shown');
  await reset();
  const startedAt=Date.now()-18000;
  const view={state:{...state,isStreaming:true},startedAt,activeTools:{restore:'image_generate'},imageProgress:{restore:{stage:'saving',startedAt}},messages:[
    {role:'user',content:[{type:'text',text:'小狗吃西瓜'}],timestamp:startedAt},
    {role:'assistant',content:[{type:'toolCall',id:'restore',name:'image_generate',arguments:{prompt:'小狗吃西瓜'}}],timestamp:startedAt}
  ]};
  await app.evaluate(`window.__haloRestoreView(${JSON.stringify(view)})`);
  assert.equal(await stage(),'正在保存图片','Switching back restores the actual stage');
  assert.ok(parseInt(await app.evaluate("document.querySelector('.image-generation-elapsed').textContent"))>=18);
  await dispatch({type:'agent_settled'});
  assert.equal(await stage(),'已结束','Missing tool completion must not leave an endless animation');
  assert.deepEqual(await animations('image'),still);
  await app.evaluate(`window.__haloRestoreView(${JSON.stringify({...view,state:{...state,isStreaming:false},imageProgress:{}})})`);
  assert.equal(await app.evaluate("document.querySelectorAll('.image-generation-progress').length"),0,'Inactive history must not show live generation');
  assert.equal(await app.evaluate("document.querySelectorAll('#messages .tool').length>0"),true);
  const video={provider:'seedance',provider_name:'火山引擎',model:'Seedance 2.0',status:'running',prompt:videoPrompt,
    duration:8,resolution:'1080p',ratio:'16:9',estimate:{available:true,total:1.25,currency:'Credits'}};
  for (const cancelled of [false,true]) {
    await reset('做一段海边小猫看灯塔的短片，画面安静一点。');
    await dispatch({type:'agent_start'});
    const toolCallId=cancelled?'video-cancel':'video-error';
    await dispatch({type:'tool_execution_start',toolName:'video_generate',toolCallId,args:{action:'generate',prompt:videoPrompt}});
    const update=details=>dispatch({type:'tool_execution_update',toolCallId,partialResult:{details}});
    await update(video);
    const videoMotion=await animations('video');
    assert.ok(videoMotion.length,'Video illustration must animate');
    assert.notDeepEqual(videoMotion,imageMotion,'Video and image illustrations should have distinct animations');
    assert.equal(await app.evaluate(`(() => {
      const el=key=>document.querySelector('.video-generation-'+key);
      return el('progress').getAttribute('aria-busy')==='true' && el('stage').innerText==='正在生成视频' &&
        el('model').innerText.includes('Seedance 2.0') && el('prompt').textContent===${JSON.stringify(videoPrompt)} &&
        el('cost').innerText.includes('1.25') && !el('percent').checkVisibility() && !el('track').hasAttribute('aria-valuenow');
    })()`),true,'Unknown video progress should show metadata without inventing a percentage');
    if (!cancelled) {
      await narrowShot('video','light','video-narrow-light.png');
      await app.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
      assert.deepEqual(await animations('video'),still);
      await app.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
      await update({...video,progress:64});
      assert.equal(await app.evaluate("document.querySelector('.video-generation-track').getAttribute('aria-valuenow')"),'64');
      assert.equal(await app.evaluate("document.querySelector('.video-generation-percent').checkVisibility() && document.querySelector('.video-generation-percent').innerText"),'64%');
      assert.deepEqual(await animations('video'),videoMotion,'Measured progress should keep the video illustration moving');
      await narrowShot('video','dark','video-narrow-dark.png');
      await update({...video,status:'succeeded',progress:64});
      assert.equal(await app.evaluate("document.querySelector('.video-generation-stage').innerText"),'正在下载视频');
      assert.equal(await app.evaluate("document.querySelector('.video-generation-percent').hidden"),true);
      assert.deepEqual(await animations('video'),videoMotion);
    }
    await dispatch({type:'tool_execution_end',toolCallId,isError:true,result:{content:[{type:'text',text:cancelled?'AbortError: cancelled':'HTTP 429'}]}});
    assert.equal(await app.evaluate("document.querySelector('.video-generation-stage').textContent"),cancelled?'已取消':'生成失败');
    assert.equal(await app.evaluate("document.querySelector('.video-generation-progress').getAttribute('aria-busy')"),'false');
    assert.deepEqual(await animations('video'),still);
    await dispatch({type:'agent_settled'});
  }
  await app.close();app=null;
  console.log(JSON.stringify({ok:true,fixture,checks:['live elapsed and animation','light/dark and compact layout','reduced motion','failure/cancel stop animation','success replaces placeholder','switch restoration','settled/inactive cleanup','unknown and measured video progress','no renderer exceptions','no generation requests']}));
} finally {await app?.stop();}
