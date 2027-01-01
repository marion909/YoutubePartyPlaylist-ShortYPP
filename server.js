'use strict';
// Musikcountdown – Server (Node.js 20 oder neuer, einzige Abhängigkeit: nodemailer für Mails)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Fail, rnd, text, limiter } = require('./lib/util');
const wishes = require('./lib/queue');
const backup = require('./lib/backup');
const cleanup = require('./lib/cleanup');

// Einstellungen aus der Datei .env (echte Umgebungsvariablen haben Vorrang)
try {
  for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
} catch (e) { if (e.code !== 'ENOENT') throw e; }

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const BASE_URL = (process.env.BASE_URL || (process.env.MAIL_DEV === '1' ? `http://localhost:${PORT}` : '')).replace(/\/+$/, '');
const MAX_EVENTS = Number(process.env.MAX_EVENTS) || 20;          // je Konto
const SEARCH_PER_DAY = Number(process.env.SEARCH_PER_DAY) || 25;  // neue Suchen je Konto und Tag
const webUrl = v => /^https?:\/\//i.test(v || '') ? v : '';
const OEMBED = process.env.OEMBED_URL || 'https://www.youtube.com/oembed';
const YT_KEY = process.env.YOUTUBE_API_KEY || '';
const YT_API = process.env.YT_API_URL || 'https://www.googleapis.com/youtube/v3';
const REGION = process.env.REGION || 'AT';
const MAX_QUEUE = 300;
const HOLD_MS = 10500; // so lange vor null wird angehalten und der Countdown-Song vorbereitet
const LATE_MS = 5 * 60e3;
const MAX_PENDING = 50;
const PUSH_GAP = 200; // ms; viele Stimmen werden gebündelt verschickt
// Live-Verbindungen von Gästen. Großzügig: Auf einer Feier teilen sich alle dieselbe IP.
const STREAMS_PER_IP = Number(process.env.STREAMS_PER_IP) || 100;  // je Event
const STREAMS_PER_EVENT = Number(process.env.STREAMS_PER_EVENT) || 600;
const ADD_GAP = Number(process.env.ADD_GAP_MS ?? 1500); // Abstand zwischen zwei Wünschen eines Gasts
const PUBLIC = path.join(__dirname, 'public');

/* ---------- Speicher ---------- */
const store = require('./lib/store')(DATA_DIR);
// Verlauf: pro Video ein Eintrag mit Anzahl und letzter Spielzeit
function logPlay(ev, item, time = Date.now()) {
  const at = ev.plays.findIndex(p => p.videoId === item.videoId);
  const old = at < 0 ? { count: 0 } : ev.plays.splice(at, 1)[0];
  ev.plays.unshift({ videoId: item.videoId, title: item.title, count: old.count + 1, last: time, fetched: item.fetched });
  if (ev.plays.length > 500) ev.plays.pop();
  ev.playsRev = (ev.playsRev || 0) + 1;
}
const events = new Map(); // id -> Event
const tokens = new Map(); // token -> { ev, admin }
const live = new Map();   // id -> { clients:Set, hostId, hostSeen, online }

function register(ev) {
  if (!ev.plays) { // Events aus älteren Versionen
    ev.plays = [];
    for (const i of ev.history) logPlay(ev, i, null);
  }
  ev.pending ||= [];
  ev.banned ||= [];
  if (!ev.lastActive) { ev.lastActive = Date.now(); store.saveEvent(ev); } // Bestand: die 30 Tage beginnen jetzt
  events.set(ev.id, ev);
  tokens.set(ev.adminToken, { ev, admin: true });
  tokens.set(ev.userToken, { ev, admin: false });
  live.set(ev.id, { clients: new Set(), hostId: null, hostSeen: 0, online: false, sent: 0, timer: null });
}
for (const ev of store.loadEvents().sort((a, b) => a.created - b.created)) register(ev);
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { try { store.flush(); } finally { process.exit(0); } });
}
const ownedBy = userId => [...events.values()].filter(ev => ev.owner === userId);
function dropEvent(ev) {
  const l = live.get(ev.id);
  clearTimeout(l.timer);
  closeStreams(ev);
  tokens.delete(ev.adminToken); tokens.delete(ev.userToken);
  live.delete(ev.id); events.delete(ev.id);
  store.removeEvent(ev.id);
}

/* ---------- Konten ---------- */
const mail = require('./lib/mail')(process.env);
if (!mail || !BASE_URL) console.warn('Achtung: Ohne SMTP_HOST und BASE_URL kann sich niemand registrieren oder das Passwort zurücksetzen.');
if (process.env.CREATE_PASSWORD) console.warn('Achtung: CREATE_PASSWORD wird nicht mehr verwendet. Neue Konten sperrst du mit REGISTRATION=off.');
const accounts = require('./lib/accounts')({
  store, mail: BASE_URL ? mail : null, baseUrl: BASE_URL,
  open: process.env.REGISTRATION !== 'off',
  onDelete: userId => ownedBy(userId).forEach(dropEvent),
});

/* ---------- Sperren ---------- */
const isBlocked = ev => !!ev.blocked || !!accounts.byId(ev.owner)?.blocked;
const blockedFail = () => new Fail(403, 'Dieses Event ist gesperrt.');
// Offene Seiten trennen; sie laden neu und sehen, was jetzt gilt
function closeStreams(ev, which = () => true) {
  const l = live.get(ev.id);
  for (const c of l.clients) if (which(c)) { c.res.write('event: gone\ndata: {}\n\n'); c.res.end(); l.clients.delete(c); }
}
function applyBlock(ev) { // nach jedem Sperren oder Entsperren
  if (isBlocked(ev)) {
    const l = live.get(ev.id);
    clearTimeout(l.timer); l.timer = null; l.hostId = null; l.online = false;
    closeStreams(ev);
  }
  store.saveEvent(ev);
}

