'use strict';
// Startet den echten Server mit simuliertem YouTube. Mails landen im Log (MAIL_DEV).
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PW = 'geheimes-passwort';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'musik-test-'));
const port = 4100 + Math.floor(Math.random() * 800);
const base = `http://127.0.0.1:${port}`;
let server, youtube, log = '', ipCounter = 0, delay = 0;
const newIp = () => `10.0.0.${++ipCounter}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function startServer() {
  log = '';
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dir, MAIL_DEV: '1', BASE_URL: base,
      SMTP_HOST: '', CREATE_PASSWORD: '', REGISTRATION: '', MAX_EVENTS: '3', SEARCH_PER_DAY: '2', OEMBED_URL: `http://127.0.0.1:${youtube.address().port}/oembed`,
      YOUTUBE_API_KEY: 'testschluessel', YT_API_URL: `http://127.0.0.1:${youtube.address().port}/api` },
  });
  server.stdout.on('data', d => { log += d; });
  server.stderr.on('data', d => { log += d; });
  for (let i = 0; i < 100; i++) {
    if (log.includes('läuft auf Port')) return;
    await sleep(50);
  }
  throw new Error('Server startet nicht:\n' + log);
}
async function stopServer() {
  const done = new Promise(r => server.once('exit', r));
  server.kill('SIGTERM');
  await done;
}

// Ein „Browser“ merkt sich sein Cookie
function browser() {
  let cookie = '';
  const ip = newIp();
  return async function req(url, data) {
    const r = await fetch(base + url, {
      method: data ? 'POST' : 'GET',
      headers: { 'X-Real-IP': ip, Cookie: cookie, ...(data && { 'Content-Type': 'application/json' }) },
      body: data && JSON.stringify(data),
    });
    const set = r.headers.get('set-cookie');
    if (set) { cookie = set.split(';')[0]; req.setCookie = set; }
    const type = r.headers.get('content-type') || '';
    return { status: r.status, body: type.includes('json') ? await r.json() : await r.text() };
  };
}
async function mailCode(kind, to) {
  for (let i = 0; i < 100; i++) {
    const mails = log.split('--- Mail an ').filter(m => m.startsWith(to + ':'));
    const m = mails.at(-1)?.match(new RegExp(`#${kind}=([\\w-]+)`));
    if (m) return m[1];
    await sleep(20);
  }
  throw new Error('Keine Mail an ' + to);
}
async function account(email) {
  const b = browser();
  assert.equal((await b('/api/account/register', { email, password: PW, terms: true })).status, 200);
  const token = await mailCode('bestaetigen', email);
  assert.equal((await b('/api/account/verify', { token, password: PW })).status, 200);
  return b;
}
async function state(token) { // erster Zustand aus dem Live-Stream
  const r = await fetch(`${base}/api/stream/${token}`);
  let s = '';
  for await (const chunk of r.body) {
    s += Buffer.from(chunk).toString();
    const m = s.match(/^data: (.*)$/m);
    if (m) return JSON.parse(m[1]); // beendet auch den Stream
  }
}

