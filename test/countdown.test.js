'use strict';
// Countdown mit „hold“ und Auffrischen der Titel. Eigener Server mit vorbereiteten Daten.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'musik-count-'));
const port = 5100 + Math.floor(Math.random() * 800);
const base = `http://127.0.0.1:${port}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let server, youtube, log = '';

const video = (c, extra) => ({ videoId: c.repeat(11), start: 0, title: 'alt ' + c, channel: 'alt', ...extra });
const song = (c, extra) => ({ id: 'i' + c, ...video(c, extra), by: '' });
function event(name, extra) {
  return { id: name, adminToken: name + '-admin', userToken: name, created: 1, name, target: null, fired: false, finale: null,
    resume: true, repeat: true, current: null, interrupted: null, queue: [], history: [], plays: [], ...extra };
}
const playing = c => ({ playId: 'p' + c, kind: 'song', item: song(c), pos: 30, at: Date.now(), playing: true, paused: false, logged: true });
const heldState = (c, target) => ({ finale: video('f'), target, current: { playId: 'h' + c, kind: 'finale', item: video('f'), pos: 0, at: Date.now(), playing: false, paused: false, hold: true },
  interrupted: { item: song(c), pos: 42, logged: true } });

async function post(token, action, data = {}) {
  const r = await fetch(`${base}/api/${token}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  return { status: r.status, body: await r.json() };
}
async function state(token) {
  const r = await fetch(`${base}/api/stream/${token}`);
  let s = '';
  for await (const chunk of r.body) {
    s += Buffer.from(chunk).toString();
    const m = s.match(/^data: (.*)$/m);
    if (m) return JSON.parse(m[1]);
  }
}

