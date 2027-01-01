'use strict';
// Gäste: Reihenfolge, Stimmen, eigene Wünsche, Moderation
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const queue = require('../lib/queue');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'musik-party-'));
const port = 6100 + Math.floor(Math.random() * 800);
const base = `http://127.0.0.1:${port}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let server, youtube, log = '', ipCounter = 0, delay = 0;

const old = (c, extra) => ({ id: 'i' + c, videoId: c.repeat(11), start: 0, title: 'alt ' + c, channel: '', by: '', fetched: Date.now(), ...extra });
const event = name => ({ id: name, adminToken: name + '-admin', userToken: name, created: 1, name, target: null, fired: false, finale: null,
  resume: true, repeat: true, interrupted: null, history: [], plays: [],
  current: { playId: 'p', kind: 'song', item: old('z'), pos: 0, at: Date.now(), playing: false, paused: false }, queue: [old('o'), old('r', { again: true })] });

// Ein Browser mit eigenem Gast-Cookie
async function guest(token, cookies = true) {
  const ip = `10.1.0.${++ipCounter}`;
  let cookie = '';
  if (cookies) cookie = (await fetch(`${base}/e/${token}`)).headers.get('set-cookie').split(';')[0];
  const g = async (action, data = {}) => {
    const r = await fetch(`${base}/api/${g.token || token}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Real-IP': ip, Cookie: cookie },
      body: JSON.stringify({ device: data.device || ip, ...data }) });
    return { status: r.status, body: await r.json() };
  };
  g.state = async () => {
    const r = await fetch(`${base}/api/stream/${g.token || token}`, { headers: { Cookie: cookie } });
    let s = '';
    for await (const chunk of r.body) {
      s += Buffer.from(chunk).toString();
      const m = s.match(/^data: (.*)$/m);
      if (m) return JSON.parse(m[1]);
    }
  };
  g.add = (c, data) => { g.n = (g.n || 0) + 1; return g('add', { url: 'https://youtu.be/' + c.repeat(11), device: ip + '-' + g.n, ...data }); };
  return g;
}
async function admin(name) {
  const g = await guest(name);
  g.token = name + '-admin';
  return g;
}
const titles = s => s.queue.map(i => i.videoId[0]).join('');
const id = (s, c) => [...s.queue, ...(s.pending || s.me.pending || [])].find(i => i.videoId[0] === c).id;

before(async () => {
  youtube = http.createServer((req, res) => {
    const v = new URL(req.url, 'http://x').searchParams.get('url').slice(-11);
    setTimeout(() => res.end(JSON.stringify({ title: 'Lied ' + v[0], author_name: 'K' })), delay);
  });
  await new Promise(r => youtube.listen(0, '127.0.0.1', r));
  fs.mkdirSync(path.join(dir, 'events'));
  for (const name of ['ordnung', 'limit', 'freigabe', 'sperre', 'weg']) fs.writeFileSync(path.join(dir, 'events', name + '.json'), JSON.stringify(event(name)));
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dir, MAIL_DEV: '1', BASE_URL: base, YOUTUBE_API_KEY: '', SMTP_HOST: '', ADD_GAP_MS: '0',
      OEMBED_URL: `http://127.0.0.1:${youtube.address().port}/oembed` },
  });
  server.stdout.on('data', d => { log += d; });
  server.stderr.on('data', d => { log += d; });
  for (let i = 0; i < 100 && !log.includes('läuft auf Port'); i++) await sleep(50);
});
after(async () => {
  const done = new Promise(r => server.once('exit', r));
  server.kill('SIGTERM');
  await done;
  youtube.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Reihenfolge: festgesetzt, Stimmen, Zeit, Wiederholungen', () => {
  const ev = { pending: [], queue: [{ id: 'alt' }, { id: 'w', again: true }, { id: 'b', added: 2, votes: ['x'] }, { id: 'a', added: 1 }] };
  queue.sortQueue(ev);
  assert.deepEqual(ev.queue.map(i => i.id), ['b', 'alt', 'a', 'w']);
  queue.pin(ev, 'w');
  queue.pin(ev, 'a', 'w');
  assert.deepEqual(ev.queue.map(i => i.id), ['a', 'w', 'b', 'alt']);
  queue.pin(ev, 'alt', 'gibt-es-nicht'); // ans Ende des Blocks
  assert.deepEqual(ev.queue.map(i => i.id), ['a', 'w', 'alt', 'b']);
  queue.unpin(ev, 'a');
  assert.deepEqual(ev.queue.map(i => i.id), ['w', 'alt', 'b', 'a']);
  assert.deepEqual(queue.strip({ id: 'q', guest: 'g', votes: ['g'], pin: true, added: 1, again: true }), { id: 'q' });
});

test('Stimmen sortieren, zählen einmal und nie für den eigenen Wunsch', async () => {
  const a = await guest('ordnung'), b = await guest('ordnung');
  await a.add('a'); await b.add('b');
  let s = await a.state();
  assert.equal(titles(s), 'oabr');
  assert.deepEqual(s.me.mine, [id(s, 'a')]);
  assert.equal((await a('vote', { id: id(s, 'a'), on: true })).status, 400, 'eigener Wunsch');
  assert.equal((await a('vote', { id: id(s, 'r'), on: true })).status, 400, 'Wiederholung');
  await a('vote', { id: id(s, 'b'), on: true });
  await a('vote', { id: id(s, 'b'), on: true });
  s = await a.state();
  assert.equal(titles(s), 'boar');
  assert.equal(s.queue[0].votes, 1);
  assert.deepEqual(s.me.voted, [id(s, 'b')]);
  await a('vote', { id: id(s, 'b'), on: false });
  assert.equal(titles(await a.state()), 'oabr');
});

