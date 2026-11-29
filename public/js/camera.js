/* Darts Counter – Kamera-Zählung.
   Die Handykamera schaut auf die Scheibe. Nach einer Kalibrierung (4 Punkte antippen) vergleicht
   die App jedes Bild mit dem Bild vor dem Wurf. Ein neuer Pfeil ist ein neuer, länglicher Fleck;
   seine Spitze wird über die Kalibrierung in ein Feld der Scheibe umgerechnet und eingetragen.
   Alles passiert nur in diesem Browser: Es wird kein Bild gespeichert oder verschickt.

   Aufbau:
   - Geometrie: Homographie (Scheibe ↔ Kamerabild) und Feld-Bestimmung
   - Detector: reine Bildverarbeitung auf RGBA-Pixeln (ohne DOM, auch in Tests nutzbar)
   - UI: Kamera-Knopf, Kalibrier-Ansicht, Verbindung zur App über DartCam.attach() */
(function (root) {
  'use strict';

  // ================================================================ Geometrie

  /** Reihenfolge der Zahlen im Uhrzeigersinn, oben beginnend. */
  const ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
  /** Radien (Normmaße in mm) geteilt durch den Außenrand des Doppelrings (170 mm). */
  const RAD = { bullIn: 6.35 / 170, bull: 15.9 / 170, tripleIn: 99 / 170, tripleOut: 107 / 170, doubleIn: 162 / 170, doubleOut: 1 };
  /** Kalibrierpunkte: Außenkante Doppelring mittig bei 20 (oben), 6 (rechts), 3 (unten), 11 (links). x nach rechts, y nach oben. */
  const CAL_BOARD = [[0, 1], [1, 0], [0, -1], [-1, 0]];
  const CAL_NAMES = ['20', '6', '3', '11'];
  const CAL_WHERE = ['oben', 'rechts', 'unten', 'links'];

  function solve(A, b) {
    const n = b.length;
    const M = A.map((row, i) => row.concat([b[i]]));
    for (let c = 0; c < n; c++) {
      let p = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      if (Math.abs(M[p][c]) < 1e-12) return null;
      const t = M[c]; M[c] = M[p]; M[p] = t;
      for (let r = 0; r < n; r++) {
        if (r === c) continue;
        const f = M[r][c] / M[c][c];
        for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
      }
    }
    return M.map((row, i) => row[n] / row[i]);
  }

  /** Homographie aus 4 Punktpaaren: bildet src[i] auf dst[i] ab. Ergebnis als Zeilen-Array mit 9 Werten. */
  function homography(src, dst) {
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const x = src[i][0], y = src[i][1], u = dst[i][0], v = dst[i][1];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
    }
    const h = solve(A, b);
    return h ? h.concat([1]) : null;
  }
  function project(H, x, y) {
    const w = H[6] * x + H[7] * y + H[8];
    return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
  }
  function invert(H) {
    const a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7], i = H[8];
    const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
    const det = a * A + b * B + c * C;
    if (Math.abs(det) < 1e-15) return null;
    return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det,
      B / det, (a * i - c * g) / det, -(a * f - c * d) / det,
      C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
  }
  /** H2 · H1 (erst H1, dann H2) */
  function compose(H2, H1) {
    const r = [];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      let s = 0;
      for (let k = 0; k < 3; k++) s += H2[i * 3 + k] * H1[k * 3 + j];
      r.push(s);
    }
    return r;
  }

  /** Feld an einer Stelle der Scheibe (Einheit: Radius bis Außenkante Doppel). Ergebnis {s, m} wie im Zähler. */
  function scoreAt(x, y) {
    const r = Math.hypot(x, y);
    if (r > RAD.doubleOut) return { s: 0, m: 1 };
    if (r <= RAD.bullIn) return { s: 25, m: 2 };
    if (r <= RAD.bull) return { s: 25, m: 1 };
    let ang = Math.atan2(x, y) * 180 / Math.PI; // 0° = oben, im Uhrzeigersinn
    ang = ((ang + 9) % 360 + 360) % 360;
    const s = ORDER[Math.floor(ang / 18) % 20];
    const m = r >= RAD.doubleIn ? 2 : (r >= RAD.tripleIn && r <= RAD.tripleOut) ? 3 : 1;
    return { s: s, m: m };
  }

  /** Richtung (in Scheiben-Koordinaten), aus der die Kamera schaut, und wie schräg sie steht.
      Der Teil der Scheibe, der näher an der Kamera ist, erscheint im Bild größer. */
  function cameraDirection(H) {
    let bx = 0, by = 0, sum = 0, mx = 0, mn = Infinity;
    const N = 16;
    for (let k = 0; k < N; k++) {
      const a = k / N * Math.PI * 2, x = Math.sin(a) * 0.8, y = Math.cos(a) * 0.8;
      const w = H[6] * x + H[7] * y + H[8];
      const det = Math.abs((H[0] * (H[4] * H[8] - H[5] * H[7]) - H[1] * (H[3] * H[8] - H[5] * H[6]) + H[2] * (H[3] * H[7] - H[4] * H[6])) / (w * w * w));
      bx += det * Math.sin(a); by += det * Math.cos(a); sum += det;
      mx = Math.max(mx, det); mn = Math.min(mn, det);
    }
    const len = Math.hypot(bx, by) || 1;
    return { x: bx / len, y: by / len, ratio: mn > 0 ? mx / mn : 1 };
  }

  /**
   * Schätzt aus der Kalibrierung, wo die Kamera steht (Annahme: Bildmitte = optische Achse, quadratische Pixel,
   * wie bei Handykameras üblich). Ergebnis in Scheiben-Einheiten: foot = Punkt der Scheibenebene unter der Kamera,
   * height = Abstand der Kamera zur Scheibenebene. null, wenn die Kamera fast frontal steht (dann nicht bestimmbar).
   */
  function estimateCamera(Hv, vw, vh, focal) {
    const T = [1, 0, -vw / 2, 0, 1, -vh / 2, 0, 0, 1];
    const M = compose(T, Hv);
    const h11 = M[0], h12 = M[1], h13 = M[2], h21 = M[3], h22 = M[4], h23 = M[5], h31 = M[6], h32 = M[7], h33 = M[8];
    const c1 = -(h31 * h32), c2 = h32 * h32 - h31 * h31;
    let f2 = null;
    const scale = Math.abs(h33) * Math.abs(h33) / (vw * vw);
    if (Math.abs(c2) >= Math.abs(c1) && Math.abs(c2) > 1e-6 * scale) f2 = (h11 * h11 + h21 * h21 - h12 * h12 - h22 * h22) / c2;
    else if (Math.abs(c1) > 1e-6 * scale) f2 = (h11 * h12 + h21 * h22) / c1;
    // Die Brennweite aus nur 4 Punkten ist sehr empfindlich gegen ungenaues Antippen.
    // Handy-Hauptkameras haben fast alle ca. 65–75° Bildwinkel; diesen Wert nehmen wir als Anker.
    const prior = focal || 0.72 * Math.max(vw, vh);
    let f = prior;
    if (f2 && f2 > 0) { const fd = Math.sqrt(f2); if (fd > prior * 0.6 && fd < prior * 1.6) f = Math.sqrt(fd * prior); }
    let r1 = [h11 / f, h21 / f, h31], r2 = [h12 / f, h22 / f, h32], t = [h13 / f, h23 / f, h33];
    let lam = 2 / (Math.hypot(r1[0], r1[1], r1[2]) + Math.hypot(r2[0], r2[1], r2[2]));
    if (t[2] < 0) lam = -lam; // Scheibe liegt vor der Kamera
    r1 = r1.map((x) => x * lam); r2 = r2.map((x) => x * lam); t = t.map((x) => x * lam);
    const r3 = [r1[1] * r2[2] - r1[2] * r2[1], r1[2] * r2[0] - r1[0] * r2[2], r1[0] * r2[1] - r1[1] * r2[0]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const C = [-dot(r1, t), -dot(r2, t), -dot(r3, t)];
    return { foot: [C[0], C[1]], height: Math.abs(C[2]), focal: f };
  }

  // ================================================================ Bildverarbeitung

  const DEFAULTS = {
    stableFrames: 2,   // so viele ruhige Bilder hintereinander, bevor ausgewertet wird
    minDart: 0.0016,   // kleinster Pfeil (Pixel), Anteil an (Scheibenradius in Pixeln)²
    maxDart: 0.3,      // größer = Hand/Person/Licht, kein Pfeil
    motion: 0.004,     // Unruhe zwischen zwei Bildern, ab der „Bewegung“ gilt (Rauschen bleibt deutlich darunter)
    maskRadius: 1.22,  // ausgewertet wird nur die Scheibe plus etwas Rand (für „daneben“)
    blockedEvals: 4,   // so oft hintereinander „stark verändert, aber ruhig“ → Bild gilt als neu (z. B. Licht an)
    maxShift: 3,       // so viele Pixel darf das ganze Bild verrutschen (Stativ angestoßen, Bildstabilisierung)
    minWidthMm: 1.2,   // dünner ist kein Pfeil, sondern z. B. ein flimmernder Draht
    minLengthMm: 12
  };

  /**
   * Erkennt neue Pfeile in einer Bildfolge (RGBA-Ausschnitt um die Scheibe).
   * Robust gegen das, was echte Handykameras tun:
   * - Rauschen: Bilder werden geglättet, die Schwelle passt sich dem gemessenen Rauschen an,
   *   verglichen wird der Mittelwert aus zwei ruhigen Bildern.
   * - Mini-Wackler/Bildstabilisierung: Das ganze Bild darf um einige Pixel verrutschen (wird gesucht),
   *   und jedes Pixel darf mit seinen Nachbarn verglichen werden (halbe Pixel, Kanten).
   * - Belichtung und Weißabgleich: Helligkeit wird je Farbkanal angeglichen.
   * - Zufällige Flecken: Ein Pfeil muss lang und breit genug sein, zur Blickrichtung der Kamera
   *   passen und in zwei Bildern hintereinander an derselben Stelle erscheinen.
   */
  class Detector {
    constructor(w, h, Hroi, opts) {
      this.w = w; this.h = h; this.H = Hroi; this.Hinv = invert(Hroi);
      this.o = Object.assign({}, DEFAULTS, opts || {});
      const c = project(Hroi, 0, 0);
      let rs = 0;
      for (const p of CAL_BOARD) { const q = project(Hroi, p[0], p[1]); rs += Math.hypot(q[0] - c[0], q[1] - c[1]); }
      this.rpx = rs / 4;
      this.mmPx = 170 / this.rpx;
      const a = this.rpx * this.rpx;
      this.minDart = Math.max(14, this.o.minDart * a);
      this.maxDart = this.o.maxDart * a;
      this.motionPx = Math.max(25, this.o.motion * a);
      this.cam = cameraDirection(Hroi);
      this.foot = this.o.foot || null; // auch bei fast frontaler Kamera: die Richtung zur Kamera hilft trotzdem, die Spitze zu finden
      const Hi = this.Hinv, mr2 = this.o.maskRadius * this.o.maskRadius, m = this.o.maxShift + 1;
      this.mask = new Uint8Array(w * h);
      const idx = [];
      for (let y = m; y < h - m; y++) for (let x = m; x < w - m; x++) {
        const q = project(Hi, x + 0.5, y + 0.5);
        if (q[0] * q[0] + q[1] * q[1] <= mr2) { this.mask[y * w + x] = 1; idx.push(y * w + x); }
      }
      this.idx = Int32Array.from(idx);
      this.sample = this.idx.filter((v, i) => i % 5 === 0);
      this.grid = this.idx.filter((v) => (v % w) % 3 === 0 && ((v / w) | 0) % 3 === 0);
      this.bin = new Uint8Array(w * h);
      this.tmp = new Uint16Array(w * h);
      this.reset();
    }

    reset() {
      this.cur = null; this.prev = null; this.ref = null; this.empty = null;
      this.hasRef = false; this.stable = 0; this.state = 'armed'; this.blocked = 0; this.unclear = 0;
      this.since = 0; this.pending = null; this.last = null;
      this.noise = 3; this.T = 24;
      this.stats = { motion: 0, changed: 0, shift: [0, 0], T: 24, noise: 3, blob: 0, reason: '' };
    }

    /** 3×3-Mittel einer Ebene (src → dst) */
    blur(src, dst) {
      const w = this.w, h = this.h, t = this.tmp;
      for (let y = 0; y < h; y++) {
        const row = y * w;
        t[row] = src[row] * 2 + src[row + 1];
        for (let x = 1; x < w - 1; x++) t[row + x] = src[row + x - 1] + src[row + x] + src[row + x + 1];
        t[row + w - 1] = src[row + w - 2] + src[row + w - 1] * 2;
      }
      for (let y = 0; y < h; y++) {
        const u = (y > 0 ? y - 1 : y) * w, m = y * w, dn = (y < h - 1 ? y + 1 : y) * w;
        for (let x = 0; x < w; x++) dst[m + x] = (t[u + x] + t[m + x] + t[dn + x]) / 9 + 0.5;
      }
      return dst;
    }
    /** Pro Bild nur die geglättete Helligkeit (für die Bewegungsprüfung); Farben erst bei Bedarf. */
    prep(d) {
      const n = this.w * this.h, L = this.lraw || (this.lraw = new Uint8Array(n));
      for (let i = 0, j = 0; i < n; i++, j += 4) L[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
      return { l: this.blur(L, new Uint8Array(n)), d: d };
    }
    /**
     * Mittel aus zwei ruhigen Bildern: Farbkanäle ungeglättet (R, G, B – für die dünne Spitze)
     * und geglättet (r, g, b, l – gegen Rauschen).
     */
    avg(a, b) {
      const n = this.w * this.h, A = a.d, B = (b || a).d;
      const o = { R: new Uint8Array(n), G: new Uint8Array(n), B: new Uint8Array(n), r: new Uint8Array(n), g: new Uint8Array(n), b: new Uint8Array(n), l: new Uint8Array(n) };
      for (let i = 0, j = 0; i < n; i++, j += 4) {
        o.R[i] = (A[j] + B[j] + 1) >> 1; o.G[i] = (A[j + 1] + B[j + 1] + 1) >> 1; o.B[i] = (A[j + 2] + B[j + 2] + 1) >> 1;
      }
      this.blur(o.R, o.r); this.blur(o.G, o.g); this.blur(o.B, o.b);
      for (let i = 0; i < n; i++) o.l[i] = (o.r[i] * 77 + o.g[i] * 150 + o.b[i] * 29) >> 8;
      return o;
    }

    /** Helligkeitsausgleich je Kanal: Faktor, mit dem a an b angeglichen wird (Median der Verhältnisse). */
    gains(a, b) {
      const g = [];
      for (const k of ['r', 'g', 'b']) {
        const A = a[k], B = b[k], rs = [];
        for (let j = 0; j < this.sample.length; j += 3) { const i = this.sample[j]; if (A[i] > 25 && B[i] > 25) rs.push(B[i] / A[i]); }
        rs.sort((x, y) => x - y);
        g.push(rs.length ? Math.max(0.6, Math.min(1.6, rs[rs.length >> 1])) : 1);
      }
      return g;
    }

    /** Wie weit ist das ganze Bild a gegenüber b verrutscht? (ganze Pixel, Helligkeit) */
    shiftOf(a, b, gl, maxShift) {
      const w = this.w, A = a.l, B = b.l, G = this.grid, M = maxShift || this.o.maxShift;
      let best = [0, 0], bestS = Infinity, s0 = 0;
      for (let dy = -M; dy <= M; dy++) for (let dx = -M; dx <= M; dx++) {
        let s = 0;
        const off = dy * w + dx;
        for (let k = 0; k < G.length; k++) { const i = G[k]; s += Math.abs(A[i] * gl - B[i + off]); }
        if (dx === 0 && dy === 0) s0 = s;
        if (s < bestS) { bestS = s; best = [dx, dy]; }
      }
      return bestS < s0 * 0.93 ? best : [0, 0];
    }

    /**
     * Veränderte Pixel von a gegenüber b. Ein Pixel gilt nur als verändert, wenn es um mehr als T
     * außerhalb der Spanne seiner 3×3-Nachbarn in b (nach Verschiebung sh) liegt – in einem Farbkanal.
     * Ergebnis in this.bin, Rückgabe = Anzahl.
     */
    diff(a, b, g, sh, T, lumOnly) {
      const w = this.w, idx = this.idx, bin = this.bin, off = sh[1] * w + sh[0];
      bin.fill(0);
      const ks = lumOnly ? ['l'] : ['r', 'g', 'b'];
      const gs = lumOnly ? [(g[0] * 77 + g[1] * 150 + g[2] * 29) / 256] : g;
      let n = 0;
      for (let k = 0; k < idx.length; k++) {
        const i = idx[k], j = i + off;
        let hit = false;
        for (let c = 0; c < ks.length && !hit; c++) {
          const A = a[ks[c]], B = b[ks[c]], v = A[i] * gs[c];
          if (Math.abs(v - B[j]) <= T) continue;
          // Spanne der 3×3-Nachbarn: liegt der Wert dazwischen, ist es nur eine Kante, die sich um
          // weniger als ein Pixel verschoben hat (Wackeln), kein neuer Gegenstand
          let lo = B[j], hi = B[j];
          const n8 = [j - 1, j + 1, j - w, j + w, j - w - 1, j - w + 1, j + w - 1, j + w + 1];
          for (let q = 0; q < 8; q++) { const e = B[n8[q]]; if (e < lo) lo = e; else if (e > hi) hi = e; }
          if (v - hi > T || lo - v > T) hit = true;
        }
        // Schatten nicht zählen. Geglättet sieht aber auch eine dünne graue Spitze auf hellem Feld wie Schatten aus,
        // deshalb zusätzlich ungeglättet prüfen: nur wenn beides nach Schatten aussieht, ist es einer.
        if (hit && !lumOnly && this.isShadow(a, b, g, i, j) && this.isShadow(a, b, g, i, j, true)) hit = false;
        if (hit) { bin[i] = 1; n++; }
      }
      return n;
    }

    /** Schatten: gleiche Farbe wie vorher, nur gleichmäßig dunkler (alle Kanäle um denselben Faktor). */
    isShadow(a, b, g, i, j, raw) {
      const r = (raw ? a.R : a.r)[i] * g[0], gg = (raw ? a.G : a.g)[i] * g[1], bb = (raw ? a.B : a.b)[i] * g[2];
      const R = (raw ? b.R : b.r)[j], G = (raw ? b.G : b.g)[j], B = (raw ? b.B : b.b)[j];
      let k = (r + gg + bb) / (R + G + B + 1);
      // auch umgekehrt: Schatten war im Vergleichsbild und ist jetzt weg (Bild gleichmäßig heller)
      if (k > 1.05 && k < 2.2) {
        const k2 = (R + G + B) / (r + gg + bb + 1), tol2 = 8 + 0.06 * Math.max(r, gg, bb);
        return Math.abs(R - k2 * r) < tol2 && Math.abs(G - k2 * gg) < tol2 && Math.abs(B - k2 * bb) < tol2;
      }
      if (k < 0.45 || k > 0.95) return false;
      // ungeglättet strenger: Mischpixel einer grauen Spitze auf cremefarbenem Feld sehen fast wie Schatten aus,
      // haben aber nicht dasselbe Farbverhältnis
      const tol = raw ? 6 + 0.035 * Math.max(R, G, B) : 8 + 0.06 * Math.max(R, G, B);
      return Math.abs(r - k * R) < tol && Math.abs(gg - k * G) < tol && Math.abs(bb - k * B) < tol;
    }

    /** Einzelne verstreute Pixel entfernen (braucht ≥ 2 veränderte Nachbarn), Rest zählen. */
    clean() {
      const w = this.w, src = this.bin, out = new Uint8Array(src.length);
      let n = 0;
      const idx = this.idx;
      for (let k = 0; k < idx.length; k++) {
        const i = idx[k];
        if (!src[i]) continue;
        const s = src[i - 1] + src[i + 1] + src[i - w] + src[i + w] + src[i - w - 1] + src[i - w + 1] + src[i + w - 1] + src[i + w + 1];
        if (s >= 2) { out[i] = 1; n++; }
      }
      this.bin = out;
      return n;
    }

    /** Rauschen schätzen (mittlere Abweichung zweier ruhiger Bilder) und Schwelle daraus ableiten. */
    learnNoise(a, b) {
      const S = this.sample, A = a.l, B = b.l, hist = new Uint32Array(256);
      for (let k = 0; k < S.length; k++) hist[Math.abs(A[S[k]] - B[S[k]])]++;
      let acc = 0, med = 0;
      for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= S.length / 2) { med = v; break; } }
      this.noise = this.noise * 0.8 + Math.max(0.5, med) * 0.2;
      this.T = Math.max(16, Math.min(48, 10 + 5 * this.noise));
    }

    setReference(p) { this.ref = p; this.hasRef = true; this.blocked = 0; }
    setEmpty(p) { this.empty = p; this.since = 0; }
    rebaseSoon(boardEmpty) { this.hasRef = false; this.state = 'armed'; this.blocked = 0; this.pending = null; if (boardEmpty) this.since = 0; }
    waitForPull() { this.state = 'waitPull'; this.pending = null; }
    resume() { if (this.state === 'waitPull') this.state = 'armed'; }

    /**
     * Ein neues Bild (RGBA, w×h). Ereignisse: {type:'ready'}, {type:'motion'}, {type:'dart', x, y, board, score},
     * {type:'pulled'}, {type:'removed'}, {type:'blocked'}, {type:'rebased'}; sonst null.
     */
    feed(d) {
      const p = this.prep(d);
      this.prev = this.cur; this.cur = p;
      if (!this.prev) return null;
      // Bewegung zwischen zwei Bildern (nur Helligkeit, mit Nachbar-Toleranz und Entrauschen)
      const gm = [1, 1, 1];
      // Handy zittert minimal (Stativ, Bildstabilisierung): ganze Pixel Versatz vorher ausgleichen
      const msh = this.shiftOf(p, this.prev, 1, 2);
      this.diff(p, this.prev, gm, msh, this.T * 1.15, true);
      let motion = this.clean();
      // Feine helle Linien (Ziffern, Drähte) flackern bei kleinsten Wacklern an einzelnen Stellen.
      // Echte Bewegung (Hand, zitternder Pfeil) ist dagegen ein zusammenhängender Fleck: nur solche zählen.
      if (motion > this.motionPx) motion = this.components().reduce((s, c) => s + (c.n >= 12 ? c.n : 0), 0);
      this.stats.motion = motion;
      if (motion > this.motionPx) { this.stable = 0; if (motion > this.motionPx * 3) this.pending = null; return { type: 'motion', n: motion }; }
      this.learnNoise(p, this.prev);
      this.stats.T = this.T; this.stats.noise = this.noise;
      this.stable++;
      if (!this.hasRef) {
        if (this.stable >= this.o.stableFrames) {
          const now = this.avg(p, this.prev);
          this.setReference(now);
          if (!this.empty || this.since === 0) this.setEmpty(now);
          return { type: 'ready' };
        }
        return null;
      }
      const due = this.stable >= this.o.stableFrames && (this.stable <= this.o.stableFrames + 2 || this.stable % 6 === 0 || this.pending);
      if (!due) return null;
      return this.evaluate(this.avg(p, this.prev));
    }

    evaluate(now) {
      const g = this.gains(now, this.ref);
      const sh = this.shiftOf(now, this.ref, (g[0] * 77 + g[1] * 150 + g[2] * 29) / 256);
      this.stats.shift = sh;
      this.diff(now, this.ref, g, sh, this.T, false);
      const n = this.clean();
      this.stats.changed = n; this.stats.blob = 0;
      if (this.keepBin) this.evalBin = Uint8Array.from(this.bin); // für die Diagnose-Ansicht
      const comps = this.components();
      const total = comps.reduce((s, c) => s + c.n, 0);

      if (this.state === 'waitPull') {
        if (total >= this.minDart * 1.5 && total <= this.maxDart) { this.setReference(now); this.setEmpty(now); this.state = 'armed'; return { type: 'pulled', n: total }; }
        if (total < this.minDart * 0.5) this.setReference(now); // Licht nachführen, Pfeile stecken noch
        return null;
      }
      if (total < this.minDart) {
        this.pending = null; this.unclear = 0;
        this.setReference(now); if (this.since === 0) this.setEmpty(now);
        this.stats.reason = 'ruhig';
        return null;
      }
      if (total > this.maxDart) {
        this.pending = null;
        this.blocked++;
        this.stats.reason = 'verdeckt';
        if (this.blocked >= this.o.blockedEvals) { this.setReference(now); return { type: 'rebased', n: total }; }
        return { type: 'blocked', n: total };
      }
      const cand = this.candidate(comps, now, sh);
      if (!cand) {
        this.pending = null;
        this.unclear++;
        if (this.unclear >= 3) { this.unclear = 0; this.setReference(now); if (this.since === 0) this.setEmpty(now); }
        return null;
      }
      if (cand.removed) {
        this.pending = null; this.unclear = 0;
        this.setReference(now);
        this.since = Math.max(0, this.since - 1);
        if (this.empty) {
          this.diff(now, this.empty, this.gains(now, this.empty), [0, 0], this.T, false);
          if (this.clean() < this.minDart) this.since = 0;
        }
        if (this.since === 0) this.setEmpty(now);
        return { type: 'removed', n: total };
      }
      // Bestätigung: derselbe Pfeil muss im nächsten ruhigen Bild wieder an derselben Stelle sein
      const P = this.pending;
      if (!P || Math.hypot(P.x - cand.x, P.y - cand.y) > Math.max(6 / this.mmPx, 2.5) || cand.n < P.n * 0.5 || cand.n > P.n * 2) {
        this.pending = cand;
        this.stats.reason = 'prüfe';
        return null;
      }
      this.pending = null; this.unclear = 0;
      this.setReference(now);
      this.since++;
      const x = (P.x + cand.x) / 2, y = (P.y + cand.y) / 2;
      const b = project(this.Hinv, x, y);
      const ev = { type: 'dart', x: x, y: y, board: b, score: scoreAt(b[0], b[1]), n: cand.n, method: cand.method };
      this.last = ev;
      this.stats.reason = 'Pfeil';
      return ev;
    }

    components() {
      const w = this.w, h = this.h, bin = this.bin;
      const label = this.label = new Int32Array(w * h), queue = new Int32Array(w * h);
      const comps = [];
      let id = 0;
      const idx = this.idx;
      for (let k = 0; k < idx.length; k++) {
        const i = idx[k];
        if (!bin[i] || label[i]) continue;
        id++;
        let qh = 0, qt = 0; queue[qt++] = i; label[i] = id;
        let x0 = w, x1 = 0, y0 = h, y1 = 0, sx = 0, sy = 0;
        while (qh < qt) {
          const p = queue[qh++], px = p % w, py = (p / w) | 0;
          sx += px; sy += py;
          if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py;
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const q = p + dy * w + dx;
            if ((dx || dy) && bin[q] && !label[q]) { label[q] = id; queue[qt++] = q; }
          }
        }
        if (qt >= 4) comps.push({ id: id, n: qt, x0: x0, x1: x1, y0: y0, y1: y1, cx: sx / qt, cy: sy / qt });
      }
      comps.sort((a, b) => b.n - a.n);
      return comps;
    }

    /** Aus den Flecken den neuen Pfeil heraussuchen und prüfen, ob er wie ein Pfeil aussieht. */
    candidate(comps, now, sh) {
      if (!comps.length) return null;
      const main = comps[0], w = this.w, Hi = this.Hinv, foot = this.foot;
      if (main.n < this.minDart * 0.35) { this.stats.reason = 'zu klein'; return null; }
      const keep = new Set([main.id]);
      const bc = (c) => project(Hi, c.cx + 0.5, c.cy + 0.5);
      const mb = bc(main);
      for (const c of comps.slice(1)) {
        if (c.n < 5) break;
        const q = bc(c);
        if (foot) {
          // Teile auf der Linie zur Kamera gehören zum selben Pfeil (dunkler Schaft auf schwarzem Feld lässt Lücken)
          const m = [mb[0] - foot[0], mb[1] - foot[1]], v = [q[0] - foot[0], q[1] - foot[1]];
          const ang = Math.abs(Math.atan2(m[0] * v[1] - m[1] * v[0], m[0] * v[0] + m[1] * v[1]));
          if (ang < 0.08 && Math.abs(Math.hypot(v[0], v[1]) - Math.hypot(m[0], m[1])) < 1.1) keep.add(c.id);
        } else {
          const dx = Math.max(0, main.x0 - c.x1, c.x0 - main.x1), dy = Math.max(0, main.y0 - c.y1, c.y0 - main.y1);
          if (Math.hypot(dx, dy) <= this.rpx * 0.09) keep.add(c.id);
        }
      }
      const label = this.label, xs = [], ys = [];
      for (let k = 0; k < this.idx.length; k++) { const i = this.idx[k]; if (label[i] && keep.has(label[i])) { xs.push(i % w); ys.push((i / w) | 0); } }
      const n = xs.length;
      if (n < this.minDart) { this.stats.reason = 'zu klein'; return null; }
      this.stats.blob = n;

      // Gezogen statt geworfen? Dann sieht es dort jetzt wieder aus wie auf der leeren Scheibe.
      if (this.since > 0 && this.empty) {
        const g = this.gains(now, this.empty), E = this.empty, T = this.T;
        let same = 0;
        for (let k = 0; k < n; k++) {
          const i = ys[k] * w + xs[k];
          if (Math.abs(now.r[i] * g[0] - E.r[i]) <= T && Math.abs(now.g[i] * g[1] - E.g[i]) <= T && Math.abs(now.b[i] * g[2] - E.b[i]) <= T) same++;
        }
        if (same / n > 0.6) return { removed: true };
      }

      // Form prüfen: Hauptachse, Länge, Breite
      let mx = 0, my = 0;
      for (let k = 0; k < n; k++) { mx += xs[k]; my += ys[k]; }
      mx /= n; my /= n;
      let sxx = 0, syy = 0, sxy = 0;
      for (let k = 0; k < n; k++) { const dx = xs[k] - mx, dy = ys[k] - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
      sxx /= n; syy /= n; sxy /= n;
      const tr = sxx + syy, dt = sxx * syy - sxy * sxy;
      const l1 = tr / 2 + Math.sqrt(Math.max(0, tr * tr / 4 - dt)), l2 = Math.max(0.25, tr - l1);
      let ux = sxy, uy = l1 - sxx;
      if (Math.abs(ux) + Math.abs(uy) < 1e-9) { ux = sxx >= syy ? 1 : 0; uy = sxx >= syy ? 0 : 1; }
      const ul = Math.hypot(ux, uy); ux /= ul; uy /= ul;
      const ts = new Float32Array(n);
      for (let k = 0; k < n; k++) ts[k] = (xs[k] - mx) * ux + (ys[k] - my) * uy;
      const sorted = Float32Array.from(ts).sort();
      const L = sorted[Math.floor(n * 0.98)] - sorted[Math.floor(n * 0.02)] + 1;
      const width = n / L;
      const Lmm = L * this.mmPx, Wmm = width * this.mmPx;
      if (Lmm < this.o.minLengthMm && Math.sqrt(l1 / l2) > 1.5) { this.stats.reason = 'zu kurz'; return null; }
      if (Wmm < this.o.minWidthMm) { this.stats.reason = 'zu dünn (Kante/Draht)'; return null; }
      // Richtung: Bei schräger Kamera zeigt ein Pfeil im Bild von der Kamera weg
      const elong = Math.sqrt(l1 / l2);
      if (foot && elong > 3.5) {
        const p0 = project(Hi, mx - ux * L / 3, my - uy * L / 3), p1 = project(Hi, mx + ux * L / 3, my + uy * L / 3);
        const ax = [p1[0] - p0[0], p1[1] - p0[1]], rad = [mb[0] - foot[0], mb[1] - foot[1]];
        const cos = Math.abs(ax[0] * rad[0] + ax[1] * rad[1]) / (Math.hypot(ax[0], ax[1]) * Math.hypot(rad[0], rad[1]) || 1);
        if (cos < Math.cos(55 * Math.PI / 180)) { this.stats.reason = 'falsche Richtung'; return null; }
      }

      // Spitze bestimmen
      let tip;
      if (foot) {
        // Alle Pixel auf die Scheibe zurückrechnen. Der Pfeil liegt dann auf einer Linie, die an der Spitze
        // beginnt und von der Kamera weg zeigt. Erwartete Richtung d aus der Kamera-Position, gemessene aus der Form.
        const hgt = this.o.height || 5;
        let dx = (mb[0] - foot[0]) / hgt, dy = (mb[1] - foot[1]) / hgt + 0.12;
        let dl = Math.hypot(dx, dy) || 1; dx /= dl; dy /= dl;
        const bx = new Float32Array(n), by = new Float32Array(n);
        let cx = 0, cy = 0;
        for (let k = 0; k < n; k++) { const q = project(Hi, xs[k] + 0.5, ys[k] + 0.5); bx[k] = q[0]; by[k] = q[1]; cx += q[0]; cy += q[1]; }
        cx /= n; cy /= n;
        // Pfeil-Linie suchen: Richtung (bis 40° neben der erwarteten) und seitliche Lage, bei der ein schmaler
        // Streifen die meisten Pixel enthält. Spitze, Schaft und Mitte der Flights liegen auf dieser Linie,
        // die breiten Flights oder ein Schattenrest kippen sie (anders als eine Hauptachse) nicht.
        const band = Math.max(0.022, 1.2 * this.mmPx / 170), nb = Math.ceil(1.6 / band);
        const hist = new Uint16Array(nb * 2 + 1);
        const base = Math.atan2(dy, dx);
        let best = -1, bestA = base, bestOff = 0;
        for (let da = -40; da <= 40; da += 1.5) {
          const a = base + da * Math.PI / 180, ex = Math.cos(a), ey = Math.sin(a);
          hist.fill(0);
          for (let k = 0; k < n; k++) {
            const pp = Math.round(((bx[k] - cx) * ey - (by[k] - cy) * ex) / band);
            if (pp >= -nb && pp <= nb) hist[pp + nb]++;
          }
          for (let j = 1; j < hist.length - 1; j++) {
            const v = hist[j - 1] + hist[j] + hist[j + 1] - Math.abs(da) * 0.02; // leichte Vorliebe für die erwartete Richtung
            if (v > best) { best = v; bestA = a; bestOff = (j - nb) * band; }
          }
        }
        dx = Math.cos(bestA); dy = Math.sin(bestA);
        const pts = [];
        for (let k = 0; k < n; k++) {
          const ex = bx[k] - cx, ey = by[k] - cy, along = ex * dx + ey * dy, perp = Math.abs(ex * dy - ey * dx - bestOff);
          if (perp <= band * 1.6) pts.push([along, xs[k] + 0.5, ys[k] + 0.5]);
        }
        if (pts.length < 3) { this.stats.reason = 'keine Achse'; return null; }
        pts.sort((p, q) => p[0] - q[0]);
        const skip = Math.min(2, Math.floor(pts.length * 0.01)), take = pts.slice(skip, skip + Math.max(3, Math.round(pts.length * 0.02)));
        let tx = 0, ty = 0; take.forEach((q) => { tx += q[1]; ty += q[2]; });
        tip = { x: tx / take.length, y: ty / take.length, method: 'model' };
        this.dbg = { model: [tip.x, tip.y], dir: [dx, dy] };
        // Richtung im Bild, in der es zur Spitze weitergeht
        const tb = project(Hi, tip.x, tip.y), b0 = project(this.H, tb[0], tb[1]), b1 = project(this.H, tb[0] - dx * 0.1, tb[1] - dy * 0.1);
        let vx = b1[0] - b0[0], vy = b1[1] - b0[1];
        const vl = Math.hypot(vx, vy) || 1;
        tip = this.extendTip(tip, vx / vl, vy / vl, now, sh);
      } else {
        tip = tipOf(xs, ys, this);
      }
      return { x: tip.x, y: tip.y, n: n, method: tip.method };
    }

    /**
     * Die silberne Spitze hebt sich auf hellen Feldern kaum ab. Deshalb von der gefundenen Spitze aus
     * entlang der Pfeilrichtung mit halber Schwelle weitersuchen, solange sich dort noch etwas verändert hat.
     */
    extendTip(tip, ux, uy, now, sh) {
      const w = this.w, ref = this.ref, T = Math.max(10, this.T * 0.5), off = sh[1] * w + sh[0];
      const g = this.gains(now, ref);
      const maxS = Math.round(40 / this.mmPx); // bis 4 cm
      let last = 0, gap = 0;
      for (let s = 1; s <= maxS; s++) {
        let hit = false;
        for (let o = -1; o <= 1 && !hit; o++) {
          const x = Math.round(tip.x - 0.5 + ux * s - uy * o), y = Math.round(tip.y - 0.5 + uy * s + ux * o);
          if (x < 2 || y < 2 || x >= w - 2 || y >= this.h - 2) continue;
          const i = y * w + x;
          if (!this.mask[i]) continue;
          const j = i + off;
          let mn = Infinity;
          for (const q of [j, j - 1, j + 1, j - w, j + w]) {
            const dr = Math.abs(now.R[i] * g[0] - ref.R[q]), dg = Math.abs(now.G[i] * g[1] - ref.G[q]), db = Math.abs(now.B[i] * g[2] - ref.B[q]);
            mn = Math.min(mn, Math.max(dr, dg, db));
          }
          // Schatten des Pfeils läuft oft genau in Verlängerung der Spitze weiter (Lampe über der Scheibe):
          // ungeglättet prüfen, sonst sieht die dünne graue Spitze selbst wie ein Schatten aus
          if (mn > T && !this.isShadow(now, ref, g, i, j, true)) hit = true;
        }
        if (hit) { last = s; gap = 0; } else if (++gap > 2) break;
      }
      if (this.dbg) this.dbg.ext = last;
      if (!last) return tip;
      last = Math.max(0, last - 0.5); // letzter Treffer ist ein Mischpixel am Ende der Spitze
      return { x: tip.x + ux * last, y: tip.y + uy * last, method: tip.method + '+spitze' };
    }
  }

  /** Spitze eines Pfeil-Flecks: Hauptachse bestimmen, dann das Ende nehmen, das auf der Scheibe steckt. */
  function tipOf(xs, ys, det) {
    const n = xs.length;
    let mx = 0, my = 0;
    for (let i = 0; i < n; i++) { mx += xs[i]; my += ys[i]; }
    mx /= n; my /= n;
    let sxx = 0, syy = 0, sxy = 0;
    for (let i = 0; i < n; i++) { const dx = xs[i] - mx, dy = ys[i] - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
    sxx /= n; syy /= n; sxy /= n;
    const tr = sxx + syy, dt = sxx * syy - sxy * sxy;
    const l1 = tr / 2 + Math.sqrt(Math.max(0, tr * tr / 4 - dt)), l2 = Math.max(1e-6, tr - l1);
    let ux = sxy, uy = l1 - sxx;
    if (Math.abs(ux) + Math.abs(uy) < 1e-9) { ux = sxx >= syy ? 1 : 0; uy = sxx >= syy ? 0 : 1; }
    const ul = Math.hypot(ux, uy); ux /= ul; uy /= ul;
    const elong = Math.sqrt(l1 / l2);
    const oblique = det && det.cam && det.cam.ratio > 1.2;
    if (elong < 1.6 && !oblique) return { x: mx + 0.5, y: my + 0.5, method: 'center' }; // Pfeil fast von vorn gesehen

    let tmin = Infinity, tmax = -Infinity;
    const t = new Float32Array(n), s = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const dx = xs[i] - mx, dy = ys[i] - my;
      t[i] = dx * ux + dy * uy; s[i] = -dx * uy + dy * ux;
      if (t[i] < tmin) tmin = t[i]; if (t[i] > tmax) tmax = t[i];
    }
    const L = tmax - tmin || 1;
    // Breite an beiden Enden (Flight ist breit, Spitze schmal)
    const spread = (lo, hi) => {
      let a = 0, b = 0, c = 0;
      for (let i = 0; i < n; i++) if (t[i] >= lo && t[i] <= hi) { a += s[i]; b += s[i] * s[i]; c++; }
      return c ? Math.sqrt(Math.max(0, b / c - (a / c) * (a / c))) + c / (L * 0.25) * 0.05 : 0;
    };
    const wMin = spread(tmin, tmin + L * 0.25), wMax = spread(tmax - L * 0.25, tmax);
    const end = (useMin) => {
      let ax = 0, ay = 0, c = 0;
      const lim = useMin ? tmin + Math.max(1.5, L * 0.04) : tmax - Math.max(1.5, L * 0.04);
      for (let i = 0; i < n; i++) if (useMin ? t[i] <= lim : t[i] >= lim) { ax += xs[i]; ay += ys[i]; c++; }
      return [ax / c + 0.5, ay / c + 0.5];
    };
    const eMin = end(true), eMax = end(false);
    // Kamera schräg: Teile, die aus der Scheibe ragen, erscheinen von der Kamera weg verschoben.
    // Die Spitze ist also das Ende, das (auf der Scheibe gemessen) näher zur Kamera liegt.
    let method = 'width', useMin = wMin < wMax;
    if (oblique) {
      const bMin = project(det.Hinv, eMin[0], eMin[1]), bMax = project(det.Hinv, eMax[0], eMax[1]);
      const vx = bMin[0] - bMax[0], vy = bMin[1] - bMax[1], vl = Math.hypot(vx, vy) || 1;
      const cos = (vx * det.cam.x + vy * det.cam.y) / vl;
      if (Math.abs(cos) > 0.45) { useMin = cos > 0; method = 'camera'; }
    }
    const p = useMin ? eMin : eMax;
    return { x: p[0], y: p[1], method: method };
  }

  /** Ausschnitt um die Scheibe im Kamerabild und Homographie Scheibe → Ausschnitt. */
  /** maxSide: größte Kantenlänge; rpx: gewünschter Scheibenradius in Pixeln (kleiner rechnen = schneller, weniger Rauschen). */
  function roiFor(Hvideo, vw, vh, maxSide, rpx) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let k = 0; k < 48; k++) {
      const a = k / 48 * Math.PI * 2;
      const q = project(Hvideo, Math.sin(a) * 1.4, Math.cos(a) * 1.4);
      x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]);
    }
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(vw, Math.ceil(x1)); y1 = Math.min(vh, Math.ceil(y1));
    const sw = Math.max(16, x1 - x0), sh = Math.max(16, y1 - y0);
    let sc = Math.min(1, maxSide / Math.max(sw, sh));
    if (rpx) {
      const c = project(Hvideo, 0, 0);
      let rv = 0;
      for (const p of CAL_BOARD) { const q = project(Hvideo, p[0], p[1]); rv += Math.hypot(q[0] - c[0], q[1] - c[1]) / 4; }
      sc = Math.min(sc, rpx / rv);
    }
    const w = Math.max(16, Math.round(sw * sc)), h = Math.max(16, Math.round(sh * sc));
    const S = [w / sw, 0, -x0 * w / sw, 0, h / sh, -y0 * h / sh, 0, 0, 1];
    return { sx: x0, sy: y0, sw: sw, sh: sh, w: w, h: h, H: compose(S, Hvideo) };
  }

  const ROI_MAX = 900, ROI_RPX = 210;
  const Core = { ROI_MAX, ROI_RPX, ORDER, RAD, CAL_BOARD, estimateCamera, homography, project, invert, compose, scoreAt, cameraDirection, Detector, roiFor, tipOf };

  // ================================================================ Oberfläche

  if (typeof document === 'undefined') { root.DartCamCore = Core; return; }

  const STORE_KEY = 'darts.camera.v1';
  const FRAME_MS = 100;
  const IDLE_STOP_MS = 3 * 60 * 1000;

  const ICON = '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l1.6-2.4h6.8L17 8h3v11H4Z"/><circle cx="12" cy="13" r="3.6"/></svg>';

  const S = {
    hooks: null,
    phase: 'off',          // off | starting | calibrating | running | error
    open: false,
    stream: null, video: null, panel: null, overlay: null, loupe: null,
    vw: 0, vh: 0,
    pts: [],               // Kalibrierpunkte im Kamerabild (Video-Pixel)
    Hv: null,              // Scheibe → Video
    roi: null, det: null, grab: null, gctx: null,
    timer: null, lastFrame: 0,
    status: '',            // ready | wait | pull | blocked | idle
    marks: [],             // erkannte Spitzen der aktuellen Aufnahme (Video-Pixel)
    drag: -1, pending: null, zoom: null,
    lastCount: null, onBoard: 0, targetKey: null, idleSince: 0,
    wake: null, resumeOnVisible: false, error: ''
  };

  // Kalibrierung merken (nur 4 Punkte, kein Bild). Im Gastmodus wird nichts im Browser gespeichert,
  // dort gilt sie nur, solange die Seite offen ist.
  const GUEST = document.body && document.body.dataset.mode === 'guest';
  let memo = null;
  const LS = {
    get() { if (GUEST) return memo; try { return JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (e) { return null; } },
    set(v) { memo = v; if (GUEST) return; try { localStorage.setItem(STORE_KEY, JSON.stringify(v)); } catch (e) { /* egal */ } }
  };

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function buttonHtml() {
    const cls = S.phase === 'off' ? '' : S.phase === 'error' ? ' err' : S.phase !== 'running' ? ' cal' : S.status === 'pull' ? ' wait' : ' on';
    const label = S.phase === 'running' ? (S.status === 'pull' ? 'Kamera: Pfeile ziehen' : 'Kamera zählt mit') : 'Kamera-Zählung';
    return '<button class="cam-btn' + cls + '" data-a="camera" aria-label="' + label + '" title="' + label + '">' + ICON + '<span class="cam-dot"></span></button>';
  }
  function refreshButton() {
    document.querySelectorAll('.cam-btn').forEach((b) => { const t = document.createElement('div'); t.innerHTML = buttonHtml(); b.replaceWith(t.firstChild); });
  }

  function ensurePanel() {
    if (S.panel) return;
    const p = document.createElement('div');
    p.className = 'cam-panel';
    p.setAttribute('role', 'dialog');
    p.setAttribute('aria-label', 'Kamera-Zählung');
    p.innerHTML =
      '<div class="cam-head"><span class="cam-title">Kamera-Zählung</span><button class="link-btn" data-cam="close">Fertig</button></div>' +
      '<div class="cam-view"><video playsinline muted autoplay></video><canvas class="cam-ov"></canvas><canvas class="cam-loupe" width="128" height="128"></canvas></div>' +
      '<div class="cam-diag" hidden></div>' +
      '<div class="cam-info" aria-live="polite"></div>' +
      '<div class="cam-actions"></div>';
    document.body.appendChild(p);
    S.panel = p; S.video = p.querySelector('video'); S.overlay = p.querySelector('.cam-ov'); S.loupe = p.querySelector('.cam-loupe');
    p.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-cam]');
      if (!b || b.disabled) return;
      const fn = ACT[b.dataset.cam];
      if (fn) fn();
    });
    S.overlay.addEventListener('pointerdown', onPointerDown);
    S.overlay.addEventListener('pointermove', onPointerMove);
    S.overlay.addEventListener('pointerup', onPointerUp);
    S.overlay.addEventListener('pointercancel', onPointerUp);
    window.addEventListener('resize', () => { if (S.open) drawOverlay(); });
  }

  function showPanel(on) {
    S.open = on;
    if (S.panel) S.panel.classList.toggle('open', on);
    if (on) { updatePanel(); requestAnimationFrame(drawOverlay); }
  }

  function updatePanel() {
    if (!S.panel) return;
    const info = S.panel.querySelector('.cam-info'), act = S.panel.querySelector('.cam-actions');
    let text = '', btns = '';
    if (S.phase === 'starting') text = 'Kamera wird gestartet …';
    else if (S.phase === 'error') {
      text = esc(S.error);
      btns = '<button class="btn block" data-cam="retry">Nochmal versuchen</button><button class="btn block" data-cam="stop">Schließen</button>';
    } else if (S.phase === 'calibrating') {
      if (S.pts.length < 4) {
        const k = S.pts.length;
        text = '<b>Schritt ' + (k + 1) + ' von 4:</b> Tippe auf die <b>Außenkante des Doppelrings bei der ' + CAL_NAMES[k] + '</b> (' + CAL_WHERE[k] + '), genau in der Mitte des Felds. Finger halten zeigt eine Lupe, Loslassen setzt den Punkt.' +
          (k === 0 ? '<br><span class="cam-sub">Tipp: Handy fest hinstellen oder einklemmen, schräg von der Seite (etwa 30–60°), Scheibe möglichst groß im Bild. Gleichmäßiges Licht hilft.</span>' : '');
        btns = (k ? '<button class="btn block" data-cam="undoPoint">Letzten Punkt löschen</button>' : '') + '<button class="btn block" data-cam="stop">Kamera aus</button>';
      } else {
        text = '<b>Passt das grüne Netz auf die Scheibe?</b> Wenn nicht, ziehe die vier Punkte zurecht. Zieh vor dem Start alle Pfeile aus der Scheibe. Das Handy darf sich danach nicht mehr bewegen.';
        btns = '<button class="btn primary block" data-cam="start">Zählen starten</button><button class="btn block" data-cam="recal">Neu setzen</button>';
      }
    } else if (S.phase === 'running') {
      const st = { ready: 'Bereit. Wirf einfach, die Pfeile werden eingetragen.', wait: 'Warte auf ruhiges Bild …', pull: 'Aufnahme fertig. Zieh die Pfeile, danach geht es automatisch weiter.', blocked: 'Etwas verdeckt die Scheibe.', idle: 'Pausiert: Hier gibt es gerade nichts einzutragen.' }[S.status] || '';
      text = '<b>' + esc(st) + '</b><br><span class="cam-sub">Falsch erkannt? Rückgängig tippen und richtig eingeben. Pfeile außerhalb der Scheibe oder Abpraller bitte per Hand als „Miss“ eintragen. Die Bilder bleiben auf diesem Gerät.</span>';
      btns = '<button class="btn primary block" data-cam="close">Weiterspielen</button>' +
        '<div class="cam-row"><button class="btn" data-cam="pulled">Pfeile gezogen</button><button class="btn" data-cam="recal">Neu kalibrieren</button><button class="btn danger" data-cam="stop">Kamera aus</button></div>' +
        '<button class="link-btn cam-diag-btn" data-cam="diag">' + (S.diag ? 'Diagnose ausblenden' : 'Diagnose anzeigen') + '</button>';
    }
    info.innerHTML = text;
    act.innerHTML = btns;
    const dg = S.panel.querySelector('.cam-diag');
    dg.hidden = !(S.diag && S.phase === 'running');
    if (!dg.hidden) updateDiag();
  }

  /** Diagnose: Messwerte der Erkennung, damit man (auch per Screenshot) sieht, was die Kamera „denkt“. */
  function updateDiag() {
    const dg = S.panel && S.panel.querySelector('.cam-diag');
    if (!dg || dg.hidden || !S.det) return;
    const st = S.det.stats, d = S.det;
    const fmt = (sc) => sc ? labelOf(sc) : '–';
    dg.innerHTML =
      '<b>Diagnose</b> · Bild ' + d.w + '×' + d.h + ' · ' + d.mmPx.toFixed(1) + ' mm/Pixel<br>' +
      'Rauschen ' + d.noise.toFixed(1) + ' · Schwelle ' + d.T.toFixed(0) + ' · Bewegung ' + st.motion + ' (Grenze ' + Math.round(d.motionPx) + ')<br>' +
      'Verändert ' + st.changed + ' Pixel · Pfeil-Fleck ' + st.blob + ' (mind. ' + Math.round(d.minDart) + ') · Versatz ' + st.shift.join('/') + '<br>' +
      'Zustand ' + ({ armed: 'wartet auf Wurf', waitPull: 'wartet aufs Ziehen' }[d.state] || d.state) + ' · Pfeile seit leer ' + d.since +
      (S.diagReason ? ' · zuletzt: ' + esc(S.diagReason) : '') + (S.diagLast ? ' · letzter Treffer ' + esc(fmt(S.diagLast)) : '');
  }

  // ---- Kamera

  async function startCamera() {
    ensurePanel();
    S.phase = 'starting'; S.error = ''; updatePanel(); refreshButton();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return fail('Dieser Browser erlaubt hier keinen Kamerazugriff. Öffne die Seite in Safari oder Chrome über https://darts.pfleger.work.');
    }
    try {
      S.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
    } catch (e) {
      const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
      return fail(denied ? 'Der Kamerazugriff wurde nicht erlaubt. Du kannst ihn in den Browser-Einstellungen für diese Seite erlauben.' : 'Die Kamera konnte nicht gestartet werden (' + (e && e.name || 'Fehler') + ').');
    }
    S.video.srcObject = S.stream;
    try { await S.video.play(); } catch (e) { /* iOS startet trotzdem */ }
    await new Promise((res) => { if (S.video.videoWidth) res(); else S.video.onloadedmetadata = () => res(); setTimeout(res, 3000); });
    S.vw = S.video.videoWidth; S.vh = S.video.videoHeight;
    if (!S.vw) return fail('Die Kamera liefert kein Bild.');
    wake(true);
    const saved = LS.get();
    if (saved && saved.vw === S.vw && saved.vh === S.vh && Array.isArray(saved.pts) && saved.pts.length === 4) {
      S.pts = saved.pts; computeH();
    } else { S.pts = []; S.Hv = null; }
    setZoom();
    S.phase = 'calibrating';
    updatePanel(); refreshButton(); drawOverlay();
    loop();
  }
  function fail(msg) { stopStream(); S.phase = 'error'; S.error = msg; updatePanel(); refreshButton(); }

  function stopStream() {
    clearTimeout(S.timer); S.timer = null;
    if (S.stream) S.stream.getTracks().forEach((t) => t.stop());
    S.stream = null;
    if (S.video) S.video.srcObject = null;
    S.det = null;
    wake(false);
  }
  function stopAll() { stopStream(); S.phase = 'off'; S.marks = []; showPanel(false); refreshButton(); }

  async function wake(on) {
    try {
      if (on && 'wakeLock' in navigator && !S.wake) { S.wake = await navigator.wakeLock.request('screen'); S.wake.addEventListener('release', () => { S.wake = null; }); }
      else if (!on && S.wake) { await S.wake.release(); S.wake = null; }
    } catch (e) { S.wake = null; }
  }

  function computeH() {
    S.Hv = S.pts.length === 4 ? homography(CAL_BOARD, S.pts) : null;
  }

  function startDetecting() {
    if (!S.Hv) return;
    LS.set({ vw: S.vw, vh: S.vh, pts: S.pts });
    S.roi = roiFor(S.Hv, S.vw, S.vh, ROI_MAX, ROI_RPX);
    S.grab = document.createElement('canvas');
    S.grab.width = S.roi.w; S.grab.height = S.roi.h;
    S.gctx = S.grab.getContext('2d', { willReadFrequently: true });
    const est = estimateCamera(S.Hv, S.vw, S.vh);
    S.det = new Detector(S.roi.w, S.roi.h, S.roi.H, est ? { foot: est.foot, height: est.height } : null);
    S.det.keepBin = !!S.diag;
    S.phase = 'running'; S.status = 'wait'; S.marks = [];
    S.targetKey = null; syncTarget(true);
    updatePanel(); refreshButton();
  }

  function loop() {
    clearTimeout(S.timer);
    S.timer = setTimeout(loop, FRAME_MS);
    if (S.open) drawOverlay();
    if (S.phase !== 'running' || !S.det || !S.video || S.video.readyState < 2) return;
    const t = target();
    if (!t) {
      if (S.status !== 'idle') { S.status = 'idle'; S.idleSince = Date.now(); updatePanel(); refreshButton(); }
      if (Date.now() - S.idleSince > IDLE_STOP_MS) stopAll();
      return;
    }
    if (S.status === 'idle') {
      // Zurück aus einer Pause (Dialog, Auswahl …): Vergleichsbild behalten, Warten aufs Ziehen beibehalten
      S.status = S.det.state === 'waitPull' ? 'pull' : 'ready'; updatePanel(); refreshButton();
    }
    const r = S.roi;
    S.gctx.drawImage(S.video, r.sx, r.sy, r.sw, r.sh, 0, 0, r.w, r.h);
    let img;
    try { img = S.gctx.getImageData(0, 0, r.w, r.h); } catch (e) { return; }
    const ev = S.det.feed(img.data);
    if (S.diag) {
      if (S.det.stats.reason) S.diagReason = S.det.stats.reason;
      if (ev && ev.type !== 'motion') S.diagReason = { ready: 'bereit', pulled: 'Pfeile gezogen', removed: 'Pfeil entfernt', blocked: 'verdeckt', rebased: 'neues Vergleichsbild', dart: 'Pfeil erkannt' }[ev.type] || S.diagReason;
      if (ev && ev.type === 'dart') S.diagLast = ev.score;
      S.det.stats.reason = '';
      updateDiag();
    }
    if (!ev) return;
    handle(ev, t);
  }

  function setStatus(s) { if (S.status !== s) { S.status = s; updatePanel(); refreshButton(); } }

  function handle(ev, t) {
    if (ev.type === 'ready') setStatus('ready');
    else if (ev.type === 'pulled') { S.onBoard = 0; S.marks = []; setStatus('ready'); }
    else if (ev.type === 'removed') { if (S.status === 'pull' || S.status === 'blocked') { S.onBoard = 0; S.marks = []; setStatus('ready'); } }
    else if (ev.type === 'blocked') { if (S.status !== 'pull') setStatus('blocked'); }
    else if (ev.type === 'rebased') {
      if (S.status !== 'pull') { setStatus('ready'); note('Kamera: Das Bild hat sich stark verändert. Wenn das Handy bewegt wurde, bitte neu kalibrieren.'); }
    } else if (ev.type === 'dart') {
      if (S.status === 'blocked') setStatus('ready');
      const v = project(S.Hv, ev.board[0], ev.board[1]);
      S.marks.push({ x: v[0], y: v[1], label: labelOf(ev.score) });
      const res = t.apply(ev.score);
      note('📷 ' + (res || labelOf(ev.score)));
    }
  }
  function note(text) { if (S.hooks && S.hooks.toast) S.hooks.toast(text); }
  function labelOf(sc) {
    if (S.hooks && S.hooks.label) return S.hooks.label(sc);
    if (sc.s === 0) return 'Miss';
    if (sc.s === 25) return sc.m === 2 ? 'Bull' : '25';
    return (sc.m === 2 ? 'D' : sc.m === 3 ? 'T' : '') + sc.s;
  }

  function target() { return S.hooks && S.hooks.target ? S.hooks.target() : null; }

  /** Nach jeder Änderung in der App: zählt Pfeile auf der Scheibe und merkt, wann eine Aufnahme fertig ist. */
  function syncTarget(force) {
    const t = target();
    if (!t) return; // kurz nichts einzutragen (Dialog, Auswahl …): Stand merken, nicht zurücksetzen
    const count = t.count();
    if (force || t.key !== S.targetKey || S.lastCount === null) {
      const dartsLeft = S.onBoard > 0 || (S.det && S.det.state === 'waitPull');
      S.targetKey = t.key; S.lastCount = count; S.onBoard = 0; S.marks = [];
      if (S.det) {
        // Neues Spiel/Training: Stecken noch Pfeile von vorher, erst aufs Ziehen warten
        if (!force && dartsLeft) { S.det.waitForPull(); setStatus('pull'); }
        else if (force) { S.det.rebaseSoon(); if (S.phase === 'running') setStatus('wait'); }
      }
      return;
    }
    const diff = count - S.lastCount;
    S.lastCount = count;
    if (!S.det || !diff) return;
    if (diff > 0) {
      S.onBoard += diff;
      const len = t.visitLen();
      if (len === 0 || (len === null && S.onBoard >= 3)) { S.det.waitForPull(); setStatus('pull'); }
    } else {
      S.onBoard = Math.max(0, S.onBoard + diff);
      if (S.marks.length) S.marks.splice(Math.max(0, S.marks.length + diff));
      if (S.status === 'pull') { S.det.resume(); setStatus('ready'); }
    }
  }

  // ---- Zeichnen

  /** Sichtbarer Bildausschnitt: ganzes Kamerabild oder (nach der Kalibrierung) herangezoomt auf die Scheibe. */
  function viewRect() {
    const box = S.overlay.getBoundingClientRect();
    const z = S.zoom || { x: 0, y: 0, w: S.vw, h: S.vh };
    const sc = Math.min(box.width / z.w, box.height / z.h);
    return { box: box, sc: sc, ox: (box.width - z.w * sc) / 2 - z.x * sc, oy: (box.height - z.h * sc) / 2 - z.y * sc };
  }
  function setZoom() {
    S.zoom = null;
    if (!S.Hv) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let k = 0; k < 36; k++) {
      const a = k / 36 * Math.PI * 2, q = project(S.Hv, Math.sin(a) * 1.3, Math.cos(a) * 1.3);
      x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]);
    }
    const w = x1 - x0, h = y1 - y0;
    if (!(w > 20 && h > 20) || w > S.vw * 0.9 || h > S.vh * 0.9) return; // Scheibe füllt das Bild schon fast
    S.zoom = { x: x0, y: y0, w: w, h: h };
  }
  function layoutVideo(vr) {
    const st = S.video.style;
    st.left = vr.ox + 'px'; st.top = vr.oy + 'px'; st.width = S.vw * vr.sc + 'px'; st.height = S.vh * vr.sc + 'px';
  }
  const toScreen = (vr, p) => [vr.ox + p[0] * vr.sc, vr.oy + p[1] * vr.sc];
  const toVideo = (vr, x, y) => [(x - vr.ox) / vr.sc, (y - vr.oy) / vr.sc];

  function drawOverlay() {
    if (!S.overlay || !S.open || !S.vw) return;
    const vr = viewRect();
    layoutVideo(vr);
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.round(vr.box.width * dpr), ch = Math.round(vr.box.height * dpr);
    if (S.overlay.width !== cw || S.overlay.height !== ch) { S.overlay.width = cw; S.overlay.height = ch; }
    const g = S.overlay.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, vr.box.width, vr.box.height);
    const H = S.Hv;
    if (H) {
      const P = (x, y) => toScreen(vr, project(H, x, y));
      g.lineWidth = 1.5; g.strokeStyle = 'rgba(60, 230, 140, 0.9)';
      for (const r of [RAD.bullIn, RAD.bull, RAD.tripleIn, RAD.tripleOut, RAD.doubleIn, 1]) {
        g.beginPath();
        for (let k = 0; k <= 72; k++) { const a = k / 72 * Math.PI * 2, q = P(Math.sin(a) * r, Math.cos(a) * r); if (k) g.lineTo(q[0], q[1]); else g.moveTo(q[0], q[1]); }
        g.stroke();
      }
      g.beginPath();
      for (let k = 0; k < 20; k++) {
        const a = (k * 18 + 9) * Math.PI / 180, q0 = P(Math.sin(a) * RAD.bull, Math.cos(a) * RAD.bull), q1 = P(Math.sin(a), Math.cos(a));
        g.moveTo(q0[0], q0[1]); g.lineTo(q1[0], q1[1]);
      }
      g.stroke();
      g.font = '600 12px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      for (let k = 0; k < 20; k++) {
        const a = k * 18 * Math.PI / 180, q = P(Math.sin(a) * 1.13, Math.cos(a) * 1.13);
        g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,0.7)'; g.strokeText(String(ORDER[k]), q[0], q[1]);
        g.fillStyle = '#fff'; g.fillText(String(ORDER[k]), q[0], q[1]);
      }
    }
    if (S.phase === 'calibrating') {
      S.pts.forEach((p, i) => dot(g, toScreen(vr, p), CAL_NAMES[i], '#ffd24a'));
      if (S.pending) dot(g, toScreen(vr, S.pending), CAL_NAMES[S.pts.length], '#ffd24a');
    }
    if (S.phase === 'running' && S.diag && S.det && S.det.evalBin && S.roi) drawDiag(g, vr);
    if (S.phase === 'running') S.marks.forEach((m) => dot(g, toScreen(vr, [m.x, m.y]), m.label, '#ff5a4a'));
  }
  /** Veränderte Pixel der letzten Auswertung pink über das Kamerabild legen */
  function drawDiag(g, vr) {
    const d = S.det, r = S.roi, b = d.evalBin;
    if (!S.diagCv) S.diagCv = document.createElement('canvas');
    const cv = S.diagCv;
    if (cv.width !== r.w || cv.height !== r.h) { cv.width = r.w; cv.height = r.h; }
    const c = cv.getContext('2d'), im = c.createImageData(r.w, r.h), px = im.data;
    for (let i = 0; i < b.length; i++) if (b[i]) { px[i * 4] = 255; px[i * 4 + 1] = 40; px[i * 4 + 2] = 220; px[i * 4 + 3] = 200; }
    c.putImageData(im, 0, 0);
    const q = toScreen(vr, [r.sx, r.sy]);
    g.imageSmoothingEnabled = false;
    g.drawImage(cv, q[0], q[1], r.sw * vr.sc, r.sh * vr.sc);
    if (d.last) {
      // gefundene Spitze als gelber Ring (der rote Punkt mit Feldname liegt darunter)
      const q2 = toScreen(vr, project(S.Hv, d.last.board[0], d.last.board[1]));
      g.beginPath(); g.arc(q2[0], q2[1], 10, 0, Math.PI * 2); g.lineWidth = 2; g.strokeStyle = '#ffd24a'; g.stroke();
    }
  }
  function dot(g, q, text, color) {
    g.beginPath(); g.arc(q[0], q[1], 6, 0, Math.PI * 2);
    g.fillStyle = color; g.fill(); g.lineWidth = 2; g.strokeStyle = '#000'; g.stroke();
    g.font = '700 13px system-ui, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
    g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,0.75)'; g.strokeText(text, q[0] + 10, q[1] - 10);
    g.fillStyle = '#fff'; g.fillText(text, q[0] + 10, q[1] - 10);
  }

  function drawLoupe(vp, sx, sy) {
    const L = S.loupe, g = L.getContext('2d');
    const z = 4, half = 64 / z;
    L.classList.add('on');
    // Lupe auf die andere Seite schieben, damit der Finger sie nicht verdeckt
    const vr = viewRect();
    L.style.left = (sx < vr.box.width / 2 ? vr.box.width - 140 : 12) + 'px';
    g.imageSmoothingEnabled = false;
    g.clearRect(0, 0, 128, 128);
    // Quellausschnitt im Bild halten (Safari zeichnet sonst nichts)
    const qx = Math.max(0, Math.min(S.vw - half * 2, vp[0] - half)), qy = Math.max(0, Math.min(S.vh - half * 2, vp[1] - half));
    try { g.drawImage(S.video, qx, qy, half * 2, half * 2, 0, 0, 128, 128); } catch (e) { /* egal */ }
    const cx = 64 + (vp[0] - half - qx) * z, cy = 64 + (vp[1] - half - qy) * z;
    g.strokeStyle = '#ffd24a'; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(cx, cy - 20); g.lineTo(cx, cy - 6); g.moveTo(cx, cy + 6); g.lineTo(cx, cy + 20); g.moveTo(cx - 20, cy); g.lineTo(cx - 6, cy); g.moveTo(cx + 6, cy); g.lineTo(cx + 20, cy); g.stroke();
  }

  // ---- Antippen und Ziehen der Kalibrierpunkte

  function pointerPos(ev) { const b = S.overlay.getBoundingClientRect(); return [ev.clientX - b.left, ev.clientY - b.top]; }
  function onPointerDown(ev) {
    if (S.phase !== 'calibrating') return;
    ev.preventDefault();
    S.overlay.setPointerCapture && S.overlay.setPointerCapture(ev.pointerId);
    const vr = viewRect(), pos = pointerPos(ev);
    let best = -1, bd = 36;
    S.pts.forEach((p, i) => { const q = toScreen(vr, p), d = Math.hypot(q[0] - pos[0], q[1] - pos[1]); if (d < bd) { bd = d; best = i; } });
    if (best >= 0) S.drag = best;
    else if (S.pts.length < 4) S.pending = toVideo(vr, pos[0], pos[1]);
    else return;
    onPointerMove(ev);
  }
  function onPointerMove(ev) {
    if (S.drag < 0 && !S.pending) return;
    ev.preventDefault();
    const vr = viewRect(), pos = pointerPos(ev);
    const v = toVideo(vr, pos[0], pos[1]);
    v[0] = Math.max(0, Math.min(S.vw, v[0])); v[1] = Math.max(0, Math.min(S.vh, v[1]));
    if (S.drag >= 0) { S.pts[S.drag] = v; computeH(); } else S.pending = v;
    drawLoupe(v, pos[0], pos[1]);
    drawOverlay();
  }
  function onPointerUp() {
    if (S.pending) { S.pts.push(S.pending); S.pending = null; computeH(); if (S.pts.length === 4) setZoom(); updatePanel(); }
    if (S.drag >= 0) { S.drag = -1; computeH(); }
    S.loupe.classList.remove('on');
    drawOverlay();
  }

  // ---- Knöpfe im Kamera-Fenster

  const ACT = {
    close() { showPanel(false); if (S.phase === 'calibrating' && S.pts.length < 4) stopAll(); else if (S.phase === 'calibrating') ACT.start(); },
    stop() { stopAll(); },
    retry() { startCamera(); },
    undoPoint() { S.pts.pop(); computeH(); S.zoom = null; updatePanel(); drawOverlay(); },
    recal() { S.det = null; S.phase = 'calibrating'; S.pts = []; S.Hv = null; S.zoom = null; S.marks = []; updatePanel(); refreshButton(); drawOverlay(); },
    start() { startDetecting(); showPanel(false); note('Kamera zählt mit. Tipp auf das Kamera-Symbol für Einstellungen.'); },
    diag() { S.diag = !S.diag; if (S.det) S.det.keepBin = S.diag; updatePanel(); drawOverlay(); },
    pulled() { if (S.det) { S.det.rebaseSoon(true); S.onBoard = 0; S.marks = []; setStatus('wait'); } }
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && S.stream) {
      // Kamera beim Wechsel in eine andere App freigeben, beim Zurückkommen wieder starten
      S.resumeOnVisible = S.phase === 'running' || S.phase === 'calibrating';
      stopStream(); S.phase = 'off'; refreshButton();
    } else if (document.visibilityState === 'visible' && S.resumeOnVisible) {
      S.resumeOnVisible = false;
      startCamera().then(() => { if (S.phase === 'calibrating' && S.Hv) ACT.start(); });
    }
  });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && S.open) { ev.stopPropagation(); ACT.close(); } }, true);

  const api = {
    /** hooks: { target(): {key, count(), visitLen(), apply(score)} | null, toast(text), label(score) } */
    attach(hooks) { S.hooks = hooks; },
    buttonHtml: buttonHtml,
    /** Kamera-Knopf angetippt */
    toggle() {
      ensurePanel();
      if (S.phase === 'off' || S.phase === 'error') { showPanel(true); startCamera(); }
      else showPanel(true);
    },
    sync() { syncTarget(false); },
    get phase() { return S.phase; },
    get status() { return S.status; },
    /** Für Tests und Fehlersuche: letzte Erkennung und Kamera-Schätzung */
    debugTarget: () => target(),
    debug() { return { last: S.det && S.det.last, foot: S.det && S.det.foot, roi: S.roi && { w: S.roi.w, h: S.roi.h, sx: S.roi.sx, sy: S.roi.sy, sw: S.roi.sw, sh: S.roi.sh }, pts: S.pts }; }
  };
  Object.keys(Core).forEach((k) => { api[k] = Core[k]; });
  root.DartCam = api;
})(typeof window !== 'undefined' ? window : globalThis);
