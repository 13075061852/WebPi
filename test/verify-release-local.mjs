import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {waitForExactCI,reusableCandidate,prepareConcurrently,candidateFiles} from '../scripts/release-local.mjs';
import {verifyNativeEngines} from '../scripts/verify-release-artifacts.mjs';
import {releaseVersion,assertReleaseHistoryCoverage} from '../scripts/check-release-metadata.mjs';
import {packagedChecks} from '../scripts/verify-packaged-release.mjs';
import {fileSha256} from '../scripts/release-inputs.mjs';

const pkg={version:'1.0.14'},lock={...pkg,packages:{'':pkg}};
assert.equal(releaseVersion(pkg,lock),pkg.version);
assert.throws(()=>releaseVersion({version:'1.0.14-beta'},lock),/stable/);
assert.throws(()=>releaseVersion(pkg,{...lock,version:'1.0.13'}),/package-lock/);
assert.throws(()=>releaseVersion(pkg,{...lock,packages:{}}),/root version/);
const core=[['verify-packaged-runtimes.mjs'],['e2e-bundled-pi.mjs']];
const proxies=[['e2e-packaged-proxy.mjs'],['e2e-packaged-proxy.mjs','--expect-direct']];
assert.deepEqual(packagedChecks(),core);
assert.deepEqual(packagedChecks({proxy:true}),[...core,...proxies]);
assert.deepEqual(packagedChecks({office:true,motion:true}),[...core,['verify-office-packaged.mjs'],['e2e-ui-motion.mjs']]);
assert.deepEqual(packagedChecks({full:true,proxy:true}),[...core,['verify-office-packaged.mjs'],...proxies,['e2e-ui-motion.mjs']]);

const sha='a'.repeat(40),other='b'.repeat(40);
const historyNotes = {version:'1.0.13',date:'2026-10-08T06:03:54Z',body:'Published notes'};
assert.throws(() => assertReleaseHistoryCoverage([], [historyNotes,historyNotes]), /Duplicate/);
assertReleaseHistoryCoverage([{tag_name:'v1.0.13'}, {tag_name:'v1.0.15',draft:true}, {tag_name:'v1.0.99',prerelease:true}], [historyNotes]);
assert.throws(() => assertReleaseHistoryCoverage([{tag_name:'v1.0.13'}], []), /1.0.13.*missing/);
assert.throws(() => assertReleaseHistoryCoverage([{tag_name:'v1.0.13'}], [{...historyNotes,body:''}]), /missing/);
assert.throws(() => assertReleaseHistoryCoverage([{tag_name:'v1.0.13'}], [{...historyNotes,date:'bad'}]), /missing/);
const success={headSha:sha,databaseId:12,status:'completed',conclusion:'success',url:'https://example.invalid/ci'};
let queries=0,waits=0;
const found=await waitForExactCI({sha,query:async()=>++queries===1?[{...success,headSha:other}]:[success],wait:async()=>{waits++;}});
assert.equal(found,success);assert.equal(waits,1,'An unrelated successful commit cannot satisfy CI');
await assert.rejects(waitForExactCI({sha,query:async()=>[{...success,conclusion:'failure'}]}),/did not pass/);
await assert.rejects(waitForExactCI({sha,query:async()=>[{...success,conclusion:'cancelled'}]}),/did not pass/);
await assert.rejects(waitForExactCI({sha,query:async()=>[],timeout:0}),/Timed out/);
const aborted=new AbortController();aborted.abort();
await assert.rejects(waitForExactCI({sha,query:async()=>{throw Error('Should not query');},signal:aborted.signal}),/stopped/);

const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const localGate=deferred(),ciGate=deferred(),started=[];
let done=false;
const pending=prepareConcurrently({local:async()=>{started.push('local');return localGate.promise;},ci:async()=>{started.push('ci');return ciGate.promise;}}).then(value=>{done=true;return value;});
await Promise.resolve();assert.deepEqual(started.sort(),['ci','local']);
localGate.resolve('verified candidate');await Promise.resolve();assert.equal(done,false,'CI remains a publication gate');
ciGate.resolve(success);assert.deepEqual(await pending,{local:'verified candidate',ci:success});