/* ---------- Hilfen ---------- */
function shortToken(len = 10) {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  let s = '';
  while (s.length < len) s += abc[crypto.randomInt(abc.length)];
  return s;
}

function parseYouTube(raw) {
  let s = String(raw || '').trim();
  if (!s || s.length > 500) return null;
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch { return null; }
  const h = u.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
  let id = null;
  if (h === 'youtu.be') id = u.pathname.split('/')[1];
  else if (h === 'youtube.com' || h === 'youtube-nocookie.com') {
    const m = u.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/]+)/);
    id = m ? m[1] : u.searchParams.get('v');
  }
  if (!/^[\w-]{11}$/.test(id || '')) return null;
  const t = u.searchParams.get('t') || u.searchParams.get('start') || '';
  const m = t.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
  const start = m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0;
  return { videoId: id, start: Math.min(start, 86400) };
}

// Angaben zu einem Video: ok, gone (gibt es nicht mehr oder nicht einbettbar) oder retry (Störung)
async function fetchVideo(videoId) {
  const watch = 'https://www.youtube.com/watch?v=' + videoId;
  let r;
  try {
    r = await fetch(`${OEMBED}?format=json&url=${encodeURIComponent(watch)}`, { signal: AbortSignal.timeout(6000) });
  } catch { return { state: 'retry' }; }
  if ([401, 403, 404].includes(r.status)) return { state: 'gone', status: r.status };
  const j = r.ok ? await r.json().catch(() => null) : null;
  if (!j) return { state: 'retry', status: r.status };
  return { state: 'ok', title: text(j.title, 200) || 'YouTube-Video ' + videoId, channel: text(j.author_name, 100) };
}

async function lookup(raw) {
  const v = parseYouTube(raw);
  if (!v) throw new Fail(400, 'Das ist kein gültiger YouTube-Link zu einem Video.');
  const info = await fetchVideo(v.videoId);
  if (info.status === 401 || info.status === 403) throw new Fail(400, 'Dieses Video darf nur auf YouTube selbst abgespielt werden. Nimm eine andere Version des Titels.');
  if (info.status === 400 || info.status === 404) throw new Fail(400, 'Dieses Video gibt es nicht oder es ist privat.');
  // YouTube gerade nicht erreichbar: Platzhalter, fetched 0 holt den Titel später nach
  if (info.state !== 'ok') return { ...v, title: 'YouTube-Video ' + v.videoId, channel: '', fetched: 0 };
  return { ...v, title: info.title, channel: info.channel, fetched: Date.now() };
}

/* ---------- YouTube-Suche ----------
   Google erlaubt 100 Suchen pro Tag und Schlüssel. Deshalb: nur auf Knopfdruck suchen,
   gleiche Suchen aus dem Zwischenspeicher beantworten, pro Gerät begrenzen. */
