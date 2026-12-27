import fs from "node:fs";
import path from "node:path";
import { searchPackageNames } from "../package-name-search.mjs";
import { checkPackageUpdates } from "../package-updates.mjs";
import { removeUserPackage } from "../package-removal.mjs";
import { listBuiltinSkills, setBuiltinSkillEnabled } from "../builtin-skills.mjs";
import { spawnPi as runPiCommand } from "../pi-command.mjs";

/* 包源白名单：只允许 npm:/git:/https:/本地路径。
 * CLI 参数以数组直接传给内置运行时，不经 shell 解释。 */
const PKG_SOURCE_RE = /^(npm:[A-Za-z0-9@._~/-]+(@[A-Za-z0-9._-]+)?|git:[^\s"'&|;<>()$`\\]+|https?:\/\/[^\s"'&|;<>()$`]+|\.\.?\/[^\s"'&|;<>()$`]+|[a-zA-Z]:\\[^\s"'&|;<>()$`]*)$/;

const ensureSource = (source) => {
  if (!PKG_SOURCE_RE.test(String(source || ""))) throw new Error("不支持的包源：" + source);
  return source;
};

export function inferPkgTypes(p) {
  const kws = (p.keywords || []).map((k) => String(k).toLowerCase());
  const hay = [p.name || "", p.description || "", kws.join(" ")].join(" ").toLowerCase();
  const kwHas = (t) => kws.includes("pi-" + t) || kws.includes(t) || kws.includes(t + "s");
  const txtHas = (t) => hay.includes(t);
  const types = [];
  if (kwHas("skill") || (txtHas("skill") && !kws.includes("pi-extension"))) types.push("skill");
  if (kwHas("theme") || txtHas("theme")) types.push("theme");
  if (kwHas("prompt") || txtHas("prompt")) types.push("prompt");
  if (kwHas("extension") || /extension|adapter|toolbar|footer|overlay|dashboard|integrat|workflow/.test(hay)) types.push("extension");
  if (!types.length) types.push(kws.length ? "extension" : "package");
  return types;
}

