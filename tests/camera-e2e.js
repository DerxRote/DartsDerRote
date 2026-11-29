/* Ende-zu-Ende-Test der Kamera-Zählung im echten Browser (Chromium über Playwright).
   Die Kamera wird durch ein Canvas ersetzt, auf das eine simulierte Dartscheibe gezeichnet wird.
   Aufruf: node tests/camera-e2e.js  (startet selbst einen kleinen Webserver für public/) */
'use strict';
const fs = require('fs'), path = require('path'), http = require('http');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..', 'public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});

// Renderer aus der Simulation übernehmen (Konstanten bis drawDart)
const simSrc = fs.readFileSync(path.join(__dirname, 'camera-sim.js'), 'utf8');
const renderer = simSrc.slice(simSrc.indexOf('const W = 1280'), simSrc.indexOf('function crop('));
const SETUP = { az: 40, el: -12, dist: 6 };

const init = `
(() => {
  const C = { scoreAt: (x, y) => window.DartCam.scoreAt(x, y), get ORDER() { return window.DartCam.ORDER; } };
  ${renderer}
  const cam = camera(${SETUP.az}, ${SETUP.el}, ${SETUP.dist});
  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
  const g = canvas.getContext('2d');
  let board = null, darts = [], hide = false;
  function frame() {
    if (!board && window.DartCam) board = renderBoard(cam);
    if (!board) return;
    const img = Float32Array.from(board);
    darts.forEach((d) => drawDart(img, cam, d, true));
    const out = g.createImageData(W, H);
    for (let i = 0, j = 0; i < W * H * 3; i += 3, j += 4) {
      out.data[j] = img[i] + gauss() * 2; out.data[j + 1] = img[i + 1] + gauss() * 2; out.data[j + 2] = img[i + 2] + gauss() * 2; out.data[j + 3] = 255;
      if (hide && (j / 4) % W > W * 0.35) { out.data[j] = 90; out.data[j + 1] = 60; out.data[j + 2] = 50; }
    }
    g.putImageData(out, 0, 0);
  }
  setInterval(frame, 120);
  window.__sim = {
    setDarts(list) { darts = list; }, setHide(h) { hide = h; },
    cal() { return [[0, 1], [1, 0], [0, -1], [-1, 0]].map((p) => proj(cam, [p[0], p[1], 0])); },
    truth(d) { return window.DartCam.scoreAt(d.x, d.y); }
  };
  navigator.mediaDevices.getUserMedia = async () => canvas.captureStream(10);
})();`;

