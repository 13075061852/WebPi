import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { blake2b } from '@noble/hashes/blake2.js';
import { installerArchiveTool } from './installer-archive.mjs';

const require = createRequire(import.meta.url);
const asar = require('@electron/asar');
const run = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hash = data => createHash('sha256').update(data).digest('hex');
// The same payload paths are required for local candidate reuse and NSIS verification.
export const nativeEnginePaths = Object.freeze({
  desktopEngine: path.join('resources', 'desktop-tools', 'halo-desktop.exe'),
  workspaceEngine: path.join('resources', 'desktop-tools', 'halo-workspace.exe'),
});
async function hashFile(file) {
  const digest = createHash('sha256');
  for await (const part of fs.createReadStream(file)) digest.update(part);
  return digest.digest('hex');
}

export async function verifyNativeEngines(payloadDirectory, unpackedDirectory) {
  const engines = {};
  for (const [key, relative] of Object.entries(nativeEnginePaths)) {
    const installed = path.join(payloadDirectory, relative);
    const built = path.join(unpackedDirectory, relative);
    for (const file of [installed, built]) {
      const info = fs.lstatSync(file, { throwIfNoEntry: false });
      assert.ok(info?.isFile() && info.size > 0, 'Missing or empty native engine: ' + file);
    }
    const sha256 = await hashFile(installed);
    assert.equal(sha256, await hashFile(built), 'Installer contains a stale native engine: ' + relative);
    engines[key] = { sha256 };
  }
  return engines;
}

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name);
    if (file === path.join(root, 'assets', 'themes') || file === path.join(root, 'assets', 'icon.png')) return [];
    return entry.isDirectory() ? sourceFiles(file) : entry.isFile() && !/\.(?:map|d\.(?:ts|mts|cts))$/.test(file) ? [file] : [];
  });
}

// Check the actual bytes every differential-download chunk identifies. A valid
// gzip/JSON file alone cannot establish that a blockmap belongs to this EXE.
async function verifyBlockmap(executable, blockmap, expected) {
  const map = JSON.parse(gunzipSync(fs.readFileSync(blockmap)));
  assert.equal(map.version, '2', 'Unsupported blockmap version');
  assert.equal(map.files?.length, 1, 'NSIS blockmap must describe the whole installer');
  const chunks = map.files[0];
  assert.equal(chunks.offset, 0);
  assert.equal(chunks.sizes?.length, chunks.checksums?.length);
  assert.ok(chunks.sizes.length > 0);
  const sha512 = createHash('sha512'), sha256 = createHash('sha256');
  const handle = await fs.promises.open(executable, 'r');
  let position = 0;
  try {
    for (let index = 0; index < chunks.sizes.length; index++) {
      const size = chunks.sizes[index];
      assert.ok(Number.isSafeInteger(size) && size > 0 && size <= 32768, `Invalid chunk ${index} size`);
      const buffer = Buffer.allocUnsafe(size);
      let read = 0;
      while (read < size) {
        const { bytesRead } = await handle.read(buffer, read, size - read, position + read);
        assert.ok(bytesRead > 0, `Installer ends inside blockmap chunk ${index}`);
        read += bytesRead;
      }
      const checksum = Buffer.from(blake2b(buffer, { dkLen: 18 })).toString('base64');
      assert.equal(checksum, chunks.checksums[index], `Blockmap chunk ${index} does not match the EXE`);
      sha512.update(buffer); sha256.update(buffer);
      position += size;
    }
  } finally { await handle.close(); }
  assert.equal(position, fs.statSync(executable).size, 'Blockmap must cover every installer byte');
  assert.equal(position, expected.size, 'latest.yml size must match the installer');
  assert.equal(sha512.digest('base64'), expected.sha512, 'latest.yml SHA-512 must match the installer');
  return { sha256: sha256.digest('hex'), size: position, chunks: chunks.sizes.length };
}

