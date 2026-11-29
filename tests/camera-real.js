/* Realistischer Härtetest der Kamera-Zählung: verrauschte, wackelnde Handykamera, Belichtungssprünge,
   Lampenflimmern, Personenschatten, rote/schwarze/silberne/blaue Pfeile, Pfeile verdecken sich.
   Gezählt wird: erkannt, Feld genau richtig, Fehlalarme (Pfeil gemeldet, obwohl keiner geworfen wurde).
   Aufruf: node tests/camera-real.js [Aufnahmen pro Fall] [Fall-Nr.] */
'use strict';
require('../public/js/camera.js');
const C = globalThis.DartCamCore;
const Sim = require('./sim-scene.js');

const SETUPS = [
  { name: 'seitlich 45°, 1 m', az: 45, el: -10, dist: 5.9 },
  { name: 'seitlich 30°, unten, 1,2 m', az: -30, el: -20, dist: 7 },
  { name: 'Handy hochkant 40°', az: 40, el: -12, dist: 6, roll: 90, W: 720, H: 1280 },
  { name: 'fast frontal 10°, 1,5 m', az: 10, el: -8, dist: 8.8 },
  { name: 'weit weg 2 m, 35°', az: 35, el: -10, dist: 11.8 },
  { name: 'sehr flach 65°, 0,8 m', az: 65, el: -5, dist: 4.7 },
  { name: 'Handy auf Tisch, steil von unten', az: 5, el: -40, dist: 9, roll: 90, W: 720, H: 1280 },
  { name: 'Handy auf Tisch, unten + seitlich', az: 30, el: -35, dist: 8, roll: 90, W: 720, H: 1280 }
];
const CALN = process.env.CALNOISE === undefined ? 1.5 : +process.env.CALNOISE;
const STYLE_NAMES = ['silber', 'schwarz', 'rot', 'blau'];

