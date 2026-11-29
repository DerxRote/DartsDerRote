/* Prüft im Handy-Format, dass das Tastenfeld beim Werfen nicht nach oben/unten springt
   (Zeilen wie „Ziel: …“, „Finish: …“ oder „Double In …“ reservieren ihren Platz).
   Aufruf: node tests/layout-stable.js */
'use strict';
const path = require('path'), fs = require('fs'), http = require('http');
const { chromium, devices } = require('playwright');
const ROOT = path.join(__dirname, '..', 'public');
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p.endsWith('/')) p += 'index.html';
  const f = path.join(ROOT, p); if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
(async () => {
  await new Promise((r) => server.listen(0, r));
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 740 }, serviceWorkers: 'block' });
  const pg = await ctx.newPage();
  const errs = []; pg.on('pageerror', (e) => errs.push(String(e)));
  await pg.goto('http://localhost:' + server.address().port + '/');
  const padTop = () => pg.evaluate(() => { const k = document.querySelector('.keypad'); return k ? Math.round(k.getBoundingClientRect().top) : null; });
  const results = [];
  // Wirft eine Folge von Darts per Tastenfeld und merkt sich jede Position des Tastenfelds.
  async function run(name, darts) {
    const tops = new Set([await padTop()]);
    for (const [n, m] of darts) {
      await pg.evaluate(([n, m]) => {
        const q = (sel) => document.querySelector(sel);
        if (m > 1 && q('[data-a="mult"][data-v="' + m + '"]')) q('[data-a="mult"][data-v="' + m + '"]').click();
        const k = q('[data-a="dart"][data-v="' + n + '"]:not([disabled])') || q('[data-a="dart"][data-v="0"]');
        if (k) k.click();
      }, [n, m]);
      const t = await padTop(); if (t !== null) tops.add(t);
    }
    results.push({ name, ok: tops.size === 1, tops: [...tops] });
  }
  const seq = (len, seed) => { const out = []; let x = seed; for (let i = 0; i < len; i++) { x = (x * 9301 + 49297) % 233280; out.push([1 + (x % 20), 1 + (x % 3)]); } return out; };

  // X01 mit Double In
  const inBtn = await pg.$('[data-c="inMode"],[data-a="inMode"][data-v="double"]');
  if (inBtn) { const tag = await inBtn.evaluate((e) => e.tagName); if (tag === 'SELECT') await inBtn.selectOption('double'); else await inBtn.click(); }
  await pg.click('[data-a="startGame"]');
  await run('X01 (Double In)', [[5, 1], [7, 1], [20, 2], [20, 3], [19, 3], [18, 1], [1, 1], [25, 1], [3, 2]]);
  await pg.click('[data-a="quitGame"]'); await pg.click('[data-a="quitConfirmed"]');

  await pg.click('[data-a="tab"][data-v="training"]');
  const open = async (m) => { await pg.click('[data-a="openTraining"][data-v="' + m + '"]'); const s = await pg.$('[data-a="startCheckout"]'); if (s) await s.click(); };
  const leave = () => pg.click('[data-a="leaveTraining"]');

  await open('checkout'); await run('Checkout-Training', seq(24, 7)); await leave();
  await open('halveIt'); await run('Halve It', seq(15, 3)); await leave();
  await open('jdc'); await run('JDC (Teil 1)', seq(12, 5)); await leave();

  results.forEach((r) => console.log((r.ok ? '✓ ' : '✗ ') + r.name + (r.ok ? '' : ' – Tastenfeld an Positionen ' + r.tops.join(', '))));
  if (errs.length) console.log('Fehler im Browser:', errs);
  console.log(results.some((r) => !r.ok) || errs.length ? 'FEHLER' : 'OK');
  await b.close(); server.close();
  process.exit(results.some((r) => !r.ok) || errs.length ? 1 : 0);
})();
