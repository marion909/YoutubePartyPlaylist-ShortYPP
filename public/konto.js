'use strict';
const $ = id => document.getElementById(id);
const toLogin = () => { location.href = '/anmelden'; };
function fail(x) {
  if (x.status === 401) return toLogin();
  $('msg').textContent = x.message; $('msg').hidden = false;
}
function el(tag, textContent, props) { return Object.assign(document.createElement(tag), { textContent }, props); }

const day = t => new Date(t).toLocaleDateString('de-AT', { day: 'numeric', month: 'long', year: 'numeric' });
const SOON = 10 * 86400e3;

// Neuer Link, falls einer in falsche Hände geraten ist
function renewal(ev) {
  const box = el('details', '', {});
  const row = el('div', '', { className: 'row' });
  for (const [which, label, warning] of [
    ['guest', 'Neuer Gäste-Link', 'Der alte Gäste-Link und gedruckte QR-Codes funktionieren dann nicht mehr. Deine Gäste brauchen den neuen Link.'],
    ['admin', 'Neuer Admin-Link', 'Der alte Admin-Link funktioniert dann nicht mehr. Spielt gerade ein Gerät die Musik ab, hört es auf.'],
  ]) {
    const btn = el('button', label, { className: 'quiet' });
    btn.onclick = async () => {
      if (!confirm(`${warning}\n\nJetzt erneuern?`)) return;
      btn.disabled = true;
      try { await call('/api/account/renew', { id: ev.id, which }); await load(); }
      catch (x) { btn.disabled = false; fail(x); }
    };
    row.append(btn);
  }
  box.append(el('summary', 'Link erneuern'), row);
  return box;
}

function card(ev) {
  const li = el('li', '', { className: 'panel' });
  const when = ev.target ? 'Countdown bis ' + new Date(ev.target).toLocaleString('de-AT', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' Uhr' : 'Ohne Countdown';
  const row = el('div', '', { className: 'row' });
  const copy = el('button', 'Gäste-Link kopieren', { className: 'quiet' });
  const link = location.origin + '/e/' + ev.userToken;
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(link); copy.textContent = 'Link kopiert'; setTimeout(() => { copy.textContent = 'Gäste-Link kopieren'; }, 2000); }
    catch { prompt('Link zum Kopieren:', link); }
  };
  const del = el('button', 'Löschen', { className: 'danger' });
  del.onclick = async () => {
    if (!confirm(`„${ev.name}“ mit Playlist endgültig löschen? Beide Links funktionieren danach nicht mehr.`)) return;
    del.disabled = true;
    try { await call(`/api/${ev.adminToken}/delete`, {}); await load(); }
    catch (x) { del.disabled = false; fail(x); }
  };
  li.append(el('h2', ev.name), el('p', when, { className: 'meta' }));
  if (ev.blocked) {
    row.append(del);
    li.append(el('p', 'Vom Betreiber gesperrt. Beide Links sind derzeit zu.', { className: 'error' }), row);
    return li;
  }
  const soon = ev.warned || ev.expires - Date.now() < SOON;
  li.append(el('p', soon ? `Wird am ${day(ev.expires)} gelöscht, wenn du es nicht behältst.` : `Ohne Nutzung wird es am ${day(ev.expires)} gelöscht.`, { className: soon ? 'error' : 'meta' }));
  row.append(el('a', 'Verwalten', { className: 'button', href: '/admin/' + ev.adminToken }), copy);
  if (soon) {
    const keep = el('button', 'Behalten', { className: 'primary' });
    keep.onclick = async () => {
      keep.disabled = true;
      try { await call(`/api/${ev.adminToken}/keep`, {}); await load(); }
      catch (x) { keep.disabled = false; fail(x); }
    };
    row.append(keep);
  }
  row.append(del);
  li.append(row, renewal(ev));
  return li;
}
async function load() {
  const { items } = await call('/api/account/events');
  $('events').replaceChildren(...items.map(card));
  if (!items.length) $('events').append(el('li', 'Du hast noch kein Event. Leg auf der Startseite eines an.', { className: 'meta' }));
}

for (const [id, action, done] of [['password', 'password', () => { $('password').reset(); $('password').querySelector('button').textContent = 'Passwort geändert'; }], ['remove', 'delete', () => { location.href = '/'; }]]) {
  const form = $(id), err = form.querySelector('.error'), btn = form.querySelector('button');
  form.onsubmit = async e => {
    e.preventDefault();
    if (id === 'remove' && !confirm('Konto und alle Events wirklich löschen?')) return;
    btn.disabled = true; err.hidden = true;
    try { await call('/api/account/' + action, Object.fromEntries(new FormData(form))); done(); }
    catch (x) { err.textContent = x.message; err.hidden = false; }
    btn.disabled = false;
  };
}
$('logout').onclick = () => call('/api/account/logout', {}).then(() => { location.href = '/'; }, fail);

(async () => {
  try {
    const { user } = await call('/api/account/me');
    if (!user) return toLogin();
    $('who').textContent = 'Angemeldet als ' + user.email;
    $('operator').hidden = !user.operator;
    document.querySelector('main').hidden = false;
    await load();
  } catch (x) { document.querySelector('main').hidden = false; fail(x); }
})();
