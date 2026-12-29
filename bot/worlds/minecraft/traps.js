// Trap spots: classify where a bot is stuck from the live geometry and its own state, try the remedy that fits the
// class (ranked by how well each remedy has done at that spot and that class before), and keep a registry of spots
// shared by every bot. Spots that keep trapping bots get a pathfinder step cost, so paths stop routing through them.
//
// Why (25 Dec analysis of 218 trap episodes, 124 h, 154 different spots since Dec 21):
// - ~90% of the hours had a free cell beside the bot (floor below, two open blocks above). The geometry was not closed;
//   the bot did not make the one-block move, or stood still with no reachable work and kept being flagged.
// - Spots rarely repeat, so per-spot block changes would not help; the class of the trap does.
// - A rejoin cured the "moves snap back" kind at once (runner, 6 h at -144,62,357, free 1 s after the 14:03 restart).
const fs = require('fs');
const path = require('path');
const { goals, Vec3 } = require('./body');
const T = require('../../agent/telemetry');

const FILE = path.join(__dirname, '..', '..', 'memory', 'traps.json');
const SIDES4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One registry for the swarm (all bots run in this process).
const REG = global.__trapRegistry || (global.__trapRegistry = (() => {
  let d = { spots: {}, classes: {} };
  try { d = Object.assign(d, JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch (_) {}
  let savedAt = 0;
  const save = (force) => { if (!force && Date.now() - savedAt < 30000) return; savedAt = Date.now(); try { fs.writeFileSync(FILE, JSON.stringify(d)); } catch (_) {} };
  return { d, save };
})());

const key = (dim, p) => `${dim}:${p.x},${p.y},${p.z}`;

module.exports = function makeTraps(body, sk, log) {
  const bot = body.bot;
  const trace = (s) => log(`  · trap: ${s}`);
  const open = (b) => !!b && b.boundingBox === 'empty' && !/lava|fire|web|powder_snow|sweet_berry/.test(b.name);
  const floor = (b) => !!b && b.boundingBox === 'block' && !/lava|magma|cactus|campfire/.test(b.name);

  // Where a step off the edge ends: not in lava, and not a fall it would hardly live through. It went 27 blocks down into
  // the lava sea with 8 pearls (life #747).
  const soft = (q) => {
    for (let d = 1; d < 60; d++) { const b = body.at(q.offset(0, -d, 0)); if (!b) return false; if (/lava|fire|magma/.test(b.name)) return false; if (/water/.test(b.name)) return true; if (b.boundingBox === 'block') return d - 4 < Math.max(1, (bot.health || 20) - 8); }
    return false;
  };

  // What kind of trap this is, from what is around the bot and its own state.
  function classify() {
    const e = bot.entity, f = body.pos.floored(), at = (dx, dy, dz) => body.at(f.offset(dx, dy, dz));
    const feet = at(0, 0, 0), inWater = !!e.isInWater, onGround = !!e.onGround;
    // Standing on top of a partial block (chest 0.875, slab, farmland, fence...): its cell is the one it stands in.
    const partial = feet && feet.boundingBox === 'block';
    const walk = [], step = [], drop = [];
    for (const [dx, dz] of SIDES4) {
      const q = f.offset(dx, 0, dz);
      if (floor(at(dx, -1, dz)) && open(at(dx, 0, dz)) && open(at(dx, 1, dz))) walk.push(q);
      else if (floor(at(dx, 0, dz)) && open(at(dx, 1, dz)) && open(at(dx, 2, dz)) && open(at(0, 2, 0))) step.push(q.offset(0, 1, 0));
      else if (open(at(dx, 0, dz)) && open(at(dx, 1, dz)) && open(at(dx, -1, dz)) && soft(q)) drop.push(q);
    }
    const picks = body.items().some((i) => /_pickaxe$/.test(i.name));
    const blocks = body.items().filter((i) => /^(dirt|cobblestone|cobbled_deepslate|netherrack|stone)$/.test(i.name)).reduce((a, i) => a + i.count, 0);
    const spot = REG.d.spots[key(body.dim, f)];
    // Moves that worked here and the bot was flagged again within minutes: not held by the blocks, held by its work.
    const purpose = !!spot && (spot.stepOk || 0) >= 2 && Date.now() - (spot.last || 0) < 1800000;
    const airborne = !onGround && !inWater;
    let cls;
    if (purpose) cls = 'purpose';
    else if (inWater && (walk.length || step.length)) cls = 'water-edge';
    else if (airborne && (walk.length || step.length)) cls = 'desync';
    else if (partial && (walk.length || step.length || drop.length)) cls = 'partial-block';
    else if (walk.length) cls = 'walkable';
    else if (step.length) cls = 'step-up';
    else if (drop.length) cls = 'drop';
    else cls = 'enclosed';
    return { cls, f, walk, step, drop, inWater, onGround, partial: partial ? feet.name : null, picks, blocks, under: at(0, -1, 0)?.name, vel: e.velocity.clone() };
  }

  // One block by hand: face the cell's centre and walk (jump for a step up). The pathfinder refuses some of these, and
  // a stale goal or a reflex once kept pulling it back; the controls are held here, nothing else steers.
  async function manualStep(q, jump) {
    const f0 = body.pos.floored();
    try { bot.pathfinder.setGoal(null); } catch (_) {}
    body.resettingLife = true;
    // Centre in its own column first: off by 0.2-0.4, the 0.6-wide box sits under the next column's ceiling and a step
    // up or a swim up goes nowhere (the water traps of 25 Dec).
    try {
      for (let i = 0; i < 20; i++) {
        const p = body.pos, cx = f0.x + 0.5 - p.x, cz = f0.z + 0.5 - p.z;
        if (Math.abs(cx) < 0.15 && Math.abs(cz) < 0.15) break;
        await bot.look(Math.atan2(-cx, -cz), 0, true); bot.setControlState('forward', true); await sleep(50);
      }
    } catch (_) {} finally { bot.setControlState('forward', false); }
    const keys = jump ? ['forward', 'jump'] : ['forward'];
    body.heldKeys = { keys, until: Date.now() + 2500 };
    try {
      for (let i = 0; i < 40; i++) {
        await bot.lookAt(new Vec3(q.x + 0.5, q.y + (jump ? 1.1 : 0.6), q.z + 0.5), true);
        for (const k of keys) bot.setControlState(k, true);
        await sleep(50);
        const p = body.pos;
        if (Math.abs(p.x - (q.x + 0.5)) < 0.35 && Math.abs(p.z - (q.z + 0.5)) < 0.35 && Math.abs(p.y - q.y) < 0.8) break;
      }
    } catch (_) {} finally { body.heldKeys = null; bot.clearControlStates(); body.resettingLife = false; }
    await sleep(150);
    return !body.pos.floored().equals(f0);
  }

  // Remedies per class, most likely first. Each returns true when the bot left its cell.
  const REMEDIES = {
    step: async (c) => { for (const q of [...c.step, ...c.walk]) if (await manualStep(q, c.step.includes(q) || !!c.partial || c.inWater)) return true; return false; },
    walk: async (c) => { for (const q of [...c.walk, ...c.step]) if (await manualStep(q, c.step.includes(q) || !!c.partial || c.inWater)) return true; return false; },
    drop: async (c) => { for (const q of c.drop) if (await manualStep(q, false)) return true; try { await sk.escapeLedge?.(); } catch (_) {} return !body.pos.floored().equals(c.f); },
    // A ceiling over any column its box overlaps, right at head height: dig it (not with sand or gravel above to fall in).
    digHead: async (c) => {
      const p = body.pos, ys = Math.floor(p.y + 1.8 + 0.01), cells = new Map();
      for (const dx of [-0.3, 0.3]) for (const dz of [-0.3, 0.3]) { const q = new Vec3(Math.floor(p.x + dx), ys, Math.floor(p.z + dz)); cells.set(q.toString(), q); }
      let dug = false;
      for (const q of cells.values()) {
        const k = body.at(q), up = body.at(q.offset(0, 1, 0));
        if (!k || k.boundingBox !== 'block' || /bedrock|chest|furnace|crafting|obsidian|spawner|portal/.test(k.name) || /sand|gravel|water|lava/.test(up?.name || '')) continue;
        try { await body.dig(k, { force: true }); dug = true; } catch (_) { body.check?.(); }
      }
      if (!dug) return false;
      for (const q of [...c.step, ...c.walk]) if (await manualStep(q, true)) return true;
      return !body.pos.floored().equals(c.f);
    },
    hop: async (c) => { try { const r = await sk.nearHop(); return /^(hopped|steered)/.test(String(r)); } catch (_) { return false; } },
    digOut: async (c) => { try { await sk.handDigOut(); } catch (_) {} return body.pos.distanceTo(c.f.offset(0.5, 0, 0.5)) >= 2; },
    relocate: async (c) => {
      // Somewhere else to stand and work: 14-30 blocks off, on the ground, by the pathfinder.
      for (let i = 0; i < 4; i++) {
        const a = Math.random() * Math.PI * 2, r = 14 + Math.random() * 16;
        const g = new goals.GoalNearXZ(Math.round(c.f.x + Math.cos(a) * r), Math.round(c.f.z + Math.sin(a) * r), 3);
        try { await body.goto(g, 30000); } catch (_) { body.check?.(); }
        if (body.pos.distanceTo(c.f.offset(0.5, 0, 0.5)) >= 8) return true;
      }
      return false;
    },
  };
  const BY_CLASS = {
    walkable: ['walk', 'hop', 'drop', 'digOut'],
    'step-up': ['step', 'digHead', 'hop', 'digOut'],
    'partial-block': ['step', 'walk', 'hop', 'digOut'],
    'water-edge': ['step', 'digHead', 'hop', 'walk'],
    desync: ['walk', 'step'], // then the caller reconnects
    drop: ['drop', 'hop', 'digOut'],
    enclosed: ['digOut', 'hop'],
    purpose: ['relocate', 'hop'],
  };

  // Rank a class's remedies by past results (spot first, then the class swarm-wide), Laplace-smoothed.
  function ranked(cls, spot) {
    const base = BY_CLASS[cls] || ['hop'];
    const score = (r, i) => {
      const s = spot?.rem?.[r], g = REG.d.classes[cls]?.[r];
      const ps = s ? (s.ok + 1) / (s.n + 2) : null, pg = g ? (g.ok + 1) / (g.n + 2) : 0.5;
      return (ps ?? pg) - i * 0.02; // keep the designed order on ties
    };
    return base.map((r, i) => [r, score(r, i)]).sort((a, b) => b[1] - a[1]).map((x) => x[0]);
  }

  function note(c, rem, ok) {
    const k = key(body.dim, c.f), s = REG.d.spots[k] || (REG.d.spots[k] = { cls: c.cls, n: 0, first: Date.now(), rem: {} });
    s.cls = c.cls; s.last = Date.now(); s.bots = Array.from(new Set([...(s.bots || []), bot.username])).slice(-4);
    const r = s.rem[rem] || (s.rem[rem] = { n: 0, ok: 0 }); r.n++; if (ok) r.ok++;
    if (ok && (rem === 'walk' || rem === 'step' || rem === 'hop')) s.stepOk = (s.stepOk || 0) + 1;
    const g = (REG.d.classes[c.cls] ||= {}), gr = g[rem] || (g[rem] = { n: 0, ok: 0 }); gr.n++; if (ok) gr.ok++;
    T.record(`trap.remedy.${rem}`, ok, 0, `${c.cls} ${c.f}`);
    REG.save();
  }

  // Called at the start of each unstick round. Returns { escaped, cls, wantReconnect }.
  async function handle() {
    // Hostiles close: whatever holds it here is cover, not a trap. Digging out under 13 blazes took it from 10 to dead (life #684).
    const foes = body.dim === 'the_nether' ? (body.hostiles?.(16)?.length || 0) : ((body.hostiles?.(6)?.length || 0) >= 2 ? body.hostiles(6).length : 0);
    if (foes) { trace(`${foes} hostiles within 16; leaving the cover alone`); T.record('trap.skipHostiles', true, 0, String(foes)); return { escaped: false, cls: 'combat' }; }
    const c = classify(), k = key(body.dim, c.f), s = REG.d.spots[k];
    if (s) s.n++; else REG.d.spots[k] = { cls: c.cls, n: 1, first: Date.now(), last: Date.now(), rem: {} };
    REG.d.spots[k].last = Date.now();
    const order = ranked(c.cls, REG.d.spots[k]);
    trace(`${c.cls} at ${c.f} (walk ${c.walk.length}, step ${c.step.length}, drop ${c.drop.length}${c.partial ? `, on ${c.partial}` : ''}, under ${c.under}, onGround ${c.onGround}, inWater ${c.inWater}, pick ${c.picks}, blocks ${c.blocks}; seen ${REG.d.spots[k].n}x); trying ${order.join(' > ')}`);
    T.record('trap.class', true, 0, c.cls);
    for (const rem of order.slice(0, 3)) {
      if (body.ended || bot.health <= 0) break;
      let ok = false;
      try { ok = await REMEDIES[rem](c); } catch (e) { trace(`${rem}: ${e.message}`); }
      note(c, rem, ok);
      trace(`${rem} ${ok ? 'got it out' : 'failed'} at ${c.f} (now ${body.pos.floored()})`);
      if (ok) return { escaped: true, cls: c.cls };
    }
    // Free cells beside it and none of the moves took: the bot and the server disagree about where it is.
    const wantReconnect = c.cls === 'desync' || ((c.cls === 'walkable' || c.cls === 'partial-block' || c.cls === 'water-edge') && REG.d.spots[k].n >= 2);
    return { escaped: false, cls: c.cls, wantReconnect };
  }

  // Paths avoid stepping where bots were trapped 3+ times (a cost, not a ban: still taken when it is the only way).
  function installAvoid() {
    const mv = bot.pathfinder?.movements;
    if (!mv || mv.__trapAvoid) return;
    mv.__trapAvoid = true;
    mv.exclusionAreasStep = mv.exclusionAreasStep || [];
    mv.exclusionAreasStep.push((b) => { const s = REG.d.spots[key(body.dim, b.position)]; return s && s.n >= 3 && s.cls !== 'purpose' ? 8 : 0; });
  }
  const avoidTimer = setInterval(() => { try { installAvoid(); } catch (_) {} }, 5000);
  if (typeof bot.once === 'function') bot.once('end', () => { clearInterval(avoidTimer); REG.save(true); });

  return { classify, handle, registry: REG.d, installAvoid };
};
