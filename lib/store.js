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

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
// Nur was der Server zum Laufen braucht; ältere Events haben nicht alle Felder
function usable(ev, id) {
  const list = v => v === undefined || (Array.isArray(v) && v.every(isObj));
  return isObj(ev) && ev.id === id && typeof ev.name === 'string'
    && typeof ev.adminToken === 'string' && !!ev.adminToken && typeof ev.userToken === 'string' && !!ev.userToken
    && Array.isArray(ev.queue) && Array.isArray(ev.history) && [ev.queue, ev.history, ev.pending, ev.plays].every(list)
    && [ev.current, ev.interrupted].every(v => !v || isObj(v.item));
}

module.exports = dataDir => {
  const eventDir = path.join(dataDir, 'events');
  const userFile = path.join(dataDir, 'users.json');
  const oldFile = path.join(dataDir, 'events.json');
  const stateFile = path.join(dataDir, 'state.json');
  const brokenDir = path.join(dataDir, 'kaputt');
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
  let state = null;        // Zähler, die einen Neustart überstehen sollen
  let timer = null, failed = false;
  const fileOf = id => path.join(eventDir, id + '.json');

  function flush() {
    clearTimeout(timer); timer = null; failed = false;
    const write = (file, data, done, what) => {
      try { writeAtomic(file, data()); done(); }
      catch (e) { failed = true; console.error(`Speichern ${what} fehlgeschlagen:`, e.message); }
    };
    for (const [id, ev] of dirty) write(fileOf(id), () => ev, () => dirty.delete(id), 'eines Events');
    if (users) write(userFile, users, () => { users = null; }, 'der Konten');
    if (state) write(stateFile, state, () => { state = null; }, 'der Zähler');
    if (failed) timer = setTimeout(flush, 5000).unref(); // später noch einmal
  }
  const later = () => { timer = timer || setTimeout(flush, 300); };

  // Eine kaputte Event-Datei darf den Start nicht verhindern. Lesefehler dagegen schon.
  function loadEvent(file) {
    const raw = fs.readFileSync(path.join(eventDir, file), 'utf8');
    try {
      const ev = JSON.parse(raw);
      if (usable(ev, file.slice(0, -5))) return ev;
    } catch {}
    fs.mkdirSync(brokenDir, { recursive: true, mode: 0o700 });
    fs.renameSync(path.join(eventDir, file), path.join(brokenDir, `${Date.now()}-${file}`));
    console.error(`Kaputte Event-Datei nach ${brokenDir} verschoben: ${file}`);
    return null;
  }

  return {
    flush,
    healthy: () => !failed,
    broken: () => fs.existsSync(brokenDir) ? fs.readdirSync(brokenDir).filter(f => !f.startsWith('.')) : [],
    loadEvents: () => fs.readdirSync(eventDir).filter(f => EVENT_FILE.test(f)).map(loadEvent).filter(Boolean),
    loadState() { // nur Zähler: kaputt heißt von vorne
      try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')) || {}; } catch { return {}; }
    },
    saveState(get) { state = get; later(); },
    loadUsers: () => fs.existsSync(userFile) ? JSON.parse(fs.readFileSync(userFile, 'utf8')) : {},
    saveEvent(ev) { dirty.set(ev.id, ev); later(); },
    removeEvent(id) {
      dirty.delete(id); // ein ausstehendes Speichern darf das Event nicht zurückbringen
      fs.rmSync(fileOf(id), { force: true });
    },
    saveUsers(get) { users = get; later(); },
  };
};
