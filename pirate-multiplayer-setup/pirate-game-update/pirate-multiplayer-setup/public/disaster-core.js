// Natural disasters: vast hurricanes that sweep across the sea, Smoke Peak erupting, and waterspouts that wander and
// toss whatever they touch. A big one (hurricane or eruption) comes every 45-90 minutes, with two minutes' warning;
// waterspouts every 15-25 minutes, ahead of some captain under sail.
// Online the server schedules them and every captain sees the same; offline the game does. Where a disaster is at any
// moment follows from the event itself (its start, path and seed), so nothing needs streaming. The game does the rest.
(function (root) {
  'use strict';
  const WARN = 120;
  const KINDS = {
    hurricane: { dur: 20 * 60, R: 9000, eye: 900, wall: 4000, path: 54000 },   // 18 km across; crosses ~54 km in 20 minutes
    // three sizes of eruption: 1 Smoke Peak stirs, 2 Smoke Peak erupts, 3 the Cataclysm (a blast, burning avalanches of
    // ash racing out over the sea, and the sky gone black). dur/R here are the biggest; each tier has its own.
    eruption: { dur: 12 * 60, R: 5000, tiers: [null, { dur: 5 * 60, R: 1800, name: 'Smoke Peak stirs' }, { dur: 9 * 60, R: 3200, name: 'Smoke Peak erupts' }, { dur: 12 * 60, R: 5000, name: 'The Cataclysm' }] },
    spouts: { dur: 3.5 * 60, R: 1400, n: 3, hit: 32 },
  };
  const MAJOR = [45 * 60, 90 * 60], MINOR = [15 * 60, 25 * 60];
  function seeded(s) { let a = (s >>> 0) || 1; return () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; }; }
  // where the hurricane's eye is t seconds after it begins (it may be before it starts, or after it ends)
  function eye(ev, t) { const K = KINDS.hurricane, f = t / K.dur - 0.5; return { x: ev.x + ev.dx * K.path * f, z: ev.z + ev.dz * K.path * f }; }
  // where waterspout i is (they wander round the area's centre)
  function spout(ev, i, t) {
    const R = seeded(ev.s + i * 7919), a0 = R() * 6.28, r0 = 250 + R() * 700, w = (R() < 0.5 ? -1 : 1) * (0.012 + R() * 0.02), w2 = 0.03 + R() * 0.04;
    const a = a0 + t * w, r = r0 + Math.sin(t * w2 + a0) * 220;
    return { x: ev.x + Math.cos(a) * r, z: ev.z + Math.sin(a) * r };
  }
  // the scheduler. captains(): [{ x, z, h, sea }] (sea: under way in open water); isles: [{ name, x, z, r }];
  // sea(x, z): open water; emit(ev): a new event (its start is ev.at, in the scheduler's seconds).
  function createScheduler({ captains, isles, sea, emit, rand = Math.random, firstMajor }) {
    let T = 0, nextMajor = firstMajor != null ? firstMajor : 20 * 60 + rand() * 20 * 60, nextMinor = 8 * 60 + rand() * 6 * 60, lastMajor = null, seq = 1;
    const span = ([a, b]) => a + rand() * (b - a);
    function make(k, at, opts = {}) {
      const ev = { id: 'd' + Date.now().toString(36) + (seq++), k, at, s: Math.floor(rand() * 1e9) };
      const caps = captains(), C = caps.length ? caps[Math.floor(rand() * caps.length)] : null;
      if (k === 'hurricane') {
        // bound across the sea through a captain's waters (or some island's), from a random quarter
        const tgt = opts.near || (C ? { x: C.x, z: C.z } : (I => ({ x: I.x, z: I.z }))(isles[Math.floor(rand() * isles.length)]));
        const a = rand() * 6.28; ev.dx = Math.cos(a); ev.dz = Math.sin(a); ev.x = Math.round(tgt.x); ev.z = Math.round(tgt.z);
      } else if (k === 'eruption') { const I = isles.find(i => i.name === 'Smoke Peak'); ev.x = Math.round(I.x); ev.z = Math.round(I.z); const r = rand(); ev.tier = opts.tier || (r < 0.5 ? 1 : r < 0.85 ? 2 : 3); }
      else {
        const S = opts.near || C; if (!S) return null;
        let p = null; for (let i = 0; i < 30 && !p; i++) { const h = (S.h || 0) + (rand() - 0.5) * 1.2, d = 1600 + rand() * 1400, x = S.x + Math.sin(h) * d, z = S.z + Math.cos(h) * d; if (sea(x, z) && (k !== 'spouts' || sea(x + 600, z) && sea(x - 600, z) && sea(x, z + 600) && sea(x, z - 600))) p = { x, z }; }
        if (!p) return null; ev.x = Math.round(p.x); ev.z = Math.round(p.z);
      }
      return ev;
    }
    function fire(k, warn, opts) { const ev = make(k, T + warn - ((opts && opts.shift) || 0), opts); if (ev) emit(ev); return ev; }
    function tick(dt) {
      T += dt;
      if (T >= nextMajor) {
        nextMajor = T + span(MAJOR);
        const k = lastMajor === 'eruption' ? 'hurricane' : rand() < 0.65 ? 'hurricane' : 'eruption'; lastMajor = k;
        fire(k, WARN);
      }
      if (T >= nextMinor) {
        const caps = captains().filter(c => c.sea);
        if (!caps.length) { nextMinor = T + 60; return; }   // nobody at sea to meet it: try again in a minute
        nextMinor = T + span(MINOR);
        fire('spouts', 0, { near: caps[Math.floor(rand() * caps.length)] });
      }
    }
    return { tick, fire, now: () => T };
  }
  const api = { KINDS, WARN, eye, spout, seeded, createScheduler };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.DisasterCore = api;
})(typeof window !== 'undefined' ? window : this);
