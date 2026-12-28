import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export async function resolveImageCredential(runtime) {
  // Public Pi auth resolver refreshes and persists subscription tokens as needed.
  const result = await runtime.getAuth('openai-codex');
  const access = result?.auth?.apiKey;
  if (!access) throw Error('请先在模型登录中登录 OpenAI Codex 订阅账户');
  let claims;
  try { claims = JSON.parse(Buffer.from(access.split('.')[1], 'base64url').toString('utf8')); } catch { throw Error('OpenAI Codex 订阅凭据无效，请重新登录'); }
  const accountId = claims['https://api.openai.com/auth']?.chatgpt_account_id;
  if (!accountId) throw Error('登录凭据缺少订阅账户信息，请重新登录 OpenAI Codex');
  return {access, accountId};
}

let imageInFlight = false;
const imageQueue = [];
const LIMIT = 32 * 1024 * 1024;
const ASPECT_HINTS = Object.freeze({
  '1:1': 'Use a 1:1 square aspect ratio.',
  '16:9': 'Use a 16:9 horizontal widescreen aspect ratio.',
  '9:16': 'Use a 9:16 vertical portrait aspect ratio.',
  '4:3': 'Use a 4:3 horizontal aspect ratio.',
  '3:4': 'Use a 3:4 vertical portrait aspect ratio.',
  '3:2': 'Use a 3:2 landscape aspect ratio.',
  '2:3': 'Use a 2:3 portrait aspect ratio.',
});

