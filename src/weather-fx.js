'use strict';
// Живой фон чата по погоде: снег, дождь, гроза, ветер, солнце, жара, облака, туман, звёздная ночь, мороз.
// Рисуется на <canvas id="fx"> под сообщениями. Эффекты приглушены, чтобы не мешать читать.
//   WeatherFx.start(canvas)
//   WeatherFx.set({ scene, intensity 1..3, wind м/с, windDir °, isDay, t }, strength 1..3)
// В фоне (окно скрыто) не рисует; при «уменьшении движения» в Windows показывает неподвижную картинку.
(function () {
  const TAU = Math.PI * 2;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const reduced = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let cv = null, ctx = null, W = 0, H = 0, DPR = 1;
  let cfg = { scene: 'none', intensity: 2, wind: 0, windDir: 270, isDay: true, t: 0 };
  let strength = 2;
  let sys = [];          // активные системы частиц
  let tint = null;       // готовая подложка (градиенты) — пересобирается при смене сцены/размера
  let raf = 0, lastTs = 0, time = 0;

  // ---------- спрайты ----------
  const spriteCache = new Map();
  function sprite(key, size, draw) {
    if (spriteCache.has(key)) return spriteCache.get(key);
    const c = document.createElement('canvas');
    c.width = c.height = Math.ceil(size);
    draw(c.getContext('2d'), c.width);
    spriteCache.set(key, c);
    return c;
  }
  // мягкая снежинка: яркое ядро и размытый край
  const flakeSprite = (r, blur) => sprite(`f${r}|${blur}`, (r + blur) * 2 + 2, (g, s) => {
    const c = s / 2, gr = g.createRadialGradient(c, c, 0, c, c, r + blur);
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    gr.addColorStop(r / (r + blur) * 0.55, 'rgba(255,255,255,0.95)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.beginPath(); g.arc(c, c, r + blur, 0, TAU); g.fill();
  });
  const softBlob = (r, rgb) => sprite(`b${r}|${rgb}`, r * 2, (g, s) => {
    const c = s / 2, gr = g.createRadialGradient(c, c, 0, c, c, r);
    gr.addColorStop(0, `rgba(${rgb},1)`); gr.addColorStop(0.45, `rgba(${rgb},0.55)`); gr.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = gr; g.fillRect(0, 0, s, s);
  });
  // облако — несколько мягких шаров
  function cloudSprite(seed, w, rgb) {
    return sprite(`c${seed}|${w}|${rgb}`, w, (g, s) => {
      let x = 0.5;
      const puffs = [[0.3, 0.6, 0.22], [0.5, 0.48, 0.3], [0.7, 0.58, 0.24], [0.42, 0.66, 0.2], [0.6, 0.68, 0.2]];
      for (const [px, py, pr] of puffs) {
        const jx = px + ((seed * 13 + px * 7) % 1) * 0.06 - 0.03;
        const gr = g.createRadialGradient(jx * s, py * s * 0.7, 0, jx * s, py * s * 0.7, pr * s);
        gr.addColorStop(0, `rgba(${rgb},0.9)`); gr.addColorStop(0.6, `rgba(${rgb},0.45)`); gr.addColorStop(1, `rgba(${rgb},0)`);
        g.fillStyle = gr; g.fillRect(0, 0, s, s);
      }
      return x;
    });
  }

  // ---------- ветер ----------
  // направление «откуда дует» → куда сносит по экрану (восток — вправо); сила м/с → пиксели в секунду
  const windVx = () => -Math.sin(cfg.windDir * Math.PI / 180) * clamp(cfg.wind, 0, 25) * 9;

  // ---------- системы ----------
  function snow(level) {
    const n = Math.round(W * H / 3400 * [0, 0.5, 1, 1.9][level] * [0, 0.6, 1, 1.5][strength]);
    const flakes = [];
    const mk = (top) => {
      const z = Math.pow(Math.random(), 1.6) * 0.85 + 0.15; // ближе — крупнее и быстрее
      return { x: rnd(-20, W + 20), y: top ? rnd(-H * 0.1, 0) : rnd(0, H), z, r: 0.8 + z * 3.0, vy: 14 + z * 52 * (0.8 + level * 0.15),
        sw: rnd(0.4, 1.3), ph: rnd(0, TAU), amp: rnd(6, 22) * z, a: 0.5 + z * 0.45 };
    };
    for (let i = 0; i < n; i++) flakes.push(mk(false));
    // несколько крупных размытых хлопьев «у самого стекла»
    const bokeh = [];
    const nb = level >= 2 ? Math.round(4 * [0, 0.5, 1, 1.4][strength] * (level - 1)) : 0;
    for (let i = 0; i < nb; i++) bokeh.push({ x: rnd(0, W), y: rnd(0, H), r: rnd(5, 9), vy: rnd(70, 110), ph: rnd(0, TAU), a: rnd(0.12, 0.22) });
    return {
      update(dt) {
        const wv = windVx();
        for (const f of flakes) {
          f.y += f.vy * dt;
          f.x += (wv * (0.4 + f.z) + Math.sin(time * f.sw + f.ph) * f.amp) * dt;
          if (f.y > H + 6) Object.assign(f, mk(true));
          if (f.x > W + 25) f.x -= W + 50; else if (f.x < -25) f.x += W + 50;
        }
        for (const b of bokeh) {
          b.y += b.vy * dt; b.x += (wv * 1.6 + Math.sin(time * 0.7 + b.ph) * 18) * dt;
          if (b.y > H + 20) { b.y = -20; b.x = rnd(0, W); }
          if (b.x > W + 30) b.x -= W + 60; else if (b.x < -30) b.x += W + 60;
        }
      },
      draw() {
        for (const f of flakes) {
          const s = flakeSprite(Math.round(f.r * 2) / 2, Math.max(1, Math.round((1.2 - f.z) * 2)));
          ctx.globalAlpha = f.a * alphaK();
          ctx.drawImage(s, f.x - s.width / 2, f.y - s.height / 2);
        }
        for (const b of bokeh) {
          const s = flakeSprite(b.r, 7);
          ctx.globalAlpha = b.a * alphaK();
          ctx.drawImage(s, b.x - s.width / 2, b.y - s.height / 2);
        }
        ctx.globalAlpha = 1;
      }
    };
  }

  function rain(level, storm) {
    const n = Math.round(W * H / 6500 * [0, 0.5, 1, 1.8][level] * [0, 0.6, 1, 1.45][strength]);
    const drops = [], splashes = [];
    const mk = (top) => {
      const z = Math.random() * 0.8 + 0.2;
      return { x: rnd(-60, W + 60), y: top ? rnd(-H * 0.3, -10) : rnd(-H * 0.2, H), z, len: 10 + z * 22, v: 650 + z * 650 };
    };
    for (let i = 0; i < n; i++) drops.push(mk(false));
    // капли на стекле: висят и иногда стекают
    const glass = [];
    for (let i = 0; i < Math.round(W * H / 26000 * [0, 0.6, 1, 1.4][strength]); i++) glass.push({ x: rnd(0, W), y: rnd(0, H), r: rnd(1.2, 3.4), vy: 0, trail: [] });
    // молния
    let flash = 0, bolt = null, nextBolt = rnd(3, 8);
    function makeBolt() {
      const pts = [[rnd(W * 0.15, W * 0.85), -10]];
      let x = pts[0][0], y = -10;
      while (y < H * rnd(0.45, 0.75)) { y += rnd(18, 42); x += rnd(-28, 28); pts.push([x, y]); }
      return { pts, life: 0.18 };
    }
    return {
      update(dt) {
        const wv = windVx() * 1.4;
        for (const d of drops) {
          d.y += d.v * dt; d.x += wv * (0.5 + d.z) * dt;
          if (d.y > H - rnd(0, H * 0.04) && d.z > 0.55 && Math.random() < 0.35) splashes.push({ x: d.x, y: H - rnd(2, 14), t: 0 });
          if (d.y > H + 20) Object.assign(d, mk(true));
          if (d.x > W + 70) d.x -= W + 140; else if (d.x < -70) d.x += W + 140;
        }
        for (let i = splashes.length - 1; i >= 0; i--) { splashes[i].t += dt; if (splashes[i].t > 0.28) splashes.splice(i, 1); }
        for (const g of glass) {
          if (g.vy === 0 && g.r > 2.4 && Math.random() < dt * 0.05) g.vy = rnd(30, 70);
          if (g.vy > 0) {
            g.y += g.vy * dt; g.x += Math.sin(time * 3 + g.r) * 0.3;
            g.trail.push([g.x, g.y]); if (g.trail.length > 24) g.trail.shift();
            if (g.y > H + 10) { g.y = rnd(0, H * 0.6); g.x = rnd(0, W); g.vy = 0; g.trail = []; g.r = rnd(1.2, 3.4); }
          }
        }
        if (storm && !reduced()) {
          nextBolt -= dt;
          if (nextBolt <= 0) { flash = 1; bolt = makeBolt(); nextBolt = rnd(6, 14) / (level >= 3 ? 1.4 : 1); }
          flash = Math.max(0, flash - dt * 2.6);
          if (bolt) { bolt.life -= dt; if (bolt.life <= 0) bolt = null; }
        }
      },
      draw() {
        const wv = windVx() * 1.4;
        ctx.lineCap = 'round';
        // три слоя глубины — по пути на слой (быстро)
        for (const [lo, hi, a, w] of [[0, 0.45, 0.16, 1], [0.45, 0.75, 0.26, 1.2], [0.75, 1.01, 0.38, 1.5]]) {
          ctx.beginPath();
          for (const d of drops) {
            if (d.z < lo || d.z >= hi) continue;
            const k = d.len / d.v;
            ctx.moveTo(d.x, d.y); ctx.lineTo(d.x - wv * (0.5 + d.z) * k, d.y - d.len);
          }
          ctx.strokeStyle = `rgba(190,206,230,${a * alphaK()})`; ctx.lineWidth = w; ctx.stroke();
        }
        ctx.strokeStyle = `rgba(200,214,236,${0.35 * alphaK()})`; ctx.lineWidth = 1;
        for (const s of splashes) {
          const k = s.t / 0.28;
          ctx.globalAlpha = 1 - k;
          ctx.beginPath(); ctx.ellipse(s.x, s.y, 2 + k * 9, 0.8 + k * 2.4, 0, Math.PI, TAU); ctx.stroke();
        }
        ctx.globalAlpha = 1;
        for (const g of glass) {
          if (g.trail.length > 2) {
            ctx.beginPath(); ctx.moveTo(g.trail[0][0], g.trail[0][1]);
            for (const [x, y] of g.trail) ctx.lineTo(x, y);
            ctx.strokeStyle = `rgba(200,215,240,${0.12 * alphaK()})`; ctx.lineWidth = g.r * 0.9; ctx.stroke();
          }
          ctx.fillStyle = `rgba(210,225,245,${0.16 * alphaK()})`;
          ctx.beginPath(); ctx.ellipse(g.x, g.y, g.r * 0.85, g.r, 0, 0, TAU); ctx.fill();
          ctx.fillStyle = `rgba(255,255,255,${0.45 * alphaK()})`;
          ctx.beginPath(); ctx.arc(g.x - g.r * 0.3, g.y - g.r * 0.35, g.r * 0.28, 0, TAU); ctx.fill();
        }
        if (bolt) {
          ctx.save();
          ctx.shadowColor = 'rgba(190,210,255,0.9)'; ctx.shadowBlur = 14;
          ctx.strokeStyle = `rgba(235,242,255,${clamp(bolt.life / 0.18, 0, 1) * 0.85})`; ctx.lineWidth = 2;
          ctx.beginPath(); bolt.pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.stroke();
          ctx.restore();
        }
        if (flash > 0) { ctx.fillStyle = `rgba(200,215,255,${0.22 * flash * flash})`; ctx.fillRect(0, 0, W, H); }
      }
    };
  }

  function windSys(level, cold) {
    const streaks = [], debris = [];
    const ns = Math.round(W * H / 26000 * [0, 0.6, 1, 1.5][level] * [0, 0.6, 1, 1.4][strength]);
    const dir = windVx() >= 0 ? 1 : -1;
    const mkS = () => ({ x: dir > 0 ? rnd(-W * 0.6, -20) : rnd(W + 20, W * 1.6), y: rnd(0, H), len: rnd(60, 180), v: rnd(380, 700) * (0.8 + level * 0.15), amp: rnd(4, 14), ph: rnd(0, TAU), a: rnd(0.18, 0.34) });
    for (let i = 0; i < ns; i++) { const s = mkS(); s.x = rnd(-W * 0.3, W * 1.3); streaks.push(s); }
    const leafCol = ['#c9873f', '#b5652d', '#d9a441', '#8f5a2b'];
    const nd = Math.round(10 * [0, 0.6, 1, 1.5][strength]);
    const mkD = () => ({ x: dir > 0 ? rnd(-80, -10) : rnd(W + 10, W + 80), y: rnd(H * 0.1, H * 0.95), v: rnd(160, 320), vy: rnd(-20, 30), rot: rnd(0, TAU), vr: rnd(-6, 6), s: rnd(3, 6), c: leafCol[Math.floor(Math.random() * 4)] });
    for (let i = 0; i < nd; i++) { const d = mkD(); d.x = rnd(0, W); debris.push(d); }
    return {
      update(dt) {
        for (const s of streaks) { s.x += dir * s.v * dt; if ((dir > 0 && s.x - s.len > W) || (dir < 0 && s.x + s.len < 0)) Object.assign(s, mkS()); }
        for (const d of debris) {
          d.x += dir * d.v * dt; d.y += (d.vy + Math.sin(time * 2 + d.rot) * 40) * dt; d.rot += d.vr * dt;
          if (d.x > W + 90 || d.x < -90 || d.y > H + 20 || d.y < -20) Object.assign(d, mkD());
        }
      },
      draw() {
        ctx.lineCap = 'round';
        for (const s of streaks) {
          const x0 = s.x, x1 = s.x - dir * s.len, ym = s.y + Math.sin(time * 1.6 + s.ph) * s.amp;
          const g = ctx.createLinearGradient(x0, 0, x1, 0);
          g.addColorStop(0, `rgba(220,228,240,${s.a * alphaK()})`); g.addColorStop(1, 'rgba(220,228,240,0)');
          ctx.strokeStyle = g; ctx.lineWidth = 1.6;
          ctx.beginPath(); ctx.moveTo(x0, s.y); ctx.quadraticCurveTo((x0 + x1) / 2, ym, x1, s.y); ctx.stroke();
        }
        for (const d of debris) {
          ctx.save(); ctx.translate(d.x, d.y); ctx.rotate(d.rot);
          if (cold) {
            ctx.globalAlpha = 0.7 * alphaK();
            const s = flakeSprite(1.5, 1); ctx.drawImage(s, -s.width / 2, -s.height / 2);
          } else {
            ctx.globalAlpha = 0.55 * alphaK(); ctx.fillStyle = d.c;
            ctx.beginPath(); ctx.ellipse(0, 0, d.s, d.s * 0.45, 0, 0, TAU); ctx.fill();
            ctx.strokeStyle = 'rgba(80,50,20,0.6)'; ctx.lineWidth = 0.6; ctx.beginPath(); ctx.moveTo(-d.s, 0); ctx.lineTo(d.s, 0); ctx.stroke();
          }
          ctx.restore();
        }
        ctx.globalAlpha = 1;
      }
    };
  }

  function sunSys(heat) {
    const sx = W * 0.86, sy = -H * 0.02;
    const motes = [];
    for (let i = 0; i < Math.round(26 * [0, 0.6, 1, 1.4][strength]); i++) motes.push({ x: rnd(0, W), y: rnd(0, H), vx: rnd(-6, 6), vy: rnd(-8, -2), ph: rnd(0, TAU), r: rnd(0.8, 2) });
    const waves = [];
    if (heat) for (let i = 0; i < 6; i++) waves.push({ y: rnd(H * 0.3, H), v: rnd(14, 26), ph: rnd(0, TAU) });
    return {
      update(dt) {
        for (const m of motes) { m.x += m.vx * dt; m.y += m.vy * dt; if (m.y < -5) { m.y = H + 5; m.x = rnd(0, W); } if (m.x < -5) m.x = W + 5; if (m.x > W + 5) m.x = -5; }
        for (const w of waves) { w.y -= w.v * dt; if (w.y < H * 0.15) { w.y = H + 10; w.ph = rnd(0, TAU); } }
      },
      draw() {
        // лучи
        ctx.save(); ctx.translate(sx, sy); ctx.rotate(time * 0.03);
        for (let i = 0; i < 9; i++) {
          ctx.rotate(TAU / 9);
          const len = Math.max(W, H) * 1.3, wd = 0.07 + 0.03 * Math.sin(time * 0.4 + i);
          const g = ctx.createLinearGradient(0, 0, len, 0);
          g.addColorStop(0, `rgba(255,214,140,${(heat ? 0.09 : 0.07) * alphaK()})`); g.addColorStop(1, 'rgba(255,214,140,0)');
          ctx.fillStyle = g;
          ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(len, -len * wd); ctx.lineTo(len, len * wd); ctx.closePath(); ctx.fill();
        }
        ctx.restore();
        for (const m of motes) {
          ctx.globalAlpha = (0.25 + 0.35 * (0.5 + 0.5 * Math.sin(time * 1.5 + m.ph))) * alphaK();
          ctx.fillStyle = '#ffe2a8'; ctx.beginPath(); ctx.arc(m.x, m.y, m.r, 0, TAU); ctx.fill();
        }
        ctx.globalAlpha = 1;
        // марево
        for (const w of waves) {
          ctx.strokeStyle = `rgba(255,190,120,${0.03 * alphaK()})`; ctx.lineWidth = 12;
          ctx.beginPath();
          for (let x = 0; x <= W; x += 12) { const y = w.y + Math.sin(x / 38 + time * 2 + w.ph) * 4; x ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
          ctx.stroke();
        }
      }
    };
  }

  function cloudSys(dark, fog) {
    const items = [];
    const n = fog ? 7 : Math.round(6 * [0, 0.7, 1, 1.3][strength]);
    const rgb = fog ? '205,212,222' : dark ? '120,128,145' : '200,206,218';
    for (let i = 0; i < n; i++) {
      const w = fog ? rnd(W * 0.9, W * 1.6) : rnd(W * 0.5, W * 0.9);
      items.push({ x: rnd(-w * 0.5, W), y: fog ? rnd(H * 0.1, H * 0.95) : rnd(-w * 0.15, H * 0.45), w, v: rnd(4, 12) * (fog ? 0.6 : 1), seed: i, a: fog ? rnd(0.10, 0.18) : rnd(0.10, 0.2) });
    }
    return {
      update(dt) {
        const dir = windVx() >= 0 ? 1 : -1;
        for (const c of items) { c.x += dir * (c.v + Math.abs(windVx()) * 0.15) * dt; if (c.x > W + 10) c.x = -c.w; if (c.x < -c.w - 10) c.x = W; }
      },
      draw() {
        for (const c of items) {
          const s = fog ? softBlob(Math.round(c.w / 2 / 40) * 40, rgb) : cloudSprite(c.seed, Math.round(c.w / 40) * 40, rgb);
          ctx.globalAlpha = c.a * alphaK();
          ctx.drawImage(s, c.x, c.y - s.height / 2, c.w, fog ? c.w * 0.5 : c.w);
        }
        ctx.globalAlpha = 1;
      }
    };
  }

  function nightSys() {
    const stars = [];
    for (let i = 0; i < Math.round(W * H / 3200 * [0, 0.6, 1, 1.3][strength]); i++) {
      const y = Math.pow(Math.random(), 1.4) * H * 0.85;
      stars.push({ x: rnd(0, W), y, r: Math.random() < 0.08 ? rnd(1.2, 1.8) : rnd(0.4, 1.1), ph: rnd(0, TAU), sp: rnd(0.6, 2.2) });
    }
    let shoot = null, next = rnd(6, 16);
    return {
      update(dt) {
        next -= dt;
        if (next <= 0 && !reduced()) { shoot = { x: rnd(W * 0.2, W), y: rnd(0, H * 0.35), vx: -rnd(380, 520), vy: rnd(140, 220), life: 0.9 }; next = rnd(14, 30); }
        if (shoot) { shoot.x += shoot.vx * dt; shoot.y += shoot.vy * dt; shoot.life -= dt; if (shoot.life <= 0) shoot = null; }
      },
      draw() {
        for (const s of stars) {
          ctx.globalAlpha = (0.35 + 0.55 * (0.5 + 0.5 * Math.sin(time * s.sp + s.ph))) * alphaK();
          ctx.fillStyle = '#f3f6ff'; ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, TAU); ctx.fill();
        }
        ctx.globalAlpha = 1;
        // луна
        const mx = W * 0.8, my = H * 0.3, mr = 17;
        const halo = ctx.createRadialGradient(mx, my, mr, mx, my, mr * 6);
        halo.addColorStop(0, `rgba(220,230,255,${0.16 * alphaK()})`); halo.addColorStop(1, 'rgba(220,230,255,0)');
        ctx.fillStyle = halo; ctx.fillRect(mx - mr * 6, my - mr * 6, mr * 12, mr * 12);
        ctx.fillStyle = `rgba(238,240,232,${0.85 * alphaK()})`; ctx.beginPath(); ctx.arc(mx, my, mr, 0, TAU); ctx.fill();
        ctx.fillStyle = `rgba(190,194,190,${0.5 * alphaK()})`;
        for (const [dx, dy, r] of [[-5, -4, 3.5], [5, 3, 2.6], [-2, 7, 2], [7, -6, 1.6]]) { ctx.beginPath(); ctx.arc(mx + dx, my + dy, r, 0, TAU); ctx.fill(); }
        if (shoot) {
          const g = ctx.createLinearGradient(shoot.x, shoot.y, shoot.x - shoot.vx * 0.25, shoot.y - shoot.vy * 0.25);
          g.addColorStop(0, `rgba(255,255,255,${0.9 * Math.min(1, shoot.life * 2)})`); g.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.strokeStyle = g; ctx.lineWidth = 1.6;
          ctx.beginPath(); ctx.moveTo(shoot.x, shoot.y); ctx.lineTo(shoot.x - shoot.vx * 0.25, shoot.y - shoot.vy * 0.25); ctx.stroke();
        }
      }
    };
  }

  // мороз: искрящаяся ледяная пыль и узоры инея по углам
  function frostSys() {
    const glitter = [];
    for (let i = 0; i < Math.round(W * H / 7000 * [0, 0.6, 1, 1.4][strength]); i++) glitter.push({ x: rnd(0, W), y: rnd(0, H), vy: rnd(4, 14), ph: rnd(0, TAU), sp: rnd(1, 3), r: rnd(0.6, 1.5) });
    const frost = document.createElement('canvas');
    frost.width = Math.ceil(W); frost.height = Math.ceil(H);
    const g = frost.getContext('2d');
    // иней: тонкие «папоротники» из углов — короткие ветки под 60°, как у ледяных кристаллов
    function branch(x, y, ang, len, depth) {
      if (depth <= 0 || len < 2) return;
      const x2 = x + Math.cos(ang) * len, y2 = y + Math.sin(ang) * len;
      g.globalAlpha = 0.05 + depth * 0.035; g.lineWidth = 0.35 + depth * 0.14;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x2, y2); g.stroke();
      branch(x2, y2, ang + rnd(-0.12, 0.12), len * 0.86, depth - 1);
      for (const k of [0.35, 0.7]) {
        const bx = x + (x2 - x) * k, by = y + (y2 - y) * k;
        branch(bx, by, ang + 1.05, len * 0.42, depth - 2);
        branch(bx, by, ang - 1.05, len * 0.42, depth - 2);
      }
    }
    g.strokeStyle = '#eaf4ff'; g.lineCap = 'round';
    const corners = [[0, 0, 0.785], [W, 0, 2.356], [0, H, -0.785], [W, H, -2.356]];
    for (const [cx, cy, a] of corners) {
      const rg = g.createRadialGradient(cx, cy, 0, cx, cy, Math.min(W, H) * 0.42);
      rg.addColorStop(0, 'rgba(220,235,255,0.22)'); rg.addColorStop(1, 'rgba(220,235,255,0)');
      g.globalAlpha = 1; g.fillStyle = rg; g.fillRect(0, 0, W, H);
      for (let i = 0; i < 16; i++) {
        // ростки по краям возле угла, смотрят внутрь
        const along = rnd(0, Math.min(W, H) * 0.35), onX = Math.random() < 0.5;
        const sx = cx + (onX ? (cx ? -along : along) : 0), sy = cy + (onX ? 0 : (cy ? -along : along));
        branch(sx, sy, a + rnd(-0.5, 0.5), rnd(18, 34), 5);
      }
    }
    return {
      update(dt) { for (const p of glitter) { p.y += p.vy * dt; p.x += windVx() * 0.3 * dt; if (p.y > H + 4) { p.y = -4; p.x = rnd(0, W); } } },
      draw() {
        ctx.globalAlpha = 0.9 * alphaK(); ctx.drawImage(frost, 0, 0, W, H);
        for (const p of glitter) {
          const tw = Math.max(0, Math.sin(time * p.sp + p.ph));
          ctx.globalAlpha = (0.15 + 0.75 * tw * tw) * alphaK();
          ctx.fillStyle = '#f2f8ff'; ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.fill();
          if (tw > 0.9) { ctx.fillRect(p.x - 3, p.y - 0.3, 6, 0.6); ctx.fillRect(p.x - 0.3, p.y - 3, 0.6, 6); }
        }
        ctx.globalAlpha = 1;
      }
    };
  }

  // ---------- подложка сцены (цвет «погоды») ----------
  function buildTint() {
    const c = document.createElement('canvas'); c.width = Math.ceil(W); c.height = Math.ceil(H);
    const g = c.getContext('2d');
    const lin = (stops) => { const gr = g.createLinearGradient(0, 0, 0, H); stops.forEach(([o, col]) => gr.addColorStop(o, col)); g.fillStyle = gr; g.fillRect(0, 0, W, H); };
    const rad = (x, y, r, col) => { const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, col); gr.addColorStop(1, col.replace(/[\d.]+\)$/, '0)')); g.fillStyle = gr; g.fillRect(0, 0, W, H); };
    const day = cfg.isDay;
    switch (cfg.scene) {
      case 'snow':
        lin([[0, `rgba(150,175,215,${day ? 0.16 : 0.12})`], [0.7, 'rgba(150,175,215,0.03)'], [1, 'rgba(230,238,250,0.10)']]);
        // сугробик снизу
        g.fillStyle = 'rgba(235,242,252,0.10)'; g.beginPath(); g.moveTo(0, H);
        for (let x = 0; x <= W; x += 20) g.lineTo(x, H - 10 - 6 * Math.sin(x / 60) - 4 * Math.sin(x / 23));
        g.lineTo(W, H); g.closePath(); g.fill();
        break;
      case 'rain': lin([[0, 'rgba(70,90,120,0.22)'], [1, 'rgba(30,40,60,0.10)']]); break;
      case 'storm': lin([[0, 'rgba(35,40,70,0.34)'], [1, 'rgba(20,22,40,0.16)']]); break;
      case 'sun': rad(W * 0.86, -H * 0.02, Math.max(W, H) * 0.9, 'rgba(255,196,120,0.20)'); break;
      case 'heat':
        rad(W * 0.86, -H * 0.02, Math.max(W, H) * 1.1, 'rgba(255,165,80,0.28)');
        lin([[0, 'rgba(255,140,60,0)'], [1, 'rgba(255,140,60,0.10)']]);
        break;
      case 'clouds': lin([[0, `rgba(130,140,160,${day ? 0.16 : 0.12})`], [1, 'rgba(130,140,160,0.02)']]); break;
      case 'fog': lin([[0, 'rgba(180,188,200,0.10)'], [1, 'rgba(180,188,200,0.16)']]); break;
      case 'night': lin([[0, 'rgba(40,60,130,0.22)'], [1, 'rgba(10,14,30,0.04)']]); break;
      case 'frost': lin([[0, 'rgba(170,200,240,0.14)'], [1, 'rgba(200,225,255,0.06)']]); break;
      case 'wind': lin([[0, 'rgba(150,160,180,0.10)'], [1, 'rgba(150,160,180,0.03)']]); break;
    }
    return c;
  }

  const alphaK = () => [0, 0.75, 1, 1.15][strength];

  function build() {
    sys = [];
    if (!cv) return;
    const L = clamp(cfg.intensity || 2, 1, 3);
    const cold = Number(cfg.t) <= 2;
    switch (cfg.scene) {
      case 'snow': sys = [snow(L)]; break;
      case 'rain': sys = [cloudSys(true, false), rain(L, false)]; break;
      case 'storm': sys = [cloudSys(true, false), rain(Math.max(2, L), true)]; break;
      case 'wind': sys = [cloudSys(!cfg.isDay, false), windSys(L, cold)]; break;
      case 'sun': sys = [sunSys(false)]; break;
      case 'heat': sys = [sunSys(true)]; break;
      case 'clouds': sys = [cloudSys(!cfg.isDay, false)]; break;
      case 'fog': sys = [cloudSys(false, true)]; break;
      case 'night': sys = [nightSys()]; break;
      case 'frost': sys = [frostSys()]; break;
    }
    tint = cfg.scene && cfg.scene !== 'none' ? buildTint() : null;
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

  function frame(ts, once) {
    if (!once) raf = 0;
    const dt = lastTs ? Math.min(0.05, (ts - lastTs) / 1000) : 0.016;
    if (!once && ts - lastTs < 28) { schedule(); return; } // ~35 кадров в секунду хватает
    lastTs = ts; time += dt;
    ctx.clearRect(0, 0, W, H);
    if (cfg.scene !== 'none') {
      if (tint) ctx.drawImage(tint, 0, 0, W, H);
      for (const s of sys) { if (!reduced()) s.update(dt); s.draw(); }
    }
    if (!once) schedule();
  }
  function schedule() {
    if (raf || !cv || document.hidden || reduced() || cfg.scene === 'none') return;
    raf = requestAnimationFrame(frame);
  }

  window.WeatherFx = {
    start(canvas) {
      cv = canvas; ctx = cv.getContext('2d');
      new ResizeObserver(() => resize()).observe(cv);
      document.addEventListener('visibilitychange', () => { lastTs = 0; schedule(); });
      resize(); schedule();
    },
    set(next, str) {
      cfg = { ...cfg, ...(next || {}) };
      if (str) strength = clamp(Number(str) || 2, 1, 3);
      spriteCache.clear();
      build(); lastTs = 0;
      if (cv) frame(performance.now(), true);
      schedule();
    },
    get scene() { return cfg.scene; },
    // для проверки: прокрутить анимацию на sec секунд и нарисовать кадр
    _advance(sec) { for (let i = 0; i < sec * 30; i++) { time += 1 / 30; for (const s of sys) s.update(1 / 30); } frame(performance.now(), true); }
  };
})();