const SEARCH_TTL = 24 * 3600e3;
const searches = new Map();   // Suchtext -> { t, result: Promise }
const deviceSearches = limiter(8, 10 * 60e3), ipSearches = limiter(40, 10 * 60e3);
const dailySearches = limiter(SEARCH_PER_DAY, 86400e3);
// Zähler, die ein Neustart nicht zurücksetzen darf
const saved = store.loadState();
let quotaBlock = Number(saved.quotaBlock) || 0;
dailySearches.load(saved.searches);
// Googles Tag beginnt um Mitternacht in Kalifornien
const googleDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());
let calls = saved.calls?.day === googleDay() ? saved.calls : { day: googleDay(), n: 0 };
const saveCounters = () => store.saveState(() => ({ quotaBlock, calls, searches: dailySearches.dump() }));
const quotaFail = () => new Fail(503, 'Die Suche hat ihr Tageslimit erreicht. Such direkt auf YouTube und füg den Link hier ein.', { fallback: true });
const decode = s => String(s ?? '').replace(/&(?:#(\d+)|(amp|lt|gt|quot|apos));/g,
  (_, n, w) => n ? String.fromCodePoint(Math.min(+n, 0x10ffff)) : { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[w]);

async function ytApi(kind, params) {
  if (kind === 'search') {
    if (calls.day !== googleDay()) calls = { day: googleDay(), n: 0 };
    calls.n++;
    saveCounters();
  }
  let r;
  try {
    r = await fetch(`${YT_API}/${kind}?${new URLSearchParams(params)}`, { headers: { 'X-Goog-Api-Key': YT_KEY }, signal: AbortSignal.timeout(8000) });
  } catch { throw new Fail(502, 'YouTube antwortet gerade nicht. Versuch es gleich noch einmal.', { fallback: true }); }
  const j = await r.json().catch(() => ({}));
  if (r.ok) return j;
  const reason = j.error?.errors?.[0]?.reason || '';
  if (r.status === 429 || /quota|rateLimit/i.test(reason)) { quotaBlock = Date.now() + 10 * 60e3; saveCounters(); throw quotaFail(); }
  console.error('YouTube-Suche:', r.status, reason, j.error?.message || '');
  throw new Fail(502, 'Die Suche funktioniert gerade nicht. Such direkt auf YouTube und füg den Link hier ein.', { fallback: true });
}
function seconds(iso) {
  const m = String(iso || '').match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) : 0;
}
async function searchYouTube(q) {
  const found = await ytApi('search', { part: 'snippet', type: 'video', videoEmbeddable: 'true', videoSyndicated: 'true', maxResults: '12', regionCode: REGION, safeSearch: 'moderate', q });
  let items = (found.items || []).filter(i => /^[\w-]{11}$/.test(i.id?.videoId || '') && i.snippet?.liveBroadcastContent !== 'upcoming')
    .map(i => ({ videoId: i.id.videoId, title: text(decode(i.snippet?.title), 200), channel: text(decode(i.snippet?.channelTitle), 100), length: 0 }));
  if (!items.length) return [];
  try { // Dauer ergänzen und Gesperrtes entfernen; ohne diese Angaben geht es auch
    const info = new Map((await ytApi('videos', { part: 'contentDetails', id: items.map(i => i.videoId).join(',') })).items.map(v => [v.id, v.contentDetails]));
    items = items.filter(i => {
      const d = info.get(i.videoId);
      if (!d) return false;
      i.length = seconds(d.duration);
      const rr = d.regionRestriction || {};
      return !(rr.blocked?.includes(REGION) || (rr.allowed && !rr.allowed.includes(REGION)));
    });
  } catch {}
  return items.slice(0, 8);
}

/* ---------- Ablauf ---------- */
const playId = () => rnd(6);
function position(cur, now = Date.now()) {
  return cur.playing && !cur.paused && !cur.hold ? cur.pos + (now - cur.at) / 1000 : cur.pos;
}
function start(ev, item, kind, pos) {
  ev.current = { playId: playId(), kind, item, pos: pos ?? item.start ?? 0, at: Date.now(), playing: false, paused: false };
}
function next(ev) {
  if (ev.interrupted) {
    const { item, pos, logged } = ev.interrupted;
    ev.interrupted = null;
    start(ev, item, 'song', pos);
    ev.current.logged = logged !== false; // Fortsetzung zählt nicht als neues Abspielen
    return;
  }
  if (!ev.queue.length && ev.repeat && ev.history.length) {
    ev.queue = ev.history.map(i => ({ ...i, again: true }));
    ev.history = [];
  }
  const item = ev.queue.shift();
  if (item) start(ev, item, 'song');
  else ev.current = null;
}
function finish(ev, keep) { // aktueller Titel ist zu Ende (keep) oder wurde übersprungen
  const cur = ev.current;
  if (cur && cur.kind === 'song' && keep) {
    ev.history.push(wishes.strip(cur.item));
    if (ev.history.length > MAX_QUEUE) ev.history.shift();
  }
  next(ev);
}
/* Countdown-Ende: Kurz vor null hält der laufende Titel an, der Countdown-Song liegt mit
   „hold“ bereit und der eine sichtbare Player bereitet ihn vor. Bei null fällt „hold“ weg. */
function interrupt(ev) {
  const cur = ev.current;
  if (cur && cur.kind === 'song') ev.interrupted = { item: cur.item, pos: position(cur), logged: !!cur.logged };
  start(ev, ev.finale, 'finale');
}
function dropInterrupted(ev) { // ohne Fortsetzung zählt der unterbrochene Titel als gespielt
  if (ev.resume || !ev.interrupted) return;
  ev.history.push(wishes.strip(ev.interrupted.item));
  ev.interrupted = null;
}
function hold(ev) { interrupt(ev); ev.current.hold = true; }
function release(ev) { // bei null: der vorbereitete Song startet
  delete ev.current.hold;
  ev.current.at = Date.now();
  dropInterrupted(ev);
}
function cancelHold(ev) { // Countdown geändert oder Song kaputt: weiter wie vorher
  if (!ev.current?.hold) return;
  ev.current = null;
  next(ev);
}
function countdown(ev, now) { // liefert true, wenn sich etwas geändert hat
  if (!ev.target || ev.fired) return false;
  const held = !!ev.current?.hold;
  const usable = ev.finale && ev.failedTarget !== ev.target;
  if (now >= ev.target) {
    ev.fired = true;
    const late = now - ev.target >= LATE_MS; // der Server lief zu lange nicht
    if (held && late) cancelHold(ev);
    else if (held) release(ev);
    else if (usable && !late) { interrupt(ev); dropInterrupted(ev); }
    return true;
  }
  if (usable && !held && ev.target - now <= HOLD_MS) { hold(ev); return true; }
  return false;
}

/* ---------- Live-Verbindung (Server-Sent Events) ---------- */
// Nach außen gehen nur diese Felder; Gast-Kennungen verlassen den Server nie
const pub = (i, admin) => i && ({
  id: i.id, videoId: i.videoId, start: i.start, title: i.title, channel: i.channel, by: i.by,
  again: i.again, pin: i.pin, votes: i.votes?.length || 0, ...(admin && { guest: !!i.guest }),
});
const wrap = (o, admin) => o && { ...o, item: pub(o.item, admin) };
function view(ev, admin) { // für alle einer Rolle gleich
  const l = live.get(ev.id);
  const s = {
    now: Date.now(), role: admin ? 'admin' : 'user', name: ev.name, target: ev.target, fired: ev.fired,
    finale: ev.finale, resume: ev.resume, repeat: ev.repeat, count: ev.count !== false, voice: ev.voice || 'gruppe', silvester: !!ev.silvester,
    current: wrap(ev.current, admin), queue: ev.queue.map(i => pub(i, admin)), interrupted: wrap(ev.interrupted, admin),
    locked: !!ev.locked, online: l.online, search: !!YT_KEY, userToken: ev.userToken,
  };
  if (admin) { // wem das Event gehört, erfährt niemand
    Object.assign(s, { hostId: l.hostId, playsRev: ev.playsRev || 0, owned: !!ev.owner, limit: ev.limit || 0, approval: !!ev.approval,
      pending: ev.pending.map(i => pub(i, true)), bans: ev.banned.length });
  }
  return s;
}
function personal(ev, who, admin) { // was nur diesen Gast betrifft
  const own = i => !!who && i.guest === who;
  return {
    mine: [...ev.queue, ...ev.pending].filter(own).map(i => i.id),
    voted: who ? ev.queue.filter(i => i.votes?.includes(who)).map(i => i.id) : [],
    banned: !admin && ev.banned.includes(who),
    ...(!admin && { pending: ev.pending.filter(own).map(i => pub(i)) }),
  };
}
const message = (shared, ev, c) => `data: ${shared.slice(0, -1)},"me":${JSON.stringify(personal(ev, c.who, c.admin))}}\n\n`;
function send(ev) {
  const l = live.get(ev.id);
  if (!l) return;
  clearTimeout(l.timer); l.timer = null; l.sent = Date.now();
  const shared = {};
  for (const c of l.clients) c.res.write(message(shared[c.admin] ||= JSON.stringify(view(ev, c.admin)), ev, c));
}
// soft: darf kurz warten (Wünsche, Stimmen). Ablauf und Countdown gehen sofort raus.
function push(ev, soft) {
  const l = live.get(ev.id);
  const wait = soft && l ? l.sent + PUSH_GAP - Date.now() : 0;
  if (wait <= 0) return send(ev);
  l.timer ||= setTimeout(send, wait, ev);
}
// Während eine Anfrage wartet, kann das Event gelöscht werden. Dann darf nichts mehr gespeichert werden.
function alive(ev) { if (events.get(ev.id) !== ev) throw new Fail(404, 'Dieses Event gibt es nicht mehr.'); }
function changed(ev, soft) { alive(ev); store.saveEvent(ev); push(ev, soft); }

setInterval(() => {
  const now = Date.now();
  for (const ev of events.values()) {
    if (isBlocked(ev)) continue;
    if (countdown(ev, now)) changed(ev);
    const l = live.get(ev.id);
    if (l.online && now - l.hostSeen > 20e3) { l.online = false; push(ev); }
  }
}, 100);
setInterval(() => {
  for (const l of live.values()) for (const c of l.clients) c.res.write(': ping\n\n');
}, 20e3);

/* ---------- API ---------- */
function parseTarget(v) {
  if (v === null || v === '' || v === undefined) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 4102444800000) throw new Fail(400, 'Die Uhrzeit des Countdowns ist ungültig.');
  return n;
}
const linkOf = f => f ? `https://www.youtube.com/watch?v=${f.videoId}${f.start ? '&t=' + f.start : ''}` : '';

