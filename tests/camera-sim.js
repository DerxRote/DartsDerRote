/* Simulation für die Kamera-Zählung: rendert eine Dartscheibe mit Pfeilen aus einer
   virtuellen Handykamera und prüft, ob der Detector die richtigen Felder erkennt.
   Aufruf: node tests/camera-sim.js [anzahlPfeile] */
'use strict';
require('../public/js/camera.js');
const C = globalThis.DartCamCore;

const W = 1280, H = 720, F = 915;
let seed = 12345;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const gauss = () => { let s = 0; for (let i = 0; i < 4; i++) s += rnd(); return (s - 2) * 1.7; };

const v = {
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  mul: (a, k) => [a[0] * k, a[1] * k, a[2] * k], dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l]; }
};

function camera(azDeg, elDeg, dist, rollDeg) {
  const az = azDeg * Math.PI / 180, el = elDeg * Math.PI / 180;
  const pos = [dist * Math.sin(az) * Math.cos(el), dist * Math.sin(el), dist * Math.cos(az) * Math.cos(el)];
  const f = v.norm(v.mul(pos, -1));
  let r = v.norm(v.cross(f, [0, 1, 0]));
  let u = v.cross(r, f);
  const ro = (rollDeg || 0) * Math.PI / 180;
  const r2 = v.add(v.mul(r, Math.cos(ro)), v.mul(u, Math.sin(ro))), u2 = v.sub(v.mul(u, Math.cos(ro)), v.mul(r, Math.sin(ro)));
  return { pos: pos, f: f, r: r2, u: u2 };
}
function proj(cam, P) {
  const d = v.sub(P, cam.pos), z = v.dot(d, cam.f);
  return [W / 2 + F * v.dot(d, cam.r) / z, H / 2 - F * v.dot(d, cam.u) / z];
}

function boardColor(x, y) {
  const r = Math.hypot(x, y);
  if (r > 1.35) return [178, 168, 150];
  if (r > 1) return [24, 24, 26];
  const sc = C.scoreAt(x, y);
  if (sc.s === 25) return sc.m === 2 ? [200, 40, 40] : [30, 140, 60];
  const k = C.ORDER.indexOf(sc.s), even = k % 2 === 0;
  if (sc.m === 1) return even ? [28, 28, 30] : [232, 222, 192];
  return even ? [200, 40, 40] : [30, 140, 60];
}

function renderBoard(cam) {
  const img = new Float32Array(W * H * 3);
  for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
    // 2x2 Unterabtastung gegen harte Kanten
    let a = [0, 0, 0];
    for (const o of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
      const dir = v.add(v.add(cam.f, v.mul(cam.r, (px + o[0] - W / 2) / F)), v.mul(cam.u, -(py + o[1] - H / 2) / F));
      const t = -cam.pos[2] / dir[2];
      const c = t > 0 ? boardColor(cam.pos[0] + dir[0] * t, cam.pos[1] + dir[1] * t) : [178, 168, 150];
      a = v.add(a, c);
    }
    const i = (py * W + px) * 3; img[i] = a[0] / 4; img[i + 1] = a[1] / 4; img[i + 2] = a[2] / 4;
  }
  return img;
}

