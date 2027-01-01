/*
 * Online-Spiel: Lobby mit PIN.
 *
 * Eine Lobby ist eine Zeile in der Tabelle lobbies (PIN, Versionszähler, JSON). Die Geräte fragen regelmäßig nach,
 * ob es eine neuere Version gibt. Jedes Gerät weist sich mit einer zufälligen Kennung aus, die nie an andere Geräte
 * geht; E-Mail-Adressen stehen nicht in der Lobby. Der Server spielt das Wurfprotokoll mit derselben Spiellogik nach
 * wie die App und nimmt nur Darts von dem Gerät an, dessen Spieler gerade dran ist.
 */
import D from '../public/js/engine.js';

const LIFETIME = 24 * 3600;        // Lobbys ohne Aktion werden nach einem Tag gelöscht
const MAX_SEATS = 8;
const MAX_LOG = 6000;
const RETRIES = 6;

class Refuse extends Error {
  constructor(status, error, message) { super(message); this.status = status; this.error = error; }
}
const gone = () => new Refuse(410, 'gone', 'Diese Lobby gibt es nicht mehr.');
const nowSec = () => Math.floor(Date.now() / 1000);

export const LOBBY_SCHEMA = 'CREATE TABLE IF NOT EXISTS lobbies (code TEXT PRIMARY KEY, version INTEGER NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL)';

export const cleanupLobbies = (db) => db.prepare('DELETE FROM lobbies WHERE updated_at < ?1').bind(nowSec() - LIFETIME).run();

// ------------------------------------------------------------ Eingaben prüfen

function cleanPlayer(p) {
  const name = p && typeof p.name === 'string' ? p.name.trim().slice(0, 60) : '';
  if (!name || typeof p.id !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(p.id)) throw new Refuse(400, 'player', 'Bitte zuerst einen Spieler auswählen.');
  return { id: p.id, name, colorIndex: Number.isInteger(p.colorIndex) ? Math.abs(p.colorIndex) % 1000 : 0 };
}

function cleanSetup(s) {
  s = s && typeof s === 'object' ? s : {};
  const int = (v, min, max, def) => Number.isInteger(v) && v >= min && v <= max ? v : def;
  const r = D.rules(s);
  return {
    variant: ['cricket', 'killer'].includes(s.variant) ? s.variant : 'x01',
    startScore: int(s.startScore, 101, 901, 501), legsToWin: int(s.legsToWin, 1, 11, 1),
    inMode: D.MODES.includes(r.inMode) ? r.inMode : 'straight', outMode: D.MODES.includes(r.outMode) ? r.outMode : 'double',
    lives: int(s.lives, 1, 9, 3), randomOrder: !!s.randomOrder
  };
}

function cleanEntry(d) {
  if (d && d.next === true) return { next: true };
  const ok = d && Number.isInteger(d.s) && Number.isInteger(d.m) &&
    (d.s === 0 ? d.m === 1 : d.s === 25 ? d.m === 1 || d.m === 2 : d.s >= 1 && d.s <= 20 && d.m >= 1 && d.m <= 3);
  if (!ok) throw new Refuse(400, 'dart', 'Ungültiger Wurf.');
  return { s: d.s, m: d.m };
}

const sameEntry = (a, b) => !!a.next === !!b.next && a.s === b.s && a.m === b.m;

function shuffled(list) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// ------------------------------------------------------------ Lobby

const running = (lobby) => !!lobby.game && !lobby.game.endedAt;
const engineOf = (g, log) => D.gameEngine(g.variant, g.settings, g.players, log || g.log);

/** Was ein Gerät sehen darf: keine Kennungen, nur „mein“ oder „nicht mein“. */
function view(code, version, lobby, device) {
  return {
    code, version, isHost: lobby.host === device, setup: lobby.setup, game: lobby.game,
    seats: lobby.seats.map((s) => ({ player: s.player, mine: s.device === device, host: s.device === lobby.host }))
  };
}

const owns = (lobby, device, playerId) => lobby.seats.some((s) => s.device === device && s.player.id === playerId);

function runningGame(lobby, id) {
  if (!running(lobby) || lobby.game.id !== id) throw new Refuse(409, 'stale', 'Das Spiel ist schon beendet.');
  return lobby.game;
}