const createHits = new Map();
setInterval(() => createHits.clear(), 3600e3).unref();

const checkRoom = userId => {
  if (ownedBy(userId).length >= MAX_EVENTS) throw new Fail(400, `Du hast schon ${MAX_EVENTS} Events. Lösch zuerst eines unter „Meine Events“.`);
};

async function createEvent(b, ip, sid) {
  const user = accounts.get(sid);
  if (!user) throw new Fail(401, 'Melde dich an, um ein Event anzulegen.');
  const n = (createHits.get(ip) || 0) + 1;
  createHits.set(ip, n);
  if (n > 30) throw new Fail(429, 'Zu viele Events in kurzer Zeit. Probier es in einer Stunde noch einmal.');
  if (!user.accepted && b.terms !== true) throw new Fail(400, 'Bitte akzeptiere die Nutzungsbedingungen.'); // Konten von früher
  const name = text(b.name, 80);
  if (!name) throw new Fail(400, 'Gib dem Event einen Namen.');
  const target = parseTarget(b.target);
  if (target && target < Date.now()) throw new Fail(400, 'Der Countdown muss in der Zukunft enden.');
  const finale = text(b.finale, 500) ? await lookup(b.finale) : null;
  if (!accounts.get(sid)) throw new Fail(401, 'Melde dich an, um ein Event anzulegen.'); // Konto inzwischen gelöscht?
  checkRoom(user.id); // erst jetzt, damit gleichzeitige Anfragen die Grenze nicht umgehen
  const ev = {
    id: rnd(9), owner: user.id, adminToken: rnd(18), userToken: shortToken(), created: Date.now(), name, target, fired: false,
    finale, lastActive: Date.now(), silvester: !!b.silvester, resume: true, repeat: true, current: null, interrupted: null, queue: [], history: [],
  };
  accounts.accept(user);
  register(ev);
  store.saveEvent(ev);
  return { adminToken: ev.adminToken, userToken: ev.userToken };
}

// Je Gast (Cookie) ein kurzer Abstand; die lose Grenze je IP fängt ab, wer Cookies wechselt
const lastAdd = new Map(); // Gast -> Zeit
setInterval(() => { for (const [k, t] of lastAdd) if (Date.now() - t > 60e3) lastAdd.delete(k); }, 60e3).unref();
const ipAdds = limiter(60, 60e3);
const guestKey = (ev, ctx) => `${ev.id} ${ctx.who} ${ctx.ip}`;
// Während eine Anfrage wartet, kann gelöscht oder gesperrt worden sein
function stillOpen(ev) { alive(ev); if (isBlocked(ev)) throw blockedFail(); }

// Was Gäste dürfen; Admins sind von Sperre, Limit und Freigabe ausgenommen
function mayWish(ev, ctx) {
  if (ctx.admin) return;
  if (ev.banned.includes(ctx.who)) throw new Fail(403, 'Du kannst für dieses Event keine Titel mehr hinzufügen.');
  if (ev.locked) throw new Fail(403, 'Die Playlist ist gerade geschlossen.');
}
const noCookie = () => new Fail(400, 'Dafür braucht dein Browser Cookies. Erlaub sie für diese Seite und lade sie neu.');
function checkWish(ev, ctx) {
  mayWish(ev, ctx);
  if (!ctx.admin) {
    if ((ev.limit || ev.approval) && !ctx.who) throw noCookie();
    if (ev.limit && wishes.openWishes(ev, ctx.who) >= ev.limit) throw new Fail(409, ev.limit === 1 ? 'Mehr als ein offener Wunsch geht nicht. Warte, bis er gespielt wurde.' : `Mehr als ${ev.limit} offene Wünsche gehen nicht. Warte, bis einer gespielt wurde.`);
    if (ev.approval && ev.pending.length >= MAX_PENDING) throw new Fail(409, 'Es warten schon sehr viele Wünsche auf Freigabe. Versuch es später.');
  }
  if (ev.queue.length >= MAX_QUEUE) throw new Fail(400, `Die Playlist ist voll (${MAX_QUEUE} Titel).`);
}
function enqueue(ev, item) {
  wishes.enqueue(ev, item);
  if (!ev.current) next(ev);
}
const findWish = (ev, id) => ev.queue.find(i => i.id === id) || ev.pending.find(i => i.id === id);

