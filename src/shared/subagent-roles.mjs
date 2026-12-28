// Roles describe the deliverable. They never grant tools, file access or
// permission to delegate. The tool schema and both live/history views agree.
export const subagentRoles = Object.freeze({
  research: '调研', plan: '规划', design: '设计', implement: '开发',
  debug: '排障', test: '测试', review: '评审', docs: '文档', general: '通用',
});

/** @typedef {keyof typeof subagentRoles} SubagentRole */

// Older tool results have only a task title and file list. Use the title's
// main action for display only, without reclassifying on progress or retry.
/** @type {[SubagentRole, RegExp][]} */
const legacyRoles = [
  ['review', /复审|审查|评审|复核|审计|核查|检查|校对|\b(?:review|audit)\b/i],
  ['debug', /排查|排障|定位|诊断|调试|故障|根因|\b(?:debug|troubleshoot|diagnose)\b/i],
  ['test', /测试|用例|回归|验收|补测|\b(?:tests?|testing|qa)\b/i],
  ['docs', /文档|手册|说明书|更新日志|\b(?:docs?|readme|documentation)\b/i],
  ['plan', /规划|拆解|架构|方案设计|制定方案|\b(?:plan|architecture)\b/i],
  ['design', /设计|布局|界面|交互|视觉|样式|\b(?:design|layout|ui|ux)\b/i],
  ['implement', /开发|实现|编程|重构|修复|集成|前端|后端|\b(?:implement|build|refactor|fix)\b/i],
  ['research', /调研|梳理|调查|探索|查找|分析|对比|\b(?:explore|research|investigate)\b/i],
];

/** @param {{ role?: unknown, title?: unknown, files?: unknown }} task
 *  @returns {SubagentRole} */
export function subagentRole(task) {
  if (typeof task.role === 'string' && Object.hasOwn(subagentRoles, task.role)) {
    return /** @type {SubagentRole} */ (task.role);
  }
  const title = typeof task.title === 'string' ? task.title.slice(0, 128) : '';
  // In “调研接口设计” the action is research and the subject is design.
  let match, first = Infinity;
  for (const [role, pattern] of legacyRoles) {
    const at = title.search(pattern);
    if (at === 0) return role;
    if (at > 0 && at < first) { match = role; first = at; }
  }
  if (match) return match;
  if (Array.isArray(task.files) && task.files.length) {
    return task.files.every(file => typeof file === 'string' && /\.(mdx?|rst|adoc)$/i.test(file)) ? 'docs' : 'implement';
  }
  return 'general';
}
