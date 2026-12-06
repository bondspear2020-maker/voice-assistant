'use strict';
// Новогоднее украшение чата:
//   TinselFx — пушистый «дождик»-мишура по контуру чата (синие, зелёные и белые блёстки), свисающие сверху нити дождика
//              и круглые ёлочные шары, подвешенные на дождике вдоль верхнего края.
//   TreeFx   — ёлочка с мигающими огоньками рядом с аватаром (с другой стороны от него).
//   TinselFx.start(canvas, target) — canvas накрывает элемент target (лента сообщений), клики проходят насквозь
//   TinselFx.set(on), TreeFx.start(canvas), TreeFx.set(on)
// В фоне (окно скрыто) не рисуют; при «уменьшении движения» в Windows показывают неподвижную картинку.
(function () {
  const TAU = Math.PI * 2;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const reduced = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // синие, зелёные и белые оттенки мишуры
  const FIBER = ['#1d4ed8', '#3b82f6', '#60a5fa', '#93c5fd', '#16a34a', '#22c55e', '#4ade80', '#86efac', '#ffffff', '#e0f2fe', '#f0fdf4'];
  const GLINT = ['147,197,253', '96,165,250', '134,239,172', '74,222,128', '255,255,255', '224,242,254'];

  // четырёхлучевая искорка с мягким свечением
  function sparkle(ctx, x, y, r, rgb, k) {
    if (k < 0.03) return;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r * 2.2);
    g.addColorStop(0, `rgba(${rgb},${0.55 * k})`); g.addColorStop(1, `rgba(${rgb},0)`);
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r * 2.2, 0, TAU); ctx.fill();
    ctx.fillStyle = `rgba(${rgb},${0.9 * k})`;
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2;
      ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
      ctx.lineTo(x + Math.cos(a + Math.PI / 4) * r * 0.22, y + Math.sin(a + Math.PI / 4) * r * 0.22);
    }
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = `rgba(255,255,255,${0.9 * k})`;
    ctx.beginPath(); ctx.arc(x, y, r * 0.18, 0, TAU); ctx.fill();
  }

  // общий «моторчик»: кадр не чаще, чем раз в minMs; стоит, пока выключено, окно скрыто или «уменьшение движения»
  function makeLoop(minMs, draw, isOn, hasCanvas) {
    let raf = 0, lastTs = 0;
    const loop = {
      frame(ts, once) {
        if (!once) raf = 0;
        if (!once && ts - lastTs < minMs) { loop.schedule(); return; }
        const dt = lastTs ? Math.min(0.1, (ts - lastTs) / 1000) : 0.016;
        lastTs = ts;
        draw(dt, reduced(), once);
        if (!once) loop.schedule();
      },
      schedule() {
        if (raf || !hasCanvas() || !isOn() || document.hidden || reduced()) return;
        raf = requestAnimationFrame(loop.frame);
      },
      kick() { lastTs = 0; loop.frame(performance.now(), true); loop.schedule(); }
    };
    document.addEventListener('visibilitychange', () => { lastTs = 0; loop.schedule(); });
    return loop;
  }

  // ---------- Дождик-мишура по контуру чата ----------
  const T = { cv: null, ctx: null, target: null, W: 0, H: 0, DPR: 1, on: true, base: null, path: [], glints: [], strands: [], balls: [], time: 0 };
  const INSET = 9;      // отступ середины мишуры от края чата
  const FLUFF = 8;      // «пушистость» — длина ворсинок

  // точки вдоль скруглённого прямоугольника (шаг ~1 px) — по ним идёт мишура
  function contour(w, h) {
    const pts = [], r = 14, x0 = INSET, y0 = INSET, x1 = w - INSET, y1 = h - INSET;
    if (x1 - x0 < 2 * r || y1 - y0 < 2 * r) return pts;
    const line = (ax, ay, bx, by) => { const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay))); for (let i = 0; i < n; i++) pts.push([ax + (bx - ax) * i / n, ay + (by - ay) * i / n]); };
    const arc = (cx, cy, a0) => { const n = Math.round(r * Math.PI / 2); for (let i = 0; i < n; i++) { const a = a0 + (Math.PI / 2) * i / n; pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]); } };
    line(x0 + r, y0, x1 - r, y0); arc(x1 - r, y0 + r, -Math.PI / 2);
    line(x1, y0 + r, x1, y1 - r); arc(x1 - r, y1 - r, 0);
    line(x1 - r, y1, x0 + r, y1); arc(x0 + r, y1 - r, Math.PI / 2);
    line(x0, y1 - r, x0, y0 + r); arc(x0 + r, y0 + r, Math.PI);
    return pts;
  }

  // неподвижная часть мишуры (тысячи ворсинок) рисуется один раз на запасной холст
  function buildTinsel() {
    const { W, H, DPR } = T;
    T.path = contour(W, H);
    const base = document.createElement('canvas');
    base.width = Math.round(W * DPR); base.height = Math.round(H * DPR);
    const b = base.getContext('2d');
    b.setTransform(DPR, 0, 0, DPR, 0, 0);
    b.lineCap = 'round';
    // тень-подложка, чтобы мишура читалась на любом фоне
    b.strokeStyle = 'rgba(8,12,24,0.35)'; b.lineWidth = FLUFF * 1.6;
    b.beginPath(); T.path.forEach(([x, y], i) => (i ? b.lineTo(x, y) : b.moveTo(x, y))); b.closePath(); b.stroke();
    for (let i = 0; i < T.path.length; i++) {
      const [x, y] = T.path[i];
      for (let k = 0; k < 6; k++) {
        const a = rnd(0, TAU), len = rnd(FLUFF * 0.35, FLUFF) * (Math.random() < 0.15 ? 1.35 : 1);
        b.strokeStyle = pick(FIBER);
        b.globalAlpha = rnd(0.45, 0.95);
        b.lineWidth = rnd(0.6, 1.3);
        b.beginPath(); b.moveTo(x + rnd(-1.5, 1.5), y + rnd(-1.5, 1.5)); b.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len); b.stroke();
      }
    }
    b.globalAlpha = 1;
    T.base = base;
    // блёстки, бегущие по мишуре, и нити дождика, свисающие с верхнего края
    const n = Math.max(14, Math.min(70, Math.round(T.path.length / 28)));
    T.glints = Array.from({ length: n }, () => newGlint());
    T.strands = [];
    for (let x = INSET + 18; x < W - INSET - 18; x += rnd(9, 16)) {
      const len = rnd(10, 24);
      T.strands.push({ x, y: INSET + 2, len, color: pick(FIBER), alpha: rnd(0.55, 0.9), ph: rnd(0, TAU), sp: rnd(0.8, 1.6), amp: rnd(1.5, 4), tip: pick(GLINT), tph: rnd(0, TAU) });
    }
    // круглые ёлочные шары на нитях дождика вдоль верхнего края: через ~80 px, разной длины подвеса
    T.balls = [];
    const span = W - 2 * (INSET + 30);
    const nb = Math.max(2, Math.round(span / 80));
    for (let i = 0; i < nb; i++) {
      const x = INSET + 30 + span * (nb === 1 ? 0.5 : i / (nb - 1)) + rnd(-6, 6);
      T.balls.push({ x, y: INSET + 1, len: [8, 15, 11, 18][i % 4] + rnd(-2, 2), r: rnd(9, 11), col: BALL[i % BALL.length],
        ph: rnd(0, TAU), sp: rnd(0.9, 1.5), amp: rnd(0.06, 0.12), gph: rnd(0, TAU) });
    }
  }
  // цвета шаров: [светлый блик, основной, тень]
  const BALL = [
    ['#bfdbfe', '#2563eb', '#1e3a8a'],   // синий
    ['#bbf7d0', '#16a34a', '#14532d'],   // зелёный
    ['#ffffff', '#cbd5e1', '#64748b'],   // серебряный
    ['#93c5fd', '#0ea5e9', '#0c4a6e'],   // голубой
    ['#fef3c7', '#eab308', '#854d0e'],   // золотой
    ['#fecaca', '#dc2626', '#7f1d1d']    // красный
  ];

  // шар: нить дождика, колпачок с ушком и круглое стеклянное тело с бликом
  function drawBall(ctx, b, still) {
    const a = still ? 0 : Math.sin(T.time * b.sp + b.ph) * b.amp;   // качается, как маятник
    const L = b.len + b.r;
    const bx = b.x + Math.sin(a) * L, by = b.y + Math.cos(a) * L;
    const cx = b.x + Math.sin(a) * b.len, cy = b.y + Math.cos(a) * b.len; // верх шара — колпачок
    // нить
    ctx.globalAlpha = 0.9; ctx.strokeStyle = '#e2e8f0'; ctx.lineWidth = 0.9;
    ctx.beginPath(); ctx.moveTo(b.x, b.y); ctx.lineTo(cx, cy); ctx.stroke();
    ctx.globalAlpha = 1;
    // тень под шаром, чтобы он читался на светлом фоне
    ctx.fillStyle = 'rgba(8,12,24,0.28)';
    ctx.beginPath(); ctx.arc(bx + 1, by + 1.5, b.r + 0.6, 0, TAU); ctx.fill();
    // тело
    const [hi, mid, lo] = b.col;
    const g = ctx.createRadialGradient(bx - b.r * 0.38, by - b.r * 0.42, b.r * 0.1, bx, by, b.r);
    g.addColorStop(0, hi); g.addColorStop(0.45, mid); g.addColorStop(1, lo);
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(bx, by, b.r, 0, TAU); ctx.fill();
    // поясок-узор
    ctx.strokeStyle = 'rgba(255,255,255,0.45)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.ellipse(bx, by + b.r * 0.15, b.r * 0.97, b.r * 0.28, a, 0, Math.PI); ctx.stroke();
    // колпачок
    ctx.save(); ctx.translate(cx, cy); ctx.rotate(-a);
    const cw = b.r * 0.62, ch = b.r * 0.36;
    const cg = ctx.createLinearGradient(-cw / 2, 0, cw / 2, 0);
    cg.addColorStop(0, '#a16207'); cg.addColorStop(0.5, '#fde68a'); cg.addColorStop(1, '#a16207');
    ctx.fillStyle = cg; ctx.fillRect(-cw / 2, -ch * 0.2, cw, ch + 0.5);
    ctx.strokeStyle = '#fde68a'; ctx.lineWidth = 0.8;
    ctx.beginPath(); ctx.arc(0, -ch * 0.45, ch * 0.4, 0, TAU); ctx.stroke();
    ctx.restore();
    // блик и мерцание
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.beginPath(); ctx.ellipse(bx - b.r * 0.38, by - b.r * 0.4, b.r * 0.26, b.r * 0.16, -0.7, 0, TAU); ctx.fill();
    const k = still ? 0.4 : Math.max(0, Math.sin(T.time * 1.7 + b.gph)) ** 4;
    sparkle(ctx, bx + b.r * 0.35, by - b.r * 0.25, 2.4, '255,255,255', k);
  }
  function newGlint() {
    const p = T.path.length ? pick(T.path) : [0, 0];
    return { x: p[0] + rnd(-FLUFF * 0.6, FLUFF * 0.6), y: p[1] + rnd(-FLUFF * 0.6, FLUFF * 0.6), r: rnd(3, 6.5), rgb: pick(GLINT), ph: rnd(0, TAU), sp: rnd(1.6, 3.2), life: rnd(2.5, 6) };
  }

  function drawTinsel(dt, still) {
    const { ctx, W, H } = T;
    ctx.clearRect(0, 0, W, H);
    if (!T.on || !T.base) return;
    if (!still) T.time += dt;
    // нити дождика: тонкие блестящие ниточки, чуть колышутся
    ctx.lineCap = 'round';
    for (const s of T.strands) {
      const sw = still ? 0 : Math.sin(T.time * s.sp + s.ph) * s.amp;
      ctx.globalAlpha = s.alpha; ctx.strokeStyle = s.color; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(s.x, s.y);
      ctx.quadraticCurveTo(s.x + sw * 0.4, s.y + s.len * 0.55, s.x + sw, s.y + s.len); ctx.stroke();
      ctx.globalAlpha = 1;
      const k = still ? 0.5 : Math.max(0, Math.sin(T.time * 2.2 + s.tph)) ** 3;
      sparkle(ctx, s.x + sw, s.y + s.len, 2.6, s.tip, k);
    }
    ctx.drawImage(T.base, 0, 0, W, H);
    for (const b of T.balls) drawBall(ctx, b, still);
    // переливы: мягкая световая волна бежит по кругу
    if (!still && T.path.length) {
      const i = Math.floor((T.time * 140) % T.path.length);
      for (let j = 0; j < 3; j++) {
        const [x, y] = T.path[(i + Math.floor(j * T.path.length / 3)) % T.path.length];
        const g = ctx.createRadialGradient(x, y, 0, x, y, 26);
        g.addColorStop(0, 'rgba(255,255,255,0.28)'); g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, 26, 0, TAU); ctx.fill();
      }
    }
    for (let i = 0; i < T.glints.length; i++) {
      const s = T.glints[i];
      if (!still) { s.ph += s.sp * dt; s.life -= dt; if (s.life <= 0) { T.glints[i] = newGlint(); continue; } }
      sparkle(ctx, s.x, s.y, s.r, s.rgb, still ? 0.6 : Math.max(0, Math.sin(s.ph)) ** 2);
    }
  }
  const tLoop = makeLoop(33, (dt, still) => drawTinsel(dt, still), () => T.on, () => !!T.cv);

  function placeTinsel() {
    if (!T.cv || !T.target) return;
    const t = T.target;
    // холст повторяет положение и размер ленты сообщений (без полосы прокрутки)
    const w = Math.max(1, t.clientWidth || t.offsetWidth), h = Math.max(1, t.offsetHeight);
    Object.assign(T.cv.style, { left: t.offsetLeft + 'px', top: t.offsetTop + 'px', width: w + 'px', height: h + 'px' });
    T.DPR = Math.min(window.devicePixelRatio || 1, 1.5);
    T.W = w; T.H = h;
    T.cv.width = Math.round(w * T.DPR); T.cv.height = Math.round(h * T.DPR);
    T.ctx.setTransform(T.DPR, 0, 0, T.DPR, 0, 0);
    buildTinsel();
    tLoop.kick();
  }

  window.TinselFx = {
    start(canvas, target) {
      T.cv = canvas; T.ctx = canvas.getContext('2d'); T.target = target;
      const ro = new ResizeObserver(() => placeTinsel());
      ro.observe(target); if (target.parentElement) ro.observe(target.parentElement);
      window.addEventListener('resize', placeTinsel);
      placeTinsel();
    },
    set(next) {
      T.on = !!next;
      if (T.cv) T.cv.style.display = T.on ? '' : 'none';
      if (T.target) T.target.classList.toggle('tinsel', T.on); // отступы, чтобы мишура не заходила на сообщения
      if (T.on) placeTinsel(); else tLoop.kick();
    },
    relayout: () => placeTinsel(),
    get on() { return T.on; },
    _advance(sec) { for (let i = 0; i < sec * 30; i++) drawTinsel(1 / 30, false); }
  };

  // ---------- Ёлочка с огоньками ----------
  const E = { cv: null, ctx: null, W: 0, H: 0, on: true, lights: [], garland: [], time: 0 };
  const LIGHT = ['96,165,250', '59,130,246', '74,222,128', '34,197,94', '255,255,255', '186,230,253'];

  function buildTree() {
    const { W, H } = E;
    const cx = W / 2, top = H * 0.13, bot = H * 0.84;
    E.tiers = [[0.00, 0.36, 0.22], [0.22, 0.64, 0.34], [0.48, 1.00, 0.46]].map(([a, b, half]) =>
      ({ y0: top + (bot - top) * a, y1: top + (bot - top) * b, half: W * half }));
    // огоньки и бусы-гирлянды на ярусах
    E.lights = []; E.garland = [];
    for (const t of E.tiers) {
      const n = Math.max(3, Math.round(t.half / 6));
      for (let i = 0; i < n; i++) {
        const fy = rnd(0.35, 0.95), y = t.y0 + (t.y1 - t.y0) * fy, hw = t.half * fy * 0.85;
        E.lights.push({ x: cx + rnd(-hw, hw), y, r: Math.max(1.6, W * 0.028), rgb: pick(LIGHT), ph: rnd(0, TAU), sp: rnd(1.5, 3.5) });
      }
      const fy0 = 0.55, fy1 = 0.85;
      E.garland.push({ x0: cx - t.half * fy0 * 0.95, y0: t.y0 + (t.y1 - t.y0) * fy0, x1: cx + t.half * fy1 * 0.95, y1: t.y0 + (t.y1 - t.y0) * fy1 });
    }
  }
  function drawTree(dt, still) {
    const { ctx, W, H } = E;
    ctx.clearRect(0, 0, W, H);
    if (!E.on || !E.tiers) return;
    if (!still) E.time += dt;
    const cx = W / 2, bot = H * 0.84;
    // ствол и горшок
    ctx.fillStyle = '#6b4226'; ctx.fillRect(cx - W * 0.06, bot - 2, W * 0.12, H * 0.07);
    ctx.fillStyle = '#1e40af'; ctx.beginPath();
    ctx.moveTo(cx - W * 0.17, bot + H * 0.05); ctx.lineTo(cx + W * 0.17, bot + H * 0.05);
    ctx.lineTo(cx + W * 0.13, H * 0.985); ctx.lineTo(cx - W * 0.13, H * 0.985); ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.25)'; ctx.fillRect(cx - W * 0.17, bot + H * 0.05, W * 0.34, H * 0.018);
    // ярусы хвои: снизу вверх, с зубчиками по нижнему краю
    for (let ti = E.tiers.length - 1; ti >= 0; ti--) {
      const t = E.tiers[ti];
      const g = ctx.createLinearGradient(cx - t.half, 0, cx + t.half, 0);
      g.addColorStop(0, '#14532d'); g.addColorStop(0.5, '#22a35a'); g.addColorStop(1, '#166534');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.moveTo(cx, t.y0);
      ctx.lineTo(cx + t.half, t.y1);
      const teeth = 5;
      for (let i = 1; i <= teeth; i++) {
        const x = cx + t.half - (2 * t.half) * i / teeth;
        ctx.quadraticCurveTo(x + t.half / teeth, t.y1 - (t.y1 - t.y0) * 0.1, x, t.y1);
      }
      ctx.closePath(); ctx.fill();
      // снег на кончиках
      ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.lineWidth = Math.max(1, W * 0.015);
      ctx.beginPath(); ctx.moveTo(cx + t.half * 0.92, t.y1 - 1); ctx.lineTo(cx + t.half * 0.55, t.y1 - (t.y1 - t.y0) * 0.12); ctx.stroke();
    }
    // мишура-гирлянда наискосок по ярусам: синяя/зелёная/белая
    ctx.lineCap = 'round';
    E.garland.forEach((gl, i) => {
      ctx.strokeStyle = ['rgba(147,197,253,0.85)', 'rgba(134,239,172,0.85)', 'rgba(255,255,255,0.85)'][i % 3];
      ctx.lineWidth = Math.max(1.2, W * 0.025);
      ctx.beginPath(); ctx.moveTo(gl.x0, gl.y0);
      ctx.quadraticCurveTo((gl.x0 + gl.x1) / 2, Math.max(gl.y0, gl.y1) + (gl.y1 - gl.y0) * 0.6 + 3, gl.x1, gl.y1); ctx.stroke();
    });
    // огоньки
    for (const l of E.lights) {
      if (!still) l.ph += l.sp * dt;
      const k = still ? 0.8 : 0.35 + 0.65 * Math.max(0, Math.sin(l.ph)) ** 2;
      const g = ctx.createRadialGradient(l.x, l.y, 0, l.x, l.y, l.r * 3);
      g.addColorStop(0, `rgba(${l.rgb},${0.6 * k})`); g.addColorStop(1, `rgba(${l.rgb},0)`);
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(l.x, l.y, l.r * 3, 0, TAU); ctx.fill();
      ctx.fillStyle = `rgba(${l.rgb},${0.5 + 0.5 * k})`; ctx.beginPath(); ctx.arc(l.x, l.y, l.r, 0, TAU); ctx.fill();
    }
    // звезда на макушке
    const sy = E.tiers[0].y0, sr = W * 0.11, pulse = still ? 1 : 0.85 + 0.15 * Math.sin(E.time * 2);
    const sg = ctx.createRadialGradient(cx, sy, 0, cx, sy, sr * 2.6);
    sg.addColorStop(0, `rgba(255,255,255,${0.55 * pulse})`); sg.addColorStop(1, 'rgba(147,197,253,0)');
    ctx.fillStyle = sg; ctx.beginPath(); ctx.arc(cx, sy, sr * 2.6, 0, TAU); ctx.fill();
    ctx.fillStyle = '#f8fafc'; ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? sr * 0.45 : sr * pulse;
      ctx.lineTo(cx + Math.cos(a) * rr, sy + Math.sin(a) * rr);
    }
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#93c5fd'; ctx.lineWidth = 1; ctx.stroke();
  }
  const eLoop = makeLoop(60, (dt, still) => drawTree(dt, still), () => E.on, () => !!E.cv);

  function sizeTree() {
    if (!E.cv) return;
    const r = E.cv.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const DPR = Math.min(window.devicePixelRatio || 1, 2);
    E.W = r.width; E.H = r.height;
    E.cv.width = Math.round(r.width * DPR); E.cv.height = Math.round(r.height * DPR);
    E.ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    buildTree();
    eLoop.kick();
  }

  window.TreeFx = {
    start(canvas) {
      E.cv = canvas; E.ctx = canvas.getContext('2d');
      new ResizeObserver(() => sizeTree()).observe(canvas);
      sizeTree();
    },
    set(next) { E.on = !!next; if (E.on) sizeTree(); else eLoop.kick(); },
    get on() { return E.on; },
    _advance(sec) { for (let i = 0; i < sec * 15; i++) drawTree(1 / 15, false); }
  };
})();
