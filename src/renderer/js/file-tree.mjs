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
  getPreviewProjectRevision, getPreviewVisibilityRequest, onTreeLoaded, api = window.halo,
}) {
  let request = 0;
  const indent = depth => "min(" + (8 + depth * 14) + "px, 22%)";
  async function readPage(options) {
    try {
      const result = await api.readTree(options);
      if (result?.data) return { ...result.data, error: "" };
      throw new Error(result?.error || "无法读取目录");
    } catch (error) {
      return { root: "", version: "", error: String(error?.message || error), tree: [], total: 0 };
    }
  }

  async function loadTree(_force, reveal = undefined) {
    const revision = getPreviewProjectRevision(), id = ++request;
    const current = () => id === request && revision === getPreviewProjectRevision();
    const previous = S.treeData;
    const sameProject = previous && previous.root === S.state?.cwd;
    const data = await readPage({ limit: sameProject ? previous.tree.length : undefined, reveal });
    if (!current()) return;
    if (data.error) {
      S.treeData = null;
      renderTree();
      onTreeLoaded();
      toast(data.error, "err");
      return;
    }
    // Refresh the visible branches before swapping the DOM, preserving scroll.
    async function restore(nodes, old) {
      const prior = new Map(old?.map(node => [node.path, node]));
      await Promise.all(nodes.filter(node => node.dir && S.expanded.has(node.path)).map(async node => {
        const before = prior.get(node.path);
        const page = await readPage({ dir: node.path, limit: before?.children?.length || undefined, reveal });
        if (!current() || !S.expanded.has(node.path)) return;
        node.children = page.tree;
        node.total = page.total;
        node.version = page.version;
        node.error = page.error;
        if (!page.error) await restore(page.tree, before?.children);
      }));
    }
    if (data.root === previous?.root) await restore(data.tree, previous.tree);
    if (!current()) return;
    S.treeData = data;
    if (document.querySelector('.nav-item.active')?.getAttribute('data-tab') !== 'skills') {
      $("#wsPath").textContent = data.root;
      $("#wsPath").title = data.root;
    }

    renderTree();
    onTreeLoaded();
  }

  function scheduleTreeRefresh() {
    clearTimeout(S.treeTimer);
    S.treeTimer = setTimeout(() => loadTree(true), 1200);
  }

  function renderTree() {
    const el = $("#wsTree");
    if (!S.treeData) { el.innerHTML = `<div class="res-empty">无法读取目录</div>`; return; }
    const scroll = el.scrollTop;
    const focused = document.activeElement?.closest("#wsTree .trow")?.getAttribute("data-path");
    const priorInput = $(".create-input", el);
    const draft = priorInput?.value;
    const restoreInput = !priorInput || document.activeElement === priorInput;
    el.innerHTML = "";
    const norm = (p) => String(p).replace(/\\/g, "/").toLowerCase();
    const changedSet = new Set(S.activity.map((a) => norm(a.path)));
    const addCreateRow = (container, depth, dirPath) => {
      if (!S.creating || (S.creating.parent || null) !== (dirPath || null)) return;
      const crow = document.createElement("div");
      crow.className = "trow trow-create";
      crow.style.paddingLeft = indent(depth);
      crow.innerHTML = `<span class="fic">${S.creating.kind === "dir" ? FOLDER_IC : FILE_IC}</span><input class="create-input" placeholder="${S.creating.kind === "dir" ? "文件夹名称" : "文件名称"}" />`;
      container.appendChild(crow);
      const inp = $(".create-input", crow);
      if (draft !== undefined) inp.value = draft;
      const creating = S.creating;
      let done = false;
      const commit = async () => {
        if (done || creating !== S.creating || inp.readOnly) return;
        const name = inp.value.trim();
        if (!name) { done = true; S.creating = null; renderTree(); return; }
        const revision = getPreviewProjectRevision();
        const visibilityRequest = getPreviewVisibilityRequest();
        inp.readOnly = true;
        const r = await api.createEntry({ parent: creating.parent, name, kind: creating.kind })
          .catch(e => /** @type {const} */ ({ ok: false, error: String(e?.message || e).replace(/^Error: /, "") }));
        if (revision !== getPreviewProjectRevision()) return;
        inp.readOnly = false;
        if (!r?.ok) { toast(r?.error || "创建失败", "err"); inp.focus(); inp.select(); return; }
        done = true;
        toast("已创建 ✓", "ok");
        const created = r.data?.path;
        if (S.creating === creating) S.creating = null;
        await loadTree(true, created);
        if (revision !== getPreviewProjectRevision()) return;
        if (created && visibilityRequest === getPreviewVisibilityRequest()) {
          S.selectedFile = created;
          const node = findNodeByPath(S.treeData?.tree || [], created);
          if (node && !node.dir) setPreview(created);
          renderTree();
          $(".trow.selected", el)?.scrollIntoView({ block: "nearest" });
        }
      };
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.isComposing) commit();
        else if (e.key === "Escape") {
          e.preventDefault(); e.stopPropagation();
          done = true; S.creating = null; renderTree();
        }
      });
      inp.addEventListener("blur", () => setTimeout(() => { if (inp.isConnected && S.creating === creating && !done && !inp.value.trim()) { done = true; S.creating = null; renderTree(); } }, 160));
      if (restoreInput) setTimeout(() => inp.focus(), 0);
    };

    const build = (nodes, depth, container, dirPath, owner, start = 0) => {
      if (!start && !container.querySelector(":scope > .trow-create")) addCreateRow(container, depth, dirPath);
      for (const n of nodes.slice(start)) {
        const row = document.createElement("div");
        let kid = null;
        let expansion = 0;
        const fill = async () => {
          const ticket = ++expansion;
          if (!n.children && !n.error) {
            kid.innerHTML = '<div class="tree-note">正在加载…</div>';
            const revision = getPreviewProjectRevision();
            const page = await readPage({ dir: n.path });
            if (ticket !== expansion || !kid.isConnected || revision !== getPreviewProjectRevision() || !S.expanded.has(n.path)) return;
            n.children = page.tree;
            n.total = page.total;
            n.version = page.version;
            n.error = page.error;
          }
          kid.replaceChildren();
          build(n.children || [], depth + 1, kid, n.path, n);
        };
        row.className = "trow" + (n.dir ? " dir" : " file") + (S.expanded.has(n.path) ? " open" : "") + (changedSet.has(norm(n.path)) ? " changed" : "") + (S.selectedFile === n.path ? " selected" : "");
        row.style.paddingLeft = indent(depth);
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
            if (open) void fill();
            else { expansion++; delete n.children; delete n.error; }
            const height = kid.hidden ? 0 : kid.getBoundingClientRect().height;
            const opacity = kid.hidden ? 0 : Number(getComputedStyle(kid).opacity);
            kid._animation?.cancel();
            kid.hidden = false;
            kid.inert = !open;
            const finish = () => { kid.hidden = !open; if (!open) kid.replaceChildren(); kid.style.overflow = ""; kid._animation = null; };
            if (matchMedia("(prefers-reduced-motion: reduce)").matches) { finish(); return; }
            kid.style.overflow = "hidden";
            kid._animation = kid.animate(open && !n.children ? [{ opacity }, { opacity: 1 }] : [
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
          if (!kid.hidden) void fill();
          container.appendChild(kid);
        }
      }
      if (!owner.error && nodes.length >= owner.total) {
        if (!nodes.length && !container.childElementCount) {
          const empty = document.createElement("div");
          empty.className = "tree-note";
          empty.textContent = "空文件夹";
          container.appendChild(empty);
        }
        return;
      }
      const more = document.createElement("button");
      more.type = "button";
      more.className = "tree-note tree-more";
      more.textContent = owner.error ? "读取失败，点击重试" : "加载更多（" + nodes.length + " / " + owner.total + "）";
      more.title = owner.error || dirPath || S.treeData.root;
      more.onclick = async () => {
        more.disabled = true;
        const revision = getPreviewProjectRevision(), offset = nodes.length;
        const page = await readPage({ dir: dirPath || undefined, offset });
        if (!more.isConnected || revision !== getPreviewProjectRevision() || more.closest("[inert]")) return;
        if (page.error) {
          more.disabled = false;
          more.textContent = "读取失败，点击重试";
          more.title = page.error;
          return;
        }
        if (offset && (page.total !== owner.total || page.version !== owner.version)) {
          // Reconcile the sorted prefix before showing the next page.
          await loadTree(true, page.tree.at(-1)?.path);
          return;
        }
        const focused = document.activeElement === more;
        more.remove();
        owner.error = undefined;
        owner.total = page.total;
        owner.version = page.version;
        nodes.push(...page.tree);
        build(nodes, depth, container, dirPath, owner, offset);
        if (focused) container.querySelectorAll(":scope > .trow[data-path]")[offset]?.focus({ preventScroll: true });
      };
      container.appendChild(more);
    };
    build(S.treeData.tree, 0, el, null, S.treeData);
    if (!$('.trow[tabindex="0"]', el)) { const first = $('.trow[data-path]', el); if (first) first.tabIndex = 0; }
    el.scrollTop = scroll;
    if (focused) $$(".trow[data-path]", el).find(row => row.dataset.path === focused)?.focus({ preventScroll: true });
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