export function registerPackageIpc({ handle, app, bridge, store, limits, reloadPackages }) {
  const piHome = () => path.join(app.getPath("home"), ".pi", "agent");
  const readPiSettings = () => {
    try { return JSON.parse(fs.readFileSync(path.join(piHome(), "settings.json"), "utf8")); } catch { return {}; }
  };
  const writePiSettings = (obj) => {
    fs.mkdirSync(piHome(), { recursive: true });
    fs.writeFileSync(path.join(piHome(), "settings.json"), JSON.stringify(obj, null, 2) + "\n");
  };
  // Use the bundled Pi CLI and Electron's Node runtime on every platform.
  const spawnPi = (args) => runPiCommand(args, {
    cwd: bridge.cwd || app.getPath("home"),
    timeout: limits.PKG_TIMEOUT,
  });

  const withPending = items => items.map(item => ({
    ...item, pending: bridge?.builtinSkillPending?.(item.name, item.enabled),
  }));
  handle("halo:pkg-builtin", () => withPending(listBuiltinSkills(store.data)));
  handle("halo:pkg-builtin-toggle", ({ name, enabled }) => withPending(setBuiltinSkillEnabled(store, name, enabled)));
  handle("halo:pkg-search", async ({ query = "", from = 0, size = 20, type = "" } = {}) => {
    const t = ["extension", "skill", "theme", "prompt"].includes(String(type)) ? String(type) : "";
    const category = "keywords:pi-package" + (t ? "," + t : "");
    from = Math.max(0, Math.floor(Number(from) || 0));
    size = Math.max(1, Math.min(250, Math.floor(Number(size) || 20)));
    const j = await searchPackageNames(category, query, from, size);
    const items = (j.objects || []).map((o) => {
      const p = o.package || {};
      return {
        name: p.name || "",
        desc: p.description || "",
        version: p.version || "",
        date: p.date || "",
        author: p.publisher?.username || (typeof p.author === "string" ? p.author : p.author?.name) || "",
        repo: p.links?.repository || "",
        homepage: p.links?.homepage || "",
        types: p.types?.length ? p.types : inferPkgTypes(p),
      };
    });
    return { total: j.total || items.length, items, source: 'source' in j && j.source === 'npm' ? 'npm' : 'pi' };
  });

  /* 已安装列表 + 版本检测（本地 version vs registry latest → 待更新标记） */
  const collectPkgs = async () => {
    const st = readPiSettings();
    const list = (st.packages || []).map((p) => {
      if (typeof p === "string") {
        const kind = p.startsWith("npm:") ? "npm" : p.startsWith("git:") || /^https?:\/\//.test(p) ? "git" : "本地";
        return { raw: p, source: p, kind, disabled: false };
      }
      const src = p.source || "";
      const kind = src.startsWith("npm:") ? "npm" : src.startsWith("git:") || /^https?:\/\//.test(src) ? "git" : "本地";
      const disabled = ["extensions", "skills", "prompts", "themes"].every((k) => Array.isArray(p[k]) && p[k].length === 0);
      return { raw: src, source: src, kind, disabled };
    });
    for (const p of list.filter((p) => p.kind === "npm")) {
      const name = p.source.replace(/^npm:/, "").replace(/@[\w.+-]+$/, (m, off) => (off === 0 || p.source[off - 1] === "/" ? m : ""));
      try {
        const pj = JSON.parse(await fs.promises.readFile(path.join(piHome(), "npm", "node_modules", name, "package.json"), "utf8"));
        p.version = pj.version || "";
        p.types = inferPkgTypes(pj);
        p.author = typeof pj.author === "string" ? pj.author : pj.author?.name || "";
        p.desc = pj.description || "";
        p.homepage = pj.homepage || "";
        p.repo = typeof pj.repository === "string" ? pj.repository : pj.repository?.url || "";
      } catch { /* Package metadata optional when uninstalled externally. */ }
    }
    await checkPackageUpdates(list.filter((p) => p.kind === "npm"), { inferTypes: inferPkgTypes });
    for (const p of list.filter((item) => item.kind === "git")) {
      const repo = p.source.replace(/^git:/, "").replace(/^https?:\/\//, "").replace(/(?:\.git)?(?:#.*|@[^/]+)?$/, "");
      if (!/^[\w.-]+\/[\w.-]+\/[\w.-]+$/.test(repo)) continue;
      p.repo = "https://" + repo;
      try {
        const pj = JSON.parse(await fs.promises.readFile(path.join(piHome(), "git", repo, "package.json"), "utf8"));
        p.desc = pj.description || "";
        p.homepage = pj.homepage || "";
        p.version = pj.version || "";
        p.types = inferPkgTypes(pj);
        p.author = typeof pj.author === "string" ? pj.author : pj.author?.name || "";
      } catch { /* Git package may not contain package.json. */ }
    }
    return list;
  };

  handle("halo:pkg-installed", async () => collectPkgs());
  handle("halo:pkg-install", async ({ source }) => {
    ensureSource(source);
    const r = await spawnPi(["install", source]);
    if (!r.ok) throw new Error(r.error || r.output || `退出码 ${r.code}`);
    return { output: r.output };
  });
  handle("halo:pkg-remove", async ({ source }) => {
    ensureSource(source);
    const r = await removeUserPackage(source, spawnPi, bridge.cwd || app.getPath("home"));
    if (!r.ok) throw new Error(r.error || r.output || `退出码 ${r.code}`);
    return { output: r.output };
  });
  handle("halo:pkg-update", async ({ source }) => {
    ensureSource(source);
    const r = await spawnPi(["update", source]);
    if (!r.ok) throw new Error(r.error || r.output || `退出码 ${r.code}`);
    return { output: r.output };
  });
  handle("halo:pkg-update-all", async () => {
    const list = await collectPkgs();
    const targets = list.filter((p) => p.update);
    const results = [];
    for (const t of targets) {
      try { ensureSource(t.raw); } catch { results.push({ source: t.raw, ok: false, error: "包源不合法，已跳过" }); continue; }
      const r = await spawnPi(["update", t.raw]);
      results.push({ source: t.raw, ok: r.ok, error: r.ok ? undefined : (r.error || r.output || `退出码 ${r.code}`) });
    }
    return { total: targets.length, updated: results.filter((r) => r.ok).map((r) => r.source), failed: results.filter((r) => !r.ok) };
  });
  handle("halo:pkg-toggle", async ({ raw, on }) => {
    const st = readPiSettings();
    const list = Array.isArray(st.packages) ? st.packages : [];
    const idx = list.findIndex((p) => (typeof p === "string" ? p : p.source) === raw);
    if (idx < 0) throw new Error("未找到该包：" + raw);
    if (on) {
      list[idx] = typeof list[idx] === "string" ? list[idx] : list[idx].source;
    } else {
      const src = typeof list[idx] === "string" ? list[idx] : list[idx].source;
      list[idx] = { source: src, extensions: [], skills: [], prompts: [], themes: [] };
    }
    st.packages = list;
    writePiSettings(st);
    return true;
  });
  handle("halo:pkg-reload", reloadPackages);
}
