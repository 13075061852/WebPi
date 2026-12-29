import { collectConversationImages, earlierConversationImages } from './image-gallery.mjs';

// Keep the viewer and its pending history requests bound to the originating session.
export function createImageViewer({ $, S, modalMotion, syncPreviewMotion, toast }) {
  async function openConversationImagePreview(img) {
    if (!img?.src) return;
    const { gallery, initialIndex, nodes } = collectConversationImages(img, $("#messages"));
    if (!gallery.length) return;
    const current = gallery[initialIndex] || gallery[0];
    const prepend = openImagePreview(current.src, current.name, gallery, initialIndex);
    const before = S.historyPager?.before;
    if (!before) return;
    // Snapshot the holes in this gallery before another page can be mounted.
    const missing = S.historyPager.gaps.map(({ start, end, button }) => ({
      start, end, position: nodes.filter(node => node.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).length,
    }));
    const seq = S.sessionSwitchSeq, sessionId = S.state.sessionId;
    const reply = await window.halo.historyImages(sessionId, before).catch(() => null);
    if (reply?.ok && seq === S.sessionSwitchSeq && S.state?.sessionId === sessionId) {
      for (const { start, end, position } of missing.reverse()) {
        prepend(reply.data.filter(part => part.message >= start && part.message < end), position);
      }
    }
  }

  /** @param {{src?:string, name:string, ref?:{message:number,part:number,inline?:number}, queued?:AppQueueImage}[]} [gallery] */
  function openImagePreview(src, name = "截图", gallery = [{ src, name }], initialIndex = 0) {
    /** @type {typeof gallery} */
    const items = Array.isArray(gallery) && gallery.length ? gallery : [{ src, name }];
    let index = Math.max(0, Math.min(items.length - 1, Number(initialIndex) || 0));
    let displayed = index, request = 0;
    const seq = S.sessionSwitchSeq, sessionId = S.state?.sessionId;
    const dialog = document.createElement("dialog");
    dialog.className = "image-viewer";
    dialog.setAttribute("aria-label", "截图预览");
    dialog.innerHTML = '<header><span></span><button type="button" autofocus aria-label="关闭预览">×</button></header><div class="image-viewer-body"><div class="image-viewer-stage"><img alt="" /></div><button class="image-side-nav image-side-prev" type="button" aria-label="上一张" title="上一张 (←)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 7-5 5 5 5"/></svg></button><button class="image-side-nav image-side-next" type="button" aria-label="下一张" title="下一张 (→)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m10 7 5 5-5 5"/></svg></button></div><footer><button class="image-prev" type="button" aria-label="上一张" title="上一张 (←)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 7-5 5 5 5"/></svg></button><span class="image-counter" aria-live="polite"></span><button class="image-next" type="button" aria-label="下一张" title="下一张 (→)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m10 7 5 5-5 5"/></svg></button></footer>';
    $("header span", dialog).textContent = name || "截图";
    const image = $("img", dialog);
    const show = async (next) => {
      const ticket = ++request;
      index = (next + items.length) % items.length;
      const item = items[index];
      let source = item.src;
      if (item.ref || item.queued) {
        if (seq !== S.sessionSwitchSeq || sessionId !== S.state?.sessionId) return;
        const reply = await (item.queued ? window.halo.queueImage(item.queued)
          : window.halo.historyImage(sessionId, item.ref)).catch(() => null);
        if (ticket !== request || !dialog.isConnected || seq !== S.sessionSwitchSeq || sessionId !== S.state?.sessionId) return;
        if (!reply?.ok || !reply.data) {
          index = displayed;
          if (item.queued && !image.hasAttribute('src')) modalMotion.close(dialog);
          toast(item.queued ? "图片暂不可用，请重新查看队列" : "读取历史图片失败，请重试", "err");
          return;
        }
        // Don't cache the bytes in the gallery. Only the visible image owns them.
        source = reply.data;
      }
      image.src = source;
      displayed = index;
      image.alt = item.name || "截图";
      $("header span", dialog).textContent = item.name || "截图";
      $(".image-counter", dialog).textContent = (index + 1) + " / " + items.length;
      dialog.classList.remove("actual-size");
      $(".image-viewer-stage", dialog).scrollTo(0, 0);
    };
    $(".image-prev", dialog).addEventListener("click", () => show(index - 1));
    $(".image-next", dialog).addEventListener("click", () => show(index + 1));
    $(".image-side-prev", dialog).addEventListener("click", (e) => { e.stopPropagation(); show(index - 1); });
    $(".image-side-next", dialog).addEventListener("click", (e) => { e.stopPropagation(); show(index + 1); });
    const updateControls = () => {
      const single = items.length < 2;
      $(".image-prev", dialog).disabled = $(".image-next", dialog).disabled = single;
      $(".image-side-prev", dialog).hidden = $(".image-side-next", dialog).hidden = single;
    };
    updateControls();
    show(index);
    image.addEventListener("click", () => dialog.classList.toggle("actual-size"));
    const closeImagePreview = () => modalMotion.close(dialog);
    $("header button", dialog).addEventListener("click", closeImagePreview);
    dialog.addEventListener("click", (e) => {
      if (!(e.target instanceof Element)) return;
      if (e.target === dialog || e.target.classList.contains("image-viewer-stage") || e.target.classList.contains("image-viewer-body")) {
        closeImagePreview();
      }
    });
    dialog.addEventListener('cancel', e => { e.preventDefault(); closeImagePreview(); });
    dialog.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeImagePreview(); }
      if (items.length >= 2 && ["ArrowUp", "ArrowLeft", "ArrowDown", "ArrowRight"].includes(e.key)) {
        e.preventDefault(); e.stopPropagation();
        show(index + (["ArrowUp", "ArrowLeft"].includes(e.key) ? -1 : 1));
      }
    });
    dialog.addEventListener("close", () => { dialog.remove(); syncPreviewMotion(); }, { once: true });
    document.body.appendChild(dialog);
    modalMotion.open(dialog);
    return (parts, position = 0) => {
      if (!dialog.isConnected || !parts.length) return;
      const earlier = earlierConversationImages(parts, rich);
      items.splice(position, 0, ...earlier);
      if (index >= position) index += earlier.length;
      if (displayed >= position) displayed += earlier.length;
      updateControls();
      $(".image-counter", dialog).textContent = (index + 1) + " / " + items.length;
    };
  }

  return { openConversationImagePreview, openImagePreview };
}
