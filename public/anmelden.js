'use strict';
const form = document.getElementById('form');
const err = form.querySelector('.error');
const btn = form.querySelector('button');
const $ = id => document.getElementById(id);

// Die Ansicht steht hinter dem #. So landen die Codes aus den Mails nie in einem Server-Log.
const VIEWS = {
  '': { title: 'Anmelden', button: 'Anmelden', email: true, password: 'Passwort', action: 'login' },
  registrieren: { title: 'Konto erstellen', button: 'Konto erstellen', email: true, password: 'Passwort', fresh: true, action: 'register',
    done: 'Schau in dein Postfach: Dort wartet ein Link zum Bestätigen. Er gilt 48 Stunden. Nichts da? Prüf auch den Spam-Ordner.' },
  vergessen: { title: 'Passwort vergessen', button: 'Link schicken', email: true, action: 'forgot',
    done: 'Gibt es ein Konto mit dieser Adresse, ist jetzt eine Mail unterwegs. Der Link gilt eine Stunde.' },
  bestaetigen: { title: 'Adresse bestätigen', button: 'Bestätigen', password: 'Passwort aus der Registrierung', action: 'verify',
    intro: 'Gib zur Sicherheit das Passwort ein, das du bei der Registrierung gewählt hast.' },
  neu: { title: 'Neues Passwort', button: 'Passwort speichern', password: 'Neues Passwort', fresh: true, action: 'reset',
    done: 'Dein Passwort ist geändert. Du kannst dich jetzt anmelden.' },
};
let view, name, token;
function show() {
  [name, token = ''] = location.hash.slice(1).split('=');
  view = VIEWS[name] || VIEWS[name = ''];
  $('title').textContent = view.title;
  $('intro').textContent = view.intro || '';
  btn.textContent = view.button;
  $('fEmail').hidden = !view.email;
  $('fPassword').hidden = !view.password;
  $('pwLabel').textContent = view.password || '';
  $('pwHint').hidden = !view.fresh;
  const el = form.elements;
  $('fTerms').hidden = name !== 'registrieren';
  el.terms.required = name === 'registrieren';
  el.email.required = !!view.email;
  el.password.required = !!view.password;
  el.password.minLength = view.fresh ? 10 : 0;
  el.password.autocomplete = view.fresh ? 'new-password' : 'current-password';
  el.password.value = '';
  err.hidden = true; form.hidden = false; $('done').hidden = true;
  for (const a of document.querySelectorAll('.links a')) a.hidden = a.dataset.view === name;
}
addEventListener('hashchange', show);
show();
config.then(c => { if (!c.registration) document.querySelector('[data-view=registrieren]').remove(); });

form.onsubmit = async e => {
  e.preventDefault();
  btn.disabled = true; err.hidden = true;
  const v = view, el = form.elements;
  try {
    await call('/api/account/' + v.action, { email: el.email.value, password: el.password.value, terms: el.terms.checked, token });
    if (v.done) { form.hidden = true; $('done').textContent = v.done; $('done').hidden = false; el.password.value = ''; }
    else location.href = '/konto';
  } catch (x) { err.textContent = x.message; err.hidden = false; }
  btn.disabled = false;
};
