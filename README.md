# Musikcountdown

Gemeinsame YouTube-Playlist, auf Wunsch mit Countdown. Wer ein Event anlegt, braucht ein Konto; Gäste brauchen keines. Braucht Node.js ab Version 20 und einen SMTP-Zugang für Mails, aber keine Datenbank.

## Auf aaPanel einrichten

1. Paket entpacken, zum Beispiel nach `/www/wwwroot/musikcountdown`, und dort `npm install --omit=dev` ausführen.
2. **Website > Node project > Add Node project**: Ordner auswählen, Startbefehl `npm start` (oder Datei `server.js`), Port `3000`, Node 20 oder neuer.
3. Domain eintragen und SSL aktivieren. Ohne HTTPS funktionieren Kopierknopf und Vollbild nicht überall.
4. In der Nginx-Konfiguration der Seite muss der Proxy-Block so aussehen:

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header Connection "";
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 1h;
}
```

Falls aaPanel eigene `location`-Regeln für `.js` und `.css` angelegt hat und die Seite ohne Gestaltung erscheint, diese Regeln entfernen.

## Konten und Mailversand einrichten

1. `.env.example` als `.env` kopieren.
2. `BASE_URL` auf die öffentliche HTTPS-Adresse setzen. Daraus entstehen die Links in den Mails.
3. `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` und `MAIL_FROM` vom Mailanbieter eintragen. Für die Absenderdomain SPF und DKIM einrichten, sonst landen die Mails im Spam.
4. `IMPRINT_URL`, `PRIVACY_URL` und `TERMS_URL` eintragen. Vorlagen für Datenschutz und Nutzungsbedingungen liegen unter `docs/`; ausfüllen, prüfen lassen und auf deiner Website veröffentlichen. Links zu YouTube-Nutzungsbedingungen und Google-Datenschutz zeigt die App selbst.
5. Neu starten und selbst ein Konto anlegen.

Die Registrierung ist offen für alle. Mit `REGISTRATION=off` nimmst du keine neuen Konten mehr an; bestehende funktionieren weiter. Ohne `SMTP_HOST` und `BASE_URL` kann sich niemand registrieren.

## Suche einrichten

Ohne Schlüssel können Gäste Links einfügen; bei einer Suche öffnet sich ersatzweise ein Link zu YouTube. Für die Suche direkt in der App:

1. Auf https://console.cloud.google.com ein Projekt anlegen.
2. Unter **APIs & Dienste > Bibliothek** die **YouTube Data API v3** aktivieren.
3. Unter **APIs & Dienste > Anmeldedaten** einen **API-Schlüssel** erstellen und ihn auf die YouTube Data API v3 und die IP-Adresse des Servers beschränken.
4. Den Schlüssel in `.env` bei `YOUTUBE_API_KEY=` eintragen und das Node-Projekt neu starten.

Google erlaubt 100 Suchen pro Tag, für alle Events zusammen. Der Zähler springt um 9 Uhr früh (Mitternacht in Kalifornien) zurück. Gleiche Suchen zählen innerhalb von 24 Stunden nur einmal, pro Gast sind 8 neue Suchen in 10 Minuten möglich und je Konto 25 am Tag (`SEARCH_PER_DAY`). Links einfügen geht immer.

### Alternative mit PM2

```bash
cd /www/wwwroot/musikcountdown
HOST=127.0.0.1 pm2 start server.js --name musikcountdown
pm2 save
```

Nur eine Instanz starten, keinen Cluster-Modus.

## Umgebungsvariablen

Entweder in aaPanel setzen oder in die Datei `.env` schreiben.

| Name | Bedeutung | Standard |
|---|---|---|
| `PORT` | Port | `3000` |
| `HOST` | Adresse; hinter Nginx am besten `127.0.0.1` | `0.0.0.0` |
| `BASE_URL` | Öffentliche Adresse für die Links in den Mails; bei `https` gilt das Sitzungs-Cookie nur verschlüsselt | leer |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | Mailversand | Port `587` |
| `REGISTRATION` | `off` sperrt neue Konten | offen |
| `MAX_EVENTS` | Events je Konto | `20` |
| `SEARCH_PER_DAY` | Neue Suchen je Konto und Tag | `25` |
| `IMPRINT_URL`, `PRIVACY_URL`, `TERMS_URL` | Links im Seitenfuß | leer |
| `OPERATOR_EMAIL` | Konto, das die Betreiber-Seite `/betrieb` sehen darf | leer (Seite zu) |
| `STREAMS_PER_IP`, `STREAMS_PER_EVENT` | Offene Gäste-Seiten je Event und IP bzw. je Event | `100`, `600` |
| `ADD_GAP_MS` | Abstand zwischen zwei Wünschen eines Gasts in ms | `1500` |
| `MAIL_DEV` | `1` schreibt Mails nur ins Log, nur zum Testen | aus |
| `YOUTUBE_API_KEY` | Schlüssel für die Suche | leer |
| `REGION` | Land für die Suche | `AT` |
| `DATA_DIR` | Speicherort von Events und Konten | `./data` |

## Am Abend selbst

1. Admin-Link auf dem Gerät öffnen, an dem die Boxen hängen, am besten Laptop mit Chrome. „Hier abspielen“ antippen.
2. Den Admin-Link zusätzlich am Handy öffnen: Das ist die Fernbedienung.
3. Gäste scannen den QR-Code.
4. Vorher einmal proben: in den Einstellungen „1 Min.“ antippen.

Gut 10 Sekunden vor null hält die Musik an und der Countdown-Song wird im Video vorbereitet, damit er bei null startet. YouTube kann trotzdem Werbung einblenden.

**Zustimmung:** Video und Vorschaubilder kommen erst nach einem Tipp auf „YouTube laden“ oder „Hier abspielen“. Am Abspielgerät zählt der Kopf der Seite herunter, damit nichts über dem Video liegt; Gäste ohne Video sehen die große Zahl.

**YouTube Premium:** Im selben Browser, der die Musik abspielt, zuerst auf youtube.com mit dem Premium-Konto anmelden. Kein Inkognito-Fenster verwenden und Drittanbieter-Cookies für youtube.com erlauben, sonst erkennt der eingebettete Player das Konto nicht.

**Mitzählen:** Von 10 bis 0 zählt eine Stimme auf dem Gerät, das die Musik abspielt; mit Countdown-Song ruht dabei die Musik, ohne ihn wird sie leiser. In den Einstellungen gibt es Partygruppe, Männerstimme, aufgedrehte Stimme und die Stimme des Geräts, jeweils zum Anhören. Eigene Aufnahmen sind möglich: `public/zaehlen-gruppe.mp3` ersetzen. Die Datei enthält elf Abschnitte zu genau 1,5 Sekunden, von „Null“ bis „Zehn“, jeweils ohne Pause am Anfang.

**iPad:** Safari verwenden, dort bei YouTube anmelden. Startet die Musik nicht von selbst, einmal direkt auf das Video tippen; das reicht für den Abend. Der Countdown-Song lädt am iPad erst bei null und setzt darum etwas später ein als am Laptop. Ohne Countdown-Song pausiert die Musik beim Mitzählen, weil iPadOS keine Lautstärkeregelung durch Webseiten erlaubt.

**Silvester-Look:** Schalter ganz oben in den Einstellungen, gilt sofort für alle Gäste. Der Gruß „Prosit Neujahr“ mit Jahreszahl erscheint, wenn der Countdown am 1. Jänner um 0 Uhr endet.

**Wünsche und Abstimmen:** Gäste stimmen mit „▲“ für fremde Titel; mehr Stimmen rücken nach oben. Den eigenen Wunsch können sie zurückziehen, solange er nicht läuft. Admins setzen über „⋯“ Titel fest („Als Nächstes“, „Festsetzen“, „Hoch“, „Runter“); festgesetzte Titel stehen immer vor den Stimmen.

**Moderation** (in den Einstellungen): Playlist schließen (Abstimmen geht weiter), offene Wünsche je Gast begrenzen, Wünsche erst freigeben. Über „⋯“ lässt sich ein Gast für dieses Event sperren; seine offenen Wünsche und Stimmen verschwinden. „Gast“ heißt hier ein Browser: Wer seine Cookies löscht, zählt als neuer Gast. Dagegen helfen Freigabe und Schließen.

**Verlauf:** Nur für Admins. Gezählt wird ein Titel, sobald er zu laufen beginnt, auch wenn er danach übersprungen wird.

## Betrieb

**Betreiber-Seite:** `OPERATOR_EMAIL` in `.env` setzen, neu starten und mit genau dieser Adresse ein Konto anlegen. Unter `/betrieb` (Link auch unter „Meine Events“) siehst du Konten, Events, Suchverbrauch und Sicherungen und kannst sperren oder löschen. Admin- und Gäste-Links werden dort nicht gezeigt. Ein gesperrtes Event ist über beide Links zu; ein gesperrtes Konto kann sich nicht anmelden und alle seine Events sind zu.

**Aufräumen:** Events, die niemand benutzt, werden gelöscht. Als Nutzung zählen Wünsche, Stimmen, Wiedergabe und Admin-Aktionen, bloßes Ansehen nicht. Nach 23 Tagen geht eine Warnmail an das Konto, nach 30 Tagen wird gelöscht. Unter „Meine Events“ steht das Datum, bei knapper Zeit mit dem Knopf „Behalten“. Ein Countdown in der Zukunft schützt; die 30 Tage zählen dann ab seinem Ende. Nach einer Warnung bleiben mindestens 7 Tage. Geht die Warnmail nicht hinaus, wartet die App bis Tag 45. Events ohne Konto und von gesperrten Konten werden ohne Mail nach 30 Tagen gelöscht. Beim ersten Start mit dieser Version beginnt die Frist für alle vorhandenen Events neu.

**Link erneuern:** Unter „Meine Events“ bekommt ein Event einen neuen Gäste- oder Admin-Link. Der alte funktioniert sofort nicht mehr.

**Überwachung:** `GET /api/health` antwortet mit 200, solange das Speichern klappt, sonst mit 503.

**Kaputte Dateien:** Eine unlesbare Event-Datei wird beim Start nach `data/kaputt/` verschoben und auf der Betreiber-Seite genannt. Sie bleibt dort, bis du sie löschst.

## Sicherung und Wiederherstellung

Einmal am Tag (und kurz nach dem Start, falls es für den Tag noch keine gibt) schreibt die App `data/backups/sicherung-JJJJ-MM-TT.json.gz` mit allen Events und Konten, ohne Anmeldungen und Mail-Links. Sicherungen werden 14 Tage aufbewahrt. Klappt die Sicherung nicht, wird an dem Tag auch nichts aufgeräumt.

**Diese Sicherungen liegen auf demselben Server.** Kopiere sie regelmäßig woanders hin, zum Beispiel täglich von einem anderen Rechner aus:

```bash
rsync -a benutzer@server:/www/wwwroot/musikcountdown/data/backups/ ~/musikcountdown-sicherungen/
```

Sie enthalten E-Mail-Adressen und Passwort-Hashes, also geschützt aufbewahren.

Zurückspielen (das Skript schreibt nur in einen neuen oder leeren Ordner):

1. Node-Projekt anhalten.
2. `node scripts/wiederherstellen.js data/backups/sicherung-JJJJ-MM-TT.json.gz data-neu`
3. `mv data data-alt && mv data-neu data && mv data-alt/backups data/`
4. Dem Benutzer, unter dem die App läuft, den Ordner geben (etwa `chown -R www:www data`), dann starten.

Alle müssen sich danach neu anmelden, und die 30-Tage-Frist aller Events beginnt neu. Läuft alles, `data-alt` löschen.

## Aktualisieren

Dateien ersetzen, den Ordner `data` und die Datei `.env` behalten, `npm install --omit=dev`, Node-Projekt neu starten. Der Ordner `data` enthält alles, auch die Sicherungen.

**Von der Version ohne Konten:** Vorher `data` sichern und Node 20 oder neuer einstellen. Beim ersten Start wandern die Events aus `data/events.json` nach `data/events/`, die alte Datei bleibt als `events.json.bak`. Alte Links funktionieren weiter. Wer ein altes Event seinem Konto zuordnen will, meldet sich an, öffnet den Admin-Link und tippt unter „Gäste einladen“ auf „Zu meinem Konto hinzufügen“. `CREATE_PASSWORD` wird nicht mehr verwendet.

Lizenzen: QR-Code-Bibliothek von Kazuhiko Arase (MIT), Schrift Bricolage Grotesque (SIL OFL 1.1). Die Zählstimmen wurden mit Piper und der Stimme Thorsten erzeugt (Datensatz CC0).
