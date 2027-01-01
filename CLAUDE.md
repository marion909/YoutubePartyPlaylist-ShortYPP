# Musikcountdown (YoutubePartyPlaylist-ShortYPP)

Wissensstand für KI-Assistenten und Entwickler. Bedienung und Installation stehen in der `README.md`; hier steht, wie die App gebaut ist, warum sie so gebaut ist und was man leicht kaputt macht. Stand: 1. Jänner 2027.

## Worum es geht

Web-App für Partys. Ein Veranstalter mit Konto legt ein Event an. Gäste öffnen einen Link und füllen gemeinsam eine YouTube-Playlist, ohne Anmeldung. Der Countdown ist freiwillig: Bei null unterbricht ein festgelegter Song die Playlist, danach geht sie weiter.

Ursprüngliche Anforderungen:

- Pro Event ein Admin-Link und ein Gäste-Link, die ohne Anmeldung funktionieren; ein Konto braucht nur, wer Events anlegt
- Einstellbarer Countdown, danach der voreingestellte YouTube-Song
- Alle können laufend Titel hinzufügen; der Admin kann überspringen und löschen
- Betrieb auf eigenem Server mit aaPanel, Wiedergabe auch auf einem 10-Zoll-iPad

## Feste Vorgaben

1. **Die Startseite `/` darf nie auf ein bestehendes Event verweisen**, auch nicht über Listen im Browser-Speicher. `start.js` löscht dafür den alten `localStorage`-Eintrag `events`. Die eigenen Events stehen nur unter `/konto`, nach der Anmeldung.
2. Der Verlauf ist nur für Admins sichtbar.
3. Oberfläche, Fehlermeldungen und Kommentare sind deutsch, per Du, mit österreichischem Datumsformat (`de-AT`, „Jänner“).
4. Das Repo ist öffentlich: keine Schlüssel, Passwörter, Domains, Event-Links oder Event-Daten einchecken. `data/` und `.env` stehen in `.gitignore`.

## Technik

- Node.js ab 20, **einzige npm-Abhängigkeit ist `nodemailer`**, kein Build-Schritt, kein Framework
- Live-Daten über Server-Sent Events (SSE), Befehle über `POST` mit JSON
- Speicherung als `data/events/<id>.json`, `data/users.json` und `data/state.json`, dazu `data/backups/` und `data/kaputt/` (atomar über `.tmp` und Umbenennen, 300 ms verzögert). Keine gemeinsame Datei für alle Events: Das Schreiben würde die Countdown-Schleife bremsen.
- Genau **ein** Prozess: Der Zustand liegt im Arbeitsspeicher, PM2-Cluster geht nicht
- Dateien aus `public/` werden beim Start in den Speicher geladen. **Nach jeder Änderung neu starten.**

| Datei | Inhalt |
|---|---|
| `server.js` | YouTube-Abfragen, Suche, Ablaufsteuerung, SSE, API, HTTP |
| `lib/store.js` | Laden, Speichern, Umzug von der alten `events.json` |
| `lib/accounts.js` | Konten, Passwörter, Sitzungen, Mail-Links, Begrenzungen |
| `lib/mail.js` | SMTP über `nodemailer`, mit `MAIL_DEV=1` nur Log |
| `lib/util.js` | `Fail`, `rnd`, `text`, `limiter` |
| `lib/refresh.js` | Titel auffrischen (30-Tage-Regel) |
| `lib/backup.js`, `scripts/wiederherstellen.js` | Tägliche Sicherung und Zurückspielen |
| `lib/cleanup.js` | Unbenutzte Events warnen und löschen |
| `lib/operator.js`, `public/betrieb.*` | Betreiber-Seite `/betrieb` |
| `public/gesperrt.html` | Seite für gesperrte Events |
| `lib/queue.js` | Reihenfolge, Stimmen, Festsetzen, Sperren (reine Funktionen) |
| `docs/` | Vorlagen für Datenschutz und Nutzungsbedingungen |
| `public/anmelden.*` | Anmelden, Registrieren, Bestätigen, neues Passwort |
| `public/konto.*` | „Meine Events“, Passwort ändern, Konto löschen |
| `public/gemeinsam.js` | Anfragen und Seitenfuß für Start- und Konto-Seiten |
| `public/start.html`, `start.js` | Startseite: Event anlegen mit Live-Vorschau |
| `public/event.html`, `event.js` | Event-Seite für Admin **und** Gäste (Rolle ergibt sich aus der URL) |
| `public/look.js` | Countdown-Ziffern, Klangbalken, Silvesterhimmel, Feuerwerk |
| `public/style.css` | Gesamtes Aussehen; Silvester über `body.silvester` und CSS-Variablen |
| `public/fehlt.html` | Seite für ungültige Links |
| `public/qrcode.js` | Fremdbibliothek, nicht ändern |
| `public/zaehlen-*.mp3` | Zählstimmen |
| `public/bricolage-v2.woff2` | Schrift mit Breiten-Achse (75 bis 100 %) |

