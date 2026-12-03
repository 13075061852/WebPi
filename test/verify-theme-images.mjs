import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createThemeImages } from '../src/main/theme-images.mjs';

// Run the actual pre-paint restoration script against saved user preferences.
const restoreTheme = await fs.readFile(new URL('../src/renderer/js/theme.js', import.meta.url), 'utf8');
const catalog = await fs.readFile(new URL('../src/renderer/js/theme-catalog.js', import.meta.url), 'utf8');
for (const [saved, expected, palette] of [[null, 'light', 'light'], ['glass', 'light', 'light'],
  ['unknown-theme', 'light', 'light'], ['dark', 'dark', 'dark'], ['solid-oat', 'solid-oat', 'light'],
  ['solid-nord', 'solid-nord', 'dark'], ['scene-moon', 'scene-moon', 'dark']]) {
  const values = new Map(saved === null ? [] : [['halo-theme', saved]]);
  const root = { dataset: {}, style: { setProperty() {} } };
  const context = vm.createContext({ window: {}, document: { documentElement: root }, localStorage: {
    getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value),
  } });
  vm.runInContext(catalog + '\n' + restoreTheme, context);
  assert.equal(root.dataset.theme, palette);
  assert.equal(root.dataset.palette, expected.startsWith('solid-') ? expected : '');
  assert.equal(root.dataset.wallpaper, expected.startsWith('scene-') ? expected : '');
  assert.equal(root.dataset.surface, undefined, 'Removed theme cannot initialize a glass surface');
  if (saved !== null) assert.equal(values.get('halo-theme'), expected, 'Persist migration before first paint');
}
const unavailableStorage = vm.createContext({ document: { documentElement: { dataset: {} } },
  localStorage: { getItem() { throw Error('Storage unavailable'); } } });
vm.runInContext(restoreTheme, unavailableStorage);
assert.equal(unavailableStorage.document.documentElement.dataset.theme, 'light');
console.log('PASS legacy glass migration, valid theme preservation and unavailable-storage fallback');

const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'halo-themes-'));
try {
  const png = await fs.readFile(new URL('../assets/icon-rounded.png', import.meta.url));
  const manifest = { 'themes/test.png': { url: 'https://example.test/image.png' } };
  let calls = 0;
  const handler = createThemeImages({ manifest, cacheDir, fetcher: async () => {
    calls++;
    return new Response(png);
  } });
  const request = { url: 'halo-theme://images/themes/test.png' };
  const responses = await Promise.all([handler(request), handler(request)]);
  assert.equal(calls, 1, 'Concurrent requests share a download');
  assert.equal(responses[0].headers.get('Content-Type'), 'image/png');
  assert.deepEqual(Buffer.from(await responses[1].arrayBuffer()), png);
  const offline = createThemeImages({ manifest, cacheDir, fetcher: () => { throw Error('offline'); } });
  assert.equal((await offline(request)).status, 200, 'Cache survives a new app session offline');
  assert.equal((await offline({ url: 'halo-theme://images/unknown' })).status, 404);
  await fs.rm(cacheDir, { recursive: true, force: true });
  assert.equal((await offline(request)).status, 503, 'First offline load falls back without crashing');
  const invalid = createThemeImages({ manifest, cacheDir, fetcher: async () => new Response('<html>blocked</html>') });
  assert.equal((await invalid(request)).status, 503, 'Reject non-image responses');
  console.log('PASS theme image download, deduplication, persistent offline cache, allowlist and failure handling');
} finally {
  await fs.rm(cacheDir, { recursive: true, force: true });
}

