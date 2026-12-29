import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { isolatePi } from './helpers/isolated-pi.mjs';
import { conversationPage, mountConversationList, navigationIndex } from '../src/renderer/js/conversation/conversation-list.mjs';
import { PiBridge, HaloStore } from '../src/main/pi-bridge.mjs';
import { SessionManager } from './fixtures/pi-sdk.js';

// Use the real pagination and keyboard handlers, including an index refresh mid-IME.
{
  const selected = [];
  const document = {
    documentElement:{clientHeight:600},
    createElement(name) {
      return {
        name, dataset:{}, offsetHeight:30, tabIndex:0, hasAttribute:() => false,
        matches:selector => selector === name,
        focus() { document.activeElement = this; }, scrollIntoView() {},
        addEventListener(type, fn) { this[type] = fn; },
      };
    },
  };
  const list = {
    ownerDocument:document, children:[], scrollTop:0, clientHeight:180,
    querySelectorAll() { return this.children.filter(c => c.name === 'button'); },
    replaceChildren(...children) { this.children = children; },
    append(child) { this.children.push(child); },
  };
  const search = Object.assign(document.createElement('input'), {
    value:'', dispatchEvent(event) { this.oninput(event); },
  });
  const rows = Array.from({length:90}, (_,i) => ({file:'file-' + i, name:'记录' + i}));
  const status = {};
  function mount() {
    mountConversationList(list, rows, { scope:'test', active:'', search, roving:true, status,
      render(row) {
        const button = document.createElement('button');
        button.dataset.conversationFile = row.file;
        button.click = () => selected.push(row.file);
        return button;
      },
    });
  }
  function key(key, extra = {}) {
    const target = document.activeElement;
    (target === search ? search : list).onkeydown({key, target, preventDefault() {}, stopPropagation() {}, ...extra});
  }
  mount();
  search.focus();
  key('ArrowDown');
  assert.equal(document.activeElement, list.children[0]);
  key('PageDown');
  assert.equal(document.activeElement, list.children[6]);
  key('End');
  assert.equal(document.activeElement.className, 'conversation-more');
  document.activeElement.click();
  assert.equal(document.activeElement.dataset.conversationFile, 'file-40');
  mount();
  assert.equal(document.activeElement.dataset.conversationFile, 'file-40');
  assert.deepEqual(list.children.filter(b => b.tabIndex === 0), [document.activeElement]);
  key('Home'); key('ArrowUp');
  assert.equal(document.activeElement, search);
  search.compositionstart();
  search.value = '记录89';
  search.oninput({isComposing:true});
  mount();
  assert.equal(list.children.length, 81);
  key('Enter'); key('ArrowDown');
  assert.equal(document.activeElement, search);
  assert.equal(selected.length, 0);
  search.compositionend();
  assert.equal(status.textContent, '匹配 1 条');
  assert.equal(list.children.length, 1);
  key('Enter', {keyCode:229}); key('Enter', {isComposing:true}); key('Enter', {repeat:true});
  assert.equal(selected.length, 0);
  key('Enter');
  assert.deepEqual(selected, ['file-89']);
  search.value = '不存在'; search.oninput({});
  key('Enter');
  assert.equal(selected.length, 1);
  assert.equal(status.textContent, '匹配 0 条');
  assert.equal(navigationIndex('PageUp', 3, 20), 0);
  assert.equal(navigationIndex('PageDown', 13, 20), 19);
  assert.equal(navigationIndex('Tab', 3, 20), -1);
}

const fixture = isolatePi('halo-pages-');
const file = path.join(fixture.dir, 'settings.json');
const store = new HaloStore(file);
store.set('cwd', fixture.dir);
const bridge = new PiBridge(store);
try {
  for (let n = 0; n < 86; n++) {
    const session = SessionManager.create(fixture.dir);
    const text = n ? '对话 ' + n : 'x'.repeat(199) + '😄' + 'z'.repeat(10000);
    session.appendMessage({ role:'user', content:[{type:'text', text}] });
  }
  const rows = await bridge.listSessions();
  assert.equal(rows.length, 86);
  assert.equal(rows.find(row => row.name.startsWith('x')).name, 'x'.repeat(199));
  assert.equal((await bridge.projectsList())[0].sessions.length, 86);
  const tail = rows.at(-1);
  const before = fs.readFileSync(tail.file);
  await bridge.renameSession(tail.file, '重要 Memo');
  const updated = await bridge.listSessions();
  assert.equal(updated.at(-1).file, tail.file);
  assert.deepEqual(fs.readFileSync(tail.file), before);
  assert.equal(conversationPage(updated).remaining, 46);
  assert.equal(conversationPage(updated, {limit:80}).remaining, 6);
  assert.deepEqual(conversationPage(updated, {query:' memo '}).visible.map(row=>row.file), [tail.file]);
  updated[80].running = true;
  const page = conversationPage(updated, {active:tail.file});
  assert.equal(page.visible.length, 42);
  assert.equal(page.remaining, 44);
  assert.ok(page.visible.includes(updated[80]) && page.visible.includes(updated[85]));
  assert.equal(conversationPage(updated, {query:'missing'}).visible.length, 0);
  assert.deepEqual(conversationPage(updated, {limit:120}).visible, updated);
  await bridge.deleteSession(tail.file);
  const persisted = new HaloStore(file).data;
  assert.deepEqual(persisted.conversationNames, {});
  assert.equal(persisted.conversationOrder.length, 85);
  assert.equal((await bridge.listSessions()).length, 85);
  console.log('PASS complete index, rename and delete outside first page, active and running visibility, stable search');
} finally { await bridge.dispose(); fixture.cleanup(); }
