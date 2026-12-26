// Things met at sea on a long voyage: flotsam to haul aboard, a message in a bottle, a castaway on a raft, a merchant
// ship in distress. A captain under way meets one every two or three minutes of sailing, somewhere ahead. Online the
// server places them and everyone near sees the same one (the first captain to reach it claims it); offline the game
// places its own. This file is the rules both share: what kinds there are, how often each turns up, and where.
(function (root) {
  'use strict';
  const KINDS = {
    flotsam: { w: 5, reach: 70, label: 'Haul the flotsam aboard', name: 'Flotsam' },
    bottle: { w: 2.2, reach: 45, label: 'Fish the bottle out of the sea', name: 'A bottle' },
    castaway: { w: 1.6, reach: 75, label: 'Take the castaway aboard', name: 'A castaway' },
    distress: { w: 1.2, reach: 120, hold: 20, label: 'Send a party across to help', name: 'A ship in distress' },
  };
  const GAP = [110, 200];          // seconds under way between one and the next
  const LIFE = 12 * 60;            // gone after this long (the sea takes it, or someone else does)
  const NEAR_MAX = 3;              // never more than this many within 3 km of a ship
  function pickKind(rand) {
    let tot = 0; for (const k in KINDS) tot += KINDS[k].w;
    let x = rand() * tot; for (const k in KINDS) { x -= KINDS[k].w; if (x <= 0) return k; }
    return 'flotsam';
  }
  const gap = rand => GAP[0] + rand() * (GAP[1] - GAP[0]);
  // somewhere ahead of a ship under way (sh: { x, z, h }), in open water and clear of the others
  function placeAhead(sh, sea, others, rand) {
    for (let i = 0; i < 30; i++) {
      const d = 700 + rand() * 900, off = (rand() - 0.5) * 900, h = sh.h || 0;
      const x = sh.x + Math.sin(h) * d + Math.cos(h) * off, z = sh.z + Math.cos(h) * d - Math.sin(h) * off;
      if (sea(x, z) && !others.some(o => Math.hypot(o.x - x, o.z - z) < 400)) return { x, z };
    }
    return null;
  }
  // a small seeded random, so the same encounter gives the same thing wherever it's opened
  function seeded(s) { let a = (s >>> 0) || 1; return () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; }; }
  const api = { KINDS, GAP, LIFE, NEAR_MAX, pickKind, gap, placeAhead, seeded };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.VoyageCore = api;
})(typeof window !== 'undefined' ? window : this);
