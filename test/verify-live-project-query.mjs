import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { projectQueryTools, runProjectQuery } from '../src/main/live/live-project-query.mjs';

const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'halo-project-query-'));
const root = path.join(fixture, 'workspace');
const run = (name, args, signal) => runProjectQuery(root, name, args, signal);
const read = (file, startLine = 1) => run('project_read', { path: file, startLine });
const write = (file, data) => fs.writeFile(path.join(root, file), data);
try {
  assert.deepEqual(projectQueryTools.map(tool => tool.name), ['project_list', 'project_find', 'project_read']);
  for (const tool of projectQueryTools) {
    assert.ok(tool.description && tool.parameters.properties.path);
    assert.equal(tool.parameters.additionalProperties, false);
  }
  for (const dir of ['src/widgets', '.git', 'node_modules', 'secrets']) {
    await fs.mkdir(path.join(root, dir), { recursive: true });
  }
  await write('README.md', '\ufeff项目\r\n开发步骤\r\nnpm test');
  await write('src/widgets/按钮.tsx', 'export const Label = "确定";');
  await write('src/start.mjs', '运行');
  const hidden = ['.git/config.txt', '.env', '.env.local', 'node_modules/test.js', 'secrets/note.md',
    'credentials.json', 'config.KEY.json', 'token.txt', 'accessToken.json', 'clientSecret.json', 'sk-fake-value.md',
    'service-account.json', 'photo.png', 'private.pem'];
  for (const file of hidden) await write(file, 'hidden-only');
  assert.equal(await run('project_list', {}), 'README.md\nsrc/');
  assert.equal(await run('project_list', { path: './src/' }), 'src/start.mjs\nsrc/widgets/');
  assert.equal(await run('project_find', { query: 'Md' }), 'README.md');
  assert.equal(await run('project_find', { path: 'src', query: '按钮' }), 'src/widgets/按钮.tsx');
  assert.equal(await run('project_find', { query: 'hidden' }), '');
  assert.equal(await read('README.md', 2), '开发步骤\nnpm test');
  assert.equal(await read('src\\widgets\\按钮.tsx'), 'export const Label = "确定";');
  assert.equal(await fs.readFile(path.join(root, 'README.md'), 'utf8'), '\ufeff项目\r\n开发步骤\r\nnpm test');

  for (const [name, args] of [['write', {}], ['project_list', []], ['project_list', null], ['project_read', {}],
    ['project_find', {}], ['project_find', { query: '' }], ['project_find', { query: 'x'.repeat(129) }],
    ['project_list', { path: 12 }], ['project_read', { path: 'README.md', write: true }]]) {
    await assert.rejects(run(name, args));
  }
  for (const start of [0, -1, 1.25, '1', 99999]) await assert.rejects(read('README.md', start));
  for (const file of [...hidden, '../outside.txt', 'src/../../outside.txt', 'src/..\\README.md', 'C:\\Windows\\x.txt',
    '/outside.txt', '\\\\host\\share\\x.txt', 'C:outside.txt', 'README.md:ads.txt', 'CON.txt', 'NUL.txt', 'NUL',
    'CON .txt', 'conout$.txt', 'folder./a.txt', 'src//start.mjs', 'x\0y.txt', 'README~1.md',
    'folder/'.repeat(17) + 'a.txt', 'x'.repeat(513)]) {
    await assert.rejects(read(file));
  }
  await assert.rejects(run('project_list', { path: '..' }));
  await assert.rejects(run('project_find', { path: '.git', query: 'config' }));
  await assert.rejects(runProjectQuery('.', 'project_list', {}));
  await assert.rejects(read('missing.txt'), error => !error.message.includes(fixture));

  await fs.writeFile(path.join(fixture, 'outside.txt'), 'outside-only');
  await fs.symlink(fixture, path.join(root, 'escape'), 'junction');
  await fs.link(path.join(fixture, 'outside.txt'), path.join(root, 'hard.txt'));
  await assert.rejects(read('hard.txt'));
  await assert.rejects(read('escape/outside.txt'));
  await assert.rejects(run('project_list', { path: 'escape' }));
  await assert.rejects(runProjectQuery(path.join(root, 'escape'), 'project_list', {}));
  assert.equal(await run('project_find', { query: 'outside' }), '');
  if (process.platform !== 'win32') {
    await fs.symlink('README.md', path.join(root, 'alias.md'));
    await assert.rejects(read('alias.md'));
    assert.equal(await run('project_find', { query: 'alias' }), '');
  }
  for (const content of [Buffer.of(0, 1, 2), Buffer.of(0xc3, 0x28), '-----BEGIN OPENSSH PRIVATE KEY-----',
    'x'.repeat(256 * 1024 + 1)]) {
    await write('unsafe.txt', content);
    await assert.rejects(read('unsafe.txt'));
  }
  await write('config.json', ['safe', 'apiKey = "fake-value-1"', 'AWS_SECRET_ACCESS_KEY=fake-value-2',
    'Authorization: Bearer fake-value-3', 'https://us:fake-value-4@localhost/path', 'sk-fake-value-5',
    'github_pat_fake_value_6', 'AKIAABCDEFGHIJKLMNOP'].join('\n'));
  assert.match(await read('config.json'), /^safe/);
  assert.doesNotMatch(await read('config.json', 2), /fake|AKIA/);
  await write('long.txt', '文'.repeat(9000));
  const text = await read('long.txt');
  assert.ok(text.length <= 6000 && text.includes('截断'));
  await fs.mkdir(path.join(root, 'many'));
  for (let i = 0; i < 90; i++) await write('many/' + i + '.txt', 'one');
  const files = await run('project_find', { path: 'many', query: '.txt' });
  assert.ok(files.length <= 6000 && files.includes('截断'));
  await assert.rejects(run('project_list', {}, AbortSignal.abort()), { name: 'AbortError' });
  const controller = new AbortController();
  const pending = run('project_find', { query: '.txt' }, controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
} finally {
  await fs.rm(fixture, { recursive: true, force: true });
}
console.log('PASS bounded read-only project queries, containment, secret filtering and cancellation');