### Adressen und API

| Adresse | Zweck |
|---|---|
| `GET /` | Startseite |
| `GET /admin/<adminToken>`, `GET /e/<userToken>` | Event-Seite |
| `GET /anmelden`, `GET /konto` | Konto-Seiten |
| `GET /betrieb`, `GET /api/operator/overview`, `POST /api/operator/<aktion>` | Betreiber; Aktionen `block` und `delete`; ohne Berechtigung antwortet die API mit 404 |
| `GET /api/health` | 200 oder 503, wenn das Speichern scheitert |
| `GET /api/config` | Registrierung offen? Links zu Impressum und Datenschutz |
| `GET /api/account/me`, `GET /api/account/events` | Wer ist angemeldet, welche Events gehören dazu |
| `POST /api/account/<aktion>` | `register, verify, login, logout, forgot, reset, password, delete, renew` |
| `GET /api/stream/<token>` | SSE: schickt bei jeder Änderung den ganzen Zustand (`view()`) |
| `POST /api/events` | Event anlegen (nur angemeldet) |
| `POST /api/<token>/<aktion>` | Aktion ausführen |

Aktionen für alle: `add`, `search`, `vote`, `withdraw`. Nur Admin: `skip`, `remove`, `pause`, `settings`, `plays` (Verlauf), `pin`, `unpin`, `approve`, `reject`, `ban`, `unbanAll`, `claim` (herrenloses Event dem angemeldeten Konto zuordnen), `keep`, `delete` sowie vom Abspielgerät `host`, `progress`, `ended`. Neue Aktionen kommen in `userActions` oder `adminActions`; die Rechteprüfung ergibt sich daraus.

`settings` nimmt auch einzelne Felder an. Neue Einstellungen brauchen: Übernahme in `settings`, Ausgabe in `view()` mit Standardwert für alte Events, Feld in `event.html`, `formKey` und `saveSettings` in `event.js`.

Fehler mit `throw new Fail(status, 'Text')` melden. `{ fallback: true }` blendet beim Gast den Link zur YouTube-Suche ein.

### Event-Objekt

`id, owner` (Konto-ID, fehlt bei alten Events), `adminToken, userToken, created, name, target` (Zeitstempel in ms oder `null` ohne Countdown), `fired` (Countdown ausgelöst), `failedTarget`, `locked`, `limit`, `approval`, `pending`, `banned`, `lastActive`, `warned` (Zeitpunkt der Warnmail), `blocked`, `finale` (Countdown-Song), `silvester, resume, repeat, count, voice, current, interrupted, queue, history, plays, playsRev`.

- `current`: `{ playId, kind: 'song'|'finale', item, pos, at, playing, paused, logged }`. `playId` ist bei jedem Start neu und schützt vor doppelten oder verspäteten Meldungen.
- `history`: gespielte Titel **für die Wiederholung**; wird geleert, sobald sie zurück in die Playlist wandern.
- `plays`: **sichtbarer Verlauf**, ein Eintrag je Video mit `count` und `last`, höchstens 500. Nicht mit `history` verwechseln.
- Ältere Events haben manche Felder nicht. Immer Standardwerte vorsehen.

## Betrieb

- **Nutzung** (`lastActive`): setzt der POST-Verteiler nach jeder gelungenen Aktion (`touch`), außer `NO_TOUCH`; `progress` nur bei laufender Musik. Nie in `changed()` setzen, sonst hält das Auffrischen jedes Event am Leben. Ältere Events beginnen beim ersten Laden.
- **Täglich** (`daily`): `flush` → Sicherung → Aufräumen → Auffrischen. Ohne Sicherung kein Aufräumen.
- **Sperren:** `isBlocked(ev)` = `ev.blocked` oder Konto gesperrt. Jeder neue Weg zu einem Event muss das prüfen, auch nach einem `await` (`stillOpen`). Nach Änderungen `applyBlock`. Ein Admin darf ein gesperrtes Event nur noch löschen.
- **Links erneuern** geht nur angemeldet als Besitzer, nicht mit dem Admin-Link allein. Nach `await` prüft der Verteiler, ob der Link noch gilt.
- `operator.overview` gibt nur aufgezählte Felder aus, nie Links oder Hashes.
- `data/state.json` hält Suchzähler und YouTube-Sperre; ein kaputter Inhalt setzt sie zurück. Anmelde-Sperren liegen nur im Arbeitsspeicher.
- Kaputte Event-Dateien wandern nach `data/kaputt/`. Eine kaputte `users.json` oder ein Lesefehler bricht den Start weiterhin ab.
- Wunsch- und Such-Begrenzung hängen an Gast-Cookie plus IP, mit loser Grenze je IP.

