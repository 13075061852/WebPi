import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nsis = path.join(path.dirname(require.resolve('app-builder-lib/package.json')), 'templates/nsis');
const read = file => fs.readFileSync(file, 'utf8').replaceAll('\r', '');
const hooks = read(path.join(root, 'build/installer-process.nsh'));
const customHeader = read(path.join(root, 'build/installer.nsh')).match(/!macro customHeader\n[\s\S]*?\n!macroend/)[0];
const template = read(path.join(nsis, 'installer.nsi'));
const stock = read(path.join(nsis, 'include/allowOnlyOneInstallerInstance.nsh'));
assert.match(template, /!include "allowOnlyOneInstallerInstance\.nsh"[\s\S]*!insertmacro customHeader[\s\S]*!include "installSection.nsh"[\s\S]*!include "uninstaller.nsh"/);
assert.match(customHeader, /!include "\$\{BUILD_RESOURCES_DIR\}\\installer-process\.nsh"[\s\S]*!ifndef BUILD_UNINSTALLER/);
assert.match(stock, /!insertmacro IS_POWERSHELL_AVAILABLE\s+!insertmacro _CHECK_APP_RUNNING/);
assert.match(stock, /!insertmacro FIND_PROCESS[\s\S]*MB_OKCANCEL[\s\S]*!insertmacro KILL_PROCESS[\s\S]*MB_RETRYCANCEL/);
assert.doesNotMatch(hooks, /macroundef (?:CHECK_APP_RUNNING|_CHECK_APP_RUNNING)|taskkill|nsProcess::KillProcess|ExecutionPolicy Bypass/i);
assert.match(hooks, /nsProcess::FindProcess[\s\S]*== 603[\s\S]*MB_RETRYCANCEL[\s\S]*\/SD IDCANCEL[\s\S]*SetErrorLevel 2/);
assert.equal((hooks.match(/nsExec::Exec/g) || []).length, 1);
assert.equal((stock.match(/nsExec::Exec `"\$PowerShellPath" -C "if/g) || []).length, 3);
assert.match(hooks, /\/TIMEOUT=15000 .* -NoProfile -NonInteractive -Command/);

// Exercise the exact query, substituting only the local CIM result and policy.
// The operation is a read-only probe. No stop command is ever executed.
const query = [...hooks.matchAll(/StrCpy \$0 `(.*?)`/g)].map(match => match[1].replace(/^\$0/, '')).join('')
  .replaceAll('$$', () => '$').replace('$pid', '16666').replace('${APP_EXECUTABLE_FILENAME}', 'Pi Halo.exe');
const owned = hooks.match(/!define PI_HALO_OWNED `(.*?)`/)[1].replaceAll('$$', () => '$').replace('${APP_EXECUTABLE_FILENAME}', 'Pi Halo.exe');
assert.ok(query.length + owned.length + 200 < 1024, 'Leave room for the shell path and the close operation in stock NSIS');
assert.doesNotMatch(query, /\$INSTDIR|Stop-Process/);
const pwsh = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe') : 'pwsh';
let probe = query.replace('Get-ExecutionPolicy -Scope Process', "'Undefined'")
  .replace(/Get-CimInstance Win32_Process[^;]+;/, '($env:PI_HALO_FIXTURE|ConvertFrom-Json);');
const directory = String.raw`C:\Tools\Pi Halo O'Brien 中文 & [test]`;
if (process.platform !== 'win32') {
  // pwsh on Unix cannot normalize Windows paths. Inject the Windows results
  // for these two BCL calls only, keeping the production matching logic.
  probe = probe.replace('[IO.Path]::GetFullPath($env:PI_HALO_NSIS_ROOT)', '$env:PI_HALO_NSIS_ROOT')
    .replace('[IO.Path]::GetPathRoot($d)', "'" + path.win32.parse(directory).root + "'");
}
assert.doesNotMatch(probe + owned, /Get-CimInstance|Stop-Process/);
const image = (file, pid = 17777) => ({ ProcessId: pid, Name: 'Pi Halo.exe', ExecutablePath: file });
const argumentsFor = command => ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command];
const run = (exe, args, env = process.env) => spawnSync(exe, args, { windowsHide: true, encoding: 'utf8', timeout: 30000, env });
const table = [
  [[image(directory + '\\Pi Halo.exe')], 10, 1],
  [[image(directory.toUpperCase() + '\\resources\\app.asar.unpacked\\node_modules\\node-pty\\OpenConsole.exe')], 10, 1],
  [[image(directory + '\\resources\\desktop-tools\\winapp\\winapp.exe')], 10, 1],
  [[image(directory + '\\resources\\elevate.exe')], 10, 1],
  [[image(directory + '\\other.exe'), image(directory + '\\resources\\another\\test.exe')], 10, 0],
  [[image(directory + ' Test\\Pi Halo.exe')], 11],
  [[image(directory + '\\probe.exe', 16666)], 11],
  [[image(null)], 2],
  [[], 2],
];
const cases = table.map(([input, expected, count = 0]) => {
  const command = probe.replace('${ACTION}', `if(@(${owned}).Count -ne ${count}){exit 33}`)
    .replace('($env:PI_HALO_FIXTURE|ConvertFrom-Json)', "('" + JSON.stringify(input).replaceAll("'", "''") + "'|ConvertFrom-Json)");
  return `$value=& { ${command.replaceAll('exit ', 'return ')} };if($value -ne ${expected}){throw 'Unexpected result'}`;
});
const env = { ...process.env, PI_HALO_NSIS_ROOT: directory + '\\' };
delete env.PSModulePath;
const tested = run(pwsh, argumentsFor("$ErrorActionPreference='Stop';" + cases.join(';\n')), env);
if (tested.error?.code === 'ENOENT' && process.platform !== 'win32') console.log('PowerShell unavailable, skipped injected command fixtures');
else assert.equal(tested.status, 0, tested.error?.message || tested.stderr);

if (process.argv.includes('--benchmark')) {
  assert.equal(process.platform, 'win32');
  // Use the same read-only CIM query, directory and -NoProfile environment for
  // both variants. Only the placement of the stock capability probes changes.
  const shell = path.join(process.env.SystemRoot, 'SysWOW64/WindowsPowerShell/v1.0/powershell.exe');
  const commands = [...stock.matchAll(/-C "(if \(\(?Get-(?:Command|ExecutionPolicy).*?)"`/g)].map(m => m[1]);
  assert.equal(commands.length, 2);
  const combined = query.replace('${ACTION}', '');
  const separate = combined.replace(/if\(\(Get-ExecutionPolicy.*?\{exit 2\};/, '');
  assert.doesNotMatch(separate, /Get-ExecutionPolicy|Stop-Process/);
  const times = [[], []];
  for (let n = 0; n < 3; n++) {
    for (const variant of n % 2 ? [1, 0] : [0, 1]) {
      const started = performance.now();
      const stages = variant ? [combined] : [...commands, separate];
      for (const command of stages) {
        const result = run(shell, argumentsFor(command), env);
        assert.equal(result.status, command === stages.at(-1) ? 11 : 0, result.error?.message || result.stderr);
      }
      times[variant].push(Math.round(performance.now() - started));
    }
  }
  console.log('Three launches vs one per check (ms)', JSON.stringify(times));
}

if (process.argv.includes('--runtime')) {
  assert.equal(process.platform, 'win32');
  const option = name => {
    const index = process.argv.indexOf(name);
    assert.ok(index > 0 && process.argv[index + 1], `Pass ${name}`);
    return path.resolve(process.argv[index + 1]);
  };
  const compiler = option('--nsis'), plugins = option('--plugins');
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-process-probe-'));
  const { NsisScriptGenerator } = require('app-builder-lib/out/targets/nsis/nsisScriptGenerator.js');
  const header = new NsisScriptGenerator();
  header.addIncludeDir(path.join(nsis, 'include'));
  header.include('StdUtils.nsh');
  header.flags(['updated']);
  header.addPluginDir('x86-unicode', plugins);
  try {
    // Reproduce electron-builder's header order, without UI or any app payload.
    // Only compile the full stock close/retry branches. The probe executed below
    // is separate and emits no close command or uninstall instructions.
    const build = (name, body, uninstaller = false, includes = path.join(root, 'build')) => {
      const source = path.join(sandbox, name + '.nsi'), exe = path.join(sandbox, name + '.exe');
      fs.writeFileSync(source, [
        'Unicode true', 'Name "Pi Halo process regression"', `OutFile "${exe}"`,
        'RequestExecutionLevel user', 'SilentInstall silent', '!include LogicLib.nsh', header.build(),
        `!define BUILD_RESOURCES_DIR "${includes}"`, '!define VERSION "0.0.0"',
        '!define APP_EXECUTABLE_FILENAME "Pi Halo.exe"', '!define PRODUCT_NAME "Pi Halo"', '!define INSTALL_REGISTRY_KEY "Software\\PiHalo-Nonexistent-Fixture"',
        ...(uninstaller ? ['!define BUILD_UNINSTALLER'] : []),
        '!macro PiHaloInstFilesFunctions', '!macroend', '!macro PiHaloLaunchFunctions', '!macroend',
        customHeader, '!include "allowOnlyOneInstallerInstance.nsh"', '!insertmacro customHeader',
        'LangString appRunning 1033 "Running"', 'LangString appClosing 1033 "Closing"',
        'LangString appCannotBeClosed 1033 "Please close the app"', body, '',
      ].join('\n'));
      const compiled = run(compiler, [...(name.endsWith('compile-only') ? ['/WX'] : []), '/INPUTCHARSET', 'UTF8', '/V2', source]);
      assert.equal(compiled.status, 0, compiled.error?.message || compiled.stdout + compiled.stderr);
      return exe;
    };
    build('installer-compile-only', 'Section\n!insertmacro CHECK_APP_RUNNING\nSectionEnd');
    build('uninstaller-compile-only', 'Section\nWriteUninstaller "$EXEDIR\\unused.exe"\nSectionEnd\nSection "Uninstall"\n!insertmacro CHECK_APP_RUNNING\nSectionEnd', true);

    // Exercise the real destination guard with test registrations. Replace
    // the query entirely with a counter, no registry or process access.
    const guard = hooks.replace(/!macro PiHaloProcessQuery ACTION[\s\S]*?!macroend/, '')
      .replace(/ReadRegStr \$0 HKCU .*/, 'StrCpy $0 $TestUser')
      .replace(/ReadRegStr \$1 HKLM .*/, 'StrCpy $1 $TestMachine')
      .replace(/!insertmacro PiHaloProcessQuery `.*`/g, 'IntOp $PiHaloProcessResult $PiHaloProcessResult + 1');
    assert.doesNotMatch(guard, /ReadRegStr|Stop-Process|nsExec::Exec/);
    fs.writeFileSync(path.join(sandbox, 'installer-process.nsh'), guard);
    fs.mkdirSync(path.join(sandbox, 'resources'));
    fs.writeFileSync(path.join(sandbox, 'Pi Halo.exe'), '');
    fs.writeFileSync(path.join(sandbox, 'resources/app.asar'), '');
    const gate = build('guard', String.raw`Var TestUser
Var TestMachine
Section
  StrCpy $PiHaloProcessResult 0
  StrCpy $INSTDIR "$EXEDIR"
  !insertmacro KILL_PROCESS "Pi Halo.exe" 0
  StrCpy $TestUser "$EXEDIR Test"
  !insertmacro KILL_PROCESS "Pi Halo.exe" 1
  StrCmp $PiHaloProcessResult 0 +3
  SetErrorLevel 21
  Quit
  StrCpy $TestMachine "$EXEDIR"
  !insertmacro KILL_PROCESS "Pi Halo.exe" 1
  StrCpy $TestUser "$EXEDIR"
  StrCpy $TestMachine "$EXEDIR Test"
  !insertmacro KILL_PROCESS "Pi Halo.exe" 0
  StrCmp $PiHaloProcessResult 2 +3
  SetErrorLevel 22
  Quit
SectionEnd`, false, sandbox);
    assert.equal(run(gate, ['/S']).status, 0);
    fs.unlinkSync(path.join(sandbox, 'resources/app.asar'));
    assert.equal(run(gate, ['/S']).status, 22, 'A matching registration is not sufficient without app resources');
    const exe = build('probe', String.raw`Var PowerShellPath
Section
  StrCpy $INSTDIR "$EXEDIR\Pi Halo O'Brien 中文 & [test]"
  StrCpy $PowerShellPath "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  StrCpy $pid 16666
  !insertmacro PiHaloProcessQuery ""
  StrCmp $PiHaloProcessResult 11 +3
  SetErrorLevel 12
  Quit
  ReadEnvStr $0 "PI_HALO_NSIS_ROOT"
  StrCmp $0 "existing" +3
  SetErrorLevel 14
  Quit
  ReadEnvStr $INSTDIR "PI_HALO_TEST_NODE"
  !insertmacro PiHaloProcessQuery ""
  StrCmp $PiHaloProcessResult 10 +3
  SetErrorLevel 15
  Quit
  StrCpy $PowerShellPath "$EXEDIR\missing.exe"
  !insertmacro FIND_PROCESS "PiHalo-Nonexistent-Process-Fixture.exe" $R0
  StrCmp $R0 1 +3
  SetErrorLevel 13
  Quit
  ReadEnvStr $0 "PI_HALO_TEST_CANCEL"
  StrCmp $0 "yes" 0 complete
  !insertmacro FIND_PROCESS "node.exe" $R0
  SetErrorLevel 16
  Quit
complete:
SectionEnd`);
    const runtimeEnv = { ...env, PI_HALO_NSIS_ROOT: 'existing', PI_HALO_TEST_NODE: path.dirname(process.execPath), PI_HALO_TEST_CANCEL: '' };
    const result = run(exe, ['/S'], runtimeEnv);
    assert.equal(result.status, 0, result.error?.message || result.stderr);
    assert.equal(run(exe, ['/S'], { ...runtimeEnv, PI_HALO_TEST_CANCEL: 'yes' }).status, 2, 'Ambiguous matches require user action, silent mode must cancel');
    console.log('PASS installer and uninstaller compilation, real read-only query and native fallback');
  } finally {
    assert.equal(path.dirname(sandbox), os.tmpdir());
    fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 4 });
  }
}
console.log('PASS installation process checks: one shell launch, exact directory boundary, helpers, inaccessible paths and cancellation');
