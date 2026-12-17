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
  const animateSky = createSky(canvas);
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
    animateSky(showSky);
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
  for (const button of strip.children) resize.observe(button);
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

  // Project inclined orbits in front of the star field, clipped at the planet's limb.
  function createSky(canvas) {
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return () => {};
    const tau = 2 * Math.PI;
    const { cos, sin, min } = Math;
    let width, height, scene, stars, tracks, fields, frame;
    let playing = false;
    let elapsed = 0;
    let last = 0;
    let pointerX = 0, pointerY = 0;
    let xShift = 0, yShift = 0;
    const tints = ['#66ccff', '#a293ff', '#b5e8ff'];

    // A fixed seed keeps the stars in their relative positions while resizing.
    function makeStars() {
      let seed = 13;
      function random() {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        return seed / 4294967296;
      }
      return Array.from({ length: min(320, Math.round(width * height / 3100)) }, () => ({
        x: random() * width, y: random() * height,
        depth: random(), phase: random() * tau, size: .45 + random() ** 3 * 1.05,
      }));
    }

    function light(x, y, radius, color, alpha) {
      const fill = ctx.createRadialGradient(x, y, 0, x, y, radius);
      fill.addColorStop(0, '#ffffff');
      fill.addColorStop(.09, color + 'ef');
      fill.addColorStop(.32, color + '64');
      fill.addColorStop(1, color + '00');
      ctx.globalAlpha = alpha;
      ctx.fillStyle = fill;
      ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    }

    // Match the CSS cover width of the original horizon artwork.
    function horizon(x) {
      const u = (x / width - .5) / fields;
      return height * 1.6 * (.564 + .788 * u * u + .37 * u ** 4);
    }
    function orbitPoint(track, angle) {
      const z = sin(angle);
      const plane = cos(angle);
      const scale = 1 / (1 - .15 * z);
      return [
        width * (.5 + track.radius * plane * scale),
        height * (track.center + (track.depth * z + track.tilt * plane) * scale)
      ];
    }
    function resize() {
      width = canvas.clientWidth;
      scene = canvas.clientHeight;
      height = canvas.parentElement.clientHeight;
      if (!width || !height) return;
      const ratio = min(1.75, devicePixelRatio || 1, 2560 / width);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(scene * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      const slim = width < 700;
      fields = parseFloat(getComputedStyle(canvas.parentElement).getPropertyValue('--sky-size')) / 100;
      stars = makeStars();
      tracks = [
        { radius: slim ? .56 : .425, center: .64, depth: .32, tilt: -.245, speed: .32, start: -.65 },
        { radius: slim ? .65 : .465, center: .69, depth: .24, tilt: .235, speed: -.25, start: 3.94 },
      ];
      tracks.forEach((track, index) => {
        const path = new Path2D();
        for (let i = 0; i <= 240; i++) {
          const [x,y] = orbitPoint(track, i * tau / 240);
          path.lineTo(x,y);
        }
        track.path = path;
        const line = ctx.createLinearGradient(0, 0, width, 0);
        line.addColorStop(0, tints[index] + '45');
        line.addColorStop(.16, tints[index] + '98');
        line.addColorStop(.46, tints[index] + '26');
        line.addColorStop(.74, tints[index] + '87');
        line.addColorStop(1, tints[index] + '4f');
        track.line = line;
      });
      const sky = new Path2D();
      sky.moveTo(0, 0);
      sky.lineTo(width, 0);
      for (let i = 100; i >= 0; i--) {
        const x = width * i / 100;
        sky.lineTo(x, horizon(x) + 2);
      }
      sky.closePath();
      // Resizing resets the canvas and its clipping path.
      ctx.clip(sky);
      draw();
    }

    function trail(track, angle, index, size) {
      const [x,y] = orbitPoint(track, angle);
      const dir = Math.sign(track.speed);
      const length = size * .32;
      const color = tints[index];
      const [tx,ty] = orbitPoint(track, angle - dir * length);
      const streak = ctx.createLinearGradient(tx, ty, x, y);
      streak.addColorStop(0, color + '00');
      streak.addColorStop(.7, color + '85');
      streak.addColorStop(1, '#f3fcff');
      ctx.beginPath();
      for (let i = 0; i <= 22; i++) {
        const [px,py] = orbitPoint(track, angle - dir * length * (1 - i/22));
        ctx.lineTo(px,py);
      }
      ctx.globalAlpha = size;
      ctx.strokeStyle = streak;
      ctx.lineWidth = 1.5 * size;
      ctx.stroke();
      light(x,y,19 * size,color,.76);
      light(x,y,7 * size,'#ddf3ff',1);
      ctx.beginPath();
      ctx.arc(x,y,2.2 * size,0,tau);
      ctx.fillStyle = '#fff';
      ctx.fill();
    }

    function draw() {
      if (!width || !height) return;
      ctx.clearRect(0, 0, width, scene);
      ctx.globalCompositeOperation = 'lighter';
      xShift += (pointerX - xShift) * .1;
      yShift += (pointerY - yShift) * .1;
      for (const star of stars) {
        const pulse = .5 + .5 * sin(elapsed * (1.1 + star.depth) + star.phase);
        const size = star.size;
        const x = star.x + star.depth * (xShift + 4 * sin(elapsed * .36 + star.phase));
        const y = star.y + star.depth * (yShift + 6 * cos(elapsed * .43 + star.phase));
        ctx.globalAlpha = (.22 + pulse * .65) * (.4 + star.depth * .6);
        ctx.fillStyle = tints[star.depth > .5 ? 2 : 1];
        ctx.fillRect(x, y, size, size);
        if (size > 1.25 && pulse > .63) light(x,y,6,'#729fff',.85 * (pulse - .63));
      }
      tracks.forEach((track, index) => {
        ctx.strokeStyle = track.line;
        ctx.lineWidth = .85;
        ctx.globalAlpha = .82;
        ctx.stroke(track.path);
        for (let j = 0; j < 4; j++) {
          trail(track, track.start + track.speed * elapsed + j * tau / 4, index, j % 2 ? .65 : 1);
        }
      });
      // Dim the orbital plane behind the headline to maintain type contrast.
      ctx.globalCompositeOperation = 'destination-out';
      ctx.globalAlpha = 1;
      const mask = ctx.createRadialGradient(width / 2, 0, 0, width / 2, 0, width * .5);
      const gap = width < 700 ? .64 : .38;
      mask.addColorStop(0, '#000');
      mask.addColorStop(gap, '#000000ec');
      mask.addColorStop(1, '#00000000');
      ctx.save();
      ctx.translate(0,height * .5);
      ctx.scale(1, height / width * .99);
      ctx.fillStyle = mask;
      ctx.fillRect(0,-width,width,2 * width);
      ctx.restore();
      ctx.globalCompositeOperation = 'lighter';
      const sx = width * (.5 + .43 * sin(elapsed * .39 - .85));
      const sy = horizon(sx);
      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(Math.atan((horizon(sx+2)-horizon(sx-2))/4));
      ctx.scale(1,.16);
      light(0,0, min(width * .16,155), '#89e6ff', .7);
      ctx.restore();
      light(sx,sy,32,'#6ccaff',.85);
    }
    function tick(now) {
      if (!playing) return;
      if (now - last >= 31) {
        elapsed += last ? min(64, now - last) * .001 : 0;
        last = now;
        draw();
      }
      frame = requestAnimationFrame(tick);
    }
    const intro = canvas.parentElement;
    intro.addEventListener('pointermove', event => {
      if (!playing || event.pointerType !== 'mouse') return;
      pointerX = (event.clientX / width - .5) * 29;
      pointerY = (event.pageY / height - .5) * 19;
    }, { passive: true });
    intro.addEventListener('pointerleave', () => { pointerX = pointerY = 0; });
    new ResizeObserver(resize).observe(canvas);
    return enabled => {
      if (enabled === playing) return;
      playing = enabled;
      if (enabled) {
        last = 0;
        frame = requestAnimationFrame(tick);
      } else cancelAnimationFrame(frame);
    };
  }
})();