## Gäste, Reihenfolge, Moderation

- Gast = Cookie `gid`. Gespeichert wird `sha256(ev.id + gid)` als `item.guest`, in `item.votes` und `ev.banned`. Das Cookie wird nur bei Seite und Stream vergeben, nie bei POST.
- `device` (je Tab neu) dient nur der Wiedergabe, nie für Rechte oder Zählungen.
- Jede Besitzprüfung verlangt eine nicht leere Kennung, sonst passen alte Titel ohne `guest` zu jedem ohne Cookie.
- Reihenfolge nur über `sortQueue`: festgesetzt → Stimmen → `added` → Wiederholungen.
- `view()` gibt Titel nur durch `pub()` aus (Positivliste). Was nur einen Gast betrifft, steht in `personal()` (`me`). Neue Titelfelder dort bewusst eintragen.
- `history.push` immer mit `wishes.strip()`, sonst wandern Stimmen in die Wiederholung.
- `changed(ev, true)` bündelt Nachrichten (200 ms); alles rund um den Countdown sofort senden.
- Die Playlist-Zeilen im Browser werden je ID wiederverwendet, damit Tippen und offene Menüs erhalten bleiben.

## Ablauf

- Der **Server** entscheidet, was läuft. Er prüft alle 100 ms, ob ein Countdown abgelaufen ist (`fireFinale`). War er beim Ablauf aus, holt er den Song nur innerhalb von 5 Minuten nach.
- **Ein Admin-Gerät** („Hier abspielen“, `hostId`) ist maßgeblich für Position, Titelende und Fehler. Übernimmt ein anderes, hört das erste auf. Es meldet sich alle 4 Sekunden; nach 20 Sekunden Stille gilt es als offline.
- **Gäste** können mithören. Sie folgen der Position, steuern aber nichts.
- Clients rechnen mit der Serverzeit (`offset`), nicht mit der Geräteuhr.
- Nach dem Countdown-Song läuft der unterbrochene Titel an derselben Stelle weiter (`resume`), sonst der nächste. Ist die Playlist leer, wird Gespieltes wiederholt (`repeat`); neue Wünsche kommen vor Wiederholungen.
- Übersprungene Titel werden nicht wiederholt, zählen aber im Verlauf. Gezählt wird beim ersten Abspielen; eine Fortsetzung zählt nicht neu.

## YouTube

- **Genau ein Player, immer sichtbar.** Kein zweiter oder verdeckter Player, mindestens 200 × 200 px, **nichts darüber legen** (auch nicht `#final`, Feuerwerk oder Banner). Das verlangt YouTube.
- **`hold`:** 10,5 s vor null legt der Server den laufenden Titel in `interrupted` und setzt den Countdown-Song als `current` mit `hold: true`. Bei null fällt `hold` weg, die `playId` bleibt. Am Desktop wird der Song in dieser Zeit stumm geladen und angehalten (`prepare`). `skip`, `pause`, `progress` und `ended` wirken währenddessen nicht; nur ein Abspielfehler beendet `hold` (`failedTarget` verhindert eine Schleife).
- **iPad/iPhone (`SINGLE`)**: Ton startet nur in einem angetippten Player, die Lautstärke lässt sich nicht per Skript ändern. Darum dort nur `cueVideoById` (Song startet etwas später).
- **Zustimmung:** Ohne `localStorage.youtube` wird nichts von YouTube geladen (Player und `i.ytimg.com`). Neue Bilder immer über `picture()` setzen.
- **30 Tage:** Titel und Kanal haben `fetched`; `lib/refresh.js` frischt täglich auf. Neue Stellen, die Titel speichern, dort in `itemsOf` eintragen. Nie beim ersten „weg“ löschen: erst `missing` setzen, Löschen frühestens 20 Stunden später; meldet ein Lauf mehr als die Hälfte als weg, wird nichts gelöscht.
- `lastCmd` unterscheidet eigene Befehle von Pausen, die jemand direkt im Video auslöst.
- Titel und Gültigkeit kommen von oEmbed, ohne Schlüssel. 401/403 wird als „Einbetten verboten“ behandelt.
- **Premium** lässt sich nicht einbauen. Es zählt das im Browser angemeldete Konto; Drittanbieter-Cookies müssen erlaubt sein. Werbung lässt sich nicht sicher verhindern.
- Der eingebettete Player braucht einen Referer. `Referrer-Policy` nicht auf `no-referrer` stellen. Die jetzige Einstellung sendet nur die Domain, nie den geheimen Link.

