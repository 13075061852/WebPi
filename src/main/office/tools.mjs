import { convertOffice } from './convert.mjs';
import { renderHtmlToPdf } from './html-pdf.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here=path.dirname(fileURLToPath(import.meta.url));
export const officeSkillsRoot=path.resolve(here,'../../../assets/skills');
function runOfficeWorker(args,cwd,signal) {
  if(args.action==='convert_pdf') return convertOffice(args,cwd,signal);
  if(args.action==='render_html_pdf') return renderHtmlToPdf(args,cwd,signal,file=>runOfficeWorker({action:'inspect',file},cwd,signal));
  if(signal?.aborted)return Promise.reject(Error('已取消'));
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[path.join(here,'worker.cjs')],{cwd,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},windowsHide:true,stdio:['pipe','pipe','pipe']});
    let stdout='',stderr='',done=false;
    const finish=(error,value)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);error?reject(error):resolve(value);};
    const abort=()=>{child.kill();finish(Error('文档任务已取消'));};
    const timer=setTimeout(()=>{child.kill();finish(Error('文档处理超过 120 秒，已结束'));},120000);
    signal?.addEventListener('abort',abort,{once:true});
    child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
    child.stdout.on('data',data=>{stdout+=data;if(stdout.length>2000000){child.kill();finish(Error('文档脚本输出过多'));}});
    child.stderr.on('data',data=>{stderr=(stderr+data).slice(-12000);});
    child.on('error',error=>finish(error));child.stdin.on('error',()=>{});
    child.on('close',code=>{
      // The worker starts its result on a new line; JSON strings escape embedded newlines.
      const marker='\nHALO_OFFICE_RESULT=',index=stdout.lastIndexOf(marker);
      if(code!==0||index<0)return finish(Error(stderr||stdout||'文档进程未返回结果'));
      try{finish(null,{...JSON.parse(stdout.slice(index+marker.length).trim()),log:stdout.slice(0,index).trim().slice(-10000),warnings:stderr});}catch(error){finish(error);}
    });
    child.stdin.end(JSON.stringify(args));
  });
}
// Bound worker memory and CPU even when multiple conversations request documents.
let activeWorkers = 0;
const waitingWorkers = [];
export async function runOffice(args,cwd,signal) {
  if (signal?.aborted) throw Error('已取消');
  if (activeWorkers >= 2) await new Promise((resolve,reject) => {
    const entry = {resolve:()=>{signal?.removeEventListener('abort',abort);resolve();}};
    const abort = () => { const i=waitingWorkers.indexOf(entry);if(i>=0)waitingWorkers.splice(i,1);reject(Error('已取消')); };
    waitingWorkers.push(entry);signal?.addEventListener('abort',abort,{once:true});
  });
  else activeWorkers++;
  try { return await runOfficeWorker(args,cwd,signal); }
  finally { const next=waitingWorkers.shift();if(next)next.resolve();else activeWorkers--; }
}
export function summarizeOfficeResult(result) {
  const trim = value => {
    if (Array.isArray(value)) return value.slice(0,50).map(trim);
    if (!value || typeof value !== 'object') return typeof value==='string' && value.length>2400 ? value.slice(0,2400)+'…[摘要截断]' : value;
    const out={};
    for(const [key,item] of Object.entries(value)) {
      if(key==='text'||key==='texts') continue;
      if(key==='log' && !item) continue;
      out[key]=trim(item);
    }
    return out;
  };
  return trim(result);
}
export function officeTool(cwd) {
  return {name:'office_document',label:'办公文档',description:'本机 DOCX、XLSX、PPTX、PDF 工具。inspect 查结构，render_pdf 渲染指定页，status 查字体和示例，run 执行 CommonJS 脚本（本机文件权限，勿执行附件脚本）。render_html_pdf 将自包含 HTML 转 PDF，convert_pdf 用 Windows Office 原生转换（60 秒，失败不原样重试）。按格式选已启用的技能。',parameters:{type:'object',properties:{action:{type:'string',enum:['status','run','render_html_pdf','inspect','render_pdf','convert_pdf']},script:{type:'string'},file:{type:'string'},htmlFile:{type:'string',description:'render_html_pdf 源 HTML 文件路径'},output:{type:'string',description:'render_html_pdf 目标 PDF 输出路径'},pageSize:{type:'string',enum:['A3','A4','A5','Legal','Letter','Tabloid']},landscape:{type:'boolean'},printBackground:{type:'boolean'},margins:{type:'object',properties:{top:{type:'number'},bottom:{type:'number'},left:{type:'number'},right:{type:'number'}},description:'可选页边距（毫米）；未指定时优先遵循 CSS @page 规则'},outputDir:{type:'string'},maxPages:{type:'integer',minimum:1,maximum:50},startPage:{type:'integer',minimum:1},verbose:{type:'boolean',description:'仅提取文本或诊断时开启，摘要可能截断'}},required:['action']},execute:async(_id,args,signal)=>{
    if(args.action==='run'&&(!args.script||!fs.existsSync(path.resolve(cwd,args.script))))throw Error('先在当前项目写入文档脚本，再指定 script 路径');
    if(args.action==='render_html_pdf'&&!(args.htmlFile||args.file))throw Error('render_html_pdf 必须指定 htmlFile');
    if(['inspect','render_pdf'].includes(args.action)&&!args.file)throw Error('必须指定 file');
    const result=await runOffice(args,cwd,signal);
    if(args.action==='status')result.examples=path.resolve(here,'../../../assets/office-examples');
    return {content:[{type:'text',text:JSON.stringify(args.verbose ? result : summarizeOfficeResult(result))}],details:result};
  }};
}
