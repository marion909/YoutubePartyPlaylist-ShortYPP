'use strict';
// Für Startseite und Konto-Seiten: Anfragen an den Server und der Fuß mit Impressum und Datenschutz
async function call(path, data) {
  let r;
  try {
    r = await fetch(path, data && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  } catch { throw new Error('Keine Verbindung zum Server. Prüf dein Internet und versuch es noch einmal.'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || 'Das hat nicht geklappt. Versuch es noch einmal.'), { status: r.status });
  return j;
}
const config = call('/api/config').catch(() => ({ registration: true }));
config.then(c => {
  const foot = document.getElementById('foot');
  if (!foot) return;
  for (const [url, label] of [[c.imprint, 'Impressum'], [c.privacy, 'Datenschutz']]) {
    if (!url) continue;
    const a = document.createElement('a');
    a.href = url; a.textContent = label; a.rel = 'noopener';
    foot.append(a);
  }
});
