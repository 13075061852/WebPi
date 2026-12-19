import fs from 'node:fs';
import { devElectronExecutable } from './dev-electron-icon.mjs';

// Prepare the icon-bearing binary during local development setup. npm start
// remains self-sufficient for --ignore-scripts and offline installations.
if (process.platform === 'win32' && !process.env.CI &&
    !process.env.ELECTRON_SKIP_BINARY_DOWNLOAD && !process.env.ELECTRON_OVERRIDE_DIST_PATH &&
    fs.existsSync('node_modules/electron/index.js') &&
    (process.env.npm_config_offline !== 'true' || fs.existsSync('node_modules/electron/dist/electron.exe'))) {
  try {
    await devElectronExecutable(process.cwd());
  } catch (error) {
    console.warn('开发版启动程序预备失败，npm start 时将重试。', error.message);
  }
}
