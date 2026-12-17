(() => {
  'use strict';
  const { find, all, select } = siteUI;
  const { asTime, prepareSource } = siteMedia;
  const tour = find('#tour');
  const masthead = find('.masthead');

  const modes = all('.studio-modes button');
  const provider = find('#studio-provider');
  const model = find('#studio-model');
  const resolution = find('#studio-size');
  const duration = find('#studio-duration');
  const ratio = find('#studio-ratio');
  const connection = find('#studio-connection');
  const help = find('#studio-help');
  const guide = find('#studio-guide');
  const test = find('#studio-test');
  const generate = find('#studio-run');
  const reel = find('.reel');
  const sample = find('#sample');
  const play = find('#reel-play');
  const scrub = find('#reel-position');
  const full = find('#reel-full');
  const status = find('.reel-state');
  const clips = {
    text: { src: sample.dataset.textSrc, poster: sample.poster, title: '星环掠影', prompt: '镜头推向一颗带光环的行星。卫星掠过前景，金色的恒星渐渐隐入行星背后。' },
    image: { src: sample.dataset.imageSrc, poster: find('#studio-frame').src, title: '极光之湖', prompt: '沿湖面缓缓推进，极光掠过雪峰，远岸灯火在水中摇曳。' },
  };
  let mode = 'text';
  let connecting, pending, session = 0, finished = false;
  const checked = new Set();
  const prefs = new Map();
  const seconds = () => Number(duration.value);
  const selected = () => videoCatalog[provider.value].models.find(m => m.model === model.value);

  function fill(field, entries, preferred, label = value => value) {
    field.replaceChildren(...entries.map(item => new Option(label(item), item)));
    if (entries.includes(preferred)) field.value = preferred;
  }
  function modelName(id) {
    return id.replace(/^doubao-seedance-(\d)-(\d)(.*)-\d{6}$/, 'Seedance $1.$2$3')
      .replace(/^veo-3\.1(.*)-generate-preview$/, 'Veo 3.1$1')
      .replace(/^grok-imagine-video/, 'Imagine Video')
      .replace(/^gen4_turbo$/, 'Gen-4 Turbo')
      .replace(/^gen4\.5$/, 'Gen-4.5');
  }
  function setOptions() {
    const prefsKey = provider.value + mode;
    const options = prefs.get(prefsKey) || {};
    const available = videoCatalog[provider.value].models.filter(m => m.mode === 'both' || m.mode === mode);
    fill(model, available.map(m => m.model), options.model, modelName);
    find('#studio-count').textContent = ' · ' + available.length + ' 款';
    const current = selected();
    fill(resolution, Object.keys(current.sizes), options.resolution);
    const sizes = current.sizes[resolution.value];
    fill(duration, sizes.seconds, options.duration ?? 6, n => n + ' 秒');
    // The reference image is a 16:9 landscape. Keep its framing for every provider.
    const ratios = mode === 'image' ? ['16:9'] : current.ratios.filter(r => r !== 'adaptive');
    fill(ratio, ratios, options.ratio, r => mode === 'image' ? '随首帧' : r);
    ratio.disabled = ratios.length === 1;
    prefs.set(prefsKey, { model: model.value, resolution: resolution.value, duration: seconds(), ratio: ratio.value });
    const price = find('#studio-price');
    const rate = find('#studio-rate');
    if (sizes.rate != null) {
      const extra = mode === 'image' ? sizes.frame || 0 : 0;
      const total = sizes.rate * (sizes.perVideo ? 1 : seconds()) + extra;
      price.textContent = '≈ ' + Number(total.toFixed(4)) + ' 积分';
      rate.textContent = sizes.rate + (sizes.perVideo ? ' 积分 / 条' : ' 积分 / 秒 × ' + seconds() + ' 秒')
        + (extra ? ' + 首帧 ' + extra : '') + (sizes.tokens ? ' · 按 Token 结算' : ' · 示例价');
    } else {
      price.textContent = '以平台为准';
      rate.textContent = provider.value === 'apimart' ? '暂无该参数的示例报价' : '选择 APIMart 可体验按模型与参数估价';
    }
    resetPreview();
  }
  function showMode(index) {
    if (modes[index].getAttribute('aria-pressed') === 'true') return;
    mode = index ? 'image' : 'text';
    select(modes, index);
    find('#studio-frame').hidden = !index;
    find('#studio-text').textContent = clips[mode].prompt;
    setOptions();
  }
  function updateProvider() {
    clearTimeout(connecting);
    test.disabled = false;
    find('#studio-guide-name').textContent = videoCatalog[provider.value].name;
    connection.textContent = checked.has(provider.value) ? '模拟连接成功' : '已配置示例密钥';
    setOptions();
  }
  help.addEventListener('click', () => {
    guide.hidden = !guide.hidden;
    help.setAttribute('aria-expanded', String(!guide.hidden));
    help.textContent = guide.hidden ? '如何接入' : '收起步骤';
  });
  test.addEventListener('click', () => {
    test.disabled = true;
    connection.textContent = '模拟验证中…';
    connecting = setTimeout(() => {
      checked.add(provider.value);
      connection.textContent = '模拟连接成功';
      test.disabled = false;
    }, 650);
  });
  modes.forEach((button, i) => button.addEventListener('click', () => showMode(i)));
  provider.addEventListener('change', updateProvider);
  for (const field of [model, resolution, duration, ratio]) {
    field.addEventListener('change', () => {
      Object.assign(prefs.get(provider.value + mode), {
        model: model.value, resolution: resolution.value, duration: seconds(), ratio: ratio.value,
      });
      setOptions();
    });
  }

  function buttonIcon(button, icon, label) {
    button.querySelector('use').setAttribute('href', '#' + icon);
    button.setAttribute('aria-label', label);
    button.title = label;
  }
  function updateTime() {
    const elapsed = sample.duration ? sample.currentTime / sample.duration * seconds() : 0;
    scrub.value = elapsed;
    scrub.style.setProperty('--reel-progress', 100 * elapsed / seconds() + '%');
    find('#reel-time').textContent = asTime(elapsed) + ' / ' + asTime(seconds());
  }
  function setBusy(busy) {
    reel.classList.toggle('rendering', busy);
    generate.classList.toggle('busy', busy);
    generate.querySelector('span').textContent = busy ? '停止演示' : '确认生成样片';
    play.disabled = busy;
    scrub.disabled = busy;
  }
  function resetPreview() {
    session++;
    finished = false;
    clearTimeout(pending);
    setBusy(false);
    sample.pause();
    sample.removeAttribute('src');
    sample.poster = clips[mode].poster;
    sample.setAttribute('aria-label', clips[mode].title + '，原创无声样片');
    sample.load();
    const [w, h] = ratio.value.split(':').map(Number);
    reel.style.setProperty('--frame-ratio', w / h);
    scrub.max = seconds();
    status.textContent = '原创样片';
    updateTime();
    buttonIcon(play, 'play', '播放样片');
  }
  async function playClip(seek, autoplay = true) {
    const ticket = ++session;
    try {
      if (!sample.hasAttribute('src') || sample.error) {
        status.textContent = '正在载入样片…';
        const url = new URL(clips[mode].src, document.baseURI);
        const src = await prepareSource(url.href);
        if (session !== ticket) return;
        sample.src = src;
        sample.load();
      }
      // Both local reels last eight seconds. Retime the preview to match the requested shot.
      sample.playbackRate = 8 / seconds();
      if (seek != null) sample.currentTime = 8 * seek / seconds();
      status.textContent = finished ? '模拟完成 · ' + seconds() + ' 秒' : '原创样片';
      if (autoplay && !document.hidden && !tour.open) await sample.play();
    } catch (error) {
      if (ticket === session && error.name !== 'AbortError') {
        status.textContent = error.name === 'NotAllowedError' ? '点击播放样片' : '载入失败，点播放重试';
      }
    }
  }
  function toggle() {
    if (play.disabled) return;
    if (sample.paused) playClip(sample.ended ? 0 : null);
    else sample.pause();
  }
  play.addEventListener('click', toggle);
  sample.addEventListener('click', toggle);
  scrub.addEventListener('input', () => playClip(Number(scrub.value), !sample.paused));
  sample.addEventListener('timeupdate', updateTime);
  sample.addEventListener('loadedmetadata', updateTime);
  sample.addEventListener('playing', () => buttonIcon(play, 'pause', '暂停样片'));
  sample.addEventListener('pause', () => buttonIcon(play, 'play', '播放样片'));
  sample.addEventListener('ended', () => {
    status.textContent = finished ? '模拟完成 · 点击重播' : '样片播放完毕';
    buttonIcon(play, 'play', '重播样片');
    updateTime();
  });
  sample.addEventListener('error', () => {
    if (sample.hasAttribute('src')) status.textContent = '载入失败，点播放重试';
  });
  full.hidden = !document.fullscreenEnabled && !sample.webkitEnterFullscreen;
  full.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement === reel) await document.exitFullscreen();
      else if (document.fullscreenEnabled) await reel.requestFullscreen();
      else sample.webkitEnterFullscreen();
    } catch { status.textContent = '当前浏览器无法全屏'; }
  });
  document.addEventListener('fullscreenchange', () => {
    if (document.fullscreenElement === reel) buttonIcon(full, 'shrink', '退出样片全屏');
    else buttonIcon(full, 'fullscreen', '全屏查看样片');
  });
  generate.addEventListener('click', () => {
    const stop = play.disabled;
    resetPreview();
    if (stop) return;
    if (reel.getBoundingClientRect().bottom > innerHeight || reel.getBoundingClientRect().top < masthead.offsetHeight) {
      reel.scrollIntoView({ block: 'center' });
    }
    setBusy(true);
    const stages = ['排队中', '生成中', '正在下载'];
    function advance() {
      if (stages.length) {
        status.textContent = '模拟任务 · ' + stages.shift();
        pending = setTimeout(advance, stages.length === 1 ? 1150 : 480);
      } else {
        setBusy(false);
        finished = true;
        playClip(0);
      }
    }
    advance();
  });
  function pauseClip() {
    if (play.disabled) resetPreview();
    else {
      session++;
      sample.pause();
    }
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) pauseClip(); });
  new MutationObserver(() => { if (tour.open) pauseClip(); }).observe(tour, { attributes: true, attributeFilter: ['open'] });
  new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting && !document.fullscreenElement) pauseClip();
  }).observe(find('#video'));

  fill(provider, Object.keys(videoCatalog), 'apimart', id => videoCatalog[id].name);
  find('#studio-text').textContent = clips.text.prompt;
  updateProvider();
})();
