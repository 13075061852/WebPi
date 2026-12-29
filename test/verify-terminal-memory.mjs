import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { TerminalMemory } from '../src/main/terminal/terminal-memory.mjs';
import { preserveTerminalHistory } from '../src/renderer/js/terminal/terminal-history.mjs';
import { transcriptBytes, restoreBytes, commandBytes, commandLimit } from '../src/shared/terminal-retention.mjs';

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-terminal-memory-'));
const directory = path.join(fixture, 'memory'), project = path.join(fixture, 'project');
// A process-local opaque key store exercises the production AES path without
// reading personal OS credentials or requiring Electron in offline CI.
const keys = new Map();
const codec = {
  seal(text) { const token = randomUUID(); keys.set(token, text); return token; },
  unseal(token) { return keys.get(token) ?? null; },
};
const diskSize = id => fs.readdirSync(directory).filter(name => name.startsWith(id + '.') && name.endsWith('.log.enc'))
  .reduce((bytes, name) => bytes + fs.statSync(path.join(directory, name)).size, 0);
try {
  let memory = new TerminalMemory(directory, codec);
  memory.open({ id: 'first', project, cwd: project, name: '终端 1', cols: 80, rows: 24 });
  memory.open({ id: 'second', project, cwd: project, name: '终端 2', cols: 80, rows: 24 });
  memory.open({ id: 'other', project: fixture, cwd: fixture, name: '终端 1', cols: 80, rows: 24 });
  memory.append('first', 'echo 中文命令\r\n中文输出\r\n');
  memory.command({ id: 'first', command: 'echo 中文命令' });
  memory.command({ id: 'first', command: 'echo 中文命令' });
  memory.command({ id: 'first', command: 'bad\rinput' });
  memory.append('second', 'other output');
  memory.view({ project, activeId: 'second', open: true, tiled: true });
  memory.update('first', { cwd: fixture, cols: 120, rows: 40 });
  memory.flush();
  assert.equal(memory.status().encrypted, true);
  for (const name of fs.readdirSync(directory)) {
    const bytes = fs.readFileSync(path.join(directory, name));
    assert.doesNotMatch(bytes.toString('utf8'), /中文命令|中文输出|other output|halo-terminal-memory-/);
    for (const encoded of keys.values()) assert.ok(!bytes.includes(encoded), 'No raw data keys in any index or log');
  }
  memory = new TerminalMemory(directory, codec);
  let saved = memory.list(project);
  assert.equal(saved.terminals.length, 2);
  assert.equal(saved.terminals[0].output, 'echo 中文命令\r\n中文输出\r\n');
  assert.equal(saved.terminals[0].cwd, fixture);
  assert.deepEqual(saved.terminals[0].commands, ['echo 中文命令']);
  assert.equal(saved.terminals[0].cols, 120);
  assert.equal(saved.activeId, 'second'); assert.equal(saved.tiled, true); assert.equal(saved.open, true);
  assert.equal(memory.list(fixture).terminals.length, 1);
  assert.throws(() => memory.open({ id: 'first', project: fixture, cwd: fixture }), /其它项目/);
  assert.throws(() => memory.open({ id: '../escape', project, cwd: project }), /无效/);
  memory.append('first', 'pending output'); memory.remove('first'); memory.flush();
  assert.equal(diskSize('first'), 0);
  memory = new TerminalMemory(directory, codec);
  saved = memory.list(project);
  assert.deepEqual(saved.terminals.map(r => r.id), ['second']);
  memory.append('second', 'long output\n'.repeat(500000)); memory.flush();
  assert.ok(diskSize('second') > 4 * 1024 * 1024, 'Transcript under the retention limit stays on disk');
  assert.ok(memory.list(project).terminals[0].output.length <= 4 * 1024 * 1024, 'Restore payload stays bounded');
  memory.remove('second'); memory.flush();
  assert.equal(new TerminalMemory(directory, codec).list(project).terminals.length, 0);
  const open = id => memory.open({ id, project, cwd: project, name: id, cols: 80, rows: 24 });
  open('rolling');
  const log = path.join(directory, 'rolling.0.log.enc');
  memory.append('rolling', '中'.repeat(Math.ceil(transcriptBytes / 3)) + 'FIRST');
  assert.ok(diskSize('rolling') <= transcriptBytes);
  memory.append('rolling', '\r\nSECOND\r\n');
  memory.flush();
  assert.ok(diskSize('rolling') <= transcriptBytes);
  const tail = memory.list(project).terminals[0].output;
  assert.ok(Buffer.byteLength(tail) <= restoreBytes);
  assert.equal(tail.includes('�'), false, 'Rotation cannot split UTF-8');
  assert.ok(tail.endsWith('SECOND\r\n'));
  memory = new TerminalMemory(directory, codec);
  assert.equal(memory.list(project).terminals[0].output, tail, 'Authenticated ring order survives restart');
  for (let i = 0; i <= commandLimit; i++) memory.command({ id: 'rolling', command: 'echo ' + i });
  assert.equal(memory.list(project).terminals[0].commands.length, commandLimit);
  assert.equal(memory.list(project).terminals[0].commands[0], 'echo 1');
  for (let i = 0; i < 5; i++) memory.command({ id: 'rolling', command: '界'.repeat(32000) + i });
  const commands = memory.list(project).terminals[0].commands;
  assert.ok(Buffer.byteLength(JSON.stringify(commands)) <= commandBytes);
  assert.equal(commands.length, 2);
  assert.ok(commands.at(-1).endsWith('4'));
  assert.throws(() => memory.setRecording('false'), /无效/);
  assert.throws(() => memory.clearHistory('true'), /确认/);
  assert.ok(fs.existsSync(log));
  memory.append('rolling', 'PAUSE_PENDING');
  memory.setRecording(false);
  memory.append('rolling', 'PRIVATE_OUTPUT');
  memory.command({ id: 'rolling', command: 'PRIVATE_COMMAND' });
  memory.flush();
  memory = new TerminalMemory(directory, codec);
  assert.equal(memory.status().enabled, false);
  assert.equal(memory.list(project).terminals[0].output, '');
  assert.deepEqual(memory.list(project).terminals[0].commands, []);
  assert.doesNotMatch(fs.readFileSync(log, 'utf8'), /PAUSE_PENDING|PRIVATE_OUTPUT/);
  assert.doesNotMatch(fs.readFileSync(memory.file, 'utf8'), /PRIVATE_COMMAND/);
  memory.setRecording(true);
  assert.ok(memory.list(project).terminals[0].output.endsWith('SECOND\r\n'), 'Pausing cannot discard prior logs');
  memory.command({ id: 'other', command: 'other-project' });
  memory.append('rolling', 'CLEAR_PENDING');
  memory.clearHistory(true); memory.flush();
  assert.equal(fs.existsSync(log), false, 'Delayed flush must not resurrect cleared data');
  memory = new TerminalMemory(directory, codec);
  assert.deepEqual(memory.list(project).terminals[0].commands, []);
  assert.deepEqual(memory.list(fixture).terminals[0].commands, [], 'Clear covers all projects');

  // Pre-retention data must remain available even when the new ring fills.
  const archive = path.join(fixture, 'legacy');
  fs.mkdirSync(archive);
  const old = memory.list(project).terminals[0];
  const previous = Array.from({ length: commandLimit + 5 }, (_, i) => 'old ' + i);
  fs.writeFileSync(path.join(archive, 'index.json'), JSON.stringify({ terminals: [{ ...old, commands: previous }] }));
  const legacyLog = path.join(archive, 'rolling.log'), commandArchive = path.join(archive, 'rolling.commands.enc');
  fs.writeFileSync(legacyLog, 'legacy output\n');
  const orphan = path.join(archive, randomUUID() + '.log');
  fs.writeFileSync(orphan, 'old orphan');
  fs.writeFileSync(path.join(archive, 'notes.log'), 'unrelated');
  memory = new TerminalMemory(archive, codec);
  memory.append('rolling', 'new output');
  assert.equal(memory.list(project).terminals[0].output, 'legacy output\nnew output');
  assert.equal(memory.list(project).terminals[0].commands.length, commandLimit);
  assert.doesNotMatch(fs.readFileSync(commandArchive, 'utf8'), /old 0|old 1/);
  assert.doesNotMatch(fs.readFileSync(memory.file, 'utf8'), /old 0|old 1/);
  assert.equal(memory.status().legacy, true);
  memory = new TerminalMemory(archive, codec);
  memory.append('rolling', 'X'.repeat(transcriptBytes + 50)); memory.flush();
  assert.equal(fs.readFileSync(legacyLog, 'utf8'), 'legacy output\n');
  assert.ok(fs.existsSync(orphan));
  memory.clearHistory(true);
  assert.deepEqual(fs.readdirSync(archive).sort(), ['index.json', 'notes.log']);
  assert.equal(memory.status().legacy, false);

  // Restoring only an earlier encrypted index leaves valid, unlisted slots
  // and archives under the same key. Only a confirmed clear may remove them.
  const rollback = path.join(fixture, 'rollback');
  memory = new TerminalMemory(rollback, codec);
  memory.setRecording(true);
  const earlier = fs.readFileSync(memory.file);
  const absent = randomUUID();
  open(absent);
  memory.append(absent, 'unlisted transcript');
  memory.flush();
  memory.vault.archive(absent, ['unlisted command']);
  fs.writeFileSync(memory.file, earlier);
  const unlisted = [absent + '.0.log.enc', absent + '.commands.enc'];
  const leftovers = [absent + '.63.log.enc', absent + '.1.log.enc.' + randomUUID() + '.tmp',
    'index.json.' + randomUUID() + '.tmp', randomUUID() + '.commands.json.tmp'];
  const unrelated = ['notes.log.tmp', 'notes.0.log.enc', 'notes.commands.enc', 'index.json.unknown.tmp',
    absent + '.00.log.enc', absent + '.64.log.enc', absent + '.commands.enc.bak', absent + '.0.log.enc.unknown.tmp'];
  for (const name of [...leftovers, ...unrelated]) fs.writeFileSync(path.join(rollback, name), 'fixture');
  memory = new TerminalMemory(rollback, codec);
  assert.equal(memory.status().legacy, true);
  assert.deepEqual(memory.list(project).terminals, []);
  assert.throws(() => memory.clearHistory(false), /确认/);
  for (const name of [...unlisted, ...leftovers]) assert.ok(fs.existsSync(path.join(rollback, name)), name);
  memory.clearHistory(true);
  assert.deepEqual(fs.readdirSync(rollback).sort(), ['index.json', ...unrelated].sort());
  assert.equal(new TerminalMemory(rollback, codec).status().legacy, false);

  // Closing a tab may be interrupted between slot deletions. Only a durable,
  // authenticated close can authorize cleanup on a subsequent launch.
  const closing = path.join(fixture, 'closing');
  fs.mkdirSync(closing);
  const closed = randomUUID(), keep = randomUUID();
  const closedFile = suffix => path.join(closing, closed + suffix);
  const closedSlot = closedFile('.0.log.enc'), lockedSlot = closedFile('.1.log.enc');
  const staleIndex = path.join(closing, 'index.json.tmp');
  fs.writeFileSync(staleIndex, 'pre-upgrade command backup');
  fs.writeFileSync(closedFile('.log'), 'old output');
  fs.writeFileSync(closedFile('.commands.json'), '["old command"]');
  fs.writeFileSync(path.join(closing, 'index.json'), JSON.stringify({
    terminals: [{ ...old, id: closed, commands: ['old command'], removing: true }],
  }));
  memory = new TerminalMemory(closing, codec);
  assert.equal(memory.list(project).terminals[0].output, 'old output', 'Plaintext cannot authorize a deletion');
  memory.append(closed, 'X'.repeat(300000));
  memory.open({ id: keep, project: fixture, cwd: fixture });
  memory.append(keep, 'keep this');
  memory.command({ id: keep, command: 'keep command' });
  memory.view({ project: fixture, activeId: keep, open: true, tiled: true });
  memory.flush();

  const originalClosed = fs.readFileSync(closedSlot);
  const originalClosingIndex = fs.readFileSync(memory.file);
  memory.file = path.join(closing, 'unwritable-index');
  fs.mkdirSync(memory.file);
  memory.remove(closed);
  assert.equal(memory.status().enabled, false);
  assert.deepEqual(fs.readFileSync(closedSlot), originalClosed, 'No removal before the intent is saved');
  assert.deepEqual(fs.readFileSync(path.join(closing, 'index.json')), originalClosingIndex);
  memory = new TerminalMemory(closing, codec);
  assert.equal(memory.list(project).terminals[0].id, closed);
  const unlink = fs.unlinkSync;
  try {
    fs.unlinkSync = file => {
      if (file === lockedSlot) throw Error('simulated file lock');
      unlink(file);
    };
    memory.append(keep, ' too');
    memory.remove(closed);
    assert.ok(!fs.existsSync(closedFile('.log')) && !fs.existsSync(closedFile('.commands.json')));
    // Model the gap independent of filesystem enumeration order.
    fs.rmSync(closedSlot, { force: true });
    assert.ok(fs.existsSync(lockedSlot));
    assert.match(memory.status().error, /重启/);
    memory.append(closed, 'late output');
    memory.command({ id: closed, command: 'late command' });
    memory.flush();
    assert.ok(!fs.existsSync(closedSlot));
    memory = new TerminalMemory(closing, codec);
    assert.deepEqual(memory.list(project).terminals, []);
    assert.equal(memory.status().blocked, false);
    assert.equal(memory.status().enabled, true);
    assert.match(memory.status().error, /重启/);
    assert.throws(() => memory.open({ id: closed, project, cwd: project }), /重启/);
    assert.equal(memory.list(fixture).terminals[0].output, 'keep this too');
  } finally { fs.unlinkSync = unlink; }
  memory = new TerminalMemory(closing, codec);
  assert.equal(memory.status().error, '');
  assert.deepEqual(memory.list(project).terminals, []);
  assert.equal(fs.readdirSync(closing).some(name => name.startsWith(closed + '.')), false);
  const survivor = memory.list(fixture);
  assert.equal(survivor.activeId, keep);
  assert.ok(survivor.open && survivor.tiled);
  assert.deepEqual(survivor.terminals[0].commands, ['keep command']);
  assert.equal(survivor.terminals[0].output, 'keep this too');
  assert.ok(memory.status().legacy && fs.existsSync(staleIndex), 'Old shared backups need an explicit clear');

  // Clear-all can also finish a pending close, while recording stays paused.
  memory.setRecording(false);
  memory.open({ id: closed, project, cwd: project });
  fs.mkdirSync(closedFile('.log'));
  memory.remove(closed);
  fs.rmdirSync(closedFile('.log'));
  memory.clearHistory(true);
  memory = new TerminalMemory(closing, codec);
  assert.deepEqual(memory.list(project).terminals, []);
  assert.deepEqual(memory.list(fixture).terminals.map(r => r.id), [keep]);
  assert.equal(memory.status().enabled, false);
  assert.equal(memory.status().legacy, false);
  assert.ok(!fs.existsSync(staleIndex));

  const damaged = path.join(fixture, 'damaged');
  fs.mkdirSync(damaged);
  const oldOutput = path.join(damaged, randomUUID() + '.log');
  fs.writeFileSync(oldOutput, 'prior plaintext');
  fs.writeFileSync(path.join(damaged, 'index.json'), '{broken');
  memory = new TerminalMemory(damaged, codec); open('damaged');
  memory.append('damaged', 'never save'); memory.flush();
  assert.equal(memory.status().blocked, true);
  assert.equal(memory.status().legacy, true, 'Invalid index cannot hide existing plaintext');
  assert.equal(fs.readFileSync(oldOutput, 'utf8'), 'prior plaintext');
  assert.equal(fs.readFileSync(memory.file, 'utf8'), '{broken');
  assert.equal(fs.existsSync(path.join(damaged, 'damaged.0.log.enc')), false);

  memory = new TerminalMemory(directory, codec);
  memory.list(project);
  fs.mkdirSync(log); // A directory in place of the log reproduces failed disk writes on all platforms.
  let warnings = 0;
  memory.onError = () => warnings++;
  memory.append('rolling', 'failed write'); memory.flush();
  assert.equal(memory.status().enabled, false);
  assert.equal(warnings, 1);
  assert.throws(() => memory.clearHistory(true), /部分日志/);
  memory = new TerminalMemory(directory, codec);
  assert.equal(memory.status().enabled, false, 'Interrupted clear must not resume playback after restart');
  assert.equal(memory.status().blocked, false, 'User must be able to retry an interrupted clear');
  assert.equal(memory.setRecording(true).enabled, false);
  fs.rmdirSync(log);
  memory.clearHistory(true);
  memory.append('rolling', 'fresh'); memory.flush();
  assert.equal(memory.list(project).terminals[0].output, 'fresh');
  assert.ok(!fs.readFileSync(log).includes('fresh'));

  const unavailable = path.join(fixture, 'unavailable');
  memory = new TerminalMemory(unavailable, { seal: () => null, unseal: () => null });
  assert.equal(memory.status().blocked, true);
  assert.equal(memory.status().legacy, false, 'No plaintext notice for an empty directory');
  open('disabled'); memory.command({ id: 'disabled', command: 'echo secret' });
  memory.append('disabled', 'secret'); memory.flush();
  assert.deepEqual(fs.readdirSync(unavailable), [], 'No plaintext fallback without OS encryption');
  const oldIndex = JSON.stringify({ terminals: [{ ...old, commands: ['prior command'] }] });
  fs.writeFileSync(memory.file, oldIndex);
  memory = new TerminalMemory(unavailable, { seal: () => null, unseal: () => null });
  assert.ok(memory.status().blocked && memory.status().legacy, 'A failed first migration still warns about the plaintext index');
  assert.equal(fs.readFileSync(memory.file, 'utf8'), oldIndex);
  fs.writeFileSync(path.join(unavailable, 'index.json.tmp'), 'old commands');
  fs.writeFileSync(memory.file, fs.readFileSync(path.join(directory, 'index.json')));
  memory = new TerminalMemory(unavailable, { ...codec, unseal: () => null });
  assert.ok(memory.status().blocked && memory.status().legacy, 'Unwrapping failure cannot hide an old plaintext backup');
  assert.throws(() => memory.clearHistory(true), /解密/);
  assert.equal(fs.readFileSync(path.join(unavailable, 'index.json.tmp'), 'utf8'), 'old commands');
  const originalIndex = fs.readFileSync(path.join(directory, 'index.json'));
  const originalLog = fs.readFileSync(log);
  for (const unseal of [() => null, () => Buffer.alloc(32).toString('base64'), () => { throw Error('sensitive'); }]) {
    memory = new TerminalMemory(directory, { ...codec, unseal });
    assert.equal(memory.status().blocked, true);
    assert.doesNotMatch(memory.status().error, /sensitive/);
    open('other2'); memory.view({ project, open: true }); memory.flush();
    assert.throws(() => memory.clearHistory(true), /解密/);
    assert.deepEqual(fs.readFileSync(memory.file), originalIndex);
    assert.deepEqual(fs.readFileSync(log), originalLog);
  }
  const tampered = Buffer.from(originalLog);
  tampered[tampered.length - 1] ^= 1;
  fs.writeFileSync(log, tampered);
  memory = new TerminalMemory(directory, codec);
  assert.equal(memory.list(project).terminals[0].output, '');
  assert.equal(memory.status().blocked, true);
  memory.append('rolling', 'do not replace'); memory.remove('rolling'); memory.flush();
  assert.deepEqual(fs.readFileSync(memory.file), originalIndex);
  assert.deepEqual(fs.readFileSync(log), tampered);

  // Replay the same controls across every possible two-chunk boundary.
  // ESC c in a string is literal, while a standalone reset scrolls the screen.
  const sequence = '前\x1b]0;title\x1bc\x07\x1bPtext\x1bc\x1b\\\x1b\x1bc后';
  for (let boundary = 0; boundary <= sequence.length; boundary++) {
    const writes = [];
    const history = preserveTerminalHistory({ rows: 4, buffer: { active: { type: 'normal', cursorY: 0 } },
      parser: { registerCsiHandler: () => ({ dispose() {} }) },
      write(data, done) { writes.push(data); done(); },
    });
    history.write(sequence.slice(0, boundary));
    history.write(sequence.slice(boundary));
    assert.equal(writes.join(''), '前\x1b]0;title\x1bc\x07\x1bPtext\x1bc\x1b\\\x1b\x1b[r\x1b[4;1H\r\n\x1b[H\x1b[0m后');
    history.dispose();
  }
  console.log('PASS encrypted terminal restore, tamper and key failures, rotation, bounded history, pause, clear, interrupted tab removal, legacy data and disk failures');
} finally {
  if (path.dirname(path.resolve(fixture)) !== path.resolve(os.tmpdir()) || !path.basename(fixture).startsWith('halo-terminal-memory-')) throw Error('Unsafe fixture cleanup');
  fs.rmSync(fixture, { recursive: true, force: true });
}
