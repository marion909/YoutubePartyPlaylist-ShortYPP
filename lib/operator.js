'use strict';
// Betreiber-Seite: Überblick, sperren, löschen. Ausgegeben wird nur, was hier aufgezählt ist –
// keine Links, Passwort-Hashes oder Gast-Kennungen.
const { Fail } = require('./util');

module.exports = ({ email, accounts, events, live, setBlocked, drop, isBlocked, usage, backups, broken, healthy }) => {
  const wanted = String(email || '').trim().toLowerCase();
  const is = user => !!wanted && !!user && user.email === wanted;

  function overview(me) {
    const all = [...events.values()];
    return {
      accounts: accounts.list().sort((a, b) => b.created - a.created).map(u => ({
        id: u.id, email: u.email, created: u.created, blocked: !!u.blocked, self: u.id === me.id,
        events: all.filter(e => e.owner === u.id).length,
      })),
      events: all.sort((a, b) => b.created - a.created).map(e => ({
        id: e.id, name: e.name, owner: accounts.byId(e.owner)?.email || null, created: e.created, lastActive: e.lastActive, target: e.target,
        titles: e.queue.length, viewers: live.get(e.id).clients.size, playing: live.get(e.id).online,
        blocked: !!e.blocked, ownerBlocked: !e.blocked && isBlocked(e),
      })),
      usage: usage(), backups: backups(), broken: broken(), healthy: healthy(),
    };
  }

  const actions = {
    block(b, me) {
      const on = b.blocked === true;
      if (b.kind === 'account') {
        if (b.id === me.id) throw new Fail(400, 'Dein eigenes Konto kannst du nicht sperren.');
        if (!accounts.setBlocked(b.id, on)) throw new Fail(404, 'Dieses Konto gibt es nicht mehr.');
        for (const ev of events.values()) if (ev.owner === b.id) setBlocked(ev);
      } else {
        const ev = events.get(b.id);
        if (!ev) throw new Fail(404, 'Dieses Event gibt es nicht mehr.');
        if (on) ev.blocked = true; else delete ev.blocked;
        setBlocked(ev);
      }
    },
    delete(b, me) {
      if (b.kind === 'account') {
        if (b.id === me.id) throw new Fail(400, 'Dein eigenes Konto löschst du unter „Meine Events“.');
        if (!accounts.removeById(b.id)) throw new Fail(404, 'Dieses Konto gibt es nicht mehr.');
      } else {
        const ev = events.get(b.id);
        if (!ev) throw new Fail(404, 'Dieses Event gibt es nicht mehr.');
        drop(ev);
      }
    },
  };
  return { is, overview, actions };
};