(async () => {
  await new Promise((r) => server.listen(0, r));
  const base = 'http://localhost:' + server.address().port;
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(init);
  await page.goto(base + '/');
  // Neues X01-Spiel starten
  await page.click('text=Spiel starten').catch(async () => { await page.click('[data-a="startGame"]'); });
  await page.waitForSelector('.cam-btn');
  await page.screenshot({ path: (process.env.SHOTS || require("os").tmpdir()) + '/1-spiel-mit-kamera-knopf.png' });
  await page.click('.cam-btn');

  await page.waitForFunction(() => window.DartCam.phase === 'calibrating', null, { timeout: 15000 });
  await page.waitForTimeout(800);
  await page.screenshot({ path: (process.env.SHOTS || require("os").tmpdir()) + '/2-kalibrieren-start.png' });
  // 4 Punkte antippen (mit kleinem Fehler wie ein Finger)
  const cal = await page.evaluate(() => window.__sim.cal());
  for (const [i, p] of cal.entries()) {
    const box = await page.locator('.cam-ov').boundingBox();
    const vw = 1280, vh = 720, sc = Math.min(box.width / vw, box.height / vh);
    const ox = box.x + (box.width - vw * sc) / 2, oy = box.y + (box.height - vh * sc) / 2;
    // grob antippen (bis 1,5 Bildschirm-Pixel daneben, wie mit dem Finger auf der Lupe)
    const x = ox + p[0] * sc + (i % 2 ? 1.5 : -1.5), y = oy + p[1] * sc + (i < 2 ? 1.2 : -1.2);
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 0.3, y); await page.mouse.up();
  }
  await page.waitForTimeout(300);
  await page.screenshot({ path: (process.env.SHOTS || require("os").tmpdir()) + '/3-kalibriert.png' });

  await page.click('[data-cam="start"]');
  await page.waitForFunction(() => window.DartCam.status === 'ready', null, { timeout: 15000 });

  const remaining = () => page.evaluate(() => document.querySelector('.pcard.active .rest, .pcard .rest').textContent);
  const darts = [
    { x: 0.03, y: 0.6, tx: 0.05, ty: 0.15, k: 0 },   // T20
    { x: -0.232, y: 0.713, tx: -0.05, ty: 0.2, k: 1 }, // 5
    { x: 0.2, y: 0.45, tx: 0.1, ty: 0.1, k: 2 }      // 1
  ];
  const results = [];
  const on = [];
  for (const d of darts) {
    on.push(d);
    await page.evaluate((l) => window.__sim.setDarts(l), on);
    const before = await page.evaluate(() => document.querySelectorAll('.slots .slot').length && Array.from(document.querySelectorAll('.slots .slot')).map((s) => s.textContent).join(','));
    await page.waitForTimeout(2200);
    const slots = await page.evaluate(() => Array.from(document.querySelectorAll('.slots .slot')).map((s) => s.textContent).join(','));
    const truth = await page.evaluate((x) => window.__sim.truth(x), d);
    const dbg = await page.evaluate(() => window.DartCam.debug());
    results.push({ truth: truth, slotsAfter: slots, got: dbg.last && dbg.last.score, board: dbg.last && dbg.last.board.map((v) => +v.toFixed(3)), trueBoard: [d.x, d.y], method: dbg.last && dbg.last.method, foot: dbg.foot });
  }
  const status1 = await page.evaluate(() => window.DartCam.status);
  await page.screenshot({ path: (process.env.SHOTS || require("os").tmpdir()) + '/4-nach-drei-darts.png' });
  // Pfeile ziehen: Person verdeckt kurz, dann leere Scheibe
  await page.evaluate(() => window.__sim.setHide(true)); await page.waitForTimeout(700);
  await page.evaluate(() => { window.__sim.setHide(false); window.__sim.setDarts([]); }); await page.waitForTimeout(1800);
  const status2 = await page.evaluate(() => window.DartCam.status);
  // Spieler 2: ein Dart
  await page.evaluate(() => window.__sim.setDarts([{ x: 0.0, y: -0.97, tx: 0, ty: 0.15, k: 3 }])); // D3
  await page.waitForTimeout(2200);
  const slotsP2 = await page.evaluate(() => Array.from(document.querySelectorAll('.slots .slot')).map((s) => s.textContent).join(','));
  // Falsch erkannt? Rückgängig, dann per Hand richtig eintragen – Kamera muss danach weiterzählen
  await page.click('[data-a="undo"]'); await page.waitForTimeout(300);
  const afterUndo = await page.evaluate(() => ({ slots: Array.from(document.querySelectorAll('.slots .slot')).map((s) => s.textContent).join(','), status: window.DartCam.status }));
  await page.click('[data-a="mult"][data-v="2"]'); await page.click('[data-a="dart"][data-v="3"]'); await page.waitForTimeout(300);
  await page.evaluate(() => window.__sim.setDarts([{ x: 0.0, y: -0.97, tx: 0, ty: 0.15, k: 3 }, { x: 0.45, y: -0.1, tx: 0, ty: 0.15, k: 0 }])); // + 10
  await page.waitForTimeout(2200);
  const afterManual = await page.evaluate(() => Array.from(document.querySelectorAll('.slots .slot')).map((s) => s.textContent).join(','));
  // Ein Pfeil fällt heraus: darf nichts eintragen
  await page.evaluate(() => window.__sim.setDarts([{ x: 0.0, y: -0.97, tx: 0, ty: 0.15, k: 3 }]));
  await page.waitForTimeout(2200);
  const afterFallOut = await page.evaluate(() => Array.from(document.querySelectorAll('.slots .slot')).map((s) => s.textContent).join(','));
  // Kamera aus über das Fenster
  await page.click('.cam-btn'); await page.waitForTimeout(400);
  await page.screenshot({ path: (process.env.SHOTS || require("os").tmpdir()) + '/5-kamera-fenster-laufend.png' });
  await page.click('[data-cam="diag"]'); await page.waitForTimeout(600);
  const diag = await page.evaluate(() => { const d = document.querySelector('.cam-diag'); return d && !d.hidden ? d.textContent : ''; });
  await page.screenshot({ path: (process.env.SHOTS || require("os").tmpdir()) + '/6-diagnose.png' });
  await page.click('[data-cam="diag"]');
  const rests = await page.evaluate(() => Array.from(document.querySelectorAll('.pcard .rest')).map((s) => s.textContent));
  await page.click('[data-cam="stop"]'); await page.waitForTimeout(300);
  const afterStop = await page.evaluate(() => ({ phase: window.DartCam.phase, tracks: document.querySelector('.cam-panel video').srcObject }));
  console.log(JSON.stringify({ diag, results, status1, status2, slotsP2, afterUndo, afterManual, afterFallOut, afterStop, rests, errors }, null, 1));
  const ok = /Rauschen/.test(diag) && results.every((r) => r.got && r.got.s === r.truth.s && r.got.m === r.truth.m) && status1 === 'pull' && status2 === 'ready' && slotsP2.startsWith('D3') &&
    afterUndo.slots === '–,–,–' && afterUndo.status === 'ready' && afterManual === 'D3,10,–' && afterFallOut === 'D3,10,–' && afterStop.phase === 'off' && afterStop.tracks === null && !errors.length;
  console.log(ok ? 'OK: alle Würfe richtig erkannt' : 'FEHLER: siehe oben');
  process.exitCode = ok ? 0 : 1;
  await browser.close(); server.close();
})().catch((e) => { console.error(e); process.exit(1); });
