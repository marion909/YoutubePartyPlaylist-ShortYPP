'use strict';
// Tägliche Sicherung: alle Events und Konten als eine gepackte Datei in data/backups/
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');

const gzip = promisify(zlib.gzip);
const DAY = 86400e3;
const NAME = /^sicherung-(\d{4}-\d{2}-\d{2})\.json\.gz$/;
const day = t => new Date(t).toISOString().slice(0, 10);

function backups(dataDir) {
  const dir = path.join(dataDir, 'backups');
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => NAME.test(f)).sort() : [];
}

// Liest von der Platte, also vorher store.flush(). Asynchron, damit der Countdown nicht stockt.
async function run(dataDir, now = Date.now(), keepDays = 14) {
  const dir = path.join(dataDir, 'backups');
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `sicherung-${day(now)}.json.gz`);
  // Die erste Sicherung eines Tages bleibt: Ein Neustart nach einem Fehler soll sie nicht überschreiben
  if (!fs.existsSync(file)) {
    const events = [];
    const eventDir = path.join(dataDir, 'events');
    for (const f of await fs.promises.readdir(eventDir)) {
      if (!/^[\w-]+\.json$/.test(f)) continue;
      try { events.push(JSON.parse(await fs.promises.readFile(path.join(eventDir, f), 'utf8'))); }
      catch (e) { if (e.code !== 'ENOENT') throw e; } // nur „inzwischen gelöscht“ ist in Ordnung; halbe Sicherungen gibt es nicht
    }
    let users = [];
    try { users = JSON.parse(await fs.promises.readFile(path.join(dataDir, 'users.json'), 'utf8')).users || []; }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
    // Sitzungen und Mail-Links fehlen absichtlich: Nach dem Zurückspielen meldet man sich neu an
    const packed = await gzip(JSON.stringify({ version: 1, created: now, users, events }));
    await fs.promises.writeFile(file + '.tmp', packed, { mode: 0o600 });
    await fs.promises.rename(file + '.tmp', file);
  }
  // Erst wenn die neue Sicherung liegt, wird Altes entfernt
  const limit = day(now - keepDays * DAY);
  for (const f of backups(dataDir)) if (f.match(NAME)[1] <= limit) await fs.promises.rm(path.join(dir, f), { force: true });
  return file;
}

// Nur in einen neuen oder leeren Ordner, nie über bestehende Daten
function restore(file, target, now = Date.now()) {
  const data = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));
  if (data.version !== 1) throw new Error('Unbekanntes Format der Sicherung.');
  if (fs.existsSync(target) && fs.readdirSync(target).length) throw new Error(`${target} ist nicht leer.`);
  if (!data.events.every(ev => /^[\w-]+$/.test(ev.id))) throw new Error('Die Sicherung enthält ungültige Events.');
  fs.mkdirSync(path.join(target, 'events'), { recursive: true, mode: 0o700 });
  // Die 30 Tage beginnen neu, sonst löscht das Aufräumen das Zurückgeholte gleich wieder
  for (const ev of data.events) { ev.lastActive = now; delete ev.warned; }
  for (const ev of data.events) fs.writeFileSync(path.join(target, 'events', ev.id + '.json'), JSON.stringify(ev), { mode: 0o600 });
  fs.writeFileSync(path.join(target, 'users.json'), JSON.stringify({ users: data.users }), { mode: 0o600 });
  return { events: data.events.length, users: data.users.length };
}

module.exports = { run, restore, list: backups };
