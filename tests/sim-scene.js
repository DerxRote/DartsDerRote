/* Virtuelle Handykamera vor einer Dartscheibe – für die Tests der Kamera-Zählung.
   Bildet nach, was echte Handykameras tun: Rauschen, Kompressionsblöcke, Mini-Wackler,
   Belichtungs- und Weißabgleich-Sprünge, Lampenflimmern, Schatten von Personen.
   Läuft in Node (require) und im Browser (als Text eingebettet, dann global SimScene). */
(function (root) {
  'use strict';
  const ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];

  function makeRng(seed) {
    let s = seed >>> 0 || 1;
    const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    const gauss = () => { let a = 0; for (let i = 0; i < 4; i++) a += rnd(); return (a - 2) * 1.732; };
    return { rnd, gauss };
  }

  const V = {
    sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
    mul: (a, k) => [a[0] * k, a[1] * k, a[2] * k], dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
    cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
    norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l]; }
  };

  /** Feld an einer Stelle (Einheit: 170 mm) – eigene Rechnung, unabhängig von camera.js */
  function field(x, y) {
    const r = Math.hypot(x, y);
    if (r > 1) return { s: 0, m: 1 };
    if (r <= 6.35 / 170) return { s: 25, m: 2 };
    if (r <= 15.9 / 170) return { s: 25, m: 1 };
    const a = ((Math.atan2(x, y) * 180 / Math.PI + 9) % 360 + 360) % 360;
    const s = ORDER[Math.floor(a / 18)];
    return { s: s, m: r >= 162 / 170 ? 2 : (r >= 99 / 170 && r <= 107 / 170) ? 3 : 1 };
  }

  // Pfeil-Typen (Farben RGB). Maße in Einheiten von 170 mm.
  const STYLES = {
    silber: { point: [200, 200, 205], barrel: [178, 178, 184], shaft: [165, 165, 170], flight: [236, 236, 236] },
    schwarz: { point: [190, 190, 195], barrel: [38, 38, 42], shaft: [24, 24, 26], flight: [20, 20, 22] },
    rot: { point: [195, 195, 200], barrel: [92, 92, 98], shaft: [175, 28, 30], flight: [200, 30, 35] },
    blau: { point: [195, 195, 200], barrel: [110, 110, 116], shaft: [30, 40, 60], flight: [40, 90, 220] }
  };
  const DART = { point: [0, 0.19, 0.0068], barrel: [0.19, 0.48, 0.021], shaft: [0.48, 0.70, 0.014], flight: [0.66, 0.90, 0.10] };

  function createScene(o) {
    const W = o.W || 1280, H = o.H || 720, F = o.F || 0.715 * Math.max(W, H);
    const az = o.az * Math.PI / 180, el = o.el * Math.PI / 180, d = o.dist;
    const pos = [d * Math.sin(az) * Math.cos(el), d * Math.sin(el), d * Math.cos(az) * Math.cos(el)];
    const f = V.norm(V.mul(pos, -1));
    let r = V.norm(V.cross(f, [0, 1, 0])), u = V.cross(r, f);
    const ro = (o.roll || 0) * Math.PI / 180;
    const rr = V.add(V.mul(r, Math.cos(ro)), V.mul(u, Math.sin(ro))), uu = V.sub(V.mul(u, Math.cos(ro)), V.mul(r, Math.sin(ro)));
    r = rr; u = uu;
    const proj = (P) => { const q = V.sub(P, pos), z = V.dot(q, f); return [W / 2 + F * V.dot(q, r) / z, H / 2 - F * V.dot(q, u) / z]; };
    const rng = makeRng(o.seed || 7);

    // Grundbild: Scheibe, Zahlenring, Wand; leichte Beleuchtungs-Vignette
    const light = o.light || 1;
    const base = new Float32Array(W * H * 3);
    const colorAt = (x, y) => {
      const rad = Math.hypot(x, y);
      if (rad > 1.42) return [176, 166, 148];
      if (rad > 1) {
        // Zahlenring mit weißen Ziffern-Flecken (vereinfachte Ziffern)
        const a = ((Math.atan2(x, y) * 180 / Math.PI) % 18 + 18) % 18;
        if (rad > 1.08 && rad < 1.22 && Math.abs(a - 9) > 5.5 && Math.abs(a - 9) < 8) return [215, 215, 210];
        return [22, 22, 24];
      }
      const sc = field(x, y);
      if (sc.s === 25) return sc.m === 2 ? [196, 36, 36] : [28, 132, 58];
      const k = ORDER.indexOf(sc.s) % 2 === 0;
      if (sc.m === 1) return k ? [26, 26, 28] : [228, 216, 184];
      return k ? [196, 36, 36] : [28, 132, 58];
    };
    for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
      let a = [0, 0, 0];
      for (const s of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
        const dir = V.add(V.add(f, V.mul(r, (px + s[0] - W / 2) / F)), V.mul(u, -(py + s[1] - H / 2) / F));
        const t = -pos[2] / dir[2];
        a = V.add(a, t > 0 ? colorAt(pos[0] + dir[0] * t, pos[1] + dir[1] * t) : [176, 166, 148]);
      }
      const vig = light * (1 - 0.18 * (((px - W / 2) / W) ** 2 + ((py - H / 2) / H) ** 2) * 2);
      const i = (py * W + px) * 3; base[i] = a[0] / 4 * vig; base[i + 1] = a[1] / 4 * vig; base[i + 2] = a[2] / 4 * vig;
    }
    // Sisal-Struktur der Scheibe: feines festes Muster (bleibt gleich, darf nicht als Pfeil zählen)
    for (let i = 0; i < W * H; i++) { const t = (rng.rnd() - 0.5) * 10; base[i * 3] += t; base[i * 3 + 1] += t; base[i * 3 + 2] += t; }

    function drawDart(img, dt, wobble) {
      const st = STYLES[dt.style || 'silber'];
      const tip = [dt.x, dt.y, 0];
      const ax = V.norm([dt.tx + (wobble ? wobble[0] : 0), dt.ty + (wobble ? wobble[1] : 0), 1]);
      const s1 = V.norm(V.cross(ax, [0, 1, 0])), s2 = V.cross(ax, s1);
      const put = (P, col, shade) => {
        const q = proj(P), x = Math.round(q[0] - 0.5), y = Math.round(q[1] - 0.5);
        if (x < 0 || y < 0 || x >= W || y >= H) return;
        const i = (y * W + x) * 3; img[i] = col[0] * shade; img[i + 1] = col[1] * shade; img[i + 2] = col[2] * shade;
      };
      if (o.shadow !== false) {
        const L = V.norm([0.15, 0.9, 1]);
        const hit = new Set();
        for (let s = 0; s < DART.flight[1]; s += 0.003) {
          const P = V.add(tip, V.mul(ax, s)), t = P[2] / L[2], S = [P[0] - L[0] * t, P[1] - L[1] * t, 0];
          const rad = s < 0.48 ? 0.018 : s < 0.66 ? 0.012 : 0.06;
          for (let w = -rad; w <= rad; w += 0.003) {
            const q = proj(V.add(S, [w, 0, 0])), x = Math.round(q[0] - 0.5), y = Math.round(q[1] - 0.5);
            if (x >= 0 && y >= 0 && x < W && y < H) hit.add((y * W + x) * 3);
          }
        }
        for (const i of hit) { img[i] *= 0.72; img[i + 1] *= 0.72; img[i + 2] *= 0.72; }
      }
      for (const part of ['point', 'barrel', 'shaft']) {
        const [a, b, rad] = DART[part], col = st[part];
        for (let s = a; s < b; s += 0.0015) for (let k = 0; k < 16; k++) {
          const g = k / 16 * Math.PI * 2, shade = 0.75 + 0.35 * Math.max(0, Math.cos(g - 0.6)); // Glanzlicht
          for (const q of [rad, rad * 0.5]) put(V.add(V.add(tip, V.mul(ax, s)), V.add(V.mul(s1, Math.cos(g) * q), V.mul(s2, Math.sin(g) * q))), col, shade);
        }
      }
      const [fa, fb, fw] = DART.flight, fc = st.flight;
      for (let s = fa; s < fb; s += 0.0015) {
        const half = 0.02 + (s - fa) / (fb - fa) * (fw - 0.02);
        for (let w = -half; w <= half; w += 0.002) {
          const b0 = V.add(tip, V.mul(ax, s));
          put(V.add(b0, V.mul(s1, w)), fc, 1); put(V.add(b0, V.mul(s2, w)), fc, 0.82);
        }
      }
    }

    // Zustand der Kamera (ändert sich von Bild zu Bild)
    const cam = { jx: 0, jy: 0, nudgeX: 0, nudgeY: 0, gain: 1, wb: [1, 1, 1], t: 0, targetGain: 1 };

    /**
     * Ein Kamerabild aufnehmen und auf den Auswerte-Ausschnitt verkleinern (wie drawImage, bilinear).
     * scene: { darts:[], hand: bool (Person/Hand vor Scheibe), shadow: 0..1 (Personenschatten), wobble }
     */
    function capture(roi, scene, fx) {
      fx = fx || {};
      const img = Float32Array.from(base);
      if (scene.shadowPerson) {
        // weicher Schatten einer Person, die seitlich vor der Scheibe steht
        const cx = W * scene.shadowPerson.x, sw = W * 0.25;
        for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
          const t = Math.max(0, 1 - Math.abs(px - cx) / sw);
          if (t > 0) { const k = 1 - 0.35 * t * t; const i = (py * W + px) * 3; img[i] *= k; img[i + 1] *= k; img[i + 2] *= k; }
        }
      }
      (scene.darts || []).forEach((dt, i) => drawDart(img, dt, scene.wobble && i === scene.darts.length - 1 ? scene.wobble : null));
      if (scene.hand) {
        for (let py = Math.floor(H * 0.15); py < H; py++) for (let px = Math.floor(W * 0.4); px < Math.floor(W * 0.7); px++) {
          const i = (py * W + px) * 3; img[i] = 150; img[i + 1] = 105; img[i + 2] = 85;
        }
      }
      // Kamera-Effekte
      cam.t++;
      const jit = fx.jitter === undefined ? 0.35 : fx.jitter;
      cam.jx = rng.gauss() * jit; cam.jy = rng.gauss() * jit;
      if (fx.nudge) { cam.nudgeX += fx.nudge[0]; cam.nudgeY += fx.nudge[1]; }
      if (fx.gainStep) cam.targetGain *= fx.gainStep;
      cam.gain += (cam.targetGain - cam.gain) * 0.35;
      if (fx.wbStep) cam.wb = cam.wb.map((v, i) => v * fx.wbStep[i]);
      const noise = fx.noise === undefined ? 4 : fx.noise;
      const flick = fx.flicker === undefined ? 0.02 : fx.flicker;
      const out = new Uint8ClampedArray(roi.w * roi.h * 4);
      const kx = roi.sw / roi.w, ky = roi.sh / roi.h;
      const phase = cam.t * 1.7;
      // Blockrauschen (Video-Kompression): je 8×8 Ausschnitt-Pixel ein kleiner Versatz
      const bw = Math.ceil(roi.w / 8), bh = Math.ceil(roi.h / 8), blocks = new Float32Array(bw * bh);
      for (let i = 0; i < blocks.length; i++) blocks[i] = rng.gauss() * (fx.blocks === undefined ? 1.5 : fx.blocks);
      for (let y = 0; y < roi.h; y++) {
        const fl = 1 + flick * Math.sin(phase + y * 0.05);
        for (let x = 0; x < roi.w; x++) {
          const sx = roi.sx + (x + 0.5) * kx - 0.5 + cam.jx + cam.nudgeX, sy = roi.sy + (y + 0.5) * ky - 0.5 + cam.jy + cam.nudgeY;
          const x0 = Math.max(0, Math.min(W - 2, Math.floor(sx))), y0 = Math.max(0, Math.min(H - 2, Math.floor(sy)));
          const ax = Math.min(1, Math.max(0, sx - x0)), ay = Math.min(1, Math.max(0, sy - y0));
          const o4 = (y * roi.w + x) * 4, bn = blocks[(y >> 3) * bw + (x >> 3)];
          for (let c = 0; c < 3; c++) {
            const i00 = (y0 * W + x0) * 3 + c, i10 = i00 + 3, i01 = i00 + W * 3, i11 = i01 + 3;
            const v = (img[i00] * (1 - ax) + img[i10] * ax) * (1 - ay) + (img[i01] * (1 - ax) + img[i11] * ax) * ay;
            out[o4 + c] = v * cam.gain * cam.wb[c] * fl + rng.gauss() * noise + bn;
          }
          out[o4 + 3] = 255;
        }
      }
      return out;
    }

    return { W, H, proj, capture, field, calib: () => [[0, 1], [1, 0], [0, -1], [-1, 0]].map((p) => proj([p[0], p[1], 0])), rng };
  }

  const api = { createScene, field, STYLES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SimScene = api;
})(typeof window !== 'undefined' ? window : globalThis);
