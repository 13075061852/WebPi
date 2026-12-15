import assert from 'node:assert/strict';
import { createPackagePanel, createPackageState } from '../src/renderer/js/package-panel.mjs';
import { parsePackagePage, searchPackageNames } from '../src/main/package-name-search.mjs';
const card = (name, desc = 'fixture') => `<article data-package-card="true" data-package-name="${name}" data-package-types="extension" data-package-date="1788765291179"><p class="packages-desc">${desc}</p><div class="packages-meta"><span>author</span></div><a href="https://github.com/test/repo">repo</a><a href="https://github.com/test/issues?package-version=1.2.3">report</a></article>`;
const html = (total, cards) => `<span class="packages-count">1-50 / ${total}</span>${cards}`;
const parsed = parsePackagePage(html(1, card('@scope/assistant', 'A &amp; B &lt;tag&gt;')));
assert.equal(parsed.objects[0].package.description, 'A & B <tag>');
assert.equal(parsed.objects[0].package.version, '1.2.3');
assert.throws(() => parsePackagePage('<html>gateway error</html>'), /格式/);
assert.throws(() => parsePackagePage(html(1, '')), /解析/);
const emptyPage = '<span class="packages-count">0 / 5394</span><p class="packages-empty">No packages match this filter.</p>';
assert.deepEqual(parsePackagePage(emptyPage), { total: 0, objects: [] });
assert.throws(() => parsePackagePage('<span class="packages-count">unexpected</span>'), /格式/);
assert.equal(parsePackagePage(html(56, card('fixture')).replace(' / 56', ' / 56 (of 5394)')).total, 56);
let emptyCalls = 0;
assert.deepEqual(await searchPackageNames('keywords:pi-package,skill', 'wechat', 0, 20, async url => {
  emptyCalls++;
  assert.equal(new URL(url).searchParams.get('type'), 'skill');
  return new Response(emptyPage);
}), { total: 0, objects: [] });
assert.equal(emptyCalls, 1, 'An empty category must not fetch more pages');
let calls = 0;
const request = async url => {
  calls++; const u = new URL(url);
  assert.equal(u.origin, 'https://pi.dev'); assert.equal(u.searchParams.get('name'), 'fixture-assi');
  return new Response(html(51, u.searchParams.get('page') === '1'
    ? card('other', 'fixture-assi description match') + card('fixture-assistant-a') : card('fixture-assistant-b')));
};
const [first, concurrent] = await Promise.all([
  searchPackageNames('keywords:pi-package','fixture-assi',0,1,request),
  searchPackageNames('keywords:pi-package','fixture-assi',0,1,request),
]);
assert.equal(calls, 2); assert.deepEqual(first, concurrent); assert.equal(first.total, 2);
const second = await searchPackageNames('keywords:pi-package','fixture-assi',1,1,request);
assert.equal(second.objects[0].package.name, 'fixture-assistant-b'); assert.equal(calls, 2);
let browseCalls = 0;
const browse = await searchPackageNames('keywords:pi-package,theme','',40,20,async url => {
  browseCalls++; const u = new URL(url); assert.equal(u.searchParams.get('type'), 'theme');
  const start = (Number(u.searchParams.get('page')) - 1) * 50;
  return new Response(html(100, Array.from({length:50},(_,i)=>card('theme-'+(start+i))).join('')));
});
assert.equal(browseCalls, 2); assert.equal(browse.objects.length, 20);
assert.equal(browse.objects[0].package.name, 'theme-40'); assert.equal(browse.objects.at(-1).package.name, 'theme-59');
// A 20-row view must not re-fetch the same 50-card Pi page on adjacent clicks.
let sharedReads = 0;
const shared = async () => {
  sharedReads++;
  return new Response(html(50, Array.from({length:50}, (_,i)=>card('plugin-'+i)).join('')));
};
const near = await Promise.all([0,20].map(offset=>searchPackageNames('keywords:pi-package','',offset,20,shared)));
assert.equal(sharedReads, 1);
assert.equal(near[1].objects[0].package.name, 'plugin-20');