### Suche

YouTube Data API v3, Schlüssel in `YOUTUBE_API_KEY`. Google erlaubt standardmäßig **100 Suchen pro Tag** für alle Events zusammen, Neustart um Mitternacht kalifornischer Zeit (9 Uhr bei uns). Mehr gibt es nur auf Antrag mit Prüfung. Deshalb:

- Höchstens 25 neue Suchen je Konto und Tag (`SEARCH_PER_DAY`)

- Keine Suche beim Tippen, nur auf Knopfdruck
- Zwischenspeicher für 24 Stunden (geht beim Neustart verloren)
- Höchstens 8 neue Suchen je Gast (Cookie plus IP) in 10 Minuten, 40 je IP und Event
- Limit nicht mit mehreren Schlüsseln oder Projekten umgehen

Ohne Schlüssel oder bei erreichtem Limit erscheint ein Link zur YouTube-Suche. Links einfügen geht immer.

## Mitzählen

- Auswahl `voice`: `gruppe` (Standard), `mann`, `aufgedreht`, `geraet` (Sprachausgabe des Geräts). Es zählen nur Geräte, die gerade abspielen oder mithören.
- Jede MP3 hat elf Abschnitte zu genau **1,5 Sekunden**, Reihenfolge **Null bis Zehn**, Sprechbeginn ohne Pause. Abspielen über Web Audio, genau zur vollen Sekunde.
- Fehlt eine Aufnahme, spricht die Gerätestimme; fehlt auch eine deutsche Stimme, kommen Signaltöne.
- Ton braucht vorher einen Fingertipp. `unlockVoice()` muss direkt im Klick laufen, vor jedem `await`.
- Erzeugt mit Piper und den Modellen `de_DE-thorsten-high` und `de_DE-thorsten_emotional-medium`. „Partygruppe“ besteht aus sieben überlagerten Varianten mit leicht veränderter Tonhöhe.
- Beim Zuschneiden nicht zu knapp schneiden: Sonst verschwindet das leise „Z“, und aus „Zehn“ wird „Sinn“.
- Die Stimmen sind computererzeugt und wurden nur per Spracherkennung geprüft. Eine eigene Aufnahme wäre die natürlichste Lösung.

## Aussehen

- **Normal**: Petrol und Gelb; die Unterkante des Kopfbereichs sind Klangbalken, die sich nur bei laufender Musik bewegen.
- **Silvester**: Nachthimmel, goldene Ziffern, Dächer mit Kirchturm. Das Feuerwerk wird Richtung null dichter (`heat`). „Prosit Neujahr JJJJ!“ erscheint nur, wenn der Countdown am 1. Jänner zwischen 0 und 1 Uhr endet, sonst „Es ist so weit!“.
- Der Silvester-Schalter wirkt sofort für alle. Der Server setzt die Klasse schon im HTML, damit beim Laden nichts umspringt.
- `.tv` ist die Vollbildansicht, `.here` bedeutet „dieses Gerät spielt ab“.
- Reduzierte Bewegung (`prefers-reduced-motion`) wird berücksichtigt.

## Sicherheit