const FLIGHTS = [[40, 90, 220], [230, 200, 30], [240, 240, 240], [220, 60, 160]];
function drawDart(img, cam, dart, shadow) {
  const tip = [dart.x, dart.y, 0];
  const ax = v.norm([dart.tx, dart.ty, 1]);
  const side1 = v.norm(v.cross(ax, [0, 1, 0])), side2 = v.cross(ax, side1);
  const put = (P, col) => {
    const q = proj(cam, P), x = Math.round(q[0] - 0.5), y = Math.round(q[1] - 0.5);
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = (y * W + x) * 3; img[i] = col[0]; img[i + 1] = col[1]; img[i + 2] = col[2];
  };
  const parts = [[0, 0.12, 0.006, [175, 175, 180]], [0.12, 0.36, 0.021, [95, 95, 100]], [0.36, 0.55, 0.011, [40, 40, 44]]];
  const fc = FLIGHTS[dart.k % FLIGHTS.length];
  if (shadow) {
    // Schatten von einer Lampe oberhalb: Pfeil schräg nach unten auf die Scheibe projiziert, Pixel abdunkeln
    const L = v.norm([0.1, 0.8, 1]);
    const hit = new Set();
    for (let s = 0; s < 0.74; s += 0.003) {
      const P = v.add(tip, v.mul(ax, s));
      const t = P[2] / L[2], S = [P[0] - L[0] * t, P[1] - L[1] * t, 0];
      const rad = s < 0.36 ? 0.015 : s < 0.5 ? 0.008 : 0.06;
      for (let w = -rad; w <= rad; w += 0.004) {
        const Q = v.add(S, [w, 0, 0]);
        const q = proj(cam, Q), x = Math.round(q[0] - 0.5), y = Math.round(q[1] - 0.5);
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        hit.add((y * W + x) * 3);
      }
    }
    for (const i of hit) { img[i] *= 0.7; img[i + 1] *= 0.7; img[i + 2] *= 0.7; }
  }
  for (const [a, b, rad, col] of parts) {
    for (let s = a; s < b; s += 0.0015) {
      for (let k = 0; k < 16; k++) {
        const ang = k / 16 * Math.PI * 2;
        for (const rr of [rad, rad * 0.5]) put(v.add(v.add(tip, v.mul(ax, s)), v.add(v.mul(side1, Math.cos(ang) * rr), v.mul(side2, Math.sin(ang) * rr))), col);
      }
    }
  }
  for (let s = 0.5; s < 0.74; s += 0.0015) {
    const half = 0.025 + (s - 0.5) / 0.24 * 0.085;
    for (let w = -half; w <= half; w += 0.002) {
      const base = v.add(tip, v.mul(ax, s));
      put(v.add(base, v.mul(side1, w)), fc);
      put(v.add(base, v.mul(side2, w)), fc.map((c) => c * 0.8));
    }
  }
}

function crop(img, roi, gain, noise) {
  const out = new Uint8ClampedArray(roi.w * roi.h * 4);
  const kx = roi.sw / roi.w, ky = roi.sh / roi.h;
  for (let y = 0; y < roi.h; y++) for (let x = 0; x < roi.w; x++) {
    const x0 = roi.sx + x * kx, y0 = roi.sy + y * ky;
    let r = 0, g = 0, b = 0, n = 0;
    for (let yy = Math.floor(y0); yy < Math.ceil(y0 + ky); yy++) for (let xx = Math.floor(x0); xx < Math.ceil(x0 + kx); xx++) {
      if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
      const i = (yy * W + xx) * 3; r += img[i]; g += img[i + 1]; b += img[i + 2]; n++;
    }
    const o = (y * roi.w + x) * 4;
    out[o] = r / n * gain + gauss() * noise; out[o + 1] = g / n * gain + gauss() * noise; out[o + 2] = b / n * gain + gauss() * noise; out[o + 3] = 255;
  }
  return out;
}

function randomDart(k) {
  // Ziel: grob auf die Scheibe verteilt, etwas Häufung im oberen Bereich (wie bei 20/T20)
  const r = Math.sqrt(rnd()) * 1.02, a = rnd() * Math.PI * 2;
  return { x: Math.sin(a) * r, y: Math.cos(a) * r, tx: (rnd() - 0.5) * 0.3, ty: 0.05 + rnd() * 0.25, k: k };
}

