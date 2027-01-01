'use strict';
// Musikcountdown – Server (Node.js 20 oder neuer, einzige Abhängigkeit: nodemailer für Mails)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Fail, rnd, text } = require('./lib/util');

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
  events.set(ev.id, ev);
  tokens.set(ev.adminToken, { ev, admin: true });
  tokens.set(ev.userToken, { ev, admin: false });
  live.set(ev.id, { clients: new Set(), hostId: null, hostSeen: 0, online: false });
}
for (const ev of store.loadEvents().sort((a, b) => a.created - b.created)) register(ev);
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { try { store.flush(); } finally { process.exit(0); } });
}
const ownedBy = userId => [...events.values()].filter(ev => ev.owner === userId);
function dropEvent(ev) {
  const l = live.get(ev.id);
  for (const c of l.clients) { c.res.write('event: gone\ndata: {}\n\n'); c.res.end(); }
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
const searchHits = new Map(); // Gerät -> Zeiten
let quotaBlock = 0;
const quotaFail = () => new Fail(503, 'Die Suche hat ihr Tageslimit erreicht. Such direkt auf YouTube und füg den Link hier ein.', { fallback: true });
const decode = s => String(s ?? '').replace(/&(?:#(\d+)|(amp|lt|gt|quot|apos));/g,
  (_, n, w) => n ? String.fromCodePoint(Math.min(+n, 0x10ffff)) : { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[w]);

async function ytApi(kind, params) {
  let r;
  try {
    r = await fetch(`${YT_API}/${kind}?${new URLSearchParams(params)}`, { headers: { 'X-Goog-Api-Key': YT_KEY }, signal: AbortSignal.timeout(8000) });
  } catch { throw new Fail(502, 'YouTube antwortet gerade nicht. Versuch es gleich noch einmal.', { fallback: true }); }
  const j = await r.json().catch(() => ({}));
  if (r.ok) return j;
  const reason = j.error?.errors?.[0]?.reason || '';
  if (r.status === 429 || /quota|rateLimit/i.test(reason)) { quotaBlock = Date.now() + 10 * 60e3; throw quotaFail(); }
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
    ev.history.push(cur.item);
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
  ev.history.push(ev.interrupted.item);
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
function view(ev, admin) {
  const l = live.get(ev.id);
  const s = {
    now: Date.now(), role: admin ? 'admin' : 'user', name: ev.name, target: ev.target, fired: ev.fired,
    finale: ev.finale, resume: ev.resume, repeat: ev.repeat, count: ev.count !== false, voice: ev.voice || 'gruppe', silvester: !!ev.silvester, current: ev.current, queue: ev.queue,
    interrupted: ev.interrupted, online: l.online, search: !!YT_KEY, userToken: ev.userToken,
  };
  if (admin) { s.hostId = l.hostId; s.playsRev = ev.playsRev || 0; s.owned = !!ev.owner; } // wem es gehört, erfährt niemand
  return s;
}
function push(ev) {
  for (const c of live.get(ev.id).clients) c.res.write(`data: ${JSON.stringify(view(ev, c.admin))}\n\n`);
}
// Während eine Anfrage wartet, kann das Event gelöscht werden. Dann darf nichts mehr gespeichert werden.
function alive(ev) { if (events.get(ev.id) !== ev) throw new Fail(404, 'Dieses Event gibt es nicht mehr.'); }
function changed(ev) { alive(ev); store.saveEvent(ev); push(ev); }

setInterval(() => {
  const now = Date.now();
  for (const ev of events.values()) {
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
setInterval(() => { createHits.clear(); searchHits.clear(); }, 3600e3).unref();
const dailySearches = require('./lib/util').limiter(SEARCH_PER_DAY, 86400e3);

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
    finale, silvester: !!b.silvester, resume: true, repeat: true, current: null, interrupted: null, queue: [], history: [],
  };
  accounts.accept(user);
  register(ev);
  store.saveEvent(ev);
  return { adminToken: ev.adminToken, userToken: ev.userToken };
}

const lastAdd = new Map(); // Gerät -> Zeit
setInterval(() => { for (const [k, t] of lastAdd) if (Date.now() - t > 60e3) lastAdd.delete(k); }, 60e3).unref();

const userActions = {
  async search(ev, b, ctx) {
    const q = text(b.q, 100).replace(/\s+/g, ' ').toLowerCase();
    if (q.length < 2) throw new Fail(400, 'Gib einen Titel oder Interpreten ein.');
    if (!YT_KEY) throw new Fail(503, 'Die Suche ist nicht eingerichtet. Such direkt auf YouTube und füg den Link hier ein.', { fallback: true });
    const now = Date.now();
    let hit = searches.get(q);
    if (!hit || now - hit.t > SEARCH_TTL) {
      if (now < quotaBlock) throw quotaFail();
      const key = ev.id + text(b.device, 40) + ctx.ip;
      const times = (searchHits.get(key) || []).filter(t => now - t < 10 * 60e3);
      if (times.length >= 8) throw new Fail(429, 'Du hast viel gesucht. Warte ein paar Minuten oder such direkt auf YouTube.', { fallback: true });
      // Das Tageslimit von Google gilt für alle; kein Konto soll es allein verbrauchen
      if (!dailySearches.take(ev.owner || ev.id)) throw new Fail(429, 'Für heute ist das Suchlimit erreicht. Such direkt auf YouTube und füg den Link hier ein.', { fallback: true });
      times.push(now); searchHits.set(key, times);
      hit = { t: now, result: searchYouTube(q) };
      searches.delete(q); searches.set(q, hit);
      if (searches.size > 500) searches.delete(searches.keys().next().value);
      hit.result.catch(() => { if (searches.get(q) === hit) searches.delete(q); });
    }
    return { items: await hit.result };
  },
  async add(ev, b, ctx) {
    const key = ev.id + text(b.device, 40) + ctx.ip;
    if (Date.now() - (lastAdd.get(key) || 0) < 1500) throw new Fail(429, 'Kurz warten, dann den nächsten Titel hinzufügen.');
    lastAdd.set(key, Date.now());
    const v = await lookup(b.url);
    if (ev.queue.length >= MAX_QUEUE) throw new Fail(400, `Die Playlist ist voll (${MAX_QUEUE} Titel).`);
    if (ev.queue.some(i => i.videoId === v.videoId && !i.again)) throw new Fail(409, 'Dieser Titel steht schon in der Playlist.');
    const item = { id: rnd(6), ...v, by: text(b.by, 30) };
    // Neue Wünsche kommen vor Wiederholungen dran
    ev.queue = ev.queue.filter(i => i.videoId !== v.videoId);
    const at = ev.queue.findIndex(i => i.again);
    ev.queue.splice(at < 0 ? ev.queue.length : at, 0, item);
    if (!ev.current) next(ev);
    changed(ev);
    return { title: item.title };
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
    changed(ev);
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
  delete(ev) { dropEvent(ev); },
};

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
};
const own = (o, k) => Object.hasOwn(o, k) ? o[k] : null;
const PAGES = { '/': '/start.html', '/anmelden': '/anmelden.html', '/konto': '/konto.html' };

const server = http.createServer(async (req, res) => {
  try {
    const p = new URL(req.url, 'http://x').pathname;
    const ip = text(req.headers['x-real-ip'], 60) || req.socket.remoteAddress;
    if (req.method === 'GET') {
      if (own(PAGES, p)) return sendFile(res, PAGES[p]);
      if (p === '/api/config') return json(res, 200, { registration: accounts.open(), imprint: webUrl(process.env.IMPRINT_URL), privacy: webUrl(process.env.PRIVACY_URL), terms: webUrl(process.env.TERMS_URL) });
      if (p === '/api/account/me') {
        const user = accounts.get(sessionId(req));
        return json(res, 200, { user: user && { email: user.email, accepted: !!user.accepted } });
      }
      if (p === '/api/account/events') {
        const user = needUser(accounts.get(sessionId(req)));
        return json(res, 200, { items: ownedBy(user.id).sort((a, b) => b.created - a.created)
          .map(e => ({ name: e.name, target: e.target, created: e.created, adminToken: e.adminToken, userToken: e.userToken })) });
      }
      let m = p.match(/^\/api\/stream\/([\w-]+)$/);
      if (m) {
        const t = tokens.get(m[1]);
        if (!t) return json(res, 404, { error: 'Dieses Event gibt es nicht mehr.' });
        res.writeHead(200, { ...HEADERS, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
        const c = { res, admin: t.admin };
        const l = live.get(t.ev.id);
        l.clients.add(c);
        res.write(`retry: 2000\ndata: ${JSON.stringify(view(t.ev, t.admin))}\n\n`);
        res.on('close', () => l.clients.delete(c));
        return;
      }
      m = p.match(/^\/(admin|e)\/([\w-]+)$/);
      if (m) {
        const t = tokens.get(m[2]);
        const ok = t && t.admin === (m[1] === 'admin');
        if (!ok) return sendFile(res, '/fehlt.html', 404);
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
      const m = p.match(/^\/api\/([\w-]+)\/(\w+)$/);
      const t = m && tokens.get(m[1]);
      if (!t) throw new Fail(404, 'Dieses Event gibt es nicht mehr.');
      const fn = own(userActions, m[2]) || (t.admin && own(adminActions, m[2]));
      if (!fn) throw new Fail(403, 'Das darf nur der Admin.');
      const b = await body(req);
      alive(t.ev);
      return json(res, 200, (await fn(t.ev, b, { ip, user: accounts.get(sid) })) || { ok: true });
    }
    throw new Fail(405, 'Nicht erlaubt.');
  } catch (e) {
    if (!e.status) console.error(e);
    if (!res.headersSent) json(res, e.status || 500, { error: e.status ? e.message : 'Da ist auf dem Server etwas schiefgegangen.', ...e.extra });
    else res.end();
  }
});
const refresh = require('./lib/refresh')({ events, fetchVideo, changed });
const runRefresh = () => refresh().catch(e => console.error('Auffrischen fehlgeschlagen:', e.message));
setTimeout(runRefresh, Number(process.env.REFRESH_DELAY_MS) || 60e3).unref();
setInterval(runRefresh, 86400e3).unref();

server.listen(PORT, HOST, () => console.log(`Musikcountdown läuft auf Port ${PORT}`));
