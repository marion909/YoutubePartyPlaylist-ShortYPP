'use strict';
// Veranstalter-Konten: Registrieren, Anmelden, Sitzungen, Passwort zurücksetzen
const crypto = require('crypto');
const { promisify } = require('util');
const { Fail, rnd, limiter } = require('./util');

const scrypt = promisify(crypto.scrypt); // asynchron, damit der Countdown nicht stockt
const DAY = 86400e3, SESSION_TTL = 30 * DAY, VERIFY_TTL = 2 * DAY, RESET_TTL = 3600e3;
const sha = s => crypto.createHash('sha256').update(s).digest('base64url');

async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return salt.toString('base64') + '$' + (await scrypt(pw, salt, 64)).toString('base64');
}
async function checkPassword(pw, stored) {
  const [salt, hash] = stored.split('$').map(s => Buffer.from(s, 'base64'));
  return crypto.timingSafeEqual(await scrypt(String(pw ?? '').slice(0, 200), salt, 64), hash);
}
function email(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (s.length > 254 || !/^[^\s@<>"',;:()\\]+@[^\s@<>"',;:()\\]+\.[^\s@<>"',;:()\\]+$/.test(s)) throw new Fail(400, 'Das ist keine gültige E-Mail-Adresse.');
  return s;
}
function password(v) {
  if (typeof v !== 'string' || v.length < 10) throw new Fail(400, 'Das Passwort braucht mindestens 10 Zeichen.');
  if (v.length > 200) throw new Fail(400, 'Das Passwort darf höchstens 200 Zeichen haben.');
  return v;
}

