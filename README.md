# Darts Counter (Web)

Web-Version der iOS-App „Darts Counter“ als installierbare Web-App (PWA), Adresse: https://darts.pfleger.work

## Zwei Bereiche

| Adresse | Wer | Daten |
|---|---|---|
| `darts.pfleger.work/` | alle, ohne Anmeldung | Feste Spieler „Spieler 1–3“. Es wird nichts gespeichert, auch nicht im Browser. |
| `darts.pfleger.work/app/` | Freunde mit Einladungscode | Spieler, Spiele und Trainings liegen gemeinsam in einer D1-Datenbank (Standort EU). |

Anmelden kann sich jeder per Login-Code an die eigene E-Mail (Cloudflare Access, One-time PIN). Mitspielen darf nur, wer einmal den Einladungscode eingibt (Worker-Secret `INVITE_CODE`, Groß-/Kleinschreibung egal, max. 5 Fehlversuche pro Stunde). Freigeschaltete E-Mail-Adressen stehen in der Tabelle `members`.

Code ändern: neuen Wert für `INVITE_CODE` setzen. Wer schon freigeschaltet ist, bleibt es. Jemanden entfernen: in D1 `DELETE FROM members WHERE email = '...'`.

## Aufbau

| Pfad | Zweck |
|---|---|
| `public/` | Statische Seite (wird so ausgeliefert, kein Build-Schritt) |
| `public/index.html`, `public/app/index.html` | Einstieg Gastmodus bzw. Freunde-Bereich |
| `public/js/engine.js` | Spiellogik, 1:1 aus den Swift-Engines übertragen |
| `public/js/app.js` | Oberfläche, Gastmodus und Abgleich mit dem Server |
| `public/js/camera.js` | Kamera-Zählung: Kalibrierung, Pfeilerkennung per Bildvergleich, alles nur im Browser |
| `public/fonts/` | Schriften lokal (keine Verbindung zu Google) |
| `public/sw.js` | Offline-Betrieb. Bei jeder Änderung `VERSION` hochzählen. |
| `src/worker.js` | Server für `/api/*`: prüft die Access-Anmeldung, liest/schreibt D1 |
| `src/lobby.js` | Online-Spiel: Lobby mit PIN, prüft die Würfe mit `public/js/engine.js` nach |
| `wrangler.jsonc` | Cloudflare-Einstellungen: Domain, Datenbank, Access-Team |

API (nur angemeldet): `GET /api/me`, `POST /api/join` mit `{ code }`; nur für Mitglieder: `GET /api/data` liefert alles, `POST /api/sync` mit `{ ops: [{ kind, uuid, data|null }] }` speichert oder löscht; `POST /api/lobby` mit `{ action, code, device, … }` für das Online-Spiel.
Die Tabelle legt der Worker beim ersten Aufruf selbst an.

## Cloudflare einrichten (einmalig)

1. **D1-Datenbank**: Storage & Databases → D1 → Create, Name `darts`, Data location „Specify jurisdiction: EU“. Die Database ID in `wrangler.jsonc` eintragen.
2. **Zero Trust**: Team-Namen festlegen (Free-Tarif). `TEAM_DOMAIN` in `wrangler.jsonc` auf `https://<team>.cloudflareaccess.com` setzen.
3. **Worker anlegen**: Workers & Pages → Create application → GitHub → dieses Repository. Name `darts`. Build-Befehl leer, Deploy-Befehl `npx wrangler deploy`. Die Domain `darts.pfleger.work` richtet `wrangler.jsonc` beim Deploy selbst ein.
4. **Access-Anwendung**: Zero Trust → Access → Applications → Add → Self-hosted. Domain `darts.pfleger.work` mit den Pfaden `app` und `api`. Policy „Allow“ mit Regel „Everyone“. Login-Methode: One-time PIN.
5. **Einladungscode**: Worker `darts` → Settings → Variables and Secrets → Add → Typ „Secret“, Name `INVITE_CODE`.
6. Optional: AUD-Tag der Anwendung als `POLICY_AUD` in `wrangler.jsonc` eintragen.

## Lokal testen

```
npm install
printf 'DEV_SKIP_AUTH_EMAIL=test@example.com\nINVITE_CODE=test\n' > .dev.vars
npx wrangler dev
```
Dann http://localhost:8787 (Gast) bzw. http://localhost:8787/app/ (Freunde, ohne Anmeldung). `DEV_SKIP_AUTH_EMAIL` nur lokal verwenden, nie im Dashboard setzen.

## Weiterspielen nach dem Sieg

