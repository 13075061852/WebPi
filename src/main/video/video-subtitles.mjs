import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function resolveSubtitleScript() {
  const raw = fileURLToPath(new URL('../../../assets/skills/halo-video-subtitles/scripts/subtitle.cjs', import.meta.url));
  const unpacked = raw.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');
  if (unpacked !== raw && fs.existsSync(unpacked)) return unpacked;
  return raw;
}

function runSubtitleScript(cliArgs, cwd, signal, timeoutMs) {
  if (signal?.aborted) return Promise.reject(Error('字幕任务已取消'));
  const script = resolveSubtitleScript();
  if (!fs.existsSync(script)) return Promise.reject(Error(`字幕脚本不存在：${script}`));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...cliArgs], {
      cwd,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '', done = false;
    const finish = (error, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      error ? reject(error) : resolve(value);
    };
    const onAbort = () => {
      try { child.kill(); } catch {}
      finish(Error('字幕任务已取消'));
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(Error(`字幕处理超时（${Math.round(timeoutMs / 1000)} 秒），已结束`));
    }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout = (stdout + chunk).slice(-200000); });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-32000); });
    child.on('error', error => finish(error));
    child.on('close', code => {
      if (code !== 0) return finish(Error((stderr || stdout || `字幕脚本异常退出 (${code})`).trim()));
      finish(null, { stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

function parseJsonOrText(text) {
  try { return JSON.parse(text); } catch { return { output: text }; }
}

export function videoSubtitlesTool(cwd) {
  return {
    name: 'video_subtitles',
    label: '视频字幕',
    description: '已有视频配字幕。status 查环境，inspect 查媒体信息，transcribe 本地转录，make_srt 校验导出，render 烧录并校验解码，frames 抽帧供视觉检查。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'inspect', 'transcribe', 'make_srt', 'render', 'frames'] },
        input: { type: 'string', description: '视频路径，frames 传成片' },
        output: { type: 'string', description: '新文件路径，依操作为项目 JSON、SRT 或 MP4' },
        project: { type: 'string', description: 'make_srt 校对稿 JSON 路径' },
        srt: { type: 'string', description: 'render 字幕路径' },
        reference: { type: 'string', description: 'frames 原片路径' },
        dir: { type: 'string', description: 'frames 输出目录' },
        at: { type: 'string', description: '抽帧秒数，逗号分隔' },
        language: { type: 'string', description: '源语言代码，如 en' },
        start: { type: 'number', description: '转录起点（秒）' },
        duration: { type: 'number', description: '转录时长（秒）' },
        ffmpeg: { type: 'string', description: 'FFmpeg 程序路径' },
      },
      required: ['action'],
    },
    execute: async (_id, args, signal) => {
      const action = args?.action;
      const resolvePath = value => path.resolve(cwd, String(value));
      const optFfmpeg = args.ffmpeg ? ['--ffmpeg', String(args.ffmpeg)] : [];
      if (action === 'status') {
        const { stdout } = await runSubtitleScript(['status', ...optFfmpeg], cwd, signal, 30000);
        const data = parseJsonOrText(stdout);
        return { content: [{ type: 'text', text: JSON.stringify(data) }], details: data };
      }
      if (action === 'inspect') {
        if (!args.input) throw Error('inspect 必须指定 input 视频路径');
        const { stdout } = await runSubtitleScript(['inspect', '--input', resolvePath(args.input), ...optFfmpeg], cwd, signal, 60000);
        const data = parseJsonOrText(stdout);
        return { content: [{ type: 'text', text: JSON.stringify(data) }], details: data };
      }
      if (action === 'transcribe') {
        if (!args.input || !args.output) throw Error('transcribe 必须指定 input 和 output');
        const out = resolvePath(args.output);
        const cli = ['transcribe', '--input', resolvePath(args.input), '--output', out, ...optFfmpeg];
        if (args.language) cli.push('--language', String(args.language));
        if (args.start !== undefined) cli.push('--start', String(args.start));
        if (args.duration !== undefined) cli.push('--duration', String(args.duration));
        const { stdout } = await runSubtitleScript(cli, cwd, signal, 900000);
        const data = { ok: true, action, project: out, log: stdout };
        return { content: [{ type: 'text', text: JSON.stringify(data) }], details: data };
      }
      if (action === 'make_srt') {
        if (!args.project || !args.output) throw Error('make_srt 必须指定 project 和 output');
        const out = resolvePath(args.output);
        await runSubtitleScript(['make-srt', '--project', resolvePath(args.project), '--output', out, ...optFfmpeg], cwd, signal, 60000);
        const data = { ok: true, action, file: out, files: [out] };
        return { content: [{ type: 'text', text: JSON.stringify(data) }], details: data };
      }
      if (action === 'render') {
        if (!args.input || !args.srt || !args.output) throw Error('render 必须指定 input、srt 和 output');
        const srt = resolvePath(args.srt);
        const out = resolvePath(args.output);
        const { stdout } = await runSubtitleScript(['render', '--input', resolvePath(args.input), '--srt', srt, '--output', out, ...optFfmpeg], cwd, signal, 1800000);
        const data = { ok: true, action, file: out, srt, files: [out, srt], log: stdout };
        return { content: [{ type: 'text', text: JSON.stringify(data) }], details: data };
      }
      if (action === 'frames') {
        if (!args.input || !args.reference || !args.dir) throw Error('frames 必须指定 input、reference 和 dir');
        const dir = resolvePath(args.dir);
        const cli = ['frames', '--input', resolvePath(args.input), '--reference', resolvePath(args.reference), '--dir', dir, ...optFfmpeg];
        if (args.at) cli.push('--at', String(args.at));
        const { stdout } = await runSubtitleScript(cli, cwd, signal, 300000);
        const parsed = parseJsonOrText(stdout);
        const count = Number(parsed?.frames) || 0;
        const images = Array.from({ length: count }, (_, idx) => path.join(dir, `frame-${idx + 1}.jpg`)).filter(file => fs.existsSync(file));
        const data = { ...parsed, images };
        return { content: [{ type: 'text', text: JSON.stringify(data) }], details: data };
      }
      throw Error(`不支持的字幕操作：${action}`);
    },
  };
}
