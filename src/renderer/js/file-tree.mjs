/// <reference path="./panel-bridge.d.ts" />
/* ============================================================
   Pi Halo — 工作区文件树与行内新建/删除
   ============================================================ */

export const fmtSize = (n) => (n >= 1024 * 1024 ? (n / 1048576).toFixed(1) + "M" : n >= 1024 ? (n / 1024).toFixed(1) + "k" : n + "B");
export const FOLDER_IC = `<svg viewBox="0 0 24 24" class="ic f-ic dir-ic"><path d="M4 6a2 2 0 0 1 2-2h3l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z"/></svg>`;
export const FILE_IC = `<svg viewBox="0 0 24 24" class="ic f-ic"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/></svg>`;
export const TRASH_IC = `<svg viewBox="0 0 24 24" class="ic" aria-hidden="true"><path d="M4 6h16M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6 6l.8 13a2 2 0 0 0 2 1.8h6.4a2 2 0 0 0 2-1.8L18 6M10 10.5v6M14 10.5v6"/></svg>`;
export const ARROW_IC = `<svg viewBox="0 0 16 16" class="ic arrow-ic" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg>`;

export function findNodeByPath(nodes, p) {
  for (const n of nodes) {
    if (n.path === p) return n;
    if (n.children?.length) { const r = findNodeByPath(n.children, p); if (r) return r; }
  }
  return null;
}

export function findParentDirPath(nodes, target, parent = null) {
  for (const n of nodes) {
    if (n.path === target) return parent;
    if (n.children?.length) { const r = findParentDirPath(n.children, target, n.path); if (r !== undefined) return r; }
  }
  return undefined;
}

const normSlashes = (p) => String(p || "").replace(/\\/g, "/");
export function isDeletedPath(candidate, deleted) {
  if (!candidate || !deleted) return false;
  const target = normSlashes(deleted).replace(/\/+$/, '');
  const path = normSlashes(candidate);
  return path === target || path.startsWith(target + '/');
}

