import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createArtifactFileInspector } from '../src/main/artifact-files.mjs';
import { registerWorkspaceIpc } from '../src/main/ipc/media-and-workspace.mjs';
import { isInsideWorkspace } from '../src/main/workspace-path.mjs';
import { checkDeliveryFiles, alternateLinkPath } from '../src/renderer/js/delivery-links.mjs';
import { localFilePath, replyArtifacts } from '../src/renderer/js/artifacts.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-artifact-files-'));
const video = Buffer.from('fixture-video-content-A');
const digest = value => createHash('sha256').update(value).digest('hex');
try {
  const files = ['original.mp4', 'final.webm', 'different.mp4', 'image.png', 'audio.mp3'];
  for (const name of files) fs.writeFileSync(path.join(root, name), name === 'different.mp4' ? Buffer.from('fixture-video-content-B') : video);
  let reads = 0;
  const inspect = createArtifactFileInspector({ readStream: file => { reads++; return fs.createReadStream(file); } });
  const call = (name, options) => inspect(name, path.join(root, name), options);
  assert.equal(await call('original.mp4'), 'original.mp4');
  assert.deepEqual(await call('audio.mp3', { mediaMetadata: true }), { file: 'audio.mp3', bytes: video.length });
  assert.deepEqual(await call('original.mp4', { mediaMetadata: true }), { file: 'original.mp4', bytes: video.length });
  assert.deepEqual(await call('image.png', { fileMetadata: true }), { file: 'image.png', bytes: video.length });
  fs.writeFileSync(path.join(root, 'report.docx'), 'document');
  assert.deepEqual(await call('report.docx', { fileMetadata: true }), { file: 'report.docx', bytes: 8 });
  assert.equal(reads, 0, 'Metadata-only calls must not read media content');
  const original = await call('original.mp4', { videoHashes: true });
  assert.deepEqual(original, { file: 'original.mp4', bytes: video.length, sha256: digest(video) });
  const final = await call('final.webm', { videoHashes: true, mediaMetadata: true });
  assert.equal(final.sha256, original.sha256, 'Byte-identical copies must have the same identity across filenames');
  const different = await call('different.mp4', { videoHashes: true });
  assert.equal(different.bytes, original.bytes);
  assert.notEqual(different.sha256, original.sha256, 'Equal size must not imply the same video');
  const before = reads;
  assert.deepEqual(await call('original.mp4', { videoHashes: true }), original);
  assert.equal(reads, before, 'An unchanged file must reuse its hash');
  assert.deepEqual(await call('image.png', { imageHashes: true, mediaMetadata: true }), { file: 'image.png', sha256: digest(video) });
  assert.equal(await call('missing.mp4', { videoHashes: true }), null);
  assert.equal(await inspect('directory', root, { videoHashes: true }), null);

  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  const handlers = new Map();
  registerWorkspaceIpc({
    bridge: { cwd: project }, handle: (name, handler) => handlers.set(name, handler),
    isInsideProject: file => isInsideWorkspace(project, file),
  });
  const handler = handlers.get('halo:artifact-files');
  const calls = [];
  const probe = async (files, options) => {
    calls.push(files);
    return { ok: true, data: await handler(files, options) };
  };
  const check = files => checkDeliveryFiles(files, new Set(files), {}, probe);
  const outside = path.join(root, 'image.png');
  const missingOutside = path.join(root, 'unknown.png');
  const escape = path.join(project, 'escape');
  const externalDir = path.join(root, 'other');
  fs.mkdirSync(externalDir);
  fs.writeFileSync(path.join(externalDir, 'test.md'), 'private');
  fs.symlinkSync(externalDir, escape, process.platform === 'win32' ? 'junction' : 'dir');
  const denied = [outside, missingOutside, project, path.join(escape, 'test.md'), path.join(escape, 'gone.md')];
  assert.deepEqual(await handler(denied), []);
  const statuses = await check(denied);
  assert.deepEqual([...statuses.values()].map(row => row.status), ['outside', 'outside', 'directory', 'unavailable', 'unavailable']);
  assert.ok([...statuses.values()].every(row => !('bytes' in row)));
  assert.equal(calls.length, 1);

  const report = localFilePath('图 (1).pdf', project);
  const encoded = localFilePath(encodeURIComponent('图 (1).pdf') + '#page=1', project);
  fs.writeFileSync(report, 'report');
  assert.equal((await check([encoded])).get(encoded).file, report);
  fs.writeFileSync(encoded, 'literal');
  assert.equal((await check([encoded])).get(encoded).bytes, 7, 'Prefer an exact percent/hash filename');
  assert.equal(alternateLinkPath('output/%2e%2e/%2F/%5c/%00.png'), 'output/%2e%2e/%2F/%5c/%00.png');
  assert.equal(alternateLinkPath('output/100%25%2520.png'), 'output/100%%20.png');
  assert.equal(alternateLinkPath('app.js:12:5'), 'app.js');
  assert.equal(localFilePath('file:///C:/demo/海报.png', ''), 'C:/demo/海报.png');
  assert.equal(localFilePath('/C:/demo/海报.png', ''), 'C:/demo/海报.png');
  assert.equal(localFilePath('file://server/share/test.png', project), null);
  assert.equal(localFilePath('//server/share/test.png', project), null);
  assert.deepEqual(replyArtifacts('[图](图 (1).pdf)', project), [report]);
  assert.deepEqual(replyArtifacts('~~~md\n[示例](图.pdf)\n~~~', project), []);
  const batch = Array.from({ length: 101 }, (_, i) => 'unknown-' + i + '.md');
  assert.equal((await check(batch)).size, 101);
  assert.deepEqual(calls.slice(-2).map(files => files.length), [100, 1]);
  await assert.rejects(checkDeliveryFiles([report], new Set(), {}, async () => ({ ok: false, error: 'IPC failure' })), /IPC failure/);

  const originalFile = path.join(root, 'original.mp4');
  fs.writeFileSync(originalFile, Buffer.from('fixture-video-content-C'));
  const future = new Date(Date.now() + 10000); fs.utimesSync(originalFile, future, future);
  assert.equal((await call('original.mp4', { videoHashes: true })).sha256, digest(Buffer.from('fixture-video-content-C')), 'Same-size overwrite must invalidate the cache');

  // Inject timestamp snapshots to exercise ctime and mtime independently on
  // every host, without relying on the filesystem's timestamp precision.
  let snapshot = { dev: 1, ino: 2, size: video.length, mtimeMs: 10, ctimeMs: 10, isFile: () => true };
  let fakeReads = 0;
  const inspectSnapshots = createArtifactFileInspector({ statFile: async () => ({ ...snapshot }),
    readStream: async function* () { fakeReads++; yield video; } });
  await inspectSnapshots('snapshot.mp4', 'snapshot.mp4', { videoHashes: true });
  await inspectSnapshots('snapshot.mp4', 'snapshot.mp4', { videoHashes: true });
  assert.equal(fakeReads, 1);
  snapshot = { ...snapshot, ctimeMs: 11 };
  await inspectSnapshots('snapshot.mp4', 'snapshot.mp4', { videoHashes: true });
  assert.equal(fakeReads, 2, 'ctime-only changes must invalidate the hash');
  snapshot = { ...snapshot, mtimeMs: 11 };
  await inspectSnapshots('snapshot.mp4', 'snapshot.mp4', { videoHashes: true });
  assert.equal(fakeReads, 3, 'mtime-only changes must invalidate the hash');
  snapshot = { ...snapshot, size: video.length + 1 };
  assert.equal((await inspectSnapshots('snapshot.mp4', 'snapshot.mp4', { videoHashes: true })).sha256, undefined, 'A partial/changing read must not identify a complete file');

  let boundedReads = 0;
  const bounded = createArtifactFileInspector({ maxCacheEntries: 2,
    readStream: file => { boundedReads++; return fs.createReadStream(file); } });
  for (const name of ['original.mp4', 'final.webm', 'different.mp4', 'original.mp4']) await bounded(name, path.join(root, name), { videoHashes: true });
  assert.equal(boundedReads, 4, 'The oldest entry must be evicted when the cache reaches its limit');
  let failedReads = 0;
  const failed = createArtifactFileInspector({ readStream: () => { failedReads++; throw Error('fixture read failure'); } });
  for (let i = 0; i < 2; i++) assert.deepEqual(await failed('final.webm', path.join(root, 'final.webm'), { videoHashes: true }), { file: 'final.webm', bytes: video.length });
  assert.equal(failedReads, 2, 'A failed read must leave the file visible and allow a later retry');

  const oversized = createArtifactFileInspector({ statFile: async () => ({ ...snapshot, size: 512 * 1024 * 1024 + 1 }),
    readStream: () => { throw Error('Must not read oversized videos'); } });
  assert.deepEqual(await oversized('large.mp4', 'large.mp4', { videoHashes: true }), { file: 'large.mp4', bytes: 512 * 1024 * 1024 + 1 });
  let changingStat = 0;
  const changing = createArtifactFileInspector({ statFile: async () => ({ ...snapshot, size: video.length, ctimeMs: changingStat++ }),
    readStream: async function* () { yield video; } });
  assert.equal((await changing('changing.mp4', 'changing.mp4', { videoHashes: true })).sha256, undefined, 'Do not cache a file that changes during streaming');
  console.log('PASS artifact file fingerprints, copied and distinct videos, metadata compatibility, cache invalidation/eviction and safe read failures');
} finally {
  assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
  assert.ok(path.basename(root).startsWith('halo-artifact-files-'));
  fs.rmSync(root, { recursive: true, force: true });
}
