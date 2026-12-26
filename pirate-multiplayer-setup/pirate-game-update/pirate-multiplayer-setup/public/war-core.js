// The war for the islands: the Royal Navy (out of Crown's Reach) and Blackwater (out of Skull Isle) each send squadrons
// to take islands and hold them. This is both sides' minds: which island each squadron goes for, which it turns back to
// defend, the course it sails there (round any island in the way), where each ship keeps station, and how fast a siege
// wears an island's hold down. The same code runs on the server (one war for every captain online) and in the browser
// (offline play). It never fights: the game's own ship code engages, fires and sinks; this only says where to sail.
//
// Each island has an owner (or none), a claimant and a hold (0-100). Ships on station at an island wear an enemy's hold
// down; once it breaks the island stands neutral, and the besiegers then raise their own claim until they take it (at 40).
// Left alone, an island's hold firms up again, slowly. The two home islands can never be taken.
(function (root) {
  'use strict';
  const SIDES = ['navy', 'brethren'];
  const FOE = { navy: 'brethren', brethren: 'navy' };
  const SIDE_NAME = { navy: 'the Royal Navy', brethren: 'Blackwater' };
  const SQ_NAMES = { navy: ['the Channel Squadron', 'the Windward Squadron', 'the Leeward Squadron'], brethren: ['the Red Tide', 'the Dread Pack', 'the Black Wake'] };
  const HOLD_CAP = 100, TAKE_AT = 40, FIRM = 60;
  const SIEGE_RATE = 0.004;      // hold worn down (or raised) a second by each ship on station: three ships take an unclaimed island in
                                 // about an hour, and need two or three to break a firm hold and raise their own
  const DRIFT = 1 / 600;         // an island left alone firms up (or a half-raised claim fades) a point every ten minutes
  const REFIT_S = 25 * 60;       // a squadron sent to the bottom is rebuilt at home this long after
  const SHIP_BACK_S = 8 * 60;    // a single lost ship is replaced at home this long after, and sails to rejoin
  const PLAN_S = 15;
  const CRUISE = 17, STATION_V = 9;
  const angDiff = (a, b) => ((b - a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
  const r1 = v => Math.round(v * 10) / 10;

  // isles: the islands at stake [{ name, x, z, r, town }]; homes: { navy: name, brethren: name };
  // obstacles: every island ships must sail round [{ x, z, r }]; ships: the war's ships, each with .war = { side, sq }
  // (their order is fixed: it's how a save finds them again); sea(x, z, ship): open water a ship can float in;
  // revive(ship): the game puts a rebuilt ship back to sea; emit(kind, data): news for the game to pass on.
  // hidden(x, z): nobody's near enough to see a ship there (a ship hopelessly aground is quietly floated off, out of sight)
  function createWarCore({ isles, homes, obstacles, ships, sea, revive = () => {}, emit = () => {}, rand = Math.random, hidden = () => true }) {
    const byName = {}; for (const I of isles) byName[I.name] = I;
    const home = s => byName[homes[s]];
    const val = I => 1 + I.r / 600 + (I.town ? 1 : 0);
    const W = { t: 0, isl: {}, news: [] };
    for (const I of isles) { const o = I.name === homes.navy ? 'navy' : I.name === homes.brethren ? 'brethren' : null; W.isl[I.name] = { o, c: o, h: o ? HOLD_CAP : 0 }; }
    const isHome = n => n === homes.navy || n === homes.brethren;
    // the squadrons, from the ships' own .war marks
    const SQ = [];
    for (const s of ships) {
      let q = SQ.find(o => o.side === s.war.side && o.k === s.war.sq);
      if (!q) { q = { side: s.war.side, k: s.war.sq, name: SQ_NAMES[s.war.side][s.war.sq] || `${SIDE_NAME[s.war.side]} squadron ${s.war.sq + 1}`, ships: [], task: null, st: 'idle', t: 0, route: null, ri: 0, spin: rand() < 0.5 ? 1 : -1, at: homes[s.war.side], quietT: 0 }; SQ.push(q); }
      q.ships.push(s); s.war.q = q;
    }
    const live = s => s.state === 'patrol' || s.state === 'attack';
    const alive = q => q.ships.filter(live);
    const lead = q => alive(q)[0] || null;
    const posOf = q => { const L = lead(q); if (L) return (q.last = { x: L.x, z: L.z }); if (q.last) return q.last; const H = home(q.side); return { x: H.x, z: H.z }; };
    const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
    let planT = 0;

    function news(s, side, kind, extra) {
      W.news.unshift({ t: Math.round(W.t), s, side }); if (W.news.length > 12) W.news.length = 12;
      emit(kind || 'news', Object.assign({ s, side }, extra || {}));
    }

    // ---------- courses ----------
    const clear = O => O.r * 1.5 + 260;
    function route(ax, az, bx, bz, depth = 0) {
      const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1;
      let hit = null, ht = 2;
      for (const O of obstacles) {
        const t = ((O.x - ax) * dx + (O.z - az) * dz) / L2; if (t <= 0 || t >= 1) continue;
        const px = ax + dx * t, pz = az + dz * t, R = clear(O);
        if (Math.hypot(O.x - px, O.z - pz) < R && Math.hypot(O.x - bx, O.z - bz) > R * 0.9 && t < ht) { ht = t; hit = { O, px, pz, R }; }
      }
      if (!hit || depth > 5) return [{ x: bx, z: bz }];
      let nx = hit.px - hit.O.x, nz = hit.pz - hit.O.z, n = Math.hypot(nx, nz); if (n < 1) { nx = -dz; nz = dx; n = Math.hypot(nx, nz); } nx /= n; nz /= n;
      let w = null;
      for (const sg of [1, -1]) for (let k = 0; k < 6 && !w; k++) { const R = hit.R * (1.15 + k * 0.25), x = hit.O.x + nx * sg * R, z = hit.O.z + nz * sg * R; if (sea(x, z)) w = { x, z }; }
      if (!w) return [{ x: bx, z: bz }];
      return route(ax, az, w.x, w.z, depth + 1).concat(route(w.x, w.z, bx, bz, depth + 1));
    }
    // open water all the way from a to b (nothing to run aground on between)?
    function clearLine(ax, az, bx, bz) {
      const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1;
      for (const O of obstacles) { const t = Math.max(0, Math.min(1, ((O.x - ax) * dx + (O.z - az) * dz) / L2)); if (Math.hypot(O.x - ax - dx * t, O.z - az - dz * t) < O.r * 1.2 + 40) return false; }
      return true;
    }
    const stationR = I => I.r * 1.6 + 260;
    function stationPt(I, from, off = 0) {   // the point on an island's station ring facing where ye come from
      const a0 = Math.atan2(from.z - I.z, from.x - I.x) + off;
      for (let k = 0; k < 24; k++) for (const g of [1, 1.2, 1.45]) { const a = a0 + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.26, R = stationR(I) * g, x = I.x + Math.cos(a) * R, z = I.z + Math.sin(a) * R; if (sea(x, z)) return { x, z }; }
      return { x: I.x + Math.cos(a0) * stationR(I) * 1.6, z: I.z + Math.sin(a0) * stationR(I) * 1.6 };
    }
    function setTask(q, task) {
      q.task = task; q.route = null; q.ri = 0; q.quietT = 0;
      if (!task) { q.st = 'idle'; return; }
      q.st = 'sail';
      const I = byName[task.isl]; if (task.k !== 'home' && I) { const e = W.isl[I.name]; news(`${cap(q.name)} of ${SIDE_NAME[q.side]} sets sail ${task.k === 'take' ? (e.o ? `to attack ${I.name}` : `to claim ${I.name}`) : `to defend ${I.name}`}.`, q.side, 'sail', { isl: I.name, task: task.k }); }
    }
    const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

    // ---------- holds and sieges ----------
    function pressure(name, side, amt, who) {
      const e = W.isl[name]; if (!e || isHome(name) || !(amt > 0) || !SIDES.includes(side)) return;
      if (e.o === side) { e.h = Math.min(HOLD_CAP, e.h + amt); return; }
      if (e.o) {
        e.h -= amt; if (e.h > 0) return;
        const was = e.o; e.o = null; e.c = side; e.h = 0;
        news(`${cap(SIDE_NAME[side])}${who ? ` (with ${who}'s help)` : ''} broke ${SIDE_NAME[was]}'s hold on ${name}! It stands contested.`, side, 'broken', { isl: name, from: was });
        return;
      }
      if (e.c !== side) { e.h -= amt; if (e.h < 0) { e.c = side; e.h = -e.h; } } else e.h += amt;
      if (e.c === side && e.h >= TAKE_AT) { e.o = side; e.h = TAKE_AT; news(`${cap(SIDE_NAME[side])}${who ? ` (with ${who}'s help)` : ''} ${side === 'navy' ? 'raised the Union flag over' : 'ran the black flag up over'} ${name}!`, side, 'capture', { isl: name }); }
    }
    const zoneR = I => I.r * 2.3 + 700;
    function updateHolds(dt) {
      const pressed = new Set();
      const foesNear = (I, side) => ships.some(s => s.war.side !== side && live(s) && Math.hypot(s.x - I.x, s.z - I.z) < zoneR(I));
      for (const q of SQ) {
        if (!q.task || (q.st !== 'siege' && q.st !== 'guard')) continue;
        const I = byName[q.task.isl]; if (!I) continue;
        const n = alive(q).filter(s => Math.hypot(s.x - I.x, s.z - I.z) < zoneR(I)).length; if (!n) continue;
        pressed.add(I.name);
        if (foesNear(I, q.side)) continue;   // a battle off the island: nobody's hold moves till it's settled
        pressure(I.name, q.side, n * SIEGE_RATE * dt);
      }
      for (const I of isles) {
        if (pressed.has(I.name) || isHome(I.name)) continue;
        const e = W.isl[I.name];
        if (e.o) { if (e.h < FIRM) e.h = Math.min(FIRM, e.h + DRIFT * dt); }
        else if (e.h > 0) { e.h = Math.max(0, e.h - DRIFT * dt); if (!e.h) e.c = null; }
      }
    }

    // ---------- each side's plans ----------
    function score(q, I) {
      const e = W.isl[I.name]; if (e.o === q.side || I.name === homes[FOE[q.side]]) return -1;
      const p = posOf(q), d = dist(p, I);
      let df = dist(home(q.side), I); for (const J of isles) if (W.isl[J.name].o === q.side) df = Math.min(df, dist(J, I));
      let s = val(I) * 10000 / (3000 + d * 0.6 + df * 0.8);
      if (!e.o) s *= e.c === q.side ? 1.8 : 1.4; else s *= 1.25 - e.h / 160;
      const mates = SQ.filter(o => o !== q && o.side === q.side && o.task && o.task.isl === I.name).length; if (mates) s *= e.o ? 0.5 : 0.15;
      const foes = SQ.filter(o => o.side !== q.side && o.task && o.task.isl === I.name && (o.st === 'siege' || o.st === 'guard')).reduce((n, o) => n + alive(o).length, 0);
      const mine = alive(q).length; if (foes > mine) s *= 0.3; else if (foes) s *= 0.75;
      return s * (0.85 + rand() * 0.3);
    }
    function plan() {
      for (const q of SQ) {
        if (q.st === 'refit') continue;
        const A = alive(q).length;
        // battered: back home to be made whole again
        if (A && A <= Math.floor(q.ships.length / 3) && (q.task ? q.task.k !== 'home' : q.at !== homes[q.side])) { const mission = !!q.task; setTask(q, { k: 'home', isl: homes[q.side] }); if (mission) news(`${cap(q.name)} of ${SIDE_NAME[q.side]}, badly mauled, turns for home.`, q.side, 'retreat'); continue; }
        // a task that's done or pointless now
        if (q.task) {
          const e = W.isl[q.task.isl];
          if (q.task.k === 'take' && e && e.o === q.side) { if (q.st === 'siege') { q.task = { k: 'hold', isl: q.task.isl, fort: 1 }; q.st = 'guard'; q.quietT = 0; } else setTask(q, null); }
          else if (q.task.k === 'hold' && e && e.o && e.o !== q.side) setTask(q, null);
          else if (q.task.k === 'hold' && q.st === 'guard') {
            const threat = SQ.some(o => o.side !== q.side && o.task && o.task.isl === q.task.isl && alive(o).length);
            if (threat) q.quietT = 0; else if (e.h >= FIRM && q.quietT > 120) setTask(q, null);
          }
        }
      }
      for (const side of SIDES) {
        const mine = SQ.filter(q => q.side === side && q.st !== 'refit');
        const free = () => mine.filter(q => !q.task && alive(q).length && !(q.at === homes[side] && alive(q).length < q.ships.length));
        // islands of ours under attack: send the nearest free squadron to defend each
        for (const I of isles) {
          const e = W.isl[I.name]; if (e.o !== side || isHome(I.name)) continue;
          const foes = SQ.filter(o => o.side !== side && o.task && o.task.isl === I.name && o.task.k === 'take' && alive(o).length);
          if (!foes.length || mine.some(q => q.task && q.task.isl === I.name)) continue;
          let best = null, bd = 45000; for (const q of free().concat(mine.filter(q => q.task && q.task.fort && q.st === 'guard'))) { const d = dist(posOf(q), I); if (d < bd) { bd = d; best = q; } }
          if (best) setTask(best, { k: 'hold', isl: I.name });
        }
        // everyone else: go take something
        for (const q of free()) {
          let best = null, bs = 0; for (const I of isles) { const s = score(q, I); if (s > bs) { bs = s; best = I; } }
          if (best) setTask(q, { k: 'take', isl: best.name });
        }
      }
    }

    // ---------- ships lost and rebuilt ----------
    function spawnAt(s, side, k) {
      const H = home(side); let x = 0, z = 0, ok = false;
      for (let j = 0; j < 120 && !ok; j++) { const a = rand() * Math.PI * 2, R = stationR(H) * (0.95 + rand() * 0.35); x = H.x + Math.cos(a) * R; z = H.z + Math.sin(a) * R; ok = sea(x, z, s); }
      Object.assign(s, { x, z, heading: Math.atan2(x - H.x, z - H.z), speed: 6, steer: 0, hp: s.maxHp, state: 'patrol', sinkT: 0, target: null });
      s.reload = { 1: 0, '-1': 0 }; s.war.back = 0; s.war.wr = null;
      revive(s);
    }
    function updateLosses(dt) {
      for (const q of SQ) {
        if (q.st === 'refit') {
          q.t -= dt; if (q.t > 0) continue;
          q.ships.forEach((s, k) => spawnAt(s, q.side, k)); q.at = homes[q.side]; q.last = null; setTask(q, null);
          news(`${cap(SIDE_NAME[q.side])} has rebuilt ${q.name}. It puts to sea from ${homes[q.side]}.`, q.side, 'rebuilt');
          continue;
        }
        if (!q.ships.some(s => s.state !== 'gone' && s.state !== 'sinking')) {
          const near = nearestIsle(posOf(q));
          q.st = 'refit'; q.t = REFIT_S; q.task = null; q.route = null;
          news(`${cap(q.name)} of ${SIDE_NAME[q.side]} has been sent to the bottom${near ? ` off ${near}` : ''}!`, q.side, 'destroyed');
          continue;
        }
        for (const s of q.ships) if (s.state === 'gone') { s.war.back = (s.war.back || SHIP_BACK_S) - dt; if (s.war.back <= 0) spawnAt(s, q.side); }
      }
    }
    function nearestIsle(p) { let b = null, bd = 6000; for (const I of isles) { const d = dist(p, I) - I.r; if (d < bd) { bd = d; b = I.name; } } return b; }

    // ---------- where each ship should be ----------
    function moveSquadrons(dt) {
      for (const q of SQ) {
        if (q.st === 'refit') continue;
        const L = lead(q); if (!L) continue;
        q.last = { x: L.x, z: L.z };
        if (q.st === 'sail') {
          const I = byName[q.task.isl]; if (!I) { setTask(q, null); continue; }
          if (!q.route) { const st = stationPt(I, L); q.route = route(L.x, L.z, st.x, st.z); q.ri = 0; }
          while (q.ri < q.route.length - 1 && Math.hypot(q.route[q.ri].x - L.x, q.route[q.ri].z - L.z) < 300) q.ri++;
          const W2 = q.route[q.ri];
          if (q.ri === q.route.length - 1 && Math.hypot(W2.x - L.x, W2.z - L.z) < 350) { q.route = null; q.at = I.name; q.quietT = 0; q.st = q.task.k === 'take' ? 'siege' : q.task.k === 'hold' ? 'guard' : 'idle'; if (q.task.k === 'home') q.task = null; }
        } else if (q.st === 'guard') q.quietT += dt;
        // enemy ships off the island ye're besieging or guarding: go at them (or the two squadrons would circle for ever)
        q.foe = null;
        if (q.st === 'siege' || q.st === 'guard') {
          const I = byName[q.at]; let bd = I ? zoneR(I) : 0;
          if (I) for (const o of ships) { if (o.war.side === q.side || !live(o) || Math.hypot(o.x - I.x, o.z - I.z) > zoneR(I) || !sea(o.x, o.z)) continue; const d = Math.hypot(o.x - L.x, o.z - L.z); if (d < bd + zoneR(I)) { bd = d; q.foe = o; } }
        }
      }
    }
    // a ship that's stopped making way (jammed in a bay, chasing a foe over the shallows): stand out to sea for a while;
    // if that keeps failing, she's floated off to open water (only where no one's watching)
    function nearestObs(s) { let b = null, bd = 1e9; for (const O of obstacles) { const d = Math.hypot(s.x - O.x, s.z - O.z) - O.r; if (d < bd) { bd = d; b = O; } } return b; }
    function watchStuck(dt) {
      for (const s of ships) {
        const w = s.war; if (w.escT > 0) w.escT -= dt;
        if (!live(s) || s.heldBy) { w.mp = null; w.inT = 0; continue; }
        if ((w.mt = (w.mt || 0) + dt) < 30) continue;
        const moved = w.mp ? Math.hypot(s.x - w.mp.x, s.z - w.mp.z) : 1e9; w.mp = { x: s.x, z: s.z }; w.mt = 0;
        w.inT = sea(s.x, s.z) ? 0 : (w.inT || 0) + 30;   // (or one that's spent two minutes in among an island's shallows and bays)
        if (w.inT < 120) { if (moved > 250) { w.stuckN = 0; continue; } if (moved > 60) continue; }
        w.inT = 0;
        w.stuckN = (w.stuckN || 0) + 1; w.escT = 45; w.wr = null; if (w.q && s === lead(w.q)) w.q.route = null;
        if (w.stuckN >= 3 && hidden(s.x, s.z)) {
          const O = nearestObs(s); if (!O) continue;
          const a0 = Math.atan2(s.z - O.z, s.x - O.x);
          for (let k = 0; k < 40; k++) { const a = a0 + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.16, R = clear(O) * 1.1, x = O.x + Math.cos(a) * R, z = O.z + Math.sin(a) * R; if (sea(x, z, s)) { s.x = x; s.z = z; s.heading = Math.atan2(x - O.x, z - O.z); s.speed = 4; w.stuckN = 0; w.escT = 0; break; } }
        }
      }
    }
    // the slot a ship keeps in her squadron: the flagship leads, the rest follow two cables astern
    function goal(s) {
      const q = s.war && s.war.q; if (!q || q.st === 'refit') return null;
      if (s.war.escT > 0) { const O = nearestObs(s); if (O) { const dx = s.x - O.x, dz = s.z - O.z, n = Math.hypot(dx, dz) || 1; return { x: s.x + dx / n * 800, z: s.z + dz / n * 800, want: 12 }; } }
      const L = lead(q); if (!L) return null;
      const A = alive(q), j = A.indexOf(s);
      if (q.foe && live(q.foe)) { const F = q.foe; if (clearLine(s.x, s.z, F.x, F.z)) return { x: F.x, z: F.z, want: 24 }; const p = route(s.x, s.z, F.x, F.z)[0]; return { x: p.x, z: p.z, want: 24 }; }   // (round the island if it's in the way)
      const ring = (I, a, R) => ({ x: I.x + Math.cos(a) * R, z: I.z + Math.sin(a) * R });
      if (q.st === 'sail') {
        if (s === L) {
          const W2 = q.route && q.route[q.ri]; if (!W2) return null;
          const lag = A.some(o => o !== L && Math.hypot(o.x - L.x, o.z - L.z) > 700);
          return { x: W2.x, z: W2.z, want: lag ? 10 : CRUISE };
        }
      } else if (s === L) {   // on station: circle the island
        const I = byName[q.at] || home(q.side), R = stationR(I), a = Math.atan2(L.z - I.z, L.x - I.x) + q.spin * 0.3;
        let p = ring(I, a, R); for (let k = 1; k < 4 && !sea(p.x, p.z); k++) p = ring(I, a, R * (1 + k * 0.2));
        return { x: p.x, z: p.z, want: STATION_V };
      }
      // a follower
      const fx = Math.sin(L.heading), fz = Math.cos(L.heading), back = 140 * Math.ceil(j / 2), side = (j % 2 ? 1 : -1) * 70;
      let tx = L.x - fx * back + fz * side, tz = L.z - fz * back - fx * side;
      if (q.st !== 'sail') { const I = byName[q.at] || home(q.side), R = stationR(I), a = Math.atan2(L.z - I.z, L.x - I.x) - q.spin * j * 0.22 * (2000 / R); const p = ring(I, a, R); if (sea(p.x, p.z)) { tx = p.x; tz = p.z; } }
      const d = Math.hypot(tx - s.x, tz - s.z);
      if (d > 2500) {   // far behind (a rebuilt ship coming out to join): her own course, round the islands
        const w = s.war; if (!w.wr || w.wrT <= 0 || w.wi >= w.wr.length) { w.wr = route(s.x, s.z, L.x, L.z); w.wi = 0; w.wrT = 90; }
        while (w.wi < w.wr.length - 1 && Math.hypot(w.wr[w.wi].x - s.x, w.wr[w.wi].z - s.z) < 300) w.wi++;
        return { x: w.wr[w.wi].x, z: w.wr[w.wi].z, want: 26 };
      }
      const lv = L.speed || 0;
      return { x: tx, z: tz, want: Math.max(5, Math.min(28, lv + (d - 40) * 0.05)) };
    }
    function unstick(s) { const q = s.war && s.war.q; if (!q) return; if (s === lead(q)) { q.route = null; } s.war.wr = null; }

    // ---------- the game's hooks ----------
    function tick(dt) {
      W.t += dt;
      for (const s of ships) if (s.war.wrT > 0) s.war.wrT -= dt;
      updateLosses(dt); moveSquadrons(dt); updateHolds(dt); watchStuck(dt);
      if ((planT -= dt) <= 0) { planT = PLAN_S; plan(); }
    }
    const owner = n => (W.isl[n] && W.isl[n].o) || null;
    // what the chart and the war panel show
    function view() {
      const isl = {}; for (const n in W.isl) { const e = W.isl[n]; isl[n] = [e.o || 0, e.c || 0, Math.round(e.h)]; }
      return {
        isl,
        sq: SQ.map(q => { const p = posOf(q), I = q.task && byName[q.task.isl]; return [q.side, q.name, q.st, q.task ? q.task.k : 0, q.task ? q.task.isl : 0, alive(q).length, q.ships.length, Math.round(p.x), Math.round(p.z), q.st === 'refit' ? Math.round(q.t) : 0, I ? Math.round(I.x) : 0, I ? Math.round(I.z) : 0]; }),
        news: W.news.slice(0, 8),
      };
    }
    // a save: the holds, each squadron's orders and every ship's whereabouts
    function save() {
      return { v: 1, t: Math.round(W.t), isl: view().isl, news: W.news, sq: SQ.map(q => [q.st, q.task, Math.round(q.t), q.spin, q.at]),
        sh: ships.map(s => [r1(s.x), r1(s.z), Math.round((s.heading || 0) * 100) / 100, Math.round(s.hp || 0), live(s) ? 1 : 0, Math.round(s.war.back || 0)]) };
    }
    function load(d) {
      if (!d || d.v !== 1) return false;
      try {
        W.t = +d.t || 0; if (Array.isArray(d.news)) W.news = d.news.slice(0, 12);
        for (const n in d.isl) if (W.isl[n] && !isHome(n)) { const [o, c, h] = d.isl[n]; W.isl[n] = { o: SIDES.includes(o) ? o : null, c: SIDES.includes(c) ? c : null, h: Math.max(0, Math.min(HOLD_CAP, +h || 0)) }; }
        (d.sq || []).forEach((a, i) => { const q = SQ[i]; if (!q || !Array.isArray(a)) return; q.st = ['idle', 'sail', 'siege', 'guard', 'refit'].includes(a[0]) ? a[0] : 'idle'; q.task = a[1] && byName[a[1].isl] ? a[1] : null; if (!q.task && q.st !== 'refit') q.st = 'idle'; q.t = +a[2] || 0; q.spin = a[3] === -1 ? -1 : 1; q.at = byName[a[4]] ? a[4] : homes[q.side]; q.route = null; });
        (d.sh || []).forEach((a, i) => { const s = ships[i]; if (!s || !Array.isArray(a)) return;
          if (a[4] && Number.isFinite(a[0]) && Number.isFinite(a[1]) && sea(a[0], a[1], s)) { Object.assign(s, { x: a[0], z: a[1], heading: +a[2] || 0, hp: Math.max(1, Math.min(s.maxHp, +a[3] || s.maxHp)), state: 'patrol', speed: 6, sinkT: 0 }); revive(s); }
          else if (!a[4]) { s.state = 'gone'; s.war.back = +a[5] || SHIP_BACK_S; s.hp = 0; }
        });
        planT = 2; return true;
      } catch (e) { return false; }
    }
    function start() { for (const q of SQ) q.ships.forEach(s => spawnAt(s, q.side)); planT = 1; }
    const escaping = s => !!(s.war && s.war.escT > 0);
    return { tick, goal, unstick, clearLine, escaping, pressure, owner, view, save, load, start, W, SQ, route, isHome, _plan: plan };
  }
  const api = { createWarCore, SIDES, FOE, SIDE_NAME, TAKE_AT, FIRM };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.WarCore = api;
})(typeof window !== 'undefined' ? window : this);
