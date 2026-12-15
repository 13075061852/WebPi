import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { builtinSkillInfo, skillInfo } from '../shared/builtin-skill-info.mjs';

const skillOrder = new Map(Object.keys(builtinSkillInfo).map((name, index) => [name, index]));
const disabledSkills = settings => new Set(Array.isArray(settings?.disabledBuiltinSkills) ? settings.disabledBuiltinSkills : []);

const POLICY_SECTIONS = Object.freeze({
  'halo-ui-design': ['## 网页与界面生成'],
  'halo-project-debug': ['## 项目故障排查'],
  'halo-imagegen': ['## 图片生成与即时交付'],
  'halo-video-subtitles': ['## 已有视频配字幕'],
});

// Bundled SKILL.md metadata uses plain, single-line name/description fields.
// Read application assets only: this list must not depend on a session or user packages.
export function listBuiltinSkills(settings = {}) {
  const disabled = disabledSkills(settings);
  const root = fileURLToPath(new URL('../../assets/skills/', import.meta.url));
  return fs.readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).flatMap(entry => {
    const file = path.join(root, entry.name, 'SKILL.md');
    if (!fs.existsSync(file)) return [];
    const raw = fs.readFileSync(file, 'utf8');
    const header = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
    if (!header) throw Error(`内置技能元数据缺失：${entry.name}`);
    const field = key => header[1].match(new RegExp(`^${key}:\\s*(.+)$`, 'm'))?.[1]?.trim().replace(/^("|')(.*)\1$/, '$2') || '';
    const name = field('name'), description = field('description');
    if (name !== entry.name || !description) throw Error(`内置技能元数据不完整：${entry.name}`);
    const body = raw.slice(header[0].length);
    const title = body.match(/^#\s+(.+)$/m)?.[1]?.trim() || name;
    const meta = skillInfo(name);
    return [{
      name,
      title,
      description,
      category: meta?.category || '其他',
      requires: meta?.requires || '内置',
      summary: meta?.summary || description,
      example: meta?.example || '',
      highlights: meta ? [meta.tip] : [],
      type: 'skill',
      enabled: !disabled.has(name),
    }];
  }).sort((a, b) => (skillOrder.get(a.name) ?? 99) - (skillOrder.get(b.name) ?? 99) || a.name.localeCompare(b.name));
}

export function isBuiltinSkillEnabled(settings, name) {
  return !disabledSkills(settings).has(name);
}

export function setBuiltinSkillEnabled(store, name, enabled) {
  const skills = listBuiltinSkills(store.data);
  const skill = skills.find(item => item.name === name);
  if (typeof enabled !== 'boolean' || !skill) {
    throw Error('无效的内置技能配置');
  }
  const disabled = disabledSkills(store.data);
  if (enabled) disabled.delete(name);
  else disabled.add(name);
  store.set('disabledBuiltinSkills', [...disabled]);
  skill.enabled = enabled;
  return skills;
}

export function filterBuiltinSkills(result, settings) {
  const disabled = disabledSkills(settings);
  const root = fileURLToPath(new URL('../../assets/skills/', import.meta.url));
  return { ...result, skills: result.skills.filter(skill => {
    const relative = path.relative(root, skill.filePath || '');
    const builtin = relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
    return !builtin || !disabled.has(skill.name);
  }) };
}

export function builtinDeliveryPolicy(policy, settings) {
  const disabled = [...disabledSkills(settings)].filter(name => skillInfo(name));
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
