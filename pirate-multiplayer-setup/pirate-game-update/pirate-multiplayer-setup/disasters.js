// Natural disasters for everyone on the server (the rules are in public/disaster-core.js). The server picks when and
// where; each captain's game shows it and works out what it does to them.
const DC = require('./public/disaster-core');
const W = require('./world');

function createDisasters({ broadcast }) {
  const ACTIVE = new Map();
  let PLS = new Map();
  const isles = W.ISLANDS.map(I => ({ name: I.name, x: I.c.x, z: I.c.y, r: I.r }));
  const captains = () => { const out = []; for (const [, q] of PLS) { const sh = q.p && q.p.sh; if (sh && sh.a === 1 && typeof sh.x === 'number') out.push({ x: sh.x, z: sh.z, h: sh.h || 0, sea: W.raidSea(sh.x, sh.z) }); } return out; };
  const msg = ev => Object.assign({}, ev, { age: Math.round((sched.now() - ev.at) * 10) / 10 });   // (age < 0: still to come)
  const sched = DC.createScheduler({ captains, isles, sea: W.raidSea, emit: ev => { ACTIVE.set(ev.id, ev); broadcast('dis', { add: [msg(ev)] }); console.log(`Disaster: ${ev.k} at ${ev.x},${ev.z}`); } });
  function tick(dt, players) {
    PLS = players; sched.tick(dt);
    for (const ev of ACTIVE.values()) if (sched.now() - ev.at > DC.KINDS[ev.k].dur) { ACTIVE.delete(ev.id); broadcast('dis', { del: ev.id }); }
  }
  const list = () => ({ all: [...ACTIVE.values()].map(msg) });
  // admin: one now (with a short warning for the big ones), near the admin's own ship
  function admin(k, me, tier) {
    if (!DC.KINDS[k]) return false;
    const sh = me && me.p && me.p.sh, near = sh && typeof sh.x === 'number' ? { near: { x: sh.x, z: sh.z, h: sh.h || 0 } } : null;
    // (a hurricane is sent already well on its way, its eye a couple of kilometres off and heading for ye)
    if (k === 'hurricane' && near) near.shift = DC.KINDS.hurricane.dur * (0.5 - (DC.KINDS.hurricane.R + 2500) / DC.KINDS.hurricane.path);
    return !!sched.fire(k, k === 'eruption' ? 20 : 0, k === 'eruption' ? { tier: [1, 2, 3].includes(tier) ? tier : undefined } : near || undefined);
  }
  return { tick, list, admin, _ACTIVE: ACTIVE };
}
module.exports = { createDisasters };
