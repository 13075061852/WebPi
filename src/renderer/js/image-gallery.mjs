/* ============================================================
   Pi Halo — 对话内图片收集（用于灯箱左右切换浏览）
   ============================================================ */

export const CONVERSATION_IMAGE_SELECTOR = '.msg.user .imgs img, .md img';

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
      };
    }
    return { gallery: [], initialIndex: 0 };
  }
  return { gallery, initialIndex };
}
