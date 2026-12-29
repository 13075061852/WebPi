import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionManager, createReadTool, buildSessionProjection, estimateTokens } from '@earendil-works/pi-coding-agent';
import { conversationHistory, historyCompactions, historyPage, historyIndex, earlierImages, historyImage } from '../src/main/conversation/conversation-history.mjs';

const sdk = { buildSessionProjection, estimateTokens };
const estimate = messages => messages.reduce((sum, message) => sum + estimateTokens(message), 0);

const manager = SessionManager.inMemory('/isolated-history');
const user = (text, timestamp) => ({ role: 'user', content: [{ type: 'text', text }], timestamp });
const old = user('Earlier conversation must remain visible', 1);
const reply = { role: 'assistant', content: [{ type: 'text', text: 'Earlier answer' }], timestamp: 2 };
const kept = user('Recent question', 3);
manager.appendMessage(old);
manager.appendMessage(reply);
const keptId = manager.appendMessage(kept);
const firstId = manager.appendCompaction('Summary replacing earlier model context', keptId, 12000);
const context = manager.buildSessionContext().messages;
assert.ok(!context.includes(old), 'Real installed SDK must reproduce shortened model context');
const session = { sessionManager: manager, messages: context };
assert.deepEqual(conversationHistory(session), [old, reply, kept], 'UI restores the full branch after compaction');
assert.deepEqual(manager.buildSessionContext().messages, context, 'UI restoration cannot expand or modify model context');

const live = { role: 'assistant', content: [{ type: 'text', text: 'Live tail' }], timestamp: 4 };
session.messages = [...context, live];
assert.deepEqual(conversationHistory(session), [old, reply, kept, live], 'Event emitted before disk persistence remains visible');
manager.appendMessage(live);
assert.deepEqual(conversationHistory(session), [old, reply, kept, live], 'Persisted live tail appears only once');
const secondId = manager.appendCompaction('Second summary', keptId, 14000);
session.messages = manager.buildSessionContext().messages;
assert.deepEqual(conversationHistory(session), [old, reply, kept, live], 'Repeated compaction cannot discard transcript');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-history-reopen-'));
try {
  const file = path.join(directory, 'compacted.jsonl');
  fs.writeFileSync(file, [manager.getHeader(), ...manager.getEntries()].map(entry => JSON.stringify(entry)).join('\n') + '\n');
  const reopened = SessionManager.open(file);
  assert.deepEqual(conversationHistory({ sessionManager: reopened, messages: reopened.buildSessionContext().messages }),
    [old, reply, kept, live], 'Reopening a compacted session from disk preserves the full visible history');
  const branch = reopened.getBranch();
  const latest = historyCompactions(branch, {before:3, messages:[live]}, sdk);
  const earlier = historyCompactions(branch, {before:0, messages:[old, reply, kept]}, sdk);
  assert.deepEqual(earlier, [{offset:3, id:firstId, summary:'Summary replacing earlier model context',
    tokensBefore:12000, estimatedTokensAfter:estimate(context)}]);
  assert.deepEqual(latest, [{offset:4, id:secondId, summary:'Second summary',
    tokensBefore:14000, estimatedTokensAfter:estimate(session.messages)}]);
  assert.deepEqual(historyCompactions(branch, {before:0,messages:[old, reply, kept, live]}, sdk),
    [...earlier, ...latest], 'Each compaction belongs to exactly one page, including boundary entries');
  assert.equal(reopened.getLeafId(), secondId);
  assert.deepEqual(reopened.buildSessionContext().messages, session.messages, 'Replay leaves the active context untouched');
  const legacy = historyCompactions([{type:'compaction', id:'legacy', summary:'可读取的旧摘要'}],
    {before:0, messages:[]}, {estimateTokens, buildSessionProjection() { throw Error('unavailable'); }});
  assert.equal(legacy[0].summary, '可读取的旧摘要');
  assert.equal(legacy[0].estimatedTokensAfter, undefined);

  const photo = path.join(directory, 'photo.png');
  const png = fs.readFileSync(new URL('../assets/model-icons/typesafe.png', import.meta.url));
  fs.writeFileSync(photo, png);
  const read = await createReadTool(directory).execute('read-1', { path: photo });
  fs.unlinkSync(photo);
  assert.equal(read.content[1].type, 'image');
  const result = { role:'toolResult', toolName:'read', toolCallId:'read-1', isError:false, content:read.content, timestamp:5 };
  reopened.appendMessage(result);
  const saved = conversationHistory({ sessionManager: SessionManager.open(file) });
  assert.equal(historyImage(saved, { message:4, part:1, toolCallId:'read-1' }), 'data:image/png;base64,' + png.toString('base64'),
    'The saved read snapshot must survive removal of the source file and reopening the conversation');
} finally { fs.rmSync(directory, { recursive: true, force: true }); }

