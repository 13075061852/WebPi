/// <reference path="./ui-globals.d.ts" />
/* Restore palette, solid theme, and wallpaper before first paint. */
document.documentElement.dataset.theme = 'light';
try {
  const saved = localStorage.getItem('halo-theme') || 'light';
  const solid = window.HALO_SOLID_THEMES || {};
  const wallpapers = window.HALO_THEME_PALETTES || {};
  const selected = Object.hasOwn(solid, saved) || Object.hasOwn(wallpapers, saved) || saved === 'light' || saved === 'dark' ? saved : 'light';
  if (selected !== saved) localStorage.setItem('halo-theme', selected);
  document.documentElement.dataset.theme = solid[selected] || wallpapers[selected] || selected;
  document.documentElement.dataset.palette = Object.hasOwn(solid, selected) ? selected : '';
  document.documentElement.dataset.wallpaper = Object.hasOwn(wallpapers, selected) ? selected : '';
} catch {}

try {
  const saved = Number(localStorage.getItem("halo-wallpaper-transparency") ?? 35);
  const value = Number.isFinite(saved) ? Math.max(0, Math.min(100, saved)) : 35;
  document.documentElement.style.setProperty("--wallpaper-cover", String(1 - value / 100));
} catch {}
