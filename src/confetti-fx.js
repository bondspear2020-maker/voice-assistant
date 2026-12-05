'use strict';
// Украшение чата: медленно падающее конфетти и мерцающие блёстки — зелёные и синие.
// Рисуется на <canvas id="confetti"> поверх погодного фона, но под сообщениями; клики проходят насквозь.
//   ConfettiFx.start(canvas)
//   ConfettiFx.set(on)   — включить/выключить
// В фоне (окно скрыто) не рисует; при «уменьшении движения» в Windows показывает неподвижную картинку.
(function () {
  const TAU = Math.PI * 2;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const reduced = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // зелёные и синие оттенки (изумрудный, мятный, салатовый, лазурный, синий, бирюзовый)
  const COLORS = ['#22c55e', '#4ade80', '#10b981', '#86efac', '#3b82f6', '#60a5fa', '#1d4ed8', '#38bdf8', '#2dd4bf'];
  const GLINT = ['134,239,172', '74,222,128', '96,165,250', '56,189,248', '147,197,253', '45,212,191'];

  let cv = null, ctx = null, W = 0, H = 0, DPR = 1;
  let on = true;
  let bits = [], stars = [];
  let raf = 0, lastTs = 0, time = 0;

  // кусочек конфетти: прямоугольник, ленточка или кружок; кувыркается и покачивается при падении
  function newBit(anywhere) {
    return {
      x: rnd(0, W), y: anywhere ? rnd(-20, H) : rnd(-60, -10),
      w: rnd(7, 12), h: rnd(4, 7), shape: pick(['rect', 'rect', 'ribbon', 'dot']),
      color: pick(COLORS), alpha: rnd(0.6, 0.9),
      vy: rnd(14, 30), sway: rnd(8, 22), swaySp: rnd(0.6, 1.4), ph: rnd(0, TAU),
      rot: rnd(0, TAU), vr: rnd(-2.2, 2.2), flip: rnd(0, TAU), vf: rnd(2, 5)
    };
  }
  // блёстка: четырёхлучевая искорка, которая вспыхивает и гаснет на месте
  function newStar() {
    return { x: rnd(0, W), y: rnd(0, H), r: rnd(3.5, 8), rgb: pick(GLINT), ph: rnd(0, TAU), sp: rnd(1.2, 2.6), life: rnd(4, 10) };
  }
  function build() {
    const area = W * H;
    const nBits = Math.max(12, Math.min(60, Math.round(area / 9000)));
    const nStars = Math.max(10, Math.min(45, Math.round(area / 12000)));
    bits = Array.from({ length: nBits }, () => newBit(true));
    stars = Array.from({ length: nStars }, newStar);
  }

  function update(dt) {
    for (let i = 0; i < bits.length; i++) {
      const b = bits[i];
      b.y += b.vy * dt; b.ph += b.swaySp * dt; b.rot += b.vr * dt; b.flip += b.vf * dt;
      if (b.y > H + 20) bits[i] = newBit(false);
    }
    for (let i = 0; i < stars.length; i++) {
      const s = stars[i];
      s.ph += s.sp * dt; s.life -= dt;
      if (s.life <= 0) stars[i] = newStar();
    }
  }

  function drawBit(b) {
    const x = b.x + Math.sin(b.ph) * b.sway;
    ctx.save();
    ctx.translate(x, b.y); ctx.rotate(b.rot);
    ctx.globalAlpha = b.alpha;
    ctx.fillStyle = b.color;
    const sc = Math.cos(b.flip); // переворот «ребром» — кусочек то шире, то уже
    if (b.shape === 'dot') {
      ctx.beginPath(); ctx.ellipse(0, 0, b.h * 0.6, b.h * 0.6 * Math.max(0.4, Math.abs(sc)), 0, 0, TAU); ctx.fill();
    } else if (b.shape === 'ribbon') {
      ctx.scale(1, Math.max(0.35, Math.abs(sc)));
      ctx.beginPath(); ctx.moveTo(-b.w, 0);
      ctx.bezierCurveTo(-b.w / 2, -b.h, b.w / 2, b.h, b.w, 0);
      ctx.lineWidth = 2.4; ctx.strokeStyle = b.color; ctx.stroke();
    } else {
      ctx.scale(1, Math.max(0.3, Math.abs(sc)));
      ctx.fillRect(-b.w / 2, -b.h / 2, b.w, b.h);
      // блик на гранях
      ctx.globalAlpha = b.alpha * 0.45 * Math.max(0, sc); ctx.fillStyle = '#fff';
      ctx.fillRect(-b.w / 2, -b.h / 2, b.w, b.h * 0.35);
    }
    ctx.restore();
  }
  function drawStar(s, still) {
    const k = still ? 0.7 : Math.max(0, Math.sin(s.ph)) ** 2; // мерцание
    if (k < 0.03) return;
    const r = s.r * (0.5 + 0.5 * k);
    ctx.save();
    ctx.translate(s.x, s.y);
    // мягкое свечение
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r * 2.2);
    g.addColorStop(0, `rgba(${s.rgb},${0.5 * k})`); g.addColorStop(1, `rgba(${s.rgb},0)`);
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, r * 2.2, 0, TAU); ctx.fill();
    // четыре луча
    ctx.fillStyle = `rgba(${s.rgb},${0.85 * k})`;
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2;
      ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      ctx.lineTo(Math.cos(a + Math.PI / 4) * r * 0.22, Math.sin(a + Math.PI / 4) * r * 0.22);
    }
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = `rgba(255,255,255,${0.8 * k})`;
    ctx.beginPath(); ctx.arc(0, 0, r * 0.16, 0, TAU); ctx.fill();
    ctx.restore();
  }

  function frame(ts, once) {
    if (!once) raf = 0;
    if (!once && ts - lastTs < 28) { schedule(); return; } // ~35 кадров в секунду хватает
    const dt = lastTs ? Math.min(0.05, (ts - lastTs) / 1000) : 0.016;
    lastTs = ts; time += dt;
    ctx.clearRect(0, 0, W, H);
    if (on) {
      const still = reduced();
      if (!still && !once) update(dt);
      for (const s of stars) drawStar(s, still);
      for (const b of bits) drawBit(b);
    }
    if (!once) schedule();
  }
  function schedule() {
    if (raf || !cv || !on || document.hidden || reduced()) return;
    raf = requestAnimationFrame(frame);
  }
  function resize() {
    if (!cv) return;
    DPR = Math.min(window.devicePixelRatio || 1, 1.5);
    const r = cv.getBoundingClientRect();
    W = Math.max(1, r.width); H = Math.max(1, r.height);
    cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    build();
    frame(performance.now(), true);
  }

  window.ConfettiFx = {
    start(canvas) {
      cv = canvas; ctx = cv.getContext('2d');
      new ResizeObserver(() => resize()).observe(cv);
      document.addEventListener('visibilitychange', () => { lastTs = 0; schedule(); });
      resize(); schedule();
    },
    set(next) {
      on = !!next;
      if (cv) { cv.style.display = on ? '' : 'none'; lastTs = 0; frame(performance.now(), true); }
      schedule();
    },
    get on() { return on; },
    // для проверки: прокрутить анимацию на sec секунд и нарисовать кадр
    _advance(sec) { for (let i = 0; i < sec * 30; i++) update(1 / 30); frame(performance.now(), true); }
  };
})();
