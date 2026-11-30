import fs from "node:fs";
import path from "node:path";
import { loadPi } from "./pi-loader.mjs";

/* ------------------------------------------------------------------ */
/* 智能体（agent）扫描：用户级 / 项目级 *.md（frontmatter + 系统提示） */
/* ------------------------------------------------------------------ */

const listAgentFiles = async (dir, out, scope, depth = 0) => {
  if (depth > 3) return;
  let entries = [];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await listAgentFiles(full, out, scope, depth + 1);
    else if (e.isFile() && e.name.endsWith(".md") && !e.name.endsWith(".chain.md")) out.push({ file: full, scope });
  }
};

export async function scanAgents(cwd) {
  const { getAgentDir } = await loadPi();
  const roots = [
    { dir: path.join(getAgentDir(), "extensions", "subagent", "agents"), scope: "builtin" },
    { dir: path.join(getAgentDir(), "agents"), scope: "user" },
    { dir: path.join(cwd || process.cwd(), ".pi", "agents"), scope: "project" },
    { dir: path.join(cwd || process.cwd(), ".agents"), scope: "project" },
  ];
  const files = [];
  for (const r of roots) await listAgentFiles(r.dir, files, r.scope);
  const out = [];
  for (const { file, scope } of files) {
    try {
      const raw = await fs.promises.readFile(file, "utf8");
      const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
      const fm = fmMatch ? fmMatch[1] : "";
      const name = ((fm.match(/^name:\s*(.+)$/m) || [])[1] || "").trim().replace(/^"|"$/g, "") || path.basename(file, ".md");
      const desc = ((fm.match(/^description:\s*(.+)$/m) || [])[1] || "").trim().replace(/^"|"$/g, "");
      // runner.type 非 pi 的是外部 CLI 子运行器（codex/claude 等），不能作为默认人设，跳过
      const runnerBlock = fm.match(/^runner:\s*\r?\n((?:[ \t]+.*\r?\n?)+)/m);
      const runnerType = runnerBlock ? (((runnerBlock[1].match(/type:\s*(\S+)/) || [])[1]) || "") : "";
      if (runnerType && runnerType !== "pi") continue;
      const prompt = (fmMatch ? raw.slice(fmMatch[0].length) : raw).trim();
      if (!prompt) continue;
      out.push({ name, desc, scope, path: file, prompt });
    } catch { /* Skip unreadable agent markdown files. */ }
  }
  // 同名去重：后扫的优先级高（项目级覆盖用户级）
  const byName = new Map();
  for (const a of out) byName.set(a.name, a);
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}
