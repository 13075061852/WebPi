import assert from 'node:assert/strict';
import { formatQuotaShort } from '../src/renderer/js/quota-ui.mjs';
import { fmtCost, fmtUsageCost } from '../src/renderer/js/usage-panel.mjs';
import { portKey } from '../src/renderer/js/server-ui.mjs';
import { fmtSize, findNodeByPath, findParentDirPath } from '../src/renderer/js/file-tree.mjs';
import { createFileEditor } from '../src/renderer/js/file-editor.mjs';
import { parseDelimited, renderDelimitedTable } from '../src/renderer/js/csv-preview.mjs';
import { collectConversationImages } from '../src/renderer/js/media/image-gallery.mjs';

// 1. quota-ui formatQuotaShort
assert.equal(formatQuotaShort({ authExpired: true }), '账户过期');
assert.equal(formatQuotaShort({ kind: 'context' }), '');
assert.equal(formatQuotaShort({ error: 'timeout' }), '额度 —');
assert.equal(formatQuotaShort({ kind: 'windows', windows: [{ label: '5h', remaining: 0.82 }, { label: '7d', remaining: 0.41 }] }), '5h 82% · 7d 41%');
assert.equal(formatQuotaShort({ kind: 'balance', currency: 'USD', value: 12.345 }), '$12.35');
assert.equal(formatQuotaShort({ kind: 'balance', currency: 'CNY', value: 88.5 }), '¥88.5');
assert.equal(formatQuotaShort({ kind: 'points', value: 1234 }), '1,234 分');

// 2. usage-panel fmtCost & fmtUsageCost
assert.equal(fmtCost(0), '$0');
assert.equal(fmtCost(0.01234), '$0.0123');
assert.equal(fmtCost(3.456), '$3.46');
assert.equal(fmtCost(125.9), '$126');
assert.equal(fmtUsageCost({ cost: 1.5, unpriced: false }), '$1.50');
assert.equal(fmtUsageCost({ cost: 1.5, unpriced: true }), '$1.50 · 部分未定价');
assert.equal(fmtUsageCost({ cost: 0, unpriced: true }), '价格未提供');

// 3. server-ui portKey
assert.equal(
  portKey('srv-1', { protocol: 'tcp', address: '127.0.0.1', port: 3000 }),
  '["srv-1","tcp","127.0.0.1",3000]',
);

// 4. file-tree helpers
assert.equal(fmtSize(512), '512B');
assert.equal(fmtSize(2048), '2.0k');
assert.equal(fmtSize(2 * 1024 * 1024), '2.0M');
const sampleTree = [
  { path: 'src', dir: true, children: [{ path: 'src/app.js', dir: false }, { path: 'src/sub', dir: true, children: [{ path: 'src/sub/a.mjs', dir: false }] }] },
  { path: 'README.md', dir: false },
];
assert.equal(findNodeByPath(sampleTree, 'src/sub/a.mjs')?.path, 'src/sub/a.mjs');
assert.equal(findNodeByPath(sampleTree, 'missing.txt'), null);
assert.equal(findParentDirPath(sampleTree, 'README.md'), null);
assert.equal(findParentDirPath(sampleTree, 'src/app.js'), 'src');
assert.equal(findParentDirPath(sampleTree, 'src/sub/a.mjs'), 'src/sub');
assert.equal(findParentDirPath(sampleTree, 'missing.txt'), undefined);

// 5. file-editor.mjs O(1) line-number DOM cache (no redundant writes when newline count is unchanged)
{
  let lineWrites = 0;
  function makeEl(tag) {
    const listeners = new Map();
    let _textContent = '';
    const el = {
      tagName: tag.toUpperCase(),
      className: '',
      children: [],
      hidden: false,
      value: '',
      scrollTop: 0,
      setAttribute() {},
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatchEvent(ev) {
        for (const fn of listeners.get(ev.type) || []) fn(ev);
      },
      append(...nodes) { this.children.push(...nodes); },
      replaceChildren(...nodes) { this.children = [...nodes]; },
      contains() { return false; },
      querySelector() { return null; },
      get textContent() { return _textContent; },
      set textContent(v) {
        if (this.className === 'file-editor-lines') lineWrites++;
        _textContent = String(v);
      },
    };
    return el;
  }

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevEvent = globalThis.Event;
  globalThis.document = {
    createElement: makeEl,
    addEventListener() {},
  };
  globalThis.window = {
    addEventListener() {},
    confirm: () => true,
  };
  if (!globalThis.Event) globalThis.Event = class Event { constructor(type) { this.type = type; } };

  try {
    const body = makeEl('div');
    const status = makeEl('span');
    const editor = createFileEditor({
      api: {
        readEditableFile: async () => ({ ok: true, data: { content: 'line1\nline2', revision: 'r1' } }),
        saveEditableFile: async () => ({ ok: true, data: { revision: 'r2' } }),
      },
      body,
      status,
      notify() {},
    });
    editor.select('demo.txt', true);
    const opened = await editor.open();
    assert.equal(opened, true);
    assert.equal(lineWrites, 1, 'Initial mount should render line numbers once');

    const shell = body.children[0];
    const [linesEl, inputEl] = shell.children;
    assert.equal(linesEl.textContent, '1\n2');

    // Typing on the same line must NOT rewrite lines.textContent
    inputEl.value = 'line1 edited\nline2 edited';
    inputEl.dispatchEvent(new Event('input'));
    assert.equal(lineWrites, 1, 'Same line count must skip redundant gutter DOM rewrite');

    // Adding a newline MUST rewrite lines.textContent
    inputEl.value = 'line1 edited\nline2 edited\nline3';
    inputEl.dispatchEvent(new Event('input'));
    assert.equal(lineWrites, 2, 'Line count increase must update gutter');
    assert.equal(linesEl.textContent, '1\n2\n3');

    // Removing newlines MUST rewrite lines.textContent
    inputEl.value = 'single line';
    inputEl.dispatchEvent(new Event('input'));
    assert.equal(lineWrites, 3, 'Line count decrease must update gutter');
    assert.equal(linesEl.textContent, '1');
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.Event = prevEvent;
  }
}