const userActions = {
  async search(ev, b, ctx) {
    const q = text(b.q, 100).replace(/\s+/g, ' ').toLowerCase();
    mayWish(ev, ctx);
    if (q.length < 2) throw new Fail(400, 'Gib einen Titel oder Interpreten ein.');
    if (!YT_KEY) throw new Fail(503, 'Die Suche ist nicht eingerichtet. Such direkt auf YouTube und füg den Link hier ein.', { fallback: true });
    const now = Date.now();
    let hit = searches.get(q);
    if (!hit || now - hit.t > SEARCH_TTL) {
      if (now < quotaBlock) throw quotaFail();
      const key = guestKey(ev, ctx), ipKey = `${ev.id} ${ctx.ip}`;
      if (deviceSearches.full(key) || ipSearches.full(ipKey)) throw new Fail(429, 'Du hast viel gesucht. Warte ein paar Minuten oder such direkt auf YouTube.', { fallback: true });
      // Das Tageslimit von Google gilt für alle; kein Konto soll es allein verbrauchen
      if (!dailySearches.take(ev.owner || ev.id)) throw new Fail(429, 'Für heute ist das Suchlimit erreicht. Such direkt auf YouTube und füg den Link hier ein.', { fallback: true });
      deviceSearches.add(key); ipSearches.add(ipKey);
      saveCounters();
      hit = { t: now, result: searchYouTube(q) };
      searches.delete(q); searches.set(q, hit);
      if (searches.size > 500) searches.delete(searches.keys().next().value);
      hit.result.catch(() => { if (searches.get(q) === hit) searches.delete(q); });
    }
    return { items: await hit.result };
  },
  async add(ev, b, ctx) {
    const key = guestKey(ev, ctx), ipKey = `${ev.id} ${ctx.ip}`;
    if (Date.now() - (lastAdd.get(key) || 0) < ADD_GAP || ipAdds.full(ipKey)) throw new Fail(429, 'Kurz warten, dann den nächsten Titel hinzufügen.');
    checkWish(ev, ctx);
    lastAdd.set(key, Date.now()); ipAdds.add(ipKey);
    const v = await lookup(b.url);
    stillOpen(ev);
    checkWish(ev, ctx); // inzwischen kann sich alles geändert haben
    // Eine festgesetzte Wiederholung zählt als „steht schon drin“, sonst könnte ein Wunsch sie verdrängen
    if (ev.queue.some(i => i.videoId === v.videoId && (!i.again || i.pin))) throw new Fail(409, 'Dieser Titel steht schon in der Playlist.');
    const waiting = !!ev.approval && !ctx.admin;
    if (waiting && ev.pending.some(i => i.videoId === v.videoId)) throw new Fail(409, 'Dieser Titel wartet schon auf Freigabe.');
    const item = { id: rnd(6), ...v, by: text(b.by, 30), guest: ctx.who || undefined, votes: [], added: Date.now() };
    if (waiting) ev.pending.push(item);
    else enqueue(ev, item);
    changed(ev, true);
    return { title: item.title, pending: waiting };
  },
  vote(ev, b, ctx) {
    if (!ctx.who) throw noCookie();
    if (!ctx.admin && ev.banned.includes(ctx.who)) throw new Fail(403, 'Du kannst bei diesem Event nicht abstimmen.');
    const item = ev.queue.find(i => i.id === b.id);
    if (!item) throw new Fail(404, 'Dieser Titel steht nicht mehr in der Playlist.');
    if (item.again || item.guest === ctx.who) throw new Fail(400, 'Für diesen Titel kannst du nicht stimmen.');
    wishes.vote(item, ctx.who, b.on === true); // gesetzt statt umgeschaltet: doppelt tippen zählt einmal
    wishes.sortQueue(ev);
    changed(ev, true);
  },
  withdraw(ev, b, ctx) {
    const item = findWish(ev, b.id);
    if (!ctx.who || !item || item.guest !== ctx.who) throw new Fail(403, 'Das ist nicht dein Wunsch oder er läuft schon.');
    ev.queue = ev.queue.filter(i => i !== item);
    ev.pending = ev.pending.filter(i => i !== item);
    changed(ev, true);
  },
};
function fromHost(ev, b) {
  const l = live.get(ev.id);
  if (!l.hostId && b.device) l.hostId = text(b.device, 40); // nach Server-Neustart
  if (l.hostId !== b.device) throw new Fail(409, 'Ein anderes Gerät spielt die Musik ab.');
  return l;
}
const adminActions = {
  plays(ev) { return { items: ev.plays }; },
  skip(ev, b) {
    if (!ev.current || ev.current.hold || (b.playId && b.playId !== ev.current.playId)) return;
    finish(ev, false);
    changed(ev);
  },
  remove(ev, b) {
    ev.queue = ev.queue.filter(i => i.id !== b.id);
    changed(ev, true);
  },
  pin(ev, b) { if (wishes.pin(ev, b.id, b.before, b.first === true)) changed(ev, true); },
  unpin(ev, b) { if (wishes.unpin(ev, b.id)) changed(ev, true); },
  approve(ev, b) {
    const item = ev.pending.find(i => i.id === b.id);
    if (!item) return;
    if (ev.queue.length >= MAX_QUEUE) throw new Fail(400, `Die Playlist ist voll (${MAX_QUEUE} Titel).`);
    if (ev.queue.some(i => i.videoId === item.videoId && (!i.again || i.pin))) ev.pending = ev.pending.filter(i => i !== item);
    else enqueue(ev, item);
    changed(ev, true);
  },
  reject(ev, b) {
    ev.pending = ev.pending.filter(i => i.id !== b.id);
    changed(ev, true);
  },
  ban(ev, b, ctx) { // der Server kennt den Gast zum Titel, der Admin nicht
    const item = findWish(ev, b.id) || (ev.current?.item.id === b.id ? ev.current.item : null);
    if (!item?.guest || item.guest === ctx.who) throw new Fail(400, 'Zu diesem Titel gibt es keinen Gast, den du sperren kannst.');
    if (ev.banned.length >= 200) throw new Fail(400, 'Es sind schon sehr viele Gäste gesperrt. Schließ besser die Playlist.');
    wishes.ban(ev, item.guest);
    changed(ev, true);
  },
  unbanAll(ev) {
    ev.banned = [];
    changed(ev, true);
  },
  pause(ev, b) {
    const cur = ev.current;
    if (!cur || cur.hold || (b.playId && b.playId !== cur.playId)) return;
    cur.pos = position(cur);
    cur.at = Date.now();
    cur.paused = !!b.paused;
    changed(ev);
  },
  async settings(ev, b) {
    const upd = {};
    if ('name' in b) { upd.name = text(b.name, 80); if (!upd.name) throw new Fail(400, 'Gib dem Event einen Namen.'); }
    if ('target' in b) {
      const t = parseTarget(b.target);
      if (t !== ev.target) {
        if (t && t < Date.now()) throw new Fail(400, 'Der Countdown muss in der Zukunft enden.');
        upd.target = t;
        upd.fired = false;
      }
    }
    if ('finale' in b) {
      const raw = text(b.finale, 500);
      if (!raw) upd.finale = null;
      else if (raw !== linkOf(ev.finale)) upd.finale = await lookup(raw);
    }
    if ('resume' in b) upd.resume = !!b.resume;
    if ('repeat' in b) upd.repeat = !!b.repeat;
    if ('silvester' in b) upd.silvester = !!b.silvester;
    if (['gruppe', 'mann', 'aufgedreht', 'geraet'].includes(b.voice)) upd.voice = b.voice;
    if ('count' in b) upd.count = !!b.count;
    if ('locked' in b) upd.locked = !!b.locked;
    if ('approval' in b) upd.approval = !!b.approval;
    if ('limit' in b) upd.limit = Math.min(20, Math.max(0, Math.trunc(Number(b.limit)) || 0));
    stillOpen(ev);
    Object.assign(ev, upd);
    if ('finale' in upd) delete ev.failedTarget;
    if ('target' in upd || 'finale' in upd) cancelHold(ev); // die Schleife hält bei Bedarf neu an
    changed(ev);
  },
  host(ev, b) { // dieses Gerät übernimmt die Wiedergabe
    const l = live.get(ev.id);
    const device = text(b.device, 40);
    if (b.on) { l.hostId = device; l.hostSeen = Date.now(); l.online = true; }
    else if (l.hostId === device) { l.hostId = null; l.online = false; }
    push(ev);
  },
  progress(ev, b) {
    const l = fromHost(ev, b);
    l.hostSeen = Date.now();
    let tell = !l.online;
    l.online = true;
    const cur = ev.current;
    if (cur && !cur.hold && cur.playId === b.playId && Number.isFinite(b.pos)) {
      const drift = Math.abs(position(cur) - b.pos);
      const playing = !!b.playing;
      if (drift > 2 || playing !== cur.playing) tell = true;
      if (playing && !cur.logged) { cur.logged = true; logPlay(ev, cur.item); tell = true; }
      cur.pos = Math.max(0, b.pos); cur.at = Date.now(); cur.playing = playing;
      if (playing) touch(ev);
      store.saveEvent(ev);
    }
    if (tell) push(ev);
  },
  ended(ev, b) {
    fromHost(ev, b);
    if (!ev.current || ev.current.playId !== b.playId) return;
    if (ev.current.hold) {
      if (!b.failed) return;
      ev.failedTarget = ev.target; // nicht sofort wieder anhalten
      cancelHold(ev);
    } else finish(ev, !b.failed);
    changed(ev);
  },
  claim(ev, b, ctx) { // altes Event ohne Konto übernehmen
    if (!ctx.user) throw new Fail(401, 'Melde dich zuerst an.');
    if (ev.owner) throw new Fail(409, 'Dieses Event gehört schon zu einem Konto.');
    checkRoom(ctx.user.id);
    ev.owner = ctx.user.id;
    changed(ev);
  },
  keep() {}, // „Behalten“ unter „Meine Events“: Jede Aktion zählt als Nutzung
  delete(ev) { dropEvent(ev); },
};
// Bloßes Ansehen zählt nicht als Nutzung
const NO_TOUCH = new Set(['plays', 'search', 'progress', 'delete']);
function touch(ev) { ev.lastActive = Date.now(); delete ev.warned; store.saveEvent(ev); }

