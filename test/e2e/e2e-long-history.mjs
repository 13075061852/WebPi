// Compare real, offline Electron restores of the same Pi conversation.
// Set HALO_HISTORY_BASELINE to an earlier checkout to record the old behavior.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launchHistoryFixture } from '../helpers/long-history.mjs';

const baseline = process.env.HALO_HISTORY_BASELINE;
if (baseline) assert.ok(!process.env.HALO_PACKAGED_EXE && fs.existsSync(path.join(baseline,'src/main/main.mjs')));
const { app, ui, until, turns, pickLong, pickShort, Q, idle, latest } = await launchHistoryFixture(baseline);
const report = { baseline:Boolean(baseline), turns, samples:[] };
const shot = async name => {
  const snap = await app.send('Page.captureScreenshot', {format:'png'});
  fs.writeFileSync(path.join('test/results', 'long-history-' + name + '.png'), Buffer.from(snap.result.data, 'base64'));
};
try {
  await app.send('Page.bringToFront');
  await until(`${idle} && ${Q}.textContent.includes("另一条会话") && !!${pickLong}`, 'Long conversation missing');
  for (let pass = 1; pass <= 3; pass++) {
    const sample = await ui(`(async()=>{
      const start=performance.now();
      ${pickLong}.click();
      while (!(${idle} && ${latest})) await new Promise(resolve=>requestAnimationFrame(resolve));
      await new Promise(resolve=>requestAnimationFrame(resolve));
      const ms=Math.round(performance.now()-start);
      const m=${Q};
      return {ms, questions:m.querySelectorAll('.msg.user').length, nodes:m.querySelectorAll('*').length, atBottom:m.scrollHeight-m.clientHeight-m.scrollTop<3};
    })()`);
    report.samples.push(sample);
    assert.equal(sample.atBottom, true);
    if (pass<3) {
      await ui(`${pickShort}.click()`);
      await until(`${idle} && ${Q}.textContent.includes("另一条会话") && !${latest}`, 'Short conversation did not replace long history');
    }
  }
  report.medianMs = report.samples.map(s=>s.ms).sort((a,b)=>a-b)[1];
  console.log(JSON.stringify(report));
  fs.mkdirSync('test/results',{recursive:true});
  fs.writeFileSync('test/results/long-history-'+(baseline?'baseline':'current')+'.json', JSON.stringify(report,null,2));
  await shot(baseline?'baseline':'recent');
  if (!baseline) {
    assert.ok(report.samples.every(sample=>sample.questions === 12 && sample.nodes < 1200));
    assert.equal(await ui('window.halo.snapshotView().then(r=>r.data.messages.length)'), turns*4, 'Full view compatibility');
    const page = await ui('window.halo.snapshotView(true).then(r=>({before:r.data.before,count:r.data.messages.length,session:r.data.state.sessionId}))');
    assert.equal(page.count, 48);
    assert.equal(page.before, turns*4 - page.count);
    assert.deepEqual(await ui(`window.halo.historyImages(${JSON.stringify(page.session)},${page.before}).then(r=>r.data)`), [{message:0,part:1}]);
    const index = await ui(`window.halo.historyIndex(${JSON.stringify(page.session)},${page.before}).then(r=>r.data)`);
    assert.equal(index.length, turns - 12);
    for (const [i, row] of index.entries()) {
      assert.equal(row.offset, i*4);
      assert.equal(row.question, '分析项目进度 ' + (i+1));
      assert.ok(row.answer.startsWith('进度报告 ' + (i+1) + ' '));
      assert.doesNotMatch(row.answer, /检查任务清单|进度待检查|base64/);
    }
    assert.equal(await ui('window.halo.historyIndex("other",4).then(r=>r.ok)'), false);
    for (const before of [-1, 1.5, turns*4+1]) {
      assert.equal(await ui(`window.halo.historyIndex(${JSON.stringify(page.session)},${before}).then(r=>r.ok).catch(()=>false)`), false);
    }
    assert.equal(await ui('window.halo.historyImage("other",{message:0,part:1}).then(r=>r.ok)'), false);
    assert.equal(await ui('window.halo.historyPage("other",4).then(r=>r.ok)'), false);
    assert.equal(await ui(`window.halo.historyPage(${JSON.stringify(page.session)},-1).then(r=>r.ok).catch(()=>false)`), false);
    const count = `${Q}.querySelectorAll('.msg.user').length`;
    const earlier = "document.querySelector('.history-more')";
    // A new screenshot should still navigate to an unloaded user image.
    await ui(`window.__renderUserMsg('新截图',[{name:'新截图',mediaType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='}]); ${Q}.querySelector('.imgs img').click()`);
    await until("document.querySelector('.image-counter')?.textContent==='2 / 2'", 'Unloaded gallery image missing');
    await ui("document.querySelector('.image-prev').click()");
    await until("document.querySelector('.image-viewer img').naturalWidth > 1", 'Could not navigate to earlier attachment');
    await ui("document.querySelector('.image-viewer header button').click()");
    await until("!document.querySelector('.image-viewer')", 'Gallery did not close');
    assert.equal(await ui(count),13, 'Opening an attachment must not mount all earlier turns');
    await ui('window.halo.snapshotView(true).then(r=>window.__haloRestoreView(r.data))');
    // Opening a conversation translates the entire pane by 4px. Let that
    // transition finish before isolating any displacement caused by paging.
    await ui(`Promise.allSettled(${Q}.getAnimations().map(a=>a.finished)).then(()=>true)`);
    // Move up like a wheel scroll and verify the first visible message stays
    // in place even though an earlier page is inserted before it.
    await ui(`(()=>{const m=${Q};m.scrollTo({top:80,behavior:'instant'});window.anchor=m.querySelector('.msg.user');window.anchorY=anchor.getBoundingClientRect().top})()`);
    await until(`${count} === 24`, 'Scrolling to the top did not request a page');
    const drift = await ui(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(Math.abs(anchor.getBoundingClientRect().top-anchorY)))))`);
    assert.ok(drift<3, 'Reading position moved by '+drift+'px');
    await ui("document.querySelector('#chatJump').click()");
    await until(`${Q}.scrollHeight-${Q}.scrollTop-${Q}.clientHeight < 3`, 'Jump to latest failed after paging');
    await app.send('Emulation.setDeviceMetricsOverride',{width:520,height:580,deviceScaleFactor:1,mobile:false});
    await ui(`${Q}.scrollTo({top:0,behavior:'instant'})`);
    await until(`${count} === 36`, 'Narrow window failed to load earlier messages');
    await shot('narrow');
    await app.send('Emulation.clearDeviceMetricsOverride');
    for (let i=36;i<turns;i+=12) {
      await ui(`${earlier}.click()`);
      await until(`${count} === ${i+12}`, 'Earlier messages missing at turn '+i);
    }
    assert.equal(await ui(`!!${earlier}`), false);
    const prompts = await ui(`[...${Q}.querySelectorAll('.msg.user .bubble')].map(n=>n.textContent.trim())`);
    assert.deepEqual(prompts,Array.from({length:turns},(_,i)=>'分析项目进度 '+(i+1)));
    assert.equal(await ui(`${Q}.querySelectorAll('.tool.done').length`), turns);
    assert.equal(await ui(`${Q}.querySelectorAll('.think').length`), turns);
    await ui(`${Q}.scrollTo({top:0,behavior:'instant'})`);
    await until(`${Q}.querySelector('.msg.user .imgs img')?.naturalWidth>0`, 'Oldest attachment missing');
    await shot('earliest');
    await ui(`document.querySelector('#themeToggle').click()`);
    await until("document.documentElement.dataset.theme==='dark' && !document.documentElement.classList.contains('theme-x')", 'Theme did not settle');
    await ui("document.querySelector('#btnPreviewToggle').click()");
    await until("document.querySelector('#btnPreviewToggle').getAttribute('aria-expanded')==='true' && !document.getAnimations().some(a=>a.effect?.getTiming().iterations===1 && a.playState==='running')", 'Preview did not open');
    await ui(`(async()=>{
      const {data:view}=await window.halo.snapshotView(true);
      view.state.isStreaming=true;
      view.startedAt=Date.now();
      view.partial={role:'assistant',content:[{type:'text',text:'实时输出'}]};
      await window.__haloRestoreView(view);
      ${Q}.scrollTo({top:50,behavior:'instant'});
      window.anchor=${Q}.querySelector('.msg.user');
      window.anchorY=anchor.getBoundingClientRect().top-${Q}.getBoundingClientRect().top;
      ${earlier}.click();
      window.__haloDispatch({type:'message_update', assistantMessageEvent:{type:'text_delta', delta:'仍在继续'}});
    })()`);
    await until(`${count}===24 && ${Q}.lastElementChild.textContent.includes('实时输出仍在继续') && !document.querySelector('#chatJump').hidden`, 'Paging interrupted a partial reply');
    const streamingDrift = await ui(`Math.abs(anchor.getBoundingClientRect().top-${Q}.getBoundingClientRect().top-anchorY)`);
    assert.ok(streamingDrift < 3, 'Reading position shifted within the animating pane by ' + streamingDrift + 'px');
    const settledDrift = await ui(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(
      ()=>resolve(Math.abs(anchor.getBoundingClientRect().top-${Q}.getBoundingClientRect().top-anchorY)))))`);
    assert.ok(settledDrift < 3, 'Reading position shifted after off-screen rows painted by ' + settledDrift + 'px');
    await shot('dark-split');
    await ui(`window.__haloDispatch({type:'agent_end'})`);
    await until(`!document.querySelector('#chatJump').classList.contains('is-streaming')`, 'Streaming did not settle');
    await ui(`${pickShort}.click()`);
    await until(`${idle} && ${count}===1 && !${latest}`, 'Short conversation failed');
    await ui(`${pickLong}.click()`);
    await until(`${idle} && ${latest} && !!${earlier}`, 'Could not reopen long conversation');
    await ui(`${earlier}.click(); ${pickShort}.click()`);
    await until(`${idle} && ${count}===1 && !${latest}`, 'Old page leaked into another conversation');
    assert.equal(await ui(`window.halo.historyPage(${JSON.stringify(page.session)},48).then(r=>r.ok)`), false);
    console.log('PASS full paging, anchor drift '+drift+'px, streaming drift '+Math.max(streamingDrift,settledDrift)+'px, native Pi snapshots, images, tools, narrow window, return to bottom, switch cancellation');
  }
  await app.close();
} finally {
  if(app.connected()) await app.stop();
}