export function createFileTree({
  $, $$, S, esc, fileIconFor, previewEmpty, fileEditor, toast,
  setPreview, addFileAttachment, closeMentions, openFileExternally,
  getPreviewProjectRevision, getPreviewVisibilityRequest, api = window.halo,
}) {
  async function loadTree(force) {
    const revision = getPreviewProjectRevision();
    const r = await api.readTree();
    if (revision !== getPreviewProjectRevision()) return;
    const data = r?.data;
    if (!data) return;
    S.treeData = data;
    if (document.querySelector('.nav-item.active')?.getAttribute('data-tab') !== 'skills') {
      $("#wsPath").textContent = data.root;
      $("#wsPath").title = data.root;
    }
    if (!S.expanded.size && !force) {
      for (const n of data.tree) if (n.dir) S.expanded.add(n.path);
    }
    renderTree();
  }

  function scheduleTreeRefresh() {
    clearTimeout(S.treeTimer);
    S.treeTimer = setTimeout(() => loadTree(true), 1200);
  }

  function renderTree() {
    const el = $("#wsTree");
    if (!S.treeData) { el.innerHTML = `<div class="res-empty">无法读取目录</div>`; return; }
    el.innerHTML = "";
    const norm = (p) => String(p).replace(/\\/g, "/").toLowerCase();
    const changedSet = new Set(S.activity.map((a) => norm(a.path)));
    const addCreateRow = (container, depth, dirPath) => {
      if (!S.creating || (S.creating.parent || null) !== (dirPath || null)) return;
      const crow = document.createElement("div");
      crow.className = "trow trow-create";
      crow.style.paddingLeft = 8 + depth * 14 + "px";
      crow.innerHTML = `<span class="fic">${S.creating.kind === "dir" ? FOLDER_IC : FILE_IC}</span><input class="create-input" placeholder="${S.creating.kind === "dir" ? "文件夹名称" : "文件名称"}" />`;
      container.appendChild(crow);
      const inp = $(".create-input", crow);
      let done = false;
      const commit = async () => {
        if (done) return;
        const name = inp.value.trim();
        if (!name) { done = true; S.creating = null; renderTree(); return; }
        const revision = getPreviewProjectRevision();
        const visibilityRequest = getPreviewVisibilityRequest();
        const r = await api.createEntry({ parent: S.creating.parent, name, kind: S.creating.kind })
          .catch(e => /** @type {const} */ ({ ok: false, error: String(e?.message || e).replace(/^Error: /, "") }));
        if (revision !== getPreviewProjectRevision()) return;
        if (!r?.ok) { toast(r?.error || "创建失败", "err"); inp.focus(); inp.select(); return; }
        done = true;
        toast("已创建 ✓", "ok");
        const created = r.data?.path;
        S.creating = null;
        await loadTree(true);
        if (revision !== getPreviewProjectRevision()) return;
        if (created && visibilityRequest === getPreviewVisibilityRequest()) {
          S.selectedFile = created;
          const node = findNodeByPath(S.treeData?.tree || [], created);
          if (node && !node.dir) setPreview(created);
          renderTree();
        }
      };
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") commit();
        else if (e.key === "Escape") {
          e.preventDefault(); e.stopPropagation();
          done = true; S.creating = null; renderTree();
        }
      });
      inp.addEventListener("blur", () => setTimeout(() => { if (!done && !inp.value.trim()) { done = true; S.creating = null; renderTree(); } }, 160));
      setTimeout(() => inp.focus(), 0);
    };

    const build = (nodes, depth, container, dirPath) => {
      addCreateRow(container, depth, dirPath);
      for (const n of nodes) {
        const row = document.createElement("div");
        let kid = null;
        let kidsBuilt = false;
        row.className = "trow" + (n.dir ? " dir" : " file") + (S.expanded.has(n.path) ? " open" : "") + (changedSet.has(norm(n.path)) ? " changed" : "") + (S.selectedFile === n.path ? " selected" : "");
        row.style.paddingLeft = 8 + depth * 14 + "px";
        row.innerHTML = n.dir
          ? `<span class="arrow">${ARROW_IC}</span><span class="fic">${FOLDER_IC}</span><span class="fname">${esc(n.name)}</span><button class="trow-del" title="删除">${TRASH_IC}</button>`
          : `<span class="arrow"></span><span class="fic">${fileIconFor(n.name)}</span><span class="fname">${esc(n.name)}</span><span class="fsize">${fmtSize(n.size || 0)}</span><button class="trow-del" title="删除">${TRASH_IC}</button>`;
        row.title = n.path;
        row.dataset.path = n.path;
        row.tabIndex = S.selectedFile === n.path ? 0 : -1;
        const attach = document.createElement("button");
        attach.type = "button";
        attach.className = "trow-attach";
        attach.title = "添加到当前对话";
        attach.setAttribute("aria-label", "添加到当前对话 " + n.name);
        attach.innerHTML = '<svg viewBox="0 0 24 24" class="ic" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
        attach.addEventListener("click", e => {
          e.stopPropagation();
          addFileAttachment({ path: n.path, name: n.name, size: n.size });
          closeMentions();
          $("#input").focus();
        });
        row.insertBefore(attach, row.querySelector('.trow-del'));
        {
          const open = document.createElement("button");
          open.type = "button";
          open.className = "trow-external";
          open.title = n.dir ? "在文件管理器中打开" : "使用默认应用打开";
          open.setAttribute("aria-label", open.title + " " + n.name);
          open.innerHTML = '<svg viewBox="0 0 24 24" class="ic"><path d="M14 3h7v7M21 3l-9 9M10 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/></svg>';
          open.addEventListener("click", e => { e.stopPropagation(); openFileExternally(n.path); });
          row.insertBefore(open, row.querySelector('.trow-del'));
        }
        row.addEventListener("click", () => {
          $$('.trow.selected', el).forEach(previous => { previous.classList.remove('selected'); previous.tabIndex = -1; });
          row.classList.add('selected'); row.tabIndex = 0;
          row.focus({ preventScroll: true });
          S.selectedFile = n.path;
          if (n.dir) {
            const open = !S.expanded.has(n.path);
            open ? S.expanded.add(n.path) : S.expanded.delete(n.path);
            row.classList.toggle("open", open);
            row.setAttribute("aria-expanded", String(open));
            $$(".trow.selected", el).forEach(r => r.classList.remove("selected"));
            row.classList.add("selected");
            if (open && !kidsBuilt) { build(n.children || [], depth + 1, kid, n.path); kidsBuilt = true; }
            const height = kid.hidden ? 0 : kid.getBoundingClientRect().height;
            const opacity = kid.hidden ? 0 : Number(getComputedStyle(kid).opacity);
            kid._animation?.cancel();
            kid.hidden = false;
            kid.inert = !open;
            const finish = () => { kid.hidden = !open; kid.style.overflow = ""; kid._animation = null; };
            if (matchMedia("(prefers-reduced-motion: reduce)").matches) { finish(); return; }
            kid.style.overflow = "hidden";
            kid._animation = kid.animate([
              { height: height + "px", opacity },
              { height: (open ? kid.scrollHeight : 0) + "px", opacity: open ? 1 : 0 },
            ], { duration: 240, easing: "cubic-bezier(.22,1,.36,1)" });
            kid._animation.onfinish = finish;
          } else {
            setPreview(n.path);
          }
        });
        row.addEventListener('keydown', event => {
          if (event.target !== row) return;
          const rows = $$('.trow[data-path]', el).filter(item => !item.closest('.tree-kids[hidden], .tree-kids[inert]'));
          const index = rows.indexOf(row);
          let next;
          if (event.key === 'ArrowDown') next = rows[index + 1];
          else if (event.key === 'ArrowUp') next = rows[index - 1];
          else if (event.key === 'Home') next = rows[0];
          else if (event.key === 'End') next = rows.at(-1);
          else if (event.key === 'Enter' || event.key === ' ') row.click();
          else if (event.key === 'ArrowRight') {
            if (n.dir && !S.expanded.has(n.path)) row.click();
            else if (n.dir) next = $('.trow[data-path]', kid);
          } else if (event.key === 'ArrowLeft') {
            if (n.dir && S.expanded.has(n.path)) row.click();
            else {
              const parent = findParentDirPath(S.treeData.tree, n.path);
              next = rows.find(item => item.dataset.path === parent);
            }
          } else return;
          event.preventDefault();
          if (next) { rows.forEach(item => { item.tabIndex = -1; }); next.tabIndex = 0; next.focus(); }
        });
        const del = $(".trow-del", row);
        let confirmTimer;
        del.addEventListener("click", async (e) => {
          e.stopPropagation();
          if (!del.classList.contains("confirm")) {
            del.classList.add("confirm");
            del.title = "再次点击确认删除";
            clearTimeout(confirmTimer);
            confirmTimer = setTimeout(() => { del.classList.remove("confirm"); del.title = "删除"; }, 2600);
            return;
          }
          clearTimeout(confirmTimer);
          del.disabled = true;
          const r = await api.deleteEntry(n.path).catch((err) => ({ error: String(err?.message || err).replace(/^Error: /, "") }));
          if (r?.error) { del.disabled = false; toast(r.error, "err"); return; }
          toast("已删除 ✓", "ok");
          if (isDeletedPath(S.previewFile, n.path)) {
            S.previewFile = null; fileEditor.detach();
            $("#btnOpenFile").hidden = true; $("#pvMode").hidden = true;
            $("#pvName").textContent = "未选择文件"; $("#pvBody").innerHTML = previewEmpty();
          }
          if (isDeletedPath(S.selectedFile, n.path)) S.selectedFile = null;
          if (isDeletedPath(S.creating?.parent, n.path)) S.creating = null;
          await loadTree(true);
        });
        container.appendChild(row);
        if (n.dir) {
          kid = document.createElement("div");
          kid.className = "tree-kids";
          kid.hidden = !S.expanded.has(n.path);
          kid.inert = kid.hidden;
          row.setAttribute("aria-expanded", String(!kid.hidden));
          if (!kid.hidden) { build(n.children || [], depth + 1, kid, n.path); kidsBuilt = true; }
          container.appendChild(kid);
        }
      }
    };
    build(S.treeData.tree, 0, el, null);
    if (!$('.trow[tabindex="0"]', el)) { const first = $('.trow[data-path]', el); if (first) first.tabIndex = 0; }
    if (S.treeData.truncated) {
      const tip = document.createElement("div");
      tip.className = "res-empty";
      tip.textContent = "… 文件过多已截断";
      el.appendChild(tip);
    }
  }

  function startCreate(kind) {
    if (!S.treeData) return toast("文件树未就绪", "err");
    const selNode = S.selectedFile ? findNodeByPath(S.treeData.tree, S.selectedFile) : null;
    let parent = null;
    if (selNode?.dir) parent = selNode.path;
    else if (selNode) parent = findParentDirPath(S.treeData.tree, selNode.path) ?? null;
    S.creating = { parent, kind };
    if (parent) S.expanded.add(parent);
    renderTree();
  }

  return { loadTree, scheduleTreeRefresh, renderTree, startCreate };
}
