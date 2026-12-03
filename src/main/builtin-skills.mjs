import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILL_META = Object.freeze({
  'halo-word': { order: 1, category: '文档处理', requires: '无需安装 Office' },
  'halo-excel': { order: 2, category: '文档处理', requires: '无需安装 Office' },
  'halo-powerpoint': { order: 3, category: '文档处理', requires: '无需安装 Office' },
  'halo-pdf': { order: 4, category: '文档处理', requires: '内置 Chromium / PDFKit' },
  'halo-imagegen': { order: 5, category: '图片与视频', requires: '需登录 OpenAI Codex' },
  'halo-video-prompt': { order: 6, category: '图片与视频', requires: '复用当前对话模型' },
  'halo-video-subtitles': { order: 7, category: '图片与视频', requires: '需 FFmpeg / 轻量模型' },
  'halo-ui-design': { order: 8, category: '界面设计', requires: '内置免配置' },
});

const POLICY_SECTIONS = Object.freeze({
  'halo-ui-design': ['## 网页与界面生成'],
  'halo-imagegen': ['## 图片生成与即时交付'],
  'halo-video-subtitles': ['## 已有视频配字幕'],
});

function summarizeSkillBody(body) {
  const lines = body
    .replace(/^#\s+.+$/m, '')
    .replace(/```[\s\S]*?```/g, '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('|') && !line.startsWith('---') && !/^官方文档[:：]/.test(line));
  const points = [];
  for (const line of lines) {
    const clean = line
      .replace(/^#{2,4}\s+/, '')
      .replace(/^[-*]\s+/, '')
      .replace(/^\d+\.\s+/, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .trim();
    if (!clean || clean.length < 8) continue;
    if (/^##/.test(line)) continue;
    points.push(clean.length > 120 ? clean.slice(0, 120) + '…' : clean);
    if (points.length >= 4) break;
  }
  return points;
}

// Bundled SKILL.md metadata uses plain, single-line name/description fields.
// Read application assets only: this list must not depend on a session or user packages.
export function listBuiltinSkills(settings = {}) {
  const disabled = new Set(settings.disabledBuiltinSkills || []);
  const root = fileURLToPath(new URL('../../assets/skills/', import.meta.url));
  return fs.readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).flatMap(entry => {
    const file = path.join(root, entry.name, 'SKILL.md');
    if (!fs.existsSync(file)) return [];
    const raw = fs.readFileSync(file, 'utf8');
    const header = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
    if (!header) throw Error(`内置技能元数据缺失：${entry.name}`);
    const field = key => header[1].match(new RegExp(`^${key}:\\s*(.+)$`, 'm'))?.[1]?.trim().replace(/^("|')(.*)\1$/, '$2') || '';
    const name = field('name'), description = field('description');
    if (!name || !description) throw Error(`内置技能元数据不完整：${entry.name}`);
    const body = raw.slice(header[0].length);
    const title = body.match(/^#\s+(.+)$/m)?.[1]?.trim() || name;
    const meta = SKILL_META[name] || { order: 99, category: '其他', requires: '内置' };
    return [{
      name,
      title,
      description,
      category: meta.category,
      requires: meta.requires,
      highlights: summarizeSkillBody(body),
      type: 'skill',
      enabled: !disabled.has(name),
    }];
  }).sort((a, b) => (SKILL_META[a.name]?.order ?? 99) - (SKILL_META[b.name]?.order ?? 99) || a.name.localeCompare(b.name));
}

export function isBuiltinSkillEnabled(settings, name) {
  return !(settings?.disabledBuiltinSkills || []).includes(name);
}

export function setBuiltinSkillEnabled(store, name, enabled) {
  if (typeof enabled !== 'boolean' || !listBuiltinSkills().some(item => item.name === name)) {
    throw Error('无效的内置技能配置');
  }
  const disabled = new Set(store.data.disabledBuiltinSkills || []);
  if (enabled) disabled.delete(name);
  else disabled.add(name);
  store.set('disabledBuiltinSkills', [...disabled]);
  return listBuiltinSkills(store.data);
}

export function filterBuiltinSkills(result, settings) {
  const disabled = new Set(settings.disabledBuiltinSkills || []);
  const root = fileURLToPath(new URL('../../assets/skills/', import.meta.url));
  return { ...result, skills: result.skills.filter(skill => {
    const relative = path.relative(root, skill.filePath || '');
    const builtin = relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
    return !builtin || !disabled.has(skill.name);
  }) };
}

export function builtinDeliveryPolicy(policy, settings) {
  const disabled = settings?.disabledBuiltinSkills || [];
  if (!disabled.length) return policy;
  const skipHeadings = new Set(disabled.flatMap(name => POLICY_SECTIONS[name] || []));
  const out = [];
  let skipping = false;
  for (const line of policy.split('\n')) {
    const trimmed = line.trim();
    if (/^#{1,2}\s+/.test(trimmed)) skipping = skipHeadings.has(trimmed);
    if (skipping) continue;
    if (disabled.some(name => line.includes('`' + name + '`'))) continue;
    out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}
