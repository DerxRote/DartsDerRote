/* Nachrechnen der Geometrie: Feldbestimmung gegen eine unabhängige Rechnung,
   Homographie hin und zurück, Kamera-Schätzung. Aufruf: node tests/camera-geometry.js */
'use strict';
require('../public/js/camera.js');
const C = globalThis.DartCamCore;
let fails = 0;
const check = (ok, msg) => { if (!ok) { fails++; if (fails < 20) console.log('FEHLER', msg); } };

// 1) Felder: unabhängige Rechnung (mathematischer Winkel, gegen den Uhrzeigersinn ab der 6)
const CCW = [6, 13, 4, 18, 1, 20, 5, 12, 9, 14, 11, 8, 16, 7, 19, 3, 17, 2, 15, 10];
function ref(xmm, ymm) {
  const r = Math.hypot(xmm, ymm);
  if (r > 170) return '0x1';
  if (r <= 6.35) return '25x2';
  if (r <= 15.9) return '25x1';
  const deg = (Math.atan2(ymm, xmm) * 180 / Math.PI + 360 + 9) % 360;
  const s = CCW[Math.floor(deg / 18)];
  const m = r >= 162 ? 2 : (r >= 99 && r <= 107) ? 3 : 1;
  return s + 'x' + m;
}
let n = 0;
for (let y = -180; y <= 180; y += 0.7) for (let x = -180; x <= 180; x += 0.7) {
  const sc = C.scoreAt(x / 170, y / 170);
  const a = sc.s + 'x' + sc.m, b = ref(x, y);
  // genau auf einer Grenze dürfen beide Seiten gelten
  if (a !== b) {
    const near = [[0.01, 0], [-0.01, 0], [0, 0.01], [0, -0.01]].some((d) => ref(x + d[0], y + d[1]) === a);
    check(near, 'scoreAt(' + x.toFixed(1) + ',' + y.toFixed(1) + ') = ' + a + ', erwartet ' + b);
  }
  n++;
}
// Stichproben, wie sie jeder Dartspieler kennt
const known = [[[0, 103], '20x3'], [[0, 166], '20x2'], [[0, 60], '20x1'], [[103, 0], '6x3'], [[0, -166], '3x2'], [[-103, 0], '11x3'],
  [[0, 0], '25x2'], [[0, 10], '25x1'], [[0, 171], '0x1'], [[103 * Math.sin(-18 * Math.PI / 180), 103 * Math.cos(18 * Math.PI / 180)], '5x3'],
  [[103 * Math.sin(18 * Math.PI / 180), 103 * Math.cos(18 * Math.PI / 180)], '1x3'], [[-166 * Math.sin(Math.PI / 10 * 9), 166 * Math.cos(Math.PI / 10 * 9)], '19x2']];
for (const [p, exp] of known) { const sc = C.scoreAt(p[0] / 170, p[1] / 170); check(sc.s + 'x' + sc.m === exp, 'Stichprobe ' + p.map((v) => v.toFixed(1)) + ' = ' + sc.s + 'x' + sc.m + ', erwartet ' + exp); }

// 2) Homographie: 4 Punkte exakt, Hin- und Rückweg
for (let t = 0; t < 200; t++) {
  const dst = C.CAL_BOARD.map((p, i) => [300 + p[0] * (150 + Math.random() * 80) + Math.random() * 40, 300 - p[1] * (120 + Math.random() * 80) + Math.random() * 40]);
  const H = C.homography(C.CAL_BOARD, dst);
  if (!H) { check(false, 'Homographie null'); continue; }
  C.CAL_BOARD.forEach((p, i) => { const q = C.project(H, p[0], p[1]); check(Math.hypot(q[0] - dst[i][0], q[1] - dst[i][1]) < 1e-6, 'Kalibrierpunkt'); });
  const Hi = C.invert(H);
  for (let k = 0; k < 10; k++) {
    const x = Math.random() * 2 - 1, y = Math.random() * 2 - 1, q = C.project(H, x, y), b = C.project(Hi, q[0], q[1]);
    check(Math.hypot(b[0] - x, b[1] - y) < 1e-6, 'Rückweg');
  }
  const roi = C.roiFor(H, 1280, 720, 500);
  const q1 = C.project(H, 0.3, -0.2), q2 = C.project(roi.H, 0.3, -0.2);
  check(Math.abs((q1[0] - roi.sx) * roi.w / roi.sw - q2[0]) < 1e-6 && Math.abs((q1[1] - roi.sy) * roi.h / roi.sh - q2[1]) < 1e-6, 'Ausschnitt');
}
console.log(fails ? fails + ' Fehler' : 'OK: ' + n + ' Punkte der Scheibe und ' + known.length + ' Stichproben stimmen, Homographie und Ausschnitt rechnen exakt');
process.exitCode = fails ? 1 : 0;
