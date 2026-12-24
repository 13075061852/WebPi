import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { launchElectronApp, waitUntil } from './electron-app.mjs';

// Real Pi sessions under a temporary HOME, kept offline and separate from personal credentials.
export async function launchHistoryFixture(baseline, imageTurns = [1]) {
  const fixture = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'halo-long-history-')));
  const dir = name => { const folder = path.join(fixture, name); fs.mkdirSync(folder); return folder; };
  const project = dir('Project'), profile = dir('profile'), agent = dir('agent');
  const system = process.env.SystemRoot || 'C:/Windows';
  const env = { SystemRoot: system, WINDIR: system, ComSpec: path.join(system, 'System32/cmd.exe'),
    PATH: [path.dirname(process.execPath), path.join(system, 'System32'), path.join(system, 'System32/WindowsPowerShell/v1.0')].join(path.delimiter),
    USERPROFILE: fixture, HOME: fixture, APPDATA: dir('roaming'), LOCALAPPDATA: dir('local'),
    TEMP: fixture, TMP: fixture, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1',
    GH_CONFIG_DIR: dir('gh'), GIT_CONFIG_GLOBAL: path.join(fixture, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
  fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');
  process.env.PI_CODING_AGENT_DIR = agent;
  const { SessionManager } = await import('@earendil-works/pi-coding-agent');
  const turns = 300;
  const long = SessionManager.create(project), short = SessionManager.create(project);
  const user = text => ({type:'text', text});
  for (let i = 1; i <= turns; i++) {
    const timestamp = 1735000000000 + i*10000;
    const content = [user('分析项目进度 ' + i)];
    if (imageTurns.includes(i)) content.push({ type:'image', data:fs.readFileSync('assets/icon-rounded.png','base64'), mimeType:'image/png' });
    long.appendMessage({role:'user', content, timestamp});
    long.appendMessage({role:'assistant', timestamp:timestamp+500, provider:'fixture', model:'offline',
      content:[{type:'thinking',thinking:'检查任务清单和最近一次更改。'},{type:'toolCall',id:'tool-'+i,name:'read',arguments:{path:'tasks.md'}}]});
    long.appendMessage({role:'toolResult',timestamp:timestamp+1000,toolCallId:'tool-'+i,toolName:'read',content:[user('任务清单 '+i+'，进度待检查。'.repeat(40))]});
    long.appendMessage({role:'assistant',timestamp:timestamp+2000,provider:'fixture',model:'offline',
      content:[user('### 进度报告 '+i+'\n\n已完成 **项目进度核对**。\n\n- 需求已确认\n- 界面已检查\n- 测试结果已记录\n\n`revision-'+i+'`')]});
  }
  short.appendMessage({role:'user',content:[user('另一条会话')],timestamp:Date.now()});
  fs.writeFileSync(path.join(profile, 'halo-settings.json'), JSON.stringify({
    cwd: project, projects: [{ cwd: project, lastSession: short.getSessionFile() }], globalProxy: {mode:'direct'},
  }));
  const app = await launchElectronApp({ fixture, profile, env, source:baseline });
  const ui = app.evaluate;
  const until = (expr, msg) => waitUntil(() => ui(expr), msg);
  const choose = file => `[...document.querySelectorAll('#projList .project-conversation-name')].find(b=>b.dataset.conversationFile===${JSON.stringify(file)})`;
  const pickLong = choose(long.getSessionFile()), pickShort = choose(short.getSessionFile());
  const Q = "document.querySelector('#messages')";
  const idle = "document.querySelector('#conversationWaiting').hidden";
  const latest = `${Q}.textContent.includes("revision-${turns}")`;
  return { app, ui, until, turns, pickLong, pickShort, Q, idle, latest };
}