manager.branch(keptId);
const alternate = user('Alternative branch', 5);
manager.appendMessage(alternate);
session.messages = manager.buildSessionContext().messages;
assert.deepEqual(conversationHistory(session), [old, reply, kept, alternate], 'Other branches must stay out of the selected transcript');
assert.deepEqual(historyCompactions(manager.getBranch(), historyPage(conversationHistory(session)), sdk), []);
assert.deepEqual(historyIndex(conversationHistory(session), 4), [
  {offset:0, question:'Earlier conversation must remain visible', answer:'Earlier answer', timestamp:1},
  {offset:2, question:'Recent question', answer:'', timestamp:3},
  {offset:3, question:'Alternative branch', answer:'', timestamp:5},
], 'Use the selected branch before compaction, with no answer carried over from another branch');
assert.deepEqual(conversationHistory({ messages: [old] }), [old], 'Legacy/offline runtimes keep their message fallback');
console.log('PASS real SDK compaction, complete transcript, unchanged model context, live persistence race and branch isolation');

const history = Array.from({ length: 61 }, (_, i) => [
  user('Question ' + i, 10 + i), { role:'assistant', content:[{ type:'toolCall', id:i }] },
  { role:'toolResult', toolCallId:i, content:[] }, { role:'assistant', content:'Answer ' + i },
]).flat();
const original = [...history];
let page = historyPage(history);
assert.equal(page.messages.length, 48);
const restored = [...page.messages];
history.push(user('Live append', 400));
assert.deepEqual(historyIndex(history, page.before), Array.from({length:49}, (_, i) => ({
  offset:i * 4, question:'Question ' + i, answer:'Answer ' + i, timestamp:10 + i,
})), 'Only index older pages and preserve absolute offsets on live append');
while (page.before) {
  page = historyPage(history, page.before);
  assert.equal(page.messages[0].role, 'user');
  assert.equal(page.messages.at(-1).role, 'assistant');
  restored.unshift(...page.messages);
}
assert.deepEqual(restored, original, 'Backwards pages must survive appends, without duplicates or gaps');
const bigTurn = [user('One long answer', 500), ...Array(99).fill(reply)];
assert.deepEqual(historyPage([...history, ...bigTurn]).messages, bigTurn);
assert.deepEqual(historyPage([]), {before:0, messages:[]});
for (const offset of [-1, 1.2, Infinity, history.length + 1]) assert.throws(() => historyPage(history, offset));
const image = {type:'image', mimeType:'image/png', data:'AAA'.repeat(100000)};
const inline = '![示例](diagram.png) ![A](data:image/png;base64,'+image.data+') ![B](data:image/png;base64,BBB)';
const gallery = [
  {role:'user',content:[image]}, {role:'toolResult',content:[image]},
  {role:'assistant',content:[{type:'thinking',thinking:inline}, {type:'text',text:'message'}, {type:'text',text:inline}]},
  {role:'user',content:[image]},
];
const refs = earlierImages(gallery, 3);
assert.ok(JSON.stringify(refs).length < 256, 'Large binary payloads must not cross IPC when listing the gallery');
assert.deepEqual(refs, [{message:0, part:0}, {message:2, part:2, markdown:'![示例](diagram.png) ![A](data:image/png;base64,0) ![B](data:image/png;base64,1)'}]);
assert.equal(historyImage(gallery, refs[0]),'data:image/png;base64,'+image.data);
assert.equal(historyImage(gallery, {message:2,part:2,inline:1}),'data:image/png;base64,BBB');
for (const ref of [{message:2,part:2,inline:2},{message:1,part:0},{message:2,part:0,inline:0}]) {
  assert.throws(()=>historyImage(gallery, ref), /图片已不可用/);
}
const readImage = { role:'toolResult', toolName:'read', toolCallId:'photo', isError:false, content:[image] };
const withPhoto = [...gallery, readImage];
const photoRef = { message:4, part:0, toolCallId:'photo' };
assert.deepEqual(earlierImages(withPhoto, 5), earlierImages(gallery, 4), 'Keep read results out of the chat gallery');
for (const overrides of [
  {toolCallId:undefined}, {toolCallId:'wrong'}, {inline:0}, {message:0}, {message:2,part:2,inline:0},
  {part:1}, {part:-1}, {part:'0'}, {message:'4'}, {message:5}, {message:NaN},
]) assert.throws(()=>historyImage(withPhoto, {...photoRef, ...overrides}), /图片已不可用/);
for (const overrides of [
  {toolName:'desktop_control'}, {toolName:'write'}, {isError:true}, {content:[{...image, type:'text'}]},
  {content:[{...image, mimeType:'image/svg+xml'}]}, {content:[{...image, mimeType:'text/html'}]}, {content:[{...image, data:''}]},
]) assert.throws(()=>historyImage([...gallery, {...readImage, ...overrides}], photoRef), /图片已不可用/);
console.log('PASS SDK image reads survive source cleanup, restricted to the requested read result and part');
console.log('PASS paginated transcript, live appends, large turns, no dropped tool pairs or missing messages');

