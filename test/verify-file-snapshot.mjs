import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MAX_FILE_SNAPSHOT_BYTES,
  readTextSnapshot,
  buildLineDiff,
  createFileSnapshotHooks,
} from '../src/main/file-snapshot.mjs';
import { parseDiffLines } from '../src/renderer/js/tool-details.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-file-snapshot-'));
try {
  // 1. readTextSnapshot: missing, UTF-8 with BOM, binary, oversized
  const missing = await readTextSnapshot(path.join(dir, 'missing.txt'));
  assert.deepEqual(missing, { existed: false, content: '', size: 0, lines: 0, truncated: false });

  const utfFile = path.join(dir, 'sample.js');
  fs.writeFileSync(utfFile, '\uFEFFconst a = 1;\nconst b = 2;\n', 'utf8');
  const utfSnap = await readTextSnapshot(utfFile);
  assert.equal(utfSnap.existed, true);
  assert.equal(utfSnap.content, 'const a = 1;\nconst b = 2;\n');
  assert.equal(utfSnap.lines, 3);
  assert.equal(utfSnap.truncated, false);

  const binFile = path.join(dir, 'bin.dat');
  fs.writeFileSync(binFile, Buffer.from([0x89, 0x50, 0x4e, 0x00, 0x01]));
  const binSnap = await readTextSnapshot(binFile);
  assert.equal(binSnap.binary, true);
  assert.equal(binSnap.content, null);

  const bigFile = path.join(dir, 'big.txt');
  fs.writeFileSync(bigFile, 'x'.repeat(MAX_FILE_SNAPSHOT_BYTES + 16));
  const bigSnap = await readTextSnapshot(bigFile);
  assert.equal(bigSnap.truncated, true);
  assert.equal(bigSnap.content, null);

  // 2. buildLineDiff + parseDiffLines round-trip
  const beforeText = ['line1', 'line2', 'line3', 'line4', 'line5', 'line6', 'line7', 'line8', 'line9', 'line10'].join('\n');
  const afterText = ['line1', 'line2', 'line3-edited', 'line4', 'line5', 'line6', 'line7', 'line8', 'line9', 'line10-edited'].join('\n');
  const { diff, firstChangedLine } = buildLineDiff(beforeText, afterText, 1);
  assert.equal(firstChangedLine, 3);
  assert.ok(diff.includes('- 3 line3'));
  assert.ok(diff.includes('+ 3 line3-edited'));
  assert.ok(diff.includes('-10 line10'));
  assert.ok(diff.includes('+10 line10-edited'));

  const parsedPi = parseDiffLines(diff);
  assert.equal(parsedPi.delCount, 2);
  assert.equal(parsedPi.addCount, 2);
  assert.deepEqual([...parsedPi.deletedLines], [3, 10]);
  assert.deepEqual([...parsedPi.addedLines], [3, 10]);

  const unified = '--- a/app.js\n+++ b/app.js\n@@ -10,3 +10,4 @@\n ctx\n-oldLine\n+newLine1\n+newLine2\n tail';
  const parsedUnified = parseDiffLines(unified);
  assert.equal(parsedUnified.delCount, 1);
  assert.equal(parsedUnified.addCount, 2);
  assert.deepEqual([...parsedUnified.deletedLines], [11]);
  assert.deepEqual([...parsedUnified.addedLines], [11, 12]);

  // 3. createFileSnapshotHooks: edit, overwrite write, new write, error skip
  const hooks = createFileSnapshotHooks(dir);
  const target = path.join(dir, 'demo.js');
  fs.writeFileSync(target, 'const v = 1;\nconsole.log(v);\n', 'utf8');

  await hooks.tool_call({ toolName: 'edit', toolCallId: 'c1', input: { path: 'demo.js' } });
  fs.writeFileSync(target, 'const v = 2;\nconsole.log(v);\n', 'utf8');
  const editRes = await hooks.tool_result({
    toolName: 'edit', toolCallId: 'c1', input: { path: 'demo.js' },
    details: { diff: '-1 const v = 1;\n+1 const v = 2;\n 2 console.log(v);', firstChangedLine: 1 },
    isError: false,
  });
  assert.equal(editRes.details.fileSnapshot.existed, true);
  assert.equal(editRes.details.fileSnapshot.before, 'const v = 1;\nconsole.log(v);\n');
  assert.equal(editRes.details.fileSnapshot.after, 'const v = 2;\nconsole.log(v);\n');
  assert.ok(editRes.details.diff.includes('-1 const v = 1;'));

  await hooks.tool_call({ toolName: 'write', toolCallId: 'c2', input: { path: 'demo.js' } });
  fs.writeFileSync(target, 'const v = 3;\nconsole.log(v);\n', 'utf8');
  const overwriteRes = await hooks.tool_result({
    toolName: 'write', toolCallId: 'c2', input: { path: 'demo.js' }, details: undefined, isError: false,
  });
  assert.equal(overwriteRes.details.fileSnapshot.existed, true);
  assert.equal(overwriteRes.details.fileSnapshot.before, 'const v = 2;\nconsole.log(v);\n');
  assert.equal(overwriteRes.details.fileSnapshot.after, 'const v = 3;\nconsole.log(v);\n');
  assert.ok(overwriteRes.details.diff.includes('-1 const v = 2;'));
  assert.ok(overwriteRes.details.diff.includes('+1 const v = 3;'));

  await hooks.tool_call({ toolName: 'write', toolCallId: 'c3', input: { path: 'brand-new.txt' } });
  fs.writeFileSync(path.join(dir, 'brand-new.txt'), 'hello\nworld\n', 'utf8');
  const newRes = await hooks.tool_result({
    toolName: 'write', toolCallId: 'c3', input: { path: 'brand-new.txt' }, details: undefined, isError: false,
  });
  assert.equal(newRes.details.fileSnapshot.existed, false);
  assert.equal(newRes.details.fileSnapshot.before, '');
  assert.equal(newRes.details.fileSnapshot.after, 'hello\nworld\n');
  assert.equal(newRes.details.diff, undefined);

  await hooks.tool_call({ toolName: 'edit', toolCallId: 'c4', input: { path: 'demo.js' } });
  const errRes = await hooks.tool_result({
    toolName: 'edit', toolCallId: 'c4', input: { path: 'demo.js' }, details: undefined, isError: true,
  });
  assert.equal(errRes, undefined);

  console.log('PASS file snapshots, write overwrite diff, and diff line parsing');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