- Registrieren und (bei alten Konten) Anlegen verlangen `terms: true`; der Zeitpunkt steht in `accepted`.
- Für die Bedienung eines Events zählen nur die Links, absichtlich ohne Anmeldung. Das Konto dient zum Anlegen und Wiederfinden.
- Die Route `/api/account/…` muss **vor** der allgemeinen Regel `/api/<token>/<aktion>` stehen.
- Passwörter mit `scrypt`, nie `scryptSync` (hält den Countdown an). Sitzungen und Mail-Codes werden nur als Hash gespeichert.
- Links in Mails nur aus `BASE_URL` bauen, nie aus dem `Host`-Header. Der Code steht hinter `#`.
- Ein Konto entsteht erst beim Bestätigen, und dabei wird das Passwort abgefragt. Sonst könnte jemand ein Konto auf eine fremde Adresse vorbereiten.
- Registrieren und „Passwort vergessen“ antworten immer gleich, egal ob es die Adresse gibt.
- POST nimmt nur JSON an; zusammen mit `SameSite=Lax` schützt das vor fremden Formularen.
- `view()` darf `owner` nie ausgeben (Admins sehen nur `owned: true/false`).
- `view()` darf Gästen nie `adminToken`, `hostId` oder den Verlauf schicken.
- Fremde Texte (Titel, Namen) immer mit `textContent` ausgeben, nie mit `innerHTML`.
- Die Content-Security-Policy in `server.js` erlaubt nur eigene Dateien und YouTube. Keine Inline-Skripte oder `style`-Attribute im HTML; neue externe Quellen dort eintragen.
- Die Registrierung ist offen; `REGISTRATION=off` ist der Notschalter.
- Die App vertraut dem Header `X-Real-IP`. Port 3000 daher nicht direkt ins Internet stellen, sondern `HOST=127.0.0.1` hinter Nginx.

## Stolpersteine aus der Entwicklung

- `queue.map(row)` übergab den Index als zweiten Parameter, dadurch war nur der erste Titel löschbar. Richtig: `queue.map(i => row(i))`.
- Die Schrift wird 7 Tage im Browser gespeichert. Bei einer neuen Schriftdatei **den Dateinamen ändern**, sonst werden Ziffern mit der alten Schrift falsch dargestellt.
- Formularfelder mit Namen wie `name` oder `target` nur über `form.elements` ansprechen, weil sie eingebaute Eigenschaften überdecken.
- Nginx braucht `proxy_buffering off`, sonst kommen Live-Daten verspätet oder gar nicht an.
- Kopierknopf und aktiv gehaltener Bildschirm brauchen HTTPS.

## Testen

`npm test` startet den echten Server mit simuliertem YouTube und prüft Konten, Rechte, Umzug und Neustart.

Lokal starten: `PORT=4000 DATA_DIR=/tmp/musik-test MAIL_DEV=1 node server.js` (Bestätigungs-Links stehen im Log)

Die Oberfläche wurde mit Playwright und **simuliertem YouTube** geprüft, auch in iPad-Größe, aber nicht von der KI auf einem echten iPad oder mit echten Videos. Diese Testskripte liegen nicht im Repo. Für eigene Tests lassen sich `OEMBED_URL` und `YT_API_URL` auf einen lokalen Testserver umleiten und `https://www.youtube.com/iframe_api` im Browser durch eine Attrappe ersetzen.

Nach Änderungen mindestens prüfen: Titel hinzufügen, überspringen und **jeden** Titel löschen; Countdown mit „1 Min.“ samt Zählen, Countdown-Song und Fortsetzung; Server-Neustart bei laufender Musik; Gast sieht keine Admin-Funktionen; Ansicht am Handy, Tablet und im Vollbild.

## Was bisher gemacht wurde

1. Grundversion: Events, zwei Links, Live-Playlist, Countdown, Countdown-Song, QR-Code
2. Lautes Mitzählen von 10 bis 0, Anleitung für YouTube Premium
3. Sekunden auch bei mehrtägigem Countdown
4. Anpassung an iPad: ein Player, Vollbild, Bildschirm bleibt an, Hinweis zum Antippen
5. YouTube-Suche mit Schutz vor dem Tageslimit
6. Neues Design, Silvester-Look, Verlauf mit Zähler wie „(3x)“, Löschfehler behoben
7. Abgeschnittene Ziffern behoben (alte Schrift im Browser-Speicher)
8. Aufgenommene Zählstimmen, Startseite ohne Verweise auf Events, Veröffentlichung auf GitHub
9. Veranstalter-Konten mit E-Mail, „Meine Events“, Countdown freiwillig, erste automatische Tests
10. Regeln und Datenschutz (ein sichtbarer Player, Zustimmung, 30-Tage-Regel)
11. Party-Funktionen: Stimmen, Festsetzen, eigene Wünsche, Moderation
12. Betrieb: Betreiber-Seite, Aufräumen, Sicherung, Sperren, neue Links

## Offen

- Echter Mailversand ist noch nicht geprüft
- E-Mail-Adresse eines Kontos lässt sich nicht ändern
- Eigene Aufnahme fürs Mitzählen (angeboten)
- Lizenz für den eigenen Code (noch nicht festgelegt)
- Sicherungen außerhalb des Servers muss der Betreiber selbst einrichten
- Automatische Tests für die Oberfläche fehlen