function runCase(setup, style, visits, seed) {
  const hd = process.env.HD ? (setup.W ? { W: 1080, H: 1920 } : { W: 1920, H: 1080 }) : {};
  const sc = Sim.createScene(Object.assign({ seed: seed }, setup, hd));
  const rng = sc.rng;
  const W = sc.W, H = sc.H;
  const cal = sc.calib().map((p) => [p[0] + rng.gauss() * CALN, p[1] + rng.gauss() * CALN]);
  const Hv = C.homography(C.CAL_BOARD, cal);
  const roi = C.roiFor(Hv, W, H, C.ROI_MAX || 720, C.ROI_RPX);
  const est = C.estimateCamera(Hv, W, H);
  const det = new C.Detector(roi.w, roi.h, roi.H, est ? { foot: est.foot, height: est.height } : null);
  const stats = { thrown: 0, detected: 0, exact: 0, segment: 0, fp: 0, fpIdle: 0, pullMissed: 0, err: [] };
  const darts = [];
  let expecting = null, got = [];
  let trace = [];
  let lastFrame = null;
  const step = (scene, fx) => {
    lastFrame = sc.capture(roi, scene, fx);
    const ev = det.feed(lastFrame);
    let bbx = '';
    if (process.env.MDUMP && ev && ev.type === 'motion' && process.env.MDUMP === String(stats.thrown) + style) dump('mot-' + stats.thrown + '-' + trace.length, [0, 0], null);
    if (process.env.MBOX && ev && ev.type === 'motion') { let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, c = 0; for (let i = 0; i < det.bin.length; i++) if (det.bin[i]) { const x = i % roi.w, y = (i / roi.w) | 0; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } bbx = ' box' + [x0, y0, x1, y1].join(','); }
    trace.push((ev ? ev.type : '-') + bbx + '[m' + det.stats.motion + ' c' + det.stats.changed + ' b' + det.stats.blob + ' T' + det.T.toFixed(0) + ' ' + det.stats.reason + ']');
    if (process.env.DUMPALL && trace.length && / c\d+ /.test(trace[trace.length - 1]) && det.stats.changed > 0 && process.env.DUMPALL === String(stats.thrown) + style) dump('all-' + stats.thrown + '-' + trace.length, [0, 0], null);
    if (process.env.PROBE && trace.length && / c\d+ /.test(trace[trace.length - 1]) && process.env.PROBE === String(stats.thrown) + style) {
      const dt = darts[darts.length - 1], now = det.avg(det.cur, det.prev), ref = det.ref, w = roi.w;
      const ax = [dt.tx, dt.ty, 1], al = Math.hypot(...ax);
      const line = [];
      for (let t = 0; t <= 0.3; t += 0.02) {
        const P = [dt.x + ax[0] / al * t, dt.y + ax[1] / al * t, ax[2] / al * t];
        const q = sc.proj(P), sx = (q[0] - roi.sx) * roi.w / roi.sw, sy = (q[1] - roi.sy) * roi.h / roi.sh;
        const i = Math.floor(sy) * w + Math.floor(sx);
        line.push(t.toFixed(2) + ':' + [now.r[i], now.g[i], now.b[i]].join(',') + '/' + [ref.r[i], ref.g[i], ref.b[i]].join(',') + (det.bin[i] ? '*' : ''));
      }
      console.log('PROBE', trace[trace.length - 1], line.join(' '));
    }
    det.stats.reason = '';
    if (ev && ev.type === 'dart') { ev.dbg = det.dbg; got.push(ev); ev.snap = { frame: Uint8ClampedArray.from(lastFrame), bin: Uint8Array.from(det.bin) }; }
    return ev;
  };
  const dump = (name, truthXY, g) => {
    if (!process.env.DUMP) return;
    const img = Uint8ClampedArray.from(g && g.snap ? g.snap.frame : lastFrame), bb = g && g.snap ? g.snap.bin : det.bin;
    for (let i = 0; i < bb.length; i++) if (bb[i]) { img[i * 4] = 255; img[i * 4 + 1] = 0; img[i * 4 + 2] = 255; }
    const mark = (x, y, c) => { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (dx === 0 || dy === 0) { const i = ((Math.round(y) + dy) * roi.w + Math.round(x) + dx) * 4; if (i >= 0 && i < img.length) { img[i] = c[0]; img[i + 1] = c[1]; img[i + 2] = c[2]; } } };
    const tq = C.project(roi.H, truthXY[0], truthXY[1]); mark(tq[0], tq[1], [0, 255, 255]);
    if (g) mark(g.x, g.y, [255, 255, 0]);
    if (process.env.CROP) { const c = +process.env.CROP, cx = Math.round(tq[0]) - c, cy = Math.round(tq[1]) - c, k = 8, sz = 2 * c * k, big = new Uint8ClampedArray(sz * sz * 4);
      for (let y = 0; y < sz; y++) for (let x = 0; x < sz; x++) { const X = Math.min(roi.w - 1, Math.max(0, cx + (x / k | 0))), Y = Math.min(roi.h - 1, Math.max(0, cy + (y / k | 0))), a = (Y * roi.w + X) * 4, b = (y * sz + x) * 4; for (let q = 0; q < 4; q++) big[b + q] = img[a + q]; }
      require(process.env.DUMP)(process.env.OUT + '/' + name + '.png', sz, sz, big); return; }
    const k = +(process.env.SCALE || 1), big = new Uint8ClampedArray(roi.w * k * roi.h * k * 4);
    for (let y = 0; y < roi.h * k; y++) for (let x = 0; x < roi.w * k; x++) { const a = ((y / k | 0) * roi.w + (x / k | 0)) * 4, b = (y * roi.w * k + x) * 4; for (let c = 0; c < 4; c++) big[b + c] = img[a + c]; }
    require(process.env.DUMP)(process.env.OUT + '/' + name + '.png', roi.w * k, roi.h * k, big);
  };
  const idle = (n, fxs) => { for (let i = 0; i < n; i++) step({ darts: darts.slice() }, fxs && fxs(i)); };

  idle(8);
  for (let v = 0; v < visits; v++) {
    // Störungen ohne Wurf: Belichtung, Weißabgleich, Schatten einer Person, minimaler Stoß ans Stativ
    got = [];
    idle(6, (i) => i === 1 ? { gainStep: 1.07 } : i === 3 ? { wbStep: [1.03, 1, 0.97] } : null);
    trace = [];
    for (let i = 0; i < 8; i++) step({ darts: darts.slice(), shadowPerson: { x: 0.2 + i * 0.08 } });
    idle(6, (i) => i === 2 ? { nudge: [0.8, -0.5] } : i === 4 ? { gainStep: 1 / 1.07 } : null);
    if (got.length && process.env.VERBOSE) console.log('  Fehlalarm in Ruhe', trace.join(' '));
    if (got.length) dump('fp-' + setup.name.slice(0, 8).replace(/\W/g, '') + '-' + style + '-' + v, [0, 0], got[0]);
    stats.fpIdle += got.length; got = [];
    for (let n = 0; n < 3; n++) {
      // Ziel streuen, oft im Bereich 20/T20 (wie beim echten Spiel), manchmal überall
      let x, y;
      if (rng.rnd() < 0.6) { const a = (rng.rnd() - 0.5) * 0.5, rad = 0.45 + rng.rnd() * 0.35; x = Math.sin(a) * rad; y = Math.cos(a) * rad; }
      else { const a = rng.rnd() * Math.PI * 2, rad = Math.sqrt(rng.rnd()) * 1.0; x = Math.sin(a) * rad; y = Math.cos(a) * rad; }
      const dt = { x: x, y: y, tx: (rng.rnd() - 0.5) * 0.25, ty: 0.05 + rng.rnd() * 0.25, style: style };
      darts.push(dt);
      stats.thrown++;
      got = []; trace = [];
      step({ darts: darts.slice(), wobble: [0.12, 0.08] }, { jitter: 0.6 }); // Einschlag: Pfeil zittert
      step({ darts: darts.slice(), wobble: [-0.05, 0.03] });
      for (let i = 0; i < 7; i++) step({ darts: darts.slice() });
      const truth = Sim.field(x, y);
      const tag = setup.name.slice(0, 8).replace(/\W/g, '') + '-' + style + '-' + stats.thrown;
      if (!got.length) { if (process.env.VERBOSE) console.log('  verpasst', tag, JSON.stringify(truth), trace.join(' ')); dump('miss-' + tag, [x, y], null); }
      else { const g0 = got[0], e0 = Math.hypot(g0.board[0] - x, g0.board[1] - y) * 170; if (e0 > 8) { if (process.env.VERBOSE) { let extra = '';
          if (g0.dbg) { const mb = C.project(roi.H.inv || C.invert(roi.H), g0.dbg.model[0], g0.dbg.model[1]), d = g0.dbg.dir;
            const al = (q) => (((q[0] - x) * d[0] + (q[1] - y) * d[1]) * 170).toFixed(0) + '/' + (((q[0] - x) * d[1] - (q[1] - y) * d[0]) * 170).toFixed(0);
            extra = ' model längs/quer ' + al(mb) + ' final ' + al(g0.board) + ' ext ' + g0.dbg.ext; }
          console.log('  ungenau', tag, e0.toFixed(0) + 'mm', g0.method, extra); } dump('err-' + tag, [x, y], g0); } }
      if (got.length) {
        stats.detected++;
        const g = got[0];
        const err = Math.hypot(g.board[0] - x, g.board[1] - y) * 170;
        stats.err.push(err);
        if (process.env.BIAS && g.dbg) { const d = g.dbg.dir; console.log('bias', (((g.board[0] - x) * d[0] + (g.board[1] - y) * d[1]) * 170).toFixed(1), (((g.board[0] - x) * d[1] - (g.board[1] - y) * d[0]) * 170).toFixed(1)); }
        if (g.score.s === truth.s && g.score.m === truth.m) stats.exact++;
        else if (process.env.VERBOSE && err <= 8) console.log('  falsches Feld', tag, err.toFixed(1) + 'mm', JSON.stringify(truth), JSON.stringify(g.score), 'r', (Math.hypot(x, y) * 170).toFixed(1));
        if (g.score.s === truth.s) stats.segment++;
        stats.fp += got.length - 1;
      }
    }
    // Pfeile ziehen
    det.waitForPull && det.waitForPull();
    darts.length = 0;
    got = [];
    for (let i = 0; i < 5; i++) step({ darts: [], hand: true });
    for (let i = 0; i < 4; i++) step({ darts: [], shadowPerson: { x: 0.6 } });
    let pulled = false;
    for (let i = 0; i < 8; i++) { const ev = step({ darts: [] }); if (ev && (ev.type === 'pulled' || ev.type === 'removed')) pulled = true; }
    if (!pulled && det.state === 'waitPull') stats.pullMissed++;
    stats.fp += got.length;
  }
  const med = stats.err.slice().sort((a, b) => a - b)[Math.floor(stats.err.length / 2)] || 0;
  return { thrown: stats.thrown, detected: stats.detected, exact: stats.exact, segment: stats.segment, fp: stats.fp, fpIdle: stats.fpIdle, pullMissed: stats.pullMissed, medErr: +med.toFixed(1) };
}

const visits = +(process.argv[2] || 3);
const only = process.argv[3];
const total = { thrown: 0, detected: 0, exact: 0, fp: 0, fpIdle: 0 };
SETUPS.forEach((s, si) => {
  if (only !== undefined && String(si) !== only) return;
  for (const [k, st] of STYLE_NAMES.entries()) {
    const r = runCase(s, st, visits, (+process.env.SEED || 1000) + si * 10 + k);
    Object.keys(total).forEach((key) => { total[key] += r[key]; });
    console.log((s.name + ' / ' + st).padEnd(36), 'erkannt', (r.detected + '/' + r.thrown).padEnd(6), 'genau', String(r.exact).padEnd(3), 'Fehlalarm', r.fp + '+' + r.fpIdle, 'Ziehen verpasst', r.pullMissed, 'Abw.', r.medErr + ' mm');
  }
});
console.log('GESAMT erkannt', total.detected + '/' + total.thrown, 'genau', total.exact, 'Fehlalarme', total.fp + total.fpIdle);
