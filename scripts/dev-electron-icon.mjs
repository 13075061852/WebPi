import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 12);

function pngIcon(png) {
  const header = Buffer.alloc(22);
  header.writeUInt16LE(1, 2); // ICO image count follows reserved/type fields.
  header.writeUInt16LE(1, 4);
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(header.length, 18);
  return Buffer.concat([header, png]);
}

// The taskbar uses the executable's embedded icon, even when BrowserWindow's
// title bar has a custom PNG. Keep the developer executable beside electron.exe
// so Chromium finds the same DLLs and resources. node_modules is ignored by Git.
export async function devElectronExecutable(root) {
  // Resolve through Electron's Node entry so a clean checkout gets the matching
  // binary before we copy it. The npm package can be present without dist/.
  const source = createRequire(path.resolve(root, 'package.json'))('electron');
  const electronDir = path.dirname(source);
  const icon = path.join(root, 'assets', 'icon-rounded.png');
  const rcedit = path.join(root, 'node_modules', 'electron-winstaller', 'vendor', 'rcedit.exe');
  for (const file of [source, icon, rcedit]) if (!fs.existsSync(file)) throw Error(`开发版图标所需文件缺失：${file}`);
  // Avoid reading the entire Electron binary on every npm start. Replacements
  // and in-place updates both invalidate the cached executable.
  const { ino, size, mtimeNs, ctimeNs } = fs.statSync(source, { bigint: true });
  const key = createHash('sha256').update([ino, size, mtimeNs, ctimeNs].join(':')).digest('hex').slice(0, 12);
  const stem = `Pi-Halo-Dev-${key}-${digest(icon)}`;
  const target = path.join(electronDir, `${stem}.exe`);
  if (fs.existsSync(target)) return target;
  const { default: sharp } = await import('sharp');
  const png = await sharp(icon).resize(256, 256, { fit: 'cover' }).png().toBuffer();
  const icoFile = path.join(electronDir, `${stem}.ico`);
  const temporary = path.join(electronDir, `${stem}-${process.pid}.exe`);
  try {
    fs.writeFileSync(icoFile, pngIcon(png));
    fs.copyFileSync(source, temporary);
    execFileSync(rcedit, [temporary, '--set-icon', icoFile], { stdio: 'pipe' });
    fs.renameSync(temporary, target);
    return target;
  } catch (error) {
    throw Error(`无法准备开发版图标：${error?.message || error}`);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}
