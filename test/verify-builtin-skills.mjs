import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { listBuiltinSkills, builtinDeliveryPolicy, setBuiltinSkillEnabled } from '../src/main/builtin-skills.mjs';
import { builtinSkillInfo, matchesSkillQuery } from '../src/shared/builtin-skill-info.mjs';

const policy = fs.readFileSync('assets/delivery-policy.md', 'utf8');
const skills = listBuiltinSkills();
const names = skills.map(s => s.name);
assert.deepEqual(names, Object.keys(builtinSkillInfo));
assert.equal(new Set(names).size, names.length);
for (const skill of skills) {
  const dir = path.resolve('assets/skills', skill.name);
  const body = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
  for (const [, link] of body.matchAll(/\]\(([^)]+)\)/g)) {
    if (/^(?:https?:|#)/.test(link)) continue;
    const file = path.resolve(dir,link.split('#')[0]);
    assert.ok(fs.existsSync(file), skill.name + ' has a broken reference ' + link);
  }
  assert.ok(skill.example && skill.summary && skill.highlights.length);
  assert.ok(matchesSkillQuery(skill, '/skill:' + skill.name));
  const config = {disabledBuiltinSkills:[skill.name]};
  assert.deepEqual(listBuiltinSkills(config).filter(s=>!s.enabled).map(s=>s.name), [skill.name]);
  const filtered = builtinDeliveryPolicy(policy, config);
  assert.ok(!filtered.includes('`' + skill.name + '`'));
  for (const other of names.filter(n=>n!==skill.name)) {
    const token = '`' + other + '`';
    if (policy.includes(token)) assert.ok(filtered.includes(token), skill.name + ' removed ' + other);
  }
}
const allOff = builtinDeliveryPolicy(policy, {disabledBuiltinSkills:names});
for (const required of ['只要求提示词时不调', '视频参数确认区', '不重复提交收费任务', '用户明确授权', 'preview_control']) {
  assert.ok(allOff.includes(required), required);
}
for (const absent of ['image_generate', 'video_subtitles', 'office_document']) assert.ok(!allOff.includes(absent), absent);
assert.ok(allOff.includes('video_generate'), 'Video generation remains independent from prompt enhancement');
assert.equal(builtinDeliveryPolicy(policy, {disabledBuiltinSkills:['preview_control','__proto__']}),policy);
const config = { data: {disabledBuiltinSkills:['older-skill']}, set(key, value) {this.data[key] = value;} };
setBuiltinSkillEnabled(config,'halo-preview-test',false);
setBuiltinSkillEnabled(config,'halo-preview-test',true);
assert.deepEqual(config.data.disabledBuiltinSkills, ['older-skill']);
const find = q => skills.filter(s=>matchesSkillQuery(s,q)).map(s=>s.name);
assert.deepEqual(find('文档处理'), names.slice(0,4));
assert.deepEqual(find('排错'), ['halo-project-debug']);
assert.deepEqual(find('ＰＰＴ 汇报'), ['halo-powerpoint']);
assert.deepEqual(find('/skill:字幕'), ['halo-video-subtitles']);
assert.deepEqual(find('网页 试玩'), ['halo-preview-test']);
assert.deepEqual(find('表格 公式'), ['halo-excel']);
assert.deepEqual(find('冻结 筛选'), ['halo-excel']);
assert.deepEqual(find('word 页眉'), ['halo-word']);
assert.deepEqual(find('小游戏 试玩'), ['halo-preview-test']);
assert.deepEqual(find('参考图 画幅'), ['halo-imagegen']);
assert.deepEqual(find('这不是任何技能'), []);
console.log('PASS bundled skill metadata, local links, search, scoped opt-out, preserved authorization and tool policy');
