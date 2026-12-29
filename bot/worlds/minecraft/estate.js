// The land around spawn: every death puts the bot back there, so wood and food must grow there.
// A forestry voyage brings saplings and seeds home; farms go on dirt beside water; a dated ledger of every
// planting says where to look for ripe wheat and grown trees, instead of searching for animals.
const { goals, Vec3, sleep, withTimeout, FILLER } = require('./body');
const T = require('../../agent/telemetry');

const SOIL = ['grass_block', 'dirt', 'podzol', 'coarse_dirt', 'rooted_dirt', 'moss_block'];
const WHEAT_MIN = 25 * 60000; // wheat beside water ripens in roughly 25-40 minutes

module.exports = (body, sk, run, log, mem, save, opts = {}) => {
  const { swarm = null, botName = body.bot?.username || 'QwenVoyager' } = opts;
  const bot = body.bot;
  const has = (n) => body.count(n);
  const trace = (s) => log(`  · ${s}`);
  const tryDo = async (f) => { try { return await f(); } catch (e) { body.check(); trace(e.message); return null; } };
  const runTimed = async (ms, why, fn) => {
    const timer = setTimeout(() => { body.cancelled = why; }, ms);
    try { return await fn(); }
    catch (e) { if (body.cancelled === why || String(e?.message || '').includes(why)) { trace(why); return null; } throw e; }
    finally { clearTimeout(timer); if (body.cancelled === why) body.cancelled = null; }
  };

  // Spawn: the median of where it has respawned.
  function center() {
    let s = (mem.spawns || []).filter((p) => p.dim === 'overworld').slice(-8); // recent ones: old spawns from days ago put "home" 190 blocks off
    // The spawn moves (a server restart put it 200 blocks away): follow the latest respawn's cluster at once.
    if (s.length) { const l = s[s.length - 1]; s = s.filter((p) => Math.hypot(p.x - l.x, p.z - l.z) < 32); }
    if (!s.length) { const b = mem.places?.base; return b ? { x: b.x, y: b.y, z: b.z } : { x: Math.round(body.pos.x), y: Math.round(body.pos.y), z: Math.round(body.pos.z) }; }
    const med = (k) => s.map((p) => p[k]).sort((a, b) => a - b)[Math.floor(s.length / 2)];
    return { x: med('x'), y: med('y'), z: med('z') };
  }
  const ledger = () => (mem.ledger ||= []);
  function record(kind, p, extra = {}) { ledger().push({ kind, x: p.x, y: p.y, z: p.z, dim: body.dim, at: new Date().toISOString(), ...extra }); mem.ledger = ledger().slice(-300); save(); }
  const age = (e) => Date.now() - Date.parse(e.at);
  const distTo = (e) => Math.hypot(e.x - body.pos.x, e.z - body.pos.z);
  function ripeFarms() { return ledger().filter((e) => e.kind === 'wheat' && e.dim === body.dim && age(e) > WHEAT_MIN && Date.now() - Date.parse(e.harvested || 0) > WHEAT_MIN).sort((a, b) => distTo(a) - distTo(b)); }
  function summary() {
    const w = ledger().filter((e) => e.kind === 'wheat'), s = ledger().filter((e) => e.kind === 'sapling');
    return `${w.length} wheat plots (${ripeFarms().length} likely ripe), ${s.reduce((a, e) => a + (e.n || 1), 0)} saplings planted`;
  }

  // ---- the ground at spawn ----
  // Spawn sits over a cave, and an old dig left a hole there: a fresh life fell 11 blocks into it, had no pickaxe and
  // spent 12 minutes in the dark until a skeleton killed it. Cap any hole within 3 blocks of spawn at ground level.
  function spawnHoles() {
    if (body.dim !== 'overworld') return [];
    const c = center(), out = [];
    if (Math.hypot(c.x - body.pos.x, c.z - body.pos.z) > 40 || Math.abs(c.y - body.pos.y) > 12) return []; // not from 100 blocks under it
    // Dry drops only (air at ground level and two more below): the lake beside spawn is water, not a hole.
    // Within 12, at ground level give or take 2: the openings into the cave under spawn are not all at the centre (lives
    // kept dropping into it 10-15 blocks off and dying to the crowd down there). Only where the ground beside is solid,
    // so a hillside or the lake shore is not taken for a hole.
    const open = (q) => ['air', 'cave_air'].includes(body.at(q)?.name);
    // The whole base, not just the spawn point: the dark cave runs under the farm and the fort too (out to the wall at 18).
    const R = 24;
    for (let dx = -R; dx <= R; dx++) for (let dz = -R; dz <= R; dz++) for (let dy = -3; dy <= 3; dy++) {
      const p = new Vec3(c.x + dx, c.y - 1 + dy, c.z + dz);
      // Water in the bottom counts too, and so do the middles of wide pits: only cells with solid on 2 sides were taken,
      // so the wide flooded pit 7 blocks from the spawn point stayed open and the farmer fell back in 2 minutes after respawning.
      if (!open(p.offset(0, 1, 0)) || !open(p) || !open(p.offset(0, -1, 0)) || ![-2, -3].every((y) => open(p.offset(0, y, 0)) || body.isWater(p.offset(0, y, 0)))) continue;
      const walled = [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([x, z]) => { for (let k = 1; k <= 6; k++) if (body.solid(p.offset(x * k, 0, z * k))) return true; return false; });
      if (!walled) continue; // a pit has a rim all round; a cliff edge or the lake shore does not
      if (!out.some((o) => o.x === p.x && o.z === p.z)) out.push(p);
    }
    return out.sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos)).slice(0, 120);
  }
  async function patchSpawn() {
    const holes = spawnHoles().slice(0, 60); if (!holes.length) return 'no holes at spawn'; // all of them: 16 a visit left 30 open and lives kept falling through (7-15 blocks into the cave)
    const blocks = () => body.items().filter((i) => /^(dirt|cobblestone|cobbled_deepslate|andesite|diorite|granite|stone|netherrack)$/.test(i.name)).reduce((a, i) => a + i.count, 0);
    const t0 = Date.now();
    if (blocks() < holes.length) await tryDo(() => sk.dirtForBridge(holes.length + 2));
    // Dirt within 6 only: on the stone by the refuge that found none, and it capped 0 of 16 twice while a 13-block hole
    // beside spawn killed the next life (life #213). Go and dig it.
    if (blocks() < Math.min(24, holes.length) && Date.now() - t0 < 25000) { trace(`spawn: ${blocks()} blocks for ${holes.length} holes; digging dirt`); await tryDo(() => sk.mine('dirt', Math.min(24, holes.length - blocks() + 2))); }
    let n = 0;
    // Rim inward: a cell is placeable once a neighbour is solid, so fill the best-supported cells first, pass by pass.
    const left = holes.slice(), sideN = (h) => [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([x, z]) => body.solid(h.offset(x, 0, z))).length;
    for (let pass = 0; pass < 8 && left.length && Date.now() - t0 < 50000; pass++) {
      left.sort((a, b) => sideN(b) - sideN(a) || a.distanceTo(body.pos) - b.distanceTo(body.pos));
      let placed = 0;
      for (const h of left.slice()) {
        if (Date.now() - t0 > 50000) break;
        if (body.solid(h)) { left.splice(left.indexOf(h), 1); continue; }
        if (!sideN(h)) continue;
        const it = body.items().find((i) => /^(dirt|cobblestone|cobbled_deepslate|andesite|diorite|granite|stone|netherrack)$/.test(i.name)); if (!it) { pass = 99; break; }
        if (await tryDo(async () => { await body.placeAt(h, it.name); return true; })) { n++; placed++; left.splice(left.indexOf(h), 1); }
      }
      if (!placed) break;
    }
    trace(`spawn: capped ${n} of ${holes.length} holes over the cave`);
    if (!n && holes.length) { mem.patchAt = Date.now() + 1800000; save(); throw new Error(`capped none of ${holes.length} holes at spawn`); } // 158 s for nothing, every few minutes
    return `capped ${n} of ${holes.length} holes at spawn`;
  }
  async function plantHome() { return plantSaplings(center(), 24); }

  // ---- light ----
  // Every death puts it back at spawn, and at night spawn was a trap: it respawned among a skeleton and a zombie and
  // died there twice in two minutes. Monsters spawn only at block light 0, so a lattice of torches 12 apart over the
  // ground within 26 blocks of spawn keeps them from spawning there at all. Torches last, so this is paid once.
  function torchSpots() {
    const c = center(), out = [];
    for (let dx = -32; dx <= 32; dx += 8) for (let dz = -32; dz <= 32; dz += 8) if (Math.hypot(dx, dz) <= 36) out.push({ x: c.x + dx, z: c.z + dz });
    return out;
  }
  function unlit() {
    if (body.dim !== 'overworld') return [];
    const torches = body.blocks(['torch', 'wall_torch'], 48, 200);
    return torchSpots().filter((s) => {
      if (Math.hypot(s.x - body.pos.x, s.z - body.pos.z) > 64) return false; // out of view: unknown
      const y = body.topY(s.x, s.z); if (y === null) return false;
      if (/water|lava/.test(body.at(new Vec3(s.x, y + 1, s.z))?.name || '')) return false;
      return !torches.some((t) => Math.hypot(t.x - s.x, t.z - s.z) < 5 && Math.abs(t.y - y) < 6);
    });
  }
  async function lightSpawn(budget = 300000) {
    const todo = unlit(); if (!todo.length) return 'spawn is lit';
    mem.lightTriedAt = Date.now(); save();
    const c = center(), t0 = Date.now(), timer = setTimeout(() => { body.cancelled = 'lighting spawn took too long'; }, budget);
    let n = 0;
    try {
      const fuel = has('coal') + has('charcoal');
      if (has('torch') < todo.length) {
        if (fuel) await tryDo(() => sk.obtain('torch', Math.min(has('torch') + fuel * 4, has('torch') + todo.length + 3)));
        else await tryDo(() => runTimed(180000, 'crafting spawn torches', () => sk.obtain('torch', Math.min(24, todo.length))));
      }
      if (Math.hypot(c.x - body.pos.x, c.z - body.pos.z) > 48) await tryDo(() => sk.goTo(c.x, c.y, c.z));
      for (const s of todo.sort((a, b) => Math.hypot(a.x - body.pos.x, a.z - body.pos.z) - Math.hypot(b.x - body.pos.x, b.z - body.pos.z))) {
        if (!has('torch')) break;
        const y = body.topY(s.x, s.z); if (y === null) continue;
        const under = body.at(new Vec3(s.x, y, s.z));
        if (!under || under.boundingBox !== 'block' || /leaves|glass|ice/.test(under.name)) continue;
        if (await tryDo(async () => { await body.placeAt(new Vec3(s.x, y + 1, s.z), 'torch'); return true; })) n++;
      }
    } catch (e) { if (!/lighting spawn/.test(body.cancelled || '') && !/lighting spawn/.test(e.message)) { clearTimeout(timer); throw e; } }
    finally { clearTimeout(timer); if (/lighting spawn/.test(body.cancelled || '')) body.cancelled = null; }
    const left = unlit().length;
    trace(`light: placed ${n} torches around spawn in ${Math.round((Date.now() - t0) / 1000)}s; ${left} spots still dark`);
    return `placed ${n} torches around spawn; ${left} spots still dark`;
  }

  // ---- planting ----
  const softTop = (p) => /^(air|cave_air|short_grass|tall_grass|fern|leaf_litter|dandelion|poppy|oxeye_daisy|azure_bluet|.*_tulip|cornflower|allium|snow)$/.test(body.at(p)?.name || '');
  const open = (c) => { if (!softTop(c.offset(0, 1, 0))) return false; for (let y = 2; y <= 7; y++) if (body.at(c.offset(0, y, 0))?.name !== 'air') return false; return true; };
  async function plantSaplings(c, max = 64) { // around c: fill hills 5-64 blocks out away from farmland/water
    const sap = () => body.items().find((i) => /_sapling$|^mangrove_propagule$/.test(i.name));
    if (!sap()) return 0;
    const taken = [];
    const near = (p) => taken.some((q) => q.distanceTo(p) < 3);
    const sapNames = Object.keys(bot.registry.blocksByName).filter((k) => /_sapling$|^mangrove_propagule$/.test(k));
    const logNames = Object.keys(bot.registry.blocksByName).filter((k) => /_log$/.test(k));
    const existingTrees = [...body.blocks(sapNames, 64, 500), ...body.blocks(logNames, 64, 500)];
    const cropWater = body.blocks(['water', 'farmland', 'wheat'], 64, 1500);
    const nearCropOrWater = (p) => cropWater.some((q) => Math.max(Math.abs(q.x - p.x), Math.abs(q.z - p.z)) <= 2 && Math.abs(q.y - p.y) <= 1);
    const cells = body.blocks(SOIL, 64, 3000)
      .filter((p) => { const d = Math.hypot(p.x - c.x, p.z - c.z); return d > 5 && d < 64 && body.at(p)?.name !== 'farmland' && open(p) && !body.wetNear(p) && !body.wetNear(p.offset(0, 1, 0)) && !nearCropOrWater(p); })
      .sort((a, b) => Math.hypot(a.x - c.x, a.z - c.z) - Math.hypot(b.x - c.x, b.z - c.z));
    let n = 0; const t0 = Date.now();
    for (const p of cells) {
      if (!sap() || n >= max || Date.now() - t0 > 420000 || !body.isDay() || bot.health < 12 || body.hostiles(12, 5).length > 0) break;
      if (near(p)) continue;
      if (existingTrees.some((q) => q.distanceTo(p.offset(0, 1, 0)) < 3)) { taken.push(p); continue; }
      const s = sap().name;
      try { await body.placeAt(p.offset(0, 1, 0), s); if (/_sapling$|propagule/.test(body.at(p.offset(0, 1, 0))?.name || '')) { n++; taken.push(p); record('sapling', p.offset(0, 1, 0), { tree: s }); } }
      catch (e) { body.check(); taken.push(p); }
    }
    trace(`estate: planted ${n} saplings around spawn (${has('sapling')} left)`);
    return n;
  }
  async function plantSeeds(cells) {
    let n = 0;
    for (const c of cells) {
      if (!has('wheat_seeds')) break;
      if (body.at(c)?.name !== 'farmland' || body.at(c.offset(0, 1, 0))?.name !== 'air') continue;
      try { await body.near(c, 3, 20000); await body.equip(body.find('wheat_seeds')); await bot.lookAt(c.offset(0.5, 1, 0.5), true); await withTimeout(bot.activateBlock(body.at(c), new Vec3(0, 1, 0)), 3000, 'planting'); await body.wait(200); if (body.at(c.offset(0, 1, 0))?.name === 'wheat') n++; } catch (e) { body.check(); }
    }
    return n;
  }
  async function till(c) {
    if (body.at(c)?.name === 'farmland') return true;
    const hoe = body.items().find((i) => /_hoe$/.test(i.name)); if (!hoe) return false;
    const top = body.at(c.offset(0, 1, 0));
    if (top && top.name !== 'air') { try { await body.dig(top, { force: true }); } catch (e) { body.check(); } }
    try { await body.near(c, 3, 20000); await body.equip(body.find(hoe.name)); await bot.lookAt(c.offset(0.5, 1, 0.5), true); await withTimeout(bot.activateBlock(body.at(c), new Vec3(0, 1, 0)), 3000, 'tilling'); await body.wait(200); } catch (e) { body.check(); }
    return body.at(c)?.name === 'farmland';
  }
  // Farms: hydrated shoreline plots, dirt lines over open water, bucket irrigation on dry meadows, and direct dryland planting.
  async function farm(c, budget = 300000) {
    if (body.dim !== 'overworld') return 'farms grow in the overworld';
    const woodEquiv = () => body.items().filter((i) => /_log$|_stem$/.test(i.name)).reduce((a, i) => a + 4 * i.count, 0) + body.items().filter((i) => /_planks$/.test(i.name)).reduce((a, i) => a + i.count, 0);
    if (!body.weapon() || !body.items().some((i) => /_hoe$/.test(i.name))) {
      if (woodEquiv() < 8) {
        trace('estate: getting 2 logs for farm sword+hoe');
        await tryDo(() => runTimed(120000, 'wood for farm tools', () => sk.obtain('log', has('log') + 2)));
      }
      if (!body.items().some((i) => /_hoe$/.test(i.name)) && woodEquiv() >= 4) await tryDo(() => sk.obtain('wooden_hoe', 1));
      if (!body.weapon() && woodEquiv() >= 3) await tryDo(() => sk.obtain('wooden_sword', 1));
      if (!body.items().some((i) => /_hoe$/.test(i.name))) return 'no hoe and no wood to make one: farm later';
    }
    if (has('wheat_seeds') < 20) {
      trace('estate: collecting seeds from grass');
      await tryDo(() => runTimed(45000, 'collecting seeds', () => sk.mine('wheat_seeds', 24 - has('wheat_seeds'))));
    }
    if (has('wheat_seeds') < 1) return 'no wheat seeds: farm later';
    if (Math.hypot(c.x - body.pos.x, c.z - body.pos.z) > 55) {
      trace(`estate: drifted ${Math.round(Math.hypot(c.x - body.pos.x, c.z - body.pos.z))} from spawn; returning to farm there`);
      await tryDo(() => runTimed(60000, 'returning to spawn to farm', () => sk.goTo(c.x, c.y, c.z)));
    }
    const area = Math.hypot(c.x - body.pos.x, c.z - body.pos.z) <= 90 ? c : body.pos.floored();
    const t0 = Date.now(); let plots = 0, planted = 0;
    const ok = () => body.isDay() && bot.health >= 12 && !body.hostiles(14, 5).length && Date.now() - t0 < budget;
    const recordPlot = (at, n) => {
      const ex = ledger().find((e) => e.kind === 'wheat' && !e.gone && Math.hypot(e.x - at.x, e.z - at.z) < 6 && Math.abs(e.y - at.y) <= 2);
      if (ex) { ex.n = Math.max(ex.n || 0, n); ex.at = new Date().toISOString(); delete ex.gone; save(); }
      else record('wheat', at, { n });
      const curFarm = mem.places?.farm;
      if (Math.hypot(at.x - c.x, at.z - c.z) < 80 && (!curFarm || Math.hypot(curFarm.x - c.x, curFarm.z - c.z) > Math.hypot(at.x - c.x, at.z - c.z))) {
        mem.places ||= {}; mem.places.farm = { x: at.x, y: at.y, z: at.z, dim: 'overworld' }; save();
      }
    };
    const tillAndPlant = async (cells) => {
      let n = 0;
      for (const p of cells) {
        if (!ok() || !has('wheat_seeds')) break;
        if (await till(p) && await plantSeeds([p])) n++;
      }
      return n;
    };
    const emptyFarm = body.blocks(['farmland'], 48, 200)
      .filter((p) => Math.hypot(p.x - area.x, p.z - area.z) < 72 && body.at(p.offset(0, 1, 0))?.name === 'air' && !body.isProtected(p))
      .sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos));
    if (emptyFarm.length && has('wheat_seeds') > 0) {
      const re = await plantSeeds(emptyFarm);
      planted += re;
      if (re) trace(`estate: replanted ${re} empty farmland blocks near spawn`);
    }
    const soil = (p) => /^(dirt|grass_block|farmland)$/.test(body.at(p)?.name || '') && softTop(p.offset(0, 1, 0)) && body.solid(p.offset(0, -1, 0)) && !body.isProtected(p);
    // Strategy 1: hydrated shoreline plots beside existing water
    const waters = body.blocks(['water'], 72, 1200)
      .filter((w) => body.at(w.offset(0, 1, 0))?.name === 'air' && Math.hypot(w.x - area.x, w.z - area.z) < 72 && Math.abs(w.y - area.y) <= 28)
      .sort((a, b) => Math.hypot(a.x - area.x, a.z - area.z) - Math.hypot(b.x - area.x, b.z - area.z));
    const used = [], seenCells = new Set();
    for (const w of waters) {
      if (!ok() || has('wheat_seeds') < 1) break;
      if (used.some((u) => u.distanceTo(w) < 4)) continue;
      const cells = [];
      for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) for (const dy of [0, 1]) {
        const p = w.offset(x, dy, z), k = `${p.x},${p.y},${p.z}`;
        if (seenCells.has(k) || !soil(p)) continue;
        seenCells.add(k); cells.push(p);
      }
      if (cells.length < 2) continue;
      used.push(w);
      const n = await tillAndPlant(cells.slice(0, has('wheat_seeds')));
      if (n) { plots++; planted += n; recordPlot(w, n); trace(`estate: wheat plot of ${n} beside water at ${w}`); }
    }
    // Strategy 2: mine dirt and extend irrigated dirt lines out over open water
    const stillWater = (q) => { const b = body.at(q); return !!(b && body.isWater(q) && Number(b.getProperties?.().level ?? 0) === 0 && body.at(q.offset(0, 1, 0))?.name === 'air'); };
    if (ok() && has('wheat_seeds') >= 3) {
      let start = null, stepDir = null;
      for (const w of waters.filter((q) => stillWater(q))) {
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const edge = w.offset(-dx, 0, -dz);
          if (!body.solid(edge) || body.isProtected(edge) || /leaves|chest|farmland/.test(body.at(edge)?.name || '')) continue;
          if ([0, 1, 2].every((k) => { const q = w.offset(dx * k, 0, dz * k); return stillWater(q) && (stillWater(q.offset(-dz, 0, dx)) || stillWater(q.offset(dz, 0, -dx))); })) {
            start = w; stepDir = [dx, dz]; break;
          }
        }
        if (start) break;
      }
      if (start) {
        if (has('dirt') < Math.min(12, has('wheat_seeds'))) await tryDo(() => runTimed(35000, 'mining dirt for ocean farm lines', () => sk.dirtForBridge(Math.min(16, has('wheat_seeds')))));
        const maxLen = Math.min(12, has('dirt'), has('wheat_seeds')), [dx, dz] = stepDir, placed = [];
        for (let k = 0; k < maxLen && ok() && has('dirt') > 0; k++) {
          const q = start.offset(dx * k, 0, dz * k);
          if (!stillWater(q) || !(stillWater(q.offset(-dz, 0, dx)) || stillWater(q.offset(dz, 0, -dx)))) break;
          if (!await tryDo(async () => { await body.placeAt(q, 'dirt'); return body.solid(q); })) break;
          placed.push(q);
          if (k + 1 < maxLen && has('dirt') > 0 && stillWater(start.offset(dx * (k + 1), 0, dz * (k + 1)))) {
            await tryDo(() => body.near(q.offset(0, 1, 0), 0, 5000));
          }
        }
        if (placed.length) {
          const n = await tillAndPlant(placed.slice().reverse());
          if (n) { plots++; planted += n; recordPlot(start, n); trace(`estate: ocean dirt-line farm of ${n} seeds over water at ${start}`); }
        }
      }
    }
    // Strategy 3: bring water via bucket into a 1x1 hole inside a large dry meadow
    if (ok() && has('wheat_seeds') >= 6 && (has('water_bucket') || has('bucket') || has('iron_ingot') >= 3)) {
      const hasWaterNear = (p) => waters.some((w) => Math.max(Math.abs(w.x - p.x), Math.abs(w.z - p.z)) <= 4 && Math.abs(w.y - p.y) <= 2);
      const dryHub = body.blocks(['grass_block', 'dirt'], 56, 800)
        .filter((h) => soil(h) && body.at(h)?.name !== 'farmland' && Math.hypot(h.x - area.x, h.z - area.z) > 4 && !hasWaterNear(h)
          && [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([dx, dz]) => body.solid(h.offset(dx, 0, dz))))
        .map((h) => {
          const ring = [];
          for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) if (x || z) { const p = h.offset(x, 0, z); if (soil(p)) ring.push(p); }
          return { h, ring };
        })
        .filter((o) => o.ring.length >= 8)
        .sort((a, b) => b.ring.length - a.ring.length || a.h.distanceTo(body.pos) - b.h.distanceTo(body.pos))[0];
      if (dryHub) {
        if (!has('water_bucket') && !has('bucket') && has('iron_ingot') >= 3) await tryDo(() => sk.obtain('bucket', 1));
        if (!has('water_bucket') && has('bucket')) await tryDo(() => runTimed(35000, 'fetching water for farm', () => sk.fillBucket('water')));
        if (has('water_bucket')) {
          const h = dryHub.h;
          const stand = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => h.offset(dx, 1, dz)).find((q) => body.solid(q.offset(0, -1, 0)) && !body.solid(q.offset(0, 1, 0)));
          await tryDo(async () => {
            if (stand) await body.near(stand, 1, 10000);
            const top = body.at(h.offset(0, 1, 0));
            if (top && top.name !== 'air') await body.dig(top, { force: true });
            await body.dig(body.at(h));
            await body.equip(body.find('water_bucket'));
            await bot.lookAt(h.offset(0.5, 0, 0.5), true);
            bot.activateItem();
            await body.wait(400);
          });
          if (body.isWater(h)) {
            const n = await tillAndPlant(dryHub.ring.slice(0, has('wheat_seeds')));
            if (n) { plots++; planted += n; recordPlot(h, n); trace(`estate: irrigated dry grass patch (${n} planted around ${h})`); }
          }
        }
      }
    }
    // Strategy 4: dryland till & plant immediately whenever seeds remain (even with no water nearby)
    if (ok() && has('wheat_seeds') > 0) {
      const dryCells = body.blocks(['grass_block', 'dirt'], 64, 1000)
        .filter((p) => soil(p) && Math.hypot(p.x - c.x, p.z - c.z) > 4)
        .sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos))
        .slice(0, has('wheat_seeds'));
      const n = await tillAndPlant(dryCells);
      if (n) { plots++; planted += n; recordPlot(dryCells[0], n); trace(`estate: dryland wheat plot of ${n} seeds near ${dryCells[0]}`); }
    }
    if (has('sapling') > 0 && body.isDay() && bot.health >= 12 && !body.hostiles(14, 5).length) await tryDo(() => plantSaplings(c, 8));
    return `planted ${planted} wheat in ${plots} plots`;
  }
  // Harvest every plot the ledger says should be ripe (plus live ripe crops nearby), replant, and bake bread.
  async function harvest(max = 4) {
    let got = 0; const t0 = Date.now(), c = center();
    const digAndCollect = async (targets) => {
      const dug = [];
      for (const p of targets) {
        if (dug.length && p.distanceTo(body.pos) > 5) await tryDo(() => body.collect(8, 3500, { points: dug.splice(0) }));
        await tryDo(() => body.dig(body.at(p), { force: true }));
        if (body.at(p)?.name !== 'wheat') dug.push(p.clone());
      }
      if (dug.length) await tryDo(() => body.collect(10, 4500, { points: dug.splice(0) }));
    };
    for (const e of ripeFarms().slice(0, max)) {
      if (Date.now() - t0 > 480000) break;
      if (distTo(e) > 300) continue;
      trace(`estate: checking the wheat plot from ${e.at.slice(5, 16)} at ${e.x},${e.y},${e.z}`);
      await tryDo(() => sk.goTo(e.x, e.y, e.z));
      const crops = body.blocks(['wheat'], 7, 100), ripe = crops.filter((p) => Number(body.at(p).getProperties().age) >= 7).sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos));
      await digAndCollect(ripe);
      const empty = body.blocks(['farmland'], 10, 140).filter((p) => body.at(p.offset(0, 1, 0))?.name === 'air');
      const re = await plantSeeds(empty);
      e.harvested = new Date().toISOString(); if (!crops.length && !body.blocks(['farmland'], 7, 1).length) e.gone = true; save();
      trace(`estate: ${crops.length} plants, ${ripe.length} ripe, replanted ${re}`);
      got += ripe.length;
    }
    const nearRipe = body.dim === 'overworld' ? body.blocks(['wheat'], 28, 120).filter((p) => Number(body.at(p)?.getProperties?.().age) >= 7).sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos)) : [];
    if (nearRipe.length) {
      await digAndCollect(nearRipe);
      const empty = body.blocks(['farmland'], 10, 140).filter((p) => body.at(p.offset(0, 1, 0))?.name === 'air');
      const re = await plantSeeds(empty);
      got += nearRipe.length;
      const p0 = nearRipe[0];
      if (Math.hypot(p0.x - c.x, p0.z - c.z) < 80 && !ledger().some((e) => e.kind === 'wheat' && !e.gone && Math.hypot(e.x - p0.x, e.z - p0.z) < 8)) {
        record('wheat', p0, { n: Math.max(4, re || nearRipe.length), harvested: new Date().toISOString() });
      }
      trace(`estate: nearby ripe harvest ${nearRipe.length}, replanted ${re}`);
    }
    mem.ledger = ledger().filter((e) => !e.gone); save();
    if (has('wheat') + has('wheat_seeds') + has('carrot') + has('potato') >= 2) await tryDo(() => feedAnimals());
    if (has('wheat') >= 3) await tryDo(() => sk.obtain('bread', has('bread') + Math.floor(has('wheat') / 3)));
    if (body.dim === 'overworld' && body.isDay() && bot.health >= 14 && !body.hostiles(14, 5).length && Math.hypot(c.x - body.pos.x, c.z - body.pos.z) < 72 && has('wheat_seeds') >= 6 && (body.items().some((i) => /_hoe$/.test(i.name)) || has('log') >= 1 || has('planks') >= 4)) {
      await tryDo(() => farm(c, 90000));
    }
    return `harvested ${got} wheat; bread ${has('bread')}`;
  }

  // Breed what is near: two of a kind fed at once make a third. Cows, sheep and goats eat wheat, chickens seeds, pigs
  // carrots or potatoes. An animal fed in the last 5 minutes is not fed again (it will not breed yet).
  const FEED = { cow: ['wheat'], sheep: ['wheat'], mooshroom: ['wheat'], goat: ['wheat'], chicken: ['wheat_seeds', 'beetroot_seeds', 'melon_seeds', 'pumpkin_seeds'], pig: ['carrot', 'potato', 'beetroot'], rabbit: ['carrot', 'dandelion'] };
  const fedAt = new Map();
  async function feedAnimals(ms = 90000) {
    const until = Date.now() + ms; let fed = 0;
    for (const [kind, foods] of Object.entries(FEED)) {
      const herd = Object.values(bot.entities).filter((e) => e.name === kind && e.position.distanceTo(body.pos) < 32 && Date.now() - (fedAt.get(e.id) || 0) > 300000 && !(e.metadata?.[16] === true));
      for (let i = 0; i + 1 < herd.length && Date.now() < until; i += 2) {
        for (const e of [herd[i], herd[i + 1]]) {
          const food = foods.find((f) => has(f)); if (!food) break;
          if (!bot.entities[e.id]) continue;
          try {
            if (e.position.distanceTo(body.pos) > 3) await body.goto(new goals.GoalFollow(e, 2), 12000);
            await body.equip(body.find(food)); await bot.lookAt(e.position.offset(0, e.height * 0.6, 0), true);
            await bot.activateEntity(e); fedAt.set(e.id, Date.now()); fed++; await sleep(300);
          } catch (err) { body.check(); }
        }
      }
    }
    if (fed) log(`  estate: fed ${fed} animals to breed`);
    return fed;
  }
  // Saplings come from leaves (about 1 in 20): chopping alone brought home 0 saplings on every voyage.
  async function leafSaplings(want, ms) {
    const until = Date.now() + ms, names = Object.keys(bot.registry.blocksByName).filter((k) => /_leaves$/.test(k));
    let broke = 0, miss = 0;
    while (Date.now() < until && has('sapling') < want && miss < 6) {
      body.check();
      const eye = body.pos.offset(0, 1.6, 0);
      const ls = body.blocks(names, 24, 60).filter((q) => body.at(q)?.getProperties?.()?.persistent !== true);
      const r = ls.filter((q) => q.offset(0.5, 0.5, 0.5).distanceTo(eye) < 4.4).sort((a, b) => a.y - b.y);
      if (!r.length) {
        const t = ls.sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos))[0];
        if (!t) break;
        miss++; await body.collect(8, 2500);
        try { await body.near(t, 3, 8000); } catch (e) { body.check(); body.blacklist(t, 120000); }
        continue;
      }
      miss = 0;
      const done = [];
      for (const q of r.slice(0, 8)) { try { await body.dig(body.at(q)); broke++; done.push(q); } catch (e) { body.check(); body.blacklist(q, 120000); } }
      await body.gatherDrops(done, 10000);
    }
    trace(`voyage: broke ${broke} leaves; ${has('sapling')} saplings`);
  }

  // ---- the refuge: a dirt box by spawn, door on the +x side ----
  // Night respawns at this spawn (stone over a cave, a drowned lake on the way to the trees) died five times running
  // within 6 minutes: no ground to dig into. A one-block room of dirt, built by day, is a place to wait for morning.
  const DOOR = [1, 0];
  // Boxes forgotten as "broken" may still stand: look among them before building a new one.
  const OLD_REFUGES = [[-83, 72, 194], [-82, 72, 193], [-86, 73, 191], [-74, 70, 187], [-82, 72, 189]];
  function revive() {
    if (body.dim !== 'overworld') return;
    const olds = (mem.oldRefuges ||= OLD_REFUGES.map(([x, y, z]) => ({ x, y, z, dim: 'overworld' })));
    for (const o of olds) {
      const q = new Vec3(o.x, o.y, o.z); if (Math.hypot(q.x - body.pos.x, q.z - body.pos.z) > 40) continue;
      const cells = [[1, 0], [-1, 0], [0, 1], [0, -1]].flatMap(([x, z]) => [q.offset(x, 0, z), q.offset(x, 1, z)]).concat([q.offset(0, 2, 0), q.offset(0, -1, 0)]);
      if (cells.some((c) => !body.at(c))) continue;
      const open = cells.filter((c) => !body.solid(c) && !(c.x === q.x + DOOR[0] && c.z === q.z + DOOR[1] && (c.y === q.y || c.y === q.y + 1)));
      if (!open.length && !body.solid(q) && !body.solid(q.offset(0, 1, 0))) { mem.refuge = { x: q.x, y: q.y, z: q.z, dim: 'overworld' }; save(); trace(`refuge: the box at ${q} still stands; using it again`); return; }
    }
  }
  function refuge() {
    if (!mem.refuge) revive();
    const r = mem.refuge; if (!r || r.dim !== 'overworld' || body.dim !== 'overworld') return null;
    const q = new Vec3(r.x, r.y, r.z);
    if (Math.hypot(q.x - body.pos.x, q.z - body.pos.z) < 40) {
      // Five refuges "broken" and forgotten, two of them the moment it respawned or joined: the chunk was not loaded yet and
      // read as air. And an open door is a door to close, not a broken box. Judge only loaded blocks, and the door cells apart.
      const cells = [[1, 0], [-1, 0], [0, 1], [0, -1]].flatMap(([x, z]) => [q.offset(x, 0, z), q.offset(x, 1, z)]).concat([q.offset(0, 2, 0), q.offset(0, -1, 0)]);
      if (cells.some((c) => !body.at(c))) return q;
      const door = (c) => c.x === q.x + DOOR[0] && c.z === q.z + DOOR[1] && (c.y === q.y || c.y === q.y + 1);
      const walls = cells.every((c) => door(c) || body.solid(c));
      if (!walls) { trace(`refuge: the box at ${q} is broken; building another`); (mem.oldRefuges ||= []).push({ ...mem.refuge }); mem.oldRefuges = mem.oldRefuges.slice(-12); mem.refuge = null; save(); return null; }
    }
    return q;
  }
  // Any stone or dirt carried: lives that come back to spawn bring stacks of cobblestone, and spawn itself has little dirt.
  const fills = () => FILLER.reduce((a, k) => a + has(k), 0);
  const fillName = () => FILLER.filter((k) => has(k)).sort((a, b) => has(b) - has(a))[0];
  const put = (p) => tryDo(async () => { const n = fillName(); if (!n) throw new Error('no blocks'); await body.placeAt(p, n); });
  // A reflex (a mob close by) changes the walk's goal and the walk throws: try it again, three times.
  async function walkSure(mk, ms) { let err; for (let k = 0; k < 3; k++) { try { await body.goto(mk(), ms); return; } catch (e) { body.check(); err = e; await sleep(500); } } throw err; }
  async function buildRefuge() {
    if (refuge()) return `refuge already at ${refuge()}`;
    const c = center(), cv = new Vec3(c.x, c.y, c.z);
    if (fills() < 12) {
      // A minute at most for dirt: an open-ended search stood it at spawn for over two minutes.
      const timer = setTimeout(() => { body.cancelled = 'refuge dirt took over a minute'; }, 60000);
      try { await tryDo(() => sk.obtain('dirt', 13 - fills() + has('dirt'))); } finally { clearTimeout(timer); if (body.cancelled === 'refuge dirt took over a minute') body.cancelled = null; }
    }
    if (fills() < 12) throw new Error(`only ${fills()} blocks for the refuge`);
    // A spot with solid ground under the room and under all four walls (walls short: a wall cell over air had nothing
    // to be placed against), dry, with room to stand outside the door.
    let q = null;
    const ground = (p) => body.solid(p) && !/leaves|sand|gravel/.test(body.at(p)?.name || '');
    for (let r = 1; r <= 10 && !q; r++) for (let x = -r; x <= r && !q; x++) for (let z = -r; z <= r && !q; z++) {
      if (Math.max(Math.abs(x), Math.abs(z)) !== r) continue;
      for (let y = -3; y <= 3 && !q; y++) {
        const p = cv.offset(x, y, z);
        if (body.solid(p) || body.solid(p.offset(0, 1, 0)) || !ground(p.offset(0, -1, 0)) || !body.solid(p.offset(0, -2, 0))) continue;
        if (body.wetNear(p) || body.isWater(p) || body.lavaNear(p)) continue;
        if (![[1, 0], [-1, 0], [0, 1], [0, -1]].every(([a, b]) => ground(p.offset(a, -1, b)))) continue;
        const out = p.offset(DOOR[0] * 2, 0, DOOR[1] * 2);
        if (!body.solid(out.offset(0, -1, 0)) || body.solid(out) || body.solid(out.offset(0, 1, 0))) continue;
        q = p;
      }
    }
    if (!q) throw new Error('no flat dry spot by spawn for the refuge');
    trace(`refuge: building at ${q} with ${fills()} blocks`);
    await walkSure(() => new goals.GoalBlock(q.x, q.y, q.z), 30000);
    const cells = [];
    for (const [x, z] of [[-1, 0], [0, 1], [0, -1], [1, 0]]) cells.push(q.offset(x, 0, z), q.offset(x, 1, z));
    // The roof has no face touching anything solid (the wall tops are diagonal to it): a block on top of the back wall
    // first gives it one. Without that it stayed open, "1 of 9 cells open" with 5 blocks in hand.
    cells.push(q.offset(-1, 2, 0), q.offset(0, 2, 0));
    for (let k = 0; k < 3 && !cells.every((p) => body.solid(p)); k++) {
      const f = body.pos.floored(); if (f.x !== q.x || f.z !== q.z) await tryDo(() => body.goto(new goals.GoalBlock(q.x, q.y, q.z), 8000));
      for (const p of cells) if (!body.solid(p)) await put(p);
    }
    const shut = cells.every((p) => body.solid(p));
    if (!shut) trace(`refuge: ${cells.filter((p) => !body.solid(p)).length} of ${cells.length} cells open, ${fills()} blocks left`);
    // Out through the door, and close it behind.
    const d0 = q.offset(DOOR[0], 0, DOOR[1]), d1 = d0.offset(0, 1, 0);
    await body.dig(body.at(d1), { door: true }); await body.dig(body.at(d0), { door: true });
    await walkSure(() => new goals.GoalBlock(q.x + DOOR[0] * 2, q.y, q.z + DOOR[1] * 2), 10000);
    await body.collect(3, 2000);
    await put(d0); await put(d1);
    mem.refuge = { x: q.x, y: q.y, z: q.z, dim: 'overworld', at: new Date().toISOString() }; save();
    if (!refuge()) throw new Error(`refuge at ${q} is not closed${shut ? '' : ' (walls short)'}`);
    log(`  refuge: built at ${q}`);
    return `built a refuge by spawn at ${q}`;
  }
  // Threatened beside the refuge, in it rather than away: two skeletons shot it dead 90 s after it built one, while the
  // reflex ran it round in the open and aborted the door. The reflex calls this before running.
  body.refugeEscape = async (probe) => {
    const q = refuge(); if (!q || body.dim !== 'overworld' || body.sealed() || body.pos.distanceTo(q) > 14) return false;
    if (probe) return true;
    const d0 = q.offset(DOOR[0], 0, DOOR[1]), d1 = d0.offset(0, 1, 0), out = new Vec3(q.x + DOOR[0] * 2, q.y, q.z + DOOR[1] * 2);
    try {
      // Raw calls: this runs inside a reflex, and body.goto/dig/placeAt wait for the reflex to end (60 s stuck, dead).
      if (d1.offset(0.5, 0.5, 0.5).distanceTo(body.pos.offset(0, 1.6, 0)) >= 4.5) await body.rawGoto(new goals.GoalNear(out.x, out.y, out.z, 1), 5000);
      for (const p of [d1, d0]) if (body.solid(p)) await body.rawDig(p);
      await body.rawGoto(new goals.GoalBlock(q.x, q.y, q.z), 3000);
      for (const p of [d0, d1]) if (!body.solid(p)) await body.rawPlace(p);
      return body.sealed();
    } catch (e) { body.check(); trace(`refuge escape: ${e.message}`); return false; }
  };
  body.refugeExit = async () => {
    const q = refuge(); if (!q || body.dim !== 'overworld' || !body.pos.floored().equals(q)) return false;
    const d0 = q.offset(DOOR[0], 0, DOOR[1]), d1 = d0.offset(0, 1, 0), out = new Vec3(q.x + DOOR[0] * 2, q.y, q.z + DOOR[1] * 2);
    try {
      for (const p of [d1, d0]) if (body.solid(p)) await body.rawDig(p);
      await body.rawGoto(new goals.GoalBlock(out.x, out.y, out.z), 5000);
      for (const p of [d0, d1]) if (!body.solid(p)) await body.rawPlace(p);
      return !body.pos.floored().equals(q);
    } catch (e) { trace(`refuge exit: ${e.message}`); return false; }
  };
  async function useRefuge() {
    const q = refuge(); if (!q) throw new Error('no refuge');
    if (swarm && !swarm.claim('refuge', botName, 300000)) return 'refuge occupied by teammate';
    try {
      const d0 = q.offset(DOOR[0], 0, DOOR[1]), d1 = d0.offset(0, 1, 0);
      const inside = body.pos.floored().equals(q) && body.sealed(); // already shut in by the reflex
      if (!inside && !body.hostiles(22, 8).length) { mem.refugeSkipAt = Date.now(); save(); return 'no hostiles nearby: skipping refuge'; }
      // The walk to the door returned at once from 16 blocks off ("dirt ... is out of reach", three nights running):
      // walk again, by a looser goal, until the door is in reach, and say where it got to if it is not.
      const out = new Vec3(q.x + DOOR[0] * 2, q.y, q.z + DOOR[1] * 2), reach = () => d1.offset(0.5, 0.5, 0.5).distanceTo(body.pos.offset(0, 1.6, 0)) < 4.5;
      if (!inside) {
      // Two blocks shut the door. Respawned with nothing, it walked in with 0 and stood in the open box until two skeletons
      // killed it (life #219): dig two dirt first, as near the door as there is any.
      const blocksHeld = () => FILLER.reduce((a, k) => a + has(k), 0);
      // Two were not enough: the walk to the door spent them on steps, and the door stood open all night (life #243).
      // ...but in 40 s at most: hunting the four, it wandered 6 minutes in the water of the pit by spawn, and zombies came (life #249).
      if (blocksHeld() < 2 && !(body.solid(d0) && body.solid(d1))) { const tb = Date.now(); await tryDo(() => withTimeout(sk.dirtForBridge(3), 10000, 'dirt for the door')); if (blocksHeld() < 2 && Date.now() - tb < 10000) await tryDo(() => withTimeout(sk.mine('dirt', 2 - blocksHeld()), Math.max(1000, 10000 - (Date.now() - tb)), 'dirt for the door')); trace(`refuge: ${blocksHeld()} blocks for the door`); }
      if (Math.hypot(out.x - body.pos.x, out.z - body.pos.z) > 30) await tryDo(() => sk.goTo(out.x, out.y, out.z)); // from afar (dusk on a trip): the long-walk route first
      for (let k = 0; k < 3 && !reach(); k++) { try { await body.goto(k === 0 ? new goals.GoalBlock(out.x, out.y, out.z) : new goals.GoalNear(out.x, out.y, out.z, 1 + k), 40000); } catch (e) { body.check(); trace(`refuge: walk to the door: ${e.message}`); } }
      // Stranded up high (the canopy of the spawn trees, or an old perch pillar 5 blocks up): no path down within the
      // pathfinder's 3-block drop, 'No path' three times, night falling (lives #222-223). Step off an edge with ground at
      // most 8 below, toward the door, take the small fall, and walk again.
      if (!reach() && bot.health > 8) {
        const f = body.pos.floored(); let best = null;
        for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const c = f.offset(x, 0, z); if (body.solid(c) || body.solid(c.offset(0, 1, 0))) continue;
          let d = 0; while (d < 10 && !body.solid(c.offset(0, -d - 1, 0))) d++;
          const g = c.offset(0, -d - 1, 0);
          if (d < 3 || d > 8 || body.isLava(g.offset(0, 1, 0)) || body.isLava(g)) continue;
          const score = Math.hypot(c.x - out.x, c.z - out.z); if (!best || score < best.score) best = { c, d, score };
        }
        if (best) {
          trace(`refuge: no path down from ${f}; stepping off toward the door (${best.d}-block drop)`);
          try { await bot.lookAt(best.c.offset(0.5, 1, 0.5), true); bot.setControlState('forward', true); await sleep(500); } finally { bot.clearControlStates(); }
          await sleep(1200);
          for (let k = 0; k < 2 && !reach(); k++) { try { await body.goto(new goals.GoalNear(out.x, out.y, out.z, 1 + k), 40000); } catch (e) { body.check(); trace(`refuge: walk to the door: ${e.message}`); } }
        }
      }
      if (!reach()) throw new Error(`could not get to the refuge door at ${d0} (stuck at ${body.pos.floored()}, ${Math.round(body.pos.distanceTo(d0))} away)`);
      await body.dig(body.at(d1), { door: true }); await body.dig(body.at(d0), { door: true });
      // The two door blocks are what closes it again: pick them up before going in (it came with 1 dirt and the door
      // stayed open).
      await body.gatherDrops([d0, d1], 4000);
      await walkSure(() => new goals.GoalBlock(q.x, q.y, q.z), 12000);
      for (const p of [d0, d1]) if (!body.solid(p)) await put(p);
      if (!body.sealed()) {
        await tryDo(() => body.goto(new goals.GoalBlock(q.x, q.y, q.z), 5000));
        for (const p of [d0, d1]) if (!body.solid(p)) await put(p);
      }
      if (!body.sealed()) {
        const f = body.pos.floored(), open = [];
        for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const y of [0, 1]) if (!body.solid(f.offset(x, y, z))) open.push(`${x},${y},${z}`);
        if (!body.solid(f.offset(0, 2, 0))) open.push('roof');
        throw new Error(`in the refuge at ${q} (standing at ${f}, ${fills()} blocks), but the door would not close; open: ${open.join(' ')}`);
      }
      }
      trace(`refuge: shut in at ${q}; waiting until clear`);
      const t = Date.now();
      // Morning, not dusk: sent in at dusk (tod 11300-12400 counts as day), it came straight back out after 5 s, twice.
      const morning = () => { const d = bot.tod?.(); return d == null ? body.isDay() : (d < 11300 || d > 23300); };
      // Waiting for health only helps when it can heal: at food 17 with nothing to eat it sat at 4 health the whole 10 minutes.
      const canHeal = () => bot.food >= 18 || body.foodCount() > 0;
      let clearSince = 0;
      // At 20 health it sat 245 s and then 198 s more (QwenVoyager4): with health, 90 s and out unless one is at the door.
      const cap = () => (bot.health >= 14 ? 90000 : 240000);
      while (Date.now() - t < cap() && !body.fatalist?.() && (body.shieldNow?.() ?? 1) > 0) {
        if (bot.health >= 14 && Date.now() - t > 30000 && !body.hostiles(8, 4).length) break;
        if (body.hostiles(22, 8).length === 0) { if (!clearSince) clearSince = Date.now(); if (Date.now() - clearSince >= 3000) break; }
        else clearSince = 0;
        if ((morning() && !(bot.health < 12 && canHeal())) || (body.isDay() && !canHeal() && !body.hostiles(14, 6).length)) break;
        try { await body.peekAttack?.(); } catch (_) {}
        await body.wait(1000); body.check();
      }
      // Out, and the door closed again for the next night.
      await body.dig(body.at(d1), { door: true }); await body.dig(body.at(d0), { door: true });
      await walkSure(() => new goals.GoalBlock(q.x + DOOR[0] * 2, q.y, q.z + DOOR[1] * 2), 12000);
      await body.collect(3, 1500);
      await put(d0); await put(d1);
      mem.lastShelteredAt = Date.now(); save();
      return `left the refuge after ${Math.round((Date.now() - t) / 1000)}s (hostiles ${body.hostiles(22, 8).length}); health ${Math.round(bot.health)}`;
    } finally { swarm?.release('refuge', botName); }
  }

  // ---- the voyage: arm up and propagate saplings, seeds, logs & spawn plots ----
  async function voyage() {
    if (body.dim !== 'overworld') throw new Error('voyages are in the overworld');
    const c = center(), t0 = Date.now();
    mem.forestryLife = mem.lives; mem.voyageAt = Date.now() - 1800000; save();
    trace(`voyage: spawn is about ${c.x},${c.y},${c.z}; ${summary()}`);
    mem.keepSaplings = true; save();
    const armWood = async () => {
      if (body.weapon()) return;
      if (has('planks') + has('log') * 4 >= 3) await tryDo(() => sk.obtain('wooden_sword', 1));
    };
    try {
      const localTrees = run.trees(64);
      if (localTrees.length >= 6) {
        trace(`voyage: ${localTrees.length} seed trees already near spawn; propagating locally`);
        if (!body.weapon() || has('log') < 4) {
          await tryDo(() => runTimed(90000, 'local spawn logs', () => sk.obtain('log', Math.max(has('log'), 4))));
          await armWood();
        }
        if (has('sapling') < 18 && body.isDay() && (bot.tod?.() ?? 0) < 9500 && bot.health >= 12) await tryDo(() => leafSaplings(18, 90000));
        if (has('wheat_seeds') < 16 && body.isDay() && (bot.tod?.() ?? 0) < 9500 && bot.health >= 14) await tryDo(() => runTimed(45000, 'collecting seeds', () => sk.mine('wheat_seeds', 16)));
      } else {
        let t = run.trees(160);
        if (run.trees(40).length < 12 && t.length >= 12) { trace(`voyage: trees ${Math.round(t[0].distanceTo(body.pos))} blocks away at ${t[0]}; walking there overland`); await tryDo(() => sk.walkOverland(t[0].x, t[0].z, 6)); }
        else if (t.length < 12) {
          const f = (mem.forests || []).filter((o) => o.dim === body.dim).sort((a, b) => Math.hypot(a.x - body.pos.x, a.z - body.pos.z) - Math.hypot(b.x - body.pos.x, b.z - body.pos.z))[0];
          if (f) { trace(`voyage: heading to the forest seen at ${f.x},${f.z} on ${f.at.slice(5, 16)}`); await tryDo(() => sk.goTo(f.x, f.y, f.z)); }
          else { trace('voyage: no forest known; exploring for one'); await tryDo(() => sk.explore({ hops: 8, step: 40, until: () => (run.trees(64).length >= 16 ? body.pos : null) })); }
        }
        run.noteForest();
        const tChop = Date.now();
        while (Date.now() - tChop < 240000 && body.isDay() && (bot.tod?.() ?? 0) < 9500 && bot.health >= 12 && (has('log') < 32 || has('sapling') < 16)) {
          const before = has('log');
          await tryDo(() => sk.obtain('log', has('log') + 5));
          await armWood();
          if (has('log') <= before) break;
          trace(`voyage: ${has('log')} logs, ${has('sapling')} saplings`);
        }
        if (has('sapling') < 8 && body.isDay() && (bot.tod?.() ?? 0) < 9500 && bot.health >= 12) await tryDo(() => leafSaplings(10, 120000));
        if (has('wheat_seeds') < 12 && body.isDay() && (bot.tod?.() ?? 0) < 9500 && bot.health >= 14) await tryDo(() => runTimed(45000, 'collecting seeds', () => sk.mine('wheat_seeds', 12)));
      }
    } finally { mem.keepSaplings = false; save(); }
    trace(`voyage: going home with ${has('log')} logs, ${has('sapling')} saplings, ${has('wheat_seeds')} seeds`);
    if (mem.hub && mem.hub.dim === body.dim && spawnTreeLogs() >= 160) { // home is the hub only once spawn already has trees: otherwise bring saplings to spawn!
      const n = await plantSaplings({ x: Math.round(body.pos.x), y: Math.round(body.pos.y), z: Math.round(body.pos.z) }, 16);
      await sk.goTo(mem.hub.x, mem.hub.y, mem.hub.z);
      const s = await tryDo(() => sk.stash(true));
      return `planted ${n} saplings at the forest; ${s || 'nothing stored'}; took ${Math.round((Date.now() - t0) / 60000)} min`;
    }
    await sk.goTo(c.x, c.y, c.z);
    const n = await plantSaplings(c, 48); if (n >= 4 || spawnTreeLogs() >= 60) { mem.voyageAt = Date.now(); save(); }
    const f = await tryDo(() => farm(c, 180000));
    const s = await tryDo(() => sk.stash(true));
    return `planted ${n} saplings; ${f || 'no farm'}; ${s || 'nothing stored'}; took ${Math.round((Date.now() - t0) / 60000)} min`;
  }

  // Coverage counters around spawn (cached when far away).
  function spawnWood() {
    const c = center();
    if (body.dim !== 'overworld' || Math.hypot(c.x - body.pos.x, c.z - body.pos.z) > 60) return mem.spawnWood ?? 0;
    mem.spawnWood = run.trees(110).length; save();
    return mem.spawnWood;
  }
  function spawnTreeLogs() {
    const c = center();
    if (body.dim !== 'overworld' || Math.hypot(c.x - body.pos.x, c.z - body.pos.z) > 72) return mem.spawnTreeLogs ?? 0;
    const n = run.trees(64).filter((p) => Math.hypot(p.x - c.x, p.z - c.z) >= 6).length;
    if (mem.spawnTreeLogs !== n) { mem.spawnTreeLogs = n; save(); }
    return n;
  }
  function spawnWheatCount() {
    const c = center();
    const lc = ledger().filter((e) => e.kind === 'wheat' && !e.gone && Math.hypot(e.x - c.x, e.z - c.z) < 80).reduce((a, e) => a + (e.n || 1), 0);
    if (body.dim === 'overworld' && Math.hypot(c.x - body.pos.x, c.z - body.pos.z) < 72) return body.blocks(['wheat'], 72, 1500).length;
    return lc;
  }
  function hasRipeNearby() {
    if (body.dim !== 'overworld') return false;
    return body.blocks(['wheat'], 28, 120).some((p) => Number(body.at(p)?.getProperties?.().age) >= 7);
  }

  // Up a tree: the saplings planted at spawn grew into a canopy, and most respawns now land on it (y 78-86), where the
  // pathfinder (3-block drops) finds no way down. Dig straight down through leaves and logs to the ground.
  const treeUnder = () => /_leaves$|_log$/.test(body.at(body.pos.offset(0, -0.5, 0).floored())?.name || '');
  const highUp = () => { const f = body.pos.floored(); let d = 1; while (d < 12 && !(body.solid(f.offset(0, -d, 0)) && !/_leaves$|_log$/.test(body.at(f.offset(0, -d, 0))?.name || ''))) d++; return d - 1; };
  function upATree() { return body.dim === 'overworld' && treeUnder() && highUp() >= 3; }
  // The ground under the leaves: the first solid block that is not tree. Under one respawn tree there was a hole into the
  // spawn cave, and digging the leaves underfoot dropped it 22 blocks into it (life #240, dead in 10 s).
  const TREE = /_leaves$|_log$/;
  const groundBelow = (x, y, z) => { for (let d = 1; d < 40; d++) { const q = new Vec3(x, y - d, z); if (body.solid(q) && !TREE.test(body.at(q)?.name || '')) return y - d; } return null; };
  async function getDown() {
    const from = body.pos.floored(), sp = body.spawnGround?.();
    // Spawn ground is y 68-72, so the cave lip at y 59-63 looked like a drop under a tree. getDown then dug
    // underfoot for a minute without moving (QwenVoyager2 stuck_pos at -63,60,213). Only leave an actual treetop.
    if (!upATree()) return `not up a tree at ${from}`;
    const safe = (g) => g !== null && (!sp || g >= sp.y - 4);
    if (!safe(groundBelow(from.x, from.y, from.z))) {
      const spots = [];
      for (let dx = -5; dx <= 5; dx++) for (let dz = -5; dz <= 5; dz++) {
        const p = from.offset(dx, 0, dz);
        if (!TREE.test(body.at(p.offset(0, -1, 0))?.name || '') || body.solid(p) || body.solid(p.offset(0, 1, 0))) continue;
        const g = groundBelow(p.x, p.y, p.z); if (safe(g)) spots.push({ p, g, d: Math.hypot(dx, dz) });
      }
      spots.sort((a, b) => a.d - b.d || b.g - a.g);
      trace(`get down: a drop into the cave below ${from}; ${spots.length ? `crossing the leaves to ${spots[0].p} first` : 'no safer spot on this tree'}`);
      if (!spots.length) {
        const c = center();
        await tryDo(() => body.goto(new goals.GoalNear(c.x, Math.max(c.y, from.y), c.z, 4), 12000));
        return `stayed on the leaves above the cave at ${body.pos.floored()}`;
      }
      for (const s of spots.slice(0, 3)) { if (await tryDo(async () => { await body.goto(new goals.GoalBlock(s.p.x, s.p.y, s.p.z), 10000); return true; })) break; }
    }
    const until = Date.now() + 20000;
    for (let i = 0; i < 14 && treeUnder() && Date.now() < until; i++) { await tryDo(() => body.dig(body.at(body.pos.offset(0, -0.5, 0).floored()), { overDrop: true })); await sleep(600); }
    return `down from the treetop at ${from} to ${body.pos.floored()}`;
  }
  // Telemetry: every call of each subroutine, its time and whether it worked (agent/telemetry.js).
  patchSpawn = T.track('estate.patchSpawn', patchSpawn); plantHome = T.track('estate.plantHome', plantHome); lightSpawn = T.track('estate.lightSpawn', lightSpawn); plantSaplings = T.track('estate.plantSaplings', plantSaplings); plantSeeds = T.track('estate.plantSeeds', plantSeeds); till = T.track('estate.till', till); farm = T.track('estate.farm', farm); harvest = T.track('estate.harvest', harvest); feedAnimals = T.track('estate.feedAnimals', feedAnimals); leafSaplings = T.track('estate.leafSaplings', leafSaplings); walkSure = T.track('estate.walkSure', walkSure); buildRefuge = T.track('estate.buildRefuge', buildRefuge); useRefuge = T.track('estate.useRefuge', useRefuge); { const u = useRefuge; useRefuge = (...a) => (body.shielded ? body.shielded('refuge', () => u(...a)) : u(...a)); } voyage = T.track('estate.voyage', voyage); getDown = T.track('estate.getDown', getDown);
  return { upATree, getDown, feedAnimals, fills, refuge, buildRefuge, useRefuge, center, unlit, lightSpawn, spawnHoles, patchSpawn, plantHome, voyage, farm: () => farm(center()), harvest, ripeFarms, summary, spawnWood, spawnTreeLogs, spawnWheatCount, hasRipeNearby, leafSaplings, plantSaplings: () => plantSaplings(center()) };
};
