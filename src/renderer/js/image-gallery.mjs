/* ============================================================
   Pi Halo — 对话内图片收集（用于灯箱左右切换浏览）
   ============================================================ */

export const CONVERSATION_IMAGE_SELECTOR = '.msg.user .imgs img, .md img';

// Use the same Markdown sanitizer as visible messages. A template keeps image
// URLs inert while building the list, including links and fenced examples.
export function earlierConversationImages(parts, renderMarkdown) {
  const template = document.createElement('template');
  const gallery = [];
  for (const { message, part, markdown } of parts) {
    if (!markdown) {
      gallery.push({ name: '附件', ref: { message, part } });
      continue;
    }
    template.innerHTML = renderMarkdown(markdown);
    for (const image of template.content.querySelectorAll('img')) {
      if (!image.src || image.closest('a[href]')) continue;
      const name = image.alt || '截图';
      const match = /^data:image\/png;base64,(\d+)$/.exec(image.src);
      if (match) gallery.push({ name, ref: { message, part, inline: Number(match[1]) } });
      else gallery.push({ name, src: image.src });
    }
  }
  return gallery;
}

export function collectConversationImages(targetImg, root = null) {
  const container = root || targetImg?.closest?.('#messages') || targetImg?.closest?.('.imgs');
  const candidates = container
    ? [...container.querySelectorAll(CONVERSATION_IMAGE_SELECTOR)]
    : (targetImg ? [targetImg] : []);
  const nodes = candidates.filter((el) => el && el.src && !el.closest?.('a[href]'));
  const gallery = nodes.map((el) => ({
    src: el.src,
    name: el.title || el.alt || '截图',
  }));
  const initialIndex = nodes.indexOf(targetImg);
  if (initialIndex < 0) {
    if (targetImg?.src) {
      return {
        gallery: [{ src: targetImg.src, name: targetImg.title || targetImg.alt || '截图' }],
        initialIndex: 0,
        nodes: [targetImg],
      };
    }
    return { gallery: [], initialIndex: 0, nodes: [] };
  }
  return { gallery, initialIndex, nodes };
}
