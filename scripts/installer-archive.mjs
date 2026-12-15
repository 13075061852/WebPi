import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// electron-winstaller selects the host pair during postinstall. A restored
// cache can contain only the arch-specific files. Give the DLL its expected
// name inside the caller's disposable directory without touching node_modules.
export function installerArchiveTool(scratch) {
  const vendor = path.join(path.dirname(require.resolve('electron-winstaller/package.json')), 'vendor');
  const ready = path.join(vendor, '7z.exe');
  if (fs.existsSync(ready) && fs.existsSync(path.join(vendor, '7z.dll'))) return ready;
  const tools = fs.mkdtempSync(path.join(scratch, 'archive-tools-'));
  for (const ext of ['exe', 'dll']) {
    fs.copyFileSync(path.join(vendor, '7z-' + process.arch + '.' + ext), path.join(tools, '7z.' + ext));
  }
  return path.join(tools, '7z.exe');
}
