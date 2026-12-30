# Musikcountdown

Gemeinsame YouTube-Playlist mit Countdown. Braucht nur Node.js ab Version 18, keine Datenbank und kein `npm install`.

## Auf aaPanel einrichten

1. Paket entpacken, zum Beispiel nach `/www/wwwroot/musikcountdown`.
2. **Website > Node project > Add Node project**: Ordner auswählen, Startbefehl `npm start` (oder Datei `server.js`), Port `3000`, Node 18 oder neuer.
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

## Suche einrichten

Ohne Schlüssel können Gäste Links einfügen; bei einer Suche öffnet sich ersatzweise ein Link zu YouTube. Für die Suche direkt in der App:

1. Auf https://console.cloud.google.com ein Projekt anlegen.
2. Unter **APIs & Dienste > Bibliothek** die **YouTube Data API v3** aktivieren.
3. Unter **APIs & Dienste > Anmeldedaten** einen **API-Schlüssel** erstellen und ihn auf die YouTube Data API v3 und die IP-Adresse des Servers beschränken.
4. `.env.example` als `.env` kopieren, den Schlüssel bei `YOUTUBE_API_KEY=` eintragen und das Node-Projekt neu starten.

Google erlaubt 100 Suchen pro Tag, für alle Events zusammen. Der Zähler springt um 9 Uhr früh (Mitternacht in Kalifornien) zurück. Gleiche Suchen zählen innerhalb von 24 Stunden nur einmal, pro Gerät sind 8 neue Suchen in 10 Minuten möglich. Links einfügen geht immer.

### Alternative mit PM2

```bash
cd /www/wwwroot/musikcountdown
CREATE_PASSWORD='dein-passwort' HOST=127.0.0.1 pm2 start server.js --name musikcountdown
pm2 save
```

Nur eine Instanz starten, keinen Cluster-Modus.

## Umgebungsvariablen

Entweder in aaPanel setzen oder in die Datei `.env` schreiben.

| Name | Bedeutung | Standard |
|---|---|---|
| `PORT` | Port | `3000` |
| `HOST` | Adresse; hinter Nginx am besten `127.0.0.1` | `0.0.0.0` |
| `CREATE_PASSWORD` | Passwort zum Anlegen von Events. Ohne Angabe kann jeder Events anlegen. | leer |
| `YOUTUBE_API_KEY` | Schlüssel für die Suche | leer |
| `REGION` | Land für die Suche | `AT` |
| `DATA_DIR` | Speicherort der Events | `./data` |

## Am Abend selbst

1. Admin-Link auf dem Gerät öffnen, an dem die Boxen hängen, am besten Laptop mit Chrome. „Hier abspielen“ antippen.
2. Den Admin-Link zusätzlich am Handy öffnen: Das ist die Fernbedienung.
3. Gäste scannen den QR-Code.
4. Vorher einmal proben: in den Einstellungen „1 Min.“ antippen.

Der Countdown-Song wird in der letzten Minute stumm vorgeladen, damit er bei null sofort startet. YouTube kann trotzdem Werbung einblenden.

**YouTube Premium:** Im selben Browser, der die Musik abspielt, zuerst auf youtube.com mit dem Premium-Konto anmelden. Kein Inkognito-Fenster verwenden und Drittanbieter-Cookies für youtube.com erlauben, sonst erkennt der eingebettete Player das Konto nicht.

**Mitzählen:** Von 10 bis 0 zählt eine Stimme auf dem Gerät, das die Musik abspielt; die Musik wird dabei leiser. In den Einstellungen gibt es Partygruppe, Männerstimme, aufgedrehte Stimme und die Stimme des Geräts, jeweils zum Anhören. Eigene Aufnahmen sind möglich: `public/zaehlen-gruppe.mp3` ersetzen. Die Datei enthält elf Abschnitte zu genau 1,5 Sekunden, von „Null“ bis „Zehn“, jeweils ohne Pause am Anfang.

**iPad:** Safari verwenden, dort bei YouTube anmelden. Startet die Musik nicht von selbst, einmal direkt auf das Video tippen; das reicht für den Abend. Beim Mitzählen pausiert die Musik, weil iPadOS keine Lautstärkeregelung durch Webseiten erlaubt. Der Countdown-Song lädt am iPad erst bei null und setzt darum etwas später ein als am Laptop.

**Silvester-Look:** Schalter ganz oben in den Einstellungen, gilt sofort für alle Gäste. Der Gruß „Prosit Neujahr“ mit Jahreszahl erscheint, wenn der Countdown am 1. Jänner um 0 Uhr endet.

**Verlauf:** Nur für Admins. Gezählt wird ein Titel, sobald er zu laufen beginnt, auch wenn er danach übersprungen wird.

## Aktualisieren

Dateien ersetzen, den Ordner `data` und die Datei `.env` behalten, Node-Projekt neu starten.

Lizenzen: QR-Code-Bibliothek von Kazuhiko Arase (MIT), Schrift Bricolage Grotesque (SIL OFL 1.1). Die Zählstimmen wurden mit Piper und der Stimme Thorsten erzeugt (Datensatz CC0).
