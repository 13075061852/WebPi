import fs from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PAGE_SIZES = new Set(['A3', 'A4', 'A5', 'Legal', 'Letter', 'Tabloid']);
const TIMEOUT_MS = 45000;

function resolveMarginsInches(margins) {
  if (!margins || typeof margins !== 'object') return null;
  const toInch = value => {
    const num = Number(value);
    return Number.isFinite(num) && num >= 0 && num <= 100 ? num / 25.4 : 0;
  };
  return {
    top: toInch(margins.top),
    bottom: toInch(margins.bottom),
    left: toInch(margins.left),
    right: toInch(margins.right),
  };
}

export async function renderHtmlToPdf(args, cwd, signal, inspectFile) {
  signal?.throwIfAborted();
  const sourceInput = args.htmlFile || args.file;
  if (!sourceInput || typeof sourceInput !== 'string') {
    throw Error('render_html_pdf 必须指定 htmlFile（本地 HTML 文件路径）');
  }
  const htmlPath = path.resolve(cwd, sourceInput);
  if (!existsSync(htmlPath) || !statSync(htmlPath).isFile()) {
    throw Error(`HTML 源文件不存在：${htmlPath}`);
  }
  if (!/\.(html?|xhtml)$/i.test(htmlPath)) {
    throw Error('htmlFile 必须是 .html / .htm 文件');
  }
  const outputPath = path.resolve(
    cwd,
    typeof args.output === 'string' && args.output.trim()
      ? args.output.trim()
      : path.join('output', `${path.parse(htmlPath).name}.pdf`),
  );
  if (!/\.pdf$/i.test(outputPath)) {
    throw Error('output 目标路径必须以 .pdf 结尾');
  }

  let electron;
  try {
    electron = await import('electron');
  } catch {
    electron = null;
  }
  const BrowserWindow = electron?.BrowserWindow || electron?.default?.BrowserWindow;
  const app = electron?.app || electron?.default?.app;
  if (!BrowserWindow || !app) {
    throw Error('HTML 转 PDF 需要在 Electron 应用环境中运行，当前环境请改用 PDFKit 脚本');
  }
  await app.whenReady();
  signal?.throwIfAborted();

  const landscape = Boolean(args.landscape);
  const pageSize = PAGE_SIZES.has(args.pageSize) ? args.pageSize : 'A4';
  const customMargins = resolveMarginsInches(args.margins);

  const win = new BrowserWindow({
    show: false,
    width: landscape ? 1123 : 794,
    height: landscape ? 794 : 1123,
    backgroundColor: '#ffffff',
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: true,
      webSecurity: true,
      backgroundThrottling: false,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(Error('HTML 转 PDF 超过 45 秒，已取消')), TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeoutController.signal]) : timeoutController.signal;
  const onAbort = () => {
    try { if (!win.isDestroyed()) win.destroy(); } catch {}
  };
  combined.addEventListener('abort', onAbort, { once: true });

  try {
    await win.loadURL(pathToFileURL(htmlPath).href);
    combined.throwIfAborted();
    await win.webContents.executeJavaScript(`(async () => {
      if (document.fonts && document.fonts.ready) {
        await Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 4000))]);
      }
      const imgs = [...document.images].filter(img => !img.complete);
      if (imgs.length) {
        await Promise.race([
          Promise.all(imgs.map(img => new Promise(res => {
            img.addEventListener('load', res, { once: true });
            img.addEventListener('error', res, { once: true });
          }))),
          new Promise(r => setTimeout(r, 4000)),
        ]);
      }
      await new Promise(r => setTimeout(r, 40));
    })()`, true);
    combined.throwIfAborted();

    const pdfOptions = {
      printBackground: args.printBackground !== false,
      landscape,
      pageSize,
      preferCSSPageSize: !customMargins,
      margins: customMargins || { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 },
    };
    const buffer = await win.webContents.printToPDF(pdfOptions);
    combined.throwIfAborted();

    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.writeFile(outputPath, buffer);
  } finally {
    clearTimeout(timer);
    combined.removeEventListener('abort', onAbort);
    try { if (!win.isDestroyed()) win.destroy(); } catch {}
  }

  const check = inspectFile ? await inspectFile(outputPath) : { file: outputPath, type: 'pdf', bytes: statSync(outputPath).size, validation: 'structure', visualChecked: false };
  return {
    engine: 'chromium-printToPDF',
    files: [outputPath],
    result: { files: [outputPath] },
    checks: [check],
  };
}
