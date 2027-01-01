/* Prüft das Weiterspielen nach dem Sieg (X01 und Cricket): Reihenfolge, Plätze, Rückgängig, Speichern.
   Aufruf: node tests/continue-game.js   (SHOTS=<Ordner> legt zusätzlich Bilder ab) */
'use strict';
const path = require('path'), fs = require('fs'), http = require('http');
const { chromium, devices } = require('playwright');
const D = require('../public/js/engine.js');
const ROOT = path.join(__dirname, '..', 'public');
const checks = [];
const expect = (name, got, want) => checks.push({ name, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
const ver = (f, re) => fs.readFileSync(path.join(ROOT, f), 'utf8').match(re)[1];
expect('Version in app.js und sw.js gleich', ver('js/app.js', /APP_VERSION = (\d+)/), ver('sw.js', /darts-v(\d+)/));
const P = (n) => Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: 'S' + (i + 1), colorIndex: i }));
const thr = (e, ...darts) => darts.forEach(([s, m]) => e.throwDart(D.dart(s, m)));
const MISS3 = [[0, 1], [0, 1], [0, 1]];

// ---- X01, ein Leg, 4 Spieler
{
  const e = new D.X01Engine({ startScore: 101, legsToWin: 1, outMode: 'straight' }, P(4));
  thr(e, [20, 1], [0, 1], [0, 1]);              // S1: 81
  thr(e, [20, 3], [20, 2], [1, 1]);             // S2 fertig
  expect('X01: S2 gewinnt, Weiterspielen möglich', [e.isFinished, e.winnerName, e.canContinue], [true, 'S2', true]);
  e.continueGame();
  expect('X01: S3 ist dran, S1 behält 81', [e.isFinished, e.currentIndex, e.states[0].remaining], [false, 2, 81]);
  thr(e, ...MISS3, ...MISS3, ...MISS3);         // S3, S4, S1
  expect('X01: fertiger Spieler wird übersprungen', e.currentIndex, 2);
  e.undo(); expect('X01: Rückgängig nach dem Weiterspielen', [e.currentIndex, e.currentDarts.length], [0, 2]); thr(e, [0, 1]);
  thr(e, [20, 3], [20, 2], [1, 1]);             // S3 fertig
  expect('X01: Platz 2', [e.isFinished, e.placeOf(2), e.winnerName, e.canContinue], [true, 2, 'S2', true]);
  e.continueGame();
  const copy = new D.X01Engine(e.settings, e.players); copy.replay(JSON.parse(JSON.stringify(e.log)));
  expect('X01: nach Neuladen gleicher Stand', [copy.places, copy.currentIndex, copy.isFinished], [e.places, 3, false]);
  e.undo(); expect('X01: Rückgängig nimmt das Weiterspielen zurück', [e.isFinished, e.places.length], [true, 2]);
  e.continueGame();
  thr(e, ...MISS3, [20, 3], [20, 1], [1, 1]);   // S4 daneben, S1 fertig
  expect('X01: letzter Spieler automatisch Letzter, darf aber noch fertig spielen', [e.canContinue, [0, 1, 2, 3].map((i) => e.placeOf(i))], [true, [3, 1, 2, 4]]);
  expect('X01: nur ein Sieger in der Statistik', e.matchStats().map((s) => [s.won, s.place]), [[false, 3], [true, 1], [false, 2], [false, 4]]);
}
// ---- X01 mit 2 Legs, 3 Spieler
{
  const e = new D.X01Engine({ startScore: 101, legsToWin: 2, outMode: 'straight' }, P(3));
  const out = [[20, 3], [20, 2], [1, 1]];
  thr(e, ...out); thr(e, ...out);               // Leg 1: S1, Leg 2: S2 (fängt an)
  thr(e, [20, 2], [0, 1], [0, 1], ...out);      // Leg 3: S3 auf 61, S1 gewinnt
  expect('Legs: S1 gewinnt 2:1:0', [e.winnerName, e.states.map((s) => s.legsWon)], ['S1', [2, 1, 0]]);
  e.continueGame();
  expect('Legs: gleiches Leg geht mit Restpunkten weiter', [e.legIndex, e.currentIndex, e.states.map((s) => s.legsWon), e.states[2].remaining], [2, 1, [2, 1, 0], 61]);
  thr(e, ...out);
  expect('Legs: S2 holt Platz 2', [e.isFinished, e.canContinue, e.placeOf(2)], [true, true, 3]);
}
// ---- Jede Spielerzahl: bis zum letzten Platz ausspielen
for (let n = 2; n <= 8; n++) {
  const e = new D.X01Engine({ startScore: 101, legsToWin: 1, outMode: 'straight' }, P(n));
  const c = new D.CricketEngine(P(n));
  const buttons = [0, 0];
  for (let guard = 0; guard < 999 && !(e.isFinished && !e.canContinue); guard++) {
    if (e.isFinished) { buttons[0]++; e.continueGame(); } else thr(e, [20, 3], [20, 2], [1, 1]);
  }
  for (let guard = 0; guard < 9999 && !(c.isFinished && !c.canContinue); guard++) {
    if (c.isFinished) { buttons[1]++; c.continueGame(); continue; }
    const t = D.CricketEngine.targets.find((x) => c.current.marks[x] < 3);
    thr(c, t === 25 ? [25, 1] : [t, 3]);
  }
  const all = Array.from({ length: n }, (_, i) => i + 1);
  expect(n + ' Spieler: nach jedem Platz geht es weiter', [buttons, e.matchStats().map((s) => s.place).sort((a, b) => a - b), c.stats().map((s) => s.place).sort((a, b) => a - b)], [[n - 1, n - 1], all, all]);
}
{
  const e = new D.X01Engine({ startScore: 101, legsToWin: 1, outMode: 'straight' }, P(1));
  thr(e, [20, 3], [20, 2], [1, 1]);
  expect('Allein: kein Weiterspielen', [e.isFinished, e.canContinue], [true, false]);
}
{
  const e = new D.X01Engine({ startScore: 101, legsToWin: 1, outMode: 'straight' }, P(2));
  thr(e, [20, 3], [20, 2], [1, 1]);
  expect('Zu zweit: Weiterspielen um Platz 2 möglich', [e.isFinished, e.canContinue, 'place' in e.matchStats()[0]], [true, true, false]);
}
// ---- Cricket
{
  const close = [[20, 3], [19, 3], [18, 3], [17, 3], [16, 3], [15, 3], [25, 2], [25, 1], [0, 1]];
  const e = new D.CricketEngine(P(4));
  for (let r = 0; r < 3; r++) {
    if (r === 0) thr(e, ...close.slice(0, 3)); else if (r === 1) thr(e, ...close.slice(3, 6)); else thr(e, [25, 2], [25, 1]);
    if (r < 2) thr(e, ...close.slice(r * 3, r * 3 + 3), ...MISS3, ...MISS3);
  }
  expect('Cricket: S1 gewinnt', [e.winnerName, e.canContinue], ['S1', true]);
  e.continueGame();
  thr(e, [25, 2], [25, 1]);
  expect('Cricket: S2 holt Platz 2', [e.places, e.canContinue], [[0, 1], true]);
  e.continueGame();
  thr(e, ...MISS3); expect('Cricket: S3 und S4 wechseln sich ab', e.currentIndex, 3);
  thr(e, ...MISS3); expect('Cricket: zurück zu S3', e.currentIndex, 2);
}
{
  // S2 hat alles zu, liegt aber nach Punkten hinter S1: Sobald S1 fertig ist, ist Platz 2 sofort sicher.
  const e = new D.CricketEngine(P(4));
  thr(e, [20, 3], [20, 3], [19, 3], [20, 3], [19, 3], [18, 3], ...MISS3, ...MISS3);
  thr(e, [18, 3], [17, 3], [16, 3], [17, 3], [16, 3], [15, 3], ...MISS3, ...MISS3);
  thr(e, [15, 3], [25, 1], [0, 1], [25, 2], [25, 1], [0, 1], ...MISS3, ...MISS3);
  expect('Cricket: S2 hat alles zu, aber weniger Punkte', [e.isFinished, e.states[0].points, e.states[1].points], [false, 60, 0]);
  thr(e, [25, 2]);
  e.continueGame();
  expect('Cricket: Platz 2 sofort sicher', [e.isFinished, e.places], [true, [0, 1]]);
  e.undo(); expect('Cricket: Zurück zum Sieg', [e.isFinished, e.places], [true, [0]]);
}

