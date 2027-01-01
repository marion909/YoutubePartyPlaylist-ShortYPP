'use strict';
const $ = id => document.getElementById(id);
const token = location.pathname.split('/').pop();
const isAdmin = location.pathname.startsWith('/admin/');
const pad = n => String(n).padStart(2, '0');
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};
// Pro Tab eine eigene Kennung, damit immer nur ein Gerät die Musik steuert
const device = Array.from(crypto.getRandomValues(new Uint8Array(12)), b => pad(b.toString(16))).join('');

// iPad/iPhone: Safari erlaubt Ton nur in einem angetippten Player und keine Lautstärke per Skript.
// Deshalb pausiert dort die Musik beim Mitzählen, statt leiser zu werden.
const SINGLE = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

let S = null;        // Zustand vom Server
let offset = 0;      // Serverzeit minus Gerätezeit
let best = -Infinity;
let active = false;  // spielt dieses Gerät Musik?
const now = () => Date.now() + offset;
// Vor der Zustimmung wird nichts von YouTube geladen
let ytOk = store.get('youtube') === 'ok';
document.body.classList.toggle('noyt', !ytOk);
document.body.classList.toggle('boss', isAdmin);

async function api(action, data = {}) {
  let r;
  try {
    r = await fetch(`/api/${token}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device, ...data }) });
  } catch { throw new Error('Keine Verbindung zum Server. Prüf dein Internet und versuch es noch einmal.'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || 'Das hat nicht geklappt. Versuch es noch einmal.'), { fallback: !!j.fallback });
  return j;
}
const quiet = (a, d) => api(a, d).catch(() => {});

/* ---------- Live-Verbindung ---------- */
let es, leaving = false;
// Wer beim Sperren oder Link-Erneuern nicht verbunden war, erfährt es erst hier
async function reconnect() {
  if (leaving) return;
  const r = await fetch(location.pathname, { cache: 'no-store' }).catch(() => null);
  if (r && (r.status === 403 || r.status === 404)) location.reload(); // Seite „gesperrt“ oder „gibt es nicht“
  else connect();
}
function connect() {
  es = new EventSource('/api/stream/' + token);
  es.onopen = () => { $('offline').hidden = true; best = -Infinity; };
  es.onmessage = m => {
    const s = JSON.parse(m.data);
    const o = s.now - Date.now(); // größter Wert = geringste Laufzeit
    if (o > best) { best = o; offset = o; }
    S = s;
    render();
    sync();
  };
  es.addEventListener('gone', () => { es.close(); if (!leaving) location.reload(); });
  es.onerror = () => {
    $('offline').hidden = false;
    if (es.readyState === 2) setTimeout(reconnect, 3000);
  };
}

/* ---------- Anzeige ---------- */
const look = Look.hero($('clock'));
const celebrate = Look.overlay($('burst'));
const thumb = v => `https://i.ytimg.com/vi/${v}/mqdefault.jpg`;
function picture(img, videoId) {
  img.dataset.v = videoId;
  if (ytOk) img.src = thumb(videoId);
}
function allow() {
  if (ytOk) return;
  ytOk = true; store.set('youtube', 'ok');
  document.body.classList.remove('noyt');
  for (const img of document.querySelectorAll('img[data-v]')) img.src = thumb(img.dataset.v);
  $('consent').hidden = true; $('revoke').hidden = false;
}
$('allow').onclick = allow;
$('revoke').hidden = !ytOk;
$('revoke').onclick = () => { try { localStorage.removeItem('youtube'); } catch {} location.reload(); };
let queueKey = '', formKey = '';
function render() {
  document.title = S.name;
  look.night(S.silvester);
  look.playing(!!(S.current && S.current.playing && !S.current.paused));
  $('name').textContent = S.name;
  const c = S.current;
  $('consent').hidden = ytOk;
  $('cover').hidden = !c || active || !!c.hold;
  if (c && !c.hold && $('cover').dataset.v !== c.item.videoId) picture($('cover'), c.item.videoId);
  $('nowState').textContent = !c ? '' : c.hold ? 'Gleich geht’s los' : c.paused ? 'Pausiert' : c.kind === 'finale' ? 'Der Countdown-Song' : S.online ? 'Läuft gerade' : 'Startet, sobald ein Gerät abspielt';
  $('nowTitle').textContent = !c ? 'Noch keine Musik' : c.hold ? 'Der Countdown-Song' : c.item.title;
  $('nowMeta').textContent = !c ? 'Füg den ersten Titel hinzu.' : c.hold ? '' : c.item.by ? 'Von ' + c.item.by : c.item.channel || '';

  $('listen').textContent = active ? (isAdmin ? 'Hier beenden' : 'Nicht mehr mithören') : isAdmin ? 'Hier abspielen' : 'Hier mithören';
  $('listen').className = 'ic ' + (active ? 'ic-stop quiet' : isAdmin ? 'ic-play' : 'ic-ear quiet');
  document.body.classList.toggle('here', active);
  $('hint').textContent = !isAdmin ? (active ? '' : 'Zum Mithören, wenn du nicht dabei bist.')
    : active ? 'Lass diese Seite offen. Hier läuft die Musik.'
    : S.online ? 'Die Musik läuft auf einem anderen Gerät. Von hier aus kannst du sie steuern.'
    : 'Noch spielt kein Gerät. Öffne diese Seite dort, wo die Boxen hängen, und tipp auf den Knopf.';

  $('hint').classList.toggle('tap', needTap);
  if (needTap) $('hint').textContent = 'Tipp einmal direkt auf das Video, damit die Musik startet.';

  if (isAdmin) {
    $('admin').hidden = false;
    $('skip').hidden = $('pause').hidden = !c || !!c.hold;
    if (c) { $('pause').textContent = c.paused ? 'Weiter' : 'Pause'; $('pause').className = 'quiet ic ' + (c.paused ? 'ic-play' : 'ic-pause'); }
    $('silvester').checked = S.silvester;
    loadPlays();
    $('full').hidden = false;
    const f = $('setform').elements;
    $('claim').hidden = !(loggedIn && S.owned === false);
    $('finaletitle').textContent = S.finale ? S.finale.title : 'Noch kein Song festgelegt.';
    $('locked').checked = S.locked;
    $('unban').hidden = !S.bans;
    $('unban').textContent = `Alle Sperren aufheben (${S.bans})`;
    const key = JSON.stringify([S.name, S.target, S.finale?.videoId, S.finale?.start, S.resume, S.repeat, S.count, S.voice, S.limit, S.approval]);
    if (key !== formKey) { // Eingaben nur überschreiben, wenn sich die Einstellungen geändert haben
      formKey = key;
      f.name.value = S.name;
      f.timed.checked = !!S.target;
      $('timerfields').hidden = !S.target;
      f.target.value = S.target ? local(S.target) : '';
      f.finale.value = S.finale ? `https://www.youtube.com/watch?v=${S.finale.videoId}${S.finale.start ? '&t=' + S.finale.start : ''}` : '';
      f.resume.checked = S.resume; f.repeat.checked = S.repeat; f.count.checked = S.count; f.voice.value = S.voice;
      f.approval.checked = S.approval; f.limit.value = S.limit;
    }
    const link = location.origin + '/e/' + S.userToken;
    if ($('userlink').value !== link) {
      $('userlink').value = link;
      const q = qrcode(0, 'M'); q.addData(link); q.make();
      $('qr').innerHTML = q.createSvgTag({ scalable: true, margin: 0 });
    }
  }
  // Gesperrt oder geschlossen: Gäste sehen gleich, warum nichts geht
  const blocked = !isAdmin && (S.me.banned ? 'Du kannst für dieses Event keine Titel mehr hinzufügen.' : S.locked ? 'Die Playlist ist gerade geschlossen. Abstimmen kannst du weiterhin.' : '');
  addState(blocked);
  $('url').placeholder = blocked ? 'Gerade keine Wünsche' : 'Lied oder YouTube-Link';
  $('closed').textContent = blocked || ''; $('closed').hidden = !blocked;
  if (blocked) $('found').hidden = true;
  const k = JSON.stringify([S.queue, S.me, S.pending]);
  if (k !== queueKey) {
    queueKey = k;
    renderQueue();
    markFound();
  }
  tick();
}

/* ---------- Playlist ---------- */
const rows = new Map(); // id -> Zeile; Zeilen bleiben bestehen, damit Tippen und offene Menüs nicht verloren gehen
function wishRow() {
  const el = (tag, cls, txt) => Object.assign(document.createElement(tag), { className: cls || '', textContent: txt || '' });
  const li = el('li'), img = el('img'), d = el('div'), acts = el('div', 'acts'), menu = el('div', 'menu'), b = {};
  img.alt = ''; img.loading = 'lazy';
  b.t = el('p', 't'); b.meta = el('p', 'meta'); d.append(b.t, b.meta);
  const button = (name, label, box, run) => {
    const x = el('button', 'quiet ' + name, label); x.type = 'button';
    x.onclick = () => run(li.item);
    box.append(b[name] = x);
  };
  const call = (action, data) => api(action, data).catch(e => say(e.message, true));
  const pinned = () => S.queue.filter(i => i.pin);
  button('vote', '', acts, i => call('vote', { id: i.id, on: !S.me.voted.includes(i.id) }));
  button('more', '⋯', acts, () => b.more.setAttribute('aria-expanded', String(li.classList.toggle('open'))));
  b.count = el('span', 'count'); acts.prepend(b.count);
  button('ok', 'Freigeben', menu, i => call('approve', { id: i.id }));
  button('no', 'Ablehnen', menu, i => call('reject', { id: i.id }));
  button('next', 'Als Nächstes', menu, i => call('pin', { id: i.id, first: true }));
  button('fix', 'Festsetzen', menu, i => call('pin', { id: i.id }));
  button('up', 'Hoch', menu, i => { const p = pinned(), at = p.findIndex(x => x.id === i.id); if (at > 0) call('pin', { id: i.id, before: p[at - 1].id }); });
  button('down', 'Runter', menu, i => { const p = pinned(), at = p.findIndex(x => x.id === i.id); if (at >= 0 && at < p.length - 1) call('pin', { id: i.id, before: p[at + 2]?.id }); });
  button('free', 'Lösen', menu, i => call('unpin', { id: i.id }));
  button('del', 'Löschen', menu, i => call('remove', { id: i.id }));
  button('back', 'Zurückziehen', menu, i => call('withdraw', { id: i.id }));
  button('ban', 'Gast sperren', menu, i => { if (confirm('Diesen Gast sperren? Seine offenen Wünsche und Stimmen werden entfernt.')) call('ban', { id: i.id }); });
  b.more.setAttribute('aria-expanded', 'false');
  li.append(img, d, acts, menu);
  li.img = img; li.parts = b;
  return li;
}
function fill(li, i, waiting) {
  const b = li.parts, mine = S.me.mine.includes(i.id), pinned = S.queue.filter(x => x.pin), at = pinned.findIndex(x => x.id === i.id);
  li.item = i;
  if (li.img.dataset.v !== i.videoId) picture(li.img, i.videoId);
  b.t.textContent = i.title;
  b.meta.textContent = [i.again ? 'Wiederholung' : i.by ? 'Von ' + i.by : i.channel, mine && 'dein Wunsch', i.pin && 'festgesetzt'].filter(Boolean).join(' · ');
  const votable = !waiting && !i.again && !mine && !S.me.banned;
  b.vote.hidden = !votable;
  b.count.hidden = votable || waiting || !i.votes;
  const on = S.me.voted.includes(i.id);
  b.vote.textContent = '▲ ' + i.votes;
  b.vote.setAttribute('aria-pressed', String(on));
  b.vote.setAttribute('aria-label', `${on ? 'Stimme zurücknehmen' : 'Dafür stimmen'}: ${i.title}, ${i.votes} Stimmen`);
  b.count.textContent = '▲ ' + i.votes;
  b.ok.hidden = b.no.hidden = !(isAdmin && waiting);
  b.next.hidden = !isAdmin || waiting || at === 0;
  b.fix.hidden = !isAdmin || waiting || i.pin;
  b.up.hidden = !isAdmin || waiting || at < 1;
  b.down.hidden = !isAdmin || waiting || at < 0 || at === pinned.length - 1;
  b.free.hidden = !isAdmin || waiting || !i.pin;
  b.del.hidden = !isAdmin || waiting;
  b.back.hidden = !mine || i.again;
  b.ban.hidden = !isAdmin || !i.guest || mine;
  b.more.hidden = !isAdmin || waiting;
  b.more.setAttribute('aria-label', 'Aktionen für ' + i.title);
  // Wartende Wünsche und der eigene Wunsch zeigen ihre Knöpfe direkt
  li.classList.toggle('show', waiting || (!isAdmin && mine));
}
function arrange(list, items, waiting, empty) {
  const focused = document.activeElement;
  const want = items.map(i => {
    let li = rows.get(i.id);
    if (!li) rows.set(i.id, li = wishRow());
    fill(li, i, waiting);
    return li;
  });
  if (!want.length && empty) want.push(Object.assign(document.createElement('li'), { className: 'empty', textContent: empty }));
  want.forEach((li, n) => { if (list.children[n] !== li) list.insertBefore(li, list.children[n] || null); });
  while (list.children.length > want.length) list.lastChild.remove();
  if (focused !== document.activeElement && list.contains(focused)) focused.focus({ preventScroll: true });
}
function renderQueue() {
  const waiting = (isAdmin ? S.pending : S.me.pending) || [];
  $('waiting').hidden = !waiting.length;
  $('whead').textContent = isAdmin ? `Warten auf Freigabe: ${waiting.length}` : 'Wartet auf Freigabe';
  arrange($('pending'), waiting, true);
  $('qhead').textContent = S.queue.length === 1 ? 'Als Nächstes: 1 Titel' : S.queue.length ? `Als Nächstes: ${S.queue.length} Titel` : 'Als Nächstes';
  arrange($('queue'), S.queue, false, 'Die Playlist ist leer. Such oben nach einem Lied oder füg einen YouTube-Link ein.');
  const places = S.queue.map((i, n) => S.me.mine.includes(i.id) && !i.again ? n + 1 + '.' : 0).filter(Boolean);
  $('place').hidden = !places.length;
  $('place').textContent = places.length === 1 ? `Dein Titel ist der ${places[0]}` : `Deine Titel sind auf Platz ${places.join(' ')}`;
  const alive = new Set([...waiting, ...S.queue].map(i => i.id));
  for (const id of rows.keys()) if (!alive.has(id)) rows.delete(id);
}
function row(i) { // Zeile für Suchtreffer und Verlauf
  const li = document.createElement('li'), img = document.createElement('img'), d = document.createElement('div'), t = document.createElement('p');
  img.alt = ''; img.loading = 'lazy'; picture(img, i.videoId);
  t.className = 't'; t.textContent = i.title; d.append(t);
  const m = i.again ? 'Wiederholung' : i.by ? 'Von ' + i.by : i.channel;
  if (m) { const p = document.createElement('p'); p.className = 'meta'; p.textContent = m; d.append(p); }
  li.append(img, d);
  return li;
}
let playsRev = -1;
async function loadPlays() { // nur laden, wenn der Verlauf offen ist und sich etwas getan hat
  if (!$('history').open || playsRev === S.playsRev) return;
  const rev = playsRev = S.playsRev;
  let items;
  try { ({ items } = await api('plays')); } catch { playsRev = -1; return; }
  if (rev !== playsRev) return;
  const total = items.reduce((n, i) => n + i.count, 0);
  $('playsum').textContent = !items.length ? 'Noch nichts gespielt. Hier erscheint jeder Titel, sobald er läuft.'
    : `${items.length === 1 ? '1 Titel' : items.length + ' verschiedene Titel'}, insgesamt ${total}-mal gespielt.`;
  $('plays').replaceChildren(...items.map(i => {
    const day = i.last && new Date(i.last).toDateString() !== new Date().toDateString() ? { weekday: 'short' } : {};
    const when = i.last ? new Date(i.last).toLocaleString('de-AT', { ...day, hour: '2-digit', minute: '2-digit' }) + ' Uhr' : '';
    return row({ videoId: i.videoId, title: i.title + (i.count > 1 ? ` (${i.count}x)` : ''), channel: when && (i.count > 1 ? 'Zuletzt ' : '') + when });
  }));
}
function local(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/* ---------- Countdown ---------- */
let shown = '', finalText = '', sawEnd = 0;
function tick() {
  if (!S) return;
  const box = $('digits');
  const ms = S.target ? S.target - now() : null;
  const running = ms !== null && !S.fired && ms > 0;
  const sec = running ? Math.ceil(ms / 1000) : 0;
  const year = S.silvester ? Look.newYear(S.target) : null;
  $('clock').classList.toggle('plain', !S.target); // ohne Countdown nur ein schlanker Kopf
  const v = running ? Look.digits(sec) : { html: !S.target ? '' : year ? `Prosit Neujahr ${year}!` : 'Es ist so weit!', units: 0 };
  if (v.html !== shown) { shown = v.html; box.innerHTML = v.html; box.className = 'u' + v.units; }
  look.heat(ms);
  const when = S.target ? new Date(S.target).toLocaleString('de-AT', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) + ' Uhr' : '';
  const note = !S.target ? ''
    : (running && year ? `bis ${year}` : when) + (isAdmin && !S.finale ? '. Es ist noch kein Countdown-Song festgelegt.' : '');
  if ($('clocknote').textContent !== note) $('clocknote').textContent = note;
  document.querySelector('.fuse').style.transform = `scaleX(${running && ms < 60000 ? 1 - ms / 60000 : 0})`;
  const fin = $('final');
  if (running) sawEnd = sec <= 10 ? S.target : 0;
  // Zu Silvester bleibt nach der Null kurz der Neujahrsgruß stehen
  const greet = S.silvester && ms !== null && ms <= 0 && ms > -6000 && sawEnd === S.target;
  // Ist der Player zu sehen (auch schon beim Laden), darf nichts darüber liegen: Dann zählt nur der Kopf
  const big = !$('players').hidden ? '' : running && sec <= 10 ? String(sec) : greet ? (year ? `Prosit Neujahr ${year}!` : 'Es ist so weit!') : '';
  if (big !== finalText) {
    finalText = big; fin.hidden = !big; fin.textContent = big;
    fin.className = greet ? 'greet' : sec % 2 ? 'odd' : '';
    if (S.silvester && big) greet ? celebrate(30, 0.22) : celebrate(1.5, 0.45);
  }
  countdownVoice(ms);
}
setInterval(tick, 100);

/* ---------- Laut mitzählen ---------- */
const WORDS = ['Null!', 'Eins', 'Zwei', 'Drei', 'Vier', 'Fünf', 'Sechs', 'Sieben', 'Acht', 'Neun', 'Zehn'];
const LEAD = 150;    // ms Vorlauf, weil Stimmen leicht verzögert einsetzen
let counted = 11, countTarget = null, ducked = null, audio = null, utter = null;
function voice() {
  if (!window.speechSynthesis) return null;
  const de = speechSynthesis.getVoices().filter(v => /^de/i.test(v.lang));
  return de.find(v => v.localService) || de[0] || null; // lokale Stimmen reagieren schneller
}
if (window.speechSynthesis) speechSynthesis.getVoices(); // Laden der Stimmen anstoßen
function unlockVoice() { // muss direkt aus einem Fingertipp heraus passieren
  try {
    audio = audio || new AudioContext();
    audio.resume();
    if (window.speechSynthesis) { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); }
  } catch {}
}
// Aufnahmen: elf Abschnitte zu je 1,5 Sekunden, von Null bis Zehn
const clips = {};
function loadClip(name) {
  if (!audio || !name || name === 'geraet') return Promise.resolve();
  clips[name] = clips[name] || { wait: fetch(`/zaehlen-${name}.mp3`).then(r => { if (!r.ok) throw new Error(); return r.arrayBuffer(); })
    .then(b => new Promise((ok, bad) => audio.decodeAudioData(b, ok, bad))).then(b => { clips[name].buf = b; }).catch(() => { setTimeout(() => { delete clips[name]; }, 30000); }) }; // bei Fehler später erneut, bis dahin Gerätestimme
  return clips[name].wait;
}
function speak(n, wait = 0, name = S.voice) {
  const clip = clips[name] && clips[name].buf;
  if (clip && audio.state === 'running') { // auf die Millisekunde genau zur vollen Sekunde
    const src = audio.createBufferSource();
    src.buffer = clip; src.connect(audio.destination);
    src.start(audio.currentTime + Math.max(0, wait) / 1000, n * 1.5, 1.45);
    return;
  }
  const v = voice();
  if (v) {
    if (speechSynthesis.speaking || speechSynthesis.pending) speechSynthesis.cancel();
    utter = new SpeechSynthesisUtterance(WORDS[n]);
    utter.voice = v; utter.lang = v.lang; utter.volume = 1; utter.rate = 1.15; utter.pitch = n ? 1 : 1.2;
    speechSynthesis.speak(utter);
  } else if (audio) { // keine deutsche Stimme auf dem Gerät: Signaltöne
    const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + LEAD / 1000, len = n ? 0.15 : 0.6;
    o.frequency.value = n ? 660 : 1320;
    g.gain.setValueAtTime(0.7, t); g.gain.exponentialRampToValueAtTime(0.001, t + len);
    o.connect(g).connect(audio.destination); o.start(t); o.stop(t + len);
  }
}
function duck(on) { // Musik leiser, solange gezählt wird
  if (!player || on === (ducked !== null)) return;
  if (SINGLE) {
    const c = S.current;
    if (on) { ducked = loaded || ''; if (c && !c.paused) { lastCmd = Date.now(); player.pauseVideo(); beat(); } }
    else {
      const same = ducked && ducked === loaded; ducked = null;
      if (same && c && !c.paused) { lastCmd = Date.now(); player.playVideo(); }
    }
    return;
  }
  if (on) { ducked = player.getVolume(); player.setVolume(Math.round(ducked * 0.25)); }
  else { player.setVolume(ducked); ducked = null; }
}
function countdownVoice(ms) {
  if (active && S.count) loadClip(S.voice);
  if (audio && audio.state !== 'running' && active && ms !== null && ms > 0 && ms < 15000) audio.resume().catch(() => {});
  if (countTarget !== S.target) { countTarget = S.target; counted = 11; }
  if (!active || !S.count || ms === null || ms > 10000 + LEAD || ms < -700) return duck(false);
  const n = Math.max(0, Math.ceil((ms - LEAD) / 1000));
  // Mit Countdown-Song ruht die Musik schon; leiser wird sie nur ohne ihn
  const c = S.current;
  if (c && (c.hold || c.kind === 'finale')) duck(false);
  if (n < counted && ms > -LEAD) { counted = n; if (!c || (!c.hold && c.kind !== 'finale')) duck(true); speak(n, ms - n * 1000); }
}

/* ---------- YouTube ---------- */
// Genau ein Player, immer sichtbar (Vorgabe von YouTube)
let player = null;
let ready = null;      // Promise, sobald der Player bereit ist
let loaded = null;     // playId, die gerade geladen ist
let prep = null;       // vorbereiteter Countdown-Song: { playId, wasMuted, state: 'loading' | 'ready' }
let lastCmd = 0;       // letzter Befehl von uns; danach kurz keine Pause-Meldungen auswerten
let wasPaused = false;

function loadApi() {
  if (window.YT && YT.Player) return Promise.resolve();
  return new Promise((ok, bad) => {
    window.onYouTubeIframeAPIReady = ok;
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => { s.remove(); bad(new Error('YouTube ist nicht erreichbar. Prüf dein Internet oder deinen Werbeblocker.')); };
    document.head.append(s);
  });
}
function makePlayer() {
  return new Promise(ok => {
    const p = new YT.Player('yt', {
      width: '100%', height: '100%',
      playerVars: { playsinline: 1, rel: 0, origin: location.origin },
      events: { onReady: () => { player = p; ok(); }, onStateChange: e => onState(e.data), onError: () => onError() },
    });
  });
}
async function activate() {
  allow();
  unlockVoice();
  $('listen').disabled = true;
  celebrate.stop(); $('final').hidden = true; finalText = '';
  $('players').hidden = false;
  try {
    if (!ready) ready = loadApi().then(makePlayer);
    await ready;
    if (isAdmin) await api('host', { on: true });
    active = true; loaded = null; claimed = Date.now();
  } catch (e) { ready = player ? ready : null; $('players').hidden = true; say(e.message, true); }
  $('listen').disabled = false;
  render(); sync(); beat();
}
let claimed = 0;
function deactivate(tell) {
  duck(false);
  endPrep();
  active = false; loaded = null;
  player.stopVideo();
  $('players').hidden = true;
  if (tell && isAdmin) quiet('host', { on: false });
  render();
}
const est = c => c.playing && !c.paused && !c.hold ? c.pos + (now() - c.at) / 1000 : c.pos;

/* Countdown-Song vorbereiten. Am Rechner stumm anspielen und anhalten, damit er bei null sofort
   startet. Am iPad lässt sich der Ton nicht verlässlich stummschalten, dort nur vormerken. */
function prepare(c) {
  const video = { videoId: c.item.videoId, startSeconds: c.pos };
  lastCmd = Date.now();
  if (SINGLE) { prep = { playId: c.playId, state: 'ready' }; player.cueVideoById(video); return; }
  prep = { playId: c.playId, wasMuted: player.isMuted(), state: 'loading' };
  player.mute();
  player.loadVideoById(video);
}
function endPrep() {
  if (prep && prep.wasMuted === false) player.unMute();
  prep = null;
}

function sync() {
  if (!active || !S) return;
  // Ein anderes Admin-Gerät hat übernommen
  if (isAdmin && S.hostId && S.hostId !== device && Date.now() - claimed > 1500) return deactivate(false);
  const c = S.current;
  if (!c) {
    endPrep();
    if (loaded) { player.stopVideo(); loaded = null; }
    return;
  }
  if (c.playId !== loaded) {
    loaded = c.playId; lastCmd = Date.now(); wasPaused = c.paused;
    endPrep();
    if (c.hold) return prepare(c);
    player.loadVideoById({ videoId: c.item.videoId, startSeconds: Math.max(0, Math.floor(est(c))) });
    if (c.paused) player.pauseVideo();
    return;
  }
  if (c.hold) return;
  if (prep) { // null erreicht: los
    const loading = prep.state === 'loading';
    endPrep();
    lastCmd = Date.now(); wasPaused = c.paused;
    if (loading) player.seekTo(c.pos, true);
    player.playVideo();
    return;
  }
  if (c.paused !== wasPaused) {
    wasPaused = c.paused; lastCmd = Date.now();
    if (c.paused) player.pauseVideo(); else player.playVideo();
  } else if (!isAdmin && c.playing && !c.paused && player.getPlayerState() === 1 && Math.abs(player.getCurrentTime() - est(c)) > 4) {
    player.seekTo(est(c), true); // Mithörer an das Abspielgerät angleichen
  }
}
function onState(st) {
  if (!active) return;
  const c = S.current;
  if (!c || c.playId !== loaded) return;
  if (c.hold) {
    // Bis null bleibt der Song stehen, auch wenn jemand auf das Video tippt
    if (st === 1) { lastCmd = Date.now(); player.pauseVideo(); player.seekTo(c.pos, true); if (prep) prep.state = 'ready'; }
    return;
  }
  if (!isAdmin) return;
  if (st === 0) quiet('ended', { playId: c.playId });
  if (st === 1) {
    beat();
    if (c.paused && Date.now() - lastCmd > 1500) { wasPaused = false; quiet('pause', { playId: c.playId, paused: false }); }
  }
  if (st === 2) setTimeout(() => { // direkt im Video auf Pause getippt
    const n = S.current;
    if (active && !(SINGLE && ducked !== null) && n && !n.hold && n.playId === c.playId && loaded === n.playId && !n.paused && player.getPlayerState() === 2 && Date.now() - lastCmd > 1500) {
      wasPaused = true; quiet('pause', { playId: n.playId, paused: true });
    }
  }, 700);
}
function onError() {
  if (!active) return;
  const c = S.current;
  if (!c || c.playId !== loaded || !isAdmin) return;
  say(c.hold ? 'Der Countdown-Song lässt sich nicht abspielen. Leg in den Einstellungen einen anderen fest.' : `„${c.item.title}“ lässt sich nicht abspielen und wurde übersprungen.`, true);
  quiet('ended', { playId: c.playId, failed: true });
}
function beat() {
  if (!active || !isAdmin) return;
  const c = S.current;
  const d = {};
  if (c && !c.hold && c.playId === loaded) { d.playId = c.playId; d.pos = player.getCurrentTime() || c.pos; d.playing = player.getPlayerState() === 1; }
  quiet('progress', d);
}
setInterval(beat, 4000);
// Browser hat den automatischen Start blockiert: zum Antippen auffordern
let needTap = false;
setInterval(() => {
  const c = S && S.current;
  const t = !!(active && c && !c.paused && !c.hold && ducked === null && Date.now() - lastCmd > 3000 && [-1, 5].includes(player.getPlayerState()));
  if (t !== needTap) { needTap = t; render(); }
}, 1000);
// Bildschirm anlassen, solange hier Musik läuft oder das Vollbild offen ist
let lock = null, locking = false;
async function awake() {
  const want = (active || document.body.classList.contains('tv')) && document.visibilityState === 'visible';
  if (locking || !navigator.wakeLock) return;
  if (want && (!lock || lock.released)) {
    locking = true;
    try { lock = await navigator.wakeLock.request('screen'); } catch {}
    locking = false;
  } else if (!want && lock && !lock.released) lock.release().catch(() => {});
}
setInterval(awake, 2000);
addEventListener('pagehide', () => {
  if (active && isAdmin) navigator.sendBeacon(`/api/${token}/host`, new Blob([JSON.stringify({ device, on: false })], { type: 'application/json' }));
});

/* ---------- Bedienung ---------- */
let msgTimer;
function say(t, bad) {
  $('addmsg').textContent = t; $('addmsg').className = bad ? 'bad' : '';
  clearTimeout(msgTimer); msgTimer = setTimeout(() => { $('addmsg').textContent = ''; }, 7000);
}
$('by').value = store.get('by') || '';
$('add').onsubmit = async e => {
  e.preventDefault();
  const val = $('url').value.trim();
  if (!val || busy) return;
  store.set('by', $('by').value);
  $('ytlink').hidden = true;
  busy = true; addState();
  try {
    if (isLink(val)) {
      const r = await api('add', { url: val, by: $('by').value });
      $('url').value = ''; label(); say(added(r));
    } else {
      say('Suche läuft …');
      const r = await api('search', { q: val });
      say(r.items.length ? '' : 'Nichts gefunden. Versuch es mit Interpret und Titel.', true);
      $('url').blur(); // Tastatur schließen, damit die Treffer sichtbar sind
      $('results').replaceChildren(...r.items.map(result));
      $('found').hidden = !r.items.length;
      markFound();
    }
  } catch (x) {
    say(x.message, true);
    if (x.fallback) { $('ytlink').href = 'https://www.youtube.com/results?search_query=' + encodeURIComponent(val); $('ytlink').hidden = false; $('found').hidden = true; }
  }
  busy = false; addState();
};
let busy = false, closed = false; // läuft eine Anfrage, und darf man gerade wünschen?
function addState(blocked = closed) {
  closed = !!blocked;
  $('url').disabled = closed;
  $('add').querySelector('button').disabled = closed || busy;
}
const added = r => r.pending ? `„${r.title}“ wartet auf Freigabe.` : `„${r.title}“ hinzugefügt.`;
const isLink = v => /^(https?:\/\/|www\.)\S+$|^\S*(youtube\.com|youtu\.be)\/\S+$/i.test(v.trim());
const label = () => { $('add').querySelector('button').textContent = isLink($('url').value) ? 'Hinzufügen' : 'Suchen'; };
$('url').oninput = label;
$('closefound').onclick = () => { $('found').hidden = true; $('url').value = ''; label(); };
const clock = s => s >= 3600 ? `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
function result(i) {
  const li = row({ ...i, channel: [i.length ? clock(i.length) : '', i.channel].filter(Boolean).join(', ') });
  const b = document.createElement('button');
  b.type = 'button'; b.dataset.v = i.videoId; b.dataset.title = i.title;
  b.onclick = async () => {
    b.disabled = true; b.textContent = 'Moment …';
    store.set('by', $('by').value);
    try { say(added(await api('add', { url: 'https://youtu.be/' + i.videoId, by: $('by').value }))); }
    catch (x) { say(x.message, true); b.textContent = ''; }
    markFound();
  };
  li.append(b);
  return li;
}
function markFound() { // Treffer kennzeichnen, die schon in der Playlist stehen
  for (const b of $('results').querySelectorAll('button')) {
    const inList = S.queue.some(q => q.videoId === b.dataset.v && (!q.again || q.pin)) || (S.current && S.current.item.videoId === b.dataset.v);
    const waits = ((isAdmin ? S.pending : S.me.pending) || []).some(q => q.videoId === b.dataset.v);
    b.disabled = !!inList || (waits && !isAdmin);
    b.className = 'ic ' + (b.disabled ? 'ic-ok' : 'ic-plus');
    b.textContent = inList ? 'In der Playlist' : waits && !isAdmin ? 'Wartet auf Freigabe' : 'Hinzufügen';
    b.setAttribute('aria-label', `${b.dataset.title}: ${b.textContent}`);
  }
}
$('listen').onclick = () => active ? deactivate(true) : activate();
const act = (id, fn) => { $(id).onclick = async () => { try { await fn(); } catch (e) { say(e.message, true); } }; };
act('skip', () => S.current && api('skip', { playId: S.current.playId }));
act('pause', () => S.current && api('pause', { playId: S.current.playId, paused: !S.current.paused }));
const root = document.documentElement;
act('full', async () => {
  document.body.classList.add('tv');
  try { await (root.requestFullscreen || root.webkitRequestFullscreen).call(root); } catch {} // sonst nur große Ansicht
  awake();
});
const leaveFull = () => {
  if (!document.body.classList.contains('tv')) return;
  document.body.classList.remove('tv');
  if (document.fullscreenElement || document.webkitFullscreenElement) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
};
$('unfull').onclick = leaveFull;
for (const e of ['fullscreenchange', 'webkitfullscreenchange']) {
  document.addEventListener(e, () => { if (!document.fullscreenElement && !document.webkitFullscreenElement) leaveFull(); });
}

let loggedIn = false;
if (isAdmin) {
  fetch('/api/account/me').then(r => r.json()).then(j => { loggedIn = !!j.user; if (S) render(); }).catch(() => {});
  act('claim', () => api('claim'));
  const copy = (id, get) => { $(id).onclick = async () => {
    const old = $(id).textContent;
    try { await navigator.clipboard.writeText(get()); $(id).textContent = 'Link kopiert'; setTimeout(() => { $(id).textContent = old; }, 2000); }
    catch { prompt('Link zum Kopieren:', get()); }
  }; };
  copy('copyuser', () => $('userlink').value);
  copy('copyadmin', () => location.href);
  $('history').ontoggle = loadPlays;
  $('silvester').onchange = async e => {
    const on = e.target.checked;
    try { await api('settings', { silvester: on }); } catch (x) { e.target.checked = !on; say(x.message, true); }
  };
  $('locked').onchange = async e => {
    const on = e.target.checked;
    try { await api('settings', { locked: on }); } catch (x) { e.target.checked = !on; say(x.message, true); }
  };
  act('unban', () => api('unbanAll'));
  const f = $('setform'), err = f.querySelector('.error');
  const savebtn = f.querySelector('button.primary');
  async function saveSettings(target) {
    err.hidden = true; savebtn.disabled = true;
    const el = f.elements;
    try {
      const timed = target !== undefined || el.timed.checked; // die Schnellwahl schaltet den Countdown ein
      if (timed && target === undefined && !el.target.value) throw new Error('Wähl eine Uhrzeit für den Countdown.');
      const t = timed ? target ?? new Date(el.target.value).getTime() : null;
      // Unveränderte Zeit nicht neu setzen (das Feld kennt keine Millisekunden)
      const same = timed && S.target && target === undefined && el.target.value === local(S.target);
      const data = { name: el.name.value, repeat: el.repeat.checked, limit: Number(el.limit.value), approval: el.approval.checked };
      // Ausgeblendete Countdown-Felder bleiben, wie sie sind
      if (timed) Object.assign(data, { finale: el.finale.value, resume: el.resume.checked, count: el.count.checked, voice: el.voice.value });
      if (!same) data.target = t;
      await api('settings', data);
      savebtn.textContent = 'Einstellungen gespeichert';
      setTimeout(() => { savebtn.textContent = 'Einstellungen speichern'; }, 2000);
    } catch (e) { err.textContent = e.message; err.hidden = false; }
    savebtn.disabled = false;
  }
  f.onsubmit = e => { e.preventDefault(); saveSettings(); };
  f.elements.timed.onchange = e => {
    $('timerfields').hidden = !e.target.checked;
    if (e.target.checked && !f.elements.target.value) { const d = new Date(now()); d.setHours(24, 0, 0, 0); f.elements.target.value = local(d.getTime()); }
  };
  $('quick').onclick = e => { const m = e.target.dataset.min; if (m) saveSettings(Math.round(now() + m * 60000)); };
  $('counttest').onclick = async () => {
    unlockVoice();
    const name = $('setform').elements.voice.value;
    $('counttest').disabled = true;
    await loadClip(name);
    $('countinfo').textContent = clips[name] && clips[name].buf ? '' : voice() ? 'Stimme: ' + voice().name : 'Dieses Gerät hat keine deutsche Stimme. Es zählt mit Signaltönen.';
    let n = 10;
    setTimeout(function step() { speak(n, 0, name); if (n--) setTimeout(step, 1000); else $('counttest').disabled = false; }, 200);
  };
  act('delete', async () => {
    if (!confirm('Event mit Playlist endgültig löschen? Beide Links funktionieren danach nicht mehr.')) return;
    leaving = true;
    await api('delete').catch(e => { leaving = false; throw e; });
    location.href = '/';
  });
}
connect();