function endGame(lobby) {
  const g = lobby.game, e = engineOf(g);
  g.endedAt = new Date().toISOString();
  return e.winnerName !== null ? D.gameRecord(e, g.variant, g.id, g.endedAt) : null;
}

/** Aktionen auf einer bestehenden Lobby. Ändern `lobby` direkt; false = nichts geändert. Rückgabe { record } wird als Spiel gespeichert. */
const ACTIONS = {
  join(lobby, device, body) {
    const player = cleanPlayer(body.player);
    const seat = lobby.seats.find((s) => s.player.id === player.id);
    if (seat && seat.device === device) return false;
    if (seat) {
      if (body.takeover !== true) throw new Refuse(409, 'taken', player.name + ' ist schon auf einem anderen Gerät in dieser Lobby.');
      if (lobby.host === seat.device && !lobby.seats.some((s) => s !== seat && s.device === seat.device)) lobby.host = device;
      seat.device = device;
      return true;
    }
    if (running(lobby)) throw new Refuse(409, 'running', 'In dieser Lobby läuft gerade ein Spiel. Bitte warte, bis es vorbei ist.');
    if (lobby.seats.length >= MAX_SEATS) throw new Refuse(409, 'full', 'Die Lobby ist voll (höchstens ' + MAX_SEATS + ' Spieler).');
    lobby.seats.push({ device, player });
    return true;
  },
  leave(lobby, device, body) {
    const going = lobby.seats.filter((s) => s.device === device && (!body.player || s.player.id === body.player));
    if (!going.length) return false;
    let record = null;
    if (running(lobby)) record = endGame(lobby); // Ohne diese Spieler geht es nicht weiter
    lobby.seats = lobby.seats.filter((s) => !going.includes(s));
    if (lobby.seats.length && !lobby.seats.some((s) => s.device === lobby.host)) lobby.host = lobby.seats[0].device;
    return { record };
  },
  setup(lobby, device, body) {
    if (lobby.host !== device) throw new Refuse(403, 'host', 'Nur wer die Lobby erstellt hat, kann das ändern.');
    lobby.setup = cleanSetup(body.setup);
    return true;
  },
  start(lobby, device, body) {
    if (lobby.host !== device) throw new Refuse(403, 'host', 'Nur wer die Lobby erstellt hat, kann starten.');
    if (running(lobby)) return false;
    if (lobby.seats.length < 2) throw new Refuse(409, 'alone', 'Es fehlt noch ein Mitspieler.');
    const s = lobby.setup = cleanSetup(body.setup);
    const players = lobby.seats.map((x) => x.player);
    lobby.game = {
      id: crypto.randomUUID().toUpperCase(), variant: s.variant,
      settings: s.variant === 'x01' ? { startScore: s.startScore, legsToWin: s.legsToWin, inMode: s.inMode, outMode: s.outMode }
        : s.variant === 'killer' ? { lives: s.lives, numbers: D.killerNumbers(players.length) } : {},
      players: s.randomOrder ? shuffled(players) : players, log: [], endedAt: null
    };
    return true;
  },
  add(lobby, device, body) {
    const g = runningGame(lobby, body.game), d = cleanEntry(body.d);
    // Schon angekommen (Wiederholung nach Verbindungsabbruch)
    if (Number.isInteger(body.n) && body.n >= 0 && body.n < g.log.length && sameEntry(g.log[body.n], d)) return false;
    if (body.n !== g.log.length || g.log.length >= MAX_LOG) throw new Refuse(409, 'stale', 'Der Spielstand hat sich geändert.');
    const e = engineOf(g);
    if (d.next ? !e.canContinue : (e.isFinished || !owns(lobby, device, e.current.player.id))) throw new Refuse(409, 'turn', 'Du bist gerade nicht dran.');
    g.log.push(d);
    return true;
  },
  undo(lobby, device, body) {
    const g = runningGame(lobby, body.game);
    if (g.log.length === body.n - 1) return false; // schon zurückgenommen
    if (!g.log.length || g.log.length !== body.n) throw new Refuse(409, 'stale', 'Der Spielstand hat sich geändert.');
    const last = g.log[g.log.length - 1], before = g.log.slice(0, -1);
    if (!last.next && !owns(lobby, device, engineOf(g, before).current.player.id)) throw new Refuse(409, 'turn', 'Du kannst nur deinen eigenen letzten Dart zurücknehmen.');
    g.log = before;
    return true;
  },
  end(lobby, device, body) {
    if (!lobby.game || lobby.game.id !== body.game || lobby.game.endedAt) return false;
    if (body.n !== undefined && body.n !== lobby.game.log.length) throw new Refuse(409, 'stale', 'Der Spielstand hat sich geändert.');
    return { record: endGame(lobby) };
  }
};

