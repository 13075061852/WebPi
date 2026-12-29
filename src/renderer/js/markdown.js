/* ============================================================
   Pi Halo — markdown-lite 渲染（聊天回复 / md 文件预览 / 语法高亮共用）
   经典脚本（非 module）：顶层 function 声明挂到全局，供 app.js 使用。
   ============================================================ */
/* exported langOf, hlFile, previewURL, streamRender */

/* halo-preview URL：逐段 encodeURIComponent（文件名里的 # ? % 不会被 URL 解析器误吞） */
function previewURL(p) {
  return "halo-preview://local/" + String(p).replace(/\\/g, "/").split("/").map(encodeURIComponent).join("/");
}

/* ---- 轻量语法高亮（文件预览代码视图） ---- */
const escFile = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const HL_LANG = {
  py: "py",
  js: "js", mjs: "js", cjs: "js", ts: "js", tsx: "js", jsx: "js", java: "js", c: "js", cpp: "js", h: "js", hpp: "js", go: "js", rs: "js", php: "js", rb: "js", swift: "js", kt: "js", cs: "js",
  css: "css", json: "json",
  html: "html", htm: "html", xml: "html", vue: "html", svelte: "html", svg: "html",
  sh: "sh", bash: "sh", bat: "sh", ps1: "sh", yaml: "sh", yml: "sh", toml: "sh", ini: "sh", conf: "sh", env: "sh",
};
function langOf(ext) { return HL_LANG[ext] || null; }
const HL_RE = {
  js: /(\/\*[\s\S]*?\*\/|\/\/[^\n]*)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)|\b(const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|new|class|extends|import|export|from|default|try|catch|finally|throw|typeof|instanceof|in|of|this|null|undefined|true|false|async|await|yield|static|get|set|delete|void|super)\b|\b(\d+(?:\.\d+)?)\b|([A-Za-z_$][\w$]*)(?=\s*\()/g,
  py: /(#[^\n]*)|("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|\b(def|class|import|from|return|if|elif|else|for|while|in|not|and|or|try|except|finally|with|as|lambda|None|True|False|pass|break|continue|raise|global|nonlocal|yield|async|await|assert|del|is)\b|\b(\d+(?:\.\d+)?)\b|([A-Za-z_][\w]*)(?=\s*\()/g,
  sh: /(#[^\n]*)|("(?:[^"\\\n]|\\.)*"|'[^'\n]*')|\b(if|then|else|elif|fi|for|while|do|done|case|esac|function|echo|export|local|return|set|source|alias|until|select|time)\b|\b(\d+(?:\.\d+)?)\b|([A-Za-z_][\w-]*)(?=\s*\()/g,
  css: /(\/\*[\s\S]*?\*\/)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|([\w-]+)(?=\s*:)|(#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|em|rem|%|vh|vw|vmin|vmax|s|ms|deg|fr)?\b)|(@[\w-]+|[.#][\w-]+)/g,
  json: /("(?:[^"\\\n]|\\.)*")(?=\s*:)|("(?:[^"\\\n]|\\.)*")|\b(true|false|null)\b|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)/g,
  html: /(&lt;!--[\s\S]*?--&gt;)|(&lt;\/?[\w-]+)|([\w-]+)(?==)|("(?:[^"\\\n]|\\.)*")|(&gt;)/g,
};
const HL_CLS = ["c-com", "c-str", "c-kw", "c-num", "c-fn"];
function hlFile(code, lang) {
  const s = escFile(code);
  const re = HL_RE[lang];
  if (!re) return s;
  let out = "", last = 0, m;
  re.lastIndex = 0;
  while ((m = re.exec(s))) {
    if (m.index > last) out += s.slice(last, m.index);
    const gi = m.slice(1).findIndex((g) => g !== undefined);
    out += `<span class="${HL_CLS[gi] || "c-fn"}">${m[0]}</span>`;
    last = m.index + m[0].length;
    if (m[0].length === 0) re.lastIndex++;
  }
  out += s.slice(last);
  return out;
}

/* ---- 完整 markdown 渲染（聊天回复 + md 文件预览共用） ---- */
const mdEscAttr = (u) => String(u).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
const mdUrl = (u, mdPath, forImage = false) => {
  u = String(u || "").trim().replace(/^&lt;|&gt;$/g, "").replace(/&amp;/g, "&").trim();
  if (!u || u.includes("\0")) return null;
  if (/^(https?:|mailto:|halo-preview:)/i.test(u)) return mdEscAttr(u);
  if (forImage && /^data:image\/(png|jpe?g|gif|webp|bmp|avif);base64,/i.test(u)) return mdEscAttr(u);
  // Local file URLs still go through the project-only preview protocol.
  u = u.replace(/^file:\/\/(?=\/[^/])/i, "").replace(/^\/(?=[a-z]:[\\/])/i, "");
  if (/^[\\/]{2}/.test(u)) return null;
  if (/^[a-z]:[\\/]/i.test(u) || u.startsWith("/")) return previewURL(u);
  if (mdPath && !/^[a-z][\w+.-]*:/i.test(u)) {
    const dir = mdPath.replace(/[\\/][^\\/]*$/, "");
    const parts = dir.split(/[\\/]/);
    for (const seg of u.replace(/^\.\//, "").split(/[\\/]/)) {
      if (seg === "..") { if (parts.length > 1) parts.pop(); }
      else if (seg !== "." && seg) parts.push(seg);
    }
    return previewURL(parts.join("/"));
  }
  return null;
};
function mdInline(s, mdPath) {
  const codes = [];
  s = s.replace(/`([^`\n]+)`/g, (_, c) => { codes.push(`<code>${c}</code>`); return `\u0000C${codes.length - 1}\u0000`; });
  // Accept legacy bare destinations with spaces and a balanced pair of
  // parentheses. Angle brackets remain unambiguous for all filenames.
  s = s.replace(/(!?)\[([^\]\n]*)\]\((?:&lt;((?:(?!&lt;|&gt;)[^\r\n])+)&gt;|((?:[^()\r\n]|\([^()\r\n]*\))+))\)/g, (_, image, text, angleUrl, bareUrl) => {
    const u = mdUrl(angleUrl ?? bareUrl, mdPath, !!image);
    if (image) return u ? `<img src="${u}" alt="${text.replace(/"/g, "&quot;")}" loading="lazy">` : _;
    return u ? `<a href="${u}" target="_blank" rel="noopener">${text}</a>` : text;
  });
  s = s.replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>");
  s = s.replace(/(^|[^*\w])\*([^*\n]+)\*/g, "$1<i>$2</i>");
  s = s.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
  s = s.replace(/\u0000C(\d+)\u0000/g, (_, k) => codes[+k]);
  return s;
}
const mdSplitRow = (line) => {
  let l = line.trim();
  if (l.startsWith("|")) l = l.slice(1);
  if (l.endsWith("|")) l = l.slice(0, -1);
  return l.split("|").map((c) => c.trim());
};
function mdTableStart(lines, i) {
  if (!lines[i]?.includes("|") || !lines[i + 1]) return false;
  const header = mdSplitRow(lines[i]), separator = mdSplitRow(lines[i + 1]);
  return header.length > 1 && header.length === separator.length && separator.every(c => /^:?-+:?$/.test(c));
}
const LI_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
function mdList(lines, i, mdPath) {
  const ordered = /\d/.test(lines[i].match(LI_RE)[2][0]);
  const base = lines[i].match(LI_RE)[1].length;
  let out = ordered ? "<ol>" : "<ul>";
  while (i < lines.length) {
    const m = lines[i].match(LI_RE);
    if (m && m[1].length === base) {
      let text = m[3];
      const task = text.match(/^\[( |x|X)\]\s+(.*)$/);
      out += "<li>" + (task ? `<input type="checkbox" disabled ${task[1] !== " " ? "checked" : ""}> ` + mdInline(task[2], mdPath) : mdInline(text, mdPath));
      i++;
      if (i < lines.length && LI_RE.test(lines[i]) && lines[i].match(LI_RE)[1].length > base) {
        const r = mdList(lines, i, mdPath);
        out += r.html; i = r.next;
      }
      out += "</li>";
    } else if (!lines[i].trim() && i + 1 < lines.length && LI_RE.test(lines[i + 1])) {
      i++;
    } else break;
  }
  return { html: out + (ordered ? "</ol>" : "</ul>"), next: i };
}
function mdBlocks(lines, mdPath) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    let m = line.match(/^\s*(`{3,}|~{3,})\s*(\w*)\s*$/);
    if (m) {
      const buf = []; i++;
      while (i < lines.length && !new RegExp("^\\s*" + m[1]).test(lines[i])) { buf.push(lines[i]); i++; }
      i++;
      out.push(`<pre><code>${buf.join("\n").replace(/\n$/, "")}</code></pre>`);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    m = line.match(/^ {0,3}(#{1,6})[\t ]+(.*)$/);
    if (m) { const h = m[1].length; out.push(`<h${h}>${mdInline(m[2], mdPath)}</h${h}>`); i++; continue; }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { out.push("<hr>"); i++; continue; }
    if (mdTableStart(lines, i)) {
      const aligns = mdSplitRow(lines[i + 1]).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : "left"));
      const head = mdSplitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) { rows.push(mdSplitRow(lines[i])); i++; }
      const th = head.map((c, k) => `<th style="text-align:${aligns[k] || "left"}">${mdInline(c, mdPath)}</th>`).join("");
      const tb = rows.map((r) => "<tr>" + head.map((_, k) => `<td style="text-align:${aligns[k] || "left"}">${mdInline(r[k] ?? "", mdPath)}</td>`).join("") + "</tr>").join("");
      out.push(`<div class="md-table-wrap"><table><thead><tr>${th}</tr></thead><tbody>${tb}</tbody></table></div>`);
      continue;
    }
    if (/^\s*&gt;/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s*&gt;/.test(lines[i])) { buf.push(lines[i].replace(/^\s*&gt;\s?/, "")); i++; }
      out.push(`<blockquote>${mdBlocks(buf, mdPath)}</blockquote>`);
      continue;
    }
    if (LI_RE.test(line)) {
      const r = mdList(lines, i, mdPath);
      out.push(r.html); i = r.next;
      continue;
    }
    const buf = [line]; i++;
    while (i < lines.length && lines[i].trim() &&
      !/^\s*(`{3,}|~{3,})/.test(lines[i]) && !/^ {0,3}#{1,6}[\t ]/.test(lines[i]) &&
      !/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(lines[i]) &&
      !/^\s*&gt;/.test(lines[i]) && !LI_RE.test(lines[i]) && !mdTableStart(lines, i)) {
      buf.push(lines[i]); i++;
    }
    out.push(`<p>${buf.map((l) => mdInline(l, mdPath)).join("<br>")}</p>`);
  }
  return out.join("");
}
function mdRender(src, mdPath) {
  return mdBlocks(escFile(src).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n"), mdPath ?? null);
}

function rich(src) {
  const cwd = document.documentElement.dataset.projectCwd;
  return mdRender(src, cwd ? cwd.replace(/[\\/]$/, "") + "/__chat__.md" : null);
}

// A block can be committed only after a complete blank line. A list can
// continue after one blank line, even if its next marker is still incomplete.
function mdStreamSplit(text) {
  const lines = text.split("\n");
  let fence = "", list = false, boundary = 0, offset = 0;
  for (let i = 0; i < lines.length - 1; i++) {
    const line = lines[i];
    offset += line.length + 1;
    if (fence) {
      if (line.trimStart().startsWith(fence)) fence = "";
      continue;
    }
    const opening = line.match(/^\s*(`{3,}|~{3,})\s*\w*\s*$/);
    if (opening) { fence = opening[1]; list = false; continue; }
    if (!line.trim()) {
      if (!list || (i + 2 < lines.length && !LI_RE.test(lines[i + 1]))) boundary = offset;
      list = false;
    } else list = LI_RE.test(line);
  }
  return { frozen: text.slice(0, boundary), tail: text.slice(boundary) };
}

const mdStreams = new WeakMap();
function streamRender(el, text) {
  text = String(text ?? "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const cwd = document.documentElement.dataset.projectCwd;
  const previous = mdStreams.get(el);
  // A corrected response or project switch invalidates relative image links.
  const reuse = previous && previous.cwd === cwd && text.startsWith(previous.prefix)
    && el.lastElementChild === previous.last;
  const prefix = reuse ? previous.prefix : "";
  const { frozen, tail } = mdStreamSplit(text.slice(prefix.length));
  const live = reuse && previous.live;
  if (live && !frozen && tail) {
    live.innerHTML = rich(tail);
    return;
  }
  const html = (frozen ? rich(frozen) : "") + (tail ? '<span class="md-tail">' + rich(tail) + '</span>' : "");
  if (reuse) {
    if (live) live.remove();
    if (html) el.insertAdjacentHTML("beforeend", html);
  } else {
    el.innerHTML = html;
  }
  const last = el.lastElementChild;
  mdStreams.set(el, { cwd, prefix: prefix + frozen, last, live: tail ? last : null });
}
