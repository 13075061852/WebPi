import assert from 'node:assert/strict';
import { categoryIndex, workspaceMenuBounds } from '../src/renderer/js/workspace-menu.mjs';
import {
  WORKSPACE_CATEGORIES,
  buildWorkspaceSwitcherData,
  resolveSwitcherSelection,
} from '../src/renderer/js/workspace-switcher.mjs';

const normPath = (p) => String(p || '').replace(/\\/g, '/').toLowerCase();
const sessionNotDeleted = (s) => !s?.deleted;

assert.deepEqual(
  WORKSPACE_CATEGORIES.map((c) => c.id),
  ['project', 'server', 'repo'],
);

// 1. 三层分类构建、去重、删除过滤与当前激活工作区识别
{
  const data = buildWorkspaceSwitcherData({
    state: { cwd: 'C:\\Work\\repo-one', sessionFile: 'C:/sessions/r1.jsonl' },
    projectRows: [
      {
        cwd: 'C:\\Work\\proj-a',
        name: '项目 A',
        kind: 'project',
        sessions: [
          { file: 'C:/sessions/a1.jsonl', name: 'A 对话 1' },
          { file: 'C:/sessions/a2.jsonl', name: '已删', deleted: true },
        ],
      },
      {
        cwd: 'C:\\Work\\proj-missing',
        name: '丢失项目',
        kind: 'project',
        missing: true,
        sessions: [],
      },
      {
        cwd: 'C:/Work/repo-one',
        name: 'repo-one-stored',
        kind: 'repository',
        sessions: [{ file: 'C:/sessions/r1.jsonl', name: 'Repo 1 最新对话' }],
      },
      {
        cwd: 'C:/Work/repo-extra',
        name: '补充仓库',
        kind: 'repository',
        sessions: [{ file: 'C:/sessions/re.jsonl', name: '补充仓库对话' }],
      },
    ],
    repoProjects: [
      {
        cwd: 'C:\\Work\\repo-one',
        name: '我的仓库一',
        sessions: [],
        repository: { fullName: 'org/repo-one', account: 'alice' },
      },
    ],
    serverItems: [
      { id: 'srv-1', name: '生产主机', host: '10.0.0.1', port: 22, username: 'root', connected: true },
      { id: 'srv-2', name: '测试主机', host: '10.0.0.2', connected: false },
    ],
    serverConversations: [
      { serverId: 'srv-1', file: 'C:/sessions/s1.jsonl', name: '部署排查' },
      { serverId: 'srv-1', file: 'C:/sessions/s2.jsonl', name: '已删除服务对话', deleted: true },
    ],
    sessions: [],
    normPath,
    sessionNotDeleted,
  });

  assert.equal(data.activeCategory, 'repo');
  assert.equal(data.activeTargetKey, 'c:/work/repo-one');
  assert.equal(data.categories.project.length, 2);
  assert.equal(data.categories.project[0].sessions.length, 1);
  assert.equal(data.categories.project[1].missing, true);
  assert.equal(data.categories.server.length, 2);
  assert.equal(data.categories.server[0].sessions.length, 1);
  assert.equal(data.categories.server[0].subtitle, 'root@10.0.0.1:22 · 已连接');
  assert.equal(data.categories.server[1].subtitle, '10.0.0.2 · 未连接');
  assert.equal(data.categories.repo.length, 2, 'repoProjects 与 projectRows(repository) 应按路径去重');
  assert.equal(data.categories.repo[0].name, '我的仓库一');
  assert.equal(data.categories.repo[0].sessions[0].name, 'Repo 1 最新对话');
  assert.equal(data.categories.repo[0].active, true);
  assert.equal(data.categories.repo[1].name, '补充仓库');
}