async function create(db, device, body) {
  const player = cleanPlayer(body.player);
  const lobby = { host: device, seats: [{ device, player }], setup: cleanSetup(body.setup), game: null };
  await cleanupLobbies(db);
  for (let i = 0; i < 20; i++) {
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 10000).padStart(4, '0');
    const res = await db.prepare('INSERT OR IGNORE INTO lobbies (code, version, data, updated_at) VALUES (?1, 1, ?2, ?3)')
      .bind(code, JSON.stringify(lobby), nowSec()).run();
    if (res.meta.changes) return view(code, 1, lobby, device);
  }
  throw new Refuse(503, 'no_pin', 'Gerade ist keine PIN frei. Bitte gleich noch einmal versuchen.');
}

async function load(db, code) {
  const row = await db.prepare('SELECT version, data, updated_at FROM lobbies WHERE code = ?1').bind(code).first();
  return row && row.updated_at >= nowSec() - LIFETIME ? { version: row.version, lobby: JSON.parse(row.data) } : null;
}

async function change(db, code, device, action, body) {
  // Gleichzeitige Änderungen: Es gewinnt, wer die aktuelle Version trifft; die anderen lesen neu und versuchen es noch einmal.
  for (let i = 0; i < RETRIES; i++) {
    const row = await load(db, code);
    if (!row) throw action === 'join' ? new Refuse(404, 'pin', 'Zu dieser PIN gibt es keine Lobby.') : gone();
    const { version, lobby } = row;
    if (action !== 'join' && !lobby.seats.some((s) => s.device === device)) throw gone();
    let result;
    try { result = ACTIONS[action](lobby, device, body); } catch (e) {
      // Bei veraltetem Stand gleich den aktuellen mitschicken
      if (e instanceof Refuse && e.status === 409 && action !== 'join') e.lobby = view(code, version, lobby, device);
      throw e;
    }
    if (!result) return view(code, version, lobby, device);

    const statements = [];
    if (result.record) {
      statements.push(db.prepare(
        "INSERT OR IGNORE INTO records (kind, uuid, data, updated_at) SELECT 'games', ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM lobbies WHERE code = ?4 AND version = ?5)"
      ).bind(result.record.uuid, JSON.stringify(result.record), new Date().toISOString(), code, version));
    }
    statements.push(lobby.seats.length
      ? db.prepare('UPDATE lobbies SET data = ?1, version = version + 1, updated_at = ?2 WHERE code = ?3 AND version = ?4').bind(JSON.stringify(lobby), nowSec(), code, version)
      : db.prepare('DELETE FROM lobbies WHERE code = ?1 AND version = ?2').bind(code, version));
    const res = await db.batch(statements);
    if (res[res.length - 1].meta.changes) return view(code, version + 1, lobby, device);
  }
  throw new Refuse(503, 'busy', 'Bitte noch einmal versuchen.');
}

/** POST /api/lobby – liefert [Status, Antwort] */
export async function handleLobby(db, body) {
  try {
    const device = body && body.device;
    if (typeof device !== 'string' || !/^[A-Za-z0-9-]{16,64}$/.test(device)) throw new Refuse(400, 'device', 'Ungültige Anfrage.');
    if (body.action === 'create') return [200, await create(db, device, body)];
    if (typeof body.code !== 'string' || !/^\d{4}$/.test(body.code)) throw new Refuse(400, 'pin', 'Die PIN hat 4 Ziffern.');
    if (body.action === 'state') {
      const row = await load(db, body.code);
      if (!row || !row.lobby.seats.some((s) => s.device === device)) throw gone();
      return [200, row.version === body.v ? { same: true } : view(body.code, row.version, row.lobby, device)];
    }
    if (!Object.hasOwn(ACTIONS, body.action)) throw new Refuse(400, 'action', 'Ungültige Anfrage.');
    return [200, await change(db, body.code, device, body.action, body)];
  } catch (e) {
    if (!(e instanceof Refuse)) throw e;
    return [e.status, { error: e.error, message: e.message, lobby: e.lobby }];
  }
}
