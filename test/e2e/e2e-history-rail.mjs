// Exercise the same off-screen history as e2e-long-history, via real Chromium input.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { launchHistoryFixture } from '../helpers/long-history.mjs';

const { app, ui, until, turns, pickLong, pickShort, Q, idle, latest } = await launchHistoryFixture(undefined, [1, 142, 145, 266, 295]);
const rail = "document.querySelector('#chatStage #historyRail')";
const preview = "document.querySelector('#chatStage #historyPreview')";
const mark = `${preview}.querySelector('.history-mark')`;
const jump = "document.querySelector('#chatJump')";
const tick = n => `${rail}.querySelector('button.history-tick[data-turn="${n}"]')`;
const count = `${Q}.querySelectorAll('.msg.user').length`;
const ready = `${idle} && ${latest} && ${count}===12 && ${rail}?.dataset.count==='${turns}' && !!${tick(1)} && !!${tick(turns)}`;
const single = `${idle} && ${Q}.textContent.includes('另一条会话') && ${count}===1 && !${latest}
  && !${rail}?.getClientRects().length && !${preview}?.getClientRects().length`;
const bottom = `${jump}.hidden && ${Q}.scrollHeight - ${Q}.clientHeight - ${Q}.scrollTop < 3`;

async function cdp(method, params) {
  const response = await app.send(method, params);
  assert.ifError(response.error);
  return response.result;
}
async function viewport(width, height) {
  await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await until(`innerWidth===${width} && innerHeight===${height} &&
    !document.getAnimations().some(a=>a.effect?.getTiming().iterations===1 && a.playState==='running')`,
  'Viewport transition did not settle');
}
async function center(expr) {
  const point = await ui(`(()=> {
    const el=${expr}, b=el.getBoundingClientRect(), x=b.left+b.width/2, y=b.top+b.height/2;
    return el.contains(document.elementFromPoint(x,y)) ? {x,y} : null;
  })()`);
  assert.ok(point, 'Control obscured or outside the window: ' + expr);
  return point;
}
const move = p => cdp('Input.dispatchMouseEvent', {type:'mouseMoved', ...p});
async function click(expr) {
  const point = await center(expr);
  await move(point);
  for (const type of ['mousePressed','mouseReleased']) {
    await cdp('Input.dispatchMouseEvent', { type, ...point, button:'left', clickCount:1 });
  }
}
async function key(key) {
  const windowsVirtualKeyCode = { Enter:13, Escape:27, End:35, Home:36, ArrowUp:38, ArrowDown:40 }[key];
  for (const type of ['keyDown','keyUp']) {
    await cdp('Input.dispatchKeyEvent', {type, key, code:key, windowsVirtualKeyCode});
  }
}
async function expectPreview(n) {
  await until(`!${preview}?.hidden && /分析项目进度 ${n}(?!\\d)/.test(${preview}.innerText)
    && /进度报告 ${n}(?!\\d)/.test(${preview}.innerText)`, 'Missing question or answer for turn ' + n);
  assert.doesNotMatch(await ui(`${preview}.innerText`), /检查任务清单|进度待检查|base64/);
}
async function expectUniformTicks() {
  await until(`(()=> {
    const rail=${rail}, ticks=[...rail.children];
    const styles=ticks.map(t=>getComputedStyle(t,'::before'));
    return !rail.matches(':hover') && !rail.getAnimations({subtree:true}).length &&
      styles.length>2 && parseFloat(styles[0].width)>0 &&
      styles.every(s=>s.width===styles[0].width);
  })()`, 'All idle ticks, including bookmarks and endpoints, should be equally short');
  const appearance=await ui(`(()=> {
    const rail=${rail}, active=rail.querySelector('[aria-current]'), other=rail.querySelector(':not([aria-current])');
    const a=getComputedStyle(active,'::before'), b=getComputedStyle(other,'::before');
    return {count:rail.querySelectorAll('[aria-current]').length, width:parseFloat(a.width),
      contrast:a.color!==b.color && Number(a.opacity)>Number(b.opacity)};
  })()`);
  assert.equal(appearance.count,1);
  assert.ok(appearance.contrast && appearance.width<8, 'Only the current tick should have stronger contrast: '+JSON.stringify(appearance));
  return appearance.width;
}
async function expectHover(n, idleWidth, clicked = false) {
  await until(`(()=> {
    const rail=${rail}, ticks=[...rail.children], hovered=${tick(n)};
    if (!hovered?.matches(':hover') || (${clicked} && !hovered.matches('[aria-current]'))) return false;
    const width=t=>parseFloat(getComputedStyle(t,'::before').width);
    const at=ticks.indexOf(hovered);
    return width(hovered) > ${idleWidth * 2} && ticks.every((t,i)=>
      i===at || (Math.abs(i-at)===1 && !t.matches('[aria-current]')) || width(t)===${idleWidth});
  })()`, 'Unexpected isolated long tick or hover lost at turn '+n);
}
async function expectJump(n) {
  await until(`(()=> {
    const m=${Q}, area=m.getBoundingClientRect(), question=[...m.querySelectorAll('.msg.user .bubble')]
      .find(el=>el.textContent.trim()==='分析项目进度 ${n}');
    const b=question?.getBoundingClientRect();
    return b?.height>0 && b.top>=area.top-1 && b.bottom<=area.bottom+1 && !${jump}.hidden;
  })()`, 'Turn ' + n + ' was not brought into view');
}
async function screenshot(name, checkPreview = true) {
  await ui(`Promise.allSettled([${rail},${preview}].flatMap(el=>el.getAnimations().filter(a=>a.effect?.getTiming().iterations===1).map(a=>a.finished))).then(()=>true)`);
  const layout = await ui(`(()=> {
    const m=${Q}.getBoundingClientRect(), c=document.querySelector('#composer').getBoundingClientRect();
    const box=el=>{const {top,left,bottom,right,height,width}=el.getBoundingClientRect();return {top,left,bottom,right,height,width}};
    return {rail:box(${rail}), card:box(${preview}), left:Math.max(0,m.left), right:Math.min(innerWidth,m.right),
      top:m.top,bottom:Math.min(m.bottom,c.top,innerHeight), ticks:${rail}.querySelectorAll('.history-tick').length};
  })()`);
  const {rail:bar, card, left, right, top, bottom, ticks} = layout;
  const fits = b => b.height>0 && b.width>0 && b.top>=top-1 && b.bottom<=bottom+1 && b.left>=left-1 && b.right<=right+1;
  assert.ok(fits(bar) && ticks>2 && ticks<turns, 'Invalid history rail: ' + JSON.stringify(layout));
  if (checkPreview) {
    assert.ok(fits(card) && card.left>=bar.right-1, 'Preview overlaps rail or leaves chat: '+JSON.stringify(layout));
    await center(mark);
  }
  const { data } = await cdp('Page.captureScreenshot', { format:'png' });
  fs.mkdirSync('test/results', { recursive:true });
  fs.writeFileSync('test/results/history-rail-' + name + '.png', Buffer.from(data,'base64'));
}

