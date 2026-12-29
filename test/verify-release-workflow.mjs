import assert from 'node:assert/strict';
import fs from 'node:fs';
import {parse} from 'yaml';
import {validateReuse} from '../scripts/validate-release-reuse.mjs';
import {dependencyKey} from '../scripts/dependency-cache-key.mjs';
const lock={version:'1.0.6',packages:{'':{version:'1.0.6',dependencies:{a:'1'}},'node_modules/a':{version:'1'}}};
const bumped=structuredClone(lock);bumped.version='1.0.7';bumped.packages[''].version='1.0.7';
assert.equal(dependencyKey(lock,{},'win-x64-node24'),dependencyKey(bumped,{},'win-x64-node24'));
bumped.packages['node_modules/a'].version='2';
assert.notEqual(dependencyKey(lock,{}),dependencyKey(bumped,{}));
assert.notEqual(dependencyKey(lock,{},'node22'),dependencyKey(lock,{},'node24'));
assert.notEqual(dependencyKey(lock,{}),dependencyKey(lock,{scripts:{postinstall:'changed'}}));
const release=parse(fs.readFileSync('.github/workflows/release.yml','utf8'));
assert.equal(release.on.push,undefined,'Tag pushes must not rebuild locally packaged releases in the cloud');
assert.ok(release.on.workflow_dispatch,'Keep cloud packaging as explicit manual fallback');
const manifest=JSON.parse(fs.readFileSync('package.json','utf8'));
assert.equal(manifest.scripts['dist:local'],'electron-builder --win --publish never');
assert.equal(release.jobs.verify.needs,'build');
assert.equal(release.jobs.upload.needs,'verify');
assert.ok(!JSON.stringify(release.jobs.verify).includes('npm run dist'));
const candidate=release.jobs.build.steps.find(s=>s.with?.name==='windows-candidate-installer'&&s.uses==='actions/upload-artifact@v4');
assert.equal(candidate.with['compression-level'],0);
const resources=manifest.build.extraResources;
assert.deepEqual(resources.map(resource=>resource.to).sort(), ['desktop-tools/halo-desktop.exe', 'desktop-tools/halo-workspace.exe']);
assert.doesNotMatch(JSON.stringify(manifest), /winappcli|winapp[.-]/i);
assert.doesNotMatch(fs.readFileSync('package-lock.json','utf8'), /@microsoft\/winappcli/i);
for(const file of ['build/prepare-package.cjs','src/main/main.mjs','src/main/desktop/desktop-control.mjs']){
  assert.doesNotMatch(fs.readFileSync(file,'utf8'),/winappcli|winapp[.-]|runWinApp|WINAPP_CLI_/i);
}
for(const name of ['halo-desktop.exe','halo-workspace.exe']){
  assert.ok(resources.some(entry=>entry.from==='build/generated/'+name && entry.to==='desktop-tools/'+name),
    'Installer must package '+name);
  assert.ok(candidate.with.path.split(/\r?\n/).includes('dist/win-unpacked/resources/desktop-tools/'+name),
    'Cloud retries require the tested copy of '+name);
}
const windows=parse(fs.readFileSync('.github/workflows/ci.yml','utf8')).jobs['windows-smoke'].steps;
const desktop=windows.findIndex(step=>step.run==='npm run test:desktop-engine');
assert.ok(desktop>=0 && windows.findIndex(step=>step.run==='node test/verify-workspace-engine.mjs --native')>desktop,
  'Windows CI must exercise both engines from the Rust build');
assert.ok(windows.findIndex(step=>step.run==='node test/verify-session-engine.mjs --native')>desktop,
  'Windows CI must exercise the session reader from the same build');
for (const name of ['system-reader', 'desktop-frames', 'desktop-uia']) {
  assert.ok(windows.findIndex(step=>step.run?.includes('node test/verify-'+name+'.mjs --native'))>desktop,
    'Windows CI must exercise '+name+' from the same build');
}
assert.ok(candidate.with.path.includes('dist/win-unpacked/resources/app.asar'));
assert.match(release.jobs.build.steps.find(step=>step.name==='Validate release version').run,/git diff .*\bnative\b/);
assert.ok(release.jobs.verify.steps.some(s=>s.with?.name==='windows-candidate-installer'&&s.with.path==='dist'));
assert.ok(release.on.workflow_dispatch.inputs.reuse_run);
assert.ok(release.jobs.build.steps.find(s=>s.name==='Build installer without publishing').if.includes("reuse_run == ''"));
assert.ok(!JSON.stringify(release.jobs.upload).includes('npm ci'));
assert.ok(!JSON.stringify(release.jobs.upload).includes('npm run dist'));
const retained=release.jobs.verify.steps.find(s=>s.with?.name==='windows-verified-installer');
assert.equal(retained.with['compression-level'],0);
assert.ok(retained.with.path.includes('test/results/release-artifacts.json'));
assert.ok(release.jobs.upload.steps.some(s=>s.with?.name==='windows-verified-installer'&&s.uses==='actions/download-artifact@v4'));
const action=parse(fs.readFileSync('.github/actions/windows-dependencies/action.yml','utf8'));
assert.ok(action.runs.steps.some(s=>s.run?.startsWith('npm ci')&&s.if.includes("cache-hit != 'true'")));
const warm=parse(fs.readFileSync('.github/workflows/windows-dependencies.yml','utf8'));
assert.ok(warm.on.push.branches.includes('main'),'Warm cache on default branch so future tags can restore it');
console.log('PASS release retry isolation, immutable artifact handoff, version-independent dependency cache and invalidation');

const fixture={run:{repository:{full_name:'owner/repo'},path:'.github/workflows/release.yml',head_sha:'a'.repeat(40),event:'workflow_dispatch'},jobs:[{name:'build',conclusion:'success'}],repository:'owner/repo',tag:'v1.0.10'};
assert.equal(validateReuse(fixture),'a'.repeat(40));
assert.throws(()=>validateReuse({...fixture,jobs:[{name:'build',conclusion:'failure'}]}));
assert.throws(()=>validateReuse({...fixture,repository:'other/repo'}));
assert.throws(()=>validateReuse({...fixture,run:{...fixture.run,path:'.github/workflows/ci.yml'}}));
assert.throws(()=>validateReuse({...fixture,run:{...fixture.run,event:'pull_request'}}));
console.log('PASS candidate reuse provenance, failed-build rejection and build/verify/upload separation');
