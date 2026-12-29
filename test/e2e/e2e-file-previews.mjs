// Real Pi sessions with an offline Electron profile. No provider calls or saved identities.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { launchElectronApp, waitUntil } from '../helpers/electron-app.mjs';
import { runOffice } from '../../src/main/office/tools.mjs';
import { pathToFileURL } from 'node:url';

// Exercise the renderer, including lazy modules that worker-only checks miss.
export async function verifyFilePreviews(fixture) {
  const dir = name => { const folder = path.join(fixture, name); fs.mkdirSync(folder); return folder; };
  const workspace = path.join(fixture, 'output');
  const profile = dir('profile'), agent = dir('agent');
  const system = process.env.SystemRoot || 'C:/Windows';
  const env = { SystemRoot: system, WINDIR: system, ComSpec: path.join(system, 'System32/cmd.exe'),
    PATH: [path.dirname(process.execPath), path.join(system, 'System32'), path.join(system, 'System32/WindowsPowerShell/v1.0')].join(path.delimiter),
    USERPROFILE: fixture, HOME: fixture, APPDATA: dir('roaming'), LOCALAPPDATA: dir('local'),
    TEMP: fixture, TMP: fixture, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1',
    GH_CONFIG_DIR: dir('gh'), GIT_CONFIG_GLOBAL: path.join(fixture, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
  fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');
  fs.writeFileSync(path.join(profile,'halo-settings.json'),JSON.stringify({
    cwd:workspace, projects:[{cwd:workspace}], globalProxy:{mode:'direct'},
  }));
  const file = name => path.join(workspace,name);
  for (const [name,text] of Object.entries({
    'list.csv':'Name,Value\nSample,42', 'list.tsv':'Name\tValue\nRecord\t43',
    'note.md':'# Preview heading', 'plain.txt':'Plain sample', 'code.js':'const example = 1;',
    'sample.svg':'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="30"/></svg>',
    'page.html':'<!doctype html><title>Preview</title><h1>HTML preview</h1><script>parent.postMessage("html-ready","*")</script>',
  })) fs.writeFileSync(file(name),text);
  fs.copyFileSync('assets/icon-rounded.png',file('image.png'));
  fs.copyFileSync('website/assets/samples/orbit.mp4',file('movie.mp4'));
  const wave=Buffer.alloc(8044);
  wave.write('RIFF'); wave.writeUInt32LE(8036,4); wave.write('WAVEfmt ',8); wave.writeUInt32LE(16,16);
  wave.writeUInt16LE(1,20); wave.writeUInt16LE(1,22); wave.writeUInt32LE(8000,24); wave.writeUInt32LE(8000,28);
  wave.writeUInt16LE(1,32); wave.writeUInt16LE(8,34); wave.write('data',36); wave.writeUInt32LE(8000,40);
  fs.writeFileSync(file('audio.wav'),wave);
  const app=await launchElectronApp({fixture,profile,env});
  const ui=app.evaluate;
  const until=(expr,label)=>waitUntil(()=>ui(expr),label);
  const shot=async name=>{
    const snap=await app.send('Page.captureScreenshot',{format:'png'});
    fs.writeFileSync(path.join(fixture,name+'.png'),Buffer.from(snap.result.data,'base64'));
  };
  const open=async (name,expr)=>{
    const row=`[...document.querySelectorAll('#wsTree .fname')].find(n=>n.textContent===${JSON.stringify(name)})`;
    await until('!!'+row,name+' tree');
    await ui(row+'.click()');
    await until(expr,name+' content');
    if(name!=='report.pdf') console.log('PASS preview',name);
  };
  try {
    console.log('Preview fixture',fixture);
    await app.send('Emulation.setDeviceMetricsOverride',{width:1366,height:768,deviceScaleFactor:1,mobile:false});
    await open('report.pdf',"!!document.querySelector('.pdf-page:not([data-loading]) img, .pdf-page .fv-note')");
    const pdfPage = n => `document.querySelector('.pdf-page[data-page="${n}"]')`;
    for(const [i,text] of ['项目报告','下一步行动'].entries()){
      const page=pdfPage(i+1);
      await ui(page+".scrollIntoView({block:'center'})");
      await until(page+".dataset.loading!=='true' && !!"+page+".querySelector('img,.fv-note')",'PDF page');
      assert.equal(await ui(page+".querySelector('.fv-note')?.textContent || ''"),'');
      assert.ok(await ui(page+".querySelector('img').naturalWidth>0"));
      assert.ok(await ui(page+`.querySelector('.pdf-text-layer')?.textContent.includes('${text}')`),'PDF text '+text);
      await shot('page-'+(i+1));
    }
    console.log('PASS preview PDF images and selectable text on both pages');
    const office="document.querySelector('.office-frame')?.contentDocument?.querySelector('#content')?.textContent";
    for(const [name,label] of [['report.docx','项目进展报告'],['budget.xlsx','项目预算'],['presentation.pptx','项目成果汇报']]){
      await open(name,office+`?.includes('${label}')`);
      await shot(name);
    }
    await open('list.csv',"document.querySelector('.csv-table')?.textContent.includes('Sample')");
    await open('list.tsv',"document.querySelector('.csv-table')?.textContent.includes('Record')");
    await open('note.md',"document.querySelector('.md-view h1')?.textContent.includes('Preview heading')");
    await open('plain.txt',"document.querySelector('.file-editor-input')?.value.includes('Plain sample')");
    await open('code.js',"document.querySelector('.file-editor-input')?.value.includes('example')");
    await open('image.png',"document.querySelector('#pvBody img.pv-img')?.naturalWidth>0");
    await open('sample.svg',"document.querySelector('#pvBody img.pv-svg')?.naturalWidth>0");
    await open('audio.wav',"document.querySelector('#pvBody audio')?.duration===1");
    await ui(`(async () => {
      const { decorateArtifactCard } = await import('./js/artifacts.mjs');
      const card = document.createElement('button');
      card.id = 'audioCardFixture';
      decorateArtifactCard(card, 'audio.wav', document.querySelector('#pvBody audio').currentSrc, { bytes: ${wave.length} });
      document.body.append(card);
    })()`);
    await until("document.querySelector('#audioCardFixture .artifact-media-info')?.textContent === '7.9 KB · 0:01'",
      'Audio card displays file size and decoded duration');
    await ui("document.querySelector('#audioCardFixture').remove()");
    await open('movie.mp4',"document.querySelector('#pvBody video')?.videoWidth>0");
    await ui("window.addEventListener('message',e=>{if(e.data==='html-ready' && e.source===document.querySelector('#pvBody iframe')?.contentWindow) window.previewReady=true})");
    await open('page.html',"window.previewReady===true");
    await app.close();
  } catch(error) {
    await shot('failure').catch(()=>{});
    await app.stop();
    throw error;
  }
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fixture=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'halo-file-previews-')));
  for(const format of ['word','excel','powerpoint','pdf'])
    await runOffice({action:'run',script:path.resolve('assets/office-examples',format+'.cjs')},fixture);
  await verifyFilePreviews(fixture);
}
