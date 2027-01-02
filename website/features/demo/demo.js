(() => {
  'use strict';
  const { find, all, select } = siteUI;
  const tabs = all('.scenes button');
  const projects = all('.folders button');
  const scenes = tabs.map(tab => document.getElementById(tab.getAttribute('aria-controls')));
  const note = find('.scene-note');
  const notes = {
    'web-scene': note.textContent,
    'team-scene': '主助手可以把独立任务分给多个助手，按文件分工，最后统一执行命令、验证改动。',
    'office-scene': '在对话里整理数据、生成 Excel 和 PowerPoint，直接预览文件。内置工具也能处理 Word 和 PDF。',
    'desktop-scene': '星环能用鼠标和键盘操作 Windows 应用。按 Esc 可以中断桌面操作。这里的示例不会访问你的电脑。',
    'voice-scene': '配置语音识别和语音输出后，边工作边与星环交谈。此处用文字演示，不启用麦克风。',
    'media-scene': '你也可以处理已有视频。在本机安装字幕依赖后，转录对白、导出 SRT 字幕，或把字幕压进 MP4。',
  };
  const clip = find('.clip');
  const tour = find('#tour');
  const play = find('.play-clip');
  const clipError = find('.movie-example p');
  play.addEventListener('click', async () => {
    if (!clipError.hidden) clip.load();
    clipError.hidden = true;
    try {
      await clip.play();
      play.hidden = true;
      clip.controls = true;
      clip.focus({ preventScroll: true });
    } catch (error) {
      if (error.name !== 'AbortError') clipError.hidden = false;
    }
  });
  clip.addEventListener('error', () => {
    clipError.hidden = false;
    play.hidden = false;
    clip.controls = false;
  });
  new MutationObserver(() => { if (tour.open) clip.pause(); }).observe(tour, { attributeFilter: ['open'] });
  document.addEventListener('visibilitychange', () => { if (document.hidden) clip.pause(); });
  new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting && !document.fullscreenElement) clip.pause();
  }).observe(clip);

  function showScene(index) {
    // A first-screen click should reveal the selected result, including on short displays.
    const demo = find('#demo');
    const top = demo.getBoundingClientRect().top;
    if (top < find('.masthead').offsetHeight || (top > 110 && find('.shell').getBoundingClientRect().bottom > innerHeight)) {
      demo.scrollIntoView({ block: 'start' });
    }
    if (!scenes[index].hidden) return;
    clip.pause();
    select(tabs, index);
    select(projects, index);
    scenes.forEach((scene, i) => { scene.hidden = i !== index; });
    note.textContent = notes[scenes[index].id];
    find('#scene-message').textContent = '';
  }
  for (const group of [tabs, projects]) {
    group.forEach((button, index) => {
      button.addEventListener('click', () => showScene(index));
      button.addEventListener('keydown', event => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
        if (!step) return;
        event.preventDefault();
        const next = (index + step + group.length) % group.length;
        group[next].focus({ preventScroll: true });
        showScene(next);
      });
    });
  }

  function options(selector, change) {
    const buttons = all(selector + ' .switch button');
    buttons.forEach((button, index) => button.addEventListener('click', () => {
      select(buttons, index);
      change(index);
    }));
    change(0);
  }

  options('#web-scene', index => find('.web-preview').classList.toggle('phone', index === 1));
  const route = find('#route-toggle');
  const detail = find('#route-detail');
  route.addEventListener('click', () => {
    detail.hidden = !detail.hidden;
    route.setAttribute('aria-expanded', String(!detail.hidden));
    route.firstChild.textContent = detail.hidden ? '探索路线 ' : '收起路线 ';
  });
  options('#team-scene', index => all('.source').forEach((el, i) => { el.hidden = i !== index; }));

  // Same assumptions as the starter prompt in the desktop client. All values are illustrative.
  const stores = [[32, 4.8, 220], [26, 3.5, 180], [20, 2.6, 145]];
  options('#office-scene', index => {
    const profit = stores.map(([opening, fixed, orders]) =>
      orders * (index ? .8 : 1) * (22 - 8) * 360 / 10000 - opening - 12 * fixed);
    const max = Math.max(...profit);
    all('.slide div').forEach((row, i) => {
      const value = profit[i];
      const bar = row.querySelector('i');
      // Fixed axis from −1.5 to 23.5 万元, with zero 6% from the left.
      bar.style.width = Math.abs(value) * 4 + '%';
      bar.classList.toggle('leader', value === max);
      bar.classList.toggle('negative', value < 0);
      row.querySelector('b').textContent = value.toFixed(index ? 3 : 2);
      if (value === max) find('.slide strong').textContent = row.firstChild.textContent + '首年结余最高';
    });
  });

  const replay = find('.replay');
  replay.addEventListener('click', () => {
    const steps = all('.receipts div, .calculator, .calculator strong');
    steps.forEach((el, i) => {
      el.getAnimations().forEach(effect => effect.cancel());
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        el.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }],
          { delay: i * 540, duration: 300, fill: 'backwards' });
      }
    });
    replay.textContent = '重新核对 · 差额 144 元 ↻';
  });

  const captions = all('.captions span');
  const voice = [
    captions.map(el => el.textContent),
    ['再加一页，说说订单少两成会怎样。', '已把要求补充到当前任务，会列出三个铺位的新排名。'],
    ['停止当前任务。', '已停止制作选址报告。'],
  ];
  const wave = find('.wave');
  for (let i = 0; i < 66; i++) {
    const bar = document.createElement('i');
    bar.style.height = 6 + 87 * Math.sin(i / 65 * Math.PI) ** 2 * (.6 + .4 * Math.sin(i * .64)) + '%';
    bar.style.animationDelay = -i * .067 + 's';
    wave.append(bar);
  }
  options('#voice-scene', index => {
    captions.forEach((el, i) => { el.textContent = voice[index][i]; });
    find('#scene-message').textContent = '';
  });

  for (const link of all('[data-lab]')) {
    link.addEventListener('click', () => find('.lab-switch [aria-controls="' + link.dataset.lab + '"]').click());
  }

  for (const brand of all('.integrations [data-brand]')) {
    brand.addEventListener('click', () => find('#models [data-service="' + brand.dataset.brand + '"]').click());
  }
  find('#media-scene a').addEventListener('click', () => all('.studio-modes button')[1].click());
})();
