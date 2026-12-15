/* ============================================================
   Pi Halo — 顶栏工作区/对话三层切换数据源
   ============================================================ */

export const WORKSPACE_CATEGORIES = [
  { id: 'project', label: '项目' },
  { id: 'server', label: '服务器' },
  { id: 'repo', label: '仓库' },
];

const defaultNormPath = (p) => String(p || '').replace(/\\/g, '/').toLowerCase();

function basename(p) {
  return String(p || '').split(/[\\/]/).filter(Boolean).pop() || String(p || '');
}

function formatServerSubtitle(server) {
  const hostPart = `${server.username ? `${server.username}@` : ''}${server.host || ''}${server.port ? `:${server.port}` : ''}`.trim();
  const label = hostPart || server.name || server.id || '';
  return `${label} · ${server.connected ? '已连接' : '未连接'}`;
}

export function buildWorkspaceSwitcherData({
  state = null,
  projectRows = [],
  repoProjects = [],
  serverItems = [],
  serverConversations = [],
  sessions = [],
  normPath = defaultNormPath,
  sessionNotDeleted = (_session) => true,
} = {}) {
  const safeProjects = Array.isArray(projectRows) ? projectRows : [];
  const safeRepos = Array.isArray(repoProjects) ? repoProjects : [];
  const safeServers = Array.isArray(serverItems) ? serverItems : [];
  const safeServerConvs = Array.isArray(serverConversations) ? serverConversations : [];
  const safeSessions = Array.isArray(sessions) ? sessions : [];

  const stateCwdKey = state?.cwd ? normPath(state.cwd) : '';
  const stateServerId = state?.serverId || '';

  const projectByKey = new Map();
  for (const row of safeProjects) {
    if (row?.cwd) projectByKey.set(normPath(row.cwd), row);
  }

  // 第一类：项目（排除仓库类型）
  const projectList = safeProjects
    .filter((p) => p && p.kind !== 'repository' && p.cwd)
    .map((p) => {
      const key = normPath(p.cwd);
      const active = !stateServerId && !!stateCwdKey && key === stateCwdKey;
      const rawSessions = p.sessions?.length ? p.sessions : (active ? safeSessions : []);
      return {
        category: 'project',
        key,
        name: p.name || basename(p.cwd),
        subtitle: p.cwd,
        cwd: p.cwd,
        missing: !!p.missing,
        active,
        sessions: rawSessions.filter(sessionNotDeleted),
      };
    });

  // 第二类：服务器
  const serverList = safeServers.map((s) => {
    const id = s.id;
    const active = !!stateServerId && stateServerId === id;
    return {
      category: 'server',
      key: id,
      id,
      server: s,
      name: s.name || s.host || id,
      subtitle: formatServerSubtitle(s),
      connected: !!s.connected,
      active,
      sessions: safeServerConvs.filter((c) => c.serverId === id && sessionNotDeleted(c)),
    };
  });

  if (stateServerId && !serverList.some((s) => s.id === stateServerId)) {
    const fallbackName = state?.projectName || stateServerId;
    serverList.push({
      category: 'server',
      key: stateServerId,
      id: stateServerId,
      server: { id: stateServerId, name: fallbackName, connected: true },
      name: fallbackName,
      subtitle: `${fallbackName} · 服务器对话`,
      connected: true,
      active: true,
      sessions: safeServerConvs.filter((c) => c.serverId === stateServerId && sessionNotDeleted(c)),
    });
  }

  // 第三类：仓库（先保留 repoProjects 顺序和显示名，再补充 projectRows 中未包含的 repository）
  const repoSeen = new Set();
  const repoList = [];
  const pushRepo = (r) => {
    if (!r?.cwd) return;
    const key = normPath(r.cwd);
    if (!key || repoSeen.has(key)) return;
    repoSeen.add(key);
    const projectRow = projectByKey.get(key);
    const active = !stateServerId && !!stateCwdKey && key === stateCwdKey;
    const rawSessions = projectRow?.sessions?.length
      ? projectRow.sessions
      : (r.sessions?.length ? r.sessions : (active ? safeSessions : []));
    repoList.push({
      category: 'repo',
      key,
      name: r.name || projectRow?.name || basename(r.cwd),
      subtitle: r.repository?.fullName ? `${r.repository.fullName} · ${r.cwd}` : r.cwd,
      cwd: r.cwd,
      missing: !!(projectRow?.missing ?? r.missing),
      repository: r.repository || null,
      active,
      sessions: rawSessions.filter(sessionNotDeleted),
    });
  };

  for (const r of safeRepos) pushRepo(r);
  for (const p of safeProjects) {
    if (p && p.kind === 'repository') pushRepo(p);
  }

  const categories = {
    project: projectList,
    server: serverList,
    repo: repoList,
  };

  let activeCategory = 'project';
  let activeTargetKey = null;
  if (stateServerId) {
    activeCategory = 'server';
    activeTargetKey = stateServerId;
  } else if (stateCwdKey) {
    if (repoList.some((item) => item.key === stateCwdKey)) {
      activeCategory = 'repo';
    } else {
      activeCategory = 'project';
    }
    activeTargetKey = stateCwdKey;
  }

  return { categories, activeCategory, activeTargetKey };
}

export function resolveSwitcherSelection({ data = null, category = null, targetKey = null } = {}) {
  const validIds = new Set(['project', 'server', 'repo']);
  const categories = data?.categories || { project: [], server: [], repo: [] };
  const resolvedCategory = validIds.has(category)
    ? category
    : (validIds.has(data?.activeCategory) ? data.activeCategory : 'project');
  const items = categories[resolvedCategory] || [];
  const selectedTarget =
    (targetKey && items.find((i) => i.key === targetKey)) ||
    items.find((i) => i.active) ||
    items[0] ||
    null;

  return {
    category: resolvedCategory,
    items,
    selectedTarget,
    sessions: selectedTarget?.sessions || [],
  };
}
