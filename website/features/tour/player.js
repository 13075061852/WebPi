const productTour = (() => {
  'use strict';

  const { find, all, select } = siteUI;
  const { asTime, prepareSource } = siteMedia;

  const tour = find('#tour');
  const video = find('#recording');
  const download = find('.viewer-head a');
  const chapters = all('#chapters button');
  const progress = find('#progress');
  const statusLine = find('#media-status');
  const cues = [
    [0, 0, '让 AI 核对远端看板的 P95 延迟单位'],
    [1.64, 0, '展开执行过程，查看 SSH 命令和原始返回值'],
    [6.4, 0, '点开监听端口 9090，查看区域流量和节点明细'],
    [11.2, 0, '切回 3000，核对 0.086 秒对应的 86 毫秒'],
    [13.82, 1, '三个仓库，分别有改动待提交、待推送和待更新'],
    [17.27, 2, '打开待提交的文件，逐行检查秒到毫秒的换算'],
    [20.8, 2, '取消勾选 README，保留默认未选的 .env.local'],
    [23.19, 2, '核对测试用例，只选中代码和测试两个文件'],
    [26.59, 2, '填写提交说明，本次演示停在推送前'],
    [30.85, 3, '切到本地项目，打开 index.html 预览看板'],
    [34.03, 3, '切换到 390 像素宽的手机视图，检查数字和折线图'],
    [39.29, 3, '回到普通预览，确认两种布局中的单位一致'],
  ];
  const times = chapters.map((_, index) => cues.find(cue => cue[1] === index)[0]);
  let previousCue;
  const wideMovie = video.src;
  const phoneMovie = new URL(video.dataset.mobileSrc, document.baseURI).href;
  const widePoster = video.poster;
  let playerSession = 0;

  function statusText(message) {
    statusLine.textContent = message;
    statusLine.hidden = !message;
  }
  function control(id, symbol, title) {
    const button = find(id);
    button.querySelector('use').setAttribute('href', '#' + symbol);
    button.setAttribute('aria-label', title);
    button.title = title;
  }
  function updatePosition() {
    const t = video.currentTime;
    const duration = video.duration || 41.8;
    progress.max = duration;
    progress.value = t;
    progress.style.setProperty('--played', 100 * t / duration + '%');
    find('#time').textContent = asTime(video.ended ? Math.round(duration) : t) + ' / ' + asTime(Math.round(duration));
    const cue = cues.findLast(row => row[0] <= t);
    if (cue && previousCue !== cue) {
      previousCue = cue;
      select(chapters, cue[1]);
      find('#narration').textContent = cue[2];
    }
  }

  function startMovie() {
    if (video.error) video.load();
    video.play().catch(error => {
      if (tour.open && error.name !== 'AbortError') {
        statusText(error.name === 'NotAllowedError' ? '点播放按钮继续观看。' : '无法播放，请下载视频或重试。');
      }
    });
  }
  function openViewer(index) {
    // Keep the selected cut while watching, even when the device rotates.
    const portrait = matchMedia('(max-width: 600px) and (min-height: 570px) and (orientation: portrait)').matches;
    tour.classList.toggle('portrait', portrait);
    video.poster = portrait ? video.dataset.mobilePoster : widePoster;
    download.href = portrait ? phoneMovie : wideMovie;
    tour.showModal();
    tour.scrollTop = 0;
    statusText('正在载入实录…');
    playChapter(index);
  }

  async function playChapter(index) {
    // An early chapter click supersedes the initial seek while the file buffers.
    const session = ++playerSession;
    select(chapters, index);
    find('#narration').textContent = cues.find(cue => cue[1] === index)[2];
    previousCue = null;
    try {
      const source = await prepareSource(download.href);
      if (session !== playerSession || !tour.open) return;
      if (video.src !== source) video.src = source;
      else if (video.error) video.load();
      video.currentTime = times[index];
      updatePosition();
      startMovie();
    } catch {
      if (session !== playerSession) return;
      statusText('实录载入失败，请检查连接后重试。');
    }
  }
  function togglePlayback() {
    if (video.paused) startMovie();
    else video.pause();
  }
  video.controls = false;
  find('#controls').hidden = false;
  video.volume = .55;
  video.addEventListener('play', () => control('#playback', 'pause', '暂停'));
  video.addEventListener('playing', () => statusText(''));
  video.addEventListener('pause', () => control('#playback', 'play', '继续播放'));
  video.addEventListener('ended', () => control('#playback', 'play', '重新播放'));
  video.addEventListener('error', () => statusText('实录无法播放，请下载视频查看。'));
  video.addEventListener('timeupdate', updatePosition);
  video.addEventListener('loadedmetadata', updatePosition);
  video.addEventListener('click', togglePlayback);
  find('#watch').addEventListener('click', () => openViewer(0));
  find('#playback').addEventListener('click', togglePlayback);
  progress.addEventListener('input', () => {
    video.currentTime = Number(progress.value);
    updatePosition();
  });
  find('#sound').addEventListener('click', () => {
    video.muted = !video.muted;
    control('#sound', video.muted ? 'silent' : 'volume', video.muted ? '开启声音' : '静音');
  });
  find('#speed').addEventListener('click', event => {
    const rates = [1, 1.25, 1.5, 2, .75];
    video.defaultPlaybackRate = video.playbackRate = rates[(rates.indexOf(video.playbackRate) + 1) % rates.length];
    event.currentTarget.textContent = video.playbackRate + '×';
  });
  chapters.forEach((button, index) => button.addEventListener('click', () => playChapter(index)));
  const film = find('.film');
  find('#expand').hidden = !document.fullscreenEnabled && !video.webkitEnterFullscreen;
  find('#expand').addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (document.fullscreenEnabled) await film.requestFullscreen();
      else video.webkitEnterFullscreen();
    } catch {
      statusText('当前浏览器无法全屏播放。');
    }
  });
  document.addEventListener('fullscreenchange', () => {
    const full = document.fullscreenElement === film;
    control('#expand', full ? 'shrink' : 'fullscreen', full ? '退出全屏' : '全屏');
  });
  find('#dismiss').addEventListener('click', () => tour.close());
  tour.addEventListener('click', event => {
    if (event.target === tour) tour.close();
  });
  tour.addEventListener('close', () => {
    if (tour.open) return;
    playerSession++;
    video.pause();
    if (document.fullscreenElement === film) document.exitFullscreen();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) video.pause();
  });
  tour.addEventListener('keydown', event => {
    if (event.target === progress) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      video.currentTime = Math.max(0, Math.min(video.duration || 41.8,
        video.currentTime + (event.key === 'ArrowLeft' ? -5 : 5)));
    } else if (event.key === ' ' && (event.target === find('#dismiss') || event.target === tour)) {
      event.preventDefault();
      togglePlayback();
    }
  });

  return { open: openViewer };
})();