const npmRow = (name, keywords = ['pi-package', 'theme']) => ({ package: {
  name, keywords, version:'1.0.0', publisher:{username:'tester'}, links:{homepage:'https://other.invalid/'},
} });
for (const status of [403, 429, 503, 200]) {
  const requests = [];
  const fallback = async raw => {
    const url = new URL(raw);
    requests.push(url);
    if (url.origin === 'https://pi.dev') return new Response('<title>Just a moment...</title>', {status});
    assert.equal(url.origin + url.pathname, 'https://registry.npmjs.org/-/v1/search');
    return Response.json({total:500, objects:[npmRow('@fixture/pi-theme'),npmRow(' unrelated'),npmRow('pi-other'),
      npmRow('pi-theme-duplicate',['other']),npmRow('pi-theme@bad'),npmRow('../pi-theme'),npmRow('@fixture/pi-theme')]});
  };
  const find = () => searchPackageNames('keywords:pi-package,theme','PI-theme',0,20,fallback);
  const [found, same] = await Promise.all([find(),find()]);
  assert.deepEqual(found, same);
  assert.equal(requests.length, 2, 'A shared Pi failure should trigger only one npm lookup');
  assert.equal(requests[1].searchParams.get('text'), 'keywords:pi-package,theme pi-theme');
  assert.equal(found.source, 'npm');
  assert.equal(found.total, 1, 'Do not claim unrelated registry hits or unsafe package names');
  assert.equal(found.objects[0].package.links.homepage,'https://www.npmjs.com/package/@fixture/pi-theme');
  const more = await searchPackageNames('keywords:pi-package,theme','',20,20,fallback);
  assert.equal(more.total, 500);
  assert.deepEqual(more.objects[0].package.types, ['theme']);
  assert.equal(requests.length, 3);
  assert.equal(requests[2].hostname, 'registry.npmjs.org', 'Do not keep requesting a blocked Pi page');
  assert.equal(requests[2].searchParams.get('from'), '20');
  assert.equal(requests[2].searchParams.get('size'), '20');
}
let offline = true;
const reconnect = async url => {
  if (offline) throw new DOMException('private network detail', 'TimeoutError');
  assert.equal(new URL(url).hostname, 'pi.dev');
  return new Response(html(1,card('restored')));
};
await assert.rejects(searchPackageNames('keywords:pi-package','',0,20,reconnect), /Pi 官网超时，npm 目录超时/);
offline = false;
assert.equal((await searchPackageNames('keywords:pi-package','',0,20,reconnect)).objects[0].package.name, 'restored');
const invalidRegistry = async url => new URL(url).hostname === 'pi.dev'
  ? new Response('',{status:403}) : Response.json({error:'malformed'});
await assert.rejects(searchPackageNames('keywords:pi-package','',0,20,invalidRegistry), /HTTP 403.*npm 目录/);

// Exercise the actual renderer flow, including stale counts during a category switch.
const elements = {};
const $ = id => elements[id] ??= { addEventListener(type, fn) { this[type] = fn; } };
const notices = [];
let resolveSearch;
const state = { ...createPackageState(), pkgType: 'skill', pkgQuery: 'wechat', pkgTotal: 5 };
const api = { pkgSearch: () => new Promise(resolve => { resolveSearch = resolve; }) };
const panel = createPackagePanel({
  state, $, api, esc: text => text.replaceAll('<', '&lt;'), trunc: String, relTime: String,
  debounce: fn => fn, toast: (msg, kind) => notices.push([msg, kind]), isStreaming: () => false,
});
panel.wire();
const pending = panel.loadMarket(1);
assert.equal(state.pkgTotal, 0);
assert.equal(elements['#pkgPageInfo'].textContent, '');
assert.equal(elements['#pkgNext'].disabled, true);
resolveSearch({ ok: true, data: { items: [], total: 0 } });
await pending;
assert.match(elements['#pkgMarket'].innerHTML, /当前分类下没有匹配的搜索结果/);
state.pkgQuery = 'network-failure';
const failed = panel.loadMarket(1);
resolveSearch({ ok: false, error: '网络断开' });
await failed;
assert.match(elements['#pkgMarket'].innerHTML, /加载失败：网络断开/);
assert.match($('#pkgMarket').innerHTML, /重新加载/);
let retried = 0;
api.pkgSearch = async args => {
  retried++;
  assert.equal(args.query,'network-failure');
  return {ok:true, data:{source:'npm',total:300,items:[{name:'pi-theme'}]}};
};
await $('#pkgMarket').click({target:{closest:selector=>selector.includes('retry') ? {} : null}});
assert.match($('#pkgMarket').innerHTML,/pi-theme/);
assert.match($('#pkgPageInfo').textContent,/npm 目录/);
assert.equal(retried,1,'Do not prefetch a second catalog in the background');
// Prefetch the next five pages, reuse in-flight requests and keep filters isolated.
const pageCalls = [];
api.pkgSearch = async args => {
  pageCalls.push(args);
  return { ok: true, data: { items: [], total: 200 } };
};
state.pkgQuery = 'prefetch'; state.pkgType = 'all';
await panel.loadMarket(1);
const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
await flush();
assert.deepEqual(pageCalls.map(x => x.from), [0, 20, 40, 60, 80, 100]);
await panel.loadMarket(2); await flush();
assert.deepEqual(pageCalls.map(x => x.from), [0, 20, 40, 60, 80, 100, 120], 'Cached navigation only fetches the new lookahead page');
state.pkgType = 'theme';
await panel.loadMarket(10); await flush();
assert.equal(pageCalls.at(-1).type, 'theme');
assert.equal(pageCalls.at(-1).from, 180, 'Last page must not prefetch beyond the total');
let releasePage;
const racingCalls = [];
state.pkgQuery = 'race'; state.pkgType = 'all';
api.pkgSearch = args => {
  racingCalls.push(args.from);
  if (args.from === 20) return new Promise(resolve => { releasePage = resolve; });
  return Promise.resolve({ ok: true, data: { items: [], total: 200 } });
};
await panel.loadMarket(1);
const nextPage = panel.loadMarket(2);
assert.deepEqual(racingCalls, [0, 20], 'Navigation must share the pending prefetch');
state.pkgType = 'installed';
releasePage({ ok: true, data: { items: [], total: 200 } });
await nextPage; await flush();
assert.deepEqual(racingCalls, [0, 20], 'Switching category stops the obsolete prefetch queue');
assert.equal(state.pkgPage, 2);