test('Eigenen Wunsch zurückziehen, fremde und alte nicht', async () => {
  const a = await guest('ordnung'), b = await guest('ordnung'), none = await guest('ordnung', false);
  await a.add('c');
  const s = await a.state();
  assert.equal((await b('withdraw', { id: id(s, 'c') })).status, 403);
  assert.equal((await none('withdraw', { id: id(s, 'o') })).status, 403, 'alter Wunsch ohne Cookie');
  assert.equal((await none('vote', { id: id(s, 'c'), on: true })).status, 400);
  assert.equal((await a('withdraw', { id: id(s, 'c') })).status, 200);
  assert.ok(!titles(await a.state()).includes('c'));
});

test('Limit hält auch bei gleichzeitigen Wünschen; Admin ist ausgenommen', async () => {
  const boss = await admin('limit'), a = await guest('limit'), none = await guest('limit', false);
  await boss('settings', { limit: 2 });
  delay = 200;
  const all = await Promise.all(['a', 'b', 'c', 'd', 'e'].map(c => a.add(c)));
  delay = 0;
  assert.equal(all.filter(r => r.status === 200).length, 2);
  assert.equal((await none.add('f')).status, 400, 'ohne Cookie nicht prüfbar');
  for (const c of ['g', 'h', 'i']) assert.equal((await boss.add(c)).status, 200);
});

test('Freigabe: Wartende sieht nur, wer sie gewünscht hat, und der Admin', async () => {
  const boss = await admin('freigabe'), a = await guest('freigabe'), b = await guest('freigabe');
  await boss('settings', { approval: true });
  assert.equal((await a.add('a')).body.pending, true);
  await a.add('b');
  const own = await a.state(), other = await b.state(), full = await boss.state();
  assert.equal(own.me.pending.length, 2);
  assert.deepEqual(other.me.pending, []);
  assert.ok(!JSON.stringify(other).includes('Lied a'));
  assert.equal(full.pending.length, 2);
  assert.equal((await b('approve', { id: full.pending[0].id })).status, 403);
  await boss('approve', { id: id(full, 'a') });
  await boss('reject', { id: id(full, 'b') });
  const s = await b.state();
  assert.equal(titles(s), 'oar');
  assert.deepEqual((await boss.state()).pending, []);
});

test('geschlossene Playlist und gesperrter Gast; keine Kennung im Stream', async () => {
  const boss = await admin('sperre'), a = await guest('sperre'), b = await guest('sperre');
  await a.add('a'); await b.add('b');
  let s = await boss.state();
  await a('vote', { id: id(s, 'b'), on: true });
  await boss('settings', { locked: true });
  assert.equal((await a.add('c')).status, 403);
  assert.equal((await a('vote', { id: id(s, 'o'), on: true })).status, 200, 'Abstimmen geht weiter');
  await boss('settings', { locked: false });
  assert.equal((await boss('ban', { id: id(s, 'o') })).status, 400, 'alter Titel ohne Gast');
  assert.equal((await boss('ban', { id: id(s, 'a') })).status, 200);
  s = await boss.state();
  assert.equal(titles(s), 'obr'); // beide ohne Stimmen: der ältere zuerst
  assert.equal(s.bans, 1);
  assert.equal(s.queue.find(i => i.videoId[0] === 'b').votes, 0);
  assert.equal((await a.add('d')).status, 403);
  assert.equal((await a('vote', { id: id(s, 'b'), on: true })).status, 403);
  assert.equal((await a.state()).me.banned, true);
  await b('vote', { id: id(s, 'o'), on: true });

  await sleep(500);
  const stored = JSON.parse(fs.readFileSync(path.join(dir, 'events', 'sperre.json'), 'utf8'));
  const hashes = [...stored.banned, ...stored.queue.flatMap(i => [i.guest, ...(i.votes || [])])].filter(Boolean);
  assert.ok(hashes.length >= 2);
  for (const view of [await boss.state(), await b.state()]) for (const h of hashes) assert.ok(!JSON.stringify(view).includes(h), 'Kennung verraten');

  await boss('unbanAll');
  assert.equal((await a.add('e')).status, 200);
});

test('Event direkt nach einer Stimme löschen bringt den Server nicht um', async () => {
  const boss = await admin('weg'), a = await guest('weg'), b = await guest('weg');
  const s = await boss.state();
  await a('vote', { id: id(s, 'o'), on: true });
  await b('vote', { id: id(s, 'o'), on: true });
  await boss('delete');
  await sleep(500);
  assert.equal((await fetch(base + '/')).status, 200);
});

test('festgesetzte Wiederholung lässt sich nicht wegwünschen; „Als Nächstes“ geht nach vorne', async () => {
  const boss = await admin('ordnung'), a = await guest('ordnung');
  let s = await boss.state();
  await boss('pin', { id: id(s, 'r') });
  assert.equal((await a.add('r')).status, 409);
  await boss('pin', { id: id(s, 'o'), first: true });
  assert.equal(titles(await boss.state()).slice(0, 2), 'or');
});
