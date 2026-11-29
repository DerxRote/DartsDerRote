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
    diff: 30,          // Helligkeitsunterschied (0–255, stärkster Farbkanal), ab dem ein Pixel als „verändert“ gilt
    stableFrames: 3,   // so viele ruhige Bilder hintereinander, bevor ausgewertet wird
    minDart: 0.0012,   // kleinster Pfeil-Fleck, Anteil an (Scheibenradius in Pixeln)²
    maxDart: 0.3,      // größer = Hand/Person/Licht, kein Pfeil
    motion: 0.0006,    // Unruhe zwischen zwei Bildern, ab der „Bewegung“ gilt
    maskRadius: 1.22,  // ausgewertet wird nur die Scheibe plus etwas Rand (für „daneben“)
    blockedRebase: 25  // so viele ruhige, aber stark veränderte Bilder → Bild gilt als neu (z. B. Licht an)
  };

  /**
   * Erkennt neue Pfeile in einer Bildfolge.
   * @param {number} w Breite des Ausschnitts (Pixel)
   * @param {number} h Höhe
   * @param {number[]} Hroi Homographie Scheibe → Ausschnitt
   */
  class Detector {
    constructor(w, h, Hroi, opts) {
      this.w = w; this.h = h; this.H = Hroi; this.Hinv = invert(Hroi);
      this.o = Object.assign({}, DEFAULTS, opts || {});
      const c = project(Hroi, 0, 0);
      let rs = 0;
      for (const p of CAL_BOARD) { const q = project(Hroi, p[0], p[1]); rs += Math.hypot(q[0] - c[0], q[1] - c[1]); }
      this.rpx = rs / 4;
      const a = this.rpx * this.rpx;
      this.minDart = Math.max(12, this.o.minDart * a);
      this.maxDart = this.o.maxDart * a;
      this.motionPx = Math.max(8, this.o.motion * a);
      this.cam = cameraDirection(Hroi);
      // Fußpunkt der Kamera auf der Scheibenebene (Scheiben-Koordinaten), falls bekannt und die Kamera schräg steht
      this.foot = this.o.foot && Math.hypot(this.o.foot[0], this.o.foot[1]) > 1.2 ? this.o.foot : null;
      // Maske: nur Pixel, die auf der Scheibe (plus Rand) liegen
      this.mask = new Uint8Array(w * h);
      const Hi = this.Hinv, mr2 = this.o.maskRadius * this.o.maskRadius;
      let idx = [];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const q = project(Hi, x + 0.5, y + 0.5);
        if (q[0] * q[0] + q[1] * q[1] <= mr2) { this.mask[y * w + x] = 1; idx.push(y * w + x); }
      }
      this.idx = Int32Array.from(idx);
      this.sample = this.idx.filter((v, i) => i % 7 === 0);
      this.bin = new Uint8Array(w * h);
      this.reset();
    }

    reset() {
      this.hasRef = false; this.refMean = 0; this.prev = null; this.prevMean = 0;
      this.empty = null; this.emptyMean = 0; this.since = 0;
      this.stable = 0; this.moved = false; this.state = 'armed'; this.blocked = 0;
      this.last = null;
    }

    mean(d) {
      let s = 0;
      const smp = this.sample;
      for (let i = 0; i < smp.length; i++) { const p = smp[i] * 4; s += d[p] + d[p + 1] + d[p + 2]; }
      return s / (smp.length * 3 || 1);
    }

    /** Zählt veränderte Pixel zwischen a und b (mit Helligkeitsausgleich off); schreibt optional in this.bin. */
    changed(a, b, off, write) {
      const T = this.o.diff, idx = this.idx, bin = this.bin;
      let n = 0;
      if (write) bin.fill(0);
      for (let k = 0; k < idx.length; k++) {
        const i = idx[k], p = i * 4;
        const d0 = Math.abs(a[p] + off - b[p]), d1 = Math.abs(a[p + 1] + off - b[p + 1]), d2 = Math.abs(a[p + 2] + off - b[p + 2]);
        if (d0 > T || d1 > T || d2 > T) {
          // Schatten ausblenden: gleiche Farbe, nur dunkler (alle Kanäle um denselben Faktor)
          if (write && this.o.shadows !== false) {
            const c0 = a[p] + off, c1 = a[p + 1] + off, c2 = a[p + 2] + off;
            const k = (c0 + c1 + c2) / (b[p] + b[p + 1] + b[p + 2] + 1);
            if (k > 0.55 && k < 0.94 && Math.abs(c0 - k * b[p]) < 10 && Math.abs(c1 - k * b[p + 1]) < 10 && Math.abs(c2 - k * b[p + 2]) < 10) continue;
          }
          n++; if (write) bin[i] = 1;
        }
      }
      return n;
    }

    setReference(d, m) {
      if (!this.ref || this.ref.length !== d.length) this.ref = new Uint8ClampedArray(d.length);
      this.ref.set(d); this.refMean = m; this.hasRef = true; this.blocked = 0;
    }
    /** Bild der leeren Scheibe (nach dem Start bzw. nach dem Pfeile-Ziehen). Damit lässt sich ein gezogener
        Pfeil von einem neuen unterscheiden: Wo ein Pfeil verschwindet, sieht es danach wieder aus wie leer. */
    setEmpty(d, m) {
      if (!this.empty || this.empty.length !== d.length) this.empty = new Uint8ClampedArray(d.length);
      this.empty.set(d); this.emptyMean = m; this.since = 0;
    }
    /** Anteil der veränderten Pixel (this.bin), die jetzt wieder wie die leere Scheibe aussehen. */
    backToEmpty(d, m) {
      if (!this.empty) return 0;
      const T = this.o.diff, off = this.emptyMean - m, idx = this.idx, bin = this.bin, e = this.empty;
      let all = 0, same = 0;
      for (let k = 0; k < idx.length; k++) {
        const i = idx[k];
        if (!bin[i]) continue;
        all++;
        const p = i * 4;
        if (Math.abs(d[p] + off - e[p]) <= T && Math.abs(d[p + 1] + off - e[p + 1]) <= T && Math.abs(d[p + 2] + off - e[p + 2]) <= T) same++;
      }
      return all ? same / all : 0;
    }

    /** Pfeile wurden gezogen (oder neu anfangen): nächstes ruhiges Bild wird das neue Vergleichsbild. */
    rebaseSoon(boardEmpty) { this.hasRef = false; this.state = 'armed'; this.blocked = 0; if (boardEmpty) this.since = 0; }
    waitForPull() { this.state = 'waitPull'; this.moved = false; }
    resume() { if (this.state === 'waitPull') this.state = 'armed'; }

    /**
     * Ein neues Bild (RGBA, w×h). Gibt ein Ereignis zurück oder null:
     * {type:'ready'} erstes Vergleichsbild, {type:'dart', x, y, board:[bx,by], score, n},
     * {type:'pulled'} Pfeile gezogen, {type:'blocked'} etwas verdeckt die Scheibe, {type:'rebased'} Bild hat sich stark verändert.
     */
    feed(d) {
      const m = this.mean(d);
      let motion = 0;
      if (this.prev) motion = this.changed(d, this.prev, this.prevMean - m, false);
      if (!this.prev || this.prev.length !== d.length) this.prev = new Uint8ClampedArray(d.length);
      this.prev.set(d); this.prevMean = m;
      if (motion > this.motionPx) { this.stable = 0; this.moved = true; return { type: 'motion', n: motion }; }
      this.stable++;
      if (!this.hasRef) {
        if (this.stable >= this.o.stableFrames) {
          this.setReference(d, m); this.moved = false;
          if (!this.empty || this.since === 0) this.setEmpty(d, m);
          return { type: 'ready' };
        }
        return null;
      }
      // Auswerten, sobald es nach Bewegung ruhig ist – und zur Sicherheit regelmäßig auch ohne erkannte Bewegung.
      const due = this.stable === this.o.stableFrames || (this.stable > this.o.stableFrames && this.stable % 8 === 0);
      if (!due) return null;
      const n = this.changed(d, this.ref, this.refMean - m, true);

      if (this.state === 'waitPull') {
        // Pfeile gezogen: deutliche Änderung, aber nicht mehr so groß wie eine Person vor der Scheibe
        if (n >= this.minDart * 1.5 && n <= this.maxDart) {
          this.setReference(d, m); this.setEmpty(d, m); this.state = 'armed'; this.moved = false;
          return { type: 'pulled', n: n };
        }
        return null;
      }
      if (n < this.minDart) {
        // Nur Rauschen: Vergleichsbild sanft nachführen (Licht ändert sich langsam)
        if (n < this.minDart * 0.5) { this.setReference(d, m); if (this.since === 0) this.setEmpty(d, m); }
        this.moved = false;
        return null;
      }
      if (n > this.maxDart) {
        this.blocked++;
        if (this.blocked >= Math.ceil(this.o.blockedRebase / 8)) { this.setReference(d, m); return { type: 'rebased', n: n }; }
        return { type: 'blocked', n: n };
      }
      if (this.since > 0 && this.backToEmpty(d, m) > 0.6) {
        // Ein Pfeil wurde herausgezogen (sieht wieder aus wie die leere Scheibe) – nichts eintragen
        this.setReference(d, m); this.moved = false;
        this.since = Math.max(0, this.since - 1);
        // Alle Pfeile auf einmal gezogen? Dann ist die Scheibe wieder leer.
        if (this.changed(d, this.empty, this.emptyMean - m, false) < this.minDart) this.since = 0;
        if (this.since === 0) this.setEmpty(d, m);
        return { type: 'removed', n: n };
      }
      const found = this.locate();
      this.moved = false;
      if (!found) return null;
      this.setReference(d, m);
      this.since++;
      const b = project(this.Hinv, found.x, found.y);
      const ev = { type: 'dart', x: found.x, y: found.y, board: b, score: scoreAt(b[0], b[1]), n: n, method: found.method };
      this.last = ev;
      return ev;
    }

    /** Sucht im Unterschiedsbild den Pfeil und dessen Spitze. */
    locate() {
      const w = this.w, h = this.h;
      // Einzelne Ausreißer entfernen: Pixel braucht mindestens 2 veränderte Nachbarn (auch schräg,
      // damit die dünne Pfeilspitze nicht verschwindet, wenn sie diagonal im Bild liegt)
      const src = this.bin, bin = new Uint8Array(w * h);
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (src[i] && (src[i - 1] + src[i + 1] + src[i - w] + src[i + w] + src[i - w - 1] + src[i - w + 1] + src[i + w - 1] + src[i + w + 1]) >= 2) bin[i] = 1;
      }
      // Zusammenhängende Flecken
      const label = new Int32Array(w * h), queue = new Int32Array(w * h);
      const comps = [];
      let id = 0;
      for (let i = 0; i < w * h; i++) {
        if (!bin[i] || label[i]) continue;
        id++;
        let qh = 0, qt = 0; queue[qt++] = i; label[i] = id;
        let x0 = w, x1 = 0, y0 = h, y1 = 0;
        while (qh < qt) {
          const p = queue[qh++], px = p % w, py = (p / w) | 0;
          if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py;
          const nb = [p - 1, p + 1, p - w, p + w, p - w - 1, p - w + 1, p + w - 1, p + w + 1];
          for (const q of nb) if (q >= 0 && q < w * h && bin[q] && !label[q] && Math.abs((q % w) - px) <= 1) { label[q] = id; queue[qt++] = q; }
        }
        comps.push({ id: id, n: qt, x0: x0, x1: x1, y0: y0, y1: y1 });
      }
      if (!comps.length) return null;
      comps.sort((a, b) => b.n - a.n);
      const main = comps[0];
      if (main.n < this.minDart * 0.4) return null;
      const keep = new Set([main.id]);
      const Hi = this.Hinv, foot = this.foot;
      if (foot) {
        // Kamera-Modell bekannt: Alles, was aus der Scheibe ragt, liegt (auf die Scheibe zurückgerechnet)
        // auf einer Linie, die von der Spitze aus von der Kamera wegzeigt. Teile auf dieser Linie gehören
        // zum selben Pfeil, auch wenn ein dunkler Schaft auf schwarzem Feld eine Lücke lässt.
        const cen = (c) => { const q = project(Hi, (c.x0 + c.x1) / 2 + 0.5, (c.y0 + c.y1) / 2 + 0.5); return [q[0] - foot[0], q[1] - foot[1]]; };
        const m = cen(main), ml = Math.hypot(m[0], m[1]);
        for (const c of comps.slice(1)) {
          if (c.n < 5) break;
          const q = cen(c), ql = Math.hypot(q[0], q[1]);
          const ang = Math.abs(Math.atan2(m[0] * q[1] - m[1] * q[0], m[0] * q[0] + m[1] * q[1]));
          if (ang < 0.06 + 0.4 / Math.max(ml, 1) * 0.15 && Math.abs(ql - ml) < 1.1) keep.add(c.id);
        }
        // Spitze = das Ende des Pfeils, das der Kamera am nächsten ist. Richtung, in die der Rest des Pfeils
        // verschoben erscheint: von der Kamera weg (Perspektive) plus etwas nach oben (Flights stehen meist höher).
        const mb = project(Hi, (main.x0 + main.x1) / 2 + 0.5, (main.y0 + main.y1) / 2 + 0.5);
        const hgt = this.o.height || 5;
        let dx = (mb[0] - foot[0]) / hgt, dy = (mb[1] - foot[1]) / hgt + 0.12;
        const dl = Math.hypot(dx, dy) || 1; dx /= dl; dy /= dl;
        const pts = [];
        for (let i = 0; i < w * h; i++) {
          if (!label[i] || !keep.has(label[i])) continue;
          const x = i % w + 0.5, y = ((i / w) | 0) + 0.5, q = project(Hi, x, y);
          pts.push([q[0] * dx + q[1] * dy, x, y]);
        }
        pts.sort((a, b) => a[0] - b[0]);
        // Die vordersten paar Pixel mitteln; einzelne Ausreißer davor überspringen
        const skip = Math.min(2, Math.floor(pts.length * 0.01));
        const take = pts.slice(skip, skip + Math.max(3, Math.round(pts.length * 0.015)));
        let ax = 0, ay = 0;
        take.forEach((p) => { ax += p[1]; ay += p[2]; });
        return { x: ax / take.length, y: ay / take.length, method: 'model' };
      }
      // Ohne Kamera-Modell: Teile in der Nähe dazunehmen, dann über die Form entscheiden
      const gap = this.rpx * 0.09;
      for (const c of comps.slice(1)) {
        if (c.n < 6) break;
        const dx = Math.max(0, Math.max(main.x0 - c.x1, c.x0 - main.x1)), dy = Math.max(0, Math.max(main.y0 - c.y1, c.y0 - main.y1));
        if (Math.hypot(dx, dy) <= gap) keep.add(c.id);
      }
      const xs = [], ys = [];
      for (let i = 0; i < w * h; i++) if (label[i] && keep.has(label[i])) { xs.push(i % w); ys.push((i / w) | 0); }
      return tipOf(xs, ys, this);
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
  function roiFor(Hvideo, vw, vh, maxSide) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let k = 0; k < 48; k++) {
      const a = k / 48 * Math.PI * 2;
      const q = project(Hvideo, Math.sin(a) * 1.4, Math.cos(a) * 1.4);
      x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]);
    }
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(vw, Math.ceil(x1)); y1 = Math.min(vh, Math.ceil(y1));
    const sw = Math.max(16, x1 - x0), sh = Math.max(16, y1 - y0);
    const sc = Math.min(1, maxSide / Math.max(sw, sh));
    const w = Math.max(16, Math.round(sw * sc)), h = Math.max(16, Math.round(sh * sc));
    const S = [w / sw, 0, -x0 * w / sw, 0, h / sh, -y0 * h / sh, 0, 0, 1];
    return { sx: x0, sy: y0, sw: sw, sh: sh, w: w, h: h, H: compose(S, Hvideo) };
  }

  const Core = { ORDER, RAD, CAL_BOARD, estimateCamera, homography, project, invert, compose, scoreAt, cameraDirection, Detector, roiFor, tipOf };

  // ================================================================ Oberfläche

  if (typeof document === 'undefined') { root.DartCamCore = Core; return; }

  const STORE_KEY = 'darts.camera.v1';
  const MAX_SIDE = 720;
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
        text = '<b>Schritt ' + (k + 1) + ' von 4:</b> Tippe auf die <b>Außenkante des Doppelrings bei der ' + CAL_NAMES[k] + '</b> (' + CAL_WHERE[k] + '), genau in der Mitte des Felds. Finger halten zeigt eine Lupe, Loslassen setzt den Punkt.';
        btns = (k ? '<button class="btn block" data-cam="undoPoint">Letzten Punkt löschen</button>' : '') + '<button class="btn block" data-cam="stop">Kamera aus</button>';
      } else {
        text = '<b>Passt das grüne Netz auf die Scheibe?</b> Wenn nicht, ziehe die vier Punkte zurecht. Zieh vor dem Start alle Pfeile aus der Scheibe. Das Handy darf sich danach nicht mehr bewegen.';
        btns = '<button class="btn primary block" data-cam="start">Zählen starten</button><button class="btn block" data-cam="recal">Neu setzen</button>';
      }
    } else if (S.phase === 'running') {
      const st = { ready: 'Bereit. Wirf einfach, die Pfeile werden eingetragen.', wait: 'Warte auf ruhiges Bild …', pull: 'Aufnahme fertig. Zieh die Pfeile, danach geht es automatisch weiter.', blocked: 'Etwas verdeckt die Scheibe.', idle: 'Pausiert: Hier gibt es gerade nichts einzutragen.' }[S.status] || '';
      text = '<b>' + esc(st) + '</b><br><span class="cam-sub">Falsch erkannt? Rückgängig tippen und richtig eingeben. Pfeile außerhalb der Scheibe oder Abpraller bitte per Hand als „Miss“ eintragen. Die Bilder bleiben auf diesem Gerät.</span>';
      btns = '<button class="btn primary block" data-cam="close">Weiterspielen</button>' +
        '<div class="cam-row"><button class="btn" data-cam="pulled">Pfeile gezogen</button><button class="btn" data-cam="recal">Neu kalibrieren</button><button class="btn danger" data-cam="stop">Kamera aus</button></div>';
    }
    info.innerHTML = text;
    act.innerHTML = btns;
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
    S.roi = roiFor(S.Hv, S.vw, S.vh, MAX_SIDE);
    S.grab = document.createElement('canvas');
    S.grab.width = S.roi.w; S.grab.height = S.roi.h;
    S.gctx = S.grab.getContext('2d', { willReadFrequently: true });
    const est = estimateCamera(S.Hv, S.vw, S.vh);
    S.det = new Detector(S.roi.w, S.roi.h, S.roi.H, est ? { foot: est.foot, height: est.height } : null);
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
    if (S.phase === 'running') S.marks.forEach((m) => dot(g, toScreen(vr, [m.x, m.y]), m.label, '#ff5a4a'));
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
