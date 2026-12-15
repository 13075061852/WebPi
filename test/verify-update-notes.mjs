import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { updateNotes } from '../src/main/update-notes.mjs';

const require = createRequire(import.meta.url);
const { GitHubProvider } = require('electron-updater/out/providers/GitHubProvider.js');
const notes = (releaseNotes, releaseName) => updateNotes({ version: '1.2.3', releaseNotes, releaseName });

assert.equal(notes('## Pi Halo 1.2.3\r\n\r\n- **修复**代理\r\n- 优化 `Git` [启动](https://example.org)'), '- 修复代理\n- 优化 Git 启动');
assert.equal(notes('<h2>Pi Halo v1.2.3</h2><ul><li><p>修复 <b>同步</b></p></li><li>加速安装</li></ul>'), '- 修复 同步\n- 加速安装');
assert.equal(notes('A &amp; B&nbsp;&lt;3&gt; &quot;测试&quot; &#x1F680; &#20013; &mdash; &hellip;'), 'A & B <3> "测试" 🚀 中 — …');
assert.equal(notes('&#xD800; &#1114112; &unknown; &constructor;'), '&#xD800; &#1114112; &unknown; &constructor;');
assert.equal(notes('&lt;p&gt;来自 Atom &amp;amp; GitHub&lt;br&gt;第二行&lt;/p&gt;'), '来自 Atom & GitHub\n第二行');
assert.equal(notes('2 < 3 && 5 > 1\n\n\n配置完成'), '2 < 3 && 5 > 1\n\n配置完成');
assert.equal(notes('<div title="a > b">正常<!--注释--><script>bad()</script><style>bad</style><svg>bad</svg></div><img onerror="bad()"><p><a href="javascript:bad()">链接</a></p>'), '正常\n\n链接');
assert.equal(notes('<script>broken'), '');
assert.equal(notes('首行\u0000\u202E\r第二行'), '首行\n第二行');
const long = notes('新'.repeat(5998) + '🚀' + '文'.repeat(100000));
assert.ok(long.length <= 6000 && long.endsWith('…') && long.isWellFormed());

assert.equal(notes('No content.', 'Pi Halo v1.2.3'), '');
assert.equal(notes('<h2>Pi Halo 1.2.3</h2>', 'Pi Halo v1.2.3 — 终端恢复'), '终端恢复');
assert.equal(notes(null, 'Pi Halo'), '');
assert.equal(notes('', '1.2.3'), '');
assert.equal(notes(null, 'Pi Halo v1.2.3 — 终端恢复'), '终端恢复');
assert.equal(notes(null, '修复网络重连'), '修复网络重连');
assert.equal(notes(undefined, 'Pi Halo 1.2.4 — 另一版本'), '');
assert.equal(notes('错版', 'v1.2.4'), '');
assert.equal(notes('## Pi Halo 1.2.3-beta.1\n错版'), '');
assert.equal(notes([{ version: '1.2.30', note: '错版' }], '无版本的标题'), '');
assert.equal(notes([{ version: '1.2.3', note: null }, { version: '1.2.2', note: '旧版' }]), '');
assert.equal(notes([null, { version: '1.2.4', note: '错版' }, { version: 'v1.2.3', note: '正确版本' }]), '正确版本');
assert.equal(updateNotes({ version: 'v1.2.3', tag: 'v1.2.4', releaseNotes: '错版' }), '');
for (const invalid of [undefined, null, {}, { releaseNotes: '缺少版本' }, { version: '1.2.3', releaseNotes: { html: 'bad' } }]) {
  assert.equal(updateNotes(invalid), '');
}

// Exercise the installed provider, including XML entity decoding and latest.yml
// precedence. Supply all three responses locally. No HTTP client is constructed.
const entry = (tag, body) => `<entry><title>Pi Halo ${tag}</title><link rel="alternate" href="https://github.com/13075061852/WebPi/releases/tag/${tag}"/><content type="html">${body}</content></entry>`;
const target = entry('v1.2.3', '&lt;h2&gt;Pi Halo 1.2.3&lt;/h2&gt;&lt;ul&gt;&lt;li&gt;同步 &amp;amp; 代理&lt;/li&gt;&lt;li&gt;更快的启动&lt;/li&gt;&lt;/ul&gt;');
async function fromProvider(fullChangelog, latest = target, yaml = '') {
  const responses = new Map([
    ['/13075061852/WebPi/releases.atom', `<feed>${entry('v1.2.4-beta.1', '预览版')}${latest}${entry('v1.2.2', '旧版')}</feed>`],
    ['/13075061852/WebPi/releases/latest', '{"tag_name":"v1.2.3"}'],
    ['/13075061852/WebPi/releases/download/v1.2.3/latest.yml', 'version: 1.2.3\n' + yaml],
  ]);
  const provider = new GitHubProvider({ provider: 'github', owner: '13075061852', repo: 'WebPi' },
    { currentVersion: { raw: '1.2.1' }, fullChangelog, allowPrerelease: false },
    { platform: 'win32', executor: { async request({ path }) {
      assert.ok(responses.has(path), `Unexpected request: ${path}`);
      const response = responses.get(path);
      responses.delete(path);
      return response;
    } } });
  const info = await provider.getLatestVersion();
  assert.equal(responses.size, 0);
  assert.equal(info.version, '1.2.3');
  return info;
}
for (const full of [false, true]) {
  const info = await fromProvider(full);
  assert.equal(Array.isArray(info.releaseNotes), full);
  assert.equal(updateNotes(info), '- 同步 & 代理\n- 更快的启动');
  assert.equal(updateNotes(await fromProvider(full, '')), '', 'The Atom feed has not caught up with the released tag');
  assert.equal(updateNotes(await fromProvider(full, entry('v1.2.3', 'No content.'))), '');
  assert.equal(updateNotes(await fromProvider(full, target, 'releaseNotes: 来自更新清单')), '来自更新清单');
}
console.log('PASS update notes: local GitHubProvider feed, matching versions, HTML, Markdown, titles, empty and bounded output');
