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
    '用模拟数据做 Excel 测算表和 6 页选址 PPT。开店投入、月固定成本（均为万元）、日均订单分别为地铁口 32/4.8/220，写字楼 26/3.5/180，社区店 20/2.6/145。每月营业 30 天，客单价 22 元，每单变动成本 8 元。比较扣除投入后的首年结余，再测算订单减少 20% 时的排名。核对两份文件的数字。',
    '新建一个演示目录，准备两份模拟采购单。订单 0831 实收 20 袋咖啡豆，结算单写了 23 袋，单价都是 48 元。用鼠标和键盘把两个记事本窗口并排打开，用计算器复算差额，对账结果另存为新文件。只操作演示文件，不付款、不外发。',
  ];
  const feedback = find('#copy-message');
  prompts.forEach((button, index) => {
    button.addEventListener('click', () => {
      select(prompts, index);
      example.textContent = examples[index];
      feedback.textContent = '';
    });
  });
  function enableCopy(button, message, getText) {
    let reset;
    button.addEventListener('click', async () => {
      clearTimeout(reset);
      const prompt = getText();
      try {
        await navigator.clipboard.writeText(prompt);
        message.textContent = '已复制到剪贴板';
      } catch {
        // Select the full prompt, including any example data omitted from the chat bubble.
        const manual = document.createElement('textarea');
        manual.readOnly = true;
        manual.setAttribute('aria-label', '复制受限，请手动复制指令');
        manual.value = prompt;
        message.replaceChildren('请手动复制', manual);
        manual.select();
        return;
      }
      reset = setTimeout(() => { message.textContent = ''; }, 4000);
    });
  }
  enableCopy(find('#copy-btn'), feedback, () => example.textContent);
  enableCopy(find('#copy-scene'), find('#scene-message'), () => {
    const panel = find('.scene:not([hidden])');
    if (panel.id === 'office-scene') return examples[3];
    if (panel.id === 'desktop-scene') return examples[4];
    if (panel.id === 'voice-scene') return find('.captions span').textContent;
    return panel.querySelector('.scene-chat > p').textContent;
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
