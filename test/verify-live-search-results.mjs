import assert from 'node:assert/strict';
import { parseSearchResults } from '../src/main/live/live-search-results.mjs';

const ddg = (url, title = '标题', snippet = '摘要', cls = '') => `
  <div class="result results_links web-result ${cls}">
    <h2 class="result__title"><a rel="nofollow" class="result__a" href="${url}">${title}</a></h2>
    <a class="result__url" href="${url}">domain</a>
    <a class='result__snippet' href="${url}">${snippet}</a>
  </div>`;
const bing = (url, title, snippet, cls = 'b_algo') => `
  <li class="${cls}" data-id><a href="https://sidebar.example.org">Unrelated</a>
    <h2><a target="_blank" href="${url}">${title}</a></h2>
    <div class="b_caption"><p class="b_lineclamp2">${snippet}</p></div>
  </li>`;
const original = 'https://example.org/page?a=1&b=2';
const redirect = '//duckduckgo.com/l/?uddg=' + encodeURIComponent(original) + '&amp;rut=unused';
const tracked = 'https://www.bing.com/ck/a?!&amp;p=t&amp;u=a1' + Buffer.from(original).toString('base64url') + '&amp;ntb=1';
const expected = { title: '中文 & English', url: original, snippet: '内容 — 3.2 版' };
assert.deepEqual(parseSearchResults(
  ddg(redirect, '中<b>文</b> &amp; English', '&#20869;&#x5bb9;&nbsp;&mdash;\n   3.2 版') +
  ddg(original + '#same', 'duplicate') + ddg('https://nodejs.org', 'Release', 'Stable &quot;LTS&quot;')),
  [expected, { title: 'Release', url: 'https://nodejs.org/', snippet: 'Stable "LTS"' }]);
assert.deepEqual(parseSearchResults(
  bing('https://ad.example.org', 'Ad', 'Sponsor', 'b_ad') + bing('https://empty.example.org', 'Empty', '') +
  bing(tracked, '<strong>中文</strong> &#38; English', '内容 — <em>3.2</em> 版')), [expected]);

const fake = ddg('https://fake.example.org');
assert.deepEqual(parseSearchResults(`<script>${fake}</script><!--${fake}--><style>${fake}</style>` +
  ddg(original, 'Ad', 'Sponsor', 'result--ad') + ddg(original, '', 'Empty') + ddg(original, 'No snippet', '  ')), []);
assert.deepEqual(parseSearchResults('<form id="challenge-form"></form>' + fake), []);
assert.deepEqual(parseSearchResults('<a class="result__a" href="https://example.org/">Title</a>' +
  '<div class="result"><a class="result__snippet">Wrong</a></div>'), []);
for (const url of ['javascript:alert(1)', 'file:///secret', 'https://localhost', 'http://a.local/', 'http://box',
  'http://127.1', 'https://[::1]/', 'https://a:b@example.org/', '/relative', '//duckduckgo.com/l/?uddg=bad',
  'https://www.bing.com/ck/a?u=a1bad', 'https://duckduckgo.com/y.js?ad=1']) {
  assert.deepEqual(parseSearchResults(ddg(url)), [], url);
}
const rows = parseSearchResults(Array.from({ length: 10 }, (_, i) =>
  ddg('https://example.org/' + i, 'A'.repeat(500), 'B'.repeat(1000))).join(''));
assert.equal(rows.length, 5);
assert.ok(rows.every(row => row.title.length <= 140 && row.snippet.length <= 480));
console.log('PASS DuckDuckGo and Bing extraction, attribution, pairing, deduplication and bounds');
