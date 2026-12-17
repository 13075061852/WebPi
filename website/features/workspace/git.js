(() => {
  'use strict';

  const panel = document.getElementById('git-lab');
  if (!panel) return;

  // Everything below is an in-memory example. No Git, model or network access.
  const examples = {
    'src/latency.ts': [
      ' export function formatP95(seconds: number) {',
      '-  return seconds.toFixed(3) + " ms"',
      '+  const ms = seconds * 1000',
      '+  return Math.round(ms) + " ms"',
      ' }',
      ' ',
      ' export const label = "P95 延迟"',
    ],
    'tests/latency.test.ts': [
      '+import { formatP95 } from "../src/latency"',
      '+',
      '+test("将响应时间从秒换算为毫秒", () => {',
      '+  expect(formatP95(0.086)).toBe("86 ms")',
      '+  expect(formatP95(0)).toBe("0 ms")',
      '+})',
    ],
    'README.md': [' # Pulse', '+', '+本地启动说明与截图整理'],
    '.env.local': ['+# 本地开发配置（示例）', '+PULSE_REGION=staging'],
    'src/metrics.ts': [
      ' export function readMetrics() {',
      '   return {',
      '     requests: count(),',
      '+    p95_seconds: histogram.p95(),',
      '   }',
      ' }',
    ],
  };

  function initialState() {
    return {
      web: {
        files: ['src/latency.ts', 'tests/latency.test.ts', 'README.md', '.env.local'],
        selected: new Set(['src/latency.ts', 'tests/latency.test.ts', 'README.md']),
        draft: '',
      },
      api: { files: ['src/metrics.ts'], ahead: 1 },
      docs: { files: [], behind: 2 },
    };
  }

  let repos = initialState();
  let active = 'web';
  let timer;
  const branch = '<svg aria-hidden="true"><use href="#branch"/></svg>';
  const check = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/></svg>';
  const get = selector => panel.querySelector(selector);
  get('.gl-repos').innerHTML = Object.keys(repos).map(key => `
    <button type="button" data-repo="${key}">
      <span>${branch}pulse-${key}</span><small></small>
    </button>`).join('');
  const list = get('.gl-files');
  const view = get('.gl-view');
  const advice = get('.gl-advice');
  const input = get('#git-lab-message');
  const submit = get('.gl-submit');
  const result = get('.gl-result');
  const buttons = [...panel.querySelectorAll('[data-repo]')];

  function status(repo) {
    if (repo.ahead) return '待推送 ' + repo.ahead;
    if (repo.behind) return '待更新 ' + repo.behind;
    if (repo.files.length) return '待提交 ' + repo.files.length;
    return '已同步';
  }

  // The short example and the full Git workspace share one set of checked files.
  const quickFiles = document.querySelector('.preview-files');
  const quickMessage = document.getElementById('preview-message');
  const quickCount = document.getElementById('preview-count');
  const quickOpen = document.querySelector('[data-task="git"]');
  const quickReset = document.getElementById('reset-preview');
  const descriptions = {
    'src/latency.ts': '修正延迟单位',
    'tests/latency.test.ts': '增加换算测试',
    'README.md': '更新启动说明',
    '.env.local': '本地配置',
  };
  function toggleFile(repo, file, checked) {
    if (checked) repo.selected.add(file);
    else repo.selected.delete(file);
    repo.preview = file;
    repo.receipt = '';
    if (repo === repos[active]) updateSelection(repo);
    else updatePreview();
  }
  function updatePreview() {
    const { files, selected } = repos.web;
    quickCount.textContent = files.length ? '已选 ' + selected.size + ' / ' + files.length : '已同步';
    quickReset.hidden = files.length === quickFiles.childElementCount;
    document.getElementById('preview-label').hidden = !quickReset.hidden;
    for (const row of quickFiles.children) {
      const box = row.querySelector('input');
      const sent = !files.includes(box.value);
      box.disabled = sent;
      box.checked = selected.has(box.value);
      row.classList.toggle('sent', sent);
      row.lastElementChild.textContent = sent ? '已模拟推送' : descriptions[box.value];
    }
    quickMessage.textContent = selected.has('.env.local')
      ? '本地配置可能包含密钥，建议取消勾选 .env.local。'
      : sampleMessage(selected) || (files.length ? '勾选文件，查看对应的提交说明。' : '已全部模拟推送。恢复示例文件后可以再次体验。');
    quickMessage.classList.toggle('caution', selected.has('.env.local'));
  }
  for (const file of repos.web.files) {
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = file;
    box.addEventListener('change', () => toggleFile(repos.web, file, box.checked));
    const name = document.createElement('span');
    name.textContent = file.split('/').pop();
    label.title = file;
    const note = document.createElement('span');
    note.textContent = descriptions[file];
    label.append(box, name, note);
    quickFiles.append(label);
  }
  quickReset.addEventListener('click', () => {
    repos.web = initialState().web;
    render();
    quickFiles.querySelector('input').focus({ preventScroll: true });
  });

  function renderFiles(repo) {
    list.replaceChildren();
    for (const file of repo.files) {
      const row = document.createElement('div');
      if (repo.selected) {
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.value = file;
        box.setAttribute('aria-label', '选择 ' + file);
        box.checked = repo.selected.has(file);
        box.addEventListener('change', () => toggleFile(repo, file, box.checked));
        row.append(box);
      }
      const preview = document.createElement('button');
      preview.type = 'button';
      preview.dataset.file = file;
      preview.textContent = file;
      preview.title = (repo.selected ? '切换勾选并查看改动 · ' : '查看改动 · ') + file;
      preview.addEventListener('click', () => {
        // Match the client: a pending row controls selection and preview together.
        if (repo.selected) {
          row.querySelector('input').click();
          return;
        }
        repo.preview = file;
        renderDiff(repo);
      });
      row.append(preview);
      list.append(row);
    }
    if (!repo.files.length) list.textContent = '暂无待推送文件';
  }

  function renderDiff(repo) {
    const file = repo.preview;
    if (!file) {
      view.innerHTML = repo.behind ? `
        <div class="gl-empty">
          ${branch}<strong>远端领先 2 个提交</strong>
          <p>本地 main 分支没有未提交的改动。同步后，文档仓库会更新到 origin/main。</p>
        </div>` : `
        <div class="gl-empty">${check}<strong>本地与远端已同步</strong><p>当前分支没有待处理的改动。</p></div>`;
      return;
    }
    for (const button of list.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.file === file));
    }
    const lines = examples[file];
    const changes = sign => lines.filter(line => line.startsWith(sign)).length;
    const label = repo.ahead ? '已提交' : lines.every(line => line.startsWith('+')) ? '新增' : '修改';
    view.innerHTML = `
      <div class="gl-file-title">
        <span>${file}</span><small>${label}</small>
        <b class="gl-plus">+${changes('+')}</b><b class="gl-minus">−${changes('-')}</b>
      </div>
      <div class="gl-diff" role="region" aria-label="改动预览"></div>`;
    let number = 1;
    const diff = view.lastElementChild;
    for (const line of lines) {
      const row = document.createElement('div');
      const sign = line[0];
      row.className = sign === '+' ? 'gl-plus' : sign === '-' ? 'gl-minus' : '';
      const gutter = document.createElement('span');
      gutter.textContent = sign === '-' ? '' : number++;
      gutter.setAttribute('aria-hidden', 'true');
      const marker = document.createElement('b');
      marker.textContent = sign;
      const code = document.createElement('code');
      code.textContent = line.slice(1);
      row.append(gutter, marker, code);
      diff.append(row);
    }
  }

  function renderAdvice(repo) {
    if (active === 'api') {
      advice.innerHTML = `<strong>接口返回的是秒</strong>
        <p>指标服务用 <code>p95_seconds</code> 返回延迟。把换算留给前端，其他调用方仍然能按秒读取。</p>
        <p>${repo.ahead ? '本地已有 1 个提交。核对差异后直接推送，无需重新填写提交说明。' : '指标服务的提交已模拟推送。切回 pulse-web，核对前端的单位换算。'}</p>`;
      return;
    }
    if (active === 'docs') {
      advice.innerHTML = `<strong>先同步，再写文档</strong>
        <p>${repo.behind ? 'pulse-docs 在远端有 2 个新提交。先同步最新内容，再补上延迟单位的说明。' : '文档已模拟同步。可以切回 pulse-web 继续核对改动，之前的勾选仍然保留。'}</p>
        <p>不同仓库各自跟踪分支状态，更新文档不影响前端的本地改动。</p>`;
      return;
    }
    const pair = repo.files.filter(file => file.endsWith('.ts'));
    const picked = repo.selected;
    const suggest = pair.length === 2 && (picked.size !== 2 || !pair.every(file => picked.has(file)));
    let tip = '实现和测试放在同一次提交中，便于一起复核。';
    if (suggest) tip = '这次只修复延迟显示。建议勾选换算函数和测试，其他改动留在本地。';
    if (pair.length < 2) tip = '这里仅显示还未推送的文件。切换仓库，查看其他分支的同步状态。';
    if (!repo.files.length) tip = '本地改动已全部模拟推送，可以切换仓库或恢复示例。';
    if (picked.has('.env.local')) tip = '你选中了 .env.local。本地配置可能包含敏感信息，建议取消勾选。';
    advice.innerHTML = `
      <strong>核对 P95 延迟单位</strong>
      <div class="gl-numbers"><span>指标服务<b>0.086 s</b></span><i>=</i><span>前端看板<b>86 ms</b></span></div>
      <p>${tip}</p>
      ${suggest ? '<button type="button" class="gl-recommend">只选修复和测试</button>' : ''}
      ${repo.files.includes('.env.local') && !picked.has('.env.local') ? '<p class="gl-aside">.env.local 默认不勾选。</p>' : ''}`;
  }

  function updateSelection(repo) {
    if (repo.selected && repo.files.length) {
      get('.gl-count').textContent = '已选 ' + repo.selected.size + '/' + repo.files.length;
      for (const box of list.querySelectorAll('input')) box.checked = repo.selected.has(box.value);
    } else {
      get('.gl-count').textContent = '';
    }
    updatePreview();
    renderDiff(repo);
    renderAdvice(repo);
    const canAct = !!(repo.selected?.size || repo.ahead || repo.behind);
    input.hidden = get('.gl-action label').hidden = !repo.selected || !repo.files.length;
    input.value = repo.draft || '';
    submit.hidden = !repo.files.length && !repo.behind;
    submit.disabled = !canAct;
    submit.textContent = repo.behind ? '模拟同步' : '模拟推送';
    result.textContent = repo.receipt || (canAct ? '本地演示，不连接 GitHub' : submit.hidden ? '当前分支已同步' : '请先勾选要推送的文件');
    result.classList.toggle('gl-done', !!repo.receipt);
  }

  function render() {
    for (const button of buttons) {
      const key = button.dataset.repo;
      button.setAttribute('aria-pressed', String(key === active));
      const badge = button.querySelector('small');
      badge.textContent = status(repos[key]);
      badge.classList.toggle('gl-clean', badge.textContent === '已同步');
    }
    const repo = repos[active];
    get('.gl-name').textContent = 'orbit/pulse-' + active;
    repo.preview ||= repo.files[0];
    renderFiles(repo);
    updateSelection(repo);
  }

  function sampleMessage(selected) {
    const parts = [];
    if (selected.has('src/latency.ts')) parts.push('修正延迟显示单位');
    if (selected.has('tests/latency.test.ts')) parts.push('补充延迟换算测试');
    if (selected.has('README.md')) parts.push('更新启动说明');
    if (selected.has('.env.local')) parts.push('更新示例配置');
    return parts.join('，');
  }

  buttons.forEach(button => button.addEventListener('click', () => {
    active = button.dataset.repo;
    render();
  }));
  input.addEventListener('input', () => { repos[active].draft = input.value; });
  advice.addEventListener('click', event => {
    if (!event.target.closest('.gl-recommend')) return;
    const web = repos.web;
    web.selected = new Set(web.files.filter(file => file.endsWith('.ts')));
    web.preview = 'tests/latency.test.ts';
    updateSelection(web);
    list.querySelector('[aria-pressed=true]').focus();
  });
  submit.addEventListener('click', () => {
    const repo = repos[active];
    const syncing = !!repo.behind;
    const generate = repo.selected && !repo.draft.trim();
    setBusy(true);
    result.classList.remove('gl-done');
    result.textContent = generate ? 'AI 示例正在归纳所选改动…' : '仅模拟，不操作真实仓库';
    submit.textContent = generate ? 'AI 分析中…' : syncing ? '同步中…' : '推送中…';
    if (generate) input.value = sampleMessage(repo.selected);
    timer = setTimeout(() => {
      if (repo.selected) {
        repo.files = repo.files.filter(file => !repo.selected.has(file));
        repo.receipt = '已模拟推送 ' + repo.selected.size + ' 个文件 · ' + input.value.trim();
        repo.selected.clear();
        repo.draft = '';
      } else {
        repo.receipt = syncing ? '已模拟同步 2 个提交' : '已模拟推送 1 个提交';
        repo.files = [];
        repo.behind = repo.ahead = 0;
      }
      repo.preview = '';
      setBusy(false);
      render();
      if (!panel.hidden && (submit.disabled || submit.hidden)) get('.gl-reset').focus({ preventScroll: true });
    }, generate ? 1250 : 650);
  });
  function setBusy(busy) {
    for (const control of panel.querySelectorAll('button:not(.gl-reset), input')) control.disabled = busy;
    for (const box of quickFiles.querySelectorAll('input')) box.disabled = busy;
    quickOpen.disabled = busy;
    quickReset.disabled = busy;
  }
  get('.gl-reset').addEventListener('click', () => {
    clearTimeout(timer);
    setBusy(false);
    repos = initialState();
    active = 'web';
    render();
    buttons[0].focus();
  });
  render();
})();
