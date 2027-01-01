'use strict';
// YouTube erlaubt, Angaben zu Videos höchstens 30 Tage zu speichern. Ein täglicher Lauf frischt sie auf.
const DAY = 86400e3;
const AFTER = 25 * DAY, LIMIT = 30 * DAY; // früh beginnen, damit bei Störungen Zeit für neue Versuche bleibt
// Gelöscht wird erst, wenn ein späterer Lauf bestätigt, dass ein Video weg ist
const CONFIRM = 20 * 3600e3;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const itemsOf = ev => [...ev.queue, ...(ev.pending || []), ...ev.history, ...ev.plays, ev.finale, ev.current?.item, ev.interrupted?.item].filter(Boolean);

// Ergebnisse auf ein Event anwenden; liefert true, wenn sich etwas geändert hat
function apply(ev, results, now) {
  let touched = false;
  const gone = i => results.get(i.videoId)?.state === 'gone' && i.missing && now - i.missing > CONFIRM;
  const keep = list => {
    const left = list.filter(i => !gone(i));
    if (left.length !== list.length) touched = true;
    return left;
  };
  ev.queue = keep(ev.queue);
  ev.pending = keep(ev.pending || []);
  ev.history = keep(ev.history);
  const plays = keep(ev.plays);
  if (plays.length !== ev.plays.length) { ev.plays = plays; ev.playsRev = (ev.playsRev || 0) + 1; }
  if (ev.finale && gone(ev.finale)) { ev.finale = null; touched = true; }

  // Was gerade läuft, wird nie mittendrin entfernt
  let playsTouched = false;
  for (const i of itemsOf(ev)) {
    const r = results.get(i.videoId);
    if (!r) continue;
    if (r.state === 'ok') {
      i.title = r.title;
      if ('channel' in i) i.channel = r.channel;
      i.fetched = now;
      delete i.missing;
    } else {
      const before = JSON.stringify(i);
      if (r.state === 'gone' && !i.missing) i.missing = now; // nur vormerken
      if (!i.fetched) i.fetched = now - AFTER; // Altbestand: noch ein paar Tage Versuche, bevor der Titel verschwindet
      else if (now - i.fetched > LIMIT) {
        i.title = 'YouTube-Video ' + i.videoId;
        if ('channel' in i) i.channel = '';
      }
      if (JSON.stringify(i) === before) continue;
    }
    touched = true;
    if (ev.plays.includes(i)) playsTouched = true;
  }
  if (playsTouched) ev.playsRev = (ev.playsRev || 0) + 1;
  return touched;
}

module.exports = ({ events, fetchVideo, changed }) => async function run() {
  const now = Date.now();
  const stale = new Set();
  for (const ev of events.values()) for (const i of itemsOf(ev)) if (i.missing || now - (i.fetched || 0) > AFTER) stale.add(i.videoId);
  const results = new Map(); // jedes Video nur einmal abfragen
  for (const id of stale) {
    results.set(id, await fetchVideo(id));
    await sleep(200);
  }
  if (!results.size) return;
  // Gilt plötzlich fast alles als verschwunden, liegt es eher an uns (etwa eine Sperre durch YouTube)
  const gone = [...results.values()].filter(r => r.state === 'gone').length;
  if (results.size >= 5 && gone > results.size / 2) {
    console.warn(`Auffrischen: ${gone} von ${results.size} Videos angeblich verschwunden. Nichts wird gelöscht.`);
    for (const [id, r] of results) if (r.state === 'gone') results.set(id, { state: 'retry' });
  }
  for (const ev of [...events.values()]) {
    try { if (apply(ev, results, Date.now())) changed(ev); }
    catch (e) { console.error('Auffrischen fehlgeschlagen:', e.message); }
  }
};
