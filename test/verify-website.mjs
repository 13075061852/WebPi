// Offline checks for the static site. No browser or server required.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Script } from 'node:vm';

const root = path.resolve(import.meta.dirname, '../website');
// Check the exact spelling even on a case-insensitive filesystem. Only regular
// files in the deployment directory count, never links into the source tree.
const files = new Set(readdirSync(root, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile())
  .map(entry => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/')));
const read = file => readFileSync(path.join(root, file), 'utf8');
const documents = new Map();
const ids = new Map();
const scripts = new Set();

for (const file of files) {
  if (!/\.(html|css|svg)$/.test(file)) continue;
  const text = read(file).replace(/<!--[\s\S]*?-->/g, '');
  documents.set(file, text);
  const names = [...text.matchAll(/\sid\s*=\s*["']([^"']+)["']/gi)].map(match => match[1]);
  ids.set(file, new Set(names));
  assert.equal(ids.get(file).size, names.length, `${file}: duplicate id`);
}

function checkLink(from, raw) {
  const url = raw.trim();
  if (/^(?:https?:|mailto:|tel:|data:|\/\/)/i.test(url)) return;
  const label = `${from} → ${raw}`;
  const [location, fragment] = url.split('#', 2);
  const relative = decodeURIComponent(location.split('?')[0]);
  assert.ok(url && !/^(?:\/|[a-z]+:)|\\/i.test(relative), `Expected a relative URL: ${label}`);
  const target = relative ? path.posix.join(path.posix.dirname(from), relative) : from;
  assert.ok(files.has(target), `Missing, wrong case or outside website: ${label}`);
  if (fragment && ids.has(target)) {
    assert.ok(ids.get(target).has(decodeURIComponent(fragment)), `Missing fragment: ${label}`);
  }
  return target;
}

const dashboard = 'features/workspace/pulse.html';
for (const page of ['index.html', dashboard]) {
  assert.ok(documents.has(page), `Missing website/${page}`);
}
// A sandboxed file:// frame cannot load sibling JS or CSS from disk.
const frame = documents.get(dashboard);
assert.doesNotMatch(frame, /<(?:script|link)\b[^>]*\s(?:src|href)\s*=/i, 'Keep Pulse self-contained');
const inline = frame.match(/<script>([\s\S]*?)<\/script>/i)?.[1];
assert.ok(inline?.trim() && /<style>\s*\S/i.test(frame), 'Missing Pulse script or styles');
new Script(inline, { filename: dashboard });
for (const [file, text] of documents) {
  if (file.endsWith('.html')) {
    for (const [, tag, attrs] of text.matchAll(/<([a-z][\w-]*)\b([^>]*)>/gi)) {
      // Includes the alternate movie, posters and sample clips selected by JS.
      for (const [, targets] of attrs.matchAll(/\saria-(?:controls|labelledby|describedby)="([^"]+)"/gi)) {
        for (const target of targets.split(/\s+/)) checkLink(file, '#' + target);
      }
      const links = attrs.matchAll(/\s((?:data-[\w-]+-)?(?:src|poster|href))\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi);
      let src;
      for (const [, name, double, single, bare] of links) {
        const target = checkLink(file, double ?? single ?? bare);
        if (name.toLowerCase() === 'src') src = target;
      }
      if (tag.toLowerCase() !== 'script' || file === dashboard) continue;
      assert.ok(src && /\sdefer\b/i.test(attrs) && !/\s(?:async|type\s*=\s*["']?module)\b/i.test(attrs),
        `${file}: expected a local deferred classic script: ${attrs}`);
      new Script(read(src), { filename: src }); // Compile without running DOM code.
      scripts.add(src);
    }
  }
  // External styles resolve relative to the stylesheet. Inline SVG also uses url(#id).
  for (const [, url] of text.matchAll(/\burl\(\s*["']?([^"')]+?)["']?\s*\)/gi)) checkLink(file, url);
}
for (const file of files) {
  if (file.endsWith('.js')) assert.ok(scripts.has(file), `Unreferenced website script: ${file}`);
}

// The scene buttons and the desktop project shortcuts share a selected index.
const home = documents.get('index.html');
const scenes = [...home.matchAll(/class="scene" id="([^"]+)"/g)].map(match => match[1]);
const controls = [...home.matchAll(/aria-controls="([^"]+-scene)"/g)].map(match => match[1]);
assert.ok(scenes.length > 0, 'Missing interactive demo');
assert.deepEqual(controls, [...scenes, ...scenes], 'Scene controls, projects and panes must agree');
for (const [, brand] of home.matchAll(/data-brand="([^"]+)"/g)) {
  assert.ok(home.includes(`data-service="${brand}"`), `Missing model for ${brand}`);
}
const versions = [...home.matchAll(/data-version>v([\d.]+)</g)].map(match => match[1]);
assert.ok(versions.length && new Set(versions).size === 1, 'Expected a consistent offline release');
const downloads = [...home.matchAll(/data-download href="([^"]+)"/g)].map(match => match[1]);
const installer = `https://github.com/13075061852/WebPi/releases/download/v${versions[0]}/Pi-Halo-Setup-${versions[0]}.exe`;
assert.ok(downloads.length && downloads.every(url => url === installer), 'Inconsistent installer links');

execFileSync(process.execPath, [path.resolve(root, '../scripts/sync-website-video.mjs'), '--check'], { stdio: 'inherit' });
console.log(`PASS website links, fragments, styles, ${scripts.size} classic scripts, Pulse dashboard and generated video catalog`);