/* ---------- HTTP ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg' };
const files = new Map(fs.readdirSync(PUBLIC).map(f => ['/' + f, fs.readFileSync(path.join(PUBLIC, f))]));
const HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  // YouTube verlangt einen Referer; es wird nur die Domain gesendet, nie der geheime Link
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Robots-Tag': 'noindex',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' https://www.youtube.com https://s.ytimg.com; frame-src https://www.youtube.com https://www.youtube-nocookie.com; img-src 'self' data: https://i.ytimg.com; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};
function sendFile(res, name, status = 200, content = files.get(name)) {
  const ext = path.extname(name);
  res.writeHead(status, { ...HEADERS, 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': ext === '.woff2' ? 'public, max-age=604800' : 'no-cache' });
  res.end(content);
}
function json(res, status, obj) {
  res.writeHead(status, { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
async function body(req) {
  if (!/^application\/json/.test(req.headers['content-type'] || '')) throw new Fail(415, 'JSON erwartet.');
  let s = '';
  req.setEncoding('utf8');
  for await (const c of req) { s += c; if (s.length > 8192) throw new Fail(413, 'Anfrage zu groß.'); }
  let b;
  try { b = JSON.parse(s || '{}'); } catch { throw new Fail(400, 'Ungültige Anfrage.'); }
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Fail(400, 'Ungültige Anfrage.');
  return b;
}

/* ---------- Gäste ---------- */
// Zufälliges Cookie je Browser. Gespeichert wird nur ein Hash je Event.
const guestCookie = req => (req.headers.cookie || '').match(/(?:^|;\s*)gid=([\w-]+)/)?.[1];
function giveGuestCookie(req, res) { // nur beim Aufruf von Seiten und Stream, nie bei POST
  let gid = guestCookie(req);
  if (!gid) gid = rnd(16);
  res.setHeader('Set-Cookie', `gid=${gid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${BASE_URL.startsWith('https:') ? '; Secure' : ''}`);
  return gid;
}
const guestId = (ev, gid) => gid ? crypto.createHash('sha256').update(ev.id + ':' + gid).digest('base64url').slice(0, 22) : '';

