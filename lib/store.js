'use strict';
// Speicher: eine Datei je Event (data/events/<id>.json) und data/users.json
const fs = require('fs');
const path = require('path');

// AppleDouble-Dateien („._abc.json“) und .tmp-Reste passen nicht auf dieses Muster
const EVENT_FILE = /^[\w-]+\.json$/;

function writeAtomic(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

module.exports = dataDir => {
  const eventDir = path.join(dataDir, 'events');
  const userFile = path.join(dataDir, 'users.json');
  const oldFile = path.join(dataDir, 'events.json');
  fs.mkdirSync(dataDir, { recursive: true });

  // Umzug von der alten Sammeldatei. Erst der fertige Ordner zählt.
  if (!fs.existsSync(eventDir)) {
    // Bei kaputter Datei bewusst abbrechen, statt sie später zu überschreiben
    const old = fs.existsSync(oldFile) ? JSON.parse(fs.readFileSync(oldFile, 'utf8')) : [];
    const tmp = eventDir + '.new';
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { mode: 0o700 });
    for (const ev of old) writeAtomic(path.join(tmp, ev.id + '.json'), ev);
    fs.renameSync(tmp, eventDir);
    if (fs.existsSync(oldFile)) {
      fs.renameSync(oldFile, oldFile + '.bak');
      console.log(`${old.length} Events nach ${eventDir} übernommen. Alte Datei: ${oldFile}.bak`);
    }
  }

  const dirty = new Map(); // id -> Event
  let users = null;        // liefert die Kontodaten, sobald sie zu speichern sind
  let timer = null;
  const fileOf = id => path.join(eventDir, id + '.json');

  function flush() {
    clearTimeout(timer); timer = null;
    for (const [id, ev] of dirty) {
      try { writeAtomic(fileOf(id), ev); dirty.delete(id); }
      catch (e) { console.error('Speichern fehlgeschlagen:', e.message); }
    }
    if (users) {
      try { writeAtomic(userFile, users()); users = null; }
      catch (e) { console.error('Speichern der Konten fehlgeschlagen:', e.message); }
    }
  }
  const later = () => { timer = timer || setTimeout(flush, 300); };

  return {
    flush,
    loadEvents: () => fs.readdirSync(eventDir).filter(f => EVENT_FILE.test(f))
      .map(f => JSON.parse(fs.readFileSync(path.join(eventDir, f), 'utf8'))),
    loadUsers: () => fs.existsSync(userFile) ? JSON.parse(fs.readFileSync(userFile, 'utf8')) : {},
    saveEvent(ev) { dirty.set(ev.id, ev); later(); },
    removeEvent(id) {
      dirty.delete(id); // ein ausstehendes Speichern darf das Event nicht zurückbringen
      fs.rmSync(fileOf(id), { force: true });
    },
    saveUsers(get) { users = get; later(); },
  };
};
