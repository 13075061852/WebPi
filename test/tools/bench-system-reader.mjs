// One short-lived child per read, including process startup, IPC and PATH merging.
// Only reads WinINet settings and persisted PATH. Never saves the returned values.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { desktopExecutable } from '../../src/main/desktop/desktop-engine.mjs';
import { readWindowsSystem } from '../../src/main/windows-system-reader.mjs';
import { isolatePi } from '../helpers/isolated-real-pi.mjs';

const project = fileURLToPath(new URL('../../', import.meta.url));
const { values:{baseline,quick} } = parseArgs({options:{baseline:{type:'string'}, quick:{type:'boolean',default:false}}});
const rounds = quick ? 3 : 7;
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const ms = value => +value.toFixed(3);
assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
async function load(directory, readSystem) {
  const root = path.join(directory, 'src/main');
  const file = name => path.join(root,name);
  const source = ['environment/environment-detection.mjs','windows-system-proxy.mjs','windows-proxy.ps1'];
  const { refreshProcessPath } = await import(pathToFileURL(file(source[0])).href);
  const { WindowsSystemProxy } = await import(pathToFileURL(file(source[1])).href);
  const proxy = new WindowsSystemProxy({readSystem});
  return {
    path: () => refreshProcessPath({env:{...process.env}, readSystem}),
    proxy: () => proxy.read(),
    hashes: Object.fromEntries(source.map(name=>[name,hash(file(name))])),
  };
}

const fixture = isolatePi('bench-system-reader');
try {
  const counts = { path:0, proxy:0 };
  const current = await load(project,async (op,options)=>{
    const data = await readWindowsSystem(op,options);
    assert.ok(data,'Native read failed. Timing a PowerShell fallback is not allowed.');
    counts[op]++;
    return data;
  });
  const previous = await load(baseline ? path.resolve(baseline) : project, async () => undefined);
  const report = {
    startedAt:new Date().toISOString(),platform:process.platform,arch:process.arch,node:process.version,rounds,
    baseline:{mode:baseline ? 'snapshot' : 'current-powershell-fallback',hashes:previous.hashes},
    current:{hashes:current.hashes,bridge:hash(path.join(project,'src/main/windows-system-reader.mjs')),binary:hash(desktopExecutable)},
    procedure:'Alternating paired reads, fresh process per operation. Real Windows PATH refresh including merging and WinINet query. No tool launches, system writes, model calls or network tests. Values compared in memory only.',
    rows:[],samples:[],
  };
  for (const op of ['path','proxy']) {
    for (let round=1; round<=rounds; round++) {
      const results = {};
      for (const method of round%2 ? ['powershell','rust'] : ['rust','powershell']) {
        const run = (method==='powershell' ? previous : current)[op];
        const start = performance.now();
        results[method] = await run();
        report.samples.push({op,round,method,ms:ms(performance.now()-start)});
      }
      assert.ok(isDeepStrictEqual(results.rust,results.powershell),'System snapshot changed or differs between methods');
    }
    assert.equal(counts[op],rounds,'Unexpected fallback or cached result');
    const median = method => report.samples.filter(s=>s.op===op && s.method===method).map(s=>s.ms).sort((a,b)=>a-b)[Math.floor(rounds/2)];
    const jsMs = median('powershell'), rustMs = median('rust');
    report.rows.push({op,jsMs,rustMs,speedup:ms(jsMs/rustMs),equal:true,reads:counts[op]});
  }
  fixture.assertOffline();
  report.finishedAt = new Date().toISOString();
  const dir = path.join(project,'test/results');
  fs.mkdirSync(dir,{recursive:true});
  const name = quick ? 'system-reader-benchmark-quick.json' : 'system-reader-benchmark.json';
  fs.writeFileSync(path.join(dir,name),JSON.stringify(report,null,2)+'\n');
  console.table(report.rows);
  console.log('PASS read-only system probe parity. Report: test/results/'+name);
} finally { fixture.restore(); }
