// Tool results, Markdown/local links and unlinked absolute paths share the same file types.
const artifactExtension = /\.(?:pdf|docx?|xlsx?|pptx?|png|jpe?g|webp|gif|bmp|ico|avif|svg|csv|tsv|html?|md|markdown|txt|srt|zip|mp4|webm|mov|m4v|ogv|mp3|wav|m4a|aac|ogg|opus|flac)/.source;
const artifactEnd = new RegExp(artifactExtension + '$', 'i');
const barePath = new RegExp(String.raw`(?:^|[\s*\`("'：])((?:[a-z]:[\\/]|\/(?!\/))[^\r\n<>|"*\`?]+?${artifactExtension})(?=$|[\s*\`"')（），。；,;])`, 'gim');

export function localFilePath(value, cwd) {
  if (typeof value !== 'string') return null;
  let p = value.trim().replace(/^<|>$/g, '').replace(/\\/g, '/');
  if (p.startsWith('halo-preview://local/')) { try { p=decodeURIComponent(p.slice(21)); } catch {return null;} }
  p = p.replace(/^file:\/\/(?=\/[^/])/i, '').replace(/^\/(?=[a-z]:\/)/i, '');
  if (!p || p.includes('\0') || p.startsWith('//') || (/^[a-z][a-z0-9+.-]*:/i.test(p) && !/^[a-z]:\//i.test(p))) return null;
  if (!/^(?:[a-z]:\/|\/)/i.test(p)) {
    if (!cwd) return null;
    p = cwd.replace(/\\/g,'/').replace(/\/$/,'')+'/'+p;
  }
  const [root, ...segments] = p.split('/'), parts = [];
  for (const part of segments) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return root + '/' + parts.join('/');
}
export function artifactPath(value, cwd) {
  const file = localFilePath(value, cwd);
  return file && artifactEnd.test(file) ? file : null;
}
export function replyArtifacts(text, cwd, { renderedLinks = false } = {}) {
  const files = new Map();
  // The renderer already has the actual link destinations. Don't also treat
  // part of a link (or an example in a code block) as a second bare file.
  text = text.replace(/^(?:```|~~~)[^\n]*\n[\s\S]*?^(?:```|~~~)[ \t]*$/gm, '')
    .replace(/!?\[[^\]\n]*\]\((?:<([^>\r\n]+)>|((?:[^()\r\n]|\([^()\r\n]*\))+))\)/g, (_, angle, bare) => {
      const p = !renderedLinks && artifactPath(angle || bare, cwd);
      if (p) files.set(p.toLowerCase(), p);
      return '';
    });
  // Final replies may deliver a path in inline code instead of a Markdown link.
  for (const match of text.matchAll(/`([^`\r\n]+)`/g)) {
    const value=match[1];
    if (!/[\\/]/.test(value)) continue;
    const p=artifactPath(value,cwd);
    if(p)files.set(p.toLowerCase(),p);
  }
  // Models also deliver unlinked absolute paths, often wrapped in bold text.
  // Validate candidates through artifactFiles before displaying any cards.
  for (const match of text.matchAll(barePath)) {
    const p = artifactPath(match[1], cwd);
    if (p) files.set(p.toLowerCase(), p);
  }
  return [...files.values()];
}

const deliveryWords = /^(?:(?:点击|点此|直接|立即|在线|播放|观看|查看|预览|打开|试听|下载|获取|保存|保存至|保存到|已保存|已保存至|已保存到|输出|访问|展示|浏览|生成|交付|成品|最终|本地|完整|文件|路径|文件路径|保存路径|输出路径|输出文件|位置|链接|地址|图片|图像|插画|海报|动图|矢量图|视频|音频|字幕|中文字幕|成片|短片|录音|片段|文档|报告|表格|演示文稿|幻灯片|网页|页面|压缩包|svg|png|jpe?g|webp|gif|bmp|ico|avif|pdf|word|docx?|excel|xlsx?|ppt|pptx?|csv|tsv|srt|html?|md|markdown|zip|mp4|webm|mov|m4v|ogv|mp3|wav|m4a|aac|ogg|opus|flac|play|watch|preview|listen|open|view|download|click|here|to|the|file|path|saved|image|img|picture|photo|video|audio|subtitles?|clip|film|doc|document|report|sheet|table|slides|page|link|output|final))+$/i;
const deliveryActionPrefix = /^(?:(?:点击|点此|直接|立即)?(?:查看|打开|预览|下载|播放|观看|试听|保存|获取)|(?:click\s+(?:here\s+)?to\s+)?(?:view|open|preview|download|play|watch|listen)(?:\s+|$))/i;
const sentencePunctuation = /[，,。；;！？!?]/;
const stripSymbols = text => text.replace(/[\s\p{P}▶▷►⏵🎬🎥🔊🔈🔉⏯️🖼📄📎📥🔗]/gu, '');

function stripFileTokens(text, file) {
  const full = file.toLowerCase();
  const name = full.split('/').pop();
  const stem = name.replace(/\.[^.]+$/, '');
  let out = text.trim().toLowerCase().replace(/\\/g, '/');
  const named = out.includes(full) || out.includes(name);
  out = out.replaceAll(full, '').replaceAll(name, '');
  if (stem && stem.length >= 3) out = out.replaceAll(stem, '');
  return { rest: stripSymbols(out), named };
}

function isRedundantDeliveryLink(lineText, linkText, file) {
  const raw = lineText.trim();
  if (!raw || sentencePunctuation.test(raw)) return false;
  const { rest, named } = stripFileTokens(raw, file);
  if (!rest) return named;
  if (deliveryWords.test(rest)) return true;
  const cleanLink = linkText.trim();
  const outside = stripSymbols(raw.replace(cleanLink, ''));
  if (outside && !deliveryWords.test(outside)) return false;
  if (cleanLink.length <= 24 && deliveryActionPrefix.test(cleanLink)) return true;
  if (outside && deliveryWords.test(outside) && cleanLink.length <= 24) return true;
  return false;
}

function extractStandalonePath(nodes, cwd, delivered) {
  const fullText = nodes.map(node => node.textContent).join('').trim();
  if (!fullText || sentencePunctuation.test(fullText)) return false;
  const codes = nodes.flatMap(node => node.nodeType === 1
    ? [...(node.matches('code') ? [node] : []), ...node.querySelectorAll('code')] : []);
  if (codes.length === 1) {
    const codeText = codes[0].textContent.trim();
    const resolved = artifactPath(codeText, cwd);
    if (!resolved || !delivered.has(resolved.toLowerCase())) return false;
    const outside = stripSymbols(fullText.replace(codeText, ''));
    return !outside || deliveryWords.test(outside);
  }
  if (codes.length > 1) return false;
  const match = fullText.match(/^(?:([^:：\n]{1,18})[:：]\s*)?(.+)$/);
  if (!match) return false;
  const prefix = stripSymbols(match[1] || '');
  if (prefix && !deliveryWords.test(prefix)) return false;
  const candidate = match[2].trim().replace(/^[<"'`]+|[>"'`]+$/g, '');
  const resolved = artifactPath(candidate, cwd);
  return !!(resolved && delivered.has(resolved.toLowerCase()));
}

// Hide redundant delivery rows (links, bare paths, duplicate inline images) once
// their local file has a unified bottom card. Keep the original nodes so a later
// file check can restore unavailable links without mutating raw history text.
export function filterArtifactPlayback(root, cwd, files = []) {
  if (root.dataset?.artifactEmpty) { root.hidden = false; delete root.dataset.artifactEmpty; }
  for (const node of root.querySelectorAll('[data-artifact-playback]')) {
    if (node.dataset.artifactPlayback === 'line') node.replaceWith(...node.childNodes);
    else { node.hidden = false; delete node.dataset.artifactPlayback; }
  }
  const delivered = new Set(files.map(file => (artifactPath(file, cwd) || String(file || '').replace(/\\/g, '/')).toLowerCase()).filter(Boolean));
  if (!delivered.size) return;
  for (const block of root.querySelectorAll('p, li')) {
    if (block.closest('blockquote, table, pre') || block.querySelector('ul, ol, input, video, audio')) continue;
    const lines = [{ nodes: [] }], breaks = [];
    for (const node of block.childNodes) {
      if (node.nodeName === 'BR') { breaks.push(node); lines.push({ nodes: [] }); }
      else lines.at(-1).nodes.push(node);
    }
    for (const line of lines) {
      const elements = line.nodes.flatMap(node => node.nodeType === 1 ? [node, ...node.querySelectorAll('*')] : []);
      const imgs = elements.filter(node => node.nodeName === 'IMG');
      if (imgs.length) {
        const matchedImgs = imgs.filter(img => {
          const file = artifactPath(img.getAttribute('src'), cwd);
          return !!(file && delivered.has(file.toLowerCase()));
        });
        if (matchedImgs.length) {
          const textOnly = line.nodes.map(node => node.textContent).join('').trim();
          const allInline = elements.every(node => /^(IMG|A|B|STRONG|I|EM|SPAN|DEL)$/.test(node.nodeName));
          if (allInline && matchedImgs.length === imgs.length && (!textOnly || deliveryWords.test(stripSymbols(textOnly)))) {
            const hidden = root.ownerDocument.createElement('span');
            hidden.dataset.artifactPlayback = 'line'; hidden.hidden = true;
            line.nodes[0].before(hidden); hidden.append(...line.nodes);
            line.hidden = true;
          } else {
            for (const img of matchedImgs) { img.dataset.artifactPlayback = 'media'; img.hidden = true; }
          }
        }
        continue;
      }
      if (elements.some(node => !/^(A|B|STRONG|I|EM|SPAN|CODE|DEL)$/.test(node.nodeName))) continue;
      const links = elements.filter(node => node.nodeName === 'A' && node.hasAttribute('href'));
      let redundant = false;
      if (links.length === 1 && !links[0].closest('code')) {
        const file = artifactPath(links[0].getAttribute('href'), cwd);
        if (file && delivered.has(file.toLowerCase())) {
          redundant = isRedundantDeliveryLink(line.nodes.map(node => node.textContent).join(''), links[0].textContent, file);
        }
      } else if (links.length === 0) {
        redundant = extractStandalonePath(line.nodes, cwd, delivered);
      }
      if (!redundant) continue;
      const hidden = root.ownerDocument.createElement('span');
      hidden.dataset.artifactPlayback = 'line'; hidden.hidden = true;
      line.nodes[0].before(hidden); hidden.append(...line.nodes);
      line.hidden = true;
    }
    if (!lines.some(line => line.hidden)) continue;
    const visible = lines.map((line, index) => !line.hidden && line.nodes.some(node => node.textContent.trim() || (node.nodeType === 1 && !node.hidden && node.querySelector?.('img:not([hidden])'))) ? index : -1).filter(index => index >= 0);
    const keepBreaks = new Set(visible.slice(1).map(index => index - 1));
    breaks.forEach((node, index) => {
      if (!keepBreaks.has(index)) { node.dataset.artifactPlayback = 'space'; node.hidden = true; }
    });
    if (!visible.length) { block.dataset.artifactPlayback = 'empty'; block.hidden = true; }
  }
  for (const list of root.querySelectorAll('ul, ol')) {
    if (list.children.length && [...list.children].every(node => node.hidden)) {
      list.dataset.artifactPlayback = 'empty'; list.hidden = true;
    }
  }
  if (root.children.length && [...root.children].every(node => node.hidden)) {
    root.dataset.artifactEmpty = '1';
    root.hidden = true;
  }
}

import { formatFileSize } from './file-size.mjs';

const fileDesigns = {
  srt: ['text','字幕文件','<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M6 12h4m3 0h5M6 16h7m3 0h2"/>'],
  audio: ['audio','音频','<path d="M5 12v0M8 8v8M11 5v14M14 9v6M17 7v10M20 11v2"/>'],
  video: ['video','视频','<rect x="3" y="5" width="12" height="14" rx="2"/><path d="m15 10 6-4v12l-6-4"/>'],
  pptx: ['slides','演示文稿','<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21l4-4 4 4M8 8h8M8 12h4"/>'],
  pdf: ['pdf','PDF 文档','<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z"/><path d="M14 3v6h6M8 13h8M8 17h5"/>'],
  docx: ['word','Word 文档','<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z"/><path d="M14 3v6h6M8 12h8M8 15h8M8 18h5"/>'],
  xlsx: ['sheet','Excel 表格','<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M3 14h18M9 9v11M15 9v11"/>'],
  csv: ['sheet','CSV 表格','<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M3 14h18M9 9v11M15 9v11"/>'],
  image: ['image','图片','<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m3 17 6-6 4 4 3-3 5 5"/>'],
  html: ['code','网页','<path d="m8 6-6 6 6 6M16 6l6 6-6 6M14 3l-4 18"/>'],
  md: ['markdown','Markdown 文档','<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z"/><path d="M14 3v6h6M7.5 16.5v-4l2 2 2-2v4M14.5 12.5v4m-1.5-1.5 1.5 1.5 1.5-1.5"/>'],
  zip: ['archive','压缩文件','<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M11 3v3h2v3h-2v3h2v3M10 15h4v3h-4z"/>'],
  text: ['text','文本文件','<path d="M6 3h12v18H6zM9 8h6M9 12h6M9 16h4"/>']
};
/** @param {HTMLButtonElement} button @param {string} file @param {string} imageURL @param {{bytes?:number}} [options] */
export function decorateArtifactCard(button, file, imageURL, { bytes } = {}) {
  const name = file.split(/[\\/]/).pop();
  const ext = name.split('.').pop().toLowerCase();
  const key = ({ppt:'pptx',doc:'docx',xls:'xlsx',htm:'html',markdown:'md',tsv:'csv',mp4:'video',webm:'video',mov:'video',m4v:'video',ogv:'video',mp3:'audio',wav:'audio',m4a:'audio',aac:'audio',ogg:'audio',opus:'audio',flac:'audio'})[ext] || (/^(png|jpe?g|gif|webp|bmp|ico|avif|svg)$/.test(ext) ? 'image' : ext);
  const [kind,description,paths] = fileDesigns[key] || fileDesigns.text;
  button.className = 'artifact-card artifact-' + kind;
  button.title = file;
  button.setAttribute('aria-label', '预览' + description + '：' + name);
  const art = document.createElement('span');art.className='artifact-art';
  art.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true">'+paths+'</svg>';
  const mediaInfo = document.createElement('span'); mediaInfo.className = 'artifact-media-info';
  const size = formatFileSize(bytes);
  let durationPill = null;
  const showDuration = duration => {
    const seconds = Math.round(duration);
    const valid = Number.isFinite(duration) && duration >= 0;
    const time = valid ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : '时长未知';
    mediaInfo.textContent = `${size} · ${time}`;
    if (durationPill) {
      durationPill.textContent = valid ? time : '';
      durationPill.hidden = !valid;
    }
  };
  showDuration(NaN);
  if(kind==='image') {
    const thumbnail=document.createElement('img');thumbnail.src=imageURL;thumbnail.alt='';thumbnail.loading='lazy';thumbnail.decoding='async';
    thumbnail.onerror=()=>thumbnail.remove();art.appendChild(thumbnail);
  } else if (kind === 'video') {
    const thumbnail = document.createElement('video');
    thumbnail.className = 'artifact-video-thumbnail';
    thumbnail.muted = true; thumbnail.playsInline = true; thumbnail.preload = 'metadata';
    thumbnail.tabIndex = -1; thumbnail.setAttribute('aria-hidden', 'true');
    // Decode a single frame locally; playback belongs to the center preview.
    thumbnail.onloadedmetadata = () => {
      showDuration(thumbnail.duration);
      if (Number.isFinite(thumbnail.duration) && thumbnail.duration > 0) {
        try { thumbnail.currentTime = Math.min(0.1, thumbnail.duration / 2); } catch {}
      }
    };
    thumbnail.onerror = () => thumbnail.remove();
    thumbnail.src = imageURL;
    const play = document.createElement('span'); play.className = 'artifact-video-play';
    play.setAttribute('aria-hidden', 'true');
    play.innerHTML = '<svg viewBox="0 0 16 16"><path d="m6 3 7 5-7 5z"/></svg>';
    durationPill = document.createElement('span'); durationPill.className = 'artifact-video-duration';
    durationPill.setAttribute('aria-hidden', 'true'); durationPill.hidden = true;
    art.append(thumbnail, play, durationPill);
  } else if (kind === 'audio') {
    const audio = document.createElement('audio'); audio.preload = 'metadata'; audio.hidden = true;
    audio.onloadedmetadata = () => showDuration(audio.duration);
    audio.onerror = () => showDuration(NaN);
    audio.src = imageURL; art.append(audio);
  }
  const copy=document.createElement('span');copy.className='artifact-copy';
  const label=document.createElement('span');label.className='artifact-name';label.textContent=name;
  const meta=document.createElement('span');meta.className='artifact-meta';
  const badge=document.createElement('span');badge.className='artifact-kind';badge.textContent=ext.toUpperCase();
  const hint=document.createElement('span');hint.textContent=description;
  meta.append(badge,hint);copy.append(label,meta);
  if (kind !== 'video' && kind !== 'audio') {
    const sizeLabel = document.createElement('span'); sizeLabel.className = 'artifact-size';
    sizeLabel.textContent = `· ${size}`; meta.append(sizeLabel);
  }
  if (kind === 'video' || kind === 'audio') copy.append(mediaInfo);
  const arrow=document.createElement('span');arrow.className='artifact-open';arrow.setAttribute('aria-hidden','true');arrow.innerHTML='<svg viewBox="0 0 24 24"><path d="m9 5 7 7-7 7"/></svg>';
  button.append(art,copy,arrow);
}
