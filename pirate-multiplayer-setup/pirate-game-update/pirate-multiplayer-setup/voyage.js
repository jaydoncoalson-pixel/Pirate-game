// Shared sea encounters (public/voyage-core.js has the rules): the server places them ahead of captains under way, tells
// everyone, and hands each one to the first captain who reaches it. What's inside is worked out by that captain's game.
const VC = require('./public/voyage-core');
const W = require('./world');

function createVoyage({ broadcast, sendTo }) {
  const ENC = new Map(); let seq = 1;
  const view = e => ({ id: e.id, k: e.k, x: Math.round(e.x), z: Math.round(e.z), s: e.s });
  const shipOf = q => { const sh = q.p && q.p.sh; return sh && sh.a === 1 && typeof sh.x === 'number' && typeof sh.z === 'number' ? sh : null; };

  function tick(dt, players) {
    const now = Date.now();
    for (const [, q] of players) {
      const sh = shipOf(q); if (!sh) { q.voy = null; continue; }
      const v = q.voy = q.voy || { px: sh.x, pz: sh.z, t: 0, next: VC.gap(Math.random) };
      const spd = Math.hypot(sh.x - v.px, sh.z - v.pz) / dt; v.px = sh.x; v.pz = sh.z;
      if (spd < 3 || spd > 90 || !W.raidSea(sh.x, sh.z)) continue;   // under way, in open water
      if ((v.t += dt) < v.next) continue;
      v.t = 0; v.next = VC.gap(Math.random);
      const all = [...ENC.values()];
      if (ENC.size >= 40 || all.filter(e => Math.hypot(e.x - sh.x, e.z - sh.z) < 3000).length >= VC.NEAR_MAX) continue;
      const p = VC.placeAhead(sh, W.raidSea, all, Math.random); if (!p) continue;
      const e = { id: 'e' + (seq++), k: VC.pickKind(Math.random), x: p.x, z: p.z, s: Math.floor(Math.random() * 1e9), born: now, seen: now };
      ENC.set(e.id, e); broadcast('enc', { add: [view(e)] });
    }
    for (const e of ENC.values()) {
      for (const [, q] of players) { const sh = shipOf(q) || (q.p && typeof q.p.x === 'number' ? q.p : null); if (sh && Math.hypot(sh.x - e.x, sh.z - e.z) < 5000) { e.seen = now; break; } }
      if (now - e.born > VC.LIFE * 1000 || now - e.seen > 120000) { ENC.delete(e.id); broadcast('enc', { del: e.id }); }
    }
  }
  // a captain's game says they've reached one: the first to do so (and really there) gets it
  function claim(id, me, d) {
    const e = ENC.get(String(d && d.id)); if (!e) { sendTo(id, 'egone', { id: d && d.id }); return; }
    const pts = [shipOf(me), me.p].filter(p => p && typeof p.x === 'number');
    const near = pts.some(p => Math.hypot(p.x - e.x, p.z - e.z) < VC.KINDS[e.k].reach + 80);
    if (!near) return;
    ENC.delete(e.id);
    sendTo(id, 'egot', { id: e.id, k: e.k, s: e.s });
    broadcast('enc', { del: e.id, by: me.name });
  }
  const list = () => ({ all: [...ENC.values()].map(view) });
  return { tick, claim, list, _ENC: ENC };
}
module.exports = { createVoyage };
