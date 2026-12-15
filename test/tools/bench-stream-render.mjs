import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { markdownElement } from '../helpers/markdown-element.mjs';

const code = readFileSync('src/renderer/js/markdown.js', 'utf8');
const { rich, streamRender } = new Function('document', code + '\nreturn {rich,streamRender}')({ documentElement: { dataset: {} } });
for (const paragraphs of [100, 200, 400]) {
  const results = [];
  for (const mode of ['full', 'incremental']) {
    const el = markdownElement();
    let text = '';
    const start = performance.now();
    for (let i = 0; i < paragraphs; i++) {
      text += 'x'.repeat(48) + '\n\n';
      if (mode === 'full') el.innerHTML = rich(text);
      else streamRender(el, text);
    }
    const ms = performance.now() - start;
    assert.equal(el.innerHTML, rich(text));
    results.push({ mode, paragraphs, ...el.counts, ms: +ms.toFixed(1) });
  }
  console.table(results);
}