function run(opts) {
  seed = 777 + (opts.seed || 0);
  const cam = camera(opts.az, opts.el, opts.dist, opts.roll);
  const board = renderBoard(cam);
  const calTrue = C.CAL_BOARD.map((p) => proj(cam, [p[0], p[1], 0]));
  const cal = calTrue.map((p) => [p[0] + gauss() * opts.tapErr, p[1] + gauss() * opts.tapErr]);
  const Hv = C.homography(C.CAL_BOARD, cal);
  const roi = C.roiFor(Hv, W, H, 560);
  const camEst = C.estimateCamera(Hv, W, H, process.env.FOCAL ? +process.env.FOCAL : undefined);
  const det = new C.Detector(roi.w, roi.h, roi.H, { foot: opts.noModel ? null : camEst && camEst.foot, height: camEst && camEst.height });
  det.keepBin = true;
  if (process.env.VERBOSE) console.log('cam', JSON.stringify(camEst), 'true', cam.pos.map((x) => x.toFixed(2)));
  let ok = 0, okSeg = 0, total = 0, missed = 0, errSum = 0; const bias = [0, 0];
  const fails = [];
  let lastFrame = null;
  const frame = (darts) => {
    const img = Float32Array.from(board);
    darts.forEach((d) => drawDart(img, cam, d, opts.shadow));
    return (lastFrame = crop(img, roi, 1 + gauss() * 0.004, opts.noise));
  };
  for (let i = 0; i < 6; i++) det.feed(frame([]));
  let k = 0;
  for (let visit = 0; visit < opts.visits; visit++) {
    const on = [];
    for (let n = 0; n < 3; n++) {
      const d = randomDart(k++);
      on.push(d);
      total++;
      let got = null;
      const evs = [];
      for (let f = 0; f < 6; f++) { const ev = det.feed(frame(on)); if (ev) evs.push(ev.type + ":" + (ev.n || "")); if (ev && ev.type === "dart") got = ev; }
      if (!got && process.env.VERBOSE) console.error("missed", JSON.stringify(evs), det.minDart.toFixed(0), det.maxDart.toFixed(0), JSON.stringify(d));
      const truth = C.scoreAt(d.x, d.y);
      if (!got) { missed++; fails.push({ truth: truth, got: null, d: d }); continue; }
      const err = Math.hypot(got.board[0] - d.x, got.board[1] - d.y) * 170;
      errSum += err;
      bias[0] += (got.board[0] - d.x) * 170; bias[1] += (got.board[1] - d.y) * 170;
      if (got.score.s === truth.s && got.score.m === truth.m) ok++;
      else {
        fails.push({ truth: truth, got: got.score, errMm: err.toFixed(1), method: got.method });
        if (process.env.DUMP && err > 20) {
          const img = Uint8ClampedArray.from(lastFrame), bb = det.evalBin || det.bin;
          for (let i = 0; i < bb.length; i++) if (bb[i]) { img[i * 4] = 255; img[i * 4 + 1] = 0; img[i * 4 + 2] = 255; }
          const mark = (x, y, c) => { for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) { const i = ((Math.round(y) + dy) * roi.w + Math.round(x) + dx) * 4; if (i >= 0 && i < img.length) { img[i] = c[0]; img[i + 1] = c[1]; img[i + 2] = c[2]; } } };
          mark(got.x, got.y, [255, 255, 0]);
          const tq = C.project(roi.H, d.x, d.y); mark(tq[0], tq[1], [0, 255, 255]);
          require(process.env.DUMP)(process.env.OUT + '/fail-' + opts.name.slice(0, 6).replace(/\W/g, '') + '-' + total + '.png', roi.w, roi.h, img);
        }
      }
      if (got.score.s === truth.s) okSeg++;
    }
    // Pfeile ziehen: Person verdeckt Scheibe kurz, dann leere Scheibe
    det.waitForPull();
    const block = frame([]);
    for (let i = 0; i < block.length; i += 4) if ((i / 4) % roi.w > roi.w * 0.3) { block[i] = 90; block[i + 1] = 60; block[i + 2] = 50; }
    det.feed(block); det.feed(block);
    let pulled = false;
    for (let f = 0; f < 6; f++) { const ev = det.feed(frame([])); if (ev && ev.type === 'pulled') pulled = true; }
    if (!pulled) fails.push({ note: 'pull not detected' });
  }
  return { name: opts.name, total: total, exact: ok, segment: okSeg, missed: missed, meanErrMm: (errSum / Math.max(1, total - missed)).toFixed(1), biasMm: bias.map((b) => (b / Math.max(1, total - missed)).toFixed(1)), foot: camEst && camEst.foot.map((x) => x.toFixed(2)), fails: fails.slice(0, 6) };
}

