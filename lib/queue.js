'use strict';
// Reihenfolge, Stimmen und Wünsche. Nur Daten, kein Netz und kein Speichern.
// Eintrag: { id, videoId, …, guest (Hash), votes: [Hash], added, pin, again }

// Festgesetzte (in ihrer Reihenfolge) → Stimmen → Zeitpunkt → Wiederholungen
function sortQueue(ev) {
  const pinned = ev.queue.filter(i => i.pin);
  const wishes = ev.queue.filter(i => !i.pin && !i.again)
    .sort((a, b) => (b.votes?.length || 0) - (a.votes?.length || 0) || (a.added || 0) - (b.added || 0));
  ev.queue = [...pinned, ...wishes, ...ev.queue.filter(i => !i.pin && i.again)];
}

// Für die Wiederholung bleibt nichts Persönliches am Titel
function strip({ guest, votes, pin, added, again, ...rest }) { return rest; }

function enqueue(ev, item) {
  ev.queue = ev.queue.filter(i => i.videoId !== item.videoId); // neuer Wunsch ersetzt die Wiederholung
  ev.pending = ev.pending.filter(i => i.videoId !== item.videoId);
  ev.queue.push(item);
  sortQueue(ev);
}

// Titel im festgesetzten Block ganz vorne (first) oder vor `before` einreihen, sonst ans Ende des Blocks
function pin(ev, id, before, first) {
  const item = ev.queue.find(i => i.id === id);
  if (!item) return false;
  const rest = ev.queue.filter(i => i !== item);
  const pinned = rest.filter(i => i.pin);
  const at = first ? 0 : pinned.findIndex(i => i.id === before);
  pinned.splice(at < 0 ? pinned.length : at, 0, item);
  item.pin = true;
  ev.queue = [...pinned, ...rest.filter(i => !i.pin)];
  sortQueue(ev);
  return true;
}
function unpin(ev, id) {
  const item = ev.queue.find(i => i.id === id);
  if (!item) return false;
  delete item.pin;
  sortQueue(ev);
  return true;
}

// Offene Wünsche eines Gastes (Playlist und Warteliste)
const openWishes = (ev, guest) => [...ev.queue, ...ev.pending].filter(i => i.guest === guest && !i.again).length;

function vote(item, guest, on) {
  const others = (item.votes || []).filter(v => v !== guest);
  item.votes = on ? [...others, guest] : others;
}

// Gast sperren: seine offenen Wünsche und Stimmen verschwinden
function ban(ev, guest) {
  if (!ev.banned.includes(guest)) ev.banned.push(guest);
  ev.queue = ev.queue.filter(i => i.guest !== guest);
  ev.pending = ev.pending.filter(i => i.guest !== guest);
  for (const i of ev.queue) if (i.votes) vote(i, guest, false);
  sortQueue(ev);
}

module.exports = { sortQueue, strip, enqueue, pin, unpin, openWishes, vote, ban };