// 6. csv-preview.mjs parser & safe HTML table rendering
{
  const parsed = parseDelimited('\uFEFF"Name","Note"\r\n"Alice","line1\n""quoted"""\r\nBob,plain\r\n');
  assert.equal(parsed.truncatedRows, false);
  assert.deepEqual(parsed.rows, [
    ['Name', 'Note'],
    ['Alice', 'line1\n"quoted"'],
    ['Bob', 'plain'],
  ]);

  const tsv = parseDelimited('colA\tcolB\n1\t2\n', '\t');
  assert.deepEqual(tsv.rows, [['colA', 'colB'], ['1', '2']]);

  const capped = parseDelimited('h\n1\n2\n3\n', ',', { maxRows: 2 });
  assert.equal(capped.truncatedRows, true);
  assert.equal(capped.rows.length, 2);

  const html = renderDelimitedTable('col,<tag>\n"a,b",<script>x</script>\n', { ext: 'csv' });
  assert.ok(html.includes('class="csv-table"'));
  assert.ok(html.includes('&lt;tag&gt;'));
  assert.ok(html.includes('&lt;script&gt;x&lt;/script&gt;'));
  assert.ok(!html.includes('<script>'));

  const emptyHtml = renderDelimitedTable('   \n', { ext: 'csv' });
  assert.ok(emptyHtml.includes('表格为空'));
}

// 7. image-gallery.mjs conversation image collection
{
  const makeImg = ({ src = '', title = '', alt = '', linked = false } = {}) => ({
    src,
    title,
    alt,
    closest(selector) {
      if (selector === 'a[href]') return linked ? {} : null;
      if (selector === '#messages') return messagesRoot;
      if (selector === '.imgs') return null;
      return null;
    },
  });

  const uImg1 = makeImg({ src: 'data:image/png;base64,AAA', title: '图1' });
  const uImg2 = makeImg({ src: 'data:image/png;base64,BBB', title: '图2' });
  const emptyImg = makeImg({ src: '', title: '空图' });
  const linkedImg = makeImg({ src: 'https://example.com/badge.png', alt: '外链', linked: true });
  const mdImg = makeImg({ src: 'halo-preview://asset/chart.png', alt: '图表' });
  const uImg3 = makeImg({ src: 'data:image/png;base64,CCC' });

  const messagesRoot = {
    querySelectorAll() {
      return [uImg1, uImg2, emptyImg, linkedImg, mdImg, uImg3];
    },
  };

  const fromFirst = collectConversationImages(uImg1, messagesRoot);
  assert.equal(fromFirst.initialIndex, 0);
  assert.deepEqual(fromFirst.gallery, [
    { src: 'data:image/png;base64,AAA', name: '图1' },
    { src: 'data:image/png;base64,BBB', name: '图2' },
    { src: 'halo-preview://asset/chart.png', name: '图表' },
    { src: 'data:image/png;base64,CCC', name: '截图' },
  ]);

  const fromMd = collectConversationImages(mdImg, messagesRoot);
  assert.equal(fromMd.initialIndex, 2);
  assert.equal(fromMd.gallery.length, 4);

  const detached = makeImg({ src: 'data:image/png;base64,DDD', title: '独立图' });
  detached.closest = () => null;
  const fromDetached = collectConversationImages(detached, null);
  assert.equal(fromDetached.initialIndex, 0);
  assert.deepEqual(fromDetached.gallery, [{ src: 'data:image/png;base64,DDD', name: '独立图' }]);
}

console.log('PASS renderer extracted modules, csv preview, and file-editor line-number cache');