// Verify WCAG contrast across every curated wallpaper and solid theme palette.
const hexToRgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const luminance = rgb => {
  const [r, g, b] = rgb.map(v => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const la = luminance(hexToRgb(a));
  const lb = luminance(hexToRgb(b));
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};
const themeCss = await fs.readFile(new URL('../src/renderer/css/theme-collection.css', import.meta.url), 'utf8');
const paletteContext = vm.createContext({ window: {} });
vm.runInContext(catalog, paletteContext);
const wallpaperModes = paletteContext.window.HALO_THEME_PALETTES;
const solidModes = paletteContext.window.HALO_SOLID_THEMES;
const sharedSemantics = {};
for (const m of themeCss.matchAll(/:root\[data-theme="(light|dark)"\]\[data-wallpaper\]:not\(\[data-wallpaper=""\]\)\s*\{([^}]+)\}/g)) {
  sharedSemantics[m[1]] = Object.fromEntries([...m[2].matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-fA-F]{6})/g)].map(x => [x[1], x[2]]));
}
let checkedWallpapers = 0;
for (const m of themeCss.matchAll(/:root\[data-wallpaper="(scene-[^"]+)"\]\s*\{([^}]+)\}/g)) {
  const id = m[1], mode = wallpaperModes[id];
  assert.ok(mode === 'light' || mode === 'dark', `Unknown wallpaper mode: ${id}`);
  const vars = Object.fromEntries([...m[2].matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-fA-F]{6})/g)].map(x => [x[1], x[2]]));
  const sem = sharedSemantics[mode];
  assert.ok(contrast(vars['--txt'], vars['--bg0']) >= 10, `${id}: --txt contrast too low`);
  assert.ok(contrast(vars['--txt-dim'], vars['--bg0']) >= 5.5, `${id}: --txt-dim contrast too low`);
  assert.ok(contrast(vars['--txt-faint'], vars['--bg0']) >= 4.5, `${id}: --txt-faint contrast too low`);
  assert.ok(contrast(vars['--acc'], vars['--bg0']) >= (mode === 'dark' ? 6.5 : 4.8), `${id}: --acc contrast on bg too low`);
  assert.ok(contrast(vars['--acc-ink'], vars['--acc']) >= (mode === 'dark' ? 6.5 : 4.8), `${id}: --acc-ink contrast on --acc too low`);
  assert.ok(contrast(sem['--ok'], vars['--panel']) >= 4.5, `${id}: --ok contrast too low`);
  assert.ok(contrast(sem['--err'], vars['--panel']) >= 4.5, `${id}: --err contrast too low`);
  assert.ok(contrast(sem['--warn'], vars['--panel']) >= 4.5, `${id}: --warn contrast too low`);
  const panel2Hex = m[2].match(/--panel-2:[^#]*(#[0-9a-fA-F]{6})/)?.[1];
  assert.ok(panel2Hex && panel2Hex.toLowerCase() !== vars['--panel'].toLowerCase(), `${id}: --panel-2 must be visually distinct from --panel`);
  checkedWallpapers++;
}
assert.equal(checkedWallpapers, Object.keys(wallpaperModes).length);
let checkedSolids = 0;
for (const m of themeCss.matchAll(/:root\[data-palette="(solid-[^"]+)"\]\s*\{([^}]+)\}/g)) {
  const id = m[1], mode = solidModes[id];
  assert.ok(mode === 'light' || mode === 'dark', `Unknown solid mode: ${id}`);
  const vars = Object.fromEntries([...m[2].matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-fA-F]{6})/g)].map(x => [x[1], x[2]]));
  const bg = vars['--reading-bg'] || vars['--bg0'];
  assert.ok(contrast(vars['--txt'], bg) >= 10, `${id}: --txt contrast too low`);
  assert.ok(contrast(vars['--txt-dim'], bg) >= 5.5, `${id}: --txt-dim contrast too low`);
  assert.ok(contrast(vars['--txt-faint'], bg) >= 4.5, `${id}: --txt-faint contrast too low`);
  assert.ok(contrast(vars['--acc'], bg) >= 4.8, `${id}: --acc contrast on bg too low`);
  assert.ok(contrast(vars['--acc-ink'], vars['--acc']) >= 4.8, `${id}: --acc-ink contrast on --acc too low`);
  assert.ok(contrast(vars['--ok'], vars['--panel']) >= 4.5, `${id}: --ok contrast too low`);
  assert.ok(contrast(vars['--err'], vars['--panel']) >= 4.5, `${id}: --err contrast too low`);
  assert.ok(contrast(vars['--warn'], vars['--panel']) >= 4.5, `${id}: --warn contrast too low`);
  checkedSolids++;
}
assert.equal(checkedSolids, Object.keys(solidModes).length);
console.log(`PASS WCAG contrast audit for ${checkedWallpapers} wallpaper themes and ${checkedSolids} solid themes`);
