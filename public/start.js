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
  const el = form.elements, t = new Date(el.target.value).getTime(), year = Look.newYear(t);
  if (!touched) el.silvester.checked = !!year;
  look.night(el.silvester.checked);
  const ms = t - Date.now(), box = document.getElementById('digits');
  look.heat(ms > 0 ? ms : null);
  document.getElementById('name').textContent = el.name.value.trim() || el.name.placeholder;
  const v = ms > 0 ? Look.digits(Math.ceil(ms / 1000)) : { html: 'Wähl eine Uhrzeit', units: 0 };
  if (box.dataset.v !== v.html) { box.dataset.v = v.html; box.innerHTML = v.html; box.className = 'u' + v.units; }
  document.getElementById('clocknote').textContent = ms > 0 ? (year ? `bis ${year}` : 'bis ' + new Date(t).toLocaleString('de-AT', { weekday: 'long', hour: '2-digit', minute: '2-digit' }) + ' Uhr') : '';
}
preview(); setInterval(preview, 200);
fetch('/api/config').then(r => r.json()).then(c => { document.getElementById('pw').hidden = !c.password; form.elements.password.required = c.password; });

// Liste aus älteren Versionen entfernen: Die Startseite verweist auf kein bestehendes Event
try { localStorage.removeItem('events'); } catch {}
form.addEventListener('submit', async ev => {
  ev.preventDefault();
  const btn = form.querySelector('button');
  btn.disabled = true; err.hidden = true;
  try {
    const r = await fetch('/api/events', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      name: form.elements.name.value, target: new Date(form.elements.target.value).getTime(), finale: form.elements.finale.value, silvester: form.elements.silvester.checked, password: form.elements.password.value }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    location.href = '/admin/' + j.adminToken;
  } catch (e) {
    err.textContent = e instanceof TypeError ? 'Keine Verbindung zum Server. Prüf dein Internet und versuch es noch einmal.' : e.message;
    err.hidden = false; btn.disabled = false;
  }
});