/* ---------- Konto-API ---------- */
const sessionId = req => (req.headers.cookie || '').match(/(?:^|;\s*)sid=([\w-]+)/)?.[1];
function setSession(res, sid) {
  res.setHeader('Set-Cookie', `sid=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${sid ? accounts.SESSION_TTL / 1000 : 0}${BASE_URL.startsWith('https:') ? '; Secure' : ''}`);
}
const needUser = user => { if (!user) throw new Fail(401, 'Melde dich zuerst an.'); return user; };
const accountActions = {
  async register(b, c) { await accounts.register(b, c.ip); },
  async verify(b, c) { setSession(c.res, await accounts.verify(b, c.ip)); },
  async login(b, c) { setSession(c.res, await accounts.login(b, c.ip)); },
  logout(b, c) { accounts.logout(c.sid); setSession(c.res, ''); },
  async forgot(b, c) { await accounts.forgot(b, c.ip); },
  async reset(b) { await accounts.reset(b); },
  async password(b, c) { setSession(c.res, await accounts.changePassword(needUser(c.user), b)); },
  async delete(b, c) { await accounts.remove(needUser(c.user), b); setSession(c.res, ''); },
  // Neuer Gäste- oder Admin-Link, falls einer in falsche Hände geraten ist. Nur mit Anmeldung:
  // Wer bloß den Admin-Link hat, darf den Besitzer nicht aussperren.
  renew(b, c) {
    const user = needUser(c.user), ev = events.get(b.id);
    if (!ev || ev.owner !== user.id) throw new Fail(404, 'Dieses Event gibt es nicht mehr.');
    if (isBlocked(ev)) throw blockedFail();
    if (b.which !== 'admin' && b.which !== 'guest') throw new Fail(400, 'Ungültige Anfrage.');
    const admin = b.which === 'admin', field = admin ? 'adminToken' : 'userToken';
    tokens.delete(ev[field]);
    ev[field] = admin ? rnd(18) : shortToken();
    tokens.set(ev[field], { ev, admin });
    if (admin) Object.assign(live.get(ev.id), { hostId: null, online: false });
    closeStreams(ev, cl => cl.admin === admin);
    touch(ev);
    push(ev);
    return { adminToken: ev.adminToken, userToken: ev.userToken };
  },
};
const operator = require('./lib/operator')({
  email: process.env.OPERATOR_EMAIL, accounts, events, live, isBlocked, setBlocked: applyBlock, drop: dropEvent,
  usage: () => ({
    today: calls.day === googleDay() ? calls.n : 0, limit: 100, perAccount: SEARCH_PER_DAY,
    accounts: dailySearches.keys().map(k => ({ email: accounts.byId(k)?.email || 'Events ohne Konto', n: dailySearches.count(k) })).filter(a => a.n),
  }),
  backups: () => backup.list(DATA_DIR), broken: store.broken, healthy: store.healthy,
});
// Wer nicht Betreiber ist, erfährt nicht, dass es diese Adressen gibt
const needOperator = user => { if (!operator.is(user)) throw new Fail(404, 'Nicht gefunden.'); return user; };
const own = (o, k) => Object.hasOwn(o, k) ? o[k] : null;
const PAGES = { '/': '/start.html', '/anmelden': '/anmelden.html', '/konto': '/konto.html', '/betrieb': '/betrieb.html' };