const turns = [
  reply, user('  ', 100), {role:'user', content:[image]},
  {role:'assistant', content:[{type:'text', text:'Check first'}, {type:'toolCall', arguments:{path:'private'}}]},
  {role:'toolResult', content:[{type:'text', text:'Private output'}, image]},
  {role:'assistant', content:[{type:'thinking', thinking:'Private reasoning'}, {type:'text', text:'## 最终答复\n**完成** [文档](C:/secret.docx)\n'+inline}]},
  user('@"C:/private/file.pdf"', 101), {role:'assistant', stopReason:'aborted', content:'Cancelled partial'},
  user('整理\n@"C:/private/file.pdf"', 102), {role:'assistant', content:'初步检查'},
  {role:'assistant', stopReason:'stop', content:'已保存到 `C:\\private\\file.pdf`。'},
  user('无回复', 103), {role:'assistant', stopReason:'toolUse', content:'Checking'},
];
const rows = historyIndex(turns, turns.length);
assert.ok(historyIndex([user('```example```')], 1)[0].question, 'Code-only prompts still have a tick');
assert.deepEqual(rows, [
  {offset:1, question:'', answer:'', timestamp:100},
  {offset:2, question:'[图片]', answer:'最终答复 完成 文档 示例 A'},
  {offset:6, question:'[附件]', answer:'', timestamp:101},
  {offset:8, question:'整理', answer:'已保存到 [文件]。', timestamp:102},
  {offset:11, question:'无回复', answer:'', timestamp:103},
]);
assert.deepEqual(historyIndex(turns, 5).at(-1), {...rows[1],answer:''}, 'Do not include later replies or substitute tool output');
assert.deepEqual(historyIndex(turns, 0), []);
assert.deepEqual(historyIndex([user('问题'),user(''),reply], 3), [
  {offset:0,question:'问题',answer:'Earlier answer'}, {offset:1,question:'',answer:''},
], 'Empty user events must not steal the answer from the visible turn');
const expanded = '<skill name="halo-imagegen" location="C:/skills/SKILL.md">\nReferences are relative to C:/skills.\nHidden instructions\n</skill>\n生成图像';
assert.deepEqual(historyIndex([
  user(expanded), {role:'assistant',content:'<think>hidden</think>已生成 **[成品](C:/private/file (2).jpg)**\n![](data:image/png;base64,' + image.data + ')'},
], 2), [{offset:0, question:'/skill:halo-imagegen 生成图像', answer:'已生成 成品 [图片]'}]);
for (const timestamp of [undefined, null, '', '123', 0, -1, NaN]) {
  assert.deepEqual(historyIndex([user('旧记录', timestamp)], 1), [{offset:0,question:'旧记录',answer:''}]);
}
for (const before of [-1, null, undefined, '2', 1.5, Infinity, NaN, turns.length + 1]) {
  assert.throws(() => historyIndex(turns, before), /历史记录已变化/);
}
const [large] = historyIndex([user('🚀'.repeat(5000), 104), {role:'assistant',content:'完成'.repeat(5000)}], 2);
assert.equal(large.question, '🚀'.repeat(99) + '…');
assert.equal(large.answer, '完成'.repeat(99) + '完…');
console.log('PASS history navigation offsets, bounded excerpts, hidden content filtering and invalid cursors');
