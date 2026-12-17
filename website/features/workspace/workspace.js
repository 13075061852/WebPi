(() => {
  'use strict';
  const { find, all, select } = siteUI;

  const tabs = all('.lab-switch button');
  const panels = tabs.map(button => document.getElementById(button.getAttribute('aria-controls')));
  const portHints = [find('#case-text').textContent, '点「3000 节点看板」，切回服务器上的监控页面。'];
  const recordings = [
    [find('#play-case span').textContent, 0],
    ['看仓库操作实录', 1],
    ['看本地预览实录', 3],
  ];
  let current = 0;
  let hostIndex = 0;
  let portIndex = 0;

  function updateHint() {
    const hint = [
      sessions[hostIndex].hint?.() ?? portHints[portIndex],
      '切换仓库查看同步状态。点击待提交的文件名，可以勾选文件并查看差异。',
      '在输入框里写一句草稿，再切换项目对话。切回来时，草稿仍会保留。',
    ][current];
    find('#case-text').textContent = hint;
    find('#play-case span').textContent = recordings[current][0];
  }
  function show(index, focus = false) {
    current = index;
    select(tabs, index);
    panels.forEach((panel, i) => { panel.hidden = index !== i; });
    if (index === 2 && !local.hasAttribute('src')) showTask(0);
    updateHint();
    if (focus) {
      tabs[index].focus({ preventScroll: true });
      find('#features').scrollIntoView({ block: 'start' });
    }
  }
  tabs.forEach((button, index) => button.addEventListener('click', () => {
    show(index);
    if (find('.lab').getBoundingClientRect().top > innerHeight * .32) {
      find('#features').scrollIntoView({ block: 'start' });
    }
  }));
  find('#server-next').addEventListener('click', () => show(1, true));
  find('#play-case').addEventListener('click', () => productTour.open(recordings[current][1]));
  find('.trace').addEventListener('toggle', updateHint);

  // All three sessions use fixture data, including the SSH transcript and file relay.
  const sessions = [
    {
      question: find('#request').textContent,
      command: '$ curl -s http://127.0.0.1:9090/metrics\npulse_latency_seconds{quantile="0.95"} 0.086\npulse_online_nodes 12',
      answer: '<strong>两端数值一致，单位不同。</strong><p>指标接口返回 <code>0.086 s</code>，节点看板显示 <code>86 ms</code>。</p><p>建议在前端统一换算，再给小数和零值补上测试。服务器配置可以保持原样。</p>',
      address: '新加坡预发 · 127.0.0.1:',
      via: 'SSH 隧道',
      tip: find('#host-tip').textContent,
    },
    {
      question: '东京生产环境和新加坡预发环境的版本一致吗？只读检查。',
      command: '$ cat /srv/pulse/VERSION\n[东京] pulse-web 2.4.0\n[新加坡] pulse-web 2.4.1\n\n$ cat /srv/api/VERSION\n[东京] pulse-api 1.8.2\n[新加坡] pulse-api 1.8.2\n\n$ node --version\n[东京] v22.14.0\n[新加坡] v22.14.0',
      answer: '<strong>东京还在用 2.4.0。</strong><p>两台机器的 Node.js 版本和 API 版本相同。只有新加坡的前端包含单位修复。</p><p>建议先在预发核对小数和零值，再安排生产更新。</p>',
      address: '东京生产 × 新加坡预发',
      via: '跨服务器比对',
      hint: () => find('.trace').open ? '两台服务器的前端版本不同。点「查看代码差异」，看看新版修了什么。' : '展开「查看执行过程」，核对两台服务器上的软件版本。',
      tip: '同一段对话里，可以明确指定两台已添加的服务器，让 AI 分别检查。',
    },
    {
      question: '把东京的巡检报告传到香港的暂存目录，保留已有文件。',
      command: 'servers_list\nsource  tokyo\ntarget  hongkong\n\nserver_copy_file\n/srv/pulse/reports/health.csv\n→ /tmp/pulse/health-1300.csv',
      answer: '<strong>两台服务器无需互相登录。</strong><p>星环通过本机的两条 SSH 连接中转单个普通文件，最大 64 MiB。</p><p>目标必须是新路径。文件已存在时，工具会拒绝覆盖。</p>',
      address: '东京生产 → 香港备份',
      via: 'SFTP 中转',
      hint: () => '点「模拟中转」，看巡检报告如何经本机传到香港。',
      tip: '先传到新路径，再检查文件。这里用示例数据模拟一次中转。',
    }
  ];
  const hosts = all('.hosts button');
  const ports = all('.port-list button');
  const remote = find('#remote');
  const ops = find('#operations');
  const address = find('#address-text');
  const dashboard = remote.getAttribute('src');
  const pulse = detail => dashboard + (detail ? '?metrics' : '');

  function selectPort(index) {
    select(ports, index);
    portIndex = index;
    updateHint();
    const src = index ? pulse(index) + '&raw' : pulse(0);
    if (remote.getAttribute('src') !== src) remote.src = src;
    remote.title = index ? '示例服务 · 区域流量和节点明细' : '示例服务 · Pulse 边缘网络看板';
    address.textContent = sessions[0].address + (index ? 9090 : 3000);
  }
  ports.forEach((button, index) => button.addEventListener('click', () => selectPort(index)));

  const compare = `
    <div class="operation-head">环境比对</div>
    <h3>前端版本相差一次修复</h3>
    <div class="comparison"></div>
    <p>同一个接口值在两个版本中的显示</p>
    <div class="result"><del>0.086 ms</del> → <ins>86 ms</ins></div>`;
  const relay = `
    <div class="operation-head">文件中转</div>
    <h3>health.csv <small>· 2.4 MiB</small></h3>
    <div class="transfer-route"></div>
    <p>新建暂存文件</p><code>/tmp/pulse/health-1300.csv</code>
    <button id="relay">模拟中转</button><p id="relay-result" role="status"></p>`;
  function enableTransfer(container, button, status) {
    const route = container.querySelector('.route');
    let timer;
    button.addEventListener('click', () => {
      button.disabled = true;
      button.textContent = '传输中…';
      status.textContent = '正在通过本机中转…';
      route.classList.add('transferring');
      timer = setTimeout(() => {
        status.textContent = '模拟完成，已传到香港备份服务器。';
        button.textContent = '重新演示';
        button.disabled = false;
        route.classList.remove('transferring');
      }, document.documentElement.classList.contains('motion-on') ? 1600 : 0);
    });
    return () => clearTimeout(timer);
  }

  let cancelTransfer;
  function session(index) {
    cancelTransfer?.();
    hostIndex = index;
    updateHint();
    select(hosts, index);
    const data = sessions[index];
    find('#ports').hidden = remote.hidden = index !== 0;
    ops.hidden = index === 0;
    find('#via').textContent = data.via;
    find('#host-tip').textContent = data.tip;
    find('#request').textContent = data.question;
    find('.trace summary').textContent = index === 2 ? '查看中转参数' : '查看执行过程';
    find('#server-next').hidden = index === 2;
    find('.trace').open = false;
    find('#trace-output').textContent = data.command;
    find('#answer').innerHTML = data.answer;
    address.textContent = data.address;
    if (!index) selectPort(portIndex);
    ops.innerHTML = [ '', compare, relay ][index];
    if (index === 1) {
      const table = find('.version-table').cloneNode(true);
      table.classList.remove('version-table');
      ops.querySelector('.comparison').replaceWith(table);
    }
    if (index === 2) {
      ops.querySelector('.transfer-route').replaceWith(find('#transfer-preview .route').cloneNode(true));
      ops.querySelector('.route').classList.remove('transferring');
      cancelTransfer = enableTransfer(ops, find('#relay'), find('#relay-result'));
    }
  }
  hosts.forEach((button, index) => button.addEventListener('click', () => session(index)));
  session(0);
  // Below the full workspace, each task can be tried without leaving the example.
  const choices = all('.workflow-menu button');
  const demos = choices.map(button => document.getElementById(button.getAttribute('aria-controls')));
  function choose(index) {
    select(choices, index);
    demos.forEach((demo, i) => { demo.hidden = i !== index; });
    find('.mobile-instruction').textContent = choices[index].querySelector('.workflow-copy').textContent;
  }
  choices.forEach((button, index) => button.addEventListener('click', () => choose(index)));
  choose(0);
  enableTransfer(find('#transfer-preview'), find('#preview-transfer'), find('.transfer-result strong'));
  all('[data-task]').forEach(button => button.addEventListener('click', () => {
    if (button.dataset.task === 'git') {
      find('[data-repo="web"]').click();
      show(1, true);
      return;
    }
    session(button.dataset.task === 'relay' ? 2 : 1);
    show(0);
    const trace = find('.trace');
    trace.open = true;
    trace.querySelector('summary').focus({ preventScroll: true });
    const target = matchMedia('(max-width: 980px), (max-height: 620px)').matches ? trace : find('#features');
    target.scrollIntoView({ block: 'start' });
  }));

  // Each example conversation keeps a separate unsent draft in memory.
  const tasks = all('.tasks button');
  const local = find('#local');
  const textarea = find('#draft');
  const drafts = ['', ''];
  const questions = ['检查手机布局，尤其是 P95 延迟和吞吐量。', '把全球吞吐量按亚太、欧洲和北美拆开，列出每个节点。'];
  const responses = [
    '手机上把在线节点、延迟和可用性排在同一行。曲线会随宽度重新绘制，试试切换预览宽度。',
    '三个区域当前分别为 4.23、2.61 和 1.58 Gbps，合计 8.42 Gbps。向下滚动预览区，检查 12 个节点的读数。',
  ];
  let task = 0;
  function showTask(index) {
    task = index;
    select(tasks, index);
    if (local.getAttribute('src') !== pulse(index)) local.src = pulse(index);
    local.title = '本地项目预览 · ' + tasks[index].textContent;
    find('#project-request').textContent = questions[index];
    find('#project-answer').textContent = responses[index];
    textarea.value = drafts[index];
  }
  textarea.addEventListener('input', () => { drafts[task] = textarea.value; });
  tasks.forEach((button, index) => button.addEventListener('click', () => showTask(index)));
  const sizes = all('.devices button');
  sizes.forEach((button, index) => button.addEventListener('click', () => {
    select(sizes, index);
    find('#device').classList.toggle('narrow', index === 1);
  }));
  new ResizeObserver(() => {
    find('#width').textContent = local.clientWidth + ' px';
  }).observe(local);
})();