const server = http.createServer(async (req, res) => {
  try {
    const p = new URL(req.url, 'http://x').pathname;
    const ip = text(req.headers['x-real-ip'], 60) || req.socket.remoteAddress;
    if (req.method === 'GET') {
      if (own(PAGES, p)) return sendFile(res, PAGES[p]);
      if (p === '/api/config') return json(res, 200, { registration: accounts.open(), imprint: webUrl(process.env.IMPRINT_URL), privacy: webUrl(process.env.PRIVACY_URL), terms: webUrl(process.env.TERMS_URL) });
      if (p === '/api/account/me') {
        const user = accounts.get(sessionId(req));
        return json(res, 200, { user: user && { email: user.email, accepted: !!user.accepted, ...(operator.is(user) && { operator: true }) } });
      }
      if (p === '/api/health') return json(res, store.healthy() ? 200 : 503, { ok: store.healthy() });
      if (p === '/api/operator/overview') return json(res, 200, operator.overview(needOperator(accounts.get(sessionId(req)))));
      if (p === '/api/account/events') {
        const user = needUser(accounts.get(sessionId(req)));
        return json(res, 200, { items: ownedBy(user.id).sort((a, b) => b.created - a.created)
          .map(e => ({ id: e.id, name: e.name, target: e.target, created: e.created, adminToken: e.adminToken, userToken: e.userToken,
            expires: cleanup.expires(e), warned: !!e.warned, blocked: isBlocked(e) })) });
      }
      let m = p.match(/^\/api\/stream\/([\w-]+)$/);
      if (m) {
        const t = tokens.get(m[1]);
        if (!t) return json(res, 404, { error: 'Dieses Event gibt es nicht mehr.' });
        if (isBlocked(t.ev)) throw blockedFail();
        const l = live.get(t.ev.id);
        if (!t.admin) { // Admins kommen immer hinein
          const guests = [...l.clients].filter(c => !c.admin);
          if (guests.length >= STREAMS_PER_EVENT || guests.filter(c => c.ip === ip).length >= STREAMS_PER_IP) throw new Fail(429, 'Zu viele offene Verbindungen.');
        }
        const who = guestId(t.ev, giveGuestCookie(req, res));
        res.writeHead(200, { ...HEADERS, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
        const c = { res, admin: t.admin, who, ip };
        l.clients.add(c);
        res.write('retry: 2000\n' + message(JSON.stringify(view(t.ev, t.admin)), t.ev, c));
        res.on('close', () => l.clients.delete(c));
        return;
      }
      m = p.match(/^\/(admin|e)\/([\w-]+)$/);
      if (m) {
        const t = tokens.get(m[2]);
        const ok = t && t.admin === (m[1] === 'admin');
        if (!ok) return sendFile(res, '/fehlt.html', 404);
        if (isBlocked(t.ev)) return sendFile(res, '/gesperrt.html', 403);
        giveGuestCookie(req, res);
        // Aussehen gleich mitschicken, damit beim Laden nichts umspringt
        const html = files.get('/event.html').toString();
        return sendFile(res, '/event.html', 200, t.ev.silvester ? html.replace('<body class="event">', '<body class="event silvester">') : html);
      }
      if (files.has(p) && !p.endsWith('.html')) return sendFile(res, p);
      return sendFile(res, '/fehlt.html', 404);
    }
    if (req.method === 'POST') {
      const sid = sessionId(req);
      if (p === '/api/events') return json(res, 200, await createEvent(await body(req), ip, sid));
      // Vor der allgemeinen Regel, sonst gälte „account“ als Event-Schlüssel
      const a = p.match(/^\/api\/account\/(\w+)$/);
      if (a) {
        const fn = own(accountActions, a[1]);
        if (!fn) throw new Fail(404, 'Nicht gefunden.');
        const b = await body(req);
        return json(res, 200, (await fn(b, { ip, sid, user: accounts.get(sid), res })) || { ok: true });
      }
      const o = p.match(/^\/api\/operator\/(\w+)$/);
      if (o) {
        const fn = own(operator.actions, o[1]);
        if (!fn) throw new Fail(404, 'Nicht gefunden.');
        const b = await body(req);
        fn(b, needOperator(accounts.get(sid)));
        return json(res, 200, { ok: true });
      }
      const m = p.match(/^\/api\/([\w-]+)\/(\w+)$/);
      const t = m && tokens.get(m[1]);
      if (!t) throw new Fail(404, 'Dieses Event gibt es nicht mehr.');
      const fn = own(userActions, m[2]) || (t.admin && own(adminActions, m[2]));
      if (!fn) throw new Fail(403, 'Das darf nur der Admin.');
      const b = await body(req);
      // Während des Wartens kann der Link erneuert oder das Event gelöscht worden sein
      if (tokens.get(m[1]) !== t) throw new Fail(404, 'Dieses Event gibt es nicht mehr.');
      // Ein gesperrtes Event darf sein Admin noch löschen, sonst nichts
      if (isBlocked(t.ev) && m[2] !== 'delete') throw blockedFail();
      const result = await fn(t.ev, b, { ip, user: accounts.get(sid), admin: t.admin, who: guestId(t.ev, guestCookie(req)) });
      if (!NO_TOUCH.has(m[2]) && events.get(t.ev.id) === t.ev) touch(t.ev);
      return json(res, 200, result || { ok: true });
    }
    throw new Fail(405, 'Nicht erlaubt.');
  } catch (e) {
    if (!e.status) console.error(e);
    if (!res.headersSent) json(res, e.status || 500, { error: e.status ? e.message : 'Da ist auf dem Server etwas schiefgegangen.', ...e.extra });
    else res.end();
  }
});
const refresh = require('./lib/refresh')({ events, fetchVideo, changed });
const tidy = cleanup({ events, userOf: accounts.byId, mail, baseUrl: BASE_URL, save: store.saveEvent, drop: dropEvent });
// Täglich: erst sichern, dann aufräumen, dann auffrischen. Ohne Sicherung wird nichts gelöscht.
async function daily() {
  try {
    store.flush();
    if (!store.healthy()) throw new Error('Speichern klappt nicht');
    await backup.run(DATA_DIR);
    await tidy().catch(e => console.error('Aufräumen fehlgeschlagen:', e.message));
  } catch (e) { console.error('Sicherung fehlgeschlagen:', e.message); }
  await refresh().catch(e => console.error('Auffrischen fehlgeschlagen:', e.message));
}
setTimeout(daily, Number(process.env.REFRESH_DELAY_MS) || 60e3).unref();
setInterval(daily, 86400e3).unref();

server.listen(PORT, HOST, () => console.log(`Musikcountdown läuft auf Port ${PORT}`));