try {
  await cdp('Page.bringToFront');
  await viewport(1366, 768);
  await until(`${single} && !!${pickLong}`, 'Single-turn startup or empty rail failed');
  await ui(`${pickLong}.click()`);
  await until(`${ready} && ${bottom}`, 'Expected the complete index over the latest 12 turns');
  const idleWidth = await expectUniformTicks();
  await screenshot('idle-light', false);

  // Sweep from the first tick into its floating card. Crossing the gap must
  // neither dismiss the card nor activate a neighbouring tick.
  const first = await center(tick(1));
  await move(first);
  await expectPreview(1);
  await expectHover(1, idleWidth);
  await screenshot('light-1366x768');
  const bookmark = await center(mark);
  assert.equal(await ui(`${mark}.getAttribute('aria-pressed')`), 'false');
  for (let step=1;step<=16;step++) {
    await move({x:first.x+(bookmark.x-first.x)*step/16, y:first.y+(bookmark.y-first.y)*step/16});
  }
  await expectPreview(1);
  await click(mark);
  await until(`${mark}?.getAttribute('aria-pressed')==='true'`, 'Bookmark did not toggle on');
  assert.ok(await ui(`${ready} && ${bottom}`), 'Preview or bookmark unexpectedly paged or scrolled');
  await click(tick(1));
  await expectJump(1);
  await expectHover(1, idleWidth, true);
  assert.ok(await ui(`${count}<=24 && ${latest}`), 'Direct jump mounted all intervening turns or lost the tail');
  await until(`${Q}.querySelector('.msg.user .imgs img')?.naturalWidth>0`, 'First attachment missing');
  await move(await center(jump));
  await until(`${preview}.hidden`, 'Preview remained after leaving the rail');
  await expectUniformTicks();
  await screenshot('earliest', false);
  await click(jump);
  await until(bottom, 'Could not return from the first turn');
  await move(await center(tick(turns)));
  await expectPreview(turns);
  const wheelPoint = await center(tick(297));
  const afterJump = await ui(count);
  await move(wheelPoint);
  await cdp('Input.dispatchMouseEvent',{type:'mouseWheel', ...wheelPoint, deltaX:0, deltaY:-120});
  await expectPreview(293);
  assert.ok(await ui(`${bottom} && ${count}===${afterJump}`), 'Wheel browsing must not scroll the transcript');
  await click(`${preview}.querySelector('.history-visit')`);
  await expectJump(293);
  await until(`${tick(293)}?.getAttribute('aria-current')==='step'`, 'Active tick did not follow the preview jump');
  // Click an off-centre tick outside the mounted pages. Do not move the pointer
  // while the page is inserted and the width transition would normally end.
  const pagedTurn=await ui(`Number(${rail}.children[3].dataset.turn)`);
  assert.ok(pagedTurn>12 && pagedTurn<=turns-12);
  await move(await center(tick(pagedTurn)));
  await expectPreview(pagedTurn);
  await expectHover(pagedTurn, idleWidth);
  await screenshot('hover-middle');
  await click(tick(pagedTurn));
  await expectJump(pagedTurn);
  await ui('new Promise(resolve=>setTimeout(()=>resolve(true),300))');
  await expectHover(pagedTurn, idleWidth, true);
  await screenshot('after-click',false);
  await move(await center(tick(pagedTurn+1)));
  await expectHover(pagedTurn+1, idleWidth);
  await move(await center(jump));
  await until(`${preview}.hidden`, 'Leaving the paged turn did not dismiss the preview');
  await expectUniformTicks();
  await ui(`${pickShort}.click()`);
  await until(single, 'Old rail or preview leaked into another session');
  await ui(`${pickLong}.click()`);
  await until(ready, 'Could not reopen the long session');
  await move(await center(tick(1)));
  await expectPreview(1);
  assert.equal(await ui(`${mark}.getAttribute('aria-pressed')`), 'true', 'Lost the per-session bookmark');
  await click(mark);
  await until(`${mark}?.getAttribute('aria-pressed')==='false'`, 'Bookmark did not toggle off');

  // Use a real paged restore plus a synthetic stream. No model or credentials.
  await move({x:10,y:12});
  await ui("document.querySelector('#themeToggle').click()");
  await until("document.documentElement.dataset.theme==='dark' && !document.documentElement.classList.contains('theme-x')", 'Dark theme did not settle');
  await viewport(520,580);
  await ui(`(async()=>{
    const { data:view } = await window.halo.snapshotView(true);
    view.state.isStreaming = true;
    view.startedAt = Date.now();
    view.partial = {role:'assistant',content:[{type:'text',text:'实时输出'}]};
    await window.__haloRestoreView(view);
  })()`);
  await until(`${ready} && ${jump}.classList.contains('is-streaming')`, 'Streaming history did not restore');
  await ui("document.querySelector('#input').focus()");
  const narrowWidth = await expectUniformTicks();
  await screenshot('idle-dark', false);
  await move(await center(tick(1)));
  await expectPreview(1);
  await expectHover(1, narrowWidth);
  await ui(`window.__haloDispatch({type:'message_update', assistantMessageEvent:{type:'text_delta', delta:'\\n\\n新的一行'}})`);
  await until(`${Q}.lastElementChild.textContent.includes('新的一行') && ${bottom}`, 'Did not follow stream');
  await expectPreview(1);
  await key('Escape');
  await until(`${preview}.hidden && ${jump}.classList.contains('is-streaming')`, 'Escape must only close the preview');
  await move({x:10,y:12});
  await ui(`${tick(1)}.focus()`);
  await key('End');
  await until(`!${preview}.hidden && ${preview}.innerText.includes('分析项目进度 ${turns}')`, 'End did not select last turn');
  await key('ArrowUp');
  await expectPreview(turns-1);
  await key('Home');
  await expectPreview(1);
  const middle = Math.floor(turns / 2);
  for (let i=1;i<middle;i++) await key('ArrowDown');
  await expectPreview(middle);
  assert.equal(await ui(count),12,'Navigating the index eagerly mounted old turns');
  await expectUniformTicks();
  await screenshot('dark-520x580');
  await key('Enter');
  await expectJump(middle);
  assert.equal(await ui(count), 24, 'The middle jump should add only one full page');
  await ui(`window.__haloDispatch({type:'message_update', assistantMessageEvent:{type:'text_delta', delta:'仍在继续'}})`);
  await until(`${Q}.lastElementChild.textContent.includes('新的一行仍在继续') && !${jump}.hidden`, 'History navigation interrupted the stream');
  await expectJump(middle);
  await screenshot('streaming', false);
  await click(jump);
  await until(bottom, 'Could not return to the streaming tail');
  await ui("window.__haloDispatch({type:'agent_end'})");
  await until(`!${jump}.classList.contains('is-streaming') && ${bottom}`, 'Stream failed to settle');
  // Fill one of the two gaps left by the middle jump. The old and newly
  // mounted rows must still be ordered and represented once in the index.
  const gaps = `${Q}.querySelectorAll('.history-more')`;
  assert.equal(await ui(`${gaps}.length`), 2);
  await ui(`${Q}.querySelector('.imgs img').click()`);
  await until("document.querySelector('.image-counter')?.textContent==='3 / 5'", 'Duplicate or missing images across two gaps');
  await ui("document.querySelector('.image-next').click()");
  await until("document.querySelector('.image-counter')?.textContent==='4 / 5'", 'Missing next image in second gap');
  await ui("document.querySelector('.image-viewer header button').click()");
  await until("!document.querySelector('.image-viewer')", 'Gallery did not close');
  await ui(`${gaps}[1].click()`);
  await until(`${count}===36 && ${rail}.dataset.count==='300'`, 'Unable to fill a middle gap');
  const prompts = await ui(`[...${Q}.querySelectorAll('.msg.user .bubble')].map(el=>Number(el.textContent.trim().split(' ').at(-1)))`);
  assert.equal(new Set(prompts).size, 36);
  assert.deepEqual(prompts, [...prompts].sort((a,b)=>a-b));
  assert.deepEqual(prompts.slice(0,24), Array.from({length:24}, (_,i)=>middle-6+i), 'Continue with adjacent messages');
  // Live events extend the same index, without reloading the prefix.
  await ui("window.__haloDispatch({type:'message_start',message:{role:'user',timestamp:Date.now(),content:'核对最终交付清单'}})");
  await until(`${rail}.dataset.count==='301' && ${bottom} && !!${tick(301)}`, 'Fresh user turn not indexed');
  await move(await center(tick(301)));
  await until(`!${preview}.hidden && ${preview}.innerText.includes('核对最终交付清单')`, 'Missing live user preview');
  await ui(`${tick(1)}.click(); ${pickShort}.click()`);
  await until(single, 'Pending navigation survived a session switch');
  await app.close();
  console.log('PASS history rail: 300 turns, mouse preview/bookmark, first and middle jumps, session switch, keyboard, streaming, light and dark layouts');
} catch (error) {
  if (app.connected()) {
    const screenshot = await cdp('Page.captureScreenshot', {format:'png'}).catch(()=>null);
    if (screenshot) {
      fs.mkdirSync('test/results',{recursive:true});
      fs.writeFileSync('test/results/history-rail-failure.png',Buffer.from(screenshot.data,'base64'));
    }
  }
  throw error;
} finally {
  if (app.connected()) await app.stop();
}