before(async () => {
  youtube = http.createServer((req, res) => {
    const id = new URL(req.url, 'http://x').searchParams.get('url').slice(-11);
    if (id === 'g'.repeat(11) || id === 'h'.repeat(11)) res.statusCode = 404;
    if (id === 'e'.repeat(11)) res.statusCode = 500;
    res.end(JSON.stringify({ title: 'neu ' + id[0], author_name: 'Kanal' }));
  });
  await new Promise(r => youtube.listen(0, '127.0.0.1', r));
  const now = Date.now();
  const events = [
    event('lauf', { finale: video('f'), current: playing('a') }),
    event('ziel', { finale: video('f'), current: playing('a') }),
    event('weg', { finale: video('f'), current: playing('a') }),
    event('kaputt', { finale: video('f'), current: playing('a') }),
    event('ohne', { finale: video('f'), current: playing('a'), resume: false }),
    event('spaet', heldState('b', now - 10 * 60e3)),  // Neustart, mehr als 5 Minuten zu spät
    event('knapp', heldState('b', now - 60e3)),       // Neustart, noch rechtzeitig
    event('alt', { queue: [song('m'), song('g'), song('e'), song('x', { fetched: now }), song('h', { missing: now - 21 * 3600e3 })], finale: video('g'),
      history: [song('e', { fetched: now - 31 * 86400e3 })],
      plays: [{ videoId: 'g'.repeat(11), title: 'alt g', count: 1, last: now }, { videoId: 'h'.repeat(11), title: 'alt h', count: 1, last: now, missing: now - 21 * 3600e3 }] }),
  ];
  fs.mkdirSync(path.join(dir, 'events'));
  for (const ev of events) fs.writeFileSync(path.join(dir, 'events', ev.id + '.json'), JSON.stringify(ev));
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dir, MAIL_DEV: '1', BASE_URL: base, YOUTUBE_API_KEY: '', SMTP_HOST: '',
      REFRESH_DELAY_MS: '100', OEMBED_URL: `http://127.0.0.1:${youtube.address().port}/oembed` },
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

test('Neustart während hold: zu spät geht die Musik weiter, sonst startet der Song', async () => {
  await sleep(300); // die Ablaufschleife läuft erst 100 ms nach dem Start
  const late = await state('spaet');
  assert.equal(late.fired, true);
  assert.equal(late.current.item.videoId, 'b'.repeat(11));
  assert.equal(late.current.pos, 42);
  const inTime = await state('knapp');
  assert.equal(inTime.fired, true);
  assert.equal(inTime.current.kind, 'finale');
  assert.equal(inTime.current.hold, undefined);
});

test('Titel auffrischen: Verschwundenes erst beim zweiten Mal raus, bei Störungen behalten, nach 30 Tagen neutral', async () => {
  await sleep(2000);
  const s = await state('alt-admin');
  const titles = Object.fromEntries(s.queue.map(i => [i.videoId[0], i.title]));
  assert.deepEqual(titles, { m: 'neu m', g: 'alt g', e: 'alt e', x: 'alt x' }); // h war schon vorgemerkt
  assert.equal(s.finale.title, 'alt g');
  assert.deepEqual((await post('alt-admin', 'plays')).body.items.map(i => i.title), ['alt g']);
  await sleep(500);
  const stored = JSON.parse(fs.readFileSync(path.join(dir, 'events', 'alt.json'), 'utf8'));
  assert.equal(stored.history[0].title, 'YouTube-Video ' + 'e'.repeat(11));
  assert.ok(stored.queue.find(i => i.videoId[0] === 'g').missing);
});

test('hold vor null, Start bei null, Fortsetzung an derselben Stelle', async () => {
  const target = Date.now() + 11500;
  for (const t of ['lauf', 'ziel', 'weg', 'kaputt', 'ohne']) assert.equal((await post(t + '-admin', 'settings', { target })).status, 200);
  assert.equal((await state('lauf')).current.hold, undefined);
  await sleep(1500);

  const held = await state('lauf');
  assert.equal(held.current.hold, true);
  assert.equal(held.current.kind, 'finale');
  assert.equal(held.fired, false);
  const pos = held.interrupted.pos;
  assert.ok(pos >= 30);
  // Überspringen, Pause, Titelende und Positionsmeldungen ändern nichts
  await post('lauf-admin', 'skip', {});
  await post('lauf-admin', 'pause', { paused: true });
  await post('lauf-admin', 'progress', { device: 'd', playId: held.current.playId, pos: 99, playing: true });
  await post('lauf-admin', 'ended', { device: 'd', playId: held.current.playId });
  assert.deepEqual((await state('lauf')).current, held.current);

  await post('ziel-admin', 'settings', { target: Date.now() + 3600e3 });
  await post('weg-admin', 'settings', { finale: '' });
  for (const t of ['ziel', 'weg']) {
    const s = await state(t);
    assert.equal(s.current.item.videoId, 'a'.repeat(11), t);
    assert.equal(s.current.hold, undefined);
    assert.equal(s.interrupted, null);
  }
  const broken = await state('kaputt');
  await post('kaputt-admin', 'ended', { device: 'd', playId: broken.current.playId, failed: true });
  await sleep(500);
  assert.equal((await state('kaputt')).current.item.videoId, 'a'.repeat(11), 'hält nicht noch einmal an');

  await sleep(10500);
  const go = await state('lauf');
  assert.equal(go.fired, true);
  assert.equal(go.current.playId, held.current.playId);
  assert.equal(go.current.hold, undefined);
  assert.equal((await state('kaputt')).current.item.videoId, 'a'.repeat(11));
  assert.equal((await state('ohne')).interrupted, null);

  await post('lauf-admin', 'ended', { device: 'd', playId: go.current.playId });
  const back = await state('lauf');
  assert.equal(back.current.item.videoId, 'a'.repeat(11));
  assert.equal(back.current.pos, pos);
});

test('meldet YouTube fast alles als verschwunden, wird nichts gelöscht', async () => {
  const old = Date.now() - 21 * 3600e3;
  const ev = event('masse', { queue: ['a', 'b', 'c', 'd', 'e', 'f'].map(c => song(c, { missing: old })) });
  await require('../lib/refresh')({ events: new Map([[ev.id, ev]]), fetchVideo: async () => ({ state: 'gone', status: 403 }), changed: () => {} })();
  assert.equal(ev.queue.length, 6);
});
