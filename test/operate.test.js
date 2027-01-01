'use strict';
// Betrieb: Aufräumen, Sicherung, Sperren, neue Links, Neustart
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn, execFileSync } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cleanup = require('../lib/cleanup');
const backup = require('../lib/backup');

const PW = 'geheimes-passwort', DAY = 86400e3;
const root = path.join(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'musik-betrieb-'));
const restored = fs.mkdtempSync(path.join(os.tmpdir(), 'musik-zurueck-'));
const port = 7100 + Math.floor(Math.random() * 800);
const base = `http://127.0.0.1:${port}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let server, youtube, log = '', ipCounter = 0;

async function startServer(data = dir, env = {}) {
  log = '';
  server = spawn(process.execPath, [path.join(root, 'server.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: data, MAIL_DEV: '1', BASE_URL: base, SMTP_HOST: '',
      REGISTRATION: '', OPERATOR_EMAIL: ' Chef@Example.org ', SEARCH_PER_DAY: '2', STREAMS_PER_IP: '2', REFRESH_DELAY_MS: '300',
      OEMBED_URL: `http://127.0.0.1:${youtube.address().port}/oembed`, YOUTUBE_API_KEY: 'testschluessel', YT_API_URL: `http://127.0.0.1:${youtube.address().port}/api`, ...env },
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
function browser(ip = `10.2.0.${++ipCounter}`) {
  let cookie = {};
  return async function req(url, data) {
    const r = await fetch(base + url, {
      method: data ? 'POST' : 'GET',
      headers: { 'X-Real-IP': ip, Cookie: Object.entries(cookie).map(c => c.join('=')).join('; '), ...(data && { 'Content-Type': 'application/json' }) },
      body: data && JSON.stringify(data),
    });
    const set = r.headers.get('set-cookie');
    if (set) { const [k, v] = set.split(';')[0].split('='); cookie[k] = v; }
    const type = r.headers.get('content-type') || '';
    return { status: r.status, body: type.includes('json') ? await r.json() : await r.text() };
  };
}
async function account(email) {
  const b = browser();
  await b('/api/account/register', { email, password: PW, terms: true });
  let m;
  for (let i = 0; i < 100 && !m; i++) { await sleep(20); m = log.split('--- Mail an ').filter(x => x.startsWith(email + ':')).at(-1)?.match(/#bestaetigen=([\w-]+)/); }
  assert.equal((await b('/api/account/verify', { token: m[1], password: PW })).status, 200);
  return b;
}
// Offener Live-Stream; ended wird wahr, sobald der Server ihn schließt
async function stream(token, ip = '10.9.9.9') {
  const ctl = new AbortController();
  const r = await fetch(`${base}/api/stream/${token}`, { headers: { 'X-Real-IP': ip }, signal: ctl.signal });
  const s = { status: r.status, text: '', ended: false, close: () => ctl.abort() };
  if (r.status === 200) (async () => { try { for await (const c of r.body) s.text += Buffer.from(c).toString(); s.ended = true; } catch {} })();
  await sleep(50);
  return s;
}
const state = async token => { const s = await stream(token, '10.8.0.1'); const j = JSON.parse(s.text.match(/^data: (.*)$/m)[1]); s.close(); return j; };
const newEvent = async (b, name) => (await b('/api/events', { name })).body;
const eventId = async (b, name) => (await b('/api/account/events')).body.items.find(e => e.name === name).id;

before(async () => {
  youtube = http.createServer((req, res) => res.end(JSON.stringify(req.url.startsWith('/api/') ? { items: [] } : { title: 'Testlied', author_name: 'K' })));
  await new Promise(r => youtube.listen(0, '127.0.0.1', r));
  fs.mkdirSync(path.join(dir, 'events'));
  fs.writeFileSync(path.join(dir, 'events', 'kaputt.json'), '{"id":"kaputt",');
  fs.writeFileSync(path.join(dir, 'events', 'halb.json'), '{"id":"halb","name":"x"}');
  await startServer();
});
after(async () => {
  await stopServer();
  youtube.close();
  for (const d of [dir, restored]) fs.rmSync(d, { recursive: true, force: true });
});

test('Aufräumen: warnen nach 23, löschen nach 30 Tagen; Countdown schützt', async () => {
  const t0 = Date.parse('2027-03-01T12:00:00Z');
  const events = new Map(), mails = [], users = { u: { id: 'u', email: 'u@example.org' } };
  const add = (id, extra) => events.set(id, { id, name: id, owner: 'u', lastActive: t0, target: null, ...extra });
  add('alt'); add('zweites'); add('geplant', { target: t0 + 60 * DAY }); add('frisch', { lastActive: t0 + 20 * DAY }); add('herrenlos', { owner: undefined });
  let broken = true;
  const run = cleanup({ events, userOf: id => users[id], baseUrl: 'https://x.example', save() {}, drop: ev => events.delete(ev.id),
    mail: async (to, subject, body) => { if (broken) throw new Error('kein Netz'); mails.push({ to, body }); } });

  broken = false;
  await run(t0 + 22 * DAY);
  assert.equal(mails.length, 0);
  await run(t0 + 23 * DAY);
  assert.equal(mails.length, 1, 'eine Mail je Konto');
  assert.match(mails[0].body, /alt[^\n]*31\. März 2027/);
  assert.match(mails[0].body, /zweites/);
  assert.ok(!/geplant|frisch|herrenlos/.test(mails[0].body));
  assert.match(mails[0].body, /\/konto/);
  await run(t0 + 24 * DAY);
  assert.equal(mails.length, 1, 'nur einmal');
  delete events.get('zweites').warned; events.get('zweites').lastActive = t0 + 25 * DAY; // benutzt
  await run(t0 + 30 * DAY);
  assert.deepEqual([...events.keys()].sort(), ['frisch', 'geplant', 'zweites']);
  // Countdown gerade vorbei: die 30 Tage zählen ab seinem Ende
  broken = true; events.delete('zweites'); events.delete('frisch');
  await run(t0 + 61 * DAY);
  assert.ok(events.has('geplant') && !events.get('geplant').warned);
  // Mail geht nicht hinaus: warten, aber nicht ewig
  await run(t0 + 100 * DAY);
  assert.ok(events.has('geplant'));
  await run(t0 + 106 * DAY);
  assert.ok(!events.has('geplant'));
});

test('Warnung nach langer Pause lässt sieben Tage', async () => {
  const now = Date.parse('2027-06-01T00:00:00Z');
  const events = new Map([['e', { id: 'e', name: 'e', owner: 'u', lastActive: now - 90 * DAY }]]);
  const run = cleanup({ events, userOf: () => ({ email: 'u@example.org' }), baseUrl: 'x', save() {}, drop: ev => events.delete(ev.id), mail: async () => {} });
  await run(now);
  await run(now + 6 * DAY);
  assert.ok(events.has('e'));
  await run(now + 7 * DAY);
  assert.ok(!events.has('e'));
});

test('kaputte Dateien werden beiseitegelegt; Health meldet ok', async () => {
  assert.equal(fs.readdirSync(path.join(dir, 'kaputt')).length, 2);
  assert.deepEqual(await browser()('/api/health'), { status: 200, body: { ok: true } });
});

test('Nur der Betreiber sieht den Betrieb, und ohne Geheimnisse', async () => {
  const chef = await account('chef@example.org'), other = await account('otto@example.org');
  const ev = await newEvent(other, 'Ottos Fest');
  await browser()(`/api/${ev.userToken}/add`, { url: 'https://youtu.be/aaaaaaaaaaa' });
  assert.equal((await browser()('/api/operator/overview')).status, 404);
  assert.equal((await other('/api/operator/overview')).status, 404);
  assert.equal((await other('/api/operator/delete', { kind: 'event', id: await eventId(other, 'Ottos Fest') })).status, 404);
  assert.equal((await chef('/api/account/me')).body.user.operator, true);
  assert.equal((await other('/api/account/me')).body.user.operator, undefined);
  const o = (await chef('/api/operator/overview')).body;
  assert.equal(o.broken.length, 2);
  const text = JSON.stringify(o);
  assert.ok(text.includes('Ottos Fest'));
  for (const secret of [ev.adminToken, ev.userToken, '"pass"', '"guest"', 'Testlied']) assert.ok(!text.includes(secret), secret);
  assert.equal((await chef('/api/operator/block', { kind: 'account', id: o.accounts.find(a => a.self).id, blocked: true })).status, 400);
});

test('Sperren schließt jeden Weg; Entsperren öffnet wieder', async () => {
  const chef = browser();
  await chef('/api/account/login', { email: 'chef@example.org', password: PW });
  const b = await account('sina@example.org');
  const ev = await newEvent(b, 'Sinas Fest'), second = await newEvent(b, 'Zweites');
  const id = await eventId(b, 'Sinas Fest');
  const open = await stream(ev.userToken);
  assert.equal((await chef('/api/operator/block', { kind: 'event', id, blocked: true })).status, 200);
  await sleep(100);
  assert.ok(open.ended && open.text.includes('event: gone'));
  assert.equal((await browser()('/e/' + ev.userToken)).status, 403);
  assert.equal((await browser()('/admin/' + ev.adminToken)).status, 403);
  assert.equal((await stream(ev.userToken)).status, 403);
  for (const [t, a] of [[ev.userToken, 'add'], [ev.adminToken, 'settings'], [ev.adminToken, 'keep'], [ev.adminToken, 'host']]) {
    assert.equal((await browser()(`/api/${t}/${a}`, { url: 'https://youtu.be/bbbbbbbbbbb' })).status, 403, a);
  }
  assert.equal((await b('/api/account/renew', { id, which: 'guest' })).status, 403);
  assert.equal((await b('/api/account/events')).body.items.find(e => e.id === id).blocked, true);
  assert.equal((await browser()('/e/' + second.userToken)).status, 200, 'nur dieses Event');
  await chef('/api/operator/block', { kind: 'event', id, blocked: false });
  assert.equal((await browser()('/e/' + ev.userToken)).status, 200);

  // Konto sperren
  const uid = (await chef('/api/operator/overview')).body.accounts.find(a => a.email === 'sina@example.org').id;
  await chef('/api/operator/block', { kind: 'account', id: uid, blocked: true });
  assert.equal((await browser()('/e/' + second.userToken)).status, 403);
  assert.equal((await b('/api/account/me')).body.user, null);
  assert.match((await b('/api/account/login', { email: 'sina@example.org', password: PW })).body.error, /gesperrt/);
  assert.match((await b('/api/account/login', { email: 'sina@example.org', password: 'falsch-falsch' })).body.error, /stimmen nicht/);
  assert.equal((await browser()(`/api/${ev.adminToken}/delete`, {})).status, 200, 'Löschen geht immer');
  await chef('/api/operator/delete', { kind: 'account', id: uid });
  assert.equal((await browser()('/e/' + second.userToken)).status, 404);
});

test('Neue Links: die alten sind überall tot, die Playlist bleibt', async () => {
  const b = await account('rosa@example.org'), other = await account('paul@example.org');
  const ev = await newEvent(b, 'Rosas Fest');
  const id = await eventId(b, 'Rosas Fest');
  await browser()(`/api/${ev.userToken}/add`, { url: 'https://youtu.be/aaaaaaaaaaa' });
  assert.equal((await other('/api/account/renew', { id, which: 'guest' })).status, 404);
  assert.equal((await browser()('/api/account/renew', { id, which: 'guest' })).status, 401);
  const boss = await stream(ev.adminToken), guest = await stream(ev.userToken);
  const n = (await b('/api/account/renew', { id, which: 'guest' })).body;
  await sleep(300);
  assert.ok(guest.ended && !boss.ended);
  assert.ok(boss.text.includes(n.userToken), 'Admin sieht den neuen Link');
  assert.equal((await browser()('/e/' + ev.userToken)).status, 404);
  assert.equal((await stream(ev.userToken)).status, 404);
  assert.equal((await browser()(`/api/${ev.userToken}/add`, { url: 'https://youtu.be/bbbbbbbbbbb' })).status, 404);
  assert.equal((await state(n.userToken)).current.item.videoId, 'aaaaaaaaaaa');
  const m = (await b('/api/account/renew', { id, which: 'admin' })).body;
  await sleep(100);
  assert.ok(boss.ended);
  assert.equal((await browser()(`/api/${ev.adminToken}/skip`, {})).status, 404);
  assert.equal((await browser()('/admin/' + m.adminToken)).status, 200);
});

test('Verbindungsgrenze trifft Gäste, nie den Admin', async () => {
  const b = await account('vera@example.org');
  const ev = await newEvent(b, 'Voll');
  const open = [await stream(ev.userToken), await stream(ev.userToken)];
  assert.equal((await stream(ev.userToken)).status, 429);
  open.push(await stream(ev.adminToken));
  assert.equal(open.at(-1).status, 200);
  open.push(await stream(ev.userToken, '10.9.9.8'));
  assert.equal(open.at(-1).status, 200);
  open.forEach(s => s.close());
});

test('Wünsche: Abstand je Gast, lose Grenze je IP', async () => {
  const b = await account('willi@example.org');
  const ev = await newEvent(b, 'Takt');
  const one = browser('10.3.0.1'), two = browser('10.3.0.1');
  await one('/e/' + ev.userToken); await two('/e/' + ev.userToken);
  const add = (g, c) => g(`/api/${ev.userToken}/add`, { url: 'https://youtu.be/' + c.repeat(11), device: 'neu-' + c });
  assert.equal((await add(one, 'a')).status, 200);
  assert.equal((await add(one, 'b')).status, 429, 'ein neues device hilft nicht');
  assert.equal((await add(two, 'c')).status, 200, 'anderer Gast im selben WLAN');
});

test('Suchzähler übersteht den Neustart; Nutzung und Ansehen', async () => {
  const b = await account('susi@example.org');
  const ev = await newEvent(b, 'Suche');
  const search = (q, ip) => browser(ip)(`/api/${ev.userToken}/search`, { q });
  assert.equal((await search('eins')).status, 200);
  assert.equal((await search('zwei')).status, 200);
  await sleep(500);
  const file = path.join(dir, 'events', (await eventId(b, 'Suche')) + '.json');
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const before = read().lastActive;
  await stopServer();
  await startServer();
  assert.equal((await search('drei')).status, 429);
  await state(ev.adminToken);
  await browser()('/e/' + ev.userToken);
  await sleep(500);
  assert.equal(read().lastActive, before, 'Neustart und Ansehen zählen nicht');
  await browser()(`/api/${ev.adminToken}/keep`, {});
  await sleep(500);
  assert.ok(read().lastActive > before);
});

test('Sicherung zurückspielen: anmelden und Event öffnen', async () => {
  const b = await account('lena@example.org');
  const ev = await newEvent(b, 'Gerettet');
  await sleep(500);
  for (const f of backup.list(dir)) fs.rmSync(path.join(dir, 'backups', f));
  fs.writeFileSync(path.join(dir, 'backups', 'sicherung-2000-01-01.json.gz'), 'alt');
  const file = await backup.run(dir);
  assert.deepEqual(backup.list(dir), [path.basename(file)], 'Altes ist weg');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  const raw = require('zlib').gunzipSync(fs.readFileSync(file)).toString();
  assert.ok(!raw.includes('sessions') && !raw.includes('tokens'));

  assert.throws(() => backup.restore(file, dir), /nicht leer/);
  execFileSync(process.execPath, [path.join(root, 'scripts', 'wiederherstellen.js'), file, restored]);
  await stopServer();
  await startServer(restored);
  const fresh = browser();
  assert.equal((await fresh('/api/account/login', { email: 'lena@example.org', password: PW })).status, 200);
  assert.deepEqual((await fresh('/api/account/events')).body.items.map(e => e.name), ['Gerettet']);
  assert.equal((await fresh('/e/' + ev.userToken)).status, 200);
  await stopServer();
  await startServer();
});

test('Zurückgeholtes wird nicht gleich wieder weggeräumt', async () => {
  const from = fs.mkdtempSync(path.join(os.tmpdir(), 'musik-alt-')), to = fs.mkdtempSync(path.join(os.tmpdir(), 'musik-neu-'));
  fs.mkdirSync(path.join(from, 'events'));
  fs.writeFileSync(path.join(from, 'events', 'oma.json'), JSON.stringify({ id: 'oma', adminToken: 'oma-admin', userToken: 'oma', created: 1, name: 'Oma',
    lastActive: Date.now() - 40 * DAY, warned: Date.now() - 10 * DAY, target: null, finale: null, current: null, queue: [], history: [] }));
  backup.restore(await backup.run(from), to);
  await stopServer();
  await startServer(to);
  await sleep(900); // der tägliche Lauf kommt nach 300 ms
  assert.equal((await browser()('/e/oma')).status, 200);
  await stopServer();
  await startServer();
  for (const d of [from, to]) fs.rmSync(d, { recursive: true, force: true });
});

test('eine kaputte Kontendatei verhindert den Start weiterhin', async () => {
  const bad = fs.mkdtempSync(path.join(os.tmpdir(), 'musik-bad-'));
  fs.writeFileSync(path.join(bad, 'users.json'), '{');
  await assert.rejects(startServerOn(bad));
  fs.rmSync(bad, { recursive: true, force: true });
});
function startServerOn(data) {
  return new Promise((ok, fail) => {
    const p = spawn(process.execPath, [path.join(root, 'server.js')], { env: { ...process.env, PORT: String(port + 1), HOST: '127.0.0.1', DATA_DIR: data } });
    p.on('exit', code => code ? fail(new Error('Abbruch')) : ok());
    setTimeout(() => { p.kill(); ok(); }, 3000).unref();
  });
}