export async function verifyReleaseArtifacts({ directory = path.join(root, 'dist'), tag = process.env.GITHUB_REF_TYPE === 'tag' ? process.env.GITHUB_REF_NAME : undefined, stageDirectory = process.env.HALO_PACKAGE_STAGE, testBuildVersion, reportDirectory = path.join(root, 'test', 'results') } = {}) {
  assert.equal(process.platform, 'win32', 'Verify the Windows installer on Windows');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (tag) assert.equal(tag, `v${manifest.version}`, 'Release tag must match source version');
  if (testBuildVersion) {
    assert.match(testBuildVersion, /^\d+\.\d+\.\d+-test\.\d+$/, 'Use an explicit test version');
    assert.ok(!tag, 'A test installer must not be verified as a tagged release');
    manifest.version = testBuildVersion;
  }
  const updateFile = path.join(directory, 'latest.yml');
  const update = parse(fs.readFileSync(updateFile, 'utf8'));
  assert.equal(update.version, manifest.version, 'Update manifest must match source version');
  assert.equal(update.files?.length, 1, 'Expected one Windows x64 installer');
  const entry = update.files[0];
  assert.match(entry.url, /^[A-Za-z0-9][A-Za-z0-9 ._-]*\.exe$/, 'Installer URL must be a local safe filename');
  assert.equal(path.basename(entry.url), entry.url);
  assert.equal(update.path, entry.url, 'Both update paths must name the same asset');
  assert.equal(update.sha512, entry.sha512, 'Both update hashes must agree');
  assert.ok(Number.isSafeInteger(entry.size) && entry.size > 0);
  assert.ok(Number.isFinite(Date.parse(update.releaseDate)), 'Update release date is invalid');
  const executable = path.join(directory, entry.url), blockmap = `${executable}.blockmap`;
  assert.ok(fs.statSync(executable).isFile());
  assert.ok(fs.statSync(blockmap).isFile());
  const result = await verifyBlockmap(executable, blockmap, entry);
  console.log(`PASS installer SHA-512, size and ${result.chunks} differential chunks`);

  // Extract only the application archive from the installer. Never run the
  // installer, alter the registered installation, or read a user's account data.
  const tempRoot = path.join(root, 'tmp');
  fs.mkdirSync(tempRoot, { recursive: true });
  const temp = fs.mkdtempSync(path.join(tempRoot, 'release-verify-'));
  try {
    const sevenZip = installerArchiveTool(temp);
    const extract = args => run(sevenZip, ['x', '-y', '-bso0', '-bsp0', ...args], { windowsHide: true, timeout: 180000, maxBuffer: 2 * 1024 * 1024 });
    await extract([executable, '-o' + temp, '$PLUGINSDIR\\halo-installer-ui.dll']);
    const nativeUi = path.join(temp, '$PLUGINSDIR', 'halo-installer-ui.dll');
    assert.ok(fs.existsSync(nativeUi), 'Installer native UI DLL is missing');
    const nativeUiHash = await hashFile(nativeUi);
    assert.equal(nativeUiHash, await hashFile(path.join(root, 'build', 'installer-window.dll')),
      'Installer contains a stale native UI DLL');
    console.log('PASS installer contains the current native UI DLL');
    await extract([executable, '-o' + temp, '$PLUGINSDIR\\app-64.7z']);
    const payload = path.join(temp, '$PLUGINSDIR', 'app-64.7z');
    assert.ok(fs.existsSync(payload), 'Installer application payload is missing');
    const payloadDirectory = stageDirectory ? path.resolve(stageDirectory) : path.join(temp, 'payload');
    if (stageDirectory) {
      const relative = path.relative(root, payloadDirectory);
      assert.ok(relative.startsWith('..' + path.sep) || path.isAbsolute(relative), 'Stage the release outside the checkout to prevent dependency fallback');
      assert.ok(!fs.existsSync(payloadDirectory), 'Use a new empty staging path, never an installed app directory');
      fs.mkdirSync(payloadDirectory, { recursive: true });
    }
    await extract([payload, '-o' + payloadDirectory, ...(stageDirectory ? [] : ['resources\\app.asar', 'resources\\desktop-tools\\*'])]);
    const tools = path.join(payloadDirectory, 'resources', 'desktop-tools');
    assert.deepEqual(fs.readdirSync(tools).sort(), Object.values(nativeEnginePaths).map(file => path.basename(file)).sort(),
      'Unexpected extra files in installer desktop-tools');
    const engines = await verifyNativeEngines(payloadDirectory, path.join(directory, 'win-unpacked'));
    console.log('PASS installer contains the tested desktop and workspace engines');
    const archive = path.join(payloadDirectory, 'resources', 'app.asar');
    assert.ok(fs.existsSync(archive), 'Installed application ASAR is missing');
    const builtArchive = path.join(directory, 'win-unpacked', 'resources', 'app.asar');
    assert.equal(await hashFile(archive), await hashFile(builtArchive), 'Installer payload differs from the tested unpacked app');
    const allowedRoots = new Set(['src', 'assets', 'node_modules', 'package.json']);
    const entries = asar.listPackage(archive).map(file => file.replaceAll('\\', '/').replace(/^\//, ''));
    assert.ok(!entries.some(file => /(^|\/)node_modules\/@microsoft\/winappcli(?:\/|$)/i.test(file)),
      'Removed desktop dependency must not be archived');
    for (const file of ['node_modules/cloudflare/index.js', 'node_modules/cloudflare/shims/web.js']) {
      assert.ok(entries.includes(file), 'Missing Cloudflare runtime: ' + file);
      assert.ok(!asar.statFile(archive, path.normalize(file)).unpacked, 'SDK must load from ASAR: ' + file);
    }
    assert.ok(!entries.some(file => /^node_modules\/(?:cloudflare|openai|@anthropic-ai\/sdk)\/src\/.*\.ts$/.test(file)),
      'Uncompiled SDK sources were packaged');
    const looseFiles = entries.filter(file => {
      const info = asar.statFile(archive, path.normalize(file));
      return info.unpacked && !info.files;
    }).length;
    console.log(`PASS archived Cloudflare SDK and runtime filters; ${looseFiles} external ASAR files`);
    assert.ok(!entries.some(file => file.startsWith('assets/themes/')), 'Local theme originals must not be packaged');
    for (const dependency of ['docx-preview', 'pptx-preview', 'echarts', 'zrender']) {
      assert.ok(!entries.some(file => file.startsWith(`node_modules/${dependency}/`)), `Build-only preview dependency was packaged: ${dependency}`);
    }
    assert.ok(!entries.some(file => file.startsWith('node_modules/pdfkit/.yarn/')), 'PDFKit development tools must not be packaged');
    for (const file of ['docx-preview.min.js', 'pptx-preview.umd.js', 'exceljs.min.js', 'jszip.min.js']) {
      assert.ok(entries.includes(`src/renderer/vendor/office/${file}`), `Missing bundled preview: ${file}`);
    }
    for (const file of entries) assert.ok(allowedRoots.has(file.split('/')[0]), `Unexpected packaged path: ${file}`);
    const packaged = JSON.parse(asar.extractFile(archive, 'package.json').toString('utf8'));
    assert.equal(packaged.version, manifest.version, 'Installer contains stale application version');
    if (testBuildVersion) {
      assert.equal(packaged.name, 'pi-halo-test');
      assert.equal(packaged.haloTestBuild, true, 'Test installer must isolate its app profile');
    }
    assert.equal(packaged.main, manifest.main, 'Installer entrypoint differs from source');
    assert.ok(entries.includes(manifest.main), 'Installer main entrypoint is missing');
    let checkedSources = 0;
    for (const file of [...sourceFiles(path.join(root, 'src')), ...sourceFiles(path.join(root, 'assets'))]) {
      const relative = path.relative(root, file).replaceAll(path.sep, '/');
      assert.equal(hash(asar.extractFile(archive, path.normalize(relative))), hash(fs.readFileSync(file)), `Installer contains stale source: ${relative}`);
      checkedSources++;
    }
    const report = {
      version: manifest.version, verifiedAt: new Date().toISOString(),
      executable: { file: entry.url, ...result },
      blockmap: { file: path.basename(blockmap), sha256: await hashFile(blockmap) },
      latest: { file: 'latest.yml', sha256: await hashFile(updateFile) },
      nativeUi: { sha256: nativeUiHash },
      ...engines,
      archive: { sha256: await hashFile(archive), entries: entries.length, checkedSources, looseFiles },
      assets: [entry.url, path.basename(blockmap), 'latest.yml'],
      ...(stageDirectory ? { stagedExe: path.join(payloadDirectory, testBuildVersion ? 'Pi Halo Test.exe' : 'Pi Halo.exe') } : {}),
    };
    fs.mkdirSync(reportDirectory, { recursive: true });
    fs.writeFileSync(path.join(reportDirectory, testBuildVersion ? 'test-installer-artifacts.json' : 'release-artifacts.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(`PASS installer payload version ${manifest.version}, allowed archive roots and ${checkedSources} current source files`);
    return report;
  } finally {
    const resolved = path.resolve(temp);
    assert.equal(path.dirname(resolved), path.resolve(tempRoot));
    assert.ok(path.basename(resolved).startsWith('release-verify-'));
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await verifyReleaseArtifacts(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
