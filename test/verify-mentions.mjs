import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source = fs.readFileSync('src/renderer/js/app.js', 'utf8');
const input = { value: '', selectionStart: 0, selectionEnd: 0, setAttribute() {}, removeAttribute() {} };
const menu = { hidden: true };
const options = { replaceChildren() {}, innerHTML: '' };
const timers = [];
const context = vm.createContext({
  setTimeout: callback => timers.push(callback),
  window: { halo: {} },
  S: { state: { cwd: 'C:/project' } },
  $: selector => ({ '#input': input, '#mentionMenu': menu, '#mentionOptions': options, '.mention-heading': {} })[selector],
  $$: () => [], highlightMention() {}, updateCommandSuggestions() {},
});
vm.runInContext(source.match(/^const normPath = .*$/m)[0], context);
vm.runInContext(source.slice(source.indexOf('let mentionItems ='), source.indexOf('function updateCommandSuggestions(')), context);
vm.runInContext(source.slice(source.indexOf('function handleMentionKey('), source.indexOf('const compactingSessions =')), context);
for (const text of ['@"C:/project/video.mp4" 加上中文字幕', '@"C:/project/video.mp4"', '@"C:/some folder/video.mp4" 继续']) {
  input.value = text; input.selectionStart = input.selectionEnd = text.length;
  menu.hidden = false;context.updateMentions();assert.equal(menu.hidden, true, 'Completed references do not reopen completion');
}
for (const text of ['@missing', '@"C:/missing file']) {
  input.value = text; input.selectionStart = input.selectionEnd = text.length;
  context.updateMentions();assert.equal(menu.hidden, false);
  let prevented = false;
  assert.equal(context.handleMentionKey({ key: 'Enter', preventDefault() { prevented = true; }, stopPropagation() {} }), false);
  assert.equal(prevented, false, 'No results must not swallow Enter');assert.equal(menu.hidden, true);
}
for (const callback of timers.splice(0)) await callback(); // Closed menus must cancel pending searches.
const oldRoot = 'C:/old', root = context.S.state.cwd;
const page = root => ({root, tree:[{name:'doc.txt', path:root+'/doc.txt', dir:false}]});
context.showFileMentions = () => { menu.hidden = false; };
const paths = () => Array.from(vm.runInContext('mentionItems', context), item => item.path);
function type(text) {
  input.value = text;
  input.selectionStart = input.selectionEnd = text.length;
  context.updateMentions();
}
context.S.treeData = page(oldRoot);
context.window.halo.readTree = async () => ({data:page(oldRoot)});
type('@doc');
assert.deepEqual(paths(), [], 'Previous project tree must not leak into current suggestions');
await timers.shift()();
assert.deepEqual(paths(), [], 'Reject a reply from another project');
context.S.treeData = page(root);
type('@do');
type('@doc');
assert.deepEqual(paths(), [root+'/doc.txt']);
context.S.treeData = {root, tree:[]};
context.window.halo.readTree = async () => ({data:context.S.treeData});
context.collectMentions(true);
for (const callback of timers.splice(0)) await callback();
assert.deepEqual(paths(), [], 'Committing a refreshed page drops a removed file after further typing');
console.log('PASS mentions: quoted paths, empty-result Enter, delayed replies, project isolation and refresh during typing');
