import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { listBuiltinSkills, builtinDeliveryPolicy, filterBuiltinSkills } from '../src/main/builtin-skills.mjs';
import { videoSubtitlesTool, resolveSubtitleScript } from '../src/main/video/video-subtitles.mjs';
import { createArtifactFileInspector } from '../src/main/artifact-files.mjs';
import { readEditableFile } from '../src/main/text-file-editor.mjs';
import { artifactPath, replyArtifacts } from '../src/renderer/js/artifacts.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const { createPackageWithOptions } = require('@electron/asar');
const { runtimeAssetUnpackPatterns } = require('../build/prepare-package.cjs');
const skillRoot = path.join(root, 'assets/skills/halo-video-subtitles');
const catalog = listBuiltinSkills().find(skill => skill.name === 'halo-video-subtitles');
assert.ok(catalog?.enabled);
assert.equal(catalog.title, '视频中文字幕');
const settings = { disabledBuiltinSkills: ['halo-video-subtitles'] };
assert.equal(listBuiltinSkills(settings).find(skill => skill.name === catalog.name).enabled, false);
const builtin = { name: catalog.name, filePath: path.join(skillRoot, 'SKILL.md') };
const external = { name: catalog.name, filePath: path.join(root, 'tmp/project/.pi/skills/halo-video-subtitles/SKILL.md') };
assert.deepEqual(filterBuiltinSkills({ skills: [builtin, external] }, settings).skills, [external]);
const policy = fs.readFileSync(path.join(root, 'assets/delivery-policy.md'), 'utf8');
assert.ok(policy.includes('`halo-video-subtitles`'));
const filteredPolicy = builtinDeliveryPolicy(policy, settings);
assert.ok(!filteredPolicy.includes('`halo-video-subtitles`'));
assert.ok(!filteredPolicy.includes('## 已有视频配字幕'), 'Disabling subtitle skill must remove its entire policy section');

assert.ok(fs.existsSync(resolveSubtitleScript()));
const subWork = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-subtitle-tool-'));
try {
  const tool = videoSubtitlesTool(subWork);
  const status = await tool.execute('st', { action: 'status' });
  assert.ok(status.details && typeof status.details.ffmpeg === 'string');
  const proj = path.join(subWork, 'project.json');
  const srt = path.join(subWork, '测试 字幕.srt');
  fs.writeFileSync(proj, JSON.stringify({ cues: [{ start: 0, end: 2.5, target: '测试原生字幕工具' }] }));
  const made = await tool.execute('mk', { action: 'make_srt', project: proj, output: srt });
  assert.equal(made.details.file, srt);
  const target = srt.replaceAll('\\', '/');
  assert.deepEqual(made.details.files.map(file => artifactPath(file, subWork)), [target], 'SRT tool output should become a delivery card');
  const inspect = createArtifactFileInspector();
  assert.deepEqual(await inspect(target, target, { fileMetadata: true }), { file: target, bytes: fs.statSync(srt).size });
  assert.match(readEditableFile(subWork, target).content, /00:00:00,000 --> 00:00:02,500\n测试原生字幕工具/);
  assert.deepEqual(replyArtifacts(`[字幕](<${target}>)\n**${srt}**`, subWork), [target]);
  assert.deepEqual(replyArtifacts('字幕：**C:\\项目\\字幕 1.SRT**', subWork), ['C:/项目/字幕 1.SRT']);
  assert.deepEqual(replyArtifacts('字幕：`output/中文.srt`', subWork), [artifactPath('output/中文.srt', subWork)]);
  assert.deepEqual(replyArtifacts('https://example.org/subtitles.srt', subWork), []);
  assert.equal(artifactPath('临时字幕.srt.tmp', subWork), null);
  assert.equal(await inspect(target, path.join(subWork, 'missing.srt'), { fileMetadata: true }), null);
  await assert.rejects(tool.execute('bad', { action: 'render', input: 'a.mp4' }), /必须指定/);
} finally {
  fs.rmSync(subWork, { recursive: true, force: true });
}

const { normalizeCues, makeSrt } = require('../assets/skills/halo-video-subtitles/scripts/subtitle.cjs');
assert.throws(() => normalizeCues([{start:0,end:2,text:'一'},{start:1,end:3,text:'二'}]), /overlapping/);
assert.throws(() => normalizeCues([{start:0,end:Number.NaN,text:'一'}]), /timing/);
assert.throws(() => normalizeCues([{start:0,end:2,text:'a\n\nb'}]), /text/);
assert.match(makeSrt({cues:[{start:0,end:2,target:'中文字幕'}]}), /00:00:00,000 --> 00:00:02,000\n中文字幕/);
assert.ok(!fs.existsSync(path.join(skillRoot, 'scripts/subtitle_video.py')), 'Heavy Python ASR helper must be removed');
assert.ok(!fs.existsSync(path.join(skillRoot, 'scripts/bootstrap.ps1')), 'Heavy installer must be removed');

// External Node processes cannot execute virtual files inside app.asar.
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-subtitle-asar-'));
try {
  const source = path.join(fixture, 'source');
  const relative = 'assets/skills/halo-video-subtitles/scripts/subtitle.cjs';
  fs.mkdirSync(path.dirname(path.join(source, relative)), { recursive: true });
  fs.copyFileSync(path.join(root, relative), path.join(source, relative));
  const archive = path.join(fixture, 'app.asar');
  assert.ok(runtimeAssetUnpackPatterns.includes('assets/skills/halo-video-subtitles/**'));
  // electron-builder's project-relative file sets differ from raw ASAR's
  // absolute file globs. Exercise the selected directory through unpackDir.
  const unpackDir = path.normalize(runtimeAssetUnpackPatterns[0].replace(/\/\*\*$/, ''));
  await createPackageWithOptions(source, archive, { unpackDir });
  assert.equal(fs.readFileSync(path.join(`${archive}.unpacked`, relative), 'utf8'),
    fs.readFileSync(path.join(root, relative), 'utf8'));
} finally {
  assert.equal(path.dirname(fixture), os.tmpdir());
  fs.rmSync(fixture, { recursive: true, force: true, maxRetries: 5 });
}
console.log('PASS lightweight subtitle catalog, SRT delivery and text preview, timeline validation, heavy-helper removal and physical ASAR scripts.');
