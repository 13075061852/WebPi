const IMG_DOWNSCALE = { maxBytes: 400 * 1024, maxEdge: 1600, quality: 0.85 }; // 附件图片降采样阈值
// Prefer the MIME type from the data URL or file before inspecting its base64 header.
const IMAGE_SNIFF = [
  ["iVBORw0KGgo", "image/png"],
  ["/9j/", "image/jpeg"],
  ["R0lGOD", "image/gif"],
  ["UklGR", "image/webp"],
];
function sniffImageMime(b64 = "") {
  for (const [p, m] of IMAGE_SNIFF) if (b64.startsWith(p)) return m;
  return "";
}
const normImageMime = (m) => (m === "image/jpg" ? "image/jpeg" : m);

/** @param {AppImage} i @returns {AppPiImage} */
export const toPiImage = (i) => ({
  // pi SDK 的规范图片形状是扁平的 {type, mimeType, data}（与 CLI 附件一致）。
  // 千万不能用 {source:{mediaType,data}} 嵌套形状 —— 适配器读 item.mimeType 会拿到 undefined。
  type: "image",
  mimeType: normImageMime(i.mediaType) || sniffImageMime(i.data) || "image/png",
  data: i.data,
});

function downscaleImage(b64, srcMime, maxSide, quality) {
  return new Promise((resolve) => {
    const im = new Image();
    im.onload = () => {
      const scale = Math.min(1, maxSide / Math.max(im.width, im.height));
      if (scale >= 1) return resolve(null);
      const c = document.createElement("canvas");
      c.width = Math.round(im.width * scale);
      c.height = Math.round(im.height * scale);
      c.getContext("2d").drawImage(im, 0, 0, c.width, c.height);
      resolve({ mediaType: "image/jpeg", data: c.toDataURL("image/jpeg", quality).split(",")[1] });
    };
    im.onerror = () => resolve(null);
    im.src = `data:${srcMime};base64,${b64}`;
  });
}

// Always commit to the draft that owned the picker, paste or drop, even after a session switch.
/**
 * @param {{
 *   composerDrafts: ReturnType<typeof import('./composer-drafts.mjs').createComposerDrafts>,
 *   api: Pick<AppApi, 'pickAttachments' | 'droppedFileInfo'>,
 *   toast: (text: string, kind: string) => void, trunc: (text: string, length: number) => string,
 *   createReader?: () => FileReader, downscale?: typeof downscaleImage
 * }} options
 */
export function createComposerAttachments({
  composerDrafts, api, toast, trunc, createReader = () => new FileReader(), downscale = downscaleImage,
}) {
  async function attachFiles() {
    try {
      await composerDrafts.prepare(async owner => {
        const r = await api.pickAttachments();
        if (r?.ok === false) throw new Error(r.error);
        const d = r?.data || { files: [], skipped: [] };
        for (const item of d.files || []) {
          if (item.kind === "file") addFileAttachment(item, owner);
          else await attachPrepared({ ...item, mediaType: normImageMime(item.mediaType) || sniffImageMime(item.data) || "image/png" }, owner);
        }
        if (d.skipped?.length) toast(`无法添加：${d.skipped.join("、")}（图片上限 25MB）`, "err");
      });
    } catch (error) { toast(`添加失败：${error.message}`, "err"); }
  }

  async function attachNativeFiles(files) {
    await composerDrafts.prepare(async owner => {
      for (const file of files) {
        try {
          if (file.type.startsWith("image/")) { await addImageFile(file, owner); continue; }
          const info = (await api.droppedFileInfo(file))?.data;
          if (!info?.path || info.directory) {
            toast(info?.directory ? "请将文件夹拖到项目栏" : `无法读取文件：${file.name}`, "err");
            continue;
          }
          addFileAttachment({ name: file.name, path: info.path, size: file.size }, owner);
        } catch { toast(`无法添加文件：${file.name}`, "err"); }
      }
    });
  }

  function addFileAttachment(file, owner = composerDrafts.current()) {
    if (!file.path) return;
    const key = value => value.replace(/\\/g, "/");
    composerDrafts.edit(owner, draft => {
      if (draft.files.some(existing => key(existing.path) === key(file.path))) return false;
      draft.files.push({ name: file.name, path: file.path, size: file.size });
    });
  }

  function addImageFile(file, owner) {
    return new Promise((resolve, reject) => {
      const reader = createReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onabort = reader.onerror = () => reject(Error('无法读取图片'));
      reader.readAsDataURL(file);
    }).then(url => {
      const data = url.split(",")[1] || "";
      const fromUrl = (url.match(/^data:([^;,]+)/) || [])[1] || "";
      const mediaType = normImageMime(fromUrl || file.type || sniffImageMime(data));
      if (!mediaType.startsWith("image/")) return toast(`不支持的图片：${trunc(file.name, 24)}`, "err");
      return attachPrepared({ name: file.name, mediaType, data }, owner);
    });
  }

  /* 入队前准备：超大图自动压缩（限制最大边长 + 转 JPEG），避免多图历史撑爆请求体 */
  async function attachPrepared(img, owner) {
    const enqueue = prepared => {
      // Check at insertion time as compression of two rapid pastes can overlap.
      // Names are deliberately ignored: clipboard images commonly share image.png.
      return composerDrafts.edit(owner, draft => {
        if (draft.images.some(existing => existing.data === prepared.data)) {
          if (composerDrafts.visible(owner)) toast("已跳过重复图片", "");
          return false;
        }
        draft.images.push(prepared);
      });
    };
    if (owner.images.some(existing => existing.data === img.data)) {
      if (composerDrafts.visible(owner)) toast("已跳过重复图片", "");
      return;
    }
    try {
      const bytes = Math.floor((img.data.length * 3) / 4);
      if (bytes > IMG_DOWNSCALE.maxBytes) {
        const small = await downscale(img.data, img.mediaType, IMG_DOWNSCALE.maxEdge, IMG_DOWNSCALE.quality);
        if (small && small.data.length < img.data.length) {
          if (enqueue({ name: img.name.replace(/\.png$/i, ".jpg"), mediaType: small.mediaType, data: small.data }) && composerDrafts.visible(owner)) toast("大图已自动压缩", "ok");
          return;
        }
      }
    } catch {}
    enqueue(img);
  }

  return { attachFiles, attachNativeFiles, addFileAttachment, addImageFile };
}