export async function acquireImageSlot(signal) {
  signal?.throwIfAborted();
  if (!imageInFlight) {
    imageInFlight = true;
    return;
  }
  await new Promise((resolve, reject) => {
    const entry = {
      resolve: () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      },
    };
    const onAbort = () => {
      const idx = imageQueue.indexOf(entry);
      if (idx >= 0) imageQueue.splice(idx, 1);
      reject(signal.reason || Error('生图任务已取消'));
    };
    imageQueue.push(entry);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function releaseImageSlot() {
  const next = imageQueue.shift();
  if (next) next.resolve();
  else imageInFlight = false;
}

export function buildImageInstructions(args = {}) {
  const parts = ['Generate exactly one image using image_generation. Follow the user prompt. Preserve requested details in reference images.'];
  if (args.aspect_ratio && ASPECT_HINTS[args.aspect_ratio]) parts.push(ASPECT_HINTS[args.aspect_ratio]);
  if (args.background === 'transparent') parts.push('Render the subject cleanly on a transparent background.');
  else if (args.background === 'opaque') parts.push('Use a complete opaque background.');
  return parts.join(' ');
}

function formatImageErrorReason(error) {
  if (!error) return '';
  const code = String(error.code || error.type || '');
  const message = String(error.message || error.reason || '').trim();
  if (code === 'server_is_overloaded' || /overloaded/i.test(message)) {
    return 'OpenAI 服务端当前过载，请稍后重试';
  }
  if (code === 'content_policy_violation' || /safety|policy|refus/i.test(message)) {
    return `触发内容安全限制${message ? `：${message}` : ''}`;
  }
  return message || code;
}

function extractMessageFeedback(output) {
  if (!Array.isArray(output)) return '';
  for (const item of output) {
    if (item?.type !== 'message' || !Array.isArray(item.content)) continue;
    for (const part of item.content) {
      const text = String(part?.refusal || part?.text || '').trim();
      if (text) return text.slice(0, 200);
    }
  }
  return '';
}

export async function readGeneratedImage(response, signal, onProgress) {
  if (!response.ok) {
    await response.body?.cancel();
    throw Error(`订阅生图请求失败（HTTP ${response.status}）${response.status === 401 ? '，请重新登录 OpenAI Codex' : response.status === 429 ? '，额度或请求频率受限，请稍后再试' : ''}`);
  }
  const reader = response.body.getReader();
  onProgress?.('generating');
  const decoder = new TextDecoder();
  let pending = '', bytes = 0, image = null, completed = false, streamError = null, messageFeedback = '';
  const findCompletedImage = output => Array.isArray(output)
    ? output.find(item => item?.type === 'image_generation_call' && item.result && (!item.status || item.status === 'completed'))?.result || null
    : null;
  const parse = line => {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    const event = JSON.parse(data);
    if (event.type === 'error') {
      // Wait for any trailing response.failed payload: Codex may already include
      // a completed image_generation_call before failing the post-image text turn.
      streamError = event.error || event;
      return;
    }
    if (event.type === 'response.output_item.done' && event.item?.type === 'image_generation_call' && event.item.result) {
      image = event.item.result;
    }
    if (event.type === 'response.completed' || event.type === 'response.done') {
      completed = true;
      image ||= findCompletedImage(event.response?.output);
      messageFeedback ||= extractMessageFeedback(event.response?.output);
      return;
    }
    if (event.type === 'response.failed' || event.type === 'response.incomplete') {
      streamError = event.response?.error || event.error || event.response?.incomplete_details || streamError || { type: event.type };
      const rescued = findCompletedImage(event.response?.output);
      if (rescued) {
        image = rescued;
        completed = true;
        return;
      }
      if (image) {
        completed = true;
        return;
      }
      const reason = formatImageErrorReason(streamError);
      throw Error(reason ? `生图服务未完成请求（${reason}）` : '生图服务未完成请求，请检查账户权限或稍后重试');
    }
  };
  try {
    while (true) {
      signal?.throwIfAborted();
      const {done, value} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > LIMIT) throw Error('生图响应超过 32 MB 限制');
      pending += decoder.decode(value, {stream:true});
      let end;
      while ((end = pending.indexOf('\n')) >= 0) {
        parse(pending.slice(0, end));
        pending = pending.slice(end + 1);
      }
    }
    pending += decoder.decode();
    if (pending.trim()) parse(pending);
    if (streamError && (!completed || !image)) {
      const reason = formatImageErrorReason(streamError);
      throw Error(reason ? `生图服务未完成请求（${reason}）` : '生图服务未完成请求，请检查账户权限或稍后重试');
    }
    if (!completed || !image) {
      throw Error(messageFeedback
        ? `服务未返回完整图片（${messageFeedback}）；未保存文件，也不会自动重复扣用额度`
        : '服务未返回完整图片；未保存文件，也不会自动重复扣用额度');
    }
    const buffer = Buffer.from(image, 'base64');
    const png = buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
    const jpeg = buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255;
    const webp = buffer.toString('ascii',0,4) === 'RIFF' && buffer.toString('ascii',8,12) === 'WEBP';
    if (!png && !jpeg && !webp) throw Error('生图返回的数据不是受支持的图片');
    return {buffer, extension:png?'png':jpeg?'jpg':'webp'};
  } finally { await reader.cancel().catch(()=>{}); reader.releaseLock(); }
}

export function imageTool(cwd, getCredential) {
  return {
    name:'image_generate', label:'图片生成',
    description:'用已登录的 Codex 订阅生成或编辑一张图片，消耗订阅额度。仅需点评或提示词时不调用。返回文件待视觉核验。',
    parameters:{type:'object',properties:{
      prompt:{type:'string',minLength:1,maxLength:12000},
      aspect_ratio:{type:'string',enum:['auto',...Object.keys(ASPECT_HINTS)]},
      background:{type:'string',enum:['auto','opaque','transparent']},
      references:{type:'array',items:{type:'string'},maxItems:3,description:'用户指定的本地参考图'}
    },required:['prompt']},
    execute:async(_id,args,signal,onUpdate)=>{
      const startedAt = Date.now();
      signal?.throwIfAborted();
      if (typeof args.prompt !== 'string' || !args.prompt.trim() || args.prompt.length > 12000) throw Error('生图提示词需为 1–12000 字符');
      if (args.references && (!Array.isArray(args.references) || args.references.length > 3)) throw Error('参考图最多3张');
      if (args.aspect_ratio && args.aspect_ratio !== 'auto' && !ASPECT_HINTS[args.aspect_ratio]) throw Error('不支持的画幅比例');
      if (args.background && !['auto', 'opaque', 'transparent'].includes(args.background)) throw Error('不支持的背景模式');
      const progress = stage => onUpdate?.({content:[{type:'text',text:{preparing:'正在准备图片生成…',submitting:'正在提交生图请求…',generating:'正在生成图片…',saving:'正在保存图片…'}[stage]}],details:{imageProgress:{stage,startedAt}}});
      progress('preparing');
      await acquireImageSlot(signal);
      try {
        const credential = await getCredential();
        signal?.throwIfAborted();
        if (!credential?.access || !credential?.accountId) throw Error('请先在模型登录中登录 OpenAI Codex 订阅账户');
        /** @type {Array<{type:'input_text', text:string} | {type:'input_image', image_url:string}>} */
        const content = [{type:'input_text',text:args.prompt}];
        for (const file of args.references || []) {
          if (typeof file !== 'string') throw Error('参考图路径无效');
          const full = path.resolve(cwd,file), stat = await fs.stat(full);
          const mime = {'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp'}[path.extname(full).toLowerCase()];
          if (!mime || !stat.isFile() || stat.size > 8*1024*1024) throw Error('参考图须为 PNG/JPEG/WebP，单张不超过8 MB');
          content.push({type:'input_image',image_url:`data:${mime};base64,${(await fs.readFile(full)).toString('base64')}`});
        }
        const requestSignal = AbortSignal.any([AbortSignal.timeout(180000), ...(signal ? [signal] : [])]);
        progress('submitting');
        const response = await fetch('https://chatgpt.com/backend-api/codex/responses', {
          method:'POST', signal:requestSignal,
          headers:{Authorization:`Bearer ${credential.access}`,'chatgpt-account-id':credential.accountId,originator:'pi','OpenAI-Beta':'responses=experimental','content-type':'application/json',accept:'text/event-stream'},
          body:JSON.stringify({model:'gpt-6-astra',store:false,stream:true,instructions:buildImageInstructions(args),input:[{role:'user',content}],tools:[{type:'image_generation'}],tool_choice:{type:'image_generation'}})
        });
        const {buffer,extension} = await readGeneratedImage(response,requestSignal,progress);
        requestSignal.throwIfAborted();
        progress('saving');
        const dir = path.join(cwd,'output');
        await fs.mkdir(dir,{recursive:true});
        const file = path.join(dir,`image-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${extension}`);
        await fs.writeFile(file,buffer,{flag:'wx'});
        const finishedAt = Date.now();
        const result = {file,bytes:buffer.length,provider:'openai-codex',visualChecked:false,
          ...(args.aspect_ratio && args.aspect_ratio !== 'auto' ? {aspect_ratio: args.aspect_ratio} : {}),
          ...(args.background && args.background !== 'auto' ? {background: args.background} : {}),
          sha256:crypto.createHash('sha256').update(buffer).digest('hex'),
          timing:{startedAt,finishedAt,totalMs:finishedAt-startedAt}};
        return {content:[{type:'text',text:JSON.stringify(result)}],details:result};
      } finally { releaseImageSlot(); }
    }
  };
}