let savedCandidate=false;
await assert.rejects(prepareConcurrently({local:async()=>{savedCandidate=true;return 'retained';},ci:async()=>{throw Error('remote CI failed');}}),AggregateError);
assert.equal(savedCandidate,true,'CI failure does not erase a completed candidate');
let ciWasAborted=false;
await assert.rejects(prepareConcurrently({local:async()=>{throw Error('local failed');},ci:signal=>new Promise((_,reject)=>{
  signal.addEventListener('abort',()=>{ciWasAborted=true;reject(Error('cancelled wait'));},{once:true});
})}),AggregateError);
assert.equal(ciWasAborted,true,'Local failure must not leave a 20 minute CI wait running');
const ready=deferred(),failedCI=deferred();let builtAfterFailure=false;
const blocked=prepareConcurrently({local:async assertCiNotFailed=>{await ready.promise;assertCiNotFailed();builtAfterFailure=true;},ci:()=>failedCI.promise});
failedCI.reject(Error('failed'));
await new Promise(resolve=>setImmediate(resolve));
ready.resolve();
await assert.rejects(blocked,AggregateError);
assert.equal(builtAfterFailure,false,'Known CI failure must stop starting another expensive local stage');

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'halo-release-local-fixture-'));
try{
  const files=candidateFiles(dir,'1.0.0');
  for(const file of files){
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,path.basename(file));
  }
  const state={passed:true,shippedFingerprint:'same',files:await Promise.all(files.map(async file=>({file,sha256:await fileSha256(file)})))};
  assert.equal(await reusableCandidate(state,'same',files),true);
  assert.equal(await reusableCandidate(state,'new-shipped-input',files),false);
  assert.equal(await reusableCandidate({...state,passed:false},'same',files),false);
  assert.equal(await reusableCandidate({...state,files:state.files.slice(1)},'same',files),false);
  const unpacked=path.join(dir,'dist','win-unpacked'), payload=path.join(dir,'payload');
  const engines={desktopEngine:'halo-desktop.exe',workspaceEngine:'halo-workspace.exe'};
  const tools=path.join('resources','desktop-tools');
  fs.mkdirSync(path.join(payload,tools),{recursive:true});
  for(const name of Object.values(engines)){
    const file=path.join(unpacked,tools,name);
    assert.ok(files.includes(file), 'Candidate must retain '+name);
    fs.copyFileSync(file,path.join(payload,tools,name));
    const old={...state,files:state.files.filter(item=>item.file!==file)};
    assert.equal(await reusableCandidate(old,'same',files),false,'Reject older candidates missing '+name);
  }
  const verified=await verifyNativeEngines(payload,unpacked);
  for(const [key,name] of Object.entries(engines)){
    const file=path.join(unpacked,tools,name), installed=path.join(payload,tools,name);
    assert.equal(verified[key].sha256,await fileSha256(file));
    fs.writeFileSync(file,'stale');
    assert.equal(await reusableCandidate(state,'same',files),false);
    await assert.rejects(verifyNativeEngines(payload,unpacked),/stale native engine/);
    fs.unlinkSync(file);
    assert.equal(await reusableCandidate(state,'same',files),false);
    await assert.rejects(verifyNativeEngines(payload,unpacked),/Missing or empty native engine/);
    fs.copyFileSync(installed,file);
    fs.truncateSync(installed,0);
    await assert.rejects(verifyNativeEngines(payload,unpacked),/Missing or empty native engine/);
    fs.unlinkSync(installed);
    await assert.rejects(verifyNativeEngines(payload,unpacked),/Missing or empty native engine/);
    fs.copyFileSync(file,installed);
  }
  assert.equal(await reusableCandidate(state,'same',files),true);
  fs.writeFileSync(files[0],'tampered');assert.equal(await reusableCandidate(state,'same',files),false);
  fs.unlinkSync(files[0]);assert.equal(await reusableCandidate(state,'same',files),false);
}finally{
  assert.equal(path.dirname(path.resolve(dir)),path.resolve(os.tmpdir()));
  assert.ok(path.basename(dir).startsWith('halo-release-local-fixture-'));
  fs.rmSync(dir,{recursive:true,force:true});
}
console.log('PASS local release gates: exact commit CI, concurrent start, all-gate barrier, failure/abort, retained candidate and tamper detection; no build/upload');
