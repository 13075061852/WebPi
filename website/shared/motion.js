(() => {
  'use strict';
  const { find, all } = siteUI;
  const tour = find('#tour');

  const root = document.documentElement;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const canvas = find('#orbits');
  const intro = find('.intro');
  const modelStage = find('.model-stage');
  const cards = all('.workflow-menu, .workflow-demo, .model-intro, .provider-groups, .account-demo, .studio-panel, .steps, .examples, .faq > div, .download');
  const frames = all('.lab iframe');
  const visible = new Set();
  const running = () => !reducedMotion.matches && !document.hidden && !tour.open;
  function notifyFrame(frame) {
    // Embedded examples have a sandboxed origin, so only send this boolean.
    frame.contentWindow?.postMessage({ type: 'pi-halo-motion', enabled: running() }, '*');
  }
  function sync() {
    root.classList.toggle('motion-on', !reducedMotion.matches);
    const showSky = running() && visible.has(canvas);
    intro.classList.toggle('sky-visible', showSky);
    modelStage.classList.toggle('in-view', running() && visible.has(modelStage));
    for (const frame of frames) notifyFrame(frame);
  }
  for (const frame of frames) frame.addEventListener('load', () => notifyFrame(frame));
  reducedMotion.addEventListener('change', sync);
  document.addEventListener('visibilitychange', sync);
  new MutationObserver(sync).observe(tour, { attributes: true, attributeFilter: ['open'] });

  // Never hide content while waiting for scroll, or replay entrance motion on return.
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (target === canvas || target === modelStage) {
        if (isIntersecting) visible.add(target);
        else visible.delete(target);
      } else if (isIntersecting) {
        observer.unobserve(target);
        if (running()) {
          target.classList.add('arrive');
          setTimeout(() => target.classList.remove('arrive'), 880);
        }
      }
    }
    sync();
  });
  sync();
  for (const target of [canvas, modelStage, ...cards]) observer.observe(target);

  // Keep a single selection light aligned with variable-width labels.
  const strip = find('.lab-switch');
  function align() {
    const button = strip.querySelector('[aria-pressed="true"]');
    strip.style.setProperty('--offset', button.offsetLeft + 'px');
    strip.style.setProperty('--span', button.offsetWidth + 'px');
  }
  const resize = new ResizeObserver(align);
  // Breakpoints can change just the padding, leaving the text's content box untouched.
  for (const element of [strip, ...strip.children]) resize.observe(element, { box: 'border-box' });
  new MutationObserver(align).observe(strip, { subtree: true, attributes: true, attributeFilter: ['aria-pressed'] });
  align();
  strip.classList.add('ready');
  if (running() && scrollY < 30) {
    intro.classList.add('enter');
    setTimeout(() => intro.classList.remove('enter'), 1100);
  }
  for (const target of [find('#answer'), find('#preview-message'), find('#project-answer'), find('#example')]) {
    new MutationObserver(() => {
      if (running() && target.offsetWidth) target.animate(
        [{ opacity: .38, transform: 'translateY(6px)' }, { opacity: 1, transform: 'translateY(0)' }],
        { duration: 280, easing: 'ease-out' }
      );
    }).observe(target, { childList: true });
  }

  // Render a tilted dust ring once per size. Keep the center clear for the headline.
  function drawHalo() {
    const ctx = canvas.getContext('2d');
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!ctx || !width || !height) return;
    const pixelRatio = Math.min(devicePixelRatio, 2, 3200 / width);
    canvas.width = Math.round(pixelRatio * width);
    canvas.height = Math.round(pixelRatio * height);
    ctx.scale(pixelRatio, pixelRatio);
    ctx.globalCompositeOperation = 'lighter';
    const compact = width < 801;
    const scale = compact ? 1.18 : 1;
    let seed = 119;
    function random() {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    }
    function glow(x, y, size, tint, opacity) {
      const light = ctx.createRadialGradient(x, y, 0, x, y, size);
      light.addColorStop(0, '#fff');
      light.addColorStop(.12, tint);
      light.addColorStop(1, tint + '00');
      ctx.fillStyle = light;
      ctx.globalAlpha = opacity;
      ctx.fillRect(x - size, y - size, 2 * size, 2 * size);
    }
    for (let i = 0; i < width / 3; i++) {
      const x = random() * width;
      const y = random() * height;
      const r = .4 + random() ** 3;
      ctx.globalAlpha = random() * .5;
      ctx.fillStyle = '#cad8ff';
      ctx.fillRect(x, y, r, r);
      if (r > 1.3) glow(x, y, 6, '#88abff', .36);
    }
    function point(a, spread) {
      const x = Math.cos(a) * (.456 + spread * .11);
      const y = .54 - x * .42 + Math.sin(a) * (.225 + spread * .09);
      return [width * (.5 + x * scale), height * (y + (compact ? .1 : 0))];
    }
    const stroke = ctx.createLinearGradient(0, 0, width, 0);
    stroke.addColorStop(0, '#4796ff');
    stroke.addColorStop(.2, '#739bff');
    stroke.addColorStop(.8, '#9b87ff');
    stroke.addColorStop(1, '#7f72ff');
    ctx.strokeStyle = stroke;
    for (let i = 0; i < 52; i++) {
      const spread = i === 0 ? 0 : (random() - .5) ** 3 * 7;
      ctx.beginPath();
      for (let j = 0; j <= 360; j++) ctx.lineTo(...point(j * Math.PI / 180, spread));
      ctx.globalAlpha = i === 0 ? .82 : i < 5 ? .3 : .04;
      ctx.lineWidth = i === 0 ? 1.15 : .48;
      ctx.stroke();
    }
    for (let i = 0; i < Math.min(12500, width * 9); i++) {
      const a = random() * Math.PI * 2;
      const [x, y] = point(a, (random() - .5) ** 3 * 6);
      const r = .4 + random() ** 5 * .95;
      ctx.fillStyle = x < width / 2 ? '#81aeff' : '#ae99ff';
      ctx.globalAlpha = random() * .58;
      ctx.fillRect(x, y + (random() - .5) * 5, r, r);
    }
    for (const a of [3.63, 2.88, 2.46, .63, .18, -.39]) {
      const [x, y] = point(a, 0);
      const tint = x < width / 2 ? '#538eff' : '#8b64ff';
      const bright = a === 2.88 || a === .63;
      glow(x, y, bright ? 75 : 25, tint, bright ? .18 : .12);
      glow(x, y, bright ? 18 : 10, tint, .8);
      glow(x, y, bright ? 7 : 4, '#dbe6ff', 1);
    }
    ctx.globalCompositeOperation = 'destination-out';
    const fade = ctx.createLinearGradient(0, 0, width, 0);
    fade.addColorStop(0, compact ? '#0009' : '#0000');
    fade.addColorStop(compact ? .17 : .32, '#000000fa');
    fade.addColorStop(compact ? .83 : .68, '#000000fa');
    fade.addColorStop(1, compact ? '#0009' : '#0000');
    ctx.globalAlpha = 1;
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, width, height);
  }
  new ResizeObserver(drawHalo).observe(canvas);
})();
