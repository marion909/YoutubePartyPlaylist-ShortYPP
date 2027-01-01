'use strict';
const form = document.getElementById('create');
const err = form.querySelector('.error');
const pad = n => String(n).padStart(2, '0');
// Vorschlag: nächste Mitternacht, rund um Silvester gleich Neujahr
const d = new Date(); d.setHours(24, 0, 0, 0);
if (d.getMonth() === 11 && d.getDate() > 25) d.setMonth(12, 1);
form.elements.target.value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T00:00:00`;
// Vorschau: Der Kopf der Seite zeigt das Event so, wie es die Gäste sehen
const look = Look.hero(document.getElementById('clock'));
look.playing(true);
let touched = false;
form.elements.silvester.onchange = () => { touched = true; };
function preview() {
  const el = form.elements, timed = el.timed.checked, t = timed ? new Date(el.target.value).getTime() : NaN, year = Look.newYear(t);
  if (!touched) el.silvester.checked = !!year;
  document.getElementById('clock').classList.toggle('plain', !timed);
  document.getElementById('timerfields').hidden = !timed;
  el.target.required = timed;
  look.night(el.silvester.checked);
  const ms = t - Date.now(), box = document.getElementById('digits');
  look.heat(ms > 0 ? ms : null);
  document.getElementById('name').textContent = el.name.value.trim() || el.name.placeholder;
  const v = ms > 0 ? Look.digits(Math.ceil(ms / 1000)) : { html: 'Wähl eine Uhrzeit', units: 0 };
  if (box.dataset.v !== v.html) { box.dataset.v = v.html; box.innerHTML = v.html; box.className = 'u' + v.units; }
  document.getElementById('clocknote').textContent = ms > 0 ? (year ? `bis ${year}` : 'bis ' + new Date(t).toLocaleString('de-AT', { weekday: 'long', hour: '2-digit', minute: '2-digit' }) + ' Uhr') : '';
}
preview(); setInterval(preview, 200);
// Angemeldet: Formular. Sonst: Anmelden oder Konto erstellen.
call('/api/account/me').catch(() => ({})).then(({ user }) => {
  form.hidden = !user;
  document.getElementById('guest').hidden = !!user;
  // Konten von früher haben noch nicht zugestimmt
  const ask = !!user && !user.accepted;
  document.getElementById('fTerms').hidden = !ask;
  form.elements.terms.required = ask;
});
config.then(c => { document.getElementById('signup').hidden = !c.registration; });

// Liste aus älteren Versionen entfernen: Die Startseite verweist auf kein bestehendes Event
try { localStorage.removeItem('events'); } catch {}
form.addEventListener('submit', async ev => {
  ev.preventDefault();
  const btn = form.querySelector('button');
  btn.disabled = true; err.hidden = true;
  try {
    const el = form.elements, timed = el.timed.checked;
    const j = await call('/api/events', { name: el.name.value, target: timed ? new Date(el.target.value).getTime() : null, finale: timed ? el.finale.value : '', silvester: el.silvester.checked, terms: el.terms.checked });
    location.href = '/admin/' + j.adminToken;
  } catch (e) {
    if (e.status === 401) return location.assign('/anmelden');
    err.textContent = e.message;
    err.hidden = false; btn.disabled = false;
  }
});
