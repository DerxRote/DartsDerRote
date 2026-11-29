/* Prüft, wie von der Kamera erkannte Darts in jedem Spiel- und Trainingsmodus eingetragen werden
   (inkl. Treffer/daneben-Umrechnung und Rückgängig). Aufruf: node tests/camera-modes.js */
'use strict';
const path = require('path'), fs = require('fs'), http = require('http');
const { chromium } = require('playwright');
const ROOT = path.join(__dirname, '..', 'public');
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p.endsWith('/')) p += 'index.html';
  const f = path.join(ROOT, p); if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
(async () => {
  await new Promise((r) => server.listen(0, r));
  const b = await chromium.launch(); const pg = await b.newPage({ viewport: { width: 1280, height: 800 } });
  const errs = []; pg.on('pageerror', (e) => errs.push(String(e)));
  await pg.goto('http://localhost:' + server.address().port + '/');
  const cam = (sc) => pg.evaluate((sc) => { const t = window.DartCam.debugTarget(); if (!t) return 'kein Ziel'; return t.apply(sc); }, sc);
  const text = (sel) => pg.evaluate((sel) => { const e = document.querySelector(sel); return e ? e.innerText.replace(/\s+/g, ' ').trim() : null; }, sel);
  const slots = () => pg.evaluate(() => Array.from(document.querySelectorAll('.slots .slot')).map((s) => s.textContent).join(','));
  const rests = () => pg.evaluate(() => Array.from(document.querySelectorAll('.pcard .rest')).map((s) => s.textContent).join(','));
  const checks = [];
  const expect = (name, got, want) => checks.push({ name, ok: JSON.stringify(got) === JSON.stringify(want), got, want });

  // X01
  await pg.click('[data-a="startGame"]');
  await cam({ s: 20, m: 3 }); await cam({ s: 19, m: 3 }); expect('X01 zwei Darts', await slots(), 'T20,T19,–');
  await pg.click('[data-a="undo"]'); expect('X01 Rückgängig', await slots(), 'T20,–,–');
  await cam({ s: 25, m: 2 }); await cam({ s: 0, m: 1 }); expect('X01 Aufnahme fertig', await rests(), '391,501');
  expect('X01 Bull+Miss', await text('.msg') !== null, true);
  await pg.click('[data-a="quitGame"]'); await pg.click('[data-a="quitConfirmed"]');

  // Cricket
  await pg.click('[data-a="variant"][data-v="cricket"]'); await pg.click('[data-a="startGame"]');
  await cam({ s: 20, m: 3 }); await cam({ s: 20, m: 1 }); await cam({ s: 5, m: 1 });
  expect('Cricket: 20 zu, +20 Punkte', await pg.evaluate(() => document.querySelector('.cp b').textContent), '20');
  await pg.click('[data-a="quitParty"]'); await pg.click('[data-a="closeParty"]');

  // Killer
  await pg.click('[data-a="variant"][data-v="killer"]'); await pg.click('[data-a="startGame"]');
  const myNum = await pg.evaluate(() => +document.querySelector('.kcard.active .knum').textContent.slice(1));
  await cam({ s: myNum, m: 2 });
  expect('Killer: eigenes Doppel macht zum Killer', await pg.evaluate(() => !!document.querySelector('.kcard.active .kbadge')), true);
  await pg.click('[data-a="quitParty"]'); await pg.click('[data-a="closeParty"]');
  await pg.click('[data-a="variant"][data-v="x01"]');

  // Trainings
  await pg.click('[data-a="tab"][data-v="training"]');
  const open = async (m) => { await pg.click('[data-a="openTraining"][data-v="' + m + '"]'); const s = await pg.$('[data-a="startClock"],[data-a="startCheckout"]'); if (s) await s.click(); };
  const leave = () => pg.click('[data-a="leaveTraining"]');

  await open('aroundTheClock');
  expect('Uhr: 1 getroffen', await cam({ s: 1, m: 1 }), '1 – Treffer');
  expect('Uhr: 5 statt 2', await cam({ s: 5, m: 1 }), '5 – daneben');
  expect('Uhr: T2 zählt als 2', await cam({ s: 2, m: 3 }), 'T2 – Treffer');
  expect('Uhr: Ziel jetzt 3', await text('.big-target'), '3');
  await pg.click('[data-a="trainUndo"]'); expect('Uhr: Rückgängig', await text('.big-target'), '2');
  await leave();

  await open('bobs27');
  expect('Bobs: D1', await cam({ s: 1, m: 2 }), 'D1 – Treffer (1/3)');
  expect('Bobs: S1 zählt nicht', await cam({ s: 1, m: 1 }), '1 – daneben (2/3)');
  await pg.click('[data-a="trainUndo"]');
  expect('Bobs: nach Rückgängig wieder 2. Dart', await cam({ s: 1, m: 2 }), 'D1 – Treffer (2/3)');
  await cam({ s: 1, m: 2 });
  expect('Bobs: 3 Treffer auf D1 = 27 + 3×2', await text('.big-target'), '33');
  await leave();

  await open('checkout');
  const target = +(await text('.big-target'));
  await cam({ s: 1, m: 1 });
  expect('Checkout: Rest sinkt um 1', +(await text('.big-target')), target - 1);
  await leave();

  await open('halveIt');
  await cam({ s: 15, m: 2 }); await cam({ s: 1, m: 1 }); await cam({ s: 15, m: 1 });
  expect('Halve It: 40 + 30 + 15', await text('.big-target'), '85');
  await leave();

  await open('jdc');
  for (const n of [10, 11, 12, 13, 14, 15]) for (const m of [1, 2, 3]) await cam({ s: n, m: m });
  expect('JDC Teil 1: 6×(n+2n+3n) + 6×100 Bonus = 1050', await text('.meta-row'), 'Teil 2 von 3 · Doppel 1–20 und Bull 1050 Punkte');
  expect('JDC Doppel: D1 Treffer', await cam({ s: 1, m: 2 }), 'D1 – Treffer');
  expect('JDC Doppel: T2 daneben', await cam({ s: 2, m: 3 }), 'T2 – daneben');
  await leave();

  const bad = checks.filter((c) => !c.ok);
  checks.forEach((c) => console.log((c.ok ? '✓ ' : '✗ ') + c.name + (c.ok ? '' : ' – bekommen ' + JSON.stringify(c.got) + ', erwartet ' + JSON.stringify(c.want))));
  if (errs.length) console.log('Fehler im Browser:', errs);
  console.log(bad.length || errs.length ? 'FEHLER' : 'OK: alle ' + checks.length + ' Prüfungen bestanden');
  process.exitCode = bad.length || errs.length ? 1 : 0;
  await b.close(); server.close();
})();
