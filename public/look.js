'use strict';
// Gemeinsames Aussehen von Startseite und Event: Countdown-Ziffern, Klangbalken, Silvesterhimmel
const Look = (() => {
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const COLORS = ['#f6cd74', '#fff0c9', '#ff6a5c', '#7fe3d2', '#ffa7c8', '#9db8ff'];
  const rand = (a, b) => a + Math.random() * (b - a);
  const pick = a => a[Math.floor(Math.random() * a.length)];
  function fit(cv) {
    const d = Math.min(devicePixelRatio || 1, 2), w = cv.clientWidth, h = cv.clientHeight;
    if (cv.width !== Math.round(w * d) || cv.height !== Math.round(h * d)) { cv.width = Math.round(w * d); cv.height = Math.round(h * d); }
    const g = cv.getContext('2d'); g.setTransform(d, 0, 0, d, 0, 0);
    return { g, w, h };
  }

  /* Feuerwerk: jede Explosion ist eine Formel über die Zeit, darum bleibt es auch am Tablet flüssig */
  class Fireworks {
    constructor(cv) { this.cv = cv; this.rockets = []; this.bursts = []; this.pause = 0.4; this.every = 0; this.last = 0; this.on = false; }
    explode(x, y, size) {
      const kind = pick(['kugel', 'kugel', 'weide', 'ring']);
      const n = kind === 'ring' ? 34 : kind === 'weide' ? 60 : 84;
      const parts = [];
      for (let i = 0; i < n; i++) {
        const a = kind === 'ring' ? i / n * Math.PI * 2 : rand(0, Math.PI * 2);
        const v = kind === 'ring' ? 1 : Math.sqrt(Math.random()) * rand(0.85, 1.1);
        parts.push([Math.cos(a) * v, Math.sin(a) * v]);
      }
      const color = kind === 'weide' ? COLORS[0] : pick(COLORS);
      this.bursts.push({ x, y, size, parts, t: 0, life: kind === 'weide' ? 2.6 : 1.7, tail: kind === 'weide' ? 0.32 : 0.13, fall: kind === 'weide' ? 0.55 : 0.3, color, core: pick(COLORS) });
    }
    launch(w, h) {
      const size = Math.min(h * rand(0.3, 0.48), w * 0.3);
      this.rockets.push({ x: rand(w * 0.06, w * 0.94), y0: h, y1: h * rand(0.16, 0.5), t: 0, d: rand(0.7, 1.1), size, bend: rand(-0.06, 0.06) * w });
    }
    drawBurst(g, b) {
      const at = t => { const s = (1 - Math.exp(-2.6 * t)) * b.size; return [s, b.fall * b.size * t * t * 0.5]; };
      const [s, f] = at(b.t), [s0, f0] = at(Math.max(0, b.t - b.tail));
      const left = 1 - b.t / b.life;
      g.lineCap = 'round'; g.lineWidth = Math.max(1.1, b.size / 75);
      for (const [from, to, col] of [[0, 0.68, b.color], [0.68, 1, b.core]]) {
        g.globalAlpha = Math.pow(left, 0.8); g.strokeStyle = col; g.beginPath();
        for (let i = Math.floor(from * b.parts.length); i < to * b.parts.length; i++) {
          const [px, py] = b.parts[i];
          if (left < 0.45 && Math.random() < 0.35 && !calm.matches) continue; // Glitzern beim Verglühen
          g.moveTo(b.x + px * s0, b.y + py * s0 + f0); g.lineTo(b.x + px * s, b.y + py * s + f);
        }
        g.stroke();
      }
      if (b.t < 0.35) {
        const r = b.size * 0.9, gl = g.createRadialGradient(b.x, b.y, 0, b.x, b.y, r);
        gl.addColorStop(0, b.color); gl.addColorStop(1, 'transparent');
        g.globalAlpha = 0.45 * (1 - b.t / 0.35); g.fillStyle = gl; g.fillRect(b.x - r, b.y - r, 2 * r, 2 * r);
      }
    }
    frame(dt) {
      const { g, w, h } = fit(this.cv);
      g.globalCompositeOperation = 'source-over'; g.clearRect(0, 0, w, h);
      if (!w) return;
      g.globalCompositeOperation = 'lighter';
      if (this.every) { this.pause -= dt; if (this.pause <= 0) { this.launch(w, h); this.pause = this.every * rand(0.5, 1.5); } }
      this.rockets = this.rockets.filter(r => {
        r.t += dt;
        const at = t => { const k = Math.min(1, t / r.d), e = 1 - (1 - k) * (1 - k); return [r.x + r.bend * e, r.y0 + (r.y1 - r.y0) * e]; };
        const p = at(r.t);
        if (r.t >= r.d) { this.explode(p[0], p[1], r.size); return false; }
        const q = at(Math.max(0, r.t - 0.12));
        g.globalAlpha = 0.8; g.strokeStyle = '#ffdf9a'; g.lineWidth = 1.6; g.beginPath(); g.moveTo(...q); g.lineTo(...p); g.stroke();
        return true;
      });
      this.bursts = this.bursts.filter(b => { b.t += dt; if (b.t >= b.life) return false; this.drawBurst(g, b); return true; });
      g.globalAlpha = 1;
    }
    still() { // für Geräte mit reduzierter Bewegung: ein ruhiges Bild
      this.bursts = []; const { g, w, h } = fit(this.cv); g.clearRect(0, 0, w, h);
      for (const [x, y] of [[0.62, 0.35], [0.83, 0.45], [0.94, 0.24]]) { this.explode(w * x, h * y, h * 0.3); const b = this.bursts.at(-1); b.t = 0.5; this.drawBurst(g, b); }
      g.globalAlpha = 1; this.bursts = [];
    }
  }

  /* Dächer eines Ortes bei Nacht, in der Farbe der Seite */
  function town(cv, color) {
    const { g, w, h } = fit(cv);
    g.clearRect(0, 0, w, h);
    let seed = 7; const r = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    g.fillStyle = '#fff3d6';
    for (let i = 0; i < w * h / 4200; i++) { g.globalAlpha = 0.2 + r() * 0.6; const s = r() < 0.12 ? 1.8 : 1; g.fillRect(r() * w, r() * h * 0.75, s, s); }
    g.globalAlpha = 1; g.fillStyle = color;
    const u = Math.min(h * 0.2, 58), lights = [], church = w * 0.7;
    for (let x = -10; x < w;) {
      const bw = u * (0.75 + r() * 0.8), bh = u * (0.42 + r() * 0.5), top = h - bh, roof = u * (0.22 + r() * 0.25);
      g.fillRect(x, top, bw + 1, bh);
      g.beginPath();
      if (r() < 0.6) { g.moveTo(x - 2, top + 1); g.lineTo(x + bw / 2, top - roof); g.lineTo(x + bw + 2, top + 1); }
      else { g.moveTo(x - 2, top + 1); g.lineTo(x + bw * 0.2, top - roof * 0.8); g.lineTo(x + bw * 0.8, top - roof * 0.8); g.lineTo(x + bw + 2, top + 1); }
      g.fill();
      if (r() < 0.45) g.fillRect(x + bw * 0.68, top - roof, u * 0.09, roof);
      const cols = Math.max(2, Math.floor(bw / (u * 0.27)));
      for (let c = 0; c < cols; c++) for (let l = 0; l < 2; l++) if (r() < 0.45) lights.push([x + (c + 0.5) * bw / cols - u * 0.045, top + u * (0.12 + l * 0.24)]);
      x += bw;
    }
    const cw = u * 0.42, ct = h - u * 1.55; // Kirchturm mit Zwiebelhaube
    g.fillRect(church, ct, cw, u * 1.55);
    g.beginPath(); g.moveTo(church - 3, ct + 1);
    g.bezierCurveTo(church - u * 0.12, ct - u * 0.3, church + cw * 0.42, ct - u * 0.3, church + cw * 0.44, ct - u * 0.6);
    g.lineTo(church + cw * 0.56, ct - u * 0.6);
    g.bezierCurveTo(church + cw * 0.58, ct - u * 0.3, church + cw + u * 0.12, ct - u * 0.3, church + cw + 3, ct + 1); g.fill();
    g.fillRect(church + cw / 2 - 1, ct - u * 0.82, 2, u * 0.3); g.fillRect(church + cw / 2 - u * 0.06, ct - u * 0.74, u * 0.12, 2);
    g.fillStyle = '#ffc861';
    for (const [x, y] of lights) if (y < h - 6 && (x < church - 6 || x > church + cw)) { g.globalAlpha = 0.55 + r() * 0.45; g.fillRect(x, y, u * 0.09, u * 0.12); }
    g.globalAlpha = 1; g.beginPath(); g.arc(church + cw / 2, ct + u * 0.2, u * 0.1, 0, 7); g.fill();
  }

  /* Klangbalken: bewegen sich nur, wenn wirklich Musik läuft */
  function bars(cv, color, t, level) {
    const { g, w, h } = fit(cv);
    g.clearRect(0, 0, w, h); g.fillStyle = color;
    const step = w < 700 ? 13 : 20, max = Math.min(h * 0.27, 84);
    for (let i = 0, x = 0; x < w; i++, x += step) {
      const v = 0.5 + 0.24 * Math.sin(i * 0.55 + t * 3.1) + 0.16 * Math.sin(i * 1.7 - t * 4.3) + 0.1 * Math.sin(i * 0.21 + t * 1.3);
      const bh = 7 + max * v * level * (0.45 + 0.55 * Math.sin(i * 0.13 + 1.2) ** 2);
      g.fillRect(x, h - bh, step - 4, bh);
    }
    g.fillRect(0, h - 5, w, 6);
  }

  function hero(el) {
    const fx = document.createElement('canvas'), edge = document.createElement('canvas');
    fx.className = 'fx'; edge.className = 'edge'; el.prepend(fx, edge);
    const works = new Fireworks(fx);
    let night = document.body.classList.contains('silvester'), playing = false, level = 0.3, last = 0, dirty = true, t = 0;
    const pageColor = () => getComputedStyle(document.body).getPropertyValue('--seite').trim();
    function loop(now) {
      requestAnimationFrame(loop);
      const dt = Math.min(0.05, (now - last) / 1000);
      if (now - last < 15) return;
      last = now;
      if (night) {
        if (dirty) { town(edge, pageColor()); if (calm.matches) works.still(); dirty = false; }
        if (!calm.matches) works.frame(dt);
      } else {
        const goal = playing ? 1 : 0.3, moving = Math.abs(goal - level) > 0.01;
        if (dirty || moving || (playing && !calm.matches)) {
          level += (goal - level) * (calm.matches ? 1 : Math.min(1, dt * 4)); if (!calm.matches) t += dt;
          if (dirty) { const { g, w, h } = fit(fx); g.clearRect(0, 0, w, h); }
          bars(edge, pageColor(), t, level); dirty = false;
        }
      }
    }
    new ResizeObserver(() => { dirty = true; }).observe(el);
    requestAnimationFrame(loop);
    return {
      night(on) { if (on !== night || on !== document.body.classList.contains('silvester')) { night = on; document.body.classList.toggle('silvester', on); dirty = true; } },
      playing(on) { playing = on; },
      heat(ms) { // je näher am Ende, desto mehr Raketen
        works.every = ms === null ? 5 : ms < -300e3 ? 3 : ms <= 0 ? 0.35 : ms < 60e3 ? 0.8 : ms < 600e3 ? 1.6 : ms < 3600e3 ? 2.8 : 4;
      },
    };
  }

  /* Feuerwerk über die ganze Seite, rund um Mitternacht */
  function overlay(cv) {
    const works = new Fireworks(cv); let until = 0, last = 0, on = false;
    function loop(now) {
      if (performance.now() > until && !works.bursts.length && !works.rockets.length) { on = false; cv.hidden = true; return; }
      if (performance.now() > until) works.every = 0;
      works.frame(Math.min(0.05, (now - last) / 1000)); last = now; requestAnimationFrame(loop);
    }
    const fire = (seconds, every) => {
      if (calm.matches) return;
      until = performance.now() + seconds * 1000; works.every = every;
      if (!on) { on = true; works.pause = 0; cv.hidden = false; last = performance.now(); requestAnimationFrame(loop); }
    };
    fire.stop = () => { until = 0; works.rockets = []; works.bursts = []; cv.hidden = true; };
    return fire;
  }

  function digits(sec) {
    const d = Math.floor(sec / 86400), h = Math.floor(sec / 3600) % 24, m = Math.floor(sec / 60) % 60, s = sec % 60;
    const unit = (n, one, many, len = 2) => `<span class="u"><span class="n">${[...String(n).padStart(len, '0')].map(x => `<i>${x}</i>`).join('')}</span><small>${n === 1 ? one : many}</small></span>`;
    return { html: (d ? unit(d, 'Tag', 'Tage', 1) : '') + (d || h ? unit(h, 'Stunde', 'Stunden') : '') + unit(m, 'Minute', 'Minuten') + unit(s, 'Sekunde', 'Sekunden'), units: d ? 4 : h ? 3 : 2 };
  }
  // Endet der Countdown zu Neujahr? Dann das Jahr, sonst null
  const newYear = ms => { const d = new Date(ms); return ms && d.getMonth() === 0 && d.getDate() === 1 && d.getHours() === 0 ? d.getFullYear() : null; };
  return { hero, overlay, digits, newYear };
})();
