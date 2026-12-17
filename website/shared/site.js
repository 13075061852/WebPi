(() => {
  'use strict';
  const { find, all, select } = siteUI;

  const menu = find('.menu');
  const nav = find('#navigation');
  const masthead = find('.masthead');
  const sections = all('#navigation a[href^="#"]').map(link => ({
    link,
    section: document.getElementById(link.hash.slice(1)),
  }));
  let scheduled = false;
  let selectedLink;
  function updateNavigation() {
    scheduled = false;
    const boundary = Math.max(86, Math.min(140, innerHeight * .32));
    const current = sections.findLast(item => item.section.getBoundingClientRect().top <= boundary);
    masthead.classList.toggle('pinned', scrollY > 12);
    if (current?.link === selectedLink) return;
    selectedLink?.removeAttribute('aria-current');
    selectedLink = current?.link;
    selectedLink?.setAttribute('aria-current', 'location');
  }
  function scheduleNavigation() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(updateNavigation);
  }
  let lastScroll = -Infinity;
  addEventListener('scroll', () => {
    lastScroll = performance.now();
    scheduleNavigation();
  }, { passive: true });
  addEventListener('resize', scheduleNavigation);
  new ResizeObserver(scheduleNavigation).observe(document.body);
  updateNavigation();

  function setMenu(open) {
    menu.setAttribute('aria-expanded', String(open));
    menu.setAttribute('aria-label', open ? '关闭导航' : '打开导航');
    nav.classList.toggle('open', open);
  }

  menu.addEventListener('click', event => {
    const open = !nav.classList.contains('open');
    setMenu(open);
    if (open && event.detail === 0) nav.querySelector('a').focus({ preventScroll: true });
  });
  document.addEventListener('click', event => {
    // Chromium may finish an earlier smooth scroll after the URL has already changed.
    const link = event.target.closest('a[href^="#"]');
    if (link && performance.now() - lastScroll < 120) {
      requestAnimationFrame(() => {
        if (location.hash === link.hash) document.getElementById(link.hash.slice(1))?.scrollIntoView({ behavior: 'instant' });
      });
    }
    if (!menu.contains(event.target)) setMenu(false);
  });
  document.addEventListener('focusin', event => {
    if (!menu.contains(event.target) && !nav.contains(event.target)) setMenu(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && nav.classList.contains('open')) {
      setMenu(false);
      menu.focus();
    }
  });
  matchMedia('(max-width: 800px)').addEventListener('change', () => setMenu(false));

  const example = find('#example');
  const prompts = all('.prompts button');
  const examples = [
    example.textContent,
    '请先列出已添加的服务器，等我指定预发和生产两台主机。只读比对前端、接口服务和运行时版本，列出差异与证据。不要输出凭据、修改配置或重启服务。',
    '打开当前项目的首页，分别检查桌面和手机布局。记录窄屏下的文字截断、横向滚动和按钮遮挡，给出复现步骤。先不修改代码。',
  ];
  const feedback = find('#copy-message');
  let reset;
  prompts.forEach((button, index) => {
    button.addEventListener('click', () => {
      select(prompts, index);
      example.textContent = examples[index];
      feedback.textContent = '';
    });
  });
  find('#copy-btn').addEventListener('click', async () => {
    clearTimeout(reset);
    try {
      await navigator.clipboard.writeText(example.textContent);
      feedback.textContent = '已复制到剪贴板';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(example);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      feedback.textContent = '已选中，请手动复制';
    }
    reset = setTimeout(() => { feedback.textContent = ''; }, 4000);
  });

  // Keep the verified static download if the public API is unavailable or changes format.
  async function refreshRelease() {
    if (location.protocol !== 'https:') return;
    const repo = '13075061852/WebPi';
    const response = await fetch('https://api.github.com/repos/' + repo + '/releases/latest', {
      signal: AbortSignal.timeout(4500),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    if (!response.ok) return;
    const release = await response.json();
    const tag = release.tag_name;
    if (release.draft || release.prerelease || !/^v\d+\.\d+\.\d+$/.test(tag)) return;
    const name = 'Pi-Halo-Setup-' + tag.slice(1) + '.exe';
    const url = 'https://github.com/' + repo + '/releases/download/' + tag + '/' + name;
    const asset = release.assets.find(item =>
      item.state === 'uploaded' && item.name === name && item.browser_download_url === url);
    if (!asset || !Number.isSafeInteger(asset.size) || asset.size <= 0) return;
    all('[data-download]').forEach(link => { link.href = url; });
    all('[data-version]').forEach(span => { span.textContent = tag; });
    find('#size').textContent = Math.round(asset.size / 1048576) + ' MiB';
  }
  refreshRelease().catch(() => {});
})();