before(async () => {
  youtube = http.createServer((req, res) => {
    const answer = req.url.startsWith('/api/') ? { items: [] } : { title: 'Testlied', author_name: 'Testkanal' };
    setTimeout(() => res.end(JSON.stringify(answer)), delay);
  });
  await new Promise(r => youtube.listen(0, '127.0.0.1', r));
  // Ein Event aus der alten Version, ohne Konto
  fs.writeFileSync(path.join(dir, 'events.json'), JSON.stringify([{ id: 'altesEvent', adminToken: 'alt-admin', userToken: 'altgast', created: 1, name: 'Altes Fest',
    target: null, fired: false, finale: null, resume: true, repeat: true, current: null, interrupted: null, queue: [], history: [] }]));
  await startServer();
});
after(async () => {
  await stopServer();
  youtube.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('alte events.json wird übernommen und läuft ohne Anmeldung', async () => {
  assert.ok(fs.existsSync(path.join(dir, 'events', 'altesEvent.json')));
  assert.ok(fs.existsSync(path.join(dir, 'events.json.bak')));
  assert.ok(!fs.existsSync(path.join(dir, 'events.json')));
  const guest = browser();
  assert.equal((await guest('/e/altgast')).status, 200);
  assert.equal((await guest('/api/altgast/add', { url: 'https://youtu.be/aaaaaaaaaaa' })).status, 200);
  assert.equal((await state('altgast')).current.item.title, 'Testlied');
});

test('Anlegen geht nur angemeldet', async () => {
  const r = await browser()('/api/events', { name: 'Fest' });
  assert.equal(r.status, 401);
});

test('Registrieren, Bestätigen, Anmelden, Abmelden', async () => {
  const b = browser();
  await b('/api/account/register', { email: 'Anna@Example.org', password: PW, terms: true });
  const token = await mailCode('bestaetigen', 'anna@example.org');
  assert.equal((await b('/api/account/login', { email: 'anna@example.org', password: PW })).status, 403, 'vor der Bestätigung');
  assert.equal((await b('/api/account/verify', { token, password: 'falsches-passwort' })).status, 403);
  assert.equal((await b('/api/account/verify', { token, password: PW })).status, 200);
  assert.match(b.setCookie, /HttpOnly; SameSite=Lax/);
  assert.equal((await b('/api/account/me')).body.user.email, 'anna@example.org');
  assert.equal((await b('/api/account/verify', { token, password: PW })).status, 400, 'Link nur einmal');
  await b('/api/account/logout', {});
  assert.equal((await b('/api/account/me')).body.user, null);
  assert.equal((await b('/api/account/login', { email: 'anna@example.org', password: PW })).status, 200);
  await sleep(500); // Speichern ist verzögert
  const stored = fs.readFileSync(path.join(dir, 'users.json'), 'utf8');
  assert.ok(!stored.includes(PW));
});

test('Antworten verraten keine registrierten Adressen', async () => {
  await account('bea@example.org');
  const b = browser();
  const a = await b('/api/account/register', { email: 'bea@example.org', password: PW, terms: true });
  const n = await b('/api/account/register', { email: 'neu@example.org', password: PW, terms: true });
  assert.equal((await b('/api/account/register', { email: 'ohne@example.org', password: PW })).status, 400, 'ohne Zustimmung');
  assert.deepEqual(a, n);
  assert.deepEqual(await b('/api/account/forgot', { email: 'bea@example.org' }), await b('/api/account/forgot', { email: 'niemand@example.org' }));
});

test('Konten sehen nur die eigenen Events; Links gehen ohne Cookie', async () => {
  const a = await account('carl@example.org'), b = await account('dora@example.org');
  const ev = (await a('/api/events', { name: 'Carls Fest', target: null })).body;
  assert.equal((await a('/api/account/events')).body.items.length, 1);
  assert.equal((await b('/api/account/events')).body.items.length, 0);
  assert.equal((await b(`/api/${ev.adminToken}/claim`, {})).status, 409);
  const admin = await state(ev.adminToken), guest = await state(ev.userToken);
  assert.equal(admin.owned, true);
  assert.equal(guest.owned, undefined);
  assert.equal(guest.target, null);
  assert.ok(!JSON.stringify(guest).includes(ev.adminToken));
  assert.equal((await browser()('/admin/' + ev.adminToken)).status, 200);
  // Countdown später ein- und ausschalten
  const anon = browser();
  assert.equal((await anon(`/api/${ev.adminToken}/settings`, { target: Date.now() + 60000 })).status, 200);
  assert.ok((await state(ev.userToken)).target);
  assert.equal((await anon(`/api/${ev.adminToken}/settings`, { target: null })).status, 200);
  assert.equal((await state(ev.userToken)).target, null);
});

test('altes Event übernehmen und Grenze je Konto', async () => {
  const a = await account('emil@example.org');
  assert.equal((await browser()('/api/alt-admin/claim', {})).status, 401);
  assert.equal((await a('/api/altgast/claim', {})).status, 403, 'Gäste dürfen nicht übernehmen');
  assert.equal((await a('/api/alt-admin/claim', {})).status, 200);
  assert.equal((await a('/api/events', { name: 'Zwei' })).status, 200);
  assert.equal((await a('/api/events', { name: 'Drei' })).status, 200);
  assert.equal((await a('/api/events', { name: 'Vier' })).status, 400);
});

test('Passwort zurücksetzen meldet alle Sitzungen ab', async () => {
  const b = await account('fritz@example.org');
  await browser()('/api/account/forgot', { email: 'fritz@example.org' });
  const token = await mailCode('neu', 'fritz@example.org');
  assert.equal((await browser()('/api/account/reset', { token, password: 'ein-neues-passwort' })).status, 200);
  assert.equal((await b('/api/account/me')).body.user, null);
  assert.equal((await b('/api/account/login', { email: 'fritz@example.org', password: PW })).status, 403);
  assert.equal((await b('/api/account/login', { email: 'fritz@example.org', password: 'ein-neues-passwort' })).status, 200);
});

test('Anmeldung wird nach vielen Fehlversuchen gesperrt', async () => {
  const b = browser();
  let r;
  for (let i = 0; i < 9; i++) r = await b('/api/account/login', { email: 'x@example.org', password: 'falsch-falsch' });
  assert.equal(r.status, 429);
});

test('Sitzungen und Events überstehen einen Neustart; Löschen bleibt gelöscht', async () => {
  const b = await account('gina@example.org');
  const keep = (await b('/api/events', { name: 'Bleibt' })).body;
  const gone = (await b('/api/events', { name: 'Weg' })).body;
  await b(`/api/${gone.userToken}/add`, { url: 'https://youtu.be/bbbbbbbbbbb' });
  await b(`/api/${gone.adminToken}/delete`, {});
  await stopServer();
  await startServer();
  assert.deepEqual((await b('/api/account/events')).body.items.map(e => e.name), ['Bleibt']);
  assert.equal((await b('/e/' + keep.userToken)).status, 200);
  assert.equal((await b('/e/' + gone.userToken)).status, 404);
});

test('Konto löschen entfernt auch die Events', async () => {
  const b = await account('hugo@example.org');
  const ev = (await b('/api/events', { name: 'Hugos Fest' })).body;
  assert.equal((await b('/api/account/delete', { password: 'falsch-falsch' })).status, 403);
  assert.equal((await b('/api/account/delete', { password: PW })).status, 200);
  assert.equal((await b('/e/' + ev.userToken)).status, 404);
  assert.equal((await b('/api/account/login', { email: 'hugo@example.org', password: PW })).status, 403);
});

test('Seiten und Dateien', async () => {
  const b = browser();
  for (const p of ['/', '/anmelden', '/konto', '/anmelden.js', '/konto.js', '/gemeinsam.js']) assert.equal((await b(p)).status, 200, p);
  for (const p of ['/konto.html', '/lib/accounts.js', '/users.json']) assert.equal((await b(p)).status, 404, p);
});

test('Löschen während einer laufenden Anfrage bringt das Event nicht zurück', async () => {
  const b = await account('ida@example.org');
  const ev = (await b('/api/events', { name: 'Kurz' })).body;
  await sleep(500);
  const file = () => fs.readdirSync(path.join(dir, 'events')).some(f => fs.readFileSync(path.join(dir, 'events', f), 'utf8').includes(ev.adminToken));
  assert.ok(file());
  delay = 400;
  const adding = browser()(`/api/${ev.userToken}/add`, { url: 'https://youtu.be/ccccccccccc' });
  await sleep(100);
  await b(`/api/${ev.adminToken}/delete`, {});
  assert.equal((await adding).status, 404);
  delay = 0;
  await sleep(500);
  assert.ok(!file());
});

test('gleichzeitige Anmeldeversuche umgehen die Sperre nicht', async () => {
  await account('jan@example.org');
  const b = browser();
  const all = await Promise.all(Array.from({ length: 30 }, () => b('/api/account/login', { email: 'jan@example.org', password: 'falsch-falsch' })));
  assert.equal(all.filter(r => r.status === 403).length, 8);
  assert.equal(all.filter(r => r.status === 429).length, 22);
  assert.equal((await browser()('/api/account/login', { email: 'jan@example.org', password: PW })).status, 200);
});

test('Passwort ändern meldet nur die anderen Geräte ab', async () => {
  const b = await account('kim@example.org'), other = browser();
  await other('/api/account/login', { email: 'kim@example.org', password: PW });
  assert.equal((await b('/api/account/password', { old: 'falsch-falsch', password: 'ganz-neues-wort' })).status, 403);
  assert.equal((await b('/api/account/password', { old: PW, password: 'ganz-neues-wort' })).status, 200);
  assert.equal((await b('/api/account/me')).body.user.email, 'kim@example.org');
  assert.equal((await other('/api/account/me')).body.user, null);
  assert.equal((await other('/api/account/login', { email: 'kim@example.org', password: PW })).status, 403);
});

test('Tageslimit für neue Suchen je Konto', async () => {
  const b = await account('lea@example.org');
  const ev = (await b('/api/events', { name: 'Suche' })).body;
  const search = q => b(`/api/${ev.userToken}/search`, { q });
  assert.equal((await search('erstes')).status, 200);
  assert.equal((await search('zweites')).status, 200);
  const third = await search('drittes');
  assert.equal(third.status, 429);
  assert.equal(third.body.fallback, true);
  assert.equal((await search('erstes')).status, 200, 'aus dem Zwischenspeicher');
});

test('Konten von früher stimmen beim nächsten Anlegen zu', async () => {
  const b = await account('mia@example.org');
  await stopServer();
  const file = path.join(dir, 'users.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete data.users.find(u => u.email === 'mia@example.org').accepted;
  fs.writeFileSync(file, JSON.stringify(data));
  await startServer();
  assert.equal((await b('/api/account/me')).body.user.accepted, false);
  assert.equal((await b('/api/events', { name: 'Ohne' })).status, 400);
  assert.equal((await b('/api/events', { name: 'Mit', terms: true })).status, 200);
  assert.equal((await b('/api/account/me')).body.user.accepted, true);
});