// 2. 活跃服务器暂未出现在 serverItems 时保留兜底项 + 活跃项目 sessions 回退
{
  const data = buildWorkspaceSwitcherData({
    state: { serverId: 'srv-temp', projectName: '临时主机', sessionFile: 'C:/sessions/st.jsonl' },
    projectRows: [{ cwd: 'C:/Work/p1', kind: 'project', sessions: [] }],
    serverItems: [],
    serverConversations: [{ serverId: 'srv-temp', file: 'C:/sessions/st.jsonl', name: '线上日志' }],
    normPath,
    sessionNotDeleted,
  });
  assert.equal(data.activeCategory, 'server');
  assert.equal(data.activeTargetKey, 'srv-temp');
  assert.equal(data.categories.server.length, 1);
  assert.equal(data.categories.server[0].name, '临时主机');
  assert.equal(data.categories.server[0].sessions.length, 1);

  const projectData = buildWorkspaceSwitcherData({
    state: { cwd: 'C:\\Work\\p1', sessionFile: 'C:/sessions/live.jsonl' },
    projectRows: [{ cwd: 'C:/Work/p1', kind: 'project', sessions: [] }],
    sessions: [{ file: 'C:/sessions/live.jsonl', name: '当前会话' }],
    normPath,
    sessionNotDeleted,
  });
  assert.equal(projectData.activeCategory, 'project');
  assert.equal(projectData.categories.project[0].sessions.length, 1);
}

// 3. 三层联动选择（切分类、切二层目标、目标被移除与空分类兜底）
{
  const data = buildWorkspaceSwitcherData({
    state: { cwd: 'C:/Work/p1' },
    projectRows: [
      { cwd: 'C:/Work/p1', name: '项目一', kind: 'project', sessions: [{ file: 'f1', name: '对话1' }] },
      { cwd: 'C:/Work/p2', name: '项目二', kind: 'project', sessions: [{ file: 'f2', name: '对话2' }] },
    ],
    serverItems: [
      { id: 's1', name: '主机A', host: '1.1.1.1', connected: true },
    ],
    serverConversations: [{ serverId: 's1', file: 'sf1', name: '主机对话' }],
    normPath,
    sessionNotDeleted,
  });

  const initial = resolveSwitcherSelection({ data, category: null, targetKey: null });
  assert.equal(initial.category, 'project');
  assert.equal(initial.selectedTarget.key, 'c:/work/p1');
  assert.equal(initial.sessions[0].file, 'f1');

  const secondProject = resolveSwitcherSelection({ data, category: 'project', targetKey: 'c:/work/p2' });
  assert.equal(secondProject.selectedTarget.key, 'c:/work/p2');
  assert.equal(secondProject.sessions[0].file, 'f2');

  const serverView = resolveSwitcherSelection({ data, category: 'server', targetKey: null });
  assert.equal(serverView.category, 'server');
  assert.equal(serverView.selectedTarget.id, 's1');
  assert.equal(serverView.sessions[0].file, 'sf1');

  const emptyRepoView = resolveSwitcherSelection({ data, category: 'repo', targetKey: 'missing-key' });
  assert.equal(emptyRepoView.category, 'repo');
  assert.equal(emptyRepoView.selectedTarget, null);
  assert.deepEqual(emptyRepoView.sessions, []);
}

// Arrow keys cycle categories, while Home / End reach the edges.
assert.equal(categoryIndex('ArrowLeft', 0, 3), 2);
assert.equal(categoryIndex('ArrowRight', 2, 3), 0);
assert.equal(categoryIndex('Home', 1, 3), 0);
assert.equal(categoryIndex('End', 1, 3), 2);
assert.equal(categoryIndex('Enter', 0, 3), -1);
for (const width of [280, 320, 478, 500, 960, 1920]) {
  for (const left of [-7, 0, 12, width / 2, width - 16]) {
    const box = {left, top:83, width:Math.min(460, width - 20)};
    const {shift, maxHeight} = workspaceMenuBounds(box, width, 300);
    assert.ok(left + shift >= 10 && left + shift + box.width <= width - 10);
    assert.equal(maxHeight + box.top, 290);
  }
}
console.log('PASS workspace-switcher selection, category keys and narrow viewport bounds');
