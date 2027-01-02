/* Namenseingabe: Getippte Buchstaben dürfen nicht verschwinden, wenn sich nebenher etwas ändert
   (Android-Tastatur geht auf und verkleinert das Fenster, Hinweis blendet sich aus, Abgleich mit dem Server).
   Aufruf: node tests/name-input.js */
'use strict';
const path = require('path'), fs = require('fs'), http = require('http');
const { chromium, devices } = require('playwright');
const ROOT = path.join(__dirname, '..', 'public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const store = { players: {}, games: {}, trainings: {} }; // steht für die Datenbank
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(req.url.split('?')[0]);
  const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (p === '/api/data') return json({ email: 'test@example.com', players: Object.values(store.players), games: Object.values(store.games), trainings: Object.values(store.trainings) });
  if (p === '/api/sync') {
    let body = ''; req.on('data', (d) => { body += d; });
    return req.on('end', () => { JSON.parse(body).ops.forEach((o) => { if (o.data) store[o.kind][o.uuid] = o.data; else delete store[o.kind][o.uuid]; }); json({ ok: true }); });
  }
  const f = path.join(ROOT, p.endsWith('/') ? p + 'index.html' : p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
let bad = 0;
const expect = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log((ok ? 'ok   ' : 'FEHLER ') + name + (ok ? '' : ': ist ' + JSON.stringify(got) + ', soll ' + JSON.stringify(want))); };

(async () => {
  await new Promise((r) => server.listen(0, r));
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['Pixel 7'], serviceWorkers: 'block' });
  const pg = await ctx.newPage();
  pg.setDefaultTimeout(5000);
  const errs = []; pg.on('pageerror', (e) => errs.push(String(e)));
  const full = pg.viewportSize();
  const keyboard = async (open) => { await pg.setViewportSize({ width: full.width, height: open ? full.height - 330 : full.height }); await pg.waitForTimeout(200); };
  const val = (id) => pg.evaluate((i) => { const el = document.getElementById(i); return el && el.value; }, id);
  const tap = (sel) => pg.locator(sel).first().tap();

  // Tippen, während die Tastatur auf- und zugeht. `same` = das Feld wurde nicht ausgetauscht (sonst bricht die Tastatur das Wort ab).
  async function typeWithKeyboard(name, id) {
    await pg.locator('#' + id).tap();
    await pg.evaluate((i) => { document.getElementById(i).dataset.probe = '1'; }, id);
    await pg.keyboard.type('An');
    await keyboard(true);
    await pg.keyboard.type('na');
    await keyboard(false);
    await pg.keyboard.type('bel');
    expect(name + ': Text bleibt', await val(id), 'Annabel');
    expect(name + ': Feld bleibt dasselbe', await pg.evaluate((i) => document.getElementById(i).dataset.probe === '1' && document.activeElement.id === i, id), true);
  }

  await pg.goto('http://localhost:' + server.address().port + '/app/');
  await pg.waitForTimeout(400);

  await tap('[data-a="openAddPlayers"]');
  await typeWithKeyboard('Neues Spiel', 'newPlayerName');

  // Wortvorschlag der Tastatur (noch nicht bestätigtes Wort) übersteht das Aufgehen der Tastatur.
  await pg.locator('#newPlayerName').fill('');
  const cdp = await ctx.newCDPSession(pg);
  await cdp.send('Input.imeSetComposition', { text: 'Be', selectionStart: 2, selectionEnd: 2 });
  await keyboard(true);
  await cdp.send('Input.imeSetComposition', { text: 'Ben', selectionStart: 3, selectionEnd: 3 });
  await cdp.send('Input.insertText', { text: 'Ben' });
  expect('Wortvorschlag: Text bleibt', await val('newPlayerName'), 'Ben');
  // Abgleich und Drehen des Handys mitten im Tippen
  await pg.evaluate(() => window.dispatchEvent(new Event('online')));
  await pg.setViewportSize({ width: full.height, height: full.width }); await pg.waitForTimeout(300);
  await pg.setViewportSize(full); await pg.waitForTimeout(300);
  await pg.keyboard.type('no');
  expect('Abgleich und Drehen: Text bleibt', await val('newPlayerName'), 'Benno');
  await tap('[data-f="createSelect"] button');
  expect('Spieler angelegt, Feld wieder leer', [await val('newPlayerName'), Object.values(await pg.evaluate(() => JSON.parse(localStorage.getItem('darts.friends.data.v1')).players.map((p) => p.name)))], ['', ['Benno']]);
  await tap('[data-a="closeSheet"]');

  // Spieler-Seite: Hinweis blendet sich nach 3 s aus, während man tippt
  await tap('[data-a="tab"][data-v="players"]');
  await tap('[data-a="newPlayerDialog"]');
  await typeWithKeyboard('Spieler-Seite', 'dlgName');
  await tap('.dialog [type="submit"]');
  expect('Dialog zu, Spieler in der Liste', await pg.evaluate(() => [!document.querySelector('.dialog'), document.body.innerText.includes('Annabel')]), [true, true]);

  // Abgleich kommt an, während der Finger noch auf dem Knopf liegt: Der Tipp zählt trotzdem.
  const plus = await pg.locator('[data-a="newPlayerDialog"]').first().boundingBox();
  await pg.mouse.move(plus.x + plus.width / 2, plus.y + plus.height / 2);
  await pg.mouse.down();
  await pg.evaluate(() => window.dispatchEvent(new Event('online')));
  await pg.waitForTimeout(300);
  await pg.mouse.up();
  expect('Tipp während des Abgleichs zählt', await pg.locator('#dlgName').count(), 1);
  await tap('[data-a="closeDialog"]');

  // Umbenennen und direkt danach einen Knopf antippen: ein Tipp genügt
  await pg.getByText('Annabel').first().tap();
  await pg.locator('#playerName').fill('Anna');
  await keyboard(true); await keyboard(false);
  expect('Umbenennen: Text bleibt', await val('playerName'), 'Anna');
  await pg.locator('.back').click();
  expect('Umbenannt und zurück mit einem Tipp', await pg.evaluate(() => [!document.getElementById('playerName'), document.querySelector('.main').innerText.includes('Annabel'), document.querySelector('.main').innerText.includes('Anna')]), [true, false, true]);

  // Online: PIN-Hinweis erscheint und verschwindet, der Name daneben bleibt stehen
  await tap('[data-a="tab"][data-v="play"]');
  await tap('[data-a="openOnline"]');
  await pg.locator('#onlinePlayer').selectOption({ label: 'Anna' });
  await pg.locator('#onlinePin').fill('12');
  await tap('[data-f="onlineJoin"] button');
  await typeWithKeyboard('Online', 'onlineNewPlayer');
  await pg.waitForTimeout(3300);
  expect('Hinweis ausgeblendet, Name und PIN bleiben', [await pg.locator('.toast').count(), await val('onlineNewPlayer'), await val('onlinePin')], [0, 'Annabel', '12']);

  expect('Keine Fehler auf der Seite', errs, []);
  await b.close(); server.close();
  console.log(bad ? bad + ' Prüfung(en) fehlgeschlagen' : 'Alles in Ordnung');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
