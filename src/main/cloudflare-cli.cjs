// Wrangler's argument parser otherwise treats Electron-as-Node as a packaged GUI
// and includes the script filename in the command arguments.
Object.assign(process, { defaultApp: true });

// Pi Halo only invokes Wrangler for whoami/login/logout/deploy, never local
// `wrangler dev`. The ~94 MB @cloudflare/workerd-* binary is excluded from
// packaged builds; provide a minimal metadata stub if workerd cannot resolve it.
// The private loader hook exists only in this isolated CLI subprocess.
const Module = /** @type {typeof import('node:module') & {_load(request:string, parent:NodeModule, isMain:boolean): unknown}} */ (require('node:module'));
const originalLoad = Module._load;
// The CLI and esbuild run from disk. Load Wrangler's SDK and its web shim
// from the corresponding position in the archive so they share one registry
// without installing thousands of SDK files. Keep normal source resolution.
const entry = process.argv[1];
const virtualEntry = entry?.replace(/([\\/])app\.asar\.unpacked([\\/])/, '$1app.asar$2');
const archivedRequire = virtualEntry && virtualEntry !== entry ? Module.createRequire(virtualEntry) : null;
Module._load = function haloLoad(request, parent, isMain) {
  if (archivedRequire && parent?.filename === entry && (request === 'cloudflare' || request === 'cloudflare/shims/web')) {
    return archivedRequire(request);
  }
  if (request === 'workerd') {
    if (process.env.HALO_FORCE_WORKERD_STUB !== '1') {
      try {
        return originalLoad.call(this, request, parent, isMain);
      } catch (error) {
        if (!/workerd|Cannot find module/i.test(String(error?.message || error))) throw error;
      }
    }
    let version = '0.0.0';
    try {
      version = originalLoad.call(this, 'workerd/package.json', parent, false)?.version || version;
    } catch { /* fall back to default metadata */ }
    const match = /^1\.(\d{4})(\d{2})(\d{2})\./.exec(version);
    const compatibilityDate = match ? `${match[1]}-${match[2]}-${match[3]}` : '2026-09-11';
    return { default: '', compatibilityDate, version };
  }
  return originalLoad.call(this, request, parent, isMain);
};
