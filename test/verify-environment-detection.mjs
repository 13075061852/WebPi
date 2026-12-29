import assert from 'node:assert/strict';
import { detectEnvironment, refreshProcessPath } from '../src/main/environment/environment-detection.mjs';
import { EnvironmentManager } from '../src/main/environment/environment-manager.mjs';

const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const windowsKey = (value) => value.replace(/\//g, '\\').toLowerCase();

function windowsFixture({ env = {}, files = {}, directories = {}, persisted = {} } = {}) {
  const runs = [];
  const executables = new Map(Object.entries(files).map(([file, result]) => [windowsKey(file), result]));
  const installedDirectories = new Map(Object.entries(directories).map(([file, entries]) => [windowsKey(file), entries]));
  executables.set(windowsKey(powershell), { code: 0, stdout: JSON.stringify(persisted) });
  const options = {
    platform: 'win32',
    env: { SystemRoot: 'C:\\Windows', LOCALAPPDATA: 'C:\\Users\\Test\\AppData\\Local', Path: '', ...env },
    exists: (file) => executables.has(windowsKey(file)) || installedDirectories.has(windowsKey(file)),
    directories: (file) => installedDirectories.get(windowsKey(file)) || [],
    run: async (file, args, commandOptions) => {
      runs.push({ file, args, env: commandOptions.env });
      const result = executables.get(windowsKey(file));
      assert.ok(result, `Unexpected executable: ${file}`);
      if (result instanceof Error) throw result;
      return typeof result === 'function' ? result(args) : result;
    },
  };
  return { options, runs };
}

// WinGet can be present even when a customized PATH omits WindowsApps.
{
  const wingetPath = 'C:\\Users\\Test\\AppData\\Local\\Microsoft\\WindowsApps\\winget.exe';
  const fixture = windowsFixture({ env: { Path: 'C:\\Windows' }, files: { [wingetPath]: { code: 0, stdout: 'v1.12.470' } } });
  const original = { ...fixture.options.env };
  const result = await detectEnvironment(fixture.options);
  assert.equal(result.installer.available, true);
  assert.equal(result.installer.path, wingetPath);
  assert.deepEqual(fixture.options.env, original, 'Discovery must not repair PATH without the explicit configure action');
}

// Conventional installations outside PATH are repairable, but must not appear ready.
{
  const pythonRoot = 'C:\\Users\\Test\\AppData\\Local\\Programs\\Python';
  const pythonPath = `${pythonRoot}\\Python313\\python.exe`;
  const nodePath = 'C:\\Program Files\\nodejs\\node.exe';
  const gitPath = 'C:\\Program Files\\Git\\cmd\\git.exe';
  const fixture = windowsFixture({
    env: { Path: 'C:\\Windows', ProgramFiles: 'C:\\Program Files' },
    directories: { [pythonRoot]: ['Python313', 'unrelated'], [`${pythonRoot}\\Python313\\Scripts`]: [] },
    files: {
      [pythonPath]: { code: 0, stdout: JSON.stringify({ version: '3.13.5', path: pythonPath }) },
      [nodePath]: { code: 0, stdout: 'v24.20.0' },
      [gitPath]: { code: 0, stdout: 'git version 2.55.0.windows.1' },
    },
  });
  const result = await detectEnvironment(fixture.options);
  assert.deepEqual(result.tools.map((tool) => [tool.installed, tool.problem]), [[false, 'path'], [false, 'path'], [false, 'path']]);
  assert.deepEqual(result.tools[0].repairPaths, [`${pythonRoot}\\Python313`, `${pythonRoot}\\Python313\\Scripts`]);
  assert.deepEqual(result.tools.map((tool) => tool.path), [pythonPath, nodePath, gitPath]);
  // Simulate the explicit install flow applying the verified user PATH entries.
  fixture.options.env.Path += ';' + result.tools.flatMap((tool) => tool.repairPaths).join(';');
  assert.ok((await detectEnvironment(fixture.options)).tools.every((tool) => tool.installed));
}

// Portable Node installed by Halo is rediscovered after PATH loss; unknown folders are not executed.
{
  const local = 'D:\\Users\\环境 测试\\AppData\\Local';
  const root = `${local}\\Pi Halo\\environment`;
  const nodePath = `${root}\\node-v24.20.0-win-arm64\\node.exe`;
  const fixture = windowsFixture({
    env: { LOCALAPPDATA: local },
    directories: { [root]: ['node-v24.20.0-win-arm64', 'unrelated', '..\\escape'] },
    files: { [nodePath]: { code: 0, stdout: 'v24.20.0' } },
  });
  const result = await detectEnvironment(fixture.options);
  assert.equal(result.tools[1].problem, 'path');
  assert.equal(result.tools[1].path, nodePath);
  assert.deepEqual(result.tools[1].repairPaths, [`${root}\\node-v24.20.0-win-arm64`]);
}

// Store runtime discovery uses its package-specific alias, never the global Store placeholder.
{
  const aliases = 'C:\\Users\\Test\\AppData\\Local\\Microsoft\\WindowsApps';
  const packageName = 'PythonSoftwareFoundation.Python.3.13_qbz5n2kfra8p0';
  const pythonPath = `${aliases}\\${packageName}\\python.exe`;
  const fixture = windowsFixture({
    env: { Path: aliases }, directories: { [aliases]: [packageName, 'not-python'] },
    files: {
      [`${aliases}\\python.exe`]: () => assert.fail('Store acquisition placeholder was executed'),
      [pythonPath]: { code: 0, stdout: JSON.stringify({ version: '3.13.5', path: pythonPath }) },
    },
  });
  const tool = (await detectEnvironment(fixture.options)).tools[0];
  assert.equal(tool.problem, 'path');
  assert.equal(tool.path, pythonPath);
}

// A read-only Python check must disable both modern and legacy launcher auto-install.
{
  const pyPath = 'C:\\Users\\Test\\AppData\\Local\\Microsoft\\WindowsApps\\py.exe';
  const fixture = windowsFixture({
    env: { Path: 'C:\\Users\\Test\\AppData\\Local\\Microsoft\\WindowsApps', PYTHON_MANAGER_AUTOMATIC_INSTALL: '1', python_manager_automatic_install: 'true', PYLAUNCHER_ALLOW_INSTALL: '1', pylauncher_always_install: '1' },
    files: { [pyPath]: { code: 1, stdout: 'No installed runtime' } },
  });
  const original = { ...fixture.options.env };
  await detectEnvironment(fixture.options);
  const probe = fixture.runs.find((run) => run.file === pyPath);
  assert.equal(probe.env.PYTHON_MANAGER_AUTOMATIC_INSTALL, 'false');
  assert.ok(!Object.keys(probe.env).some((key) => /^pylauncher_(?:allow|always)_install$/i.test(key)));
  assert.equal(Object.keys(probe.env).filter((key) => /^python_manager_automatic_install$/i.test(key)).length, 1);
  assert.deepEqual(fixture.options.env, original);
}

// Persisted PATH is picked up even if this Electron process was started before installation.
{
  const pythonPath = 'C:\\Users\\Test\\AppData\\Local\\Programs\\Python\\Python314\\python.exe';
  const nodePath = 'C:\\Program Files\\nodejs\\node.exe';
  const gitPath = 'C:\\Program Files\\Git\\cmd\\git.exe';
  const wingetPath = 'C:\\Users\\Test\\AppData\\Local\\Microsoft\\WindowsApps\\winget.exe';
  const fixture = windowsFixture({
    env: { Path: 'C:\\Custom Tools;C:\\Windows' },
    persisted: { machine: 'C:\\Windows;C:\\Program Files\\nodejs;C:\\Program Files\\Git\\cmd', user: '%LOCALAPPDATA%\\Programs\\Python\\Python314;%LOCALAPPDATA%\\Microsoft\\WindowsApps' },
    files: {
      [pythonPath]: (args) => {
        assert.deepEqual(args.slice(0, 2), ['-I', '-c']);
        return { code: 0, stdout: JSON.stringify({ version: '3.14.3', path: pythonPath }) };
      },
      [nodePath]: { code: 0, stdout: 'v24.14.0\r\n' },
      [gitPath]: { code: 0, stdout: 'git version 2.53.0.windows.1\n' },
      [wingetPath]: { code: 0, stdout: 'v1.12.470\n' },
    },
  });
  const original = { ...fixture.options.env };
  const result = await detectEnvironment(fixture.options);
  assert.deepEqual(result.tools.map(({ id, installed, version, path }) => ({ id, installed, version, path })), [
    { id: 'python', installed: true, version: '3.14.3', path: pythonPath },
    { id: 'node', installed: true, version: '24.14.0', path: nodePath },
    { id: 'git', installed: true, version: '2.53.0.windows.1', path: gitPath },
  ]);
  assert.deepEqual(result.installer, { name: 'WinGet', available: true, path: wingetPath, version: '1.12.470' });
  assert.ok(!Number.isNaN(Date.parse(result.updatedAt)));
  assert.deepEqual(fixture.options.env, original, 'Read-only detection must not mutate environment');
  const childEnv = { ...original };
  const manager = new EnvironmentManager({
    env: childEnv, platform: 'win32', arch: 'arm64',
    refreshPath: options => refreshProcessPath({ ...fixture.options, ...options }),
    detect: options => detectEnvironment({ ...fixture.options, ...options }),
    run: async () => assert.fail('Unexpected WinGet'), fallback: async () => assert.fail('Unexpected download'),
    repairPath: async () => assert.fail('Do not write persisted PATH'),
  });
  const [status, concurrent] = await Promise.all([manager.status(), manager.status()]);
  assert.deepEqual(status, concurrent);
  assert.ok(status.tools.every(tool => tool.installed));
  assert.equal(status.arch, 'arm64');
  assert.equal(fixture.runs.filter(run => run.file === powershell).length, 2, 'One registry read for the standalone scan and one for shared status');
  assert.ok(childEnv.Path.includes('C:\\Program Files\\Git\\cmd'), 'New child processes can resolve freshly installed tools');
  childEnv.Path = original.Path;
  manager.start(); await manager.job;
  assert.equal(manager.snapshot().progress.at(-1).state, 'done');
  assert.equal(fixture.runs.filter(run => run.file === powershell).length, 3, 'Ready tools need only one scan per job');
  const merged = await refreshProcessPath(fixture.options);
  assert.equal(childEnv.Path, merged, 'Ready path also refreshes the host environment');
  assert.ok(merged.startsWith('C:\\Custom Tools;C:\\Windows;'), 'Preserve explicit inherited PATH directories');
  assert.equal(merged.split(';').filter((value) => value.toLowerCase() === 'c:\\windows').length, 1);
  assert.ok(merged.includes('C:\\Users\\Test\\AppData\\Local\\Programs\\Python\\Python314'));
  assert.equal(fixture.options.env.Path, merged);
}

// Store's python alias must not launch; py -3 can locate a real installed interpreter.
{
  const aliases = 'C:\\Users\\Test\\AppData\\Local\\Microsoft\\WindowsApps';
  const pythonPath = 'C:\\Python314\\python.exe';
  const fixture = windowsFixture({
    env: { Path: `${aliases};C:\\Windows` },
    files: {
      [`${aliases}\\python.exe`]: () => assert.fail('Microsoft Store alias was executed'),
      [`${aliases}\\python3.exe`]: () => assert.fail('Microsoft Store alias was executed'),
      'C:\\Windows\\py.exe': (args) => {
        assert.deepEqual(args.slice(0, 3), ['-3', '-I', '-c']);
        return { code: 0, stdout: JSON.stringify({ version: '3.14.3', path: pythonPath }) };
      },
      [pythonPath]: { code: 0, stdout: '' },
    },
  });
  const result = await detectEnvironment(fixture.options);
  assert.equal(result.tools[0].installed, true);
  assert.equal(result.tools[0].path, pythonPath);
  assert.equal(result.installer.available, false);
  assert.ok(result.installer.helpUrl.startsWith('https://learn.microsoft.com/'));
}

// Bundled/private Node does not satisfy global installation; neither do relative PATH entries.
{
  const fixture = windowsFixture({
    env: { Path: 'C:\\Users\\Test\\.codex\\runtime;C:\\Halo\\node_modules\\node\\bin;C:\\Halo\\resources\\app.asar.unpacked\\runtime;.;tools;C:\\PrivateTools' },
    files: {
      'C:\\Users\\Test\\.codex\\runtime\\node.exe': () => assert.fail('Codex private runtime was executed'),
      'C:\\Halo\\node_modules\\node\\bin\\node.exe': () => assert.fail('Bundled Node was executed'),
      'C:\\Halo\\resources\\app.asar.unpacked\\runtime\\node.exe': () => assert.fail('Bundled Node was executed'),
      'C:\\PrivateTools\\node.exe': () => assert.fail('Explicit excluded path was executed'),
      'tools\\node.exe': () => assert.fail('Relative executable was executed'),
    },
  });
  fixture.options.excludedDirectories = ['C:\\PrivateTools'];
  const result = await detectEnvironment(fixture.options);
  assert.deepEqual(result.tools.map((tool) => tool.installed), [false, false, false]);
  assert.equal(fixture.runs.length, 1, 'Only the persisted PATH probe should run');
}

// A later executable is discoverable, but calling its name would still run the broken one.
{
  const fixture = windowsFixture({
    env: { Path: 'C:\\Broken;C:\\Good' },
    files: {
      'C:\\Broken\\python.exe': { code: 0, stdout: JSON.stringify({ version: '2.7.18', path: 'C:\\Broken\\python.exe' }) },
      'C:\\Broken\\node.exe': new Error('mock spawn failure'),
      'C:\\Broken\\git.exe': { code: -1, stdout: '', error: 'timeout' },
      'C:\\Broken\\winget.exe': { code: 0, stdout: 'This application is not available' },
      'C:\\Good\\node.exe': { code: 0, stdout: 'v18.20.8\n' },
      'C:\\Good\\git.exe': { code: 0, stdout: 'git version 2.49.0.windows.1\n' },
    },
  });
  const result = await detectEnvironment(fixture.options);
  assert.equal(result.tools[0].installed, false, 'Python 2 is not usable Python 3');
  assert.match(result.tools[0].error, /无法正常运行/);
  assert.equal(result.tools[1].version, '18.20.8', 'Detection must report older installed versions without upgrading');
  for (const tool of result.tools.slice(1)) {
    assert.equal(tool.installed, false);
    assert.equal(tool.problem, 'conflict');
    assert.equal(tool.path, `C:\\Good\\${tool.id}.exe`);
    assert.equal(tool.conflictPath, `C:\\Broken\\${tool.id}.exe`);
    assert.equal(tool.repairPaths, undefined);
  }
  assert.equal(result.installer.available, false);
}

// Different launcher names do not shadow one another. An out-of-PATH candidate
// must not be offered as an append-only repair when an earlier command is broken.
for (const command of ['python', 'python3']) {
  const valid = `C:\\Good\\${command}.exe`;
  const known = 'C:\\Program Files\\nodejs\\node.exe';
  const fixture = windowsFixture({
    env: { Path: 'C:\\Broken;C:\\Good', ProgramFiles: 'C:\\Program Files' },
    files: {
      'C:\\Broken\\python.exe': { code: 1 },
      'C:\\Broken\\node.exe': { code: 0, stdout: 'not Node' },
      'C:\\Broken\\winget.exe': { code: 1 },
      'C:\\Good\\winget.exe': { code: 0, stdout: 'v1.12.470' },
      [valid]: { code: 0, stdout: JSON.stringify({ version: '3.13.5', path: valid }) },
      [known]: { code: 0, stdout: 'v22.19.0' },
    },
  });
  const result = await detectEnvironment(fixture.options);
  assert.equal(result.tools[0].problem, command === 'python' ? 'conflict' : undefined);
  assert.equal(result.tools[0].installed, command === 'python3');
  assert.equal(result.tools[0].path, valid);
  assert.equal(result.tools[1].problem, 'conflict');
  assert.equal(result.tools[1].path, known);
  assert.equal(result.installer.path, 'C:\\Good\\winget.exe', 'WinGet is invoked by absolute path');
}

// A broken registry/Powershell lookup must not prevent PATH-based tools from being detected.
{
  const fixture = windowsFixture({
    env: { Path: 'C:\\Tools' },
    files: { 'C:\\Tools\\node.exe': { code: 0, stdout: 'v22.19.0' } },
  });
  const originalRun = fixture.options.run;
  fixture.options.run = (file, ...rest) => file === powershell ? Promise.reject(new Error('blocked')) : originalRun(file, ...rest);
  const result = await detectEnvironment(fixture.options);
  assert.equal(result.tools[1].installed, true);
}

// POSIX detection remains read-only and explains the unavailable Windows installer.
{
  const files = new Map([
    ['/usr/local/bin/python3', { code: 0, stdout: JSON.stringify({ version: '3.13.5', path: '/usr/local/bin/python3' }) }],
    ['/usr/local/bin/node', { code: 0, stdout: 'v24.1.0' }],
    ['/usr/local/bin/git', { code: 0, stdout: 'git version 2.49.0' }],
  ]);
  const result = await detectEnvironment({
    platform: 'linux', env: { PATH: '/usr/local/bin:/usr/bin' },
    exists: (file) => files.has(file),
    run: async (file) => {
      assert.ok(files.has(file));
      return files.get(file);
    },
  });
  assert.deepEqual(result.tools.map((tool) => tool.installed), [true, true, true]);
  assert.equal(result.installer.available, false);
  assert.match(result.installer.error, /Windows/);
}

console.log('PASS environment detection: persisted PATH, Python launcher/aliases, runtime isolation, failures and platforms');
