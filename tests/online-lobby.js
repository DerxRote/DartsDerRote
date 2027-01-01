/* Online-Spiel: zwei Geräte (zwei getrennte Browser) spielen über den echten Worker mit lokaler Datenbank.
   Aufruf: npm install && node tests/online-lobby.js   (SHOTS=<Ordner> legt zusätzlich Bilder ab) */
'use strict';
const path = require('path'), fs = require('fs'), os = require('os');
const { spawn } = require('child_process');
const { chromium, devices } = require('playwright');
const ROOT = path.join(__dirname, '..'), PORT = 8799, BASE = 'http://localhost:' + PORT;
const checks = [];
const expect = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); checks.push(ok); console.log((ok ? 'ok   ' : 'FEHLER ') + name + (ok ? '' : '\n       ist ' + JSON.stringify(got) + '\n       soll ' + JSON.stringify(want))); };

const api = async (url, body) => {
  const r = await fetch(BASE + url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  return { status: r.status, data: await r.json().catch(() => null) };
};

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'darts-online-'));
  const srv = spawn(path.join(ROOT, 'node_modules/.bin/wrangler'), ['dev', '--port', String(PORT), '--persist-to', tmp, '--var', 'DEV_SKIP_AUTH_EMAIL:test@example.com', '--var', 'INVITE_CODE:test'],
    { cwd: ROOT, detached: true, env: Object.assign({}, process.env, { CI: '1', WRANGLER_SEND_METRICS: 'false' }) });
  let out = ''; srv.stdout.on('data', (d) => { out += d; }); srv.stderr.on('data', (d) => { out += d; });
  let browser;
  try {
    for (let i = 0; ; i++) { try { if ((await api('/api/me')).status === 200) break; } catch (e) { /* startet noch */ } if (i > 60) throw new Error('Worker startet nicht:\n' + out); await new Promise((r) => setTimeout(r, 500)); }

    expect('Ohne Freischaltung keine Lobby', (await api('/api/lobby', { action: 'create' })).status, 403);
    await api('/api/join', { code: 'test' });
    const people = ['Anna', 'Ben', 'Cem'].map((name, i) => ({ uuid: 'P-' + i, name, colorIndex: i, createdAt: '2026-01-01T00:00:0' + i + '.000Z' }));
    await api('/api/sync', { ops: people.map((p) => ({ kind: 'players', uuid: p.uuid, data: p })) });

    // ---- Server-Regeln
    const A = 'device-aaaaaaaaaaaa', B = 'device-bbbbbbbbbbbb';
    const pl = (i) => ({ id: 'P-' + i, name: people[i].name, colorIndex: i });
    const setup = { variant: 'x01', startScore: 101, legsToWin: 1, inMode: 'straight', outMode: 'straight' };
    const made = await api('/api/lobby', { action: 'create', device: A, player: pl(0), setup });
    const code = made.data.code;
    const say = (action, device, extra) => api('/api/lobby', Object.assign({ action, code, device }, extra));
    expect('PIN hat 4 Ziffern', /^\d{4}$/.test(code), true);
    expect('Allein kann man nicht starten', (await say('start', A, { setup })).data.error, 'alone');
    expect('Fremdes Gerät sieht die Lobby nicht', (await say('state', B)).status, 410);
    expect('Falsche PIN', (await api('/api/lobby', { action: 'join', code: code === '0000' ? '0001' : '0000', device: B, player: pl(1) })).status, 404);
    expect('Spieler schon vergeben', (await say('join', B, { player: pl(0) })).data.error, 'taken');
    const joined = (await say('join', B, { player: pl(1) })).data;
    expect('Beigetreten, ohne fremde Gerätekennung', [joined.seats.map((s) => s.mine), JSON.stringify(joined).includes(A)], [[false, true], false]);
    expect('Nur der Ersteller startet', (await say('start', B, { setup })).status, 403);
    const game = (await say('start', A, { setup })).data.game.id;
    const add = (dev, n, s, m) => say('add', dev, { game, n, d: { s, m } });
    expect('B ist nicht dran', (await add(B, 0, 20, 1)).data.error, 'turn');
    expect('Ungültiger Dart', (await add(A, 0, 25, 3)).status, 400);
    await add(A, 0, 20, 3);
    expect('Wiederholter Dart zählt einmal', (await add(A, 0, 20, 3)).data.game.log.length, 1);
    const race = await Promise.all([add(A, 1, 1, 1), add(A, 1, 2, 1), add(A, 1, 3, 1)]);
    expect('Gleichzeitig: genau einer gewinnt', race.filter((r) => r.status === 200).length, 1);
    await add(A, 2, 0, 1);
    expect('B darf A nicht zurücknehmen', (await say('undo', B, { game, n: 3 })).data.error, 'turn');
    expect('A nimmt zurück', (await say('undo', A, { game, n: 3 })).data.game.log.length, 2);
    await say('leave', B);
    expect('Verlassen beendet das Spiel', !!(await say('state', A)).data.game.endedAt, true);
    await say('leave', A);
    expect('Leere Lobby ist gelöscht', (await say('join', A, { player: pl(0) })).status, 404);
    expect('Abgebrochenes Spiel nicht gespeichert', (await api('/api/data')).data.games.length, 0);

    // ---- Oberfläche mit zwei Geräten
    browser = await chromium.launch();
    const errors = [];
    const open = async (opts) => {
      const ctx = await browser.newContext(Object.assign({}, opts, { reducedMotion: 'reduce' }));
      const p = await ctx.newPage(); p.setDefaultTimeout(8000);
      p.on('pageerror', (e) => errors.push(String(e)));
      await p.goto(BASE + '/app/'); await p.getByText('Online zusammen spielen').click();
      return p;
    };
    const shot = async (p, name) => { if (process.env.SHOTS) await p.screenshot({ path: path.join(process.env.SHOTS, name + '.png') }); };
    const a = await open(devices['iPhone 13']), b = await open(devices['Galaxy S9+']);
    await a.selectOption('#onlinePlayer', 'P-0');
    await shot(a, 'online-start');
    await a.click('[data-a=onlineCreate]');
    const pin = (await a.locator('.pin-card b').textContent()).trim();
    await a.selectOption('#startScore', '101');
    await a.click('[data-a=outMode][data-v=straight]');
    await b.selectOption('#onlinePlayer', 'P-1');
    await b.fill('#onlinePin', pin); await b.click('[data-f=onlineJoin] button');
    await b.getByText('Gespielt wird', { exact: true }).waitFor();
    await b.getByText('101 · Straight Out').waitFor();
    await a.locator('.row', { hasText: 'Ben' }).first().waitFor();
    // dritter Spieler am Gerät von Ben
    await b.selectOption('#onlineAdd', 'P-2');
    await a.locator('.row', { hasText: 'Cem' }).first().waitFor();
    await shot(a, 'online-lobby'); await shot(b, 'online-lobby-gast');
    await a.click('[data-a=onlineStart]');
    await b.locator('.scoreboard').waitFor();

    const rest = (p, i) => p.locator('.pcard[data-idx="' + i + '"] .rest').textContent();
    const key = async (p, s, m) => { if (m > 1) await p.click('[data-a=mult][data-v="' + m + '"]'); await p.click('[data-a=dart][data-v="' + s + '"]'); };
    const until = async (name, fn, want) => { let v; for (let i = 0; i < 50; i++) { v = await fn(); if (v === want) break; await new Promise((r) => setTimeout(r, 150)); } expect(name, v, want); };
    const locked = (p) => p.locator('[data-a=dart][data-v="20"]').isDisabled();
    expect('Bens Tastenfeld ist gesperrt, Annas frei', [await locked(b), await locked(a)], [true, false]);
    await key(a, 20, 3); await until('Ben sieht Annas ersten Dart', () => rest(b, 0), '41');
    await shot(b, 'online-warten');
    await key(a, 0, 1); await key(a, 0, 1);
    await until('Ben ist dran', () => locked(b), false);
    expect('Anna ist gesperrt, darf aber zurücknehmen', [await locked(a), await a.locator('[data-a=undo]').isDisabled()], [true, false]);
    await a.click('[data-a=undo]');
    await until('Nach Annas Rückgängig ist Ben wieder gesperrt', () => locked(b), true);
    await key(a, 1, 1); await until('Korrektur kommt an', () => rest(b, 0), '40');
    await until('Ben wieder dran', () => locked(b), false);
    // Neuladen mitten im Spiel
    await b.reload(); await b.locator('.scoreboard').waitFor();
    expect('Nach Neuladen gleicher Stand', [await rest(b, 0), await locked(b)], ['40', false]);
    // Verbindungsabbruch: Darts werden nachgereicht
    await b.context().setOffline(true);
    await key(b, 20, 3); await key(b, 20, 2);
    await b.getByText('Verbinde …').waitFor();
    await b.context().setOffline(false);
    await until('Darts nach Abbruch nachgereicht', () => rest(a, 1), '1');
    await shot(a, 'online-gegner-wirft');
    await key(b, 1, 1);                                   // Ben gewinnt
    await a.getByText('Ben gewinnt!').waitFor();
    await shot(a, 'online-sieg');
    await a.click('[data-a=continueGame]');               // um Platz 2: Cem (Gerät B), dann Anna
    await until('Cem spielt auf Bens Gerät weiter', () => locked(b), false);
    for (let i = 0; i < 3; i++) await key(b, 0, 1);
    await until('Anna ist dran', () => locked(a), false);
    await key(a, 20, 2);
    await b.getByText('Anna holt Platz 2!').waitFor();
    await b.click('[data-a=showSummary]');
    await a.getByRole('heading', { name: 'Statistik' }).waitFor();
    await b.getByRole('heading', { name: 'Statistik' }).waitFor();
    await shot(a, 'online-statistik');
    const games = (await api('/api/data')).data.games;
    expect('Genau einmal gespeichert, mit Plätzen', games.map((g) => [g.winnerName, g.results.map((r) => r.stats.place)]), [['Ben', [2, 1, 3]]]);

    // ---- Nochmal: Cricket, abbrechen
    await a.click('[data-a=closeGame]'); await b.click('[data-a=closeGame]');
    await a.click('[data-a=variant][data-v=killer]');
    await b.getByText('Killer · 3 Leben').waitFor();
    await a.click('[data-a=onlineStart]');
    await b.locator('.killers').waitFor();
    expect('Killer: gleiche Zahlen auf beiden Geräten', await a.locator('.knum').allTextContents(), await b.locator('.knum').allTextContents());
    await a.click('[data-a=quitParty]'); await a.click('.dialog .danger');
    await b.getByText('Das Online-Spiel wurde beendet.').waitFor();
    await a.click('[data-a=variant][data-v=cricket]'); await a.click('[data-a=onlineStart]');
    await b.locator('.cricket').waitFor();
    await key(a, 20, 3);
    await until('Cricket-Stand kommt an', () => b.locator('.cricket .mk circle').count(), 1);
    await shot(b, 'online-cricket');
    await a.click('[data-a=quitParty]'); await a.click('.dialog .danger');
    await b.locator('.pin-card').waitFor();
    await a.click('[data-a=onlineLeave]');
    await b.locator('[data-a=onlineStart]').waitFor();
    expect('Ben übernimmt die Lobby', await b.locator('.pin-card b').textContent(), pin);
    expect('Keine Fehler im Browser', errors, []);
  } catch (e) { checks.push(false); console.log('FEHLER ' + (e.stack || e)); if (process.env.VERBOSE) console.log(out); } finally {
    if (browser) await browser.close();
    try { process.kill(-srv.pid, 'SIGTERM'); } catch (e) { /* schon beendet */ }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(checks.filter(Boolean).length + ' von ' + checks.length + ' Prüfungen in Ordnung');
  process.exit(checks.every(Boolean) ? 0 : 1);
})();
