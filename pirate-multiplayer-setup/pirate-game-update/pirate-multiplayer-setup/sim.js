// Authoritative world simulation: bandits on land and Blackwater raider ships at sea.
// The server is the only place these run. Browsers send what their player did
// (hit a bandit, hit a raider) and render the snapshots the server sends back.
'use strict';
const W = require('./world');
const { createMonsters } = require('./monsters');
const { createWarCore } = require('./public/war-core');

const BST = ['idle', 'chase', 'dead', 'gone'];
const RST = ['patrol', 'attack', 'sinking', 'gone'];
const angDiff = (a, b) => ((b - a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
const angLerp = (a, b, t) => a + angDiff(a, b) * t;
const r1 = v => Math.round(v * 10) / 10, r2 = v => Math.round(v * 100) / 100;

function createSim({ sendTo, broadcast, adminOk = () => true, hornOwns = () => false, warNews = () => {}, env }) {
  // ---------- state ----------
  const bandits = W.BANDIT_SPAWNS.map(s => ({
    name: s.name, home: s.home, post: s.post || s.home, x: s.x, z: s.z, facing: s.facing, british: !!s.british, bw: /Blackwater/.test(s.name || ''),
    postF: s.facing, hp: 50, max: 50, state: 'idle', atkT: 0, slashT: 0, hitAt: 0, target: null, victim: null, wait: Math.random() * 3, deadT: 0,
  }));
  const raiders = W.RAIDER_SPAWNS.map(s => ({
    home: s.home, T: s.T, galleon: s.galleon, maxHp: s.maxHp, baseHp: s.maxHp, raid: !!s.raid, british: !!s.british, war: s.war ? { side: s.war.side, sq: s.war.sq } : null, hostile: false, leaving: false, leaveT: 0,
    x: s.home.x, z: s.home.z, heading: 0, speed: 10, steer: 0, hp: s.maxHp, state: s.raid ? 'gone' : 'patrol',
    reload: { 1: 0, '-1': 0 }, wpt: null, blockT: 0, sinkT: 0, respawnT: 0, target: null, heldBy: null, lastHitBy: null, lastHitKr: false,
  }));

  // ---------- the Blackwater raid ----------
  // Every 5 minutes (while anyone is online) there's a 5% chance the Blackwater fleet sails out of Fort Blackwater.
  // Waves of raid ships come, each bigger than the last; every raider at sea turns more savage; and the Blackwater
  // Beast breaks out of its pen and hunts every ship that doesn't fly the Blackwater flag. After 8 minutes it's over.
  // Raids come in tiers: veteran (x1.8 hull) and dread (x2.6) raids send a Blackwater flagship (x2.5 more) with every
  // other wave from the third on. Every ship sunk in a raid counts toward the raid leaderboard; the top captain earns a
  // purse when it ends.
  const RAID = { on: false, t: 0, dur: 480, rollT: 300, wave: 0, waveT: 0, tier: 1, mul: 1, kills: new Map() };
  const RAID_BEST = new Map();   // captain -> most ships sunk in one raid (while the server runs)
  let PLS = new Map();
  const raidList = () => [...RAID.kills.values()].sort((a, b) => b.n - a.n).slice(0, 5).map(k => [k.name, k.n]);
  const bestList = () => [...RAID_BEST].sort((a, b) => b[1] - a[1]).slice(0, 5);
  // ---------- the Crown's standing ----------
  // The British only fight captains the Crown is hostile to: ones whose own game says they're wanted (presence cw), or
  // ones the server has seen strike a British soldier or ship in the last six minutes.
  const CROWN_MS = 6 * 60000;
  const crownFoe = q => !!(q && ((q.p && q.p.cw === 1) || (q.crownT || 0) > Date.now()));
  const crownOffend = q => { if (q) q.crownT = Date.now() + CROWN_MS; };
  // ---------- which side a captain sails for ----------
  // Presence fc: 1 sworn to the Royal Navy, 2 sworn to Blackwater. Blackwater's ships, soldiers and guns leave their own
  // sworn captains be, unless one has struck at Blackwater lately (presence bh, or seen here in the last six minutes).
  // The British fire on Blackwater's sworn captains at sea; the war's squadrons only fight the other side's captains (and
  // anyone who has struck at them), and leave the unsworn to their trade.
  const sworn = q => q && q.p ? (q.p.fc === 1 ? 'navy' : q.p.fc === 2 ? 'brethren' : null) : null;
  const bwFoe = q => !!(q && ((q.p && q.p.bh === 1) || (q.bwT || 0) > Date.now()));
  const bwOffend = q => { if (q) q.bwT = Date.now() + CROWN_MS; };
  const bwFriend = q => sworn(q) === 'brethren' && !bwFoe(q);
  function shipHates(r, q) {   // does this ship fire on this captain at sea?
    if (r.british) return crownFoe(q) || sworn(q) === 'brethren';
    if (bwFriend(q)) return false;
    return r.war ? sworn(q) === 'navy' || bwFoe(q) : true;
  }
  const landHates = (b, q) => b.british ? crownFoe(q) : b.bw ? !bwFriend(q) : true;
  // Royal Navy and Blackwater ships fight each other: shots between them land a moment later (the server decides)
  const PEND = []; let CLK = 0;   // (on the simulation's own clock)
  const FBATS = W.SITES.filter(S => S.kind === 'fort').map(S => ({ S: { x: S.x, z: S.z, home: (W.BANDIT_SPAWNS.find(b => b.name === S.name) || {}).home || { x: S.x, z: S.z } }, brit: !!S.british, cd: 3 }));
  // players: Map id -> { p: presence } (filled by the relay)
  const footTargets = players => [...players].filter(([, q]) => q.p && q.p.md === 1 && typeof q.p.x === 'number');
  const shipTargets = players => [...players].filter(([, q]) => q.p && q.p.sh && q.p.sh.a === 1);

  // ---------- bandits ----------
  function walkMove(b, mx, mz) {
    const ok = W.walkable, nx = b.x + mx, nz = b.z + mz;
    if (ok(nx, nz)) { b.x = nx; b.z = nz; }
    else if (ok(nx, b.z)) b.x = nx;
    else if (ok(b.x, nz)) b.z = nz;
    for (const c of W.campColliders) {   // tents and campfire
      const dx = b.x - c.x, dz = b.z - c.z, d = Math.hypot(dx, dz), min = c.r + 0.45;
      if (d < min && d > 1e-4) { const px = c.x + dx / d * min, pz = c.z + dz / d * min; if (ok(px, pz)) { b.x = px; b.z = pz; } }
    }
  }
  function updateBandits(dt, players) {
    const foot = footTargets(players);
    for (const b of bandits) {
      if (b.state === 'gone') {
        b.deadT -= dt; if (b.deadT > 0) continue;
        b.state = 'idle'; b.hp = b.max; b.x = b.post.x; b.z = b.post.z; b.target = null;
      }
      if (b.state === 'dead') { b.deadT += dt; if (b.deadT > 6) { b.state = 'gone'; b.deadT = 150; } continue; }
      // nearest player on foot
      let tg = null, d = 1e9;
      for (const [id, q] of foot) { if (!landHates(b, q)) continue; const dd = Math.hypot(q.p.x - b.x, q.p.z - b.z); if (dd < d) { d = dd; tg = { id, x: q.p.x, z: q.p.z }; } }
      const can = !!tg;
      if (b.state === 'idle' && can && d < 24) b.state = 'chase';
      if (b.state === 'chase' && (!can || d > 45)) b.state = 'idle';
      let tx, tz, want = 0;
      if (b.state === 'chase') {
        tx = tg.x; tz = tg.z;
        if (d > 1.7) want = 4.6;
        else {
          b.facing = angLerp(b.facing, Math.atan2(tg.x - b.x, tg.z - b.z), Math.min(1, dt * 10));
          b.atkT -= dt;
          if (b.atkT <= 0 && b.slashT <= 0) { b.slashT = 0.4; b.hitAt = 0.2; b.atkT = 1.2 + Math.random() * 0.5; b.victim = tg.id; }
        }
      } else if (b.british && Math.hypot(b.post.x - b.x, b.post.z - b.z) > 0.8) { tx = b.post.x; tz = b.post.z; want = 1.6; }   // a redcoat back to his post
      else if (b.british) { b.facing = angLerp(b.facing, b.postF, Math.min(1, dt * 3)); }   // and standing to attention there
      else if (!b.target || Math.hypot(b.target.x - b.x, b.target.z - b.z) < 0.8) {
        b.wait -= dt;
        if (b.wait <= 0) { const a = Math.random() * 6.28, r = Math.random() * 10; b.target = { x: b.post.x + Math.cos(a) * r, z: b.post.z + Math.sin(a) * r }; b.wait = 2 + Math.random() * 4; }
      } else { tx = b.target.x; tz = b.target.z; want = 1.6; }
      if (want > 0 && tx !== undefined) {
        b.facing = angLerp(b.facing, Math.atan2(tx - b.x, tz - b.z), Math.min(1, dt * 8));
        const ox = b.x, oz = b.z;
        walkMove(b, Math.sin(b.facing) * want * dt, Math.cos(b.facing) * want * dt);
        if (b.state !== 'chase' && Math.hypot(b.x - ox, b.z - oz) < want * dt * 0.2) b.target = null;
      }
      if (b.slashT > 0) {
        b.slashT -= dt;
        if (b.hitAt > 0) {
          b.hitAt -= dt;
          if (b.hitAt <= 0 && b.victim) {
            const v = players.get(b.victim);
            if (v && v.p && v.p.md === 1 && Math.hypot(v.p.x - b.x, v.p.z - b.z) < 2.5) sendTo(b.victim, 'bhit', { to: b.victim, dmg: 9 + Math.floor(Math.random() * 5) });
          }
        }
      }
    }
  }
  const bigOk = (players, from, big) => { const q = players && players.get(from); return !!(big && q && (q.acct || '').toLowerCase() === 'bob3' && q.p && q.p.sw === 'twig'); };   // Monke's great gun (admin only)
  function hitBandit(i, dmg, from, players, big) {
    const b = bandits[i], q = players.get(from);
    if (!b || b.state === 'dead' || b.state === 'gone' || !q || !q.p) return;
    if (Math.hypot(q.p.x - b.x, q.p.z - b.z) > 70) return;   // cutlass reach or pistol range (60), plus lag slack
    if (b.british) crownOffend(q);   // strike a redcoat and the whole Crown turns on ye
    if (b.bw) bwOffend(q);           // (or a Blackwater man, and Blackwater won't forget it either)
    b.hp -= Math.max(0, Math.min(bigOk(players, from, big) ? 1000 : 80, +dmg || 0)); b.state = 'chase';
    if (b.hp <= 0) { b.hp = 0; b.state = 'dead'; b.deadT = 0; b.slashT = 0; }
  }

  // ---------- raiders ----------
  function raiderWaypoint(r) {
    for (let i = 0; i < 40; i++) { const a = Math.random() * 6.28, d = (600 + Math.random() * 1800) * 1.6, x = r.x + Math.sin(a) * d, z = r.z + Math.cos(a) * d; if (W.raidSea(x, z)) { r.wpt = { x, z }; return; } }
    r.wpt = { x: r.home.x, z: r.home.z };
  }
  function spawnBritish(r) {
    const I = W.ISLANDS[22]; let placed = false;
    for (let j = 0; j < 100 && !placed; j++) { const a = Math.random() * Math.PI * 2, d = I.r * (1.38 + Math.random() * 0.28), x = I.c.x + Math.cos(a) * d, z = I.c.y + Math.sin(a) * d; if (W.raidSea(x, z) && !W.blockedAt(r.T, x, z, 0)) { r.x = x; r.z = z; placed = true; } }
    if (!placed) { const a = Math.random() * Math.PI * 2, d = I.r * 1.55; r.x = I.c.x + Math.cos(a) * d; r.z = I.c.y + Math.sin(a) * d; }
    britishWaypoint(r); r.heading = Math.atan2(I.c.x - r.x, I.c.y - r.z); r.speed = 11; r.steer = 0; r.hp = r.maxHp; r.state = 'patrol'; r.sinkT = 0; r.hostile = false;
    r.target = null; r.heldBy = null; r.lastHitBy = null; r.lastHitKr = false;
  }
  function britishWaypoint(r) {
    const I = W.ISLANDS[22], a = Math.random() * Math.PI * 2, d = I.r * (1.45 + Math.random() * 0.9);
    r.wpt = { x: I.c.x + Math.cos(a) * d, z: I.c.y + Math.sin(a) * d };
  }
  function spawnRaider(r, players) {
    const pts = [...players.values()].filter(q => q.p && typeof q.p.x === 'number').map(q => q.p);
    let ok = false;
    for (let i = 0; i < 60 && !ok; i++) {
      // half in the old home waters, half within a few km of a player, so raiders still find ye on the wider sea
      if (i % 2 || !pts.length) { r.x = (Math.random() - 0.5) * 9000 * W.SPREAD; r.z = (Math.random() - 0.5) * 9000 * W.SPREAD; }
      else { const p = pts[Math.floor(Math.random() * pts.length)], a = Math.random() * 6.28, d = 1400 + Math.random() * 3200; r.x = p.x + Math.sin(a) * d; r.z = p.z + Math.cos(a) * d; }
      ok = W.raidSea(r.x, r.z) && pts.every(p => Math.hypot(r.x - p.x, r.z - p.z) > 1000) && !W.blockedAt(r.T, r.x, r.z, 0);
    }
    if (!ok) for (let i = 0; i < 40; i++) { const a = Math.random() * 6.28; r.x = r.home.x + Math.cos(a) * 350; r.z = r.home.z + Math.sin(a) * 350; if (!W.blockedAt(r.T, r.x, r.z, 0)) break; }
    raiderWaypoint(r);
    r.heading = Math.random() * 6.28; r.speed = 10; r.steer = 0; r.hp = r.maxHp; r.state = 'patrol'; r.sinkT = 0;
    r.target = null; r.heldBy = null; r.lastHitBy = null; r.lastHitKr = false;
  }
  // a raid ship comes over the horizon, a mile or so from a captain who's at sea (or anyone, or else Skull Isle)
  function spawnRaidShip(r, players) {
    const all = [...players.values()].filter(q => q.p && typeof q.p.x === 'number'), sea = all.filter(q => q.p.sh && q.p.sh.a === 1);
    const pts = (sea.length ? sea.map(q => q.p.sh) : all.map(q => q.p));
    let ok = false;
    for (let i = 0; i < 80 && !ok && pts.length; i++) {
      const p = pts[Math.floor(Math.random() * pts.length)], a = Math.random() * 6.28, d = 1300 + Math.random() * 1100; r.x = p.x + Math.sin(a) * d; r.z = p.z + Math.cos(a) * d;
      ok = W.raidSea(r.x, r.z) && all.every(q => Math.hypot(r.x - q.p.x, r.z - q.p.z) > 900) && !W.blockedAt(r.T, r.x, r.z, 0);
    }
    if (!ok) for (let i = 0; i < 60; i++) { const a = Math.random() * 6.28; r.x = r.home.x + Math.cos(a) * 300; r.z = r.home.z + Math.sin(a) * 300; if (W.raidSea(r.x, r.z) && !W.blockedAt(r.T, r.x, r.z, 0)) break; }
    raiderWaypoint(r);
    r.heading = Math.random() * 6.28; r.speed = 18; r.steer = 0; r.hp = r.maxHp; r.state = 'patrol'; r.sinkT = 0; r.leaving = false; r.leaveT = 0;
    r.target = null; r.heldBy = null; r.lastHitBy = null; r.lastHitKr = false;
  }
  function raidStart(tier = 1) {
    if (RAID.on) return;
    const mul = [1, 1.8, 2.6][tier - 1] || 1;
    Object.assign(RAID, { on: true, t: 0, wave: 0, waveT: 4, tier, mul, kills: new Map() });
    for (const r of raiders) if (r.raid) { r.maxHp = Math.round(r.baseHp * mul); r.sub = false; }
    monsters.beastRelease();
    broadcast('raid', { on: 1, dur: RAID.dur, tier });
    broadcast('raidtier', { tier, mul });
    console.log('*** Blackwater raid begins');
  }
  function raidEnd() {
    if (!RAID.on) return;
    RAID.on = false; RAID.rollT = 300;
    for (const r of raiders) if (r.raid) { if (r.state === 'patrol' || r.state === 'attack') { r.leaving = true; r.leaveT = 0; } else if (r.state === 'gone') r.respawnT = Infinity; }
    monsters.beastRecall();
    for (const r of raiders) if (r.raid) { r.maxHp = r.baseHp; r.sub = false; }
    const list = raidList();
    for (const [name, n] of list) if (n > (RAID_BEST.get(name) || 0)) RAID_BEST.set(name, n);
    let top = null; for (const [id, k] of RAID.kills) if (!top || k.n > top.n) top = { id, ...k };
    if (top && top.n > 0) sendTo(top.id, 'raidwin', { gold: 5000 * RAID.tier, n: top.n });
    broadcast('raidboard', { list, best: bestList(), final: 1, tier: RAID.tier });
    broadcast('raidtier', { tier: 1, mul: 1 });
    broadcast('raid', { on: 0 });
    console.log('*** Blackwater raid over');
  }
  function updateRaid(dt, players) {
    if (!RAID.on) {
      if (!players.size) return;
      RAID.rollT -= dt; if (RAID.rollT <= 0) { RAID.rollT = 300; if (Math.random() < 0.05) { const q = Math.random(); raidStart(q < 0.7 ? 1 : q < 0.95 ? 2 : 3); } }
      return;
    }
    RAID.t += dt; RAID.waveT -= dt;
    if (RAID.waveT <= 0) {   // each wave is bigger than the last: 2 ships, then 3, then 4...
      RAID.wave++; RAID.waveT = 40; let n = 1 + RAID.wave, sent = 0;
      const flag = RAID.tier >= 2 && RAID.wave >= 3 && RAID.wave % 2 === 1;
      for (const r of raiders) if (n > 0 && r.raid && r.state === 'gone' && r.respawnT === Infinity) { r.respawnT = Math.random() * 8; n--; sent++;
        if (flag && r.galleon && !r.sub) { r.sub = true; r.maxHp = Math.round(r.baseHp * RAID.mul * 2.5); broadcast('raidsub', { i: raiders.indexOf(r), mul: RAID.mul }); } }
      if (sent) broadcast('raidwave', { w: RAID.wave, n: sent });
    }
    if (RAID.t >= RAID.dur || !players.size) raidEnd();
  }
  function updateRaiders(dt, players) {
    const ships = shipTargets(players);
    for (const r of raiders) {
      for (const k in r.reload) r.reload[k] = Math.max(0, r.reload[k] - dt);
      if (r.state === 'gone' && r.war) continue;   // the war rebuilds its own ships
      if (r.state === 'gone') { r.respawnT -= dt; if (r.respawnT <= 0) { if (r.raid) spawnRaidShip(r, players); else if (r.british) spawnBritish(r); else spawnRaider(r, players); } continue; }
      if (r.state === 'sinking') { r.sinkT += dt; if (r.sinkT > 8) { r.state = 'gone'; r.respawnT = r.raid ? (RAID.on ? 20 + Math.random() * 20 : Infinity) : 200; } continue; }   // in a raid, sunk raid ships are soon replaced
      if (r.leaving) {   // the raid is over: the fleet sails off over the horizon
        r.leaveT += dt; r.state = 'patrol'; r.target = null;
        if (!r.wpt || Math.hypot(r.wpt.x - r.x, r.wpt.z - r.z) < 120) { if (r.british) britishWaypoint(r); else raiderWaypoint(r); }
        if (r.leaveT > 45) { r.state = 'gone'; r.respawnT = Infinity; r.leaving = false; continue; }
      }
      // nearest player ship that is crewed (someone sailing, on deck or below deck)
      let tg = null, td = 1e9;
      for (const [id, q] of ships) { if (!shipHates(r, q)) continue; const dd = Math.hypot(q.p.sh.x - r.x, q.p.sh.z - r.z); if (dd < td) { td = dd; tg = { id, x: q.p.sh.x, z: q.p.sh.z }; } }
      for (const [id, q] of players) if (shipHates(r, q) && q.p && (q.p.swm === 1 || q.p.wwk === 1 || q.p.rid >= 1) && !(q.p.sh && q.p.sh.a === 1) && typeof q.p.x === 'number') { const dd = Math.hypot(q.p.x - r.x, q.p.z - r.z); if (dd < td) { td = dd; tg = { id, x: q.p.x, z: q.p.z, swim: true }; } }   // a captain in the water is fair game too
      let desired = r.heading, want = 14;
      // in a raid every Blackwater ship is out for blood: they spot ye from much further, sail harder and reload faster.
      // The raid fleet itself hunts down any ship at sea, wherever she is.
      const fury = RAID.on && !r.leaving && !r.war, sight = r.leaving ? 0 : r.war ? (r.target ? 1400 : 900) : r.raid ? 6000 : fury ? 2000 : 1000;   // (the war's ships have islands to take: they won't chase ye far)
      // the other fleet: a Royal Navy ship goes for any Blackwater ship nearby (before any captain); a Blackwater ship for
      // a Royal Navy one, if it's nearer than the captain it's after
      let nf = null, nd = 1e9;
      if (r.war && war.escaping(r)) tg = null;   // standing out to sea, clear of the shallows she ran into
      else if (!r.leaving && !r.heldBy) for (const o of raiders) { if (o === r || (o.state !== 'patrol' && o.state !== 'attack') || !!o.british === !!r.british || o.leaving || o.heldBy) continue; const d = Math.hypot(o.x - r.x, o.z - r.z); if (d < nd) { nd = d; nf = o; } }
      if (nf && nd < (r.war ? 1500 : r.british ? 1200 : 800) && (r.british || r.war || !tg || td >= sight || nd < td) && war.clearLine(r.x, r.z, nf.x, nf.z)) { tg = { npc: nf, x: nf.x, z: nf.z }; td = nd; }   // (not across an island: they'd only run aground)
      if (tg && tg.npc) {
        r.state = 'attack'; r.target = null;
        const tdx = tg.x - r.x, tdz = tg.z - r.z, b = Math.atan2(tdx, tdz);
        if (td > 180) { desired = b; want = 30; }   // close to a cable's length, then turn to bring the guns round
        else { const a1 = b + Math.PI / 2, a2 = b - Math.PI / 2; desired = Math.abs(angDiff(r.heading, a1)) < Math.abs(angDiff(r.heading, a2)) ? a1 : a2; want = 22; }
        if (td < 260) {
          const fwdDot = (tdx * Math.sin(r.heading) + tdz * Math.cos(r.heading)) / td, side = tdx * Math.cos(r.heading) - tdz * Math.sin(r.heading) > 0 ? 1 : -1;
          if (Math.abs(fwdDot) < 0.45 && r.reload[side] <= 0) {
            r.reload[side] = 3.2 + Math.random() * 1.5; broadcast('rfire', { i: raiders.indexOf(r), s: side, f: raiders.indexOf(tg.npc) });
            if (Math.random() < 0.75) PEND.push({ at: CLK + 0.6 + td / 120, tgt: tg.npc, dmg: Math.round((r.galleon ? 70 : 40) * (0.6 + Math.random() * 0.4)) });
          }
        }
      } else if (tg && td < sight) {
        r.state = 'attack'; r.target = tg.id;
        const tdx = tg.x - r.x, tdz = tg.z - r.z, b = Math.atan2(tdx, tdz);
        if (td > 260) { desired = b; want = fury ? 42 : 34; }
        else { const a1 = b + Math.PI / 2, a2 = b - Math.PI / 2; desired = Math.abs(angDiff(r.heading, a1)) < Math.abs(angDiff(r.heading, a2)) ? a1 : a2; want = fury ? 32 : 26; }
        if (td < 240) {
          const fwdDot = (tdx * Math.sin(r.heading) + tdz * Math.cos(r.heading)) / td;
          const side = tdx * Math.cos(r.heading) - tdz * Math.sin(r.heading) > 0 ? 1 : -1;
          if (Math.abs(fwdDot) < (fury ? 0.5 : 0.4) && r.reload[side] <= 0) { r.reload[side] = fury ? 2.2 + Math.random() * 1 : 3.5 + Math.random() * 1.5; broadcast('rfire', { i: raiders.indexOf(r), s: side }); }
        }
      } else if (r.war) {   // the war's orders: where her squadron is bound, and her place in it
        r.state = 'patrol'; r.target = null;
        const g = war.goal(r); if (g) { desired = Math.atan2(g.x - r.x, g.z - r.z); want = g.want; } else want = 0;
      } else {
        r.state = 'patrol'; r.target = null;
        if (!r.wpt || Math.hypot(r.wpt.x - r.x, r.wpt.z - r.z) < 120) { if (r.british) britishWaypoint(r); else raiderWaypoint(r); }
        desired = Math.atan2(r.wpt.x - r.x, r.wpt.z - r.z); want = r.leaving ? 30 : r.raid ? 24 : r.galleon ? 11 : 14;
      }
      if (r.heldBy) { if (r.heldBy !== 'kraken' && !players.has(r.heldBy)) r.heldBy = null; else { desired = r.heading; want = 0; r.speed = 0; } }   // a kraken has her
      const diff = angDiff(r.heading, desired), nh = r.heading + Math.max(-0.45 * dt, Math.min(0.45 * dt, diff));
      r.steer += (Math.sign(diff) * Math.min(1, Math.abs(diff)) - r.steer) * Math.min(1, dt * 2);
      r.speed += (want - r.speed) * Math.min(1, dt * 0.4);
      const nx = r.x + Math.sin(nh) * r.speed * dt, nz = r.z + Math.cos(nh) * r.speed * dt;
      if (W.blockedAt(r.T, nx, nz, nh)) { r.heading += 0.9 * dt; r.speed *= 0.6; r.blockT += dt; if (r.blockT > 4) { r.blockT = 0; if (r.war) war.unstick(r); else raiderWaypoint(r); } }
      else { r.heading = nh; r.x = nx; r.z = nz; }
    }
  }
  function hitRaider(i, dmg, kr, from, players, elKill, big) {
    const r = raiders[i], q = players.get(from);
    if (!r || (r.state !== 'patrol' && r.state !== 'attack') || !q || !q.p) return;
    const px = q.p.sh ? q.p.sh.x : q.p.x, pz = q.p.sh ? q.p.sh.z : q.p.z;
    const el = Array.isArray(q.p.el) ? q.p.el : null;   // their Elder Serpent bites too
    if (Math.min(Math.hypot(px - r.x, pz - r.z), Math.hypot(q.p.x - r.x, q.p.z - r.z), el ? Math.hypot(el[0] - r.x, el[1] - r.z) : 1e9) > (bigOk(players, from, big) ? 1700 : 1000)) return;   // cannon, kraken or serpent range (Monke's great gun reaches further)
    // the Elder Serpent sinks any ship in one bite (only the horn's owner has one, and he must be right there)
    if (elKill && el && hornOwns(q) && Math.hypot(el[0] - r.x, el[1] - r.z) < 700) r.hp = 0;
    else r.hp -= Math.max(0, Math.min(bigOk(players, from, big) ? 1000 : 60, +dmg || 0));
    r.lastHitBy = from; r.lastHitKr = !!kr; if (r.british) crownOffend(q); else bwOffend(q);
    if (r.hp <= 0) sinkRaider(r, from, r.lastHitKr);
  }
  function sinkRaider(r, by, kr, npc) {
    if (r.state === 'sinking' || r.state === 'gone') return;
    r.hp = 0; r.state = 'sinking'; r.sinkT = 0; r.heldBy = null;
    broadcast('rsunk', { i: raiders.indexOf(r), by, kr: kr ? 1 : 0, gal: r.galleon ? 1 : 0, brit: r.british ? 1 : 0, npc: npc ? 1 : 0, war: r.war ? 1 : 0 });
    if (RAID.on && by && PLS.has(by)) { const k = RAID.kills.get(by) || { name: PLS.get(by).name, n: 0 }; k.n++; RAID.kills.set(by, k); broadcast('raidboard', { list: raidList(), best: bestList(), tier: RAID.tier }); }
  }

  function updateFleetFight(dt) {
    CLK += dt; const now = CLK;
    for (let i = PEND.length - 1; i >= 0; i--) { const h = PEND[i]; if (h.at > now) continue; PEND.splice(i, 1);
      const t = h.tgt; if (t.state !== 'patrol' && t.state !== 'attack') continue;
      t.hp -= h.dmg; t.lastHitBy = null; if (t.hp <= 0) sinkRaider(t, null, false, true); }
    // the batteries: while any of its garrison stands, Crown's Reach fires on Blackwater ships within 520 m of the fort,
    // and Fort Blackwater on the Royal Navy's
    for (const B of FBATS) {
      if ((B.cd -= dt) > 0) continue;
      B.cd = 1;
      if (!bandits.some(b => b.home.x === B.S.home.x && b.home.z === B.S.home.z && b.state !== 'dead' && b.state !== 'gone')) continue;
      let best = null, bd = 520; for (const r of raiders) { if (!!r.british === B.brit || (r.state !== 'patrol' && r.state !== 'attack')) continue; const d = Math.hypot(r.x - B.S.x, r.z - B.S.z); if (d < bd) { bd = d; best = r; } }
      if (!best) continue;
      B.cd = 4 + Math.random() * 2; broadcast('ffire', { i: raiders.indexOf(best), x: Math.round(best.x), z: Math.round(best.z), bw: B.brit ? 0 : 1 });
      if (Math.random() < 0.7) PEND.push({ at: now + 3, tgt: best, dmg: 30 });
    }
  }
  raiders.forEach(r => { if (r.war) return; if (r.raid) r.respawnT = Infinity; else if (r.british) spawnBritish(r); else spawnRaider(r, new Map()); });
  // ---------- the war for the islands (public/war-core.js decides; these ships do the sailing and fighting) ----------
  const war = createWarCore({
    isles: W.warIsles(), homes: W.WAR_HOMES, obstacles: W.warObstacles(), ships: raiders.filter(r => r.war),
    sea: (x, z, r) => W.raidSea(x, z) && !(r && W.blockedAt(r.T, x, z, 0)),
    revive: r => { r.heldBy = null; r.lastHitBy = null; r.lastHitKr = false; r.leaving = false; r.blockT = 0; r.reload = { 1: 0, '-1': 0 }; },
    emit: (kind, d) => { broadcast('warnews', Object.assign({ k: kind }, d)); warNews(kind, d); },
    hidden: (x, z) => ![...PLS.values()].some(q => q.p && typeof q.p.x === 'number' && Math.hypot(q.p.x - x, q.p.z - z) < 2500),
  });
  war.start();
  // the Kraken and the sea serpents, shared by everyone
  const monsters = createMonsters({ sendTo, broadcast, raiders, sinkRaider, adminOk, hornOwns, env });

  // ---------- public API ----------
  return {
    tick(dt, players) { PLS = players; updateRaid(dt, players); updateBandits(dt, players); updateRaiders(dt, players); updateFleetFight(dt); war.tick(dt); monsters.tick(dt, players); },
    warView: () => war.view(), warSave: () => war.save(), warLoad: d => war.load(d),
    warPressure: (isl, side, amt, who) => war.pressure(isl, side, amt, who),
    raidAdmin(cmd) { if (cmd === 'start') raidStart(1); else if (cmd === 'start2') raidStart(2); else if (cmd === 'start3') raidStart(3); else if (cmd === 'stop') raidEnd(); },
    raidInfo() { return { tier: RAID.on ? RAID.tier : 1, mul: RAID.on ? RAID.mul : 1, subs: raiders.map((r, i) => r.sub ? i : -1).filter(i => i >= 0), list: raidList(), best: bestList() }; },
    snapshot() {
      return {
        bsnap: bandits.map((b, i) => [i, r1(b.x), r1(b.z), r2(b.facing), Math.max(0, Math.round(b.hp)), BST.indexOf(b.state), b.slashT > 0 ? 1 : 0]),
        rsnap: raiders.map((r, i) => [i, r1(r.x), r1(r.z), r2(r.heading), Math.max(0, Math.round(r.hp)), RST.indexOf(r.state), r1(r.speed), r2(r.steer), r.target || 0]),
        ...monsters.snapshot(),
        raid: { on: RAID.on ? 1 : 0, left: RAID.on ? Math.max(0, Math.round(RAID.dur - RAID.t)) : 0, w: RAID.wave },
      };
    },
    // events from a browser; returns true if the sim consumed the topic
    handle(from, topic, d, players) {
      if (monsters.handle(from, topic, d, players)) return true;
      if (!d || typeof d !== 'object') return topic === 'bdmg' || topic === 'rdmg' || topic === 'rhold';
      if (topic === 'bdmg') { hitBandit(d.i | 0, d.dmg, from, players, d.big); return true; }
      if (topic === 'rdmg') { hitRaider(d.i | 0, d.dmg, d.kr, from, players, !!d.el, d.big); return true; }
      if (topic === 'rhold') { const r = raiders[d.i | 0]; if (r) { if (d.on && (r.state === 'patrol' || r.state === 'attack')) r.heldBy = from; else if (r.heldBy === from) r.heldBy = null; } return true; }
      return false;
    },
    removePlayer(id) { monsters.removePlayer(id); for (const r of raiders) if (r.heldBy === id) r.heldBy = null; for (const b of bandits) if (b.victim === id) b.victim = null; },
    _state: { bandits, raiders, monsters: monsters._state, RAID, PEND, war },
  };
}

module.exports = { createSim, BST, RST };