In X01 und Cricket kann nach jedem fertigen Spieler weitergespielt werden, bei jeder Spielerzahl und bis auch der Letzte fertig ist. Wer fertig ist, ist raus; alle anderen behalten bei X01 ihre Restpunkte und gewonnenen Legs. Hört man vorher auf und ist nur einer übrig, ist er Letzter. Gespeichert wird ein Spiel mit `place` je Spieler; Sieger bleibt, wer zuerst fertig war. Killer spielt ohnehin bis zum letzten Spieler.

## Online-Spiel (Freunde-Bereich)

„Neues Spiel“ → „Online zusammen spielen“: Einer erstellt eine Lobby und bekommt eine 4-stellige PIN, die anderen treten damit bei. Jeder trägt seine Würfe am eigenen Gerät ein; an einem Gerät dürfen auch mehrere Spieler sein (höchstens 8 insgesamt).

- Eine Lobby ist eine Zeile in der D1-Tabelle `lobbies` (legt der Worker selbst an). Die Geräte fragen alle 1–3 Sekunden nach, ob es eine neue Version gibt.
- Maßgeblich ist das Wurfprotokoll auf dem Server. Er spielt es mit `public/js/engine.js` nach und nimmt nur Darts von dem Gerät an, dessen Spieler dran ist. Zurücknehmen geht nur beim eigenen letzten Dart.
- Ein gewonnenes Spiel speichert der Server genau einmal in `records`. Lobbys ohne Aktion verschwinden nach 24 Stunden.
- Test mit zwei Browsern gegen `wrangler dev`: `node tests/online-lobby.js`

## Kamera-Zählung

Im Spiel und im Training gibt es oben rechts ein Kamera-Symbol. Ablauf:

1. Handy fest hinstellen (Stativ/Halter), seitlich schräg zur Scheibe (ideal 30–60°), ca. 1 m entfernt, ganze Scheibe im Bild.
2. Kalibrieren: Außenkante des Doppelrings bei 20, 6, 3 und 11 antippen. Das grüne Netz muss auf der Scheibe liegen.
3. Werfen. Jeder neue Pfeil ist ein neuer Fleck im Bild; seine Spitze wird über die Kalibrierung in ein Feld umgerechnet.
   Nach einer Aufnahme wartet die Kamera, bis die Pfeile gezogen sind (große Bewegung vor der Scheibe, danach ruhiges Bild).

So arbeitet die Erkennung (`public/js/camera.js`, Klasse `Detector`):

- Jedes Bild wird leicht geglättet; Rauschen, Belichtungs- und Weißabgleich-Sprünge sowie Mini-Wackler (ganze Pixel per Verschiebungssuche, Bruchteile über die Spanne der Nachbarpixel) werden ausgeglichen.
- Schatten (dunkler, aber gleiches Farbverhältnis) zählen nicht. Die Schwelle passt sich dem gemessenen Rauschen an.
- Ein Pfeil zählt erst, wenn er in zwei ruhigen Auswertungen an derselben Stelle ist und wie ein Pfeil aussieht (Länge, Breite, Richtung zur Kamera).
- Die Spitze liegt auf der Linie, die der Pfeil auf der Scheibe bildet, am Ende zur Kamera hin; die dünne Spitze wird ungeglättet bis zum Ende verfolgt.
- Im Kamera-Fenster zeigt „Diagnose anzeigen“ die veränderten Pixel (pink), die gefundene Spitze und die Messwerte.

Keine Bilder verlassen das Gerät. Die Kalibrierpunkte stehen im Freunde-Bereich im localStorage (`darts.camera.v1`), im Gastmodus nur im Speicher.

Tests (ohne Kamera, mit simulierter Scheibe):

```
node tests/continue-game.js      # Weiterspielen nach dem Sieg: Regeln, Rückgängig, Speichern (Browser)
node tests/name-input.js         # Namenseingabe: Text bleibt, wenn die Handy-Tastatur aufgeht (Browser)
node tests/camera-geometry.js    # Feldbestimmung und Kalibrier-Mathematik nachrechnen
node tests/camera-sim.js 10      # Erkennungsquote für verschiedene Kamera-Positionen
node tests/camera-sim.js ablauf  # Sonderfälle: Pfeil fällt heraus, Person vor der Scheibe, Ziehen
node tests/camera-modes.js       # Eintragen in allen Spiel- und Trainingsmodi inkl. Rückgängig (Browser)
node tests/camera-e2e.js         # Ablauf im Browser: Kalibrieren, Werfen, Ziehen, Korrigieren, Diagnose, Kamera aus
node tests/camera-real.js 3      # Härtetest: verrauschte, wackelnde Handykamera, Schatten, Belichtungssprünge,
                                 # silberne/schwarze/rote/blaue Pfeile, 6 Kamera-Positionen (HD=1 für Full HD)
```