// ---- Oberfläche (Gastmodus mit 3 Spielern)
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
  const shot = async (n) => { if (process.env.SHOTS) { await pg.waitForTimeout(2800); await pg.screenshot({ path: path.join(process.env.SHOTS, n + '.png') }); } };
  const click = (sel) => pg.click(sel);
  const dart = async (n, m) => { if (m > 1) await click('[data-a="mult"][data-v="' + m + '"]'); await click('[data-a="dart"][data-v="' + n + '"]'); };
  const out = async () => { await dart(20, 3); await dart(1, 1); await dart(20, 2); };
  const miss = async () => { for (let i = 0; i < 3; i++) await dart(0, 1); };
  const title = () => pg.textContent('.dialog h2');
  const top = () => pg.evaluate(() => Math.round(document.querySelector('.keypad').getBoundingClientRect().top));
  await pg.goto('http://localhost:' + server.address().port + '/');
  await click('[data-a="openAddPlayers"]'); await click('[data-a="selectPlayer"]'); await click('[data-a="closeSheet"]');
  await pg.selectOption('[data-c="startScore"]', '101');
  await click('[data-a="startGame"]');
  const before = await top();
  await out();
  expect('Fenster: Sieger', await title(), 'Spieler 1 gewinnt!');
  await shot('weiterspielen-sieg');
  await click('[data-a="continueGame"]');
  expect('Spieler 2 ist dran', await pg.textContent('.turn'), 'Spieler 2 ist dran');
  expect('Tastenfeld springt nicht', await top(), before);
  await miss(); await dart(20, 1);
  expect('Karte des Spielers, der dran ist, bleibt im Bild', await pg.evaluate(() => {
    const c = document.querySelector('.pcard.active').getBoundingClientRect(); return c.left >= 0 && c.right <= window.innerWidth;
  }), true);
  await shot('weiterspielen-platz');
  await click('[data-a="quitGame"]');
  expect('Beenden speichert das Ergebnis', await title(), 'Spiel beenden?');
  await click('[data-a="quitCancel"]'); await click('[data-a="undo"]');
  await out();
  expect('Fenster: Platz 2, letzter darf fertig spielen', [await title(), await pg.textContent('[data-a="continueGame"]'), await pg.textContent('.dialog .btn.primary')], ['Spieler 3 holt Platz 2!', 'Um Platz 3 weiterspielen', 'Beenden und Statistik anzeigen']);
  await shot('weiterspielen-dritt');
  await click('[data-a="continueGame"]');
  expect('Zu dritt: Spieler 2 spielt um Platz 3', await pg.textContent('.turn'), 'Spieler 2 ist dran');
  await out();
  expect('Zu dritt: alle fertig', [await title(), await pg.$('[data-a="continueGame"]')], ['Spieler 2 holt Platz 3!', null]);
  await click('[data-a="showSummary"]');
  expect('Statistik nach Platz sortiert', await pg.$$eval('.scard .top', (l) => l.map((x) => x.innerText.replace(/\s+/g, ' ').trim().slice(2))), ['Spieler 1', 'Spieler 3 Platz 2', 'Spieler 2 Platz 3']);
  await shot('weiterspielen-statistik');
  await click('[data-a="closeGame"]');
  // Vorzeitig beenden: Sieg bleibt gespeichert
  await click('[data-a="startGame"]'); await out(); await click('[data-a="continueGame"]'); await dart(5, 1);
  await click('[data-a="quitGame"]'); await click('.dialog [data-a="showSummary"]'); await click('[data-a="closeGame"]');
  await click('[data-a="tab"][data-v="history"]');
  expect('Verlauf: beide Spiele mit Sieger', await pg.$$eval('.rowwrap .win', (l) => l.map((x) => x.textContent)), ['Spieler 1', 'Spieler 1']);

  // Cricket
  await click('[data-a="tab"][data-v="play"]'); await click('[data-a="variant"][data-v="cricket"]'); await click('[data-a="startGame"]');
  for (const r of [[[20, 3], [19, 3], [18, 3]], [[17, 3], [16, 3], [15, 3]]]) { for (const [n, m] of r) await dart(n, m); await miss(); await miss(); }
  await dart(25, 2); await dart(25, 1);
  expect('Cricket: Sieger', await title(), 'Spieler 1 gewinnt!');
  await click('[data-a="continueGame"]');
  expect('Cricket: Spieler 2 ist dran', await pg.textContent('.turn'), 'Spieler 2 ist dran');
  await shot('weiterspielen-cricket');
  await click('[data-a="quitParty"]'); await click('.dialog [data-a="partySummary"]');
  expect('Cricket: gespeichert', await pg.textContent('.summary-head h2'), 'Spieler 1 gewinnt');
  await click('[data-a="closeParty"]');

  // Killer läuft wie bisher (Dialoge teilen sich den Code)
  await click('[data-a="variant"][data-v="killer"]'); await click('[data-a="startGame"]');
  const nums = await pg.$$eval('.knum', (l) => l.map((x) => +x.textContent.slice(1)));
  await dart(nums[0], 2); await dart(nums[1], 2); await click('[data-a="quitParty"]');
  expect('Killer: Abbrechen ohne Sieger', await title(), 'Spiel abbrechen?');
  await click('[data-a="partyQuitCancel"]');
  await dart(nums[1], 2); await miss(); await miss();
  await dart(nums[1], 2); await dart(nums[2], 2); await dart(nums[2], 2); await miss(); await dart(nums[2], 2);
  expect('Killer: Sieger und alle Plätze', [await title(), await pg.$('[data-a="continueGame"]'), await pg.textContent('.dialog p')], ['Spieler 1 gewinnt!', null, 'Platz 2: Spieler 3Platz 3: Spieler 2']);

  // Freunde-Bereich zu viert: bis Platz 3 ausspielen, danach ist Schluss
  await pg.goto('http://localhost:' + server.address().port + '/impressum.html');
  await pg.evaluate(() => {
    const ps = ['Anna', 'Ben', 'Cem', 'Dora'].map((n, i) => ({ uuid: 'p' + i, name: n, colorIndex: i, createdAt: '2026-01-0' + (i + 1) + 'T00:00:00Z' }));
    localStorage.setItem('darts.friends.data.v1', JSON.stringify({ players: ps, games: [], trainings: [] }));
    localStorage.setItem('darts.friends.prefs.v1', JSON.stringify({ game: { startScore: 101, selected: ps.map((p) => p.uuid) } }));
  });
  await pg.goto('http://localhost:' + server.address().port + '/app/');
  const first = () => pg.textContent('.pcard .who .ellipsis');
  const rest = (name) => pg.$$eval('.pcard', (l, name) => l.find((c) => c.innerText.includes(name)).querySelector('.rest').textContent, name);
  await click('[data-a="startGame"]');
  await dart(20, 1); await dart(0, 1); await dart(0, 1);  // Anna auf 81
  await out();                                            // Ben fertig
  expect('Zu viert: Ben gewinnt', [await title(), await pg.textContent('[data-a="continueGame"]')], ['Ben gewinnt!', 'Um Platz 2 weiterspielen']);
  await click('[data-a="continueGame"]');
  expect('Zu viert: Ben ist raus, Cem ist dran, Anna behält 81', [await first(), await pg.textContent('.turn'), await rest('Anna')], ['Anna', 'Cem ist dran', '81']);
  await pg.reload();
  expect('Zu viert: Neuladen mitten im Weiterspielen', [await pg.textContent('.turn'), await rest('Anna')], ['Cem ist dran', '81']);
  await out();
  expect('Zu viert: Cem holt Platz 2, Knopf für Platz 3', [await title(), await pg.textContent('[data-a="continueGame"]')], ['Cem holt Platz 2!', 'Um Platz 3 weiterspielen']);
  await shot('weiterspielen-viert');
  await click('[data-a="continueGame"]');
  await miss(); await dart(20, 3); await dart(1, 1); await dart(10, 2);
  expect('Zu viert: Anna holt Platz 3', [await title(), await pg.textContent('[data-a="continueGame"]')], ['Anna holt Platz 3!', 'Um Platz 4 weiterspielen']);

  checks.forEach((c) => console.log((c.ok ? '✓ ' : '✗ ') + c.name + (c.ok ? '' : ' – bekommen ' + JSON.stringify(c.got) + ', erwartet ' + JSON.stringify(c.want))));
  if (errs.length) console.log('Fehler im Browser:', errs);
  const bad = errs.length || checks.some((c) => !c.ok);
  console.log(bad ? 'FEHLER' : 'OK: alle ' + checks.length + ' Prüfungen bestanden');
  await b.close(); server.close();
  process.exit(bad ? 1 : 0);
})();
