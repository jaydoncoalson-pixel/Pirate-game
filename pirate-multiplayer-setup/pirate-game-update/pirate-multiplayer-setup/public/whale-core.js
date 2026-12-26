// The Ghost Whale: a pale, half-there whale some 320 m long (twice the Titan) that rises from the deep on foggy days and at night, roams
// the open sea and hunts ships. It circles, singing a song that leaves sails hanging slack and crews clutching their
// ears; it swallows ships whole in its jaws (pour enough shot into it and it spits ye out; fail, and it bites down);
// it slams its flukes down on hulls; and when it's hurt it fades to a ghost that shot passes through, and comes back
// somewhere else. At dawn, or when the fog lifts, it sinks away again. The same code runs on the server (one whale for
// everyone) and in the browser (offline). It decides; the game draws it and does what it does to each captain.
(function (root) {
  'use strict';
  const HP = 9000;
  // its size: the model is drawn at K times its base 61 m, so it's 320 m from snout to flukes, twice the Titan.
  // Depths scale with it; the distances it keeps from a ship grow by its extra length; it swims faster to match.
  const K = 5.25, MOUTH = 24 * K, HALF = 30 * K;
  const ST = ['gone', 'roam', 'hunt', 'circle', 'sing', 'sound', 'rise', 'hold', 'slam', 'fade', 'leave', 'dying', 'dead'];
  const angDiff = (a, b) => ((b - a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
  const r1 = v => Math.round(v * 10) / 10, r2 = v => Math.round(v * 100) / 100;
  // deep(x, z): open, deep water; targets(): [{ id, k: 'ship'|'swim', x, z }]; env(): { night, fog };
  // spawnNear(): somewhere to rise (near a captain at sea), or null; emit(kind, data)
  function createWhale({ deep, targets, env, spawnNear, emit = () => {}, rand = Math.random }) {
    const S = { K, st: 'gone', t: 0, x: 0, z: 0, y: -60 * K, h: 0, hp: HP, max: HP, tg: null, ang: 0, rad: 220, open: 0, fade: 0, pitch: 0, roll: 0, cd: 30, hurt: new Map(), holdDmg: 0, sinceFade: 0, wasOut: false, wp: null, rest: 0, moves: 0 };
    const set = st => { S.st = st; S.t = 0; S.hit = false; };
    const tgPos = () => { if (!S.tg) return null; const T = targets().find(q => q.id === S.tg.id && q.k === S.tg.k); return T || null; };
    function pick(within) { let best = null, bd = within; for (const T of targets()) { const d = Math.hypot(T.x - S.x, T.z - S.z) * (0.7 + rand() * 0.6); if (d < bd) { bd = d; best = T; } } return best; }
    function steer(tx, tz, spd, turn, dt) { const want = Math.atan2(tx - S.x, tz - S.z); S.h += angDiff(S.h, want) * Math.min(1, dt * turn); S.x += Math.sin(S.h) * spd * dt; S.z += Math.cos(S.h) * spd * dt; }
    const out = () => { if (S.forced > 0) return true; const e = env(); return e.night || e.fog; };   // (an admin can call it up any time)
    function tick(dt) {
      S.t += dt; if (S.forced > 0) S.forced -= dt;
      // it comes with the fog and the dark (not every time), and goes with them
      if (S.st === 'dead') { S.cd -= dt; if (S.cd <= 0) { S.hp = S.max; set('gone'); S.cd = 20; } return; }
      if (S.st === 'gone') {
        const o = out(); if (!o) { S.wasOut = false; return; }
        if (S.wasOut) return; S.cd -= dt; if (S.cd > 0) return;
        S.wasOut = true; if (rand() > 0.6) return;   // (not every night)
        const p = spawnNear(); if (!p) { S.wasOut = false; S.cd = 30; return; }
        Object.assign(S, { x: p.x, z: p.z, y: -40 * K, h: rand() * 6.28, hp: S.max, fade: 0, tg: null, roll: 0, pitch: 0 }); S.hurt.clear(); set('roam'); emit('appear', { x: Math.round(S.x), z: Math.round(S.z) });
        return;
      }
      let tp = tgPos();
      const fighting = !['roam', 'leave', 'dying', 'gone', 'dead'].includes(S.st);
      if (fighting && (!tp || Math.hypot(tp.x - S.x, tp.z - S.z) > 3200)) { S.tg = null; tp = null; if (S.st !== 'fade') set('roam'); }
      if (!out() && S.st !== 'dying' && S.st !== 'leave' && S.st !== 'hold') { set('leave'); emit('leave', {}); }
      const sx = tp ? tp.x : S.x, sz = tp ? tp.z : S.z, d = Math.hypot(sx - S.x, sz - S.z);
      let wantY = -10 * K, open = 0, fade = 0, wantPitch = 0, wantRoll = 0;
      S.sinceFade += dt;
      switch (S.st) {
        case 'roam': {   // wandering the deep water, rising now and then to blow
          if (!S.wp || Math.hypot(S.wp.x - S.x, S.wp.z - S.z) < 150 || !deep(S.wp.x, S.wp.z)) { for (let i = 0; i < 20; i++) { const a = rand() * 6.28, r = 800 + rand() * 1500, x = S.x + Math.sin(a) * r, z = S.z + Math.cos(a) * r; if (deep(x, z)) { S.wp = { x, z }; break; } } }
          if (S.wp) steer(S.wp.x, S.wp.z, 16, 0.4, dt);
          wantY = (Math.sin(S.t * 0.25) > 0.3 ? -2.5 : -14) * K;
          if ((S.scan = (S.scan || 0) - dt) <= 0) { S.scan = 1.5; const T = pick(2600); if (T) { S.tg = { id: T.id, k: T.k }; set('hunt'); emit('hunt', { to: T.id }); } }
          break; }
        case 'hunt': steer(sx, sz, 44, 1, dt); wantY = (d < 500 + HALF ? -4 : -16) * K;   // closing in, under the surface, glowing
          if (d < 260 + HALF) { S.ang = Math.atan2(S.x - sx, S.z - sz); S.rad = Math.max(160 + HALF * 0.7, d); set('circle'); }
          break;
        case 'circle':   // circling, half out of the water, moaning
          S.rad = Math.max(140 + HALF * 0.7, S.rad - dt * 6); S.ang += dt * (40 / S.rad); steer(sx + Math.sin(S.ang) * S.rad, sz + Math.cos(S.ang) * S.rad, 40, 1.3, dt); wantY = -2.5 * K;
          if (S.t > 6 + rand() * 0.2) { S.moves++; const nx = S.moves % 3 === 1 ? 'sing' : S.lastMove === 'sound' || rand() < 0.5 ? 'slam' : 'sound'; S.lastMove = nx; set(nx); }   // (never two swallowings running)
          break;
        case 'sing': wantY = -1.5 * K; wantPitch = -0.25; open = 0.5; steer(sx, sz, 3, 1, dt);   // head up, jaws parted: the song
          if (S.t > 1.2 && !S.hit) { S.hit = true; emit('song', { x: Math.round(S.x), z: Math.round(S.z), to: S.tg && S.tg.id }); }
          if (S.t > 4) set('circle');
          break;
        case 'sound':   // a long dive, deep under the target...
          // (it comes up with its jaws, not its middle, under the ship: aim for the spot its body will lie)
          { const rx = sx - Math.sin(S.h) * MOUTH * 0.62, rz = sz - Math.cos(S.h) * MOUTH * 0.62; wantY = -45 * K; steer(rx, rz, 44, 2, dt);
            if (S.t > 3.5 && Math.hypot(rx - S.x, rz - S.z) < 60) { S.x = rx; S.z = rz; set('rise'); } }
          if (S.t > 9) set('circle');
          break;
        case 'rise':   // ...and straight up beneath it, jaws wide
          { wantY = 15 - MOUTH * Math.sin(0.9); open = 1; wantPitch = -0.9; const off = MOUTH * Math.cos(S.pitch), rx = sx - Math.sin(S.h) * off, rz = sz - Math.cos(S.h) * off; S.x += (rx - S.x) * Math.min(1, dt * 4); S.z += (rz - S.z) * Math.min(1, dt * 4); }
          if (S.t > 1.4) { S.holdDmg = 0; set('hold'); emit('grab', { to: S.tg && S.tg.id }); }
          break;
        case 'hold':   // the ship in its mouth: shot enough into it and it lets go; otherwise it bites down
          { wantY = 6 - MOUTH * Math.sin(0.35); open = 0.75; wantPitch = -0.35; wantRoll = Math.sin(S.t * 2) * 0.08; const off = MOUTH * Math.cos(S.pitch); S.x = sx - Math.sin(S.h) * off; S.z = sz - Math.cos(S.h) * off; }
          if (S.holdDmg >= 480) { emit('spit', { to: S.tg && S.tg.id }); set('fade'); S.fadeTo = true; break; }
          if (S.t > 8) { emit('crush', { to: S.tg && S.tg.id }); set('fade'); S.fadeTo = true; }
          break;
        case 'slam': {   // up alongside, and the flukes come down across the deck
          const a = Math.atan2(S.x - sx, S.z - sz); steer(sx + Math.sin(a) * 30, sz + Math.cos(a) * 30, 44, 2, dt); wantY = -1.5 * K;
          if (S.t > 1.2 && !S.hit && d < 75 + HALF) { S.hit = true; S.t = Math.max(S.t, 3.5); emit('slam', { to: S.tg && S.tg.id }); }
          if (S.t > 5) set('circle');
          break; }
        case 'fade':   // gone to a ghost: shot passes through; it comes back on the far side
          fade = 1; wantY = -6 * K; steer(S.x + Math.sin(S.h) * 100, S.z + Math.cos(S.h) * 100, 44, 1, dt);
          if (S.t > 6) { if (tp) { S.ang = rand() * 6.28; S.rad = 240 + HALF * 0.7; S.x = sx + Math.sin(S.ang) * (260 + HALF * 0.7); S.z = sz + Math.cos(S.ang) * (260 + HALF * 0.7); S.h = S.ang + Math.PI / 2; set('circle'); } else set('roam'); S.sinceFade = 0; S.fadeTo = false; }
          break;
        case 'leave': wantY = -60 * K; fade = Math.min(1, S.t / 4); steer(S.x + Math.sin(S.h) * 100, S.z + Math.cos(S.h) * 100, 12, 1, dt); if (S.t > 6) { S.tg = null; set('gone'); S.cd = 20; } break;
        case 'dying': wantY = (S.t < 6 ? -1 : -1 - (S.t - 6) * 2.5) * K; wantRoll = Math.PI * 0.85; fade = Math.min(1, Math.max(0, (S.t - 6) / 6));
          if (S.t > 12) { emit('dead', { who: [...S.hurt.keys()] }); S.hurt.clear(); S.cd = 20 * 60; set('dead'); }
          break;
      }
      S.y += (wantY - S.y) * Math.min(1, dt * (S.st === 'rise' ? 3 : 1.4)); S.pitch += (wantPitch - S.pitch) * Math.min(1, dt * 2); S.roll += (wantRoll - S.roll) * Math.min(1, dt * (S.st === 'dying' ? 0.6 : 3));
      S.open += (open - S.open) * Math.min(1, dt * 4); S.fade += (fade - S.fade) * Math.min(1, dt * 2.5);
    }
    // a hit (already limited by whoever forwards it): weighed by what it's doing
    function hurt(id, n) {
      if (S.st === 'gone' || S.st === 'dead' || S.st === 'dying' || S.st === 'leave' || !(n > 0)) return 0;
      const k = S.st === 'fade' ? 0.1 : S.st === 'hold' || S.st === 'sing' || S.st === 'rise' ? 1.5 : S.y < -10 * K ? 0.4 : 1;
      n *= k; S.hp -= n; S.hurt.set(id, (S.hurt.get(id) || 0) + n); if (S.st === 'hold') S.holdDmg += n;
      if (S.st === 'roam' && id != null) { const T = targets().find(q => q.id === id); if (T) { S.tg = { id: T.id, k: T.k }; set('hunt'); emit('hunt', { to: T.id }); } }
      if (S.hp <= 0) { S.hp = 0; set('dying'); emit('kill', { by: id }); return n; }
      if (S.st !== 'hold' && S.sinceFade > 12 && (S.lastFadeHp || S.max) - S.hp > S.max * 0.18) { S.lastFadeHp = S.hp; set('fade'); emit('fade', {}); }   // wounded: it fades away and comes back
      return n;
    }
    const snap = () => [r1(S.x), r1(S.z), r1(S.y), r2(Math.atan2(Math.sin(S.h), Math.cos(S.h))), ST.indexOf(S.st), Math.max(0, Math.round(S.hp)), S.max, S.tg ? S.tg.id : 0, r2(S.open), r2(S.fade), r2(S.pitch), r2(S.roll)];
    function admin() { const p = spawnNear(); if (!p) return false; Object.assign(S, { x: p.x, z: p.z, y: -40 * K, hp: S.max, fade: 0, tg: null, cd: 0, forced: 600 }); S.hurt.clear(); S.wasOut = true; set('roam'); emit('appear', { x: Math.round(S.x), z: Math.round(S.z) }); return true; }
    return { S, tick, hurt, snap, admin, drop: id => { if (S.tg && S.tg.id === id) S.tg = null; S.hurt.delete(id); } };
  }
  const api = { createWhale, ST, HP, K };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.WhaleCore = api;
})(typeof window !== 'undefined' ? window : this);
