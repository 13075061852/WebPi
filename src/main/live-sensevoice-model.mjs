import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, lstatSync } from 'node:fs';
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Pin the conversion, vocabulary, byte lengths and digests as a single unit.
const repository = 'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17';
const revision = '2365baeacb507f821a0c8120fcee3d484dba7a07';
const files = [
  { name: 'tokens.txt', size: 315894, digest: 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc' },
  { name: 'model.int8.onnx', size: 239233841, digest: 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51' },
];
const total = files.reduce((sum, file) => sum + file.size, 0);
const corrupt = new Set();
const attribution = [
  'SenseVoiceSmall by FunAudioLLM / FunASR, Alibaba Group.',
  'Original model: https://huggingface.co/FunAudioLLM/SenseVoiceSmall',
  'FunASR Model License v1.1: https://github.com/QwenAudio/SenseVoice/blob/main/MODEL_LICENSE.md',
  'ONNX INT8 conversion and vocabulary by sherpa-onnx: ' + repository + '/tree/' + revision,
].join('\n') + '\n';

function present(dir, file) {
  try {
    const stat = lstatSync(path.join(dir, file.name));
    return stat.isFile() && stat.size === file.size;
  } catch { return false; }
}

// Settings can check availability synchronously. Never feed native code
// unchecked bytes: verify both files again before creating the recognizer.
export function senseVoiceReady(modelDir) {
  return !corrupt.has(modelDir) && files.every(file => present(modelDir, file));
}

async function matches(dir, file, signal) {
  if (!present(dir, file)) return false;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path.join(dir, file.name), { signal })) hash.update(chunk);
  return hash.digest('hex') === file.digest;
}

export async function verifySenseVoice(modelDir, signal) {
  for (const file of files) {
    if (!await matches(modelDir, file, signal)) {
      // A same-length corrupted file must not leave the install button disabled.
      if (present(modelDir, file)) corrupt.add(modelDir);
      throw Error('请在实时语音设置中安装或修复 SenseVoiceSmall');
    }
  }
  corrupt.delete(modelDir);
}

async function download(file, dest, signal, fetcher, progress) {
  const temp = dest + '.' + randomUUID() + '.part';
  const output = await open(temp, 'wx', 0o600);
  try {
    try {
      const response = await fetcher(repository + '/resolve/' + revision + '/' + file.name, { signal, credentials: 'omit' });
      if (!response.ok || !response.body) throw Error('下载失败');
      const reader = response.body.getReader();
      const hash = createHash('sha256');
      let size = 0, reported = 0;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > file.size) throw Error('文件过大');
          hash.update(value);
          await output.writeFile(value);
          if (size - reported >= 1024 * 1024 && size < file.size) {
            reported = size;
            progress(size);
          }
        }
      } finally { await reader.cancel().catch(() => {}); }
      if (size !== file.size || hash.digest('hex') !== file.digest) throw Error('文件校验失败');
    } finally { await output.close(); }
    signal.throwIfAborted();
    await rename(temp, dest);
  } finally { await rm(temp, { force: true }); }
}

/**
 * @param {{modelDir:string, signal?:AbortSignal, onProgress?:(info:{received:number,total:number})=>void,
 *          fetcher?:typeof fetch}} options
 */
export async function installSenseVoice({ modelDir, signal, onProgress, fetcher = globalThis.fetch }) {
  const deadline = AbortSignal.timeout(15 * 60 * 1000);
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let received = 0;
  const progress = (n = 0) => onProgress?.({ received: received + n, total });
  try {
    stop.throwIfAborted();
    await mkdir(modelDir, { recursive: true });
    await writeFile(path.join(modelDir, 'NOTICE.txt'), attribution, { flag: 'wx', encoding: 'utf8' })
      .catch(err => { if (err.code !== 'EEXIST') throw err; });
    progress();
    for (const file of files) {
      if (!await matches(modelDir, file, stop)) {
        await download(file, path.join(modelDir, file.name), stop, fetcher, progress);
      }
      received += file.size;
      progress();
    }
    corrupt.delete(modelDir);
    return true;
  } catch (error) {
    if (signal?.aborted) throw Object.assign(Error('模型安装已取消'), { name: 'AbortError' });
    if (error?.code === 'ENOSPC') throw Error('磁盘空间不足，无法安装 SenseVoiceSmall');
    throw Error('SenseVoiceSmall 安装失败，请检查网络、代理和模型目录后重试');
  }
}
