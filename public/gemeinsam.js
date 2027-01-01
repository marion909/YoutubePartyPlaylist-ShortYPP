'use strict';
// Für alle Seiten: Anfragen an den Server und der Fuß mit den Rechtstexten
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
  for (const a of document.querySelectorAll('a.terms')) if (c.terms) a.href = c.terms;
  const foot = document.getElementById('foot');
  if (!foot) return;
  const links = [[c.imprint, 'Impressum'], [c.privacy, 'Datenschutz'], [c.terms, 'Nutzungsbedingungen'],
    // Diese beiden verlangt YouTube immer
    ['https://www.youtube.com/t/terms', 'YouTube-Nutzungsbedingungen'], ['http://www.google.com/policies/privacy', 'Google-Datenschutz']];
  for (const [url, label] of links) {
    if (!url) continue;
    const a = document.createElement('a');
    // Neuer Tab, damit auf der Event-Seite die Musik weiterläuft
    a.href = url; a.textContent = label; a.target = '_blank'; a.rel = 'noopener';
    foot.append(a);
  }
});