module.exports = ({ store, mail, baseUrl, open, onDelete }) => {
  const data = store.loadUsers();
  const users = new Map((data.users || []).map(u => [u.id, u]));
  const sessions = new Map((data.sessions || []).map(s => [s.hash, s])); // Hash des Cookies -> Sitzung
  const tokens = new Map((data.tokens || []).map(t => [t.hash, t]));     // Hash des Mail-Links -> Auftrag
  const save = () => store.saveUsers(() => ({ users: [...users.values()], sessions: [...sessions.values()], tokens: [...tokens.values()] }));
  const byEmail = mailAddr => [...users.values()].find(u => u.email === mailAddr);
  const dummy = hashPassword(rnd(12)); // gleiche Rechenzeit, wenn es das Konto nicht gibt

  const registerHits = limiter(5, 3600e3), forgotHits = limiter(10, 3600e3), mailHits = limiter(3, 3600e3);
  const loginFails = limiter(8, 15 * 60e3), ipFails = limiter(30, 15 * 60e3);
  const tooMany = () => new Fail(429, 'Zu viele Versuche. Probier es später noch einmal.');

  // Abgelaufenes entfernen; unbestätigte Registrierungen verschwinden so nach 48 Stunden
  function clean() {
    const now = Date.now();
    let gone = false;
    for (const map of [sessions, tokens]) for (const [k, v] of map) if (v.expires < now) { map.delete(k); gone = true; }
    if (gone) save();
  }
  clean();
  setInterval(clean, 3600e3).unref();

  // Nicht abwarten: Die Antwortzeit soll nicht verraten, ob es die Adresse gibt
  function send(to, subject, body) {
    mail(to, subject, body).catch(e => console.error('Mail nicht verschickt:', e.message));
  }
  function ready() {
    if (!mail) throw new Fail(503, 'Der Mailversand ist nicht eingerichtet.');
  }
  function createToken(kind, ttl, extra) {
    const t = rnd(24);
    tokens.set(sha(t), { hash: sha(t), kind, expires: Date.now() + ttl, ...extra });
    save();
    return t;
  }
  function readToken(t, kind) {
    const row = tokens.get(sha(String(t ?? '')));
    if (!row || row.kind !== kind || row.expires < Date.now()) throw new Fail(400, 'Dieser Link ist abgelaufen oder wurde schon verwendet.');
    return row;
  }
  function openSession(user) {
    const sid = rnd(24);
    sessions.set(sha(sid), { hash: sha(sid), user: user.id, expires: Date.now() + SESSION_TTL });
    save();
    return sid;
  }
  // Versuche werden VOR dem Passwortvergleich gezählt, sonst rutschen gleichzeitige Anfragen durch
  const dropWhere = (map, test) => { for (const [k, v] of map) if (test(v)) map.delete(k); };

  async function ownPassword(user, value) {
    if (!loginFails.take(user.id)) throw tooMany();
    if (!await checkPassword(value, user.pass)) throw new Fail(403, 'Das Passwort stimmt nicht.');
    loginFails.undo(user.id);
  }

  return {
    SESSION_TTL,
    open: () => open && !!mail,
    get(sid) {
      const s = sid && sessions.get(sha(sid));
      const user = s && s.expires > Date.now() ? users.get(s.user) : null;
      return user && !user.blocked ? user : null;
    },
    // Für Aufräumen und Betreiber
    byId: id => users.get(id) || null,
    list: () => [...users.values()],
    setBlocked(id, blocked) {
      const user = users.get(id);
      if (!user) return false;
      if (blocked) {
        user.blocked = true;
        dropWhere(sessions, s => s.user === id);
        dropWhere(tokens, t => t.user === id);
      } else delete user.blocked;
      save();
      return true;
    },
    removeById(id) {
      if (!users.has(id)) return false;
      onDelete(id);
      users.delete(id);
      dropWhere(sessions, s => s.user === id);
      dropWhere(tokens, t => t.user === id);
      save();
      return true;
    },
    accept(user) { // Zustimmung zu den Nutzungsbedingungen festhalten
      if (user.accepted) return;
      user.accepted = Date.now();
      save();
    },
    async register(b, ip) {
      if (!open) throw new Fail(403, 'Neue Konten sind derzeit nicht möglich.');
      ready();
      const to = email(b.email), pw = password(b.password);
      if (b.terms !== true) throw new Fail(400, 'Bitte akzeptiere die Nutzungsbedingungen.');
      if (!registerHits.take(ip)) throw tooMany();
      const pass = await hashPassword(pw);
      if (!mailHits.take(to)) return;
      if (byEmail(to)) {
        send(to, 'Du hast schon ein Konto', `Für diese Adresse gibt es schon ein Konto beim Musikcountdown.\n\nAnmelden: ${baseUrl}/anmelden\nPasswort vergessen: ${baseUrl}/anmelden#vergessen\n\nWenn du das nicht warst, kannst du diese Mail ignorieren.`);
        return;
      }
      // Das Konto entsteht erst beim Bestätigen
      const t = createToken('verify', VERIFY_TTL, { email: to, pass, accepted: Date.now() });
      send(to, 'Bestätige deine E-Mail-Adresse', `Bitte bestätige dein Konto beim Musikcountdown:\n\n${baseUrl}/anmelden#bestaetigen=${t}\n\nDer Link gilt 48 Stunden. Wenn du dich nicht registriert hast, ignoriere diese Mail.`);
    },
    // Das Passwort wird mit abgefragt: So kann niemand ein Konto auf eine fremde Adresse
    // anlegen und darauf warten, dass deren Besitzer den Link antippt.
    async verify(b, ip) {
      const row = readToken(b.token, 'verify');
      if (!ipFails.take(ip)) throw tooMany();
      if (!await checkPassword(b.password, row.pass)) throw new Fail(403, 'Das Passwort stimmt nicht. Nimm das aus der Registrierung.');
      ipFails.undo(ip);
      if (!tokens.has(row.hash) || byEmail(row.email)) throw new Fail(400, 'Dieser Link ist abgelaufen oder wurde schon verwendet.');
      const user = { id: rnd(9), email: row.email, pass: row.pass, created: Date.now(), accepted: row.accepted };
      users.set(user.id, user);
      dropWhere(tokens, t => t.email === user.email);
      return openSession(user);
    },
    async login(b, ip) {
      const addr = String(b.email ?? '').trim().toLowerCase().slice(0, 254);
      const key = ip + ' ' + addr;
      if (loginFails.full(key) || ipFails.full(ip)) throw tooMany();
      loginFails.add(key); ipFails.add(ip);
      const user = byEmail(addr);
      const ok = await checkPassword(b.password, user ? user.pass : await dummy);
      if (!user || !ok) throw new Fail(403, 'E-Mail-Adresse oder Passwort stimmen nicht.');
      loginFails.clear(key); ipFails.undo(ip);
      // Erst nach dem richtigen Passwort, sonst verrät die Antwort das Konto
      if (user.blocked) throw new Fail(403, 'Dieses Konto ist gesperrt.');
      return openSession(user);
    },
    logout(sid) {
      if (sid && sessions.delete(sha(sid))) save();
    },
    async forgot(b, ip) {
      ready();
      const to = email(b.email);
      if (!forgotHits.take(ip)) throw tooMany();
      const user = byEmail(to);
      if (!user || !mailHits.take(to)) return;
      const t = createToken('reset', RESET_TTL, { user: user.id });
      send(to, 'Neues Passwort festlegen', `Hier legst du ein neues Passwort für den Musikcountdown fest:\n\n${baseUrl}/anmelden#neu=${t}\n\nDer Link gilt eine Stunde. Wenn du das nicht angefordert hast, ignoriere diese Mail.`);
    },
    async reset(b) {
      const row = readToken(b.token, 'reset');
      const pass = await hashPassword(password(b.password));
      const user = users.get(row.user);
      if (!user || !tokens.delete(row.hash)) throw new Fail(400, 'Dieser Link ist abgelaufen oder wurde schon verwendet.');
      user.pass = pass;
      dropWhere(sessions, s => s.user === user.id);
      dropWhere(tokens, t => t.user === user.id);
      save();
    },
    async changePassword(user, b) {
      await ownPassword(user, b.old);
      user.pass = await hashPassword(password(b.password));
      dropWhere(sessions, s => s.user === user.id); // andere Geräte abmelden
      dropWhere(tokens, t => t.user === user.id);
      return openSession(user);
    },
    async remove(user, b) {
      await ownPassword(user, b.password);
      this.removeById(user.id);
    },
  };
};