const visits = process.argv[2] === 'ablauf' ? 0 : +(process.argv[2] || 10);
const setups = [
  { name: 'seitlich 45°, leicht unten, 1 m', az: 45, el: -10, dist: 5.9 },
  { name: 'seitlich 30°, unten 20°, 1,2 m', az: 30, el: -20, dist: 7 },
  { name: 'fast frontal 10°, 1,5 m', az: 10, el: -5, dist: 8.8 },
  { name: 'flach 65° seitlich, 0,8 m', az: 65, el: -5, dist: 4.7 },
  { name: 'Handy hochkant (90° gedreht), 40°', az: -40, el: -15, dist: 6, roll: 90 },
  { name: '45° mit Schatten', az: 45, el: -10, dist: 5.9, shadow: true }
];
const only = process.argv[3]; for (const s of (visits ? setups : []).filter((x, i) => !only || String(i) === only)) {
  const res = run(Object.assign({ tapErr: +(process.env.TAPERR || 1.5), noise: 3, visits: visits }, s));
  console.log(JSON.stringify(res));
}

// ---- Sonderfälle des Ablaufs
function scenarios() {
  seed = 4242;
  const cam = camera(45, -10, 5.9);
  const board = renderBoard(cam);
  const Hv = C.homography(C.CAL_BOARD, C.CAL_BOARD.map((p) => proj(cam, [p[0], p[1], 0])));
  const roi = C.roiFor(Hv, W, H, 720);
  const est = C.estimateCamera(Hv, W, H);
  const mk = () => new C.Detector(roi.w, roi.h, roi.H, { foot: est.foot, height: est.height });
  const frame = (darts, hide) => {
    const img = Float32Array.from(board);
    darts.forEach((d) => drawDart(img, cam, d, true));
    const out = crop(img, roi, 1, 3);
    if (hide) for (let i = 0; i < out.length; i += 4) if ((i / 4) % roi.w > roi.w * 0.3) { out[i] = 90; out[i + 1] = 60; out[i + 2] = 50; }
    return out;
  };
  const feed = (det, darts, n, hide) => { const evs = []; for (let i = 0; i < n; i++) { const e = det.feed(frame(darts, hide)); if (e && e.type !== 'motion') evs.push(e.type + (e.score ? ':' + e.score.s + 'x' + e.score.m : '')); } return evs; };
  const A = { x: 0.03, y: 0.6, tx: 0, ty: 0.15, k: 0 }, B = { x: -0.4, y: -0.3, tx: 0, ty: 0.15, k: 1 };
  const res = {};
  let det = mk(); feed(det, [], 5);
  res.zweiDarts = feed(det, [A], 6).concat(feed(det, [A, B], 6));
  res.pfeilFaelltRaus = feed(det, [B], 6);              // A fällt heraus: soll "removed" sein, kein Dart
  det = mk(); feed(det, [], 5); feed(det, [A, B], 6);
  det.rebaseSoon(); feed(det, [A, B], 5);               // Zustand verloren (z. B. neues Spiel), Pfeile stecken noch
  res.ziehenOhneWarten = feed(det, [], 2, true).concat(feed(det, [], 8)); // ziehen: darf keinen Dart melden
  det = mk(); feed(det, [], 5); feed(det, [A], 6); det.waitForPull();
  res.personStehtDavor = feed(det, [], 12, true);       // Person steht ruhig vor der Scheibe: noch nicht "gezogen"
  res.personGeht = feed(det, [], 8);                    // danach leer: jetzt "pulled"
  res.neuerDartDanach = feed(det, [B], 6);
  return res;
}
if (process.argv[2] === 'ablauf') console.log(JSON.stringify(scenarios(), null, 1));
