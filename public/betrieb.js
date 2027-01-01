'use strict';
// Betreiber-Seite. Alle fremden Texte nur über textContent.
const $ = id => document.getElementById(id);
const el = (tag, textContent, props) => Object.assign(document.createElement(tag), { textContent }, props);
const day = t => t ? new Date(t).toLocaleDateString('de-AT', { day: 'numeric', month: 'long', year: 'numeric' }) : '–';
function fail(x) {
  if (x.status === 401) { location.href = '/anmelden'; return; }
  $('msg').textContent = x.message; $('msg').hidden = false;
}

function buttons(kind, id, blocked, what) {
  const row = el('div', '', { className: 'row' });
  const act = (label, action, data, question, className) => {
    const btn = el('button', label, { className });
    btn.onclick = async () => {
      if (!confirm(question)) return;
      btn.disabled = true; $('msg').hidden = true;
      try { await call('/api/operator/' + action, { kind, id, ...data }); await load(); }
      catch (x) { btn.disabled = false; fail(x); }
    };
    row.append(btn);
  };
  act(blocked ? 'Entsperren' : 'Sperren', 'block', { blocked: !blocked }, `${what} ${blocked ? 'entsperren' : 'sperren'}?`, 'quiet');
  act('Löschen', 'delete', {}, `${what} endgültig löschen?${kind === 'account' ? ' Alle Events dieses Kontos werden mitgelöscht.' : ''}`, 'danger');
  return row;
}
function item(title, lines, ...rest) {
  const li = el('li', '', { className: 'panel' });
  li.append(el('h3', title), ...lines.filter(Boolean).map(l => el('p', l, { className: 'meta' })), ...rest);
  return li;
}

async function load() {
  const o = await call('/api/operator/overview');
  const u = o.usage;
  $('status').replaceChildren(...[
    o.healthy ? 'Speichern: in Ordnung' : 'Speichern: FEHLGESCHLAGEN. Prüf Platz und Rechte im Datenordner.',
    o.backups.length ? `Letzte Sicherung: ${o.backups.at(-1)} (${o.backups.length} vorhanden)` : 'Noch keine Sicherung',
    `YouTube-Suchen seit 9 Uhr: ${u.today} von ${u.limit}`,
    ...u.accounts.map(a => `${a.email}: ${a.n} von ${u.perAccount} in 24 Stunden`),
    o.broken.length ? `Beiseitegelegte kaputte Dateien: ${o.broken.join(', ')}` : '',
  ].filter(Boolean).map(t => el('li', t)));

  $('ahead').textContent = `Konten (${o.accounts.length})`;
  $('accounts').replaceChildren(...o.accounts.map(a => item(a.email,
    [`Seit ${day(a.created)}, Events: ${a.events}${a.blocked ? ', GESPERRT' : ''}${a.self ? ', das bist du' : ''}`],
    ...(a.self ? [] : [buttons('account', a.id, a.blocked, `Konto ${a.email}`)]))));
  $('ehead').textContent = `Events (${o.events.length})`;
  $('evs').replaceChildren(...o.events.map(e => item(e.name, [
    e.owner || 'Ohne Konto',
    `Angelegt ${day(e.created)}, zuletzt benutzt ${day(e.lastActive)}`,
    `Titel: ${e.titles}, offene Seiten: ${e.viewers}${e.playing ? ', spielt gerade' : ''}`,
    e.blocked ? 'GESPERRT' : e.ownerBlocked ? 'Gesperrt, weil das Konto gesperrt ist' : '',
  ], buttons('event', e.id, e.blocked, `Event „${e.name}“`))));
  $('content').hidden = false;
}
(async () => {
  if (!(await call('/api/account/me')).user) { location.href = '/anmelden'; return; }
  await load();
})().catch(fail);
