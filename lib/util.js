'use strict';
const crypto = require('crypto');

class Fail extends Error { constructor(status, msg, extra) { super(msg); this.status = status; this.extra = extra; } }
const rnd = n => crypto.randomBytes(n).toString('base64url');
const text = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

// Begrenzung: höchstens `max` Treffer je Schlüssel innerhalb von `windowMs`
function limiter(max, windowMs) {
  const hits = new Map();
  const recent = key => (hits.get(key) || []).filter(t => Date.now() - t < windowMs);
  setInterval(() => { for (const k of hits.keys()) if (!recent(k).length) hits.delete(k); }, 600e3).unref();
  return {
    full: key => recent(key).length >= max,
    add(key) { hits.set(key, [...recent(key), Date.now()]); },
    take(key) { if (this.full(key)) return false; this.add(key); return true; },
    undo(key) { hits.set(key, (hits.get(key) || []).slice(0, -1)); }, // letzten Treffer zurücknehmen
    clear(key) { hits.delete(key); },
    count: key => recent(key).length,
    keys: () => [...hits.keys()],
    dump: () => Object.fromEntries(hits),
    load(saved) { for (const [k, v] of Object.entries(saved || {})) if (Array.isArray(v)) hits.set(k, v.filter(Number.isFinite)); },
  };
}

module.exports = { Fail, rnd, text, limiter };