// A late installed index must hide versioned scoped packages without refetching.
state.pkgType = 'all'; state.pkgQuery = 'scope';
const installed = [];
api.pkgInstalled = () => new Promise(resolve => installed.push(resolve));
let marketCalls = 0;
api.pkgSearch = async () => {
  marketCalls++;
  return { ok: true, data: { items: [{ name:'@scope/tool', types:['<tag>'] }], total: 1 } };
};
const stale = panel.loadInstalled();
const fresh = panel.loadInstalled();
await panel.loadMarket(1);
assert.match($('#pkgMarket').innerHTML, /@scope\/tool/);
assert.doesNotMatch($('#pkgMarket').innerHTML, /<tag>/);
installed[1]({ok:true, data:[{raw:'npm:@scope/tool@1.2.3', kind:'npm'}]});
await fresh;
installed[0]({ok:true, data:[]});
await stale;
assert.match($('#pkgMarket').innerHTML, /都已安装/);
assert.equal(marketCalls, 1);

// A filtered removal must not renumber remaining rows relative to the visible subset.
state.pkgType = 'installed'; state.pkgQuery = 'match';
const packages = ['other', 'match-1', 'other-2', 'match-2'].map(name => ({raw:'npm:' + name, kind:'npm'}));
api.pkgInstalled = async () => ({ok:true, data:packages});
await panel.loadInstalled();
const removed = [];
api.pkgRemove = async source => { removed.push(source); return {ok:true}; };
async function removeVisible() {
  const row = { dataset:{ i:$('#pkgInstalled').innerHTML.match(/data-i="(\d+)"/)[1] }, classList:{ contains:() => true } };
  const target = { closest:selector => selector === '[data-act]' ? {dataset:{act:'remove'}, closest:() => row} : null };
  await $('#pkgInstalled').click({target});
}
await removeVisible();
await removeVisible();
assert.deepEqual(removed, ['npm:match-1', 'npm:match-2']);
assert.deepEqual(state.pkgInstalledList.map(p=>p.raw), ['npm:other', 'npm:other-2']);
assert.match($('#pkgInstalled').innerHTML, /没有匹配/);
let resolveUpdate, updates = 0;
api.pkgUpdateAll = () => new Promise(resolve => { updates++; resolveUpdate = resolve; });
const updating = $('#pkgUpdateAll').click();
$('#pkgSearchInput').value = 'other';
$('#pkgSearchInput').input();
assert.equal($('#pkgUpdateAll').disabled, true, 'Filtering must not re-enable an in-flight bulk update');
void $('#pkgUpdateAll').click();
assert.equal(updates, 1);
api.pkgInstalled = async () => ({ok:false, error:'索引不可用'});
resolveUpdate({ok:false, error:'无法更新'});
await updating;
assert.equal($('#pkgUpdateAll').disabled, false);
assert.deepEqual(notices.at(-1), ['一键更新失败：无法更新', 'err']);
assert.match($('#pkgInstalled').innerHTML, /读取失败：索引不可用/);
api.pkgReload = async () => { throw Error('通道关闭'); };
await $('#pkgApply').click();
assert.equal($('#pkgApply').disabled, false);
assert.deepEqual(notices.at(-1), ['重载失败：通道关闭', 'err']);
api.pkgInstall = async () => { throw Error('连接断开'); };
const install = {dataset:{name:'test-package'}};
await $('#pkgMarket').click({target:{closest:selector => selector.includes('install') ? install : null}});
assert.equal(install.disabled, false);
assert.deepEqual(notices.at(-1), ['安装失败：连接断开', 'err']);
console.log('PASS package panel: parsing, pagination, request sharing, cache, stale index, filtered removals and failures');
