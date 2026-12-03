import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function resolveSubtitleScript() {
  const raw = fileURLToPath(new URL('../../assets/skills/halo-video-subtitles/scripts/subtitle.cjs', import.meta.url));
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
    description: '内置视频中文字幕工具（无需手动拼接 subtitle.cjs 或处理 app.asar 路径）。先读取 halo-video-subtitles 技能。支持 status（查环境）、inspect（查视频参数）、transcribe（轻量本地识别生成 project.json）、make_srt（校验并导出 SRT）、render（烧录硬字幕 MP4 并完整验收）、frames（按时间戳抽帧供 read 视觉核对）。render 返回的成品会在回复底部自动显示交付卡片。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'inspect', 'transcribe', 'make_srt', 'render', 'frames'] },
        input: { type: 'string', description: '源视频路径（inspect/transcribe/render/frames）' },
        output: { type: 'string', description: '输出路径（transcribe 的 project.json、make_srt 的 .srt 或 render 的 .mp4）' },
        project: { type: 'string', description: 'make_srt 使用的校对后 project.json 路径' },
        srt: { type: 'string', description: 'render 使用的 .srt 字幕路径' },
        reference: { type: 'string', description: 'frames 对比用的原视频路径' },
        dir: { type: 'string', description: 'frames 输出图片目录' },
        at: { type: 'string', description: 'frames 抽帧秒数列表，逗号分隔，如 "1,42,90"' },
        language: { type: 'string', description: 'transcribe 可选源语言代码，如 en / ja / zh' },
        start: { type: 'number', description: 'transcribe 可选起始秒数' },
        duration: { type: 'number', description: 'transcribe 可选截取时长（秒）' },
        ffmpeg: { type: 'string', description: '可选自定义 FFmpeg 可执行文件路径' },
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
