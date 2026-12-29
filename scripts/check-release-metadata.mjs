import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundledReleases } from '../src/renderer/js/release-history-data.mjs';

const versionPattern = /^\d+\.\d+\.\d+$/;

export function releaseVersion(pkg, lock) {
  assert.match(pkg.version, versionPattern, 'Expected a stable x.y.z version');
  assert.equal(lock.version, pkg.version, 'package-lock.json version differs from package.json');
  assert.equal(lock.packages?.['']?.version, pkg.version, 'Lockfile root version differs from package.json');
  return pkg.version;
}

// The snapshot contains previous releases. Only release:local has the live list.
export function assertReleaseHistoryCoverage(releases, snapshot = bundledReleases) {
  const known = new Set();
  for (const { version, date, body } of snapshot) {
    assert.match(version, versionPattern);
    assert.ok(!known.has(version), `Duplicate bundled release ${version}`);
    assert.ok(Number.isFinite(Date.parse(date)) && typeof body === 'string' && body.trim(),
      `Release ${version} is missing its date or notes`);
    known.add(version);
  }
  for (const release of releases) {
    const version = /^v?(\d+\.\d+\.\d+)$/.exec(release.tag_name || '')?.[1];
    if (!version || release.draft || release.prerelease) continue;
    assert.ok(known.has(version),
      `Published release ${version} is missing from the bundled history; sync its public notes before packaging`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const read = file => JSON.parse(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
  const version = releaseVersion(read('package.json'), read('package-lock.json'));
  assertReleaseHistoryCoverage([]);
  console.log(`PASS ${version} · lockfile and ${bundledReleases.length} bundled releases`);
}
