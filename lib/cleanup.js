'use strict';
// Events ohne Nutzung: nach 23 Tagen eine Warnmail, nach 30 Tagen löschen
const DAY = 86400e3;
const WARN = 23 * DAY, DELETE = 30 * DAY, GRACE = 7 * DAY;
const GIVE_UP = 45 * DAY; // so lange wird gewartet, wenn die Warnmail nicht hinausgeht

// Ein Countdown in der Zukunft schützt; danach zählen die 30 Tage ab seinem Ende
const since = ev => Math.max(ev.lastActive || Date.now(), ev.target || 0);
// Wann das Event gelöscht wird. Nach einer Warnung bleiben immer sieben Tage.
const expires = ev => Math.max(since(ev) + DELETE, ev.warned ? ev.warned + GRACE : 0);
const date = t => new Date(t).toLocaleDateString('de-AT', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Vienna' });

module.exports = ({ events, userOf, mail, baseUrl, save, drop }) => async function run(now = Date.now()) {
  const due = new Map(); // Konto -> Events, vor denen zu warnen ist
  let deleted = 0;
  const remove = ev => { drop(ev); deleted++; };
  for (const ev of [...events.values()]) {
    const idle = now - since(ev);
    if (idle < WARN) {
      if (ev.warned) { delete ev.warned; save(ev); }
      continue;
    }
    const user = ev.owner && userOf(ev.owner);
    if (!user || user.blocked) { // niemand zum Benachrichtigen
      if (idle >= DELETE) remove(ev);
    } else if (!ev.warned) {
      if (!due.has(user)) due.set(user, []);
      due.get(user).push(ev);
    } else if (now >= expires(ev)) remove(ev);
  }
  for (const [user, list] of due) {
    const lines = list.map(ev => `- ${ev.name}: wird am ${date(Math.max(since(ev) + DELETE, now + GRACE))} gelöscht`).join('\n');
    try {
      if (!mail || !baseUrl) throw new Error('Mailversand ist nicht eingerichtet');
      await mail(user.email, 'Deine Events werden bald gelöscht',
        `Diese Events beim Musikcountdown wurden länger nicht benutzt:\n\n${lines}\n\nWenn du sie behalten willst, melde dich an und tippe auf „Behalten“:\n${baseUrl}/konto\n\nSonst musst du nichts tun.`);
      for (const ev of list) if (events.get(ev.id) === ev && now - since(ev) >= WARN) { ev.warned = now; save(ev); }
    } catch (e) {
      console.error('Warnmail nicht verschickt:', e.message);
      for (const ev of list) if (events.get(ev.id) === ev && now - since(ev) >= GIVE_UP) remove(ev);
    }
  }
  if (deleted) console.log(`Aufräumen: ${deleted} unbenutzte Events gelöscht.`);
  return deleted;
};
module.exports.expires = expires;
