// Dedicated villager+ homestead farmer: bottleneck-prioritized trees/saplings, 2x2 infinite well, 9x9 farms, lighting, fortification & bread chest.
const { goals, Vec3, withTimeout, SIDES } = require('./body');
const T = require('../../agent/telemetry');
const storage = require('./storage');

const TARGET_PLOTS = 1000; // a big farm: plots keep growing out round the anchor
const PERIM_R = 18;
const CLEAR_TOP = /^(short_grass|tall_grass|fern|large_fern|dead_bush|dandelion|poppy|azure_bluet|oxeye_daisy|cornflower|allium|snow|.*_tulip|leaf_litter)$/;
const SAPLING_RE = /_sapling$|^mangrove_propagule$/;
const FENCE_RE = /_fence$/;
const GATE_RE = /_fence_gate$/;
const SOIL_RE = /^(grass_block|dirt|podzol|coarse_dirt|rooted_dirt|moss_block)$/;
const CAVE_CLUTTER = /^(cobbled_deepslate|tuff|diorite|granite|andesite|netherrack|gravel|leaf_litter|flint|rotten_flesh|raw_copper|lapis_lazuli|redstone)$/;
const LOG_NAMES = ['oak_log', 'birch_log', 'spruce_log', 'dark_oak_log', 'acacia_log', 'jungle_log', 'cherry_log', 'mangrove_log', 'pale_oak_log'];
const LEAF_NAMES = ['oak_leaves', 'birch_leaves', 'spruce_leaves', 'dark_oak_leaves', 'acacia_leaves', 'jungle_leaves', 'cherry_leaves', 'azalea_leaves', 'flowering_azalea_leaves', 'mangrove_leaves', 'pale_oak_leaves'];
const SLAB_NAMES = ['oak_slab', 'spruce_slab', 'birch_slab', 'jungle_slab', 'acacia_slab', 'dark_oak_slab', 'mangrove_slab', 'cherry_slab', 'pale_oak_slab', 'cobblestone_slab', 'stone_slab'];
const WATERLOG_BLOCK_NAMES = [...LEAF_NAMES, ...SLAB_NAMES];
const LEAF_ITEM_RE = /_leaves$/;
const SLAB_ITEM_RE = /^(oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak|cobblestone|stone)_slab$/;
const SAPLING_BLOCK_NAMES = ['oak_sapling', 'birch_sapling', 'spruce_sapling', 'dark_oak_sapling', 'acacia_sapling', 'jungle_sapling', 'cherry_sapling', 'mangrove_propagule', 'pale_oak_sapling'];
const REACH = 4.3;

module.exports = (body, sk, estate, run, log, mem, save, opts = {}) => {
  const { swarm = null, botName = body.bot?.username || 'QwenVoyager', say = null, reportMs = 180000, role = 'runner' } = opts;
  const bot = body.bot;
  const has = (n) => body.count(n);
  const countMatch = (re) => (body.items?.() || []).filter((i) => re.test(i.name)).reduce((a, i) => a + i.count, 0);
  const findMatch = (re) => (bot.inventory?.items?.() || []).find((i) => re.test(i.name));
  const idOf = (n) => bot.registry.itemsByName[n]?.id;
  const tryDo = async (f) => { try { return await f(); } catch (e) { body.check(); return null; } };
  const runCapped = async (ms, why, fn) => {
    const timer = setTimeout(() => { if (!body.cancelled) body.cancelled = why; }, ms);
    try { return await fn(); }
    catch (e) {
      if (body.cancelled === why || String(e?.message || '').includes(why)) {
        if (body.cancelled === why) body.cancelled = null;
        return null;
      }
      body.check();
      return null;
    } finally {
      clearTimeout(timer);
      if (body.cancelled === why) body.cancelled = null;
    }
  };
  const lastFedAt = new Map();
  const chestFailUntil = new Map();
  let cachedPlots = 0, cachedPlotsAt = 0, lastBottleneck = 'init';
  const darkCache = { at: 0, spots: [] }, perimCache = { at: 0, stat: null }, dryWaterCache = { at: 0, sites: [] };
  let seedFailAt = 0;
  const yieldTick = () => new Promise((r) => setImmediate(r));
  const stats = { windowAt: Date.now(), harvested: 0, plotsNew: 0, breadBaked: 0, breadTossed: 0 };

  function recordPlot(p) {
    mem.ledger ||= [];
    if (!mem.ledger.some((e) => e.dim === 'overworld' && e.x === p.x && e.y === p.y && e.z === p.z)) {
      mem.ledger.push({ x: p.x, y: p.y, z: p.z, dim: 'overworld', plantedAt: Date.now() });
      cachedPlots++;
    }
    mem.places ||= {};
    mem.places.farm ||= { x: p.x, y: p.y, z: p.z, dim: 'overworld', farm: true };
  }

  function livePlotCount() {
    const c = estate.center(), ledger = (mem.ledger || []).filter((e) => e.dim === 'overworld' && Math.hypot(e.x - c.x, e.z - c.z) < 90).length;
    if (body.dim !== 'overworld' || !body.pos || dist2D(body.pos, c) >= 80) return Math.max(ledger, estate.spawnWheatCount());
    const now = Date.now();
    if (!cachedPlotsAt || now - cachedPlotsAt > 8000) {
      // Counted around the bot, the farm 'shrank' 13 -> 10 whenever it walked off: count around the estate, and keep the ledger.
      const liveWheat = body.blocks(['wheat'], 72, 1500).filter((p) => dist2D(p, c) < 90).length;
      if (mem.ledger?.length && typeof body.at === 'function') {
        const prevLen = mem.ledger.length;
        mem.ledger = mem.ledger.filter((e) => {
          if (e.dim !== 'overworld' || (e.kind && e.kind !== 'wheat')) return true;
          const p = new Vec3(e.x, e.y, e.z);
          if (dist2D(p, body.pos) > 48) return true;
          const b = body.at(p), abv = body.at(p.offset(0, 1, 0));
          if (!b || !abv) return true;
          return b.name === 'wheat' || b.name === 'farmland' || abv.name === 'wheat';
        });
        if (mem.ledger.length !== prevLen) save();
      }
      const ledgerNow = (mem.ledger || []).filter((e) => e.dim === 'overworld' && Math.hypot(e.x - c.x, e.z - c.z) < 90).length;
      cachedPlots = Math.max(liveWheat, ledgerNow);
      cachedPlotsAt = now;
    }
    return cachedPlots;
  }

  // Wheat planted on ledges in the ravine beside the estate (y 52-56) drew farmers down to harvest it, and they fell in
  // and were trapped: 40+ falls in 4 h. From estate height, nothing in the cave under it is a farm target.
  const caveSpot = (p) => { const sp = body.spawnGround?.(); return !!(sp && body.dim === 'overworld' && Math.hypot(p.x - sp.x, p.z - sp.z) < 60 && p.y < sp.y - 5 && p.y > sp.y - 50); };
  // But every plot the farm has is down there (the plateau's only water falls into those caves), so wheat and farmland
  // stay targets until the surface farm by the anchor has its own: no food otherwise.
  const FARM_ANCHOR = { x: -101, y: 79, z: 213 }; // water near the surface, away from the plateau edge (the owner's pick)
  const anchor = () => mem.farmAnchor || FARM_ANCHOR;
  const anchorHere = (c) => { const a = anchor(); return body.dim === 'overworld' && Math.hypot(a.x - c.x, a.z - c.z) < 80; };
  const ANCHOR_R = 32;
  let surfCache = { at: 0, n: 0 };
  const surfacePlots = () => {
    if (Date.now() - surfCache.at < 30000) return surfCache.n;
    const a = anchor();
    surfCache = { at: Date.now(), n: body.blocks(['farmland'], 64, 1500).filter((p) => Math.hypot(p.x - a.x, p.z - a.z) <= ANCHOR_R && p.y >= a.y - 6).length };
    return surfCache.n;
  };
  const cropsInCaveOk = () => surfacePlots() < 24; // (no anchor here: no surface plots, so crops anywhere, as before)
  const farmBlocks = (names, d, n) => {
    const all = body.blocks(names, d, n), sp = body.spawnGround?.();
    if (!sp || body.pos.y < sp.y - 4) return all;
    if (names.every((x) => x === 'wheat' || x === 'farmland') && cropsInCaveOk()) return all;
    return all.filter((p) => !caveSpot(p));
  };
  const eyeDist = (p) => p.offset(0.5, 0.8, 0.5).distanceTo(body.pos.offset(0, 1.5, 0));
  const dist2D = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  const areaSafe = () => body.dim === 'overworld' && !body.hostiles(14, 5).length && (bot.health >= 10 || (bot.food < 18 && body.foodCount() === 0));
  const hasHoe = () => (body.items?.() || []).some((i) => /_hoe$/.test(i.name));
  const hasPick = () => !!(body.best?.('pickaxe') || (body.items?.() || []).some((i) => /_pickaxe$/.test(i.name)));
  const isStillWater = (p) => { const b = body.at(p); return !!(b && body.isWater(p) && Number(b.getProperties?.().level ?? b.metadata ?? 0) === 0); };
  const isWaterlogged = (p) => { const props = body.at(p)?.getProperties?.(); return !!(props && (props.waterlogged === true || props.waterlogged === 'true')); };
  const isHydratingWater = (p) => isStillWater(p) || isWaterlogged(p);
  function findEstateWaters(c, r = 64) {
    const seen = new Set(), out = [];
    const add = (w) => {
      if (!w) return;
      const q = w.floored ? w.floored() : new Vec3(w.x, w.y, w.z);
      const k = `${q.x},${q.y},${q.z}`;
      if (seen.has(k)) return;
      seen.add(k); out.push(q);
    };
    for (const w of farmBlocks(['water'], r, 1200)) {
      if (isStillWater(w) && body.isAir(w.offset(0, 1, 0))) add(w);
    }
    for (const w of body.blocks(WATERLOG_BLOCK_NAMES, r, 600)) {
      const abv = body.at(w.offset(0, 1, 0))?.name || '';
      if (isWaterlogged(w) && (body.isAir(w.offset(0, 1, 0)) || CLEAR_TOP.test(abv))) add(w);
    }
    for (const w of mem.farmWater || []) {
      if (!w || (w.dim && w.dim !== 'overworld')) continue;
      const q = new Vec3(w.x, w.y, w.z);
      if (dist2D(q, c) <= r && isHydratingWater(q)) add(q);
    }
    return out;
  }

  function ensurePerimeter(c) {
    if (!mem.farmPerimeter || dist2D(mem.farmPerimeter, { x: c.x, z: c.z }) > 64) {
      mem.farmPerimeter = { cx: Math.round(c.x), cy: Math.round(c.y), cz: Math.round(c.z), r: PERIM_R };
      save();
    }
    return mem.farmPerimeter;
  }

  function surfaceY(x, z, cy) {
    for (let y = cy + 10; y >= cy - 10; y--) {
      const p = new Vec3(x, y, z), b = body.at(p);
      if (!b) return null;
      if (b.name === 'air' || b.name === 'cave_air' || b.name === 'wheat' || CLEAR_TOP.test(b.name)) continue;
      if (/leaves|_log$|_stem$|_fence$|_fence_gate$|torch$/.test(b.name)) continue;
      if (body.isWater(p) || body.isLava(p)) return null;
      if (b.boundingBox === 'block') return y;
    }
    return null;
  }

  // Targets a walk could not reach (ledges, the cave, behind the wall), and the ones beside them, sit out 10 minutes.
  // Sorted nearest first, two such crops by the bot ended every sweep (two walks that went nowhere = stop) while
  // 180-220 ripe wheat waited on the estate for 3 hours.
  const unreach = new Map();
  const pk = (p) => `${p.x},${p.y},${p.z}`;
  const reachableCrop = (p) => (unreach.get(pk(p)) || 0) < Date.now();
  function markUnreach(p, left) {
    const until = Date.now() + 300000; unreach.set(pk(p), until);
    for (let i = left.length - 1; i >= 0; i--) if (left[i].distanceTo(p) <= 1.5) { unreach.set(pk(left[i]), until); left.splice(i, 1); }
    if (unreach.size > 4000) for (const [k, t] of unreach) if (t < Date.now()) unreach.delete(k);
    T.record('farmer.sweep.unreachable', true, 0, pk(p));
  }
  async function sweepBatch(targets, fn, { allowUnderfoot = false, maxWalks = 10, ms = 14000, onClusterDone = null } = {}) {
    const left = targets.filter(reachableCrop), until = Date.now() + ms;
    let done = 0, walks = 0, stuckWalks = 0;
    while (left.length && Date.now() < until && walks < maxWalks) {
      if (!areaSafe()) break;
      await body.gate();
      if (bot.pathfinder.movements) bot.pathfinder.movements.allowSprinting = false;
      const feet = body.pos.floored(), inReach = [];
      for (let i = left.length - 1; i >= 0; i--) {
        const p = left[i];
        if (!allowUnderfoot && Math.hypot(p.x - feet.x, p.z - feet.z) < 0.7 && Math.abs(p.y - (feet.y - 1)) <= 1) continue;
        if (eyeDist(p) <= REACH) { inReach.push(p); left.splice(i, 1); }
      }
      if (!inReach.length) {
        left.sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos));
        const next = left[0];
        if (eyeDist(next) <= REACH) { inReach.push(left.shift()); }
        else {
          if (dist2D(next, body.pos) > 76) break;
          walks++;
          const wp0 = body.pos.clone();
          let failed = false;
          try { await body.near(next, 2, 12000); } catch (e) { body.check(); failed = true; }
          const moved = body.pos.distanceTo(wp0) >= 1.2;
          if (failed || (!moved && eyeDist(next) > REACH)) markUnreach(next, left); // drops it and its neighbours from this sweep
          if (!moved) {
            if (++stuckWalks >= 5) break;
          } else stuckWalks = 0;
          continue;
        }
      }
      inReach.sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos));
      for (const p of inReach) {
        if (!areaSafe() || Date.now() >= until) break;
        if (await fn(p)) done++;
      }
      if (onClusterDone && inReach.length) await onClusterDone();
    }
    return done;
  }

  async function clearCover(abovePos) {
    const b = body.at(abovePos);
    if (!b || b.name === 'air' || b.name === 'cave_air') return true;
    if (!CLEAR_TOP.test(b.name)) return false;
    await tryDo(() => body.dig(b, { force: true }));
    const after = body.at(abovePos)?.name;
    return after === 'air' || after === 'cave_air';
  }

  async function waitBlock(pos, pred, maxMs = 450) {
    const end = Date.now() + maxMs;
    for (;;) {
      if (pred(body.at(pos))) return true;
      if (Date.now() >= end) return false;
      await body.wait(60);
    }
  }

  const WALL_FILLER = ['dirt', 'cobblestone', 'cobbled_deepslate', 'andesite', 'diorite', 'granite', 'coarse_dirt'];
  const pickWallFiller = () => WALL_FILLER.find((n) => has(n) > 0) || null;
  const isWellCell = (p) => {
    const fw = mem.farmWell;
    return !!(fw && p && p.x >= fw.x && p.x <= fw.x + 1 && p.z >= fw.z && p.z <= fw.z + 1 && p.y === fw.y);
  };
  function connectedStill(p, cap = 8) {
    const start = p.floored();
    if (!isStillWater(start)) return 0;
    const seen = new Set([start.toString()]), q = [start];
    let n = 0;
    while (q.length && n < cap) {
      const cur = q.shift(); n++;
      for (const [dx, dz] of SIDES) {
        const nb = cur.offset(dx, 0, dz), k = nb.toString();
        if (seen.has(k) || !isStillWater(nb)) continue;
        seen.add(k); q.push(nb);
      }
    }
    return n;
  }
  const naturalBody = (p) => connectedStill(p, 8) >= 8;
  function hydratesActive(p) {
    const c = p.floored();
    for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) {
      for (const dy of [0, -1]) {
        if (body.at(c.offset(dx, dy, dz))?.name === 'farmland') return true;
      }
      for (const dy of [0, 1]) {
        if (body.at(c.offset(dx, dy, dz))?.name === 'wheat') return true;
      }
    }
    return false;
  }
  const isSpilledWater = (p) => isStillWater(p) && (!SIDES.every(([dx, dz]) => body.solid(p.offset(dx, 0, dz))) || body.at(p.offset(0, -1, 0))?.name === 'farmland');
  const reclaimable = (p) => {
    const q = p.floored();
    return isStillWater(q) && body.isAir(q.offset(0, 1, 0)) && !isWellCell(q) && !naturalBody(q) && !hydratesActive(q)
      && !swarm?.isClaimedByOther?.(`water:${q.x},${q.y},${q.z}`, botName)
      && !swarm?.isClaimedPos?.(body.dim, q, botName, 2);
  };
  const farmSafeWaterSource = (p) => {
    const q = p.floored();
    return isStillWater(q) && body.isAir(q.offset(0, 1, 0))
      && !swarm?.isClaimedByOther?.(`water:${q.x},${q.y},${q.z}`, botName)
      && (isWellCell(q) || naturalBody(q) || reclaimable(q))
      && (!caveSpot(q) || body.pos.y < (body.spawnGround?.()?.y ?? -999) - 4); // in the cave already: its water is the nearest
  };
  function recordFarmWater(p, kind = 'pocket') {
    const q = p.floored();
    mem.farmWater = (mem.farmWater || []).filter((w) => !(w && w.x === q.x && w.y === q.y && w.z === q.z))
      .concat([{ x: q.x, y: q.y, z: q.z, dim: 'overworld', kind, by: botName, at: Date.now() }]).slice(-64);
    save();
  }
  function removeFarmWater(p) {
    const q = p.floored();
    if (!(mem.farmWater || []).length) return;
    const prev = mem.farmWater.length;
    mem.farmWater = mem.farmWater.filter((w) => !(w && w.x === q.x && w.y === q.y && w.z === q.z));
    if (mem.farmWater.length !== prev) save();
  }
  async function containBasin(cell) {
    const c = cell.floored();
    if (body.isProtected(c) || body.lavaNear(c)) return false;
    const floor = c.offset(0, -1, 0);
    if (!body.solid(floor)) {
      const mat = pickWallFiller();
      if (!mat || body.isProtected(floor) || body.isLava(floor)) return false;
      await tryDo(() => body.placeAt(floor, mat));
      if (!body.solid(floor)) return false;
    }
    for (const [dx, dz] of SIDES) {
      const side = c.offset(dx, 0, dz);
      if (body.solid(side)) continue;
      const sn = body.at(side)?.name || '';
      if (body.isProtected(side) || /^(farmland|wheat|chest)$/.test(sn) || body.isWater(side) || body.isLava(side)) return false;
      const mat = pickWallFiller();
      if (!mat) return false;
      await clearCover(side);
      await tryDo(() => body.placeAt(side, mat));
      if (!body.solid(side)) return false;
    }
    return true;
  }

  async function pourBucketAt(target, { requireContained = false } = {}) {
    const bkt = body.find('water_bucket');
    if (!bkt) return false;
    const t = target.floored();
    if (requireContained && !(await containBasin(t))) return false;
    await body.equip(bkt);
    await bot.lookAt(t.offset(0.5, 0, 0.5), true);
    await body.wait(120);
    if (typeof bot.activateItem === 'function') bot.activateItem();
    else await withTimeout(bot.activateBlock(body.at(t.offset(0, -1, 0)), new Vec3(0, 1, 0)), 3000, 'water');
    await waitBlock(t, () => isStillWater(t), 450);
    if (!body.isWater(t) && typeof bot.activateBlock === 'function' && has('water_bucket') > 0) {
      await tryDo(() => withTimeout(bot.activateBlock(body.at(t.offset(0, -1, 0)), new Vec3(0, 1, 0)), 3000, 'water_fb'));
      await waitBlock(t, () => isStillWater(t), 450);
    }
    return isStillWater(t);
  }

  async function ensureWaterlogCoverItem() {
    let leaf = findMatch(LEAF_ITEM_RE);
    if (leaf) return leaf;
    if (!body.find('shears') && has('iron_ingot') >= 5 && has('bucket') + has('water_bucket') >= 2 && typeof sk?.obtain === 'function') {
      await tryDo(() => sk.obtain('shears', 1, 1));
    }
    const shears = body.find('shears');
    if (shears && typeof body.dig === 'function') {
      const nearLeaves = body.blocks(LEAF_NAMES, 12, 16)
        .filter((q) => !isWaterlogged(q) && !body.isProtected(q) && !body.lavaNear(q))
        .slice(0, 4);
      for (const lp of nearLeaves) {
        if (findMatch(LEAF_ITEM_RE)) break;
        const blk = body.at(lp);
        if (!blk || !LEAF_ITEM_RE.test(blk.name || '')) continue;
        await tryDo(async () => {
          await body.near(lp, 3, 8000);
          await body.equip(shears);
          await body.dig(blk, { force: true });
          await body.collect?.(6, 2500, { points: [lp], want: LEAF_ITEM_RE });
        });
      }
      leaf = findMatch(LEAF_ITEM_RE);
      if (leaf) return leaf;
    }
    let slab = findMatch(SLAB_ITEM_RE);
    if (slab) return slab;
    if (typeof sk?.obtain === 'function') {
      if (has('cobblestone') >= 3) {
        await tryDo(() => sk.obtain('cobblestone_slab', 6, 1));
      } else if (has('planks') >= 3 || has('log') >= 1) {
        const pItem = (bot.inventory?.items?.() || []).find((i) => /_planks$/.test(i.name));
        const slabName = pItem ? pItem.name.replace('_planks', '_slab') : 'oak_slab';
        await tryDo(() => sk.obtain(slabName, 6, 1));
      }
      slab = findMatch(SLAB_ITEM_RE);
      if (slab) return slab;
    }
    return null;
  }

  async function coverWaterWithWalkable(cell) {
    const c = cell.floored();
    if (isWellCell(c)) return false;
    if (isWaterlogged(c)) return true;
    if (!isStillWater(c)) return false;
    const item = await ensureWaterlogCoverItem();
    if (!item) return false;
    if (body.pos.floored().equals(c)) {
      const rim = SIDES.map(([dx, dz]) => c.offset(dx, 0, dz)).find((r) => body.solid(r) && !body.solid(r.offset(0, 1, 0)) && !body.solid(r.offset(0, 2, 0)));
      if (rim) await tryDo(() => body.goto(new goals.GoalNear(rim.x, rim.y + 1, rim.z, 1), 8000));
    }
    const floor = body.at(c.offset(0, -1, 0));
    if (!floor || !body.solid(c.offset(0, -1, 0))) return false;
    await tryDo(async () => {
      await body.equip(item);
      await bot.lookAt(c.offset(0.5, 0.2, 0.5), true);
      await body.wait(80);
      await withTimeout(bot.placeBlock(floor, new Vec3(0, 1, 0)), 3000, 'waterlog');
      await waitBlock(c, () => isWaterlogged(c), 450);
    });
    if (isWaterlogged(c)) {
      recordFarmWater(c, 'waterlogged');
      dryWaterCache.at = 0;
      return true;
    }
    return false;
  }

  async function scoopStill(p) {
    const q = p.floored();
    if (!has('bucket') || !isStillWater(q) || isWellCell(q) || naturalBody(q) || hydratesActive(q)) return false;
    const key = `water:${q.x},${q.y},${q.z}`;
    if (swarm && !swarm.claim(key, botName, 20000)) return false;
    swarm?.claimPos?.(body.dim, q, botName, 2, 20000);
    try {
      await tryDo(() => body.near(q.offset(0, 1, 0), 2, 10000));
      if (!has('bucket') || !isStillWater(q) || isWellCell(q) || naturalBody(q) || hydratesActive(q)) return false;
      const before = has('water_bucket');
      await body.equip(body.find('bucket'));
      await bot.lookAt(q.offset(0.5, 0.5, 0.5), true);
      await body.wait(100);
      if (typeof bot.activateItem === 'function') bot.activateItem();
      else if (typeof bot.activateBlock === 'function') await tryDo(() => withTimeout(bot.activateBlock(body.at(q), new Vec3(0, 1, 0)), 2500, 'scoop'));
      const ok = await waitBlock(q, () => !isStillWater(q) || has('water_bucket') > before, 450);
      if (ok && (!isStillWater(q) || has('water_bucket') > before)) { removeFarmWater(q); return true; }
      return false;
    } finally {
      swarm?.release?.(key, botName);
    }
  }

  async function reclaimStrayWater(c, maxScoops = 2) {
    if (!has('bucket') || !areaSafe()) return 0;
    const cands = farmBlocks(['water'], 48, 300)
      .filter((w) => dist2D(w, c) <= 44 && Math.abs(w.y - c.y) <= 16 && reclaimable(w))
      .sort((a, b) => (isSpilledWater(b) - isSpilledWater(a)) || (a.distanceTo(body.pos) - b.distanceTo(body.pos)));
    let scooped = 0;
    for (const w of cands) {
      if (scooped >= maxScoops || !has('bucket') || !areaSafe()) break;
      if (await tryDo(() => scoopStill(w))) scooped++;
    }
    if (scooped) log(`[farmer] reclaimed ${scooped} stray water source(s)`);
    return scooped;
  }

  async function plantOne(soilPos) {
    if (!has('wheat_seeds')) return false;
    const b = body.at(soilPos), abv = body.at(soilPos.offset(0, 1, 0));
    if (b?.name !== 'farmland' || !abv || (abv.name !== 'air' && abv.name !== 'cave_air')) return false;
    await body.equip(body.find('wheat_seeds'));
    await bot.lookAt(soilPos.offset(0.5, 1, 0.5), true);
    await withTimeout(bot.activateBlock(b, new Vec3(0, 1, 0)), 2500, 'plant');
    await waitBlock(soilPos.offset(0, 1, 0), (blk) => blk?.name === 'wheat', 450);
    if (body.at(soilPos.offset(0, 1, 0))?.name !== 'wheat') return false;
    recordPlot(soilPos);
    return true;
  }

  async function tillAndPlantOne(p) {
    const b = body.at(p);
    if (!b || !/^(dirt|grass_block|dirt_path|farmland)$/.test(b.name)) return false;
    if (body.isProtected(p) || body.lavaNear(p)) return false;
    if (b.name !== 'farmland') {
      if (!(await clearCover(p.offset(0, 1, 0)))) return false;
      const hoe = body.items().find((i) => /_hoe$/.test(i.name));
      if (!hoe) return false;
      await body.equip(hoe);
      await bot.lookAt(p.offset(0.5, 1, 0.5), true);
      await withTimeout(bot.activateBlock(body.at(p), new Vec3(0, 1, 0)), 2500, 'till');
      await waitBlock(p, (blk) => blk?.name === 'farmland', 450);
      if (body.at(p)?.name !== 'farmland') return false;
    }
    return plantOne(p);
  }

  function snapshotChest(items) {
    const m = { bread: 0, wheat: 0, seeds: 0, sapling: 0, torch: 0, log: 0, iron: 0, coal: 0, cobble: 0, bucket: 0, sword: 0, pick: 0 };
    for (const i of items) {
      if (i.name === 'bread') m.bread += i.count;
      else if (i.name === 'wheat') m.wheat += i.count;
      else if (i.name === 'wheat_seeds') m.seeds += i.count;
      else if (SAPLING_RE.test(i.name)) m.sapling += i.count;
      else if (i.name === 'torch') m.torch += i.count;
      else if (/_(log|stem)$/.test(i.name)) m.log += i.count;
      else if (i.name === 'iron_ingot') m.iron += i.count;
      else if (i.name === 'coal' || i.name === 'charcoal') m.coal += i.count;
      else if (i.name === 'cobblestone') m.cobble += i.count;
      else if (i.name === 'bucket' || i.name === 'water_bucket') m.bucket += i.count;
      else if (/_sword$/.test(i.name)) m.sword += i.count;
      else if (/_pickaxe$/.test(i.name)) m.pick += i.count;
    }
    return m;
  }

  function findFarmChests(c, maxDist = 36) {
    const out = [], seen = new Set();
    for (const p of (swarm?.shared?.farmChests || mem.farmChests || [])) {
      if (p.dim && p.dim !== 'overworld') continue;
      const v = new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), k = v.toString();
      if (seen.has(k) || dist2D(v, c) > maxDist) continue;
      seen.add(k);
      out.push(Object.assign(v, { entry: p }));
    }
    return out.sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos));
  }

  function chestTotals(c) {
    const st = { bread: 0, wheat: 0, seeds: 0, torch: 0, log: 0, iron: 0, coal: 0, cobble: 0, bucket: 0 };
    const chests = findFarmChests(c, 36).filter((ch) => kindOf(ch) !== 'kit');
    for (const ch of chests) {
      const s = ch.entry?.stored;
      if (s) for (const k of Object.keys(st)) st[k] += s[k] || 0;
      else st.bread += ch.entry?.breadCount || 0;
    }
    return { st, count: chests.length };
  }

  // Storage catalog: every farm chest entry keeps items {name: count}, free slots and when a bot last saw it, so a bot
  // walks to the chest that holds what it wants instead of opening them all.
  const itemsOf = (win) => { const m = {}; for (const i of win.containerItems()) m[i.name] = (m[i.name] || 0) + i.count; return m; };
  const catalogEntry = (p) => (swarm?.shared?.farmChests || mem.farmChests || []).find((e) => e && Math.floor(e.x) === p.x && Math.floor(e.y) === p.y && Math.floor(e.z) === p.z && (!e.dim || e.dim === 'overworld'));
  function catalogUpdate(entry, win) {
    if (!entry || !win) return;
    entry.items = itemsOf(win);
    entry.free = Math.max(0, (win.inventoryStart || 27) - win.containerItems().length);
    entry.seenAt = Date.now(); entry.seenBy = botName;
    entry.stored = snapshotChest(win.containerItems()); entry.breadCount = entry.stored.bread;
    swarm?.saveSoon?.(); save();
  }
  // A player (not one of the bots) seen opening a storage chest is a suspect; if the next bot to open it finds items
  // gone, that player is marked a thief: as bad as a kill.
  const chestSuspects = swarm ? (swarm._chestSuspects ||= new Map()) : new Map();
  const botClosedAt = swarm ? (swarm._chestClosedAt ||= new Map()) : new Map();
  const REP_THEFT = -40;
  if (typeof bot.on === 'function') bot.on('chestLidMove', (block, isOpen) => {
    try {
      if (!block?.position || !(Number(isOpen) > 0)) return;
      const p = block.position, k = `${p.x},${p.y},${p.z}`;
      if (!catalogEntry(p) || swarm?.isClaimedByOther?.(`chest:${k}`, '') || Date.now() - (botClosedAt.get(k) || 0) < 2500) return;
      const who = Object.values(bot.players || {}).filter((pl) => pl.entity && pl.username !== bot.username && !swarm?.isSelfOrTeammate?.(pl.username) && pl.entity.position.distanceTo(p.offset(0.5, 0.5, 0.5)) < 7)
        .sort((a, b) => a.entity.position.distanceTo(p) - b.entity.position.distanceTo(p))[0];
      if (who) { chestSuspects.set(k, { who: who.username, at: Date.now() }); log(`[farmer] storage: ${who.username} opened the chest at ${k}`); T.record('farmer.storage.playerOpen', true, 0, ''); }
    } catch (_) {}
  });
  function checkTheft(entry, p, now) {
    const k = `${p.x},${p.y},${p.z}`, sus = chestSuspects.get(k);
    if (!sus || !entry?.items || sus.at < (entry.seenAt || 0)) return;
    chestSuspects.delete(k);
    if ((entry.touchedAt || 0) > (entry.seenAt || 0)) return; // a bot moved items without cataloguing: no evidence
    const gone = Object.entries(entry.items).map(([n, c]) => [n, c - (now[n] || 0)]).filter(([, d]) => d > 0);
    if (!gone.length) return;
    const what = gone.map(([n, d]) => `${d} ${n}`).join(', ').slice(0, 120);
    swarm?.noteReputation?.(sus.who, REP_THEFT, 'theft');
    T.record('farmer.storage.theft', true, 0, '');
    log(`[farmer] storage: ${sus.who} took ${what} from the chest at ${k}; reputation ${swarm?.reputation?.(sus.who)?.score ?? '?'}`);
    try { say?.(`${sus.who} took ${what} from our storage. Noted.`); } catch (_) {}
  }
  async function withClaimedChest(pos, fn, { nearMs = 10000 } = {}) {
    const k = `chest:${pos.x},${pos.y},${pos.z}`, until = Date.now() + 5000;
    if (swarm) while (!swarm.claim(k, botName, 25000 + nearMs)) { if (Date.now() > until) return null; await body.wait(250); }
    let c;
    try {
      await body.near(pos, 3, nearMs);
      const blk = body.at(pos);
      // A block right over it holds the lid shut: 8 blaze rods lay under one of our own cobblestones for hours.
      const lid = body.at(pos.offset(0, 1, 0));
      if (blk?.name === 'chest' && lid && body.solid(lid.position) && /^(cobblestone|cobbled_deepslate|dirt|grass_block|coarse_dirt|gravel|sand|netherrack|stone|andesite|diorite|granite|\w+_planks|\w+_slab)$/.test(lid.name)) {
        const t = body.toolFor(lid), t0 = Date.now(); if (t) await withTimeout(bot.equip(t, 'hand'), 1500, 'x').catch(() => {});
        await withTimeout(bot.dig(lid, true), 8000, 'clearing the lid').catch(() => {}); await body.wait(250);
        T.record('farmer.chest.lid', !body.solid(lid.position), Date.now() - t0, lid.name);
      }
      if (blk?.name !== 'chest' || body.solid(pos.offset(0, 1, 0))) return null;
      c = await withTimeout(bot.openContainer(blk), 8000, 'opening farm chest');
      const entry = catalogEntry(pos);
      if (entry) { try { checkTheft(entry, pos, itemsOf(c)); } catch (_) {} }
      const r = await fn(c);
      if (entry) { try { catalogUpdate(entry, c); } catch (_) {} }
      return r;
    } finally {
      try { c?.close(); } catch (_) {}
      botClosedAt.set(`${pos.x},${pos.y},${pos.z}`, Date.now());
      if (swarm) swarm.release(k, botName);
    }
  }

  // Death chests: every death leaves its pack in a chest round spawn, hundreds by now. They hold the iron, buckets,
  // shears, tools, food and blocks the farm lacks (mining never made it a bucket). Empty the reachable ones of what
  // the farm uses; the bucket -> water well -> surface farm chain starts here.
  const SALVAGE = /^(iron_ingot|raw_iron|iron_block|iron_nugget|bucket|water_bucket|shears|\w+_pickaxe|\w+_axe|\w+_shovel|\w+_hoe|\w+_sword|shield|bread|cooked_\w+|baked_potato|carrot|potato|apple|golden_carrot|wheat|wheat_seeds|\w+_log|\w+_planks|stick|cobblestone|cobbled_deepslate|dirt|coal|charcoal|torch|\w+_sapling|\w+_leaves|iron_(helmet|chestplate|leggings|boots)|chest|crafting_table|furnace|bone_meal|bone)$/;
  let salvageFailAt = 0, salvageAt = 0;
  function ownedChestKeys(c) {
    const keys = new Set(findFarmChests(c, 400).map((p) => p.toString()));
    const add = (arr) => { for (const q of arr || []) if (q && (!q.dim || q.dim === 'overworld')) keys.add(new Vec3(Math.floor(q.x), Math.floor(q.y), Math.floor(q.z)).toString()); };
    add(mem.chests);
    add([mem.places?.base, mem.hub, mem.places?.hub].filter(Boolean));
    try { add(JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '../../memory/minecraft.json'), 'utf8')).chests); } catch (_) {}
    try {
      const dir = require('path').join(__dirname, '../../memory/bots');
      for (const b of require('fs').readdirSync(dir)) {
        const m = JSON.parse(require('fs').readFileSync(require('path').join(dir, b, 'minecraft.json'), 'utf8'));
        add(m.chests); add([m.hub, m.places?.base, m.places?.hub].filter(Boolean));
      }
    } catch (_) {}
    return keys;
  }
  let salvCache = { at: 0, list: [] };
  function salvageTargets(c, fresh = false) {
    mem.salvaged ||= {};
    if (!fresh && Date.now() - salvCache.at < 30000) return salvCache.list.filter((p) => !((mem.salvaged[p.toString()] || 0) > Date.now()));
    const owned = ownedChestKeys(c), sp = body.spawnGround?.(), now = Date.now();
    const list0 = body.blocks(['chest'], 112, 2500).filter((p) => !owned.has(p.toString()) && !((mem.salvaged[p.toString()] || 0) > now)
      && dist2D(p, c) < 120 && (!sp || p.y >= sp.y - 64) && !body.solid(p.offset(0, 1, 0)))
      .sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos));
    salvCache = { at: Date.now(), list: list0 };
    return list0;
  }
  // Trapped beside death chests with no pickaxe, wood or blocks (QwenVoyager2 on a chest at -92,65,208, 6 h of
  // returns): the tools to dig out are in reach. Open what is within arm's length, no walking, no claims on the 6 h map.
  const salvageNear = T.track('farmer.salvageNear', async (r = 4.5) => {
    const eye = body.pos.offset(0, 1.6, 0);
    const own = ownedChestKeys(estate.center());
    const near = body.blocks(['chest', 'trapped_chest', 'barrel'], 6, 12).filter((p) => !own.has(p.toString()) && p.offset(0.5, 0.5, 0.5).distanceTo(eye) <= r && (!/chest/.test(body.at(p)?.name || '') || !body.solid(p.offset(0, 1, 0))));
    if (!near.length) throw new Error('no chest within reach');
    let took = 0;
    for (const p of near.slice(0, 6)) {
      if (bot.inventory.emptySlotCount() < 2) break;
      let w = null;
      try {
        w = await withTimeout(bot.openContainer(body.at(p)), 6000, 'opening chest');
        for (const item of [...w.containerItems()]) {
          if (!SALVAGE.test(item.name) && !/^(dirt|cobblestone|cobbled_deepslate|stone|netherrack|torch)$/.test(item.name)) continue;
          if (!storage.maySalvage(storage.chestsOf(swarm, mem), item.name)) continue;
          if (bot.inventory.emptySlotCount() < 1) break;
          try { await withTimeout(w.withdraw(item.type, null, item.count), 4000, 'salvage'); took += item.count; } catch (_) {}
        }
      } catch (_) {} finally { try { w?.close(); } catch (_) {} }
    }
    log(`[farmer] salvage near: ${took} items from ${near.length} chests in reach (pick ${!!body.items?.().some?.((i) => /_pickaxe$/.test(i.name))}, logs ${has('oak_log') + has('birch_log') + has('spruce_log')})`);
    if (!took) throw new Error(`nothing useful in ${near.length} chests in reach`);
    return took;
  });
  const JUNK = /^(rotten_flesh|poisonous_potato|spider_eye|wheat_seeds_never)$/;
  async function salvageChests(c, maxChests = 10) {
    body.caveOk = true; // the death-chest pit is the cave under the estate: salvage is the one job that goes down there
    try { return await salvageChestsInner(c, maxChests); } finally { body.caveOk = false; salvCache.at = 0; }
  }
  async function salvageChestsInner(c, maxChests) {
    const cands = salvageTargets(c, true).slice(0, maxChests);
    let took = 0, opened = 0, broke = 0;
    const emptied = [];
    const t0 = Date.now();
    for (const p of cands) {
      if (bot.inventory.emptySlotCount() < 3) break; // pack full: store it (storeHaul runs next), never toss the haul
      mem.salvaged[p.toString()] = Date.now() + 1800000; // unreachable: try again in 30 min
      const o0 = opened;
      const n = await tryDo(() => withClaimedChest(p, async (win) => {
        opened++;
        let k = 0;
        // What the farm uses first, then everything else for storage.
        const all = [...win.containerItems()].filter((i) => !JUNK.test(i.name)).sort((a, b) => (SALVAGE.test(b.name) ? 1 : 0) - (SALVAGE.test(a.name) ? 1 : 0));
        for (const item of all) {
          if (bot.inventory.emptySlotCount() < 2) break;
          if (!storage.maySalvage(storage.chestsOf(swarm, mem), item.name)) continue; /* wooden tools and stone tools already at the cap stay in the death chest */
          try { await withTimeout(win.withdraw(item.type, null, item.count), 4000, 'salvage'); k += item.count; } catch (_) {}
        }
        if (!win.containerItems().length) { mem.salvaged[p.toString()] = Date.now() + 7 * 86400000; emptied.push(p); } // fully empty: break it after
        else if (!win.containerItems().some((i) => !JUNK.test(i.name))) mem.salvaged[p.toString()] = Date.now() + 7 * 86400000; // junk only
        else if (opened > o0) mem.salvaged[p.toString()] = Date.now() + 1200000; // pack full: back after storing
        return k;
      }, { nearMs: 25000 }));
      took += Number(n) || 0;
      // An emptied death chest is a chest for storage: break it (an axe if held) and pick it up.
      for (const q of emptied.splice(0)) {
        if (body.at(q)?.name !== 'chest') continue;
        const ax = bot.inventory.items().filter((i) => /_axe$/.test(i.name)).sort((a, b) => TIER(b.name) - TIER(a.name))[0];
        if (ax) await tryDo(() => body.equip(ax));
        await tryDo(() => body.dig(body.at(q), { force: true }));
        await tryDo(() => body.collect(5, 2000, { want: 'chest' }));
        if (body.at(q)?.name !== 'chest') broke++;
      }
    }
    if (broke) T.record('farmer.salvage.broke', true, 0, '');
    save();
    if (!took && !broke) salvageFailAt = Date.now();
    if (body.underground?.() || (body.spawnGround?.() && body.pos.y < body.spawnGround().y - 5)) await tryDo(() => sk.surface());
    log(`[farmer] salvage: ${took} items from ${opened}/${cands.length} death chests, ${broke} emptied ones broken (iron ${has('iron_ingot')}+${has('raw_iron')} raw, buckets ${has('bucket')}/${has('water_bucket')})`);
    T.record('farmer.salvage', took + broke > 0, Date.now() - t0, took + broke ? '' : (cands.length ? 'nothing useful or unreachable' : 'no chests'));
    return took + broke;
  }

  const KEEP = [[/_pickaxe$/, 1, true], [/_axe$/, 1, true], [/_shovel$/, 1, true], [/_hoe$/, 1, true], [/_sword$/, 1, true], [/^shield$/, 1],
    [/^(bucket|water_bucket)$/, 2], [/^iron_ingot$/, 9], [/^raw_iron$/, 12], [/^(coal|charcoal)$/, 16], [/_(log|stem)$/, 16], [/_planks$/, 16], [/^stick$/, 8],
    [/^torch$/, 32], [/^dirt$/, 64], [/^(cobblestone|cobbled_deepslate)$/, 64], [/^wheat_seeds$/, 64], [/^wheat$/, 63], [/_sapling$/, 16],
    [/^(bread|cooked_\w+|baked_potato|apple|carrot|golden_carrot|sweet_berries)$/, 16], [/^bone_meal$/, 16], [/^crafting_table$/, 1], [/^chest$/, 2],
    [/^shears$/, 1], [/^furnace$/, 1], [/_fence(_gate)?$/, 16], [/^(iron|diamond|netherite|golden|chainmail|leather)_(helmet|chestplate|leggings|boots)$/, 0]];
  const TIER = (n) => (/^netherite/.test(n) ? 6 : /^diamond/.test(n) ? 5 : /^iron/.test(n) ? 4 : /^stone/.test(n) ? 3 : /^golden/.test(n) ? 2 : 1);
  // Items above what a farmer carries: [item, count] to put in storage.
  function surplus() {
    const items = bot.inventory.items(), out = [], left = new Map();
    for (const it of items) {
      const rule = KEEP.findIndex(([re]) => re.test(it.name));
      if (rule < 0) { out.push([it, it.count]); continue; }
      const [, cap, tool] = KEEP[rule];
      if (tool) {
        const best = storage.keepWornTool(items, KEEP[rule][0]);
        if (it !== best) out.push([it, it.count]);
        continue;
      }
      const kept = left.has(rule) ? left.get(rule) : cap;
      const keep = Math.min(kept, it.count);
      left.set(rule, kept - keep);
      if (it.count - keep > 0) out.push([it, it.count - keep]);
    }
    return out;
  }
  const surplusStacks = () => surplus().length;
  // What the chests hold far too much of: 238 stone swords and 177 stone pickaxes from death chests took 415 of 945 slots, every
  // chest was full, and three farmers walked about with 27 stacks each. [what, how many stay in all chests together]
  const GLUT = [[/^stone_sword$/, 6], [/^stone_pickaxe$/, 24], [/^wooden_\w+$/, 0], [/^stone_(hoe|axe|shovel)$/, 4], [/^crafting_table$/, 4], [/^wheat_seeds$/, 1920], [/^clay_ball$/, 0], [/_slab$/, 64], [/^(leaf_litter|rotten_flesh|oak_button|dandelion|poppy|ink_sac|lever|sandstone|tuff|diorite|andesite|granite|gravel)$/, 64], [/^(oak_leaves)$/, 128]];
  const glutOf = (n) => GLUT.find(([re]) => re.test(n)), stockOf = (re) => (swarm?.shared?.farmChests || mem.farmChests || []).filter((e) => kindOf({ entry: e }) === 'goods').reduce((a, e) => a + Object.entries(e.items || {}).reduce((b, [n, k]) => b + (re.test(n) ? Number(k) || 0 : 0), 0), 0);
  const glutIn = (v) => Object.keys(v.entry?.items || {}).filter((n) => { const g = glutOf(n); return g && stockOf(g[0]) > g[1]; });
  const freeSlots = (c) => findFarmChests(c, 48).filter((v) => kindOf(v) === 'goods').reduce((a, v) => a + (Number(v.entry?.free) || 0), 0);
  let thinFailAt = 0, thinAt = 0, woodFailAt = 0; // woodFailAt outlives a visit: it cost a minute at the start of every one, for no logs
  async function thinChests(c, deadline = Date.now() + 90000) {
    const t0 = thinAt = Date.now(), f0 = freeSlots(c);
    const held = () => bot.inventory.items().filter((i) => { const g = glutOf(i.name); return g && stockOf(g[0]) >= g[1] && surplus().some(([s]) => s === i); });
    const gone = await storage.clearSurplus({ body, bot, c, swarm, mem, withClaimedChest, findFarmChests, log, held, ruleOf: (n) => String(glutOf(n)?.[0] || n), overOf: (n) => { const g = glutOf(n); return g ? stockOf(g[0]) - g[1] : 0; } }, deadline);
    T.record('farmer.thinChests', gone > 0 || freeSlots(c) > f0, Date.now() - t0, `${gone} stacks`); log(`[farmer] storage: cleared ${gone} surplus stacks; free slots ${f0} -> ${freeSlots(c)}, ${Math.round((Date.now() - t0) / 1000)}s`);
    if (!gone && freeSlots(c) <= f0) thinFailAt = Date.now(); return gone;
  }
  const kindOf = (v) => (/^(chests|kit)$/.test(v.entry?.kind || '') ? v.entry.kind : 'goods'); // kit: the runner's gear, no farmer takes from it
  async function placeStorageChest(c, kind = 'goods') {
    if (!has('chest') && (has('log') >= 2 || has('planks') >= 8)) await tryDo(() => sk.obtain('chest', 1, 1));
    if (!has('chest')) return null;
    const all = findFarmChests(c, 48).filter((v) => body.at(v)?.name === 'chest');
    let base = all.filter((v) => kindOf(v) === kind), steps = [[2, 0], [-2, 0], [0, 2], [0, -2]];
    // The chest row starts 4 off the goods row, so the two rows stay apart.
    if (!base.length && kind !== 'goods') { base = all; steps = [[0, 4], [0, -4], [4, 0], [-4, 0]]; }
    const spots = [];
    for (const b of base) for (const [dx, dz] of steps) {
      const q = b.offset(dx, 0, dz);
      // A gap between chests: two side by side merge into one double chest and the catalog would count it twice.
      if (dist2D(q, c) <= 46 && body.isAir(q) && body.solid(q.offset(0, -1, 0)) && body.isAir(q.offset(0, 1, 0)) && !body.isProtected(q) &&
        !SIDES.some(([sx, sz]) => /chest/.test(body.at(q.offset(sx, 0, sz))?.name || ''))) spots.push(q);
    }
    spots.sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos));
    for (const q of spots.slice(0, 4)) {
      await tryDo(() => body.placeAt(q, 'chest'));
      if (body.at(q)?.name === 'chest') {
        const entry = { x: q.x, y: q.y, z: q.z, dim: 'overworld', breadCount: 0, stored: snapshotChest([]), items: {}, free: 27, seenAt: Date.now(), storage: true, kind };
        mem.farmChests = (mem.farmChests || []).filter((e) => !(e.x === q.x && e.y === q.y && e.z === q.z)).concat([entry]).slice(-64);
        save();
        log(`[farmer] storage: new ${kind} chest at ${q} (${mem.farmChests.length} farm chests)`);
        return q;
      }
    }
    if (!base.length) return placeHomeChest(c);
    return null;
  }
  let haulFailAt = 0, haulAt = 0;
  const storeHaul = T.track('farmer.storeHaul', async (c) => {
    let moved = 0, tries = 0;
    haulAt = Date.now();
    while (surplus().length && tries++ < 8) {
      const kind = surplus().some(([it]) => it.name !== 'chest') ? 'goods' : 'chests';
      let chests = findFarmChests(c, 48).filter((v) => body.at(v)?.name === 'chest' && kindOf(v) === kind && (chestFailUntil.get(v.toString()) || 0) <= Date.now() && (v.entry?.free == null || v.entry.free > 0));
      if (!chests.length) { const q = await placeStorageChest(c, kind); if (!q) break; chests = findFarmChests(c, 48).filter((v) => v.equals(q)); }
      const first = surplus().find(([i]) => (i.name === 'chest') === (kind === 'chests'));
      const ch = storage.preferChest(chests, first?.[0]?.name) || chests[0];
      if (!ch) break;
      if (!surplus().some(([i]) => (i.name === 'chest') === (kind === 'chests'))) { moved++; continue; } // placing the chest used the surplus
      let full = false;
      const n = await tryDo(() => withClaimedChest(ch, async (win) => {
        let k = 0;
        for (const [it, cnt] of surplus().filter(([i]) => (i.name === 'chest') === (kind === 'chests'))) {
          if (!storage.mayStore(storage.chestsOf(swarm, mem), it.name, kind)) continue; /* cap per kind, and the kit shelf takes gear only */
          try { await withTimeout(win.deposit(it.type, null, cnt), 5000, 'storing'); k += cnt; } catch (_) { full = true; break; }
        }
        return k;
      }));
      if (n == null) { chestFailUntil.set(ch.toString(), Date.now() + 180000); continue; }
      if (full && ch.entry) ch.entry.free = 0;
      if (!n) continue;
      moved += n;
    }
    { const junk = storage.surplusOverCap(storage.chestsOf(swarm, mem), surplus().map(([it]) => it)); /* six stacks before the walk to the pit is worth it */ if (junk.length >= 6) { const out = {}; for (const i of junk) out[i.name] = (out[i.name] || 0) + i.count; await tryDo(() => storage.disposeHeld({ body, bot, c, swarm, mem, log }, out)); } }
    log(`[farmer] storage: stored ${moved} items (${surplus().length} stacks still over the kit)`);
    if (!moved) { haulFailAt = Date.now(); throw new Error('nothing stored'); }
    return moved;
  });
  // Take items from storage by catalog: wants is [[regex, count]]; walks only to chests the catalog says hold them
  // (or never catalogued ones).
  const fetchFromStorage = T.track('farmer.fetchStore', async (c, wants, { kit = false, max = 5, most = false } = {}) => { /* most: the fullest chests first, for things spread thin */
    let took = 0;
    const need = wants.map(([re, n]) => ({ re, n: Math.max(0, n - countMatch(re)) })).filter((w) => w.n > 0);
    if (!need.length) return 0;
    const chests = findFarmChests(c, 48).filter((v) => (kindOf(v) === 'kit') === kit && body.at(v)?.name === 'chest' && (chestFailUntil.get(v.toString()) || 0) <= Date.now() && ((!v.entry?.items && !v.entry?.stored) || Object.entries(v.entry?.items || {}).some(([n, k]) => k > 0 && need.some((w) => w.re.test(n)))));
    if (most) { const sum = (v) => Object.entries(v.entry?.items || {}).reduce((a, [n, k]) => a + (need.some((w) => w.re.test(n)) ? k : 0), 0); chests.sort((a, b) => sum(b) - sum(a)); }
    for (const ch of chests.slice(0, max)) {
      if (!need.some((w) => w.n > 0) || bot.inventory.emptySlotCount() < 2) break;
      const opened = await tryDo(() => withClaimedChest(ch, async (win) => {
        for (const item of [...win.containerItems()]) {
          const w = need.find((x) => x.n > 0 && x.re.test(item.name));
          if (!w) continue;
          const q = Math.min(w.n, item.count);
          try { await withTimeout(win.withdraw(item.type, null, q), 4000, 'fetch'); w.n -= q; took += q; } catch (_) {}
        }
        return true;
      }));
      if (!opened) chestFailUntil.set(ch.toString(), Date.now() + 180000);
    }
    if (took) log(`[farmer] storage: took ${took} items by the catalog`);
    if (!took) throw new Error('storage holds none of it');
    return took;
  });

  const catalogHas = (c, re) => findFarmChests(c, 48).some((v) => kindOf(v) !== 'kit' && body.at(v)?.name === 'chest' && (chestFailUntil.get(v.toString()) || 0) <= Date.now() && Object.entries(v.entry?.items || {}).some(([n, k]) => k > 0 && re.test(n)));
  const KIT_WANTS = () => [[/_pickaxe$/, 1], [/_hoe$/, 1], [/_sword$/, 1], [/_axe$/, 1], [/_shovel$/, 1], [/^(bucket|water_bucket)$/, 2], [/^shears$/, 1], [/^wheat$/, 3]]; // wheat: taken out to bake
  const kitShort = (c) => KIT_WANTS().filter(([re, n]) => countMatch(re) < n && catalogHas(c, re));
  let kitFailAt = 0;
  async function placeHomeChest(c) {
    if (!has('chest') && (has('log') >= 2 || has('planks') >= 8)) await tryDo(() => sk.obtain('chest', 1, 1));
    if (!has('chest')) return null;
    try {
      await body.near(c, 4, 12000);
      const placed = await body.placeNear('chest', { clearAbove: true });
      const entry = { x: placed.position.x, y: placed.position.y, z: placed.position.z, dim: 'overworld', breadCount: 0, stored: snapshotChest([]), items: {}, free: 27, seenAt: Date.now() };
      mem.farmChests ||= [];
      mem.farmChests = mem.farmChests.filter((q) => !(q.x === entry.x && q.y === entry.y && q.z === entry.z)).concat([entry]).slice(-64);
      save();
      return findFarmChests(c, 32)[0] || null;
    } catch (e) { body.check(); return null; }
  }

  async function ensureHomeChestAndRestock(c) {
    mem.farmChests ||= [];
    let allChests = findFarmChests(c, 32).filter((v) => body.at(v)?.name === 'chest' && kindOf(v) !== 'kit');
    if (!allChests.length && (has('chest') || has('log') >= 2 || has('planks') >= 8)) {
      await placeHomeChest(c);
      allChests = findFarmChests(c, 32).filter((v) => body.at(v)?.name === 'chest' && kindOf(v) !== 'kit');
    }
    const chests = allChests.filter((v) => (chestFailUntil.get(v.toString()) || 0) <= Date.now());
    if (!chests.length || !areaSafe()) return;
    const needWep = !body.weapon(), needHoe = !hasHoe();
    const needBuckets = Math.max(0, 2 - (has('water_bucket') + has('bucket')));
    const wants = {
      iron_ingot: (has('iron_ingot') < 6 && (needWep || needHoe || needBuckets > 0)) ? 6 - has('iron_ingot') : 0,
      water_bucket: needBuckets,
      bucket: needBuckets,
      torch: has('torch') < 8 ? 16 - has('torch') : 0,
      coal: (has('torch') < 8 && has('coal') + has('charcoal') < 4) ? 8 : 0,
      wheat_seeds: livePlotCount() < TARGET_PLOTS ? 128 : 0,
      sapling: estate.spawnTreeLogs() < 160 ? 64 : 0,
      bread: has('bread') < 2 ? 2 - has('bread') : 0,
      oak_log: ((needWep || needHoe || !hasPick()) && has('log') < 4) ? 8 - has('log') : 0,
      cobblestone: has('cobblestone') < 16 ? 32 - has('cobblestone') : 0,
    };
    if (!Object.values(wants).some((v) => v > 0)) return;
    for (const ch of chests.slice(0, 3)) {
      if ((bot.inventory.emptySlotCount?.() ?? 20) <= 2) break;
      const s = ch.entry?.stored;
      const hasWanted = !s || (
        (s.iron > 0 && wants.iron_ingot > 0) ||
        (s.bucket > 0 && (wants.water_bucket > 0 || wants.bucket > 0)) ||
        (s.torch > 0 && wants.torch > 0) ||
        (s.coal > 0 && wants.coal > 0) ||
        (s.seeds > 0 && wants.wheat_seeds > 0) ||
        ((s.sapling || 0) > 0 && wants.sapling > 0) ||
        (s.bread > 0 && wants.bread > 0) ||
        (s.log > 0 && wants.oak_log > 0) ||
        (s.cobble > 0 && wants.cobblestone > 0)
      );
      if (!hasWanted) continue;
      const ok = await tryDo(() => withClaimedChest(ch, async (win) => {
        for (const item of win.containerItems()) {
          if ((bot.inventory.emptySlotCount?.() ?? 20) <= 2) break;
          const key = /_log$|_stem$/.test(item.name) ? 'oak_log' : SAPLING_RE.test(item.name) ? 'sapling' : item.name === 'charcoal' ? 'coal' : item.name;
          const want = wants[key] || 0;
          if (want <= 0) continue;
          const q = Math.min(want, item.count);
          try {
            await withTimeout(win.withdraw(item.type, null, q), 4000, 'restock');
            wants[key] = Math.max(0, want - q);
            if (key === 'water_bucket' || key === 'bucket') {
              wants.water_bucket = Math.max(0, wants.water_bucket - q);
              wants.bucket = Math.max(0, wants.bucket - q);
            }
          } catch (_) {}
        }
        ch.entry.stored = snapshotChest(win.containerItems());
        ch.entry.breadCount = ch.entry.stored.bread;
        save();
        return true;
      }));
      if (!ok) chestFailUntil.set(ch.toString(), Date.now() + 180000);
    }
  }

  function hasValidWell(c) {
    const fw = mem.farmWell;
    if (!fw || fw.dim !== 'overworld' || dist2D(fw, c) > 48) return false;
    let loaded = 0, ok = 0;
    for (let dx = 0; dx <= 1; dx++) for (let dz = 0; dz <= 1; dz++) {
      const q = new Vec3(fw.x + dx, fw.y, fw.z + dz);
      if (body.at(q)) { loaded++; if (isStillWater(q)) ok++; }
    }
    if (ok === loaded) return true;
    mem.farmWell = null; save();
    return false;
  }

  async function refillFromWell(c, wantWaterBuckets = 2) {
    if (!hasValidWell(c) || !has('bucket')) return has('water_bucket') > 0;
    const fw = mem.farmWell;
    await tryDo(() => body.goto(new goals.GoalNear(fw.x + 1, fw.y + 1, fw.z + 1, 2), 14000));
    for (let tries = 0; tries < 4 && has('bucket') > 0 && has('water_bucket') < wantWaterBuckets && areaSafe(); tries++) {
      const cell = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([dx, dz]) => new Vec3(fw.x + dx, fw.y, fw.z + dz)).find((q) => isStillWater(q));
      if (!cell) break;
      await body.equip(body.find('bucket'));
      await bot.lookAt(cell.offset(0.5, 0.5, 0.5), true);
      await body.wait(120);
      bot.activateItem?.();
      await body.wait(450);
    }
    return has('water_bucket') > 0;
  }

  async function craftTorchesFromPack() {
    const fuel = has('coal') + has('charcoal');
    const woodSticks = has('stick') + has('planks') * 2 + has('log') * 8;
    if (has('torch') < 16 && !fuel && has('log') >= 5 && (has('furnace') || has('cobblestone') >= 8)) {
      const makeCoal = Math.min(4, has('log') - 2);
      if (makeCoal >= 1) await tryDo(() => sk.obtain('charcoal', makeCoal, 1));
    }
    const fuelNow = has('coal') + has('charcoal');
    const addTorches = Math.min(4, fuelNow, woodSticks) * 4;
    if (has('torch') < 16 && addTorches >= 4) await tryDo(() => sk.obtain('torch', has('torch') + addTorches, 1));
  }

  async function ensureGear(c) {
    const craftWeapon = async () => {
      if (body.weapon()) return;
      if (storage.stockOf(storage.chestsOf(swarm, mem), 'stone_sword') >= 1 || catalogHas(c, /^stone_sword$/)) { await tryDo(() => fetchFromStorage(c, [[/^stone_sword$/, 1]])); if (body.weapon()) return; }
      if (has('iron_ingot') >= 2 && (has('stick') >= 1 || has('planks') >= 2 || has('log') >= 1)) await tryDo(() => sk.obtain('iron_sword', 1, 1));
      else if (storage.stockOf(storage.chestsOf(swarm, mem), 'stone_sword') < 1 && has('cobblestone') >= 2 && (has('stick') >= 1 || has('planks') >= 2 || has('log') >= 1)) await tryDo(() => sk.obtain('stone_sword', 1, 1));
      else if (has('log') >= 1 || (has('planks') >= 2 && has('stick') >= 1) || has('planks') >= 4) await tryDo(() => sk.obtain('wooden_sword', 1, 1));
    };
    const craftHoe = async () => {
      if (hasHoe()) return;
      if (has('iron_ingot') >= 2 && (has('stick') >= 2 || has('planks') >= 2 || has('log') >= 1)) await tryDo(() => sk.obtain('iron_hoe', 1, 1));
      else if (has('cobblestone') >= 2 && (has('stick') >= 2 || has('planks') >= 2 || has('log') >= 1)) await tryDo(() => sk.obtain('stone_hoe', 1, 1));
      else if (has('log') >= 1 || (has('planks') >= 2 && has('stick') >= 2) || has('planks') >= 4) await tryDo(() => sk.obtain('wooden_hoe', 1, 1));
    };
    if (body.isDay() && !body.hostiles(20, 8).length) { await craftHoe(); await craftWeapon(); }
    else { await craftWeapon(); await craftHoe(); }
    if (!hasPick()) {
      if (has('cobblestone') >= 3 && (has('stick') >= 2 || has('planks') >= 2 || has('log') >= 1)) await tryDo(() => sk.obtain('stone_pickaxe', 1, 1));
      else if (has('log') >= 1 || (has('planks') >= 3 && has('stick') >= 2) || has('planks') >= 5) await tryDo(() => sk.obtain('wooden_pickaxe', 1, 1));
    }
    if (has('raw_iron') >= 1 && (has('coal') + has('charcoal') + has('log') >= 2)) {
      await tryDo(() => sk.obtain('iron_ingot', has('iron_ingot') + has('raw_iron'), 1));
    }
    if (has('bucket') + has('water_bucket') < 2 && has('iron_ingot') >= 3) {
      const wantBuckets = Math.min(2 - has('water_bucket'), has('bucket') + Math.floor(has('iron_ingot') / 3));
      if (wantBuckets > has('bucket')) await tryDo(() => sk.obtain('bucket', wantBuckets, 1));
    }
    await craftTorchesFromPack();
    if ((body.items?.() || []).some((i) => SAPLING_RE.test(i.name)) && countPlantedSaplings(c) < 8) await spamPlantSaplings(c, 8);
  }

  // Sweeps start at the nearest ripe wheat, so a bot in the cave picked the odd plant by it while 55 ripe in one patch of
  // the surface farm (-96, 75..78, 224) waited for hours. Go to the densest reachable patch (8x8 columns) first.
  async function goToRipeCluster() {
    const ripe = farmBlocks(['wheat'], 72, 1500).filter((p) => reachableCrop(p) && Number(body.at(p)?.getProperties?.().age) >= 7);
    if (ripe.length < 12) return false;
    const cells = new Map();
    for (const p of ripe) { const k = `${Math.floor(p.x / 8)},${Math.floor(p.z / 8)}`; const e = cells.get(k) || { n: 0, pts: [] }; e.n++; e.pts.push(p); cells.set(k, e); }
    const best = [...cells.values()].sort((a, b) => b.n - a.n)[0];
    if (!best || best.n < 8) return false;
    const mid = best.pts.slice().sort((a, b) => a.y - b.y)[Math.floor(best.pts.length / 2)];
    if (dist2D(mid, body.pos) < 10 && Math.abs(mid.y - body.pos.y) < 4) return true;
    const t0 = Date.now();
    const ok = await tryDo(async () => { await body.near(mid.offset(0, 1, 0), 3, 40000); return true; });
    T.record('farmer.ripeCluster', !!ok, Date.now() - t0, `${best.n} ripe at ${mid}`);
    if (!ok) markUnreach(mid, best.pts.slice());
    else log(`[farmer] went to the ripe patch at ${mid} (${best.n} ripe)`);
    return !!ok;
  }
  async function harvestAndBonemeal(c, opts = {}) {
    body.caveOk = cropsInCaveOk();
    try { return await harvestAndBonemealInner(c, opts); } finally { body.caveOk = false; }
  }
  async function harvestAndBonemealInner(c, opts = {}) {
    let wheat = farmBlocks(['wheat'], 64, 1200);
    let ripe = wheat.filter((p) => Number(body.at(p)?.getProperties?.().age) >= 7);
    if (!ripe.length && estate.ripeFarms) {
      const far = estate.ripeFarms().filter((e) => dist2D(e, body.pos) > 20 && dist2D(e, c) < 96 && (cropsInCaveOk() || !caveSpot(e)))[0];
      if (far) {
        await tryDo(() => body.near(new Vec3(far.x, far.y, far.z), 3, 18000));
        wheat = farmBlocks(['wheat'], 32, 250);
        ripe = wheat.filter((p) => Number(body.at(p)?.getProperties?.().age) >= 7);
      }
    }
    let harvested = 0, planted = 0, replantedNow = 0;
    if (ripe.length) {
      const dugPts = [];
      harvested = await sweepBatch(ripe, async (p) => {
        const blk = body.at(p);
        if (blk?.name !== 'wheat' || Number(blk.getProperties?.().age) < 7) return false;
        await tryDo(() => body.dig(blk, { force: true }));
        if (body.at(p)?.name === 'wheat') return false;
        // Replant on the spot: left for a later sweep, most harvested plots went unplanted and dried back to dirt.
        if (!has('wheat_seeds')) await tryDo(() => body.collect(5, 2200, { points: [p], want: 'wheat_seeds' }));
        if (has('wheat_seeds') && await tryDo(() => plantOne(p.offset(0, -1, 0)))) replantedNow++;
        else dugPts.push(p.clone());
        return true;
      }, {
        allowUnderfoot: true, maxWalks: opts.maxWalks || 12, ms: opts.ms || 20000,
        onClusterDone: async () => { if (dugPts.length) { const pts = dugPts.splice(0); await tryDo(() => body.collect(8, 3500, { points: pts })); } },
      });
      await tryDo(() => body.collect(10, 4500, { points: dugPts.length ? dugPts.splice(0) : null }));
    }
    const empty = farmBlocks(['farmland'], 64, 1200).filter((p) => body.at(p.offset(0, 1, 0))?.name === 'air');
    for (const p of empty) recordPlot(p);
    if (empty.length && has('wheat_seeds')) {
      planted = await sweepBatch(empty, async (p) => has('wheat_seeds') ? !!(await tryDo(() => plantOne(p))) : false, { maxWalks: 10, ms: 16000 });
    }
    planted += replantedNow;
    if (!has('bone_meal') && has('bone') >= 1) await tryDo(() => sk.obtain('bone_meal', has('bone_meal') + 3, 1));
    if (has('bone_meal')) {
      const young = farmBlocks(['wheat'], 32, 80).filter((p) => Number(body.at(p)?.getProperties?.().age) < 7).slice(0, Math.min(16, has('bone_meal')));
      if (young.length) {
        await sweepBatch(young, async (p) => {
          if (!has('bone_meal')) return false;
          const blk = body.at(p);
          if (blk?.name !== 'wheat' || Number(blk.getProperties?.().age) >= 7) return false;
          await body.equip(body.find('bone_meal'));
          await bot.lookAt(p.offset(0.5, 0.5, 0.5), true);
          await withTimeout(bot.activateBlock(blk, new Vec3(0, 1, 0)), 2500, 'bonemeal');
          await body.wait(80);
          return true;
        }, { maxWalks: 4, ms: 8000 });
      }
    }
    stats.harvested += harvested;
    if (has('wheat') >= 3 && (body.blocks(['crafting_table'], 20, 1).length > 0 || has('crafting_table') > 0 || has('log') >= 1 || has('planks') >= 4)) {
      const b0 = has('bread');
      await tryDo(() => sk.obtain('bread', b0 + Math.floor(has('wheat') / 3), 1));
      stats.breadBaked += Math.max(0, has('bread') - b0);
    }
    if (harvested || planted) log(`[farmer] harvested ${harvested}, replanted ${planted}, bread=${has('bread')}`);
    return harvested + planted;
  }

  async function harvestSeeds(c) {
    if (livePlotCount() >= TARGET_PLOTS || has('wheat_seeds') >= 24) return 0;
    const before = has('wheat_seeds');
    if (has('wheat_seeds') < 12 && has('bone_meal') >= 1) {
      const turf = farmBlocks(['grass_block'], 24, 60).filter((p) => body.isAir(p.offset(0, 1, 0)) && !body.isProtected(p)).slice(0, 2);
      for (const gp of turf) {
        if (!has('bone_meal')) break;
        await tryDo(async () => {
          await body.near(gp, 3, 10000);
          await body.equip(body.find('bone_meal'));
          await bot.lookAt(gp.offset(0.5, 1, 0.5), true);
          await withTimeout(bot.activateBlock(body.at(gp), new Vec3(0, 1, 0)), 2500, 'grass_meal');
          await body.wait(120);
        });
      }
    }
    const grass = farmBlocks(['short_grass', 'tall_grass', 'fern', 'large_fern'], 72, 240);
    if (grass.length) {
      await sweepBatch(grass, async (p) => {
        if (has('wheat_seeds') >= 36) return false;
        const b = body.at(p);
        if (!b || !CLEAR_TOP.test(b.name)) return false;
        await tryDo(() => body.dig(b, { force: true }));
        return true;
      }, { allowUnderfoot: true, maxWalks: 8, ms: 14000 });
      await tryDo(() => body.collect(10, 3500, { want: 'wheat_seeds' }));
    }
    return Math.max(0, has('wheat_seeds') - before);
  }

  function lightBlocked(a, b) {
    if (Math.abs(a.y - b.y) >= 2) return true;
    const steps = Math.max(2, Math.ceil(dist2D(a, b) * 2));
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const mx = a.x + 0.5 + (b.x - a.x) * t;
      const my = a.y + 1.2 + (b.y - a.y) * t;
      const mz = a.z + 0.5 + (b.z - a.z) * t;
      const m = new Vec3(Math.floor(mx), Math.floor(my), Math.floor(mz));
      const nm = body.at(m)?.name || '';
      if (body.solid(m) && !FENCE_RE.test(nm) && !GATE_RE.test(nm) && !/torch$/.test(nm)) return true;
    }
    return false;
  }

  function findDarkSpots(c, fresh = true) {
    if (!fresh && Date.now() - darkCache.at < 12000) return darkCache.spots;
    const fp = ensurePerimeter(c), raw = [], off = fp.r % 2 ? 1 : 2;
    for (let x = fp.cx - fp.r + off; x <= fp.cx + fp.r - 1; x += 2) {
      for (let z = fp.cz - fp.r + off; z <= fp.cz + fp.r - 1; z += 2) {
        const gy = surfaceY(x, z, fp.cy);
        if (gy == null) continue;
        const g = new Vec3(x, gy, z), top = body.at(new Vec3(x, gy + 1, z));
        if (!top || (!body.isAir(top.position) && top.name !== 'wheat' && !CLEAR_TOP.test(top.name))) continue;
        const lt = top.light ?? 15;
        if (lt < 8) raw.push(Object.assign(g, { light: lt }));
      }
    }
    raw.sort((a, b) => a.light - b.light || dist2D(a, body.pos) - dist2D(b, body.pos));
    const chosen = [];
    for (const p of raw) {
      if (!chosen.some((q) => { const d = dist2D(q, p); return d < 2 || (d < 6 && !lightBlocked(q, p)); })) chosen.push(p);
    }
    darkCache.at = Date.now(); darkCache.spots = chosen;
    return chosen;
  }

  function deathSpots(c) {
    const out = [];
    try {
      const dir = require('path').join(__dirname, '../../memory/bots');
      for (const b of require('fs').readdirSync(dir)) {
        const m = JSON.parse(require('fs').readFileSync(require('path').join(dir, b, 'minecraft.json'), 'utf8'));
        for (const d of (m.recentDeaths || []).slice(-24)) {
          const mm = /\((-?\d+), (-?\d+), (-?\d+)\)/.exec(d.pos || '');
          if (mm && d.dim === 'overworld' && /combat|creeper|mob/.test(d.cause || '')) out.push(new Vec3(+mm[1], +mm[2], +mm[3]));
        }
      }
    } catch (_) {}
    return out.filter((p) => dist2D(p, c) < 50 && p.y < 105);
  }
  function caveDarkSpots(c) {
    const raw = [];
    for (const d of deathSpots(c)) {
      for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) for (let dy = -2; dy <= 2; dy++) {
        const q = d.offset(dx, dy, dz), b = body.at(q);
        if (!b || !body.isAir(q) || !body.solid(q.offset(0, -1, 0)) || body.isProtected(q) || body.isWater(q.offset(0, -1, 0))) continue;
        const lt = b.light ?? 15;
        if (lt < 8) raw.push(Object.assign(q.offset(0, -1, 0), { light: lt }));
      }
    }
    raw.sort((a, b) => a.light - b.light || a.distanceTo(body.pos) - b.distanceTo(body.pos));
    const chosen = [];
    for (const p of raw) if (!chosen.some((q) => q.distanceTo(p) < 5)) chosen.push(p);
    return chosen.slice(0, 16);
  }
  async function lightDarkInterior(c) {
    await craftTorchesFromPack();
    if (!has('torch')) {
      if ((has('coal') + has('charcoal')) === 0 && hasPick()) await stockResources(c, { forceCoal: true });
      await craftTorchesFromPack();
    }
    if (!has('torch')) return 0;
    const cave = caveDarkSpots(c);
    const dark = findDarkSpots(c, true).slice(0, 12).concat(cave);
    if (!dark.length) {
      if (estate.unlit(c).length >= 2) await tryDo(() => estate.lightSpawn());
      return 0;
    }
    const lit = await sweepBatch(dark, async (g) => {
      if (!has('torch')) return false;
      const tgt = body.at(g)?.name === 'farmland'
        ? SIDES.map(([dx, dz]) => g.offset(dx, 0, dz)).find((r) => body.solid(r) && body.at(r)?.name !== 'farmland' && (body.isAir(r.offset(0, 1, 0)) || CLEAR_TOP.test(body.at(r.offset(0, 1, 0))?.name || '')) && !body.isProtected(r.offset(0, 1, 0)))
        : g;
      if (!tgt || body.isProtected(tgt.offset(0, 1, 0))) return false;
      await clearCover(tgt.offset(0, 1, 0));
      await tryDo(() => body.placeAt(tgt.offset(0, 1, 0), 'torch'));
      return body.at(tgt.offset(0, 1, 0))?.name === 'torch';
    }, { maxWalks: 12, ms: 30000 });
    if (lit > 0) darkCache.at = 0;
    log(`[farmer] lighting: ${lit} torches placed (${dark.length} dark spots, ${cave.length} round deaths), ${has('torch')} torches left`);
    T.record('farmer.lighting', lit > 0, 0, lit ? '' : 'none placed');
    return lit;
  }

  function scanPerimeter(c, fresh = true) {
    if (!fresh && perimCache.stat && Date.now() - perimCache.at < 12000) return perimCache.stat;
    const fp = ensurePerimeter(c), missingWalls = [], missingGates = [], openGates = [];
    let done = 0, total = 0;
    for (let x = fp.cx - fp.r; x <= fp.cx + fp.r; x++) {
      for (let z = fp.cz - fp.r; z <= fp.cz + fp.r; z++) {
        if (Math.max(Math.abs(x - fp.cx), Math.abs(z - fp.cz)) !== fp.r) continue;
        const gy = surfaceY(x, z, fp.cy);
        if (gy == null) continue;
        total++;
        const p1 = new Vec3(x, gy + 1, z), b1 = body.at(p1), b2 = body.at(new Vec3(x, gy + 2, z));
        const isGateSpot = (x === fp.cx && Math.abs(z - fp.cz) === fp.r) || (z === fp.cz && Math.abs(x - fp.cx) === fp.r);
        if (isGateSpot) {
          if (GATE_RE.test(b1?.name || '')) { done++; if (b1.getProperties?.().open === true) openGates.push(p1); }
          else missingGates.push(p1);
        } else if (FENCE_RE.test(b1?.name || '') || GATE_RE.test(b1?.name || '') || /_wall$/.test(b1?.name || '') ||
            (body.solid(p1) && body.solid(p1.offset(0, 1, 0)) && !/leaves|_log$/.test(b1?.name || '') && !/leaves|_log$/.test(b2?.name || ''))) {
          done++;
        } else {
          missingWalls.push(p1);
        }
      }
    }
    const stat = { done, total, pct: total ? Math.round((100 * done) / total) : 0, missingWalls, missingGates, openGates };
    perimCache.at = Date.now(); perimCache.stat = stat;
    return stat;
  }

  async function gatherDirt(c, want, why = 'the wall') {
    const fp = ensurePerimeter(c), t0 = Date.now(), start = has('dirt');
    const loose = (p) => !body.wetNear(p) && body.solid(p.offset(0, -1, 0)) && body.solid(p.offset(0, -2, 0)) /* never thin a cave roof */ && !body.solid(p.offset(0, 1, 0)) && body.at(p.offset(0, 1, 0))?.name !== 'water' && !body.lavaNear?.(p) && !body.isProtected?.(p);
    const pool0 = farmBlocks(['dirt', 'grass_block'], 48, 1500), pool = pool0.filter((p) => !body.placedByUs?.(p));
    if (pool.length < pool0.length) T.record('farmer.gatherDirt.skipPlaced', true, 0, `${pool0.length - pool.length}`);
    let cands = pool.filter((p) => {
      const d = Math.max(Math.abs(p.x - fp.cx), Math.abs(p.z - fp.cz));
      return d >= fp.r + 4 && d <= fp.r + 24 && Math.abs(p.y - fp.cy) <= 6 && loose(p);
    });
    if (cands.length < want) {
      const waters = findEstateWaters(c, 56);
      const farmGround = (p) => waters.some((w) => Math.abs(w.y - p.y) <= 1 && Math.max(Math.abs(w.x - p.x), Math.abs(w.z - p.z)) <= 4) ||
        SIDES.some(([dx, dz]) => /^(farmland|wheat)$/.test(body.at(p.offset(dx, 0, dz))?.name || ''));
      const seen = new Set(cands.map(String));
      cands = cands.concat(pool.filter((p) => !seen.has(String(p)) && dist2D(p, body.pos) <= 28 && Math.abs(p.y - body.pos.y) <= 8 && loose(p) && !farmGround(p)));
    }
    cands.sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos));
    let dug = 0;
    for (const p of cands) {
      if (has('dirt') - start >= want || Date.now() - t0 > 90000 || (!body.isDay() && body.hostiles?.(16, 6)?.length)) break;
      if (await tryDo(async () => { await body.near(p, 4, 9000); await (body.harvestDig ? body.harvestDig(body.at(p), { allowBreach: false, force: true }) : body.dig(body.at(p), { force: true })); return true; })) {
        dug++;
        // A hole 2+ deep now (ground on 3+ sides at both levels): plug it with cobblestone or planks so the estate does not pit.
        const deep = SIDES.filter(([dx, dz]) => body.solid(p.offset(dx, 0, dz)) && body.solid(p.offset(dx, 1, dz))).length >= 3;
        const plug = has('cobblestone') ? 'cobblestone' : has('cobbled_deepslate') ? 'cobbled_deepslate' : (bot.inventory.items().find((i) => /_planks$/.test(i.name))?.name || null);
        if (deep && plug) await tryDo(() => body.collect(5, 1500));
        if (deep && plug && body.isAir(p)) { await tryDo(() => body.placeAt(p, plug)); T.record('farmer.gatherDirt.plug', body.solid(p), 0, ''); }
      }
      await tryDo(() => body.collect(5, 1500));
    }
    await tryDo(() => body.collect(6, 3000));
    T.record('farmer.gatherDirt', has('dirt') > start, Date.now() - t0, `+${has('dirt') - start} dirt`);
    log(`[farmer] skimmed ${has('dirt') - start} dirt for ${why} (${dug} dug, ${Math.round((Date.now() - t0) / 1000)}s)`);
  }

  async function fortifyPerimeter(c) {
    const pStat = scanPerimeter(c, true);
    for (const gPos of pStat.openGates) {
      if (dist2D(gPos, body.pos) > 36) continue;
      if (Object.values(bot.entities || {}).some((e) => e.position && e.position.distanceTo(gPos.offset(0.5, 0.5, 0.5)) <= 1.3)) continue;
      await tryDo(async () => { await body.near(gPos, 3, 8000); if (body.at(gPos)?.getProperties?.().open === true) await bot.activateBlock(body.at(gPos)); });
    }
    if (!pStat.missingGates.length && !pStat.missingWalls.length) return 0;
    const plank = findMatch(/_planks$/), logIt = findMatch(/_log$/);
    const wood = plank ? plank.name.replace(/_planks$/, '') : logIt ? logIt.name.replace(/_log$/, '') : 'oak';
    if (pStat.missingGates.length && countMatch(GATE_RE) === 0 && (has('log') >= 2 || has('planks') >= 4)) {
      await tryDo(() => sk.obtain(`${wood}_fence_gate`, Math.min(4, pStat.missingGates.length), 1));
    }
    if (pStat.missingWalls.length && countMatch(FENCE_RE) < 6 && (has('log') >= 3 || has('planks') >= 8)) {
      await tryDo(() => sk.obtain(`${wood}_fence`, countMatch(FENCE_RE) + 12, 1));
    }
    if (pStat.missingWalls.length && !countMatch(FENCE_RE) && has('cobblestone') < 8 && has('dirt') < 16 && hasPick()) {
      await stockResources(c, { forceCobble: true });
    }
    // Fort 0% for 8+ hours: every job 'did nothing' with no fence, cobble or 16 dirt in the pack (lost at each death).
    // Surface dirt comes up by hand in under a second a block: skim it outside the wall line and build with that.
    if (pStat.missingWalls.length && !countMatch(FENCE_RE) && has('cobblestone') < 8 && has('dirt') < 16) await gatherDirt(c, 40);
    let placed = 0;
    if (pStat.missingGates.length && countMatch(GATE_RE) > 0) {
      placed += await sweepBatch(pStat.missingGates, async (p) => {
        const g = findMatch(GATE_RE);
        if (!g) return false;
        await clearCover(p);
        await tryDo(() => body.placeAt(p, g.name));
        return GATE_RE.test(body.at(p)?.name || '');
      }, { maxWalks: 4, ms: 12000 });
    }
    if (pStat.missingWalls.length) {
      const wallMat = () => (has('cobblestone') >= 8 ? 'cobblestone' : has('dirt') >= 16 ? 'dirt' : null);
      if (countMatch(FENCE_RE) > 0 || wallMat()) {
        placed += await sweepBatch(pStat.missingWalls.slice(0, 16), async (p) => {
          await clearCover(p);
          const fItem = findMatch(FENCE_RE);
          if (fItem) {
            await tryDo(() => body.placeAt(p, fItem.name));
            return FENCE_RE.test(body.at(p)?.name || '');
          }
          const mat = wallMat();
          if (!mat) return false;
          await tryDo(() => body.placeAt(p, mat));
          if (!body.solid(p)) return false;
          // Two high or it does not count (scanPerimeter): 4 segments placed read as 0% when the top block did not take.
          for (let k = 0; k < 2 && has(mat) > 0 && !body.solid(p.offset(0, 1, 0)); k++) { if (k) await tryDo(() => body.near(p, 2, 5000)); await tryDo(() => body.placeAt(p.offset(0, 1, 0), mat)); }
          return body.solid(p) && body.solid(p.offset(0, 1, 0));
        }, { maxWalks: 8, ms: 18000 });
      }
    }
    if (placed) { perimCache.at = 0; log(`[farmer] fortified ${placed} perimeter segments (${scanPerimeter(c, true).pct}%)`); }
    return placed;
  }

  async function ensureTwoBuckets(c) {
    if (has('bucket') + has('water_bucket') < 2) await tryDo(() => fetchFromStorage(c, [[/^(bucket|water_bucket)$/, 2], [/^iron_ingot$/, 6], [/^raw_iron$/, 6], [/^(coal|charcoal)$/, 4]]));
    if (has('bucket') + has('water_bucket') < 2) {
      if (has('raw_iron') >= 1 && (has('coal') + has('charcoal') + has('log') >= 2)) {
        await tryDo(() => sk.obtain('iron_ingot', has('iron_ingot') + has('raw_iron'), 1));
      }
      if (has('bucket') + has('water_bucket') + Math.floor(has('iron_ingot') / 3) < 2) {
        await stockResources(c, { forceIron: true });
      }
      if (has('raw_iron') >= 1 && (has('coal') + has('charcoal') + has('log') >= 2)) {
        await tryDo(() => sk.obtain('iron_ingot', has('iron_ingot') + has('raw_iron'), 1));
      }
      if (has('bucket') + has('water_bucket') < 2 && has('iron_ingot') >= 3) {
        const targetB = Math.min(2 - has('water_bucket'), has('bucket') + Math.floor(has('iron_ingot') / 3));
        if (targetB > has('bucket')) await tryDo(() => sk.obtain('bucket', targetB, 1));
      }
    }
    if (has('bucket') > 0 && has('water_bucket') < 2 && areaSafe()) {
      if (hasValidWell(c)) await refillFromWell(c, 2);
      else {
        await reclaimStrayWater(c, 2 - has('water_bucket'));
        if (has('bucket') > 0 && has('water_bucket') < 2 && typeof sk?.fillBucket === 'function') {
          while (has('bucket') > 0 && has('water_bucket') < 2 && areaSafe()) {
            const before = has('water_bucket');
            await tryDo(() => sk.fillBucket('water', false, { farmSafe: true, allowSource: farmSafeWaterSource }));
            if (has('water_bucket') <= before) break;
          }
        }
      }
    }
    return has('water_bucket');
  }

  async function ensureWaterWell(c) {
    if (hasValidWell(c)) return mem.farmWell;
    await ensureTwoBuckets(c);
    if (has('water_bucket') < 2 || !areaSafe()) return null;

    const fp = ensurePerimeter(c);
    const chests = findFarmChests(c, 36);
    const diggable = (p) => /^(dirt|grass_block|stone|cobblestone|andesite|diorite|granite|sand|coarse_dirt)$/.test(body.at(p)?.name || '') &&
      !body.isProtected(p) && !body.lavaNear(p) && body.solid(p.offset(0, -1, 0)) &&
      (body.isAir(p.offset(0, 1, 0)) || CLEAR_TOP.test(body.at(p.offset(0, 1, 0))?.name || ''));

    let best = null, checked = 0;
    for (let dx = -20; dx <= 20; dx += 2) {
      for (let dz = -20; dz <= 20; dz += 2) {
        if (++checked % 25 === 0) await yieldTick();
        const a = anchorHere(c) ? anchor() : { x: fp.cx, y: fp.cy, z: fp.cz }, x = a.x + dx, z = a.z + dz; // round the surface anchor, not the estate centre
        if (Math.hypot(x - c.x, z - c.z) < 2) continue;
        if (chests.some((ch) => Math.abs(ch.x - x) <= 2 && Math.abs(ch.z - z) <= 2)) continue;
        const y = surfaceY(x, z, a.y);
        if (y == null || Math.abs(y - a.y) > (anchorHere(c) ? 8 : 12)) continue;
        const cells = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([ax, az]) => new Vec3(x + ax, y, z + az));
        if (!cells.every((q) => diggable(q) && !mem.ledger?.some((e) => Math.abs(e.x - q.x) <= 1 && Math.abs(e.z - q.z) <= 1))) continue;
        let rimOk = true, stand = null;
        for (let rx = -1; rx <= 2 && rimOk; rx++) for (let rz = -1; rz <= 2; rz++) {
          if (rx >= 0 && rx <= 1 && rz >= 0 && rz <= 1) continue;
          const r = new Vec3(x + rx, y, z + rz);
          if (!body.solid(r) || body.isWater(r) || body.isLava(r)) { rimOk = false; break; }
          if (!stand && !body.solid(r.offset(0, 1, 0)) && !body.solid(r.offset(0, 2, 0)) && !body.isProtected(r.offset(0, 1, 0))) stand = r;
        }
        if (!rimOk || !stand) continue;
        const sc = dist2D(cells[0], c);
        if (!best || sc < best.sc) best = { x, y, z, cells, stand, sc };
      }
    }
    if (!best) return null;

    try {
      await body.goto(new goals.GoalNear(best.stand.x, best.stand.y + 1, best.stand.z, 1), 14000);
      for (const q of best.cells) {
        await clearCover(q.offset(0, 1, 0));
        await body.dig(body.at(q), { force: true });
      }
      await pourBucketAt(best.cells[0]);
      await pourBucketAt(best.cells[3]);
      await body.wait(250);
      const countStill = () => best.cells.filter((q) => isStillWater(q)).length;
      if (countStill() < 4 && has('water_bucket') > 0) {
        for (const q of [best.cells[0], best.cells[3]]) if (!isStillWater(q) && has('water_bucket') > 0) await pourBucketAt(q);
      }
      if (countStill() === 4) {
        mem.farmWell = { x: best.x, y: best.y, z: best.z, dim: 'overworld' };
        save();
        log(`[farmer] built 2x2 infinite water well at ${best.x},${best.y},${best.z}`);
        if (has('torch') >= 1 && !body.isProtected(best.stand.offset(0, 1, 0))) await tryDo(() => body.placeAt(best.stand.offset(0, 1, 0), 'torch'));
        await refillFromWell(c, 2);
        return mem.farmWell;
      }
    } catch (e) { body.check(); }
    return null;
  }

  // The farm's middle: the median of the farmland already there (wheat on it counts). New plots and new water holes go
  // next to it, so the farm grows as one block instead of patches a long walk apart.
  const CLUSTER_R = 40;
  let coreCache = { at: 0, p: null };
  function farmCore(c) {
    // New plots, water and the well go round the surface anchor, not the densest farmland (that is in the ravine, where
    // the farmers kept falling in): the farm moves up onto the plateau.
    if (anchorHere(c)) { const a = anchor(); coreCache = { at: Date.now(), p: { x: a.x, y: a.y, z: a.z }, real: true }; return coreCache.p; }
    if (coreCache.p && Date.now() - coreCache.at < 60000) return coreCache.p;
    const pts = farmBlocks(['farmland'], 64, 1500).filter((p) => dist2D(p, c) < 90 && Math.abs(p.y - c.y) <= 20);
    let core = { x: c.x, y: c.y, z: c.z };
    // The densest spot, not the median: two patches far apart would put a median in the empty ground between them.
    if (pts.length >= 4) { let best = null, bestN = -1; for (const q of pts) { let n = 0; for (const o of pts) if (Math.abs(o.x - q.x) <= 10 && Math.abs(o.z - q.z) <= 10) n++; if (n > bestN) { bestN = n; best = q; } } core = { x: best.x, y: best.y, z: best.z }; }
    coreCache = { at: Date.now(), p: core, real: pts.length >= 4 };
    return core;
  }
  const nearCore = (q, c, r = anchorHere(c) ? ANCHOR_R : CLUSTER_R) => { const k = farmCore(c); if (!coreCache.real) return true; /* no farm yet: anywhere */ return Math.max(Math.abs(q.x - k.x), Math.abs(q.z - k.z)) <= r; }; // height is limited by each caller as before

  async function chainWaterTo(c, dryAnchor) {
    if (!dryAnchor || !areaSafe()) return null;
    const anchor = dryAnchor.floored();
    const stillWaters = findEstateWaters(c, 56);
    const hasHydratingNear = (p) => stillWaters.some((w) => (w.y === p.y || w.y === p.y + 1) && Math.max(Math.abs(w.x - p.x), Math.abs(w.z - p.z)) <= 4);
    if (hasHydratingNear(anchor)) return null;
    if (has('water_bucket') < 1 && has('bucket') > 0) {
      if (hasValidWell(c)) await refillFromWell(c, 2);
      else {
        await reclaimStrayWater(c, 2 - has('water_bucket'));
        if (has('water_bucket') < 1 && has('bucket') > 0 && typeof sk?.fillBucket === 'function') {
          await tryDo(() => sk.fillBucket('water', true, { farmSafe: true, allowSource: farmSafeWaterSource }));
        }
      }
    }
    if (has('water_bucket') < 1) return null;
    const hydratingWaters = stillWaters.filter((w) => w.y >= anchor.y - 1 && w.y <= anchor.y + 1);
    const nearestHydrating = hydratingWaters.sort((a, b) => dist2D(a, anchor) - dist2D(b, anchor))[0];
    const farOrLow = !nearestHydrating || dist2D(nearestHydrating, anchor) > 16 || nearestHydrating.y <= anchor.y - 2;
    const t0 = Date.now();
    const soilOk = (q) => /^(dirt|grass_block)$/.test(body.at(q)?.name || '') && (CLEAR_TOP.test(body.at(q.offset(0, 1, 0))?.name || '') || body.isAir(q.offset(0, 1, 0)));
    const basinOk = (q) => {
      if (body.isProtected(q) || body.lavaNear(q) || !body.solid(q.offset(0, -1, 0))) return false;
      if (!soilOk(q) && !(hasPick() && /^(stone|andesite|diorite|granite|cobblestone)$/.test(body.at(q)?.name || '') && (CLEAR_TOP.test(body.at(q.offset(0, 1, 0))?.name || '') || body.isAir(q.offset(0, 1, 0))))) return false;
      if (swarm?.isClaimedByOther?.(`irrig:${q.x},${q.y},${q.z}`, botName)) return false;
      const openSides = SIDES.filter(([dx, dz]) => !body.solid(q.offset(dx, 0, dz)));
      if (!openSides.length) return true;
      if (!pickWallFiller()) return false;
      return openSides.every(([dx, dz]) => {
        const s = q.offset(dx, 0, dz), sn = body.at(s)?.name || '';
        return !body.isProtected(s) && !/^(farmland|wheat|chest)$/.test(sn) && !body.isWater(s) && !body.isLava(s);
      });
    };
    const digAndPour = async (pad, kind = 'pocket') => {
      const key = `irrig:${pad.x},${pad.y},${pad.z}`;
      if (swarm && !swarm.claim(key, botName, 25000)) return false;
      try {
        const rim = SIDES.map(([dx, dz]) => pad.offset(dx, 0, dz)).find((r) => body.solid(r) && body.isAir(r.offset(0, 1, 0)));
        await (rim ? body.goto(new goals.GoalNear(rim.x, rim.y + 1, rim.z, 1), 14000) : body.near(pad, 2, 14000));
        await clearCover(pad.offset(0, 1, 0));
        if (body.solid(pad)) await body.dig(body.at(pad), { force: true });
        if (!(await pourBucketAt(pad, { requireContained: true }))) return false;
        recordFarmWater(pad, kind);
        await coverWaterWithWalkable(pad);
        dryWaterCache.at = 0;
        return true;
      } catch (e) { body.check(); return false; }
      finally { swarm?.release?.(key, botName); }
    };
    const tryStep2x2 = async (origin) => {
      if (has('water_bucket') < 2) return null;
      const cells = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([ax, az]) => origin.offset(ax, 0, az));
      if (!cells.every((q) => basinOk(q) && body.solid(q.offset(0, -1, 0)))) return null;
      const rim = [];
      for (let rx = -1; rx <= 2; rx++) for (let rz = -1; rz <= 2; rz++) {
        if (rx >= 0 && rx <= 1 && rz >= 0 && rz <= 1) continue;
        rim.push(origin.offset(rx, 0, rz));
      }
      const openRim = rim.filter((r) => !body.solid(r));
      if (openRim.length) {
        if (!pickWallFiller()) return null;
        if (!openRim.every((r) => {
          const rn = body.at(r)?.name || '';
          return !body.isProtected(r) && !/^(farmland|wheat|chest)$/.test(rn) && !body.isWater(r) && !body.isLava(r);
        })) return null;
      }
      try {
        for (const r of openRim) {
          const mat = pickWallFiller();
          if (!mat) return null;
          await clearCover(r);
          await tryDo(() => body.placeAt(r, mat));
          if (!body.solid(r)) return null;
        }
        for (const q of cells) { await clearCover(q.offset(0, 1, 0)); await body.dig(body.at(q), { force: true }); }
        if (!(await pourBucketAt(cells[0], { requireContained: false }))) return null;
        if (!(await pourBucketAt(cells[3], { requireContained: false }))) return null;
        if (!cells.every((q) => isStillWater(q))) return null;
        for (const q of cells) recordFarmWater(q, 'step');
        for (let i = 0; i < 2 && has('bucket') > 0 && has('water_bucket') < 2; i++) {
          const srcCell = cells.find((q) => isStillWater(q));
          if (!srcCell) break;
          await body.equip(body.find('bucket'));
          await bot.lookAt(srcCell.offset(0.5, 0.5, 0.5), true);
          await body.wait(100);
          bot.activateItem?.();
          await waitBlock(srcCell, () => has('water_bucket') >= i + 1, 400);
        }
        return cells[0];
      } catch (e) { body.check(); return null; }
    };
    // Optional intermediate step if 2 buckets and far/low.
    let stepPad = null;
    if (has('water_bucket') >= 2 && farOrLow && Date.now() - t0 < 22000) {
      const from = nearestHydrating || (mem.farmWell ? new Vec3(mem.farmWell.x, mem.farmWell.y, mem.farmWell.z) : body.pos.floored());
      const dist = dist2D(from, anchor);
      if (dist > 14 || anchor.y - from.y >= 3) {
        const frac = dist > 12 ? Math.min(0.6, 12 / dist) : 0.5;
        const mx = Math.round(from.x + (anchor.x - from.x) * frac);
        const mz = Math.round(from.z + (anchor.z - from.z) * frac);
        const my = Math.min(anchor.y, from.y + Math.max(1, Math.min(3, anchor.y - from.y)));
        const stepCand = new Vec3(mx, my, mz);
        stepPad = await tryStep2x2(stepCand);
      }
    }
    if (Date.now() - t0 >= 22000 || !has('water_bucket')) return stepPad;
    const cands = [];
    for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) for (const dy of [0, 1]) {
      const q = anchor.offset(dx, dy, dz);
      if (!basinOk(q)) continue;
      if (body.isWater(q)) continue;
      cands.push(q);
    }
    cands.sort((a, b) => a.distanceTo(anchor) - b.distanceTo(anchor));
    for (const pad of cands.slice(0, 4)) {
      if (Date.now() - t0 >= 22000) break;
      if (await digAndPour(pad, 'pocket')) {
        log(`[farmer] chained water pocket to ${pad.x},${pad.y},${pad.z} for dry terrace ${anchor.x},${anchor.y},${anchor.z}`);
        return pad;
      }
    }
    return stepPad;
  }

  function findDryWaterTargets(c, maxCount = 8, fresh = true) {
    if (!fresh && Date.now() - dryWaterCache.at < 10000) return dryWaterCache.sites.slice(0, maxCount);
    const existingWaters = findEstateWaters(c, 56);
    const hasFiller = !!pickWallFiller();
    const soilOk = (q) => /^(dirt|grass_block)$/.test(body.at(q)?.name || '') && (CLEAR_TOP.test(body.at(q.offset(0, 1, 0))?.name || '') || body.isAir(q.offset(0, 1, 0)));
    const holeDiggable = (q) => soilOk(q) || (hasPick() && /^(stone|andesite|diorite|granite|cobblestone)$/.test(body.at(q)?.name || '') && (CLEAR_TOP.test(body.at(q.offset(0, 1, 0))?.name || '') || body.isAir(q.offset(0, 1, 0))));
    const scanKinds = hasPick() ? ['grass_block', 'dirt', 'stone', 'andesite', 'cobblestone'] : ['grass_block', 'dirt'];
    const cands = [];
    for (const p of body.blocks(scanKinds, 44, 700)) {
      if (Math.abs(p.y - c.y) > 14 || dist2D(p, c) > 36 || !holeDiggable(p) || body.isProtected(p) || body.lavaNear(p) || !body.solid(p.offset(0, -1, 0))) continue;
      if (swarm?.isClaimedByOther?.(`irrig:${p.x},${p.y},${p.z}`, botName)) continue;
      if (existingWaters.some((w) => (w.y === p.y || w.y === p.y + 1) && Math.max(Math.abs(w.x - p.x), Math.abs(w.z - p.z)) <= 7)) continue;
      const openSides = SIDES.filter(([dx, dz]) => !body.solid(p.offset(dx, 0, dz)));
      if (openSides.length > 2) continue;
      if (openSides.length > 0 && (!hasFiller || !openSides.every(([dx, dz]) => {
        const s = p.offset(dx, 0, dz), sn = body.at(s)?.name || '';
        return !body.isProtected(s) && !/^(farmland|wheat|chest)$/.test(sn) && !body.isWater(s) && !body.isLava(s);
      }))) continue;
      let ring = 0;
      for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) {
        if (!dx && !dz) continue;
        if (soilOk(p.offset(dx, 0, dz)) || soilOk(p.offset(dx, -1, dz))) ring += 2;
        else if (soilOk(p.offset(dx, 1, dz))) ring += 1;
      }
      if (ring < 4) continue;
      const sc = ring * 5 - dist2D(p, c) * 1.2 - openSides.length * 4;
      cands.push({ p, sc, ring });
    }
    cands.sort((a, b) => b.sc - a.sc);
    const chosen = [];
    for (const cand of cands) {
      if (chosen.some((q) => Math.max(Math.abs(q.x - cand.p.x), Math.abs(q.z - cand.p.z)) < 8)) continue;
      chosen.push(cand.p);
      if (chosen.length >= 12) break;
    }
    dryWaterCache.at = Date.now();
    dryWaterCache.sites = chosen;
    return chosen.slice(0, maxCount);
  }

  async function irrigateNextHole(c) {
    if (has('water_bucket') < 1 && has('bucket') > 0) {
      if (hasValidWell(c)) await refillFromWell(c, 2);
      else {
        await reclaimStrayWater(c, 1);
        if (has('water_bucket') < 1 && has('bucket') > 0 && typeof sk?.fillBucket === 'function') {
          await tryDo(() => sk.fillBucket('water', true, { farmSafe: true, allowSource: farmSafeWaterSource }));
        }
      }
    }
    if (has('water_bucket') < 1) return null;

    const hub = findDryWaterTargets(c, 1, true)[0];
    if (!hub) return null;

    const claimKey = `irrig:${hub.x},${hub.y},${hub.z}`;
    if (swarm && !swarm.claim(claimKey, botName, 25000)) return null;
    const rim = SIDES.map(([dx, dz]) => hub.offset(dx, 0, dz)).find((r) => body.solid(r) && body.isAir(r.offset(0, 1, 0)));
    try {
      await (rim ? body.goto(new goals.GoalNear(rim.x, rim.y + 1, rim.z, 1), 14000) : body.near(hub, 2, 14000));
      await clearCover(hub.offset(0, 1, 0));
      await body.dig(body.at(hub), { force: true });
      const ok = await pourBucketAt(hub, { requireContained: true });
      if (ok) {
        recordFarmWater(hub, 'pocket');
        await coverWaterWithWalkable(hub);
        dryWaterCache.at = 0;
      }
      if (has('torch') >= 1 && rim && (body.at(rim.offset(0, 1, 0))?.light ?? 15) < 8 && !body.isProtected(rim.offset(0, 1, 0))) {
        await tryDo(() => body.placeAt(rim.offset(0, 1, 0), 'torch'));
      }
      return ok ? hub : null;
    } catch (e) { body.check(); return null; }
    finally { swarm?.release?.(claimKey, botName); }
  }

  async function spreadWaterGrid(c, maxHoles = 3) {
    if (!areaSafe() || livePlotCount() >= TARGET_PLOTS) return 0;
    const refillWater = async () => {
      if (has('water_bucket') >= 1) return true;
      if (has('bucket') > 0) {
        if (hasValidWell(c)) await refillFromWell(c, 2);
        else {
          await reclaimStrayWater(c, 2);
          if (has('water_bucket') < 1 && has('bucket') > 0 && typeof sk?.fillBucket === 'function') {
            await tryDo(() => sk.fillBucket('water', true, { farmSafe: true, allowSource: farmSafeWaterSource }));
          }
        }
      } else if (has('iron_ingot') >= 3 || has('raw_iron') >= 1 || hasPick()) {
        await ensureTwoBuckets(c);
      }
      return has('water_bucket') > 0;
    };
    if (!(await refillWater())) return 0;
    if (!hasValidWell(c) && has('water_bucket') >= 2) await tryDo(() => ensureWaterWell(c));
    let logged = 0, placed = 0;
    const openPockets = (mem.farmWater || [])
      .filter((w) => w && (!w.dim || w.dim === 'overworld'))
      .map((w) => new Vec3(w.x, w.y, w.z))
      .filter((p) => dist2D(p, c) <= 44 && !isWellCell(p) && isStillWater(p) && !isWaterlogged(p))
      .slice(0, 2);
    for (const op of openPockets) {
      if (!areaSafe()) break;
      if (await coverWaterWithWalkable(op)) logged++;
    }
    const until = Date.now() + 45000;
    for (let i = 0; i < maxHoles && Date.now() < until && areaSafe() && livePlotCount() < TARGET_PLOTS; i++) {
      if (!(await refillWater())) break;
      const hub = findDryWaterTargets(c, 4, true)[0];
      if (!hub) {
        const waters = findEstateWaters(c, 56);
        const dryAnchor = farmBlocks(['grass_block', 'dirt'], 44, 240).find((p) =>
          Math.abs(p.y - c.y) <= 14 && dist2D(p, c) <= 36 && !body.isProtected(p) &&
          (body.isAir(p.offset(0, 1, 0)) || CLEAR_TOP.test(body.at(p.offset(0, 1, 0))?.name || '')) &&
          !waters.some((w) => (w.y === p.y || w.y === p.y + 1) && Math.max(Math.abs(w.x - p.x), Math.abs(w.z - p.z)) <= 4)
        );
        if (dryAnchor && await tryDo(() => chainWaterTo(c, dryAnchor))) {
          placed++;
          dryWaterCache.at = 0;
          continue;
        }
        break;
      }
      const claimKey = `irrig:${hub.x},${hub.y},${hub.z}`;
      if (swarm && !swarm.claim(claimKey, botName, 25000)) continue;
      const rim = SIDES.map(([dx, dz]) => hub.offset(dx, 0, dz)).find((r) => body.solid(r) && body.isAir(r.offset(0, 1, 0)));
      try {
        await (rim ? body.goto(new goals.GoalNear(rim.x, rim.y + 1, rim.z, 1), 14000) : body.near(hub, 2, 14000));
        await clearCover(hub.offset(0, 1, 0));
        await body.dig(body.at(hub), { force: true });
        if (await pourBucketAt(hub, { requireContained: true })) {
          placed++;
          recordFarmWater(hub, 'pocket');
          if (await coverWaterWithWalkable(hub)) logged++;
          dryWaterCache.at = 0;
          if (has('torch') >= 1 && rim && (body.at(rim.offset(0, 1, 0))?.light ?? 15) < 8 && !body.isProtected(rim.offset(0, 1, 0))) {
            await tryDo(() => body.placeAt(rim.offset(0, 1, 0), 'torch'));
          }
        }
      } catch (e) { body.check(); }
      finally { swarm?.release?.(claimKey, botName); }
    }
    if (placed || logged) log(`[farmer] spread ${placed} water source(s) (waterlogged=${logged}) across dry estate`);
    return placed + logged;
  }

  async function expandFarmland(c) {
    if (livePlotCount() >= TARGET_PLOTS) return 0;
    let made = 0;
    const until = Date.now() + 35000;

    for (let round = 0; round < 3 && Date.now() < until && areaSafe() && livePlotCount() < TARGET_PLOTS; round++) {
      let roundMade = 0;
      if (has('bucket') > 0 && has('water_bucket') < 2) await tryDo(() => reclaimStrayWater(c, 1));
      const empty = farmBlocks(['farmland'], 64, 1200).filter((p) => body.isAir(p.offset(0, 1, 0)));
      for (const p of empty) recordPlot(p);
      if (empty.length && has('wheat_seeds')) {
        roundMade += await sweepBatch(empty, async (p) => has('wheat_seeds') ? !!(await tryDo(() => plantOne(p))) : false, { maxWalks: 8, ms: 12000 });
      }
      if (!hasHoe() || !has('wheat_seeds') || livePlotCount() >= TARGET_PLOTS) { made += roundMade; break; }

      const coreY = farmCore(c).y;
      const loadWaters = () => findEstateWaters(c, 72)
        .filter((w) => dist2D(w, c) < 72 && Math.abs(w.y - c.y) <= 28)
        .sort((a, b) => Math.abs(a.y - coreY) - Math.abs(b.y - coreY) || dist2D(a, farmCore(c)) - dist2D(b, farmCore(c)));
      const collectWet = (ws) => {
        const out = [], seen = new Set();
        for (const w of ws) {
          if (out.length >= Math.min(64, has('wheat_seeds') * 2)) break;
          for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) for (const dy of [0, -1, 1]) {
            const q = w.offset(dx, dy, dz), k = q.toString();
            if (seen.has(k) || body.isProtected(q) || body.lavaNear(q) || !nearCore(q, c)) continue;
            const b = body.at(q), abv = body.at(q.offset(0, 1, 0));
            if (b && /^(dirt|grass_block)$/.test(b.name) && abv && (body.isAir(q.offset(0, 1, 0)) || CLEAR_TOP.test(abv.name))) {
              seen.add(k); out.push(Object.assign(q, { _hyd: dy <= 0 ? 0 : 1 }));
            }
          }
        }
        out.sort((a, b) => a._hyd - b._hyd || dist2D(a, farmCore(c)) - dist2D(b, farmCore(c)));
        return out;
      };
      let waters = loadWaters();
      let wetTargets = collectWet(waters);
      if (wetTargets.length < 8 && (has('water_bucket') > 0 || has('bucket') > 0) && livePlotCount() < TARGET_PLOTS) {
        if (await tryDo(() => spreadWaterGrid(c, 2))) {
          waters = loadWaters();
          wetTargets = collectWet(waters);
        }
      }
      if (wetTargets.length && has('wheat_seeds')) {
        roundMade += await sweepBatch(wetTargets.slice(0, has('wheat_seeds')), async (p) => has('wheat_seeds') ? !!(await tryDo(() => tillAndPlantOne(p))) : false, { maxWalks: 10, ms: 16000 });
      }
      if (has('wheat_seeds') > 0 && livePlotCount() < TARGET_PLOTS && (has('water_bucket') > 0 || has('bucket') > 0)) {
        let hole = await irrigateNextHole(c);
        if (!hole) {
          const dryAnchor = farmBlocks(['grass_block', 'dirt'], 48, 240).find((p) =>
            Math.abs(p.y - c.y) <= 14 && dist2D(p, c) <= 44 && nearCore(p, c) && !body.isProtected(p) &&
            (body.isAir(p.offset(0, 1, 0)) || CLEAR_TOP.test(body.at(p.offset(0, 1, 0))?.name || '')) &&
            !waters.some((w) => (w.y === p.y || w.y === p.y + 1) && Math.max(Math.abs(w.x - p.x), Math.abs(w.z - p.z)) <= 4)
          );
          if (dryAnchor) hole = await tryDo(() => chainWaterTo(c, dryAnchor));
        }
        if (hole) {
          const ring = [];
          for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) if (dx || dz) for (const dy of [0, -1, 1]) {
            const q = hole.offset(dx, dy, dz), b = body.at(q), abv = body.at(q.offset(0, 1, 0));
            if (b && /^(dirt|grass_block)$/.test(b.name) && !body.isProtected(q) && !body.lavaNear(q) && abv && (body.isAir(q.offset(0, 1, 0)) || CLEAR_TOP.test(abv.name))) ring.push(q);
          }
          if (ring.length && has('wheat_seeds')) {
            roundMade += await sweepBatch(ring.slice(0, has('wheat_seeds')), async (p) => has('wheat_seeds') ? !!(await tryDo(() => tillAndPlantOne(p))) : false, { maxWalks: 10, ms: 16000 });
          }
        }
      }
      if (roundMade < 8 && has('wheat_seeds') >= 2 && has('dirt') >= 8 && waters.length) {
        const stripSpots = [];
        for (const w of waters.slice(0, 40)) {
          if (stripSpots.length >= Math.min(16, has('dirt') - 4, has('wheat_seeds'))) break;
          if (Math.abs(w.x) % 5 === 0) continue;
          const hasBank = SIDES.some(([dx, dz]) => { const nb = body.at(w.offset(dx, 0, dz)); return nb && /^(dirt|grass_block|farmland|stone|cobblestone)$/.test(nb.name); });
          const waterAdj = SIDES.filter(([dx, dz]) => body.isWater(w.offset(dx, 0, dz))).length;
          if (hasBank && waterAdj >= 2 && body.isWater(w) && body.isAir(w.offset(0, 1, 0)) && !body.isProtected(w)) stripSpots.push(w);
        }
        if (stripSpots.length) {
          roundMade += await sweepBatch(stripSpots, async (p) => {
            if (!has('dirt') || !has('wheat_seeds')) return false;
            await tryDo(() => body.placeAt(p, 'dirt'));
            return body.at(p)?.name === 'dirt' ? !!(await tryDo(() => tillAndPlantOne(p))) : false;
          }, { maxWalks: 6, ms: 12000 });
        }
      }
      if (roundMade === 0 && has('wheat_seeds') > 0 && livePlotCount() < TARGET_PLOTS) {
        const dry = farmBlocks(['grass_block', 'dirt'], 48, 300).filter((p) =>
          Math.abs(p.y - c.y) <= 14 && dist2D(p, c) <= 44 && nearCore(p, c) && !body.isProtected(p) &&
          (body.isAir(p.offset(0, 1, 0)) || CLEAR_TOP.test(body.at(p.offset(0, 1, 0))?.name || ''))
        ).sort((a, b) => dist2D(a, farmCore(c)) - dist2D(b, farmCore(c))).slice(0, has('wheat_seeds'));
        if (dry.length) roundMade += await sweepBatch(dry, async (p) => has('wheat_seeds') ? !!(await tryDo(() => tillAndPlantOne(p))) : false, { maxWalks: 10, ms: 14000 });
      }
      made += roundMade;
      if (roundMade === 0) break;
    }
    if (made) { stats.plotsNew += made; save(); log(`[farmer] planted ${made} new plots (total=${livePlotCount()}/${TARGET_PLOTS}, seeds=${has('wheat_seeds')})`); }
    return made;
  }

  // One water block hydrates the 9x9 round it. Gaps in that square (air over ground, sand, gravel, stone) become dirt,
  // dug from loose ground away from the farm, so every cell the water reaches can be farmland.
  const SOFT_FILL = /^(sand|red_sand|gravel|coarse_dirt|rooted_dirt|podzol|moss_block|clay|mud|dirt_path)$/;
  const HARD_FILL = /^(stone|andesite|diorite|granite|cobblestone|tuff|calcite|cobbled_deepslate|deepslate|mossy_cobblestone)$/;
  function ringGaps(hole) {
    const h = hole.floored(), out = [];
    for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) {
      if (!dx && !dz) continue;
      const q = h.offset(dx, 0, dz), n = body.at(q)?.name || '', up = q.offset(0, 1, 0);
      if (body.isProtected(q) || body.lavaNear(q) || isWellCell(q) || isStillWater(q)) continue;
      const side1 = Math.abs(dx) + Math.abs(dz) === 1; // digging a cell beside the water lets it run: fill air only there
      const n1 = body.at(up)?.name || '';
      if (/^(dirt|grass_block|coarse_dirt|sand|gravel)$/.test(n) && /^(dirt|grass_block|coarse_dirt|sand|gravel|stone|andesite|diorite|granite)$/.test(n1) && !body.isProtected(up) &&
        (body.isAir(up.offset(0, 1, 0)) || CLEAR_TOP.test(body.at(up.offset(0, 1, 0))?.name || '')) && !body.wetNear(up) && !body.lavaNear(up) && (!/^(stone|andesite|diorite|granite)$/.test(n1) || hasPick())) { out.push(Object.assign(up, { _k: 'lower' })); continue; }
      if (!(body.isAir(up) || CLEAR_TOP.test(body.at(up)?.name || ''))) continue;
      if ((body.isAir(q) || CLEAR_TOP.test(n) || (body.isWater(q) && !isStillWater(q))) && body.solid(q.offset(0, -1, 0))) out.push(Object.assign(q, { _k: 'air' }));
      else if (!side1 && SOFT_FILL.test(n) && body.solid(q.offset(0, -1, 0)) && !SIDES.some(([sx, sz]) => body.isWater(q.offset(sx, 0, sz)))) out.push(Object.assign(q, { _k: 'soft' }));
      else if (!side1 && HARD_FILL.test(n) && hasPick() && body.solid(q.offset(0, -1, 0)) && !SIDES.some(([sx, sz]) => body.isWater(q.offset(sx, 0, sz)))) out.push(Object.assign(q, { _k: 'hard' }));
    }
    return out;
  }
  const dirtRing = T.track('farmer.dirtRing', async (hole, c, { maxMs = 120000 } = {}) => {
    const t0 = Date.now(), h = hole.floored();
    let gaps = ringGaps(h), placed = 0, planted = 0, lowered = 0;
    const highs = gaps.filter((q) => q._k === 'lower');
    if (highs.length) lowered = await sweepBatch(highs, async (p) => {
      if (Date.now() - t0 > maxMs / 2) return false;
      await tryDo(() => body.dig(body.at(p), { force: true }));
      await tryDo(() => body.collect(5, 1500));
      return body.isAir(p);
    }, { maxWalks: 10, ms: maxMs / 2 });
    gaps = ringGaps(h).filter((q) => q._k !== 'lower');
    if (gaps.length && has('dirt') < gaps.length) await tryDo(() => fetchFromStorage(c, [[/^dirt$/, Math.min(64, gaps.length + 2)]]));
    if (gaps.length && has('dirt') < gaps.length) await tryDo(() => gatherDirt(c, Math.min(40, gaps.length - has('dirt') + 2), `farmland round water at ${h}`));
    gaps = ringGaps(h).filter((q) => q._k !== 'lower').sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos)).slice(0, has('dirt'));
    const placeUntil = Math.max(Date.now() + 30000, t0 + maxMs);
    if (gaps.length) placed = await sweepBatch(gaps, async (p) => {
      if (!has('dirt') || Date.now() > placeUntil) return false;
      await tryDo(() => body.placeAt(p, 'dirt'));
      return body.at(p)?.name === 'dirt';
    }, { maxWalks: 12, ms: Math.max(30000, placeUntil - Date.now()) });
    if (hasHoe() && has('wheat_seeds')) {
      const soil = [];
      for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) if (dx || dz) {
        const q = h.offset(dx, 0, dz), up = q.offset(0, 1, 0);
        if (/^(dirt|grass_block|farmland)$/.test(body.at(q)?.name || '') && !body.isProtected(q) && (body.isAir(up) || CLEAR_TOP.test(body.at(up)?.name || ''))) soil.push(q);
      }
      if (soil.length) planted = await sweepBatch(soil.slice(0, has('wheat_seeds')), async (p) => has('wheat_seeds') ? !!(await tryDo(() => tillAndPlantOne(p))) : false, { maxWalks: 10, ms: 20000 });
      if (planted) { stats.plotsNew += planted; save(); }
    }
    log(`[farmer] water ring at ${h}: ${lowered} lowered, ${placed} dirt placed, ${planted} planted, ${ringGaps(h).length} gaps left (${Math.round((Date.now() - t0) / 1000)}s)`);
    if (!placed && !planted && !lowered) throw new Error(`ring at ${h}: nothing placed or planted (${gaps.length} gaps, ${has('dirt')} dirt)`);
    return placed + planted + lowered;
  });
  // Water in hand goes into the ground at the farm before anything else: a death loses the bucket, a placed source stays.
  let padFailAt = 0;
  const waterPad = T.track('farmer.waterPad', async (c) => {
    if (!hasValidWell(c) && has('water_bucket') >= 2) await tryDo(() => ensureWaterWell(c));
    let holes = 0;
    while (has('water_bucket') > 0 && areaSafe() && holes < 3) {
      let hole = await tryDo(() => irrigateNextHole(c));
      if (!hole) {
        const waters = findEstateWaters(c, 56);
        const dryAnchor = farmBlocks(['grass_block', 'dirt'], 48, 400).find((p) =>
          Math.abs(p.y - c.y) <= 14 && dist2D(p, c) <= 44 && nearCore(p, c) && !body.isProtected(p) &&
          (body.isAir(p.offset(0, 1, 0)) || CLEAR_TOP.test(body.at(p.offset(0, 1, 0))?.name || '')) &&
          !waters.some((w) => (w.y === p.y || w.y === p.y + 1) && Math.max(Math.abs(w.x - p.x), Math.abs(w.z - p.z)) <= 4));
        if (dryAnchor) hole = await tryDo(() => chainWaterTo(c, dryAnchor));
      }
      if (!hole) break;
      holes++;
      await tryDo(() => dirtRing(hole, c));
    }
    if (!holes && !hasValidWell(c)) padFailAt = Date.now();
    if (!holes && !hasValidWell(c)) throw new Error(`no dry spot took the water (water buckets ${has('water_bucket')})`);
    log(`[farmer] water pad: ${holes} new water holes, well=${hasValidWell(c)}`);
    return holes || 1;
  });
  // The farm's own water (placed pockets and the well) with gaps in its square: fill them with dirt.
  function gappyWaters(c) {
    const a = anchor();
    const own = (mem.farmWater || []).filter((w) => w && (!w.dim || w.dim === 'overworld')).map((w) => new Vec3(w.x, w.y, w.z));
    if (mem.farmWell) own.push(new Vec3(mem.farmWell.x, mem.farmWell.y, mem.farmWell.z));
    return own.filter((p) => dist2D(p, body.pos) <= 64 && isHydratingWater(p) && (!anchorHere(c) || (dist2D(p, a) <= ANCHOR_R + 12 && p.y >= a.y - 6)))
      .map((p) => ({ p, n: ringGaps(p).length })).filter((x) => x.n >= 4).sort((x, y) => y.n - x.n);
  }
  let ringFailAt = 0;
  const fillWaterRings = T.track('farmer.fillWaterRings', async (c) => {
    const w = gappyWaters(c).find((x) => !swarm || swarm.claim(`ring:${x.p.x},${x.p.y},${x.p.z}`, botName, 180000));
    if (!w) { ringFailAt = Date.now(); throw new Error('no farm water with gaps round it (or all taken)'); }
    try { return await dirtRing(w.p, c); } catch (e) { ringFailAt = Date.now(); throw e; }
    finally { swarm?.release?.(`ring:${w.p.x},${w.p.y},${w.p.z}`, botName); }
  });

  function countPlantedSaplings(c) {
    return body.blocks(SAPLING_BLOCK_NAMES, 48, 200).filter((p) => dist2D(p, c) <= 48).length;
  }

  async function harvestLocalLeaves(c, wantSaplings = 24, ms = 18000) {
    if (countMatch(SAPLING_RE) >= wantSaplings || !areaSafe()) return 0;
    const before = countMatch(SAPLING_RE);
    const leaves = body.blocks(LEAF_NAMES, 44, 160).filter((p) =>
      Math.abs(p.y - c.y) <= 14 && !body.lavaNear(p) && !isWaterlogged(p) && !body.isProtected(p) && body.at(p)?.getProperties?.()?.persistent !== true
    );
    if (!leaves.length) return 0;
    await sweepBatch(leaves.slice(0, 28), async (p) => {
      if (countMatch(SAPLING_RE) >= wantSaplings) return false;
      const b = body.at(p);
      if (!b || !/_leaves$/.test(b.name)) return false;
      await tryDo(() => body.dig(b, { force: true }));
      return !/_leaves$/.test(body.at(p)?.name || '');
    }, { allowUnderfoot: false, maxWalks: 6, ms });
    await tryDo(() => body.collect(10, 4000, { want: SAPLING_RE }));
    return Math.max(0, countMatch(SAPLING_RE) - before);
  }

  async function gatherLocalWood(c, wantLogs = 12) {
    if (has('log') >= wantLogs || !areaSafe()) return 0;
    const raw = body.blocks(LOG_NAMES, 64, 300).filter((p) =>
      Math.abs(p.y - c.y) <= 26 && !body.isProtected(p) && !body.isWater(p) && !body.lavaNear(p) &&
      !swarm?.isClaimedPos?.(body.dim, p, botName, 3)
    );
    const byCol = new Map();
    for (const p of raw) {
      const k = `${p.x},${p.z}`, cur = byCol.get(k);
      if (!cur || p.y < cur.y) byCol.set(k, p);
    }
    const t0 = [], t1 = [];
    for (const p of byCol.values()) {
      const under = body.at(p.offset(0, -1, 0));
      if (under?.boundingBox === 'block' && !/leaves|log/.test(under.name || '') && !body.wetNear(p)) t0.push(p);
      else if (!body.isWater(p.offset(0, -1, 0)) && [1, 2, 3, 4, 5].some((d) => {
        const u = body.at(p.offset(0, -d, 0));
        return u?.boundingBox === 'block' && !/leaves|log/.test(u.name || '') && !body.isWater(p.offset(0, -d, 0));
      })) t1.push(p);
    }
    const scoreLog = (p) => dist2D(p, body.pos) + Math.abs(p.y - body.pos.y) * 1.5;
    t0.sort((a, b) => scoreLog(a) - scoreLog(b));
    t1.sort((a, b) => scoreLog(a) - scoreLog(b));
    const cands = [...t0, ...t1];
    if (!cands.length) {
      log(`[farmer] gatherLocalWood: 0 logs (raw=${raw.length} t0=0 t1=0)`);
      return 0;
    }
    const startLogs = has('log'), prevScaffold = body.disableScaffold;
    let triedN = 0, noMoveTrees = 0;
    body.disableScaffold = false;
    try {
      for (const root of cands.slice(0, 8)) {
        if (has('log') >= wantLogs || !areaSafe()) break;
        triedN++;
        const tp0 = body.pos.clone();
        const trunk = [], dugPts = [], beforeTree = has('log');
        for (let dy = 0; dy <= 5; dy++) {
          const up = root.offset(0, dy, 0);
          if (/_log$/.test(body.at(up)?.name || '')) trunk.push(up); else break;
        }
        await sweepBatch(trunk, async (p) => {
          const blk = body.at(p);
          if (!blk || !/_log$/.test(blk.name)) return false;
          await tryDo(() => body.dig(blk));
          if (!/_log$/.test(body.at(p)?.name || '')) { dugPts.push(p.clone()); return true; }
          return false;
        }, {
          // 9 s per tree: the walk alone may take 12 s and a log takes 3 s bare-handed, so 108 logs in view gave 0 (wood_bootstrap 1/15).
          allowUnderfoot: true, maxWalks: 3, ms: 26000,
          onClusterDone: async () => { if (dugPts.length) { const pts = dugPts.splice(0); await tryDo(() => body.collect(8, 2500, { points: pts, want: /_log$/ })); } },
        });
        await tryDo(() => body.collect(8, 3000, { points: dugPts.length ? dugPts.splice(0) : null, want: /_log$/ }));
        if (has('log') <= beforeTree) {
          if (/_log$/.test(body.at(root)?.name || '')) body.blacklist?.(root, 120000);
          if (body.pos.distanceTo(tp0) < 1.2 && ++noMoveTrees >= 2) break;
          continue;
        }
        noMoveTrees = 0;
        const nearLeaves = body.blocks(LEAF_NAMES, 10, 24).filter((q) => !isWaterlogged(q) && !body.isProtected(q) && body.at(q)?.getProperties?.()?.persistent !== true).slice(0, 12);
        if (nearLeaves.length) {
          await sweepBatch(nearLeaves, async (p) => {
            const blk = body.at(p);
            if (!blk || !/_leaves$/.test(blk.name)) return false;
            await tryDo(() => body.dig(blk, { force: true }));
            return !/_leaves$/.test(body.at(p)?.name || '');
          }, { maxWalks: 2, ms: 8000 });
          await tryDo(() => body.collect(10, 3000, { want: SAPLING_RE }));
        }
      }
    } finally {
      body.disableScaffold = prevScaffold;
    }
    const gained = Math.max(0, has('log') - startLogs);
    if (!gained) log(`[farmer] gatherLocalWood: 0 logs (raw=${raw.length} t0=${t0.length} t1=${t1.length} tried=${triedN})`);
    return gained;
  }

  async function spamPlantSaplings(c, max = 48) {
    if (!areaSafe() || !findMatch(SAPLING_RE)) return 0;
    const fp = ensurePerimeter(c);
    const existing = [...body.blocks(SAPLING_BLOCK_NAMES, 48, 300), ...body.blocks(LOG_NAMES, 48, 300)];
    const avoid = [...body.blocks(['farmland', 'wheat', 'water', 'chest'], 48, 450)];
    if (mem.farmWell) avoid.push(new Vec3(mem.farmWell.x, mem.farmWell.y, mem.farmWell.z));
    const avoidXZ = new Set();
    for (const a of avoid) {
      if (Math.abs(a.y - c.y) > 14) continue;
      for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) avoidXZ.add(`${a.x + dx},${a.z + dz}`);
    }
    const headClear = (p) => [2, 3, 4, 5].every((dy) => { const n = body.at(p.offset(0, dy, 0))?.name; return n === 'air' || n === 'cave_air'; });
    const cand = [];
    const soils = farmBlocks(['grass_block', 'dirt', 'podzol', 'coarse_dirt', 'rooted_dirt', 'moss_block'], 40, 450);
    for (let i = 0; i < soils.length; i++) {
      if (i > 0 && i % 80 === 0) await yieldTick();
      const p = soils[i];
      if (Math.abs(p.y - c.y) > 14 || dist2D(p, c) < 4 || dist2D(p, c) > 40) continue;
      const ringD = Math.max(Math.abs(p.x - fp.cx), Math.abs(p.z - fp.cz));
      if (ringD >= fp.r - 1 && ringD <= fp.r + 1) continue;
      if (avoidXZ.has(`${p.x},${p.z}`)) continue;
      const abv = body.at(p.offset(0, 1, 0))?.name || '';
      if (!body.isAir(p.offset(0, 1, 0)) && !CLEAR_TOP.test(abv)) continue;
      if (!headClear(p) || body.wetNear(p) || body.lavaNear(p) || body.isProtected(p.offset(0, 1, 0))) continue;
      if (existing.some((e) => dist2D(e, p) < 3 && Math.abs(e.y - p.y) <= 3)) continue;
      cand.push(p);
    }
    cand.sort((a, b) => ((dist2D(a, c) > fp.r + 1 ? 0 : 100) + dist2D(a, c)) - ((dist2D(b, c) > fp.r + 1 ? 0 : 100) + dist2D(b, c)));

    if (!cand.length) return 0;
    const chosen = [];
    for (const p of cand) {
      if (chosen.length >= max) break;
      if (!chosen.some((q) => dist2D(q, p) < 3)) chosen.push(p);
    }
    const n = await sweepBatch(chosen, async (p) => {
      const sap = findMatch(SAPLING_RE);
      if (!sap || body.isProtected(p.offset(0, 1, 0))) return false;
      if (!(await clearCover(p.offset(0, 1, 0)))) return false;
      await tryDo(() => body.placeAt(p.offset(0, 1, 0), sap.name));
      return SAPLING_RE.test(body.at(p.offset(0, 1, 0))?.name || '');
    }, { maxWalks: 14, ms: 24000 });
    if (n) log(`[farmer] sapling-spammed ${n} saplings around spawn (${countMatch(SAPLING_RE)} left)`);
    return n;
  }

  async function acquireWoodAndSaplings(c, { minLogs = 12, wantSaplings = 24, deadline = 0 } = {}) {
    let progress = await gatherLocalWood(c, minLogs);
    if (has('log') < minLogs && areaSafe() && body.isDay() && typeof sk?.obtain === 'function') {
      const b4 = has('log');
      const prevScaffold = body.disableScaffold, prevEnough = body.logsEnough, prevLocal = body.localWoodOnly;
      body.disableScaffold = false;
      // Restock wants the full minLogs (10 when under 5); a cap of 4 stopped obtain while trees were still nearby.
      body.logsEnough = minLogs;
      body.localWoodOnly = body.blocks(LOG_NAMES, 64, 12).length >= 12;
      try {
        await runCapped(35000, 'farmer wood fallback cap', () => sk.obtain('log', minLogs, 1));
      } finally {
        body.disableScaffold = prevScaffold;
        body.logsEnough = prevEnough;
        body.localWoodOnly = prevLocal;
      }
      progress += Math.max(0, has('log') - b4);
    }
    progress += await harvestLocalLeaves(c, wantSaplings, 18000);
    if (countMatch(SAPLING_RE) > 0) progress += await spamPlantSaplings(c, 48);

    const noLocalTrees = body.blocks(LOG_NAMES, 56, 4).length < 4;
    if (body.isDay() && (bot.tod?.() ?? 0) < 10000 && bot.health >= 10 && noLocalTrees &&
        (has('log') < minLogs || countMatch(SAPLING_RE) < 8) && Date.now() - (mem.farmerForestAt || 0) > 120000 &&
        typeof sk?.obtain === 'function') {
      mem.farmerForestAt = Date.now(); save();
      const capMs = deadline ? Math.min(90000, Math.max(25000, deadline - Date.now())) : 90000;
      mem.keepSaplings = true; save();
      try {
        await runCapped(capMs, 'farmer forest cap', async () => {
          const t = typeof run?.trees === 'function' ? run.trees(160) : [];
          if (t.length >= 2 && typeof sk.walkOverland === 'function') await tryDo(() => sk.walkOverland(t[0].x, t[0].z, 6));
          else if (typeof sk.explore === 'function') await tryDo(() => sk.explore({ hops: 4, step: 36, until: () => (typeof run?.trees === 'function' && run.trees(48).length >= 4 ? body.pos : null) }));
          if (has('log') < minLogs) {
            const b4 = has('log');
            await tryDo(() => sk.obtain('log', minLogs, 1));
            progress += Math.max(0, has('log') - b4);
          }
          if (!body.weapon() && has('log') >= 1) await tryDo(() => sk.obtain('wooden_sword', 1, 1));
          if (countMatch(SAPLING_RE) < wantSaplings && typeof estate.leafSaplings === 'function') {
            const s4 = countMatch(SAPLING_RE);
            await tryDo(() => estate.leafSaplings(wantSaplings, 35000));
            progress += Math.max(0, countMatch(SAPLING_RE) - s4);
          }
        });
      } finally {
        mem.keepSaplings = false; save();
      }
      if (dist2D(body.pos, c) > 48) {
        await tryDo(() => sk.walkOverland?.(c.x, c.z, 10));
        await tryDo(() => body.goto(new goals.GoalNear(c.x, c.y, c.z, 8), 20000));
      }
      if (countMatch(SAPLING_RE) > 0 && areaSafe()) progress += await spamPlantSaplings(c, 48);
    }
    return progress;
  }

  async function stockResources(c, { forceIron = false, forceCoal = false, forceCobble = false } = {}) {
    if (typeof sk?.mine !== 'function' || !areaSafe() || bot.health < 14) return 0;
    const minCd = (forceIron || forceCoal || forceCobble) ? 60000 : 180000;
    if (Date.now() - (mem.supplyAt || 0) < minCd) return 0;
    const { st } = chestTotals(c);
    const totalIron = has('iron_ingot') + has('raw_iron') + st.iron;
    const totalCoal = has('coal') + has('charcoal') + st.coal;
    const totalCobble = has('cobblestone') + st.cobble;
    const bucketsOwned = has('bucket') + has('water_bucket') + st.bucket;
    const plots = livePlotCount(), pStat = scanPerimeter(c, false);
    const needIron = (forceIron && totalIron < 12) || (totalIron < 64 && (bucketsOwned < 2 && totalIron < 6 || plots >= 40 || has('iron_ingot') + has('raw_iron') < 12));
    const torchShort = has('torch') + st.torch < 16 && totalCoal < 8;
    const needCoal = (forceCoal && totalCoal < 16) || torchShort || (!needIron && totalCoal < 64 && has('torch') + st.torch < 32);
    const needCobble = (forceCobble && totalCobble < 32) || (!needIron && !needCoal && totalCobble < 64 && pStat.pct < 100 && countMatch(FENCE_RE) < 6);
    if (!needIron && !needCoal && !needCobble) return 0;

    if (!hasPick() && (has('cobblestone') >= 3 || has('log') >= 1 || has('planks') >= 4)) {
      await tryDo(() => sk.obtain(has('cobblestone') >= 3 ? 'stone_pickaxe' : 'wooden_pickaxe', 1, 1));
    }
    if (!hasPick()) return 0;

    mem.supplyAt = Date.now(); save();
    let mined = 0;
    await runCapped(85000, 'supply run time cap', async () => {
      if (needCoal && (torchShort || forceCoal)) { await sk.mine('coal', 8); mined++; }
      else if (needIron) { await sk.mine('raw_iron', Math.min(12, Math.max(6, 64 - totalIron))); mined++; }
      else if (needCoal) { await sk.mine('coal', Math.min(12, Math.max(4, 64 - totalCoal))); mined++; }
      else if (needCobble) { await sk.mine('cobblestone', Math.min(24, Math.max(8, 64 - totalCobble))); mined++; }
    });
    if (body.underground?.()) await tryDo(() => sk.surface());
    if (has('raw_iron') >= 1 && (has('coal') + has('charcoal') + has('log') >= 2)) {
      await tryDo(() => sk.obtain('iron_ingot', has('iron_ingot') + has('raw_iron'), 1));
    }
    if (!body.weapon() && has('iron_ingot') >= 2 && (has('stick') >= 1 || has('log') >= 1)) await tryDo(() => sk.obtain('iron_sword', 1, 1));
    if (!body.armor?.().some((a) => /chestplate/.test(a)) && has('iron_ingot') >= 8) await tryDo(() => sk.obtain('iron_chestplate', 1, 1));
    return mined;
  }

  // How to add a job: append one { id, score(ctx), run(c, ctx, deadline) } to JOBS (array order breaks score ties).
  // score(ctx) returns 0 when the job is not offered; pickBottleneck keeps score > 0, then sorts by score descending.
  // How to change a priority: edit the named number on PRIORITY; keep score() returning PRIORITY names, not raw literals.
  // runBottleneck looks up JOBS by id. wood_bootstrap still does its storage-fetch prelude first, then JOBS.run.
  // Example:
  //   PRIORITY.weed_farm = 88;
  //   JOBS.push({ id: 'weed_farm',
  //     score: (ctx) => ctx.plots > 0 ? PRIORITY.weed_farm : 0,
  //     run: async (c, ctx, deadline) => 0 });
  let lastCtx = null, harvestFailAt = 0;
  // Every job that comes back with nothing waits before its next try, doubling each time (30 s up to 30 min); one that
  // works is tried again at once. water_well ran 659 times with 0 successes and stock_resources 527 with 0, each first
  // in line every loop, and the ripe wheat waited behind them. A new job needs no cooldown of its own.
  const jobBackoff = {};
  // Every bot had its own list, empty after each restart: water_well went on to 1882 tries and 14.7 hours without one success.
  // Six failures in a row by all bots together, of 5 s or more each: 16 min off from the last try, doubling to 2 hours.
  const NO_SHARED_BACKOFF = new Set(['harvest_ripe', 'plant_seeds', 'expand_farm', 'pick_drops']);
  const jobCooling = (id) => {
    if ((jobBackoff[id]?.until || 0) > Date.now()) return true;
    if (NO_SHARED_BACKOFF.has(id)) return false;
    const l = T.losing(`farmer.job.${id}`);
    return l.n >= 6 && l.cost >= 5000 && Date.now() - l.last < Math.min(7200000, 30000 * 2 ** (l.n - 1));
  };
  const NO_BACKOFF = new Set(['harvest_ripe']); // has its own 3 min cooldown: ripe wheat piled to 155 behind a 30 min backoff
  function noteJobResult(id, w) {
    if (NO_BACKOFF.has(id)) return;
    if (w > 0) { if (jobBackoff[id]) T.record('farmer.jobBackoff.cleared', true, 0, id); delete jobBackoff[id]; return; }
    const b = jobBackoff[id] || (jobBackoff[id] = { n: 0, until: 0 });
    b.n++; b.until = Date.now() + Math.min(1800000, 30000 * 2 ** (b.n - 1));
    T.record('farmer.jobBackoff', true, 0, `${id} x${b.n}`);
  }
  // Things left lying on the farm (wheat and seeds a sweep missed, saplings, drops of the dead, bones and eggs) despawn
  // after 5 min. Seen for 10 s and still there, within the estate and on the farm's level: worth a walk.
  const LOOSE_SKIP = /^(leaf_litter|dandelion|poppy|azure_bluet|.*_tulip|oxeye_daisy|cornflower|allium|short_grass|pointed_dripstone|rotten_flesh|poisonous_potato|spider_eye)$/;
  const dropSeen = new Map();
  function looseDrops(c) {
    const now = Date.now(), out = [], g = body.spawnGround?.()?.y ?? c.y;
    for (const e of Object.values(bot.entities)) {
      if (e.name !== 'item' || !e.position) continue;
      if (!dropSeen.has(e.id)) dropSeen.set(e.id, now);
      const q = e.position;
      if (dist2D(q, c) > 44 || q.y < g - 5 || q.y > g + 20 || now - dropSeen.get(e.id) < 10000) continue;
      if (body.lavaNear?.(q.floored()) || body.isWater(q.floored())) continue;
      const nm = body.dropName(e);
      if (nm && LOOSE_SKIP.test(nm)) continue;
      out.push({ e, nm });
    }
    for (const [id] of dropSeen) if (!bot.entities[id]) dropSeen.delete(id);
    return out;
  }
  async function pickLooseDrops(c, deadline) {
    const items0 = bot.inventory.items().reduce((a, i) => a + i.count, 0), t0 = Date.now(), skip = new Set();
    let walks = 0;
    { const ds0 = looseDrops(c); log(`[farmer] drops lying on the estate: ${ds0.length} (${ds0.slice(0, 6).map((d) => `${d.nm || '?'}@${d.e.position.floored()} ${Math.round(d.e.position.distanceTo(body.pos))}m`).join(', ')})`); }
    while (Date.now() - t0 < 90000 && (!deadline || Date.now() < deadline - 5000) && bot.inventory.emptySlotCount() >= 1 && walks < 16) {
      const ds = looseDrops(c).filter((d) => !skip.has(d.e.id)).sort((a, b) => a.e.position.distanceTo(body.pos) - b.e.position.distanceTo(body.pos));
      if (!ds.length) break;
      const d = ds[0], q = d.e.position.floored(); walks++;
      let why = '';
      try { await body.near(q, 1, 12000); } catch (e) { why = e.message.slice(0, 50); body.check(); }
      await tryDo(() => body.collect(4, 2000, { points: [q] }));
      if (!bot.entities[d.e.id]) log(`  · drops: ${d.nm || 'item'} at ${q} gone (picked or despawned), now at ${body.pos.floored()}`);
      if (bot.entities[d.e.id]) { skip.add(d.e.id); log(`  · drops: ${d.nm || 'item'} at ${q} still there from ${body.pos.floored()}${why ? ` (${why})` : ''}`); }
    }
    const got = bot.inventory.items().reduce((a, i) => a + i.count, 0) - items0;
    T.record('farmer.pickDrops', got > 0, 0, `+${got} in ${walks} walks`);
    if (got > 0) log(`[farmer] picked up ${got} items left lying on the estate (${walks} walks)`);
    return got;
  }
  const JOBS = [
    {
      id: 'pick_drops',
      // ahead of planting: a stack left there is gone in 5 min, the planting keeps
      score: (ctx) => { if (bot.inventory.emptySlotCount() < 2) return 0; const ds = looseDrops(ctx.c); return ds.length >= 3 || ds.some((d) => /wheat|bread|sapling|_log$|iron|diamond|gold|_pickaxe$|_sword$|_axe$|_hoe$|bucket|bone|egg|hay|coal|torch|chest/.test(d.nm)) ? PRIORITY.pick_drops : 0; },
      run: async (c, ctx, deadline) => pickLooseDrops(c, deadline),
    },
    {
      id: 'water_pad',
      // only with no well: water_well (105) builds it first when two buckets are held
      score: (ctx) => (has('water_bucket') > 0 && !ctx.wellOk && ctx.plots < TARGET_PLOTS && areaSafe() && Date.now() - padFailAt > 300000) ? PRIORITY.water_pad : 0,
      run: async (c, ctx, deadline) => (await tryDo(() => waterPad(c))) || 0,
    },
    {
      id: 'water_ring',
      score: (ctx) => (ctx.plots < TARGET_PLOTS && hasHoe() && areaSafe() && Date.now() - ringFailAt > 600000 && gappyWaters(ctx.c).length) ? PRIORITY.water_ring : 0,
      run: async (c, ctx, deadline) => (await tryDo(() => fillWaterRings(c))) || 0,
    },
    {
      id: 'salvage_chests',
      // Death chests first while the farm lacks iron/buckets/tools: one trip beats a mining run or a tree hunt.
      score: (ctx) => (Date.now() - salvageFailAt > 300000 && bot.inventory.emptySlotCount() >= 4 && salvageTargets(ctx.c).length) ? (ctx.lacking && Date.now() - salvageAt > 1200000 ? PRIORITY.salvage_chests_lacking : PRIORITY.salvage_chests) : 0,
      run: async (c, ctx, deadline) => { salvageAt = Date.now(); const n = await salvageChests(c); if (surplusStacks()) await tryDo(() => storeHaul(c)); return n; },
    },
    {
      id: 'thin_chests',
      score: (ctx) => (Date.now() - thinFailAt > 600000 && freeSlots(ctx.c) < storage.FREE_STOP && /* a full pack is no bar: its own surplus goes first */ areaSafe() && !swarm?.isClaimedByOther?.('thin_chests', botName) && findFarmChests(ctx.c, 48).some((v) => (kindOf(v) === 'goods' && glutIn(v).length) || (kindOf(v) === 'kit' && Object.keys(v.entry?.items || {}).some((n) => !storage.kitAllows(n))))) ? (freeSlots(ctx.c) < 60 && Date.now() - thinAt > 180000 ? PRIORITY.thin_chests_tight : PRIORITY.stock_resources) : 0,
      run: async (c, ctx, deadline) => { swarm?.claim('thin_chests', botName, 240000); return (await tryDo(() => thinChests(c, deadline))) || 0; },
    },
    {
      id: 'store_haul',
      score: (ctx) => (Date.now() - haulFailAt > 300000 && Date.now() - haulAt > 120000 && surplusStacks() >= (bot.inventory.emptySlotCount() < 6 ? 1 : 6) && findFarmChests(ctx.c, 48).length + has('chest') + has('planks') / 8 + has('log') / 2 >= 1) ? (bot.inventory.emptySlotCount() < 6 ? PRIORITY.store_haul_tight : PRIORITY.store_haul) : 0,
      run: async (c, ctx, deadline) => (await tryDo(() => storeHaul(c))) || 0,
    },
    {
      id: 'wood_bootstrap',
      score: (ctx) => {
        if ((!body.weapon() || !hasHoe() || !hasPick()) && ctx.handWood < 4) return PRIORITY.wood_bootstrap;
        // Geared farmers with 0-4 logs walked past nearby trees and then stalled on fences, chests and tools.
        // water in hand is poured first: a death loses it
        if (has('log') < 5 && !has('water_bucket') && body.blocks(LOG_NAMES, 48, 1).length) return PRIORITY.wood_bootstrap_trees;
        return 0;
      },
      run: async (c, ctx, deadline) => acquireWoodAndSaplings(c, { minLogs: has('log') < 5 ? 16 : 8, wantSaplings: 16, deadline }),
    },
    {
      id: 'water_well',
      score: (ctx) => {
        if (!ctx.wellOk && ctx.plots < TARGET_PLOTS) {
          // Two buckets build the 2x2 infinite well; short of them, the same job gets iron (storage, then mining).
          if (ctx.wellReady) return PRIORITY.water_well;
          if (hasPick()) return PRIORITY.water_well_mine;
        }
        return 0;
      },
      run: async (c, ctx, deadline) => (await ensureWaterWell(c)) ? 1 : 0,
    },
    {
      id: 'kit_store',
      score: (ctx) => (Date.now() - kitFailAt > 300000 && bot.inventory.emptySlotCount() >= 2 && kitShort(ctx.c).length) ? PRIORITY.kit_store : 0,
      run: async (c, ctx, deadline) => { const n = (await tryDo(() => fetchFromStorage(c, KIT_WANTS()))) || 0; if (!n) kitFailAt = Date.now(); return n; },
    },
    {
      id: 'spread_water',
      score: (ctx) => {
        if (ctx.plots < TARGET_PLOTS && ctx.drySites > 0) {
          if (ctx.waterReady) return PRIORITY.spread_water;
          if (hasPick()) return PRIORITY.spread_water_mine;
        }
        return 0;
      },
      run: async (c, ctx, deadline) => spreadWaterGrid(c, 3),
    },
    {
      id: 'harvest_ripe',
      // Census 07:36: 216 of 224 plots wet and planted, 41 ripe waiting; the 20 s sweep between jobs left them standing.
      score: (ctx) => (ctx.ripe >= 16 && Date.now() - harvestFailAt > 180000 ? PRIORITY.harvest_ripe : 0),
      run: async (c, ctx, deadline) => {
        let n = 0;
        await tryDo(() => goToRipeCluster());
        for (let i = 0; i < 6; i++) { const k = (await tryDo(() => harvestAndBonemeal(c, { ms: 45000, maxWalks: 24 }))) || 0; n += k; if (!k || (deadline && Date.now() > deadline - 10000)) break; }
        if (!n) harvestFailAt = Date.now();
        return n;
      },
    },
    {
      id: 'plant_seeds',
      score: (ctx) => (ctx.plots < TARGET_PLOTS && ctx.seedsHeld > 0 && (hasHoe() || ctx.emptyFarm > 0)) ? PRIORITY.plant_seeds : 0,
      run: async (c, ctx, deadline) => expandFarmland(c),
    },
    {
      id: 'gather_seeds',
      // No seeds meant nothing on the list could grow the farm, so it built walls (Farm 10/240, top=perimeter_fort).
      score: (ctx) => (ctx.plots < TARGET_PLOTS && ctx.seedsHeld < 8 && body.isDay() && (hasHoe() || ctx.emptyFarm > 0) && seedFailAt < Date.now() - 120000) ? (ctx.plots < PRIORITY.young_farm_plots ? PRIORITY.gather_seeds_young : Math.min(PRIORITY.gather_seeds_cap, PRIORITY.gather_seeds_base + Math.round((TARGET_PLOTS - ctx.plots) / PRIORITY.farm_score_divisor))) : 0,
      run: async (c, ctx, deadline) => {
        let got = await harvestSeeds(c);
        // The open grass search walked it 100 blocks out at night, unarmed: dead twice in 3 minutes (lives #69, #70).
        if (has('wheat_seeds') < 8 && body.isDay() && bot.health >= 12) {
          const b0 = has('wheat_seeds');
          await runCapped(60000, 'farmer seed cap', () => sk.mine('wheat_seeds', 16));
          got += Math.max(0, has('wheat_seeds') - b0);
        }
        if (body.underground?.()) await tryDo(() => sk.surface());
        if (!got) seedFailAt = Date.now();
        return got + (has('wheat_seeds') ? await expandFarmland(c) : 0);
      },
    },
    {
      id: 'plant_saplings',
      score: (ctx) => (ctx.sapsHeld > 0 && (ctx.logsHere < 180 || ctx.sapsPlanted < 32)) ? PRIORITY.plant_saplings : 0,
      run: async (c, ctx, deadline) => spamPlantSaplings(c, 48),
    },
    {
      id: 'sapling_forest',
      score: (ctx) => (ctx.logsHere < 120 && ctx.sapsPlanted < 30) ? ((ctx.logsHere < PRIORITY.forest_urgent_logs && ctx.sapsPlanted < PRIORITY.forest_urgent_saplings) ? PRIORITY.sapling_forest_urgent : PRIORITY.sapling_forest) : 0,
      run: async (c, ctx, deadline) => acquireWoodAndSaplings(c, { minLogs: 12, wantSaplings: 24, deadline }),
    },
    {
      id: 'expand_farm',
      // above the fort (82), below lighting many dark spots (85+)
      score: (ctx) => (ctx.plots < TARGET_PLOTS && hasHoe()) ? (ctx.plots < PRIORITY.young_farm_plots ? PRIORITY.expand_farm_young : Math.min(PRIORITY.expand_farm_cap, PRIORITY.expand_farm_base + Math.round((TARGET_PLOTS - ctx.plots) / PRIORITY.farm_score_divisor))) : 0,
      run: async (c, ctx, deadline) => {
        const s = await harvestSeeds(c);
        const p = await expandFarmland(c);
        return p + s;
      },
    },
    {
      id: 'dark_lighting',
      score: (ctx) => {
        if (ctx.darkN > 0) {
          if (ctx.lightReady) return ctx.darkN >= PRIORITY.dark_lighting_many_spots ? PRIORITY.dark_lighting_many : Math.min(PRIORITY.dark_lighting_cap, PRIORITY.dark_lighting_base + ctx.darkN * PRIORITY.dark_lighting_step);
          if (hasPick()) return PRIORITY.dark_lighting_mine;
        }
        return 0;
      },
      run: async (c, ctx, deadline) => lightDarkInterior(c),
    },
    {
      id: 'perimeter_fort',
      score: (ctx) => {
        if (ctx.pStat.pct < 100) {
          if (ctx.fortReady) return Math.min(PRIORITY.perimeter_fort_cap, PRIORITY.perimeter_fort_base + Math.round((100 - ctx.pStat.pct) * PRIORITY.perimeter_fort_step));
          if (hasPick()) return PRIORITY.perimeter_fort_mine;
        }
        return 0;
      },
      run: async (c, ctx, deadline) => fortifyPerimeter(c),
    },
    {
      id: 'stock_resources',
      score: (ctx) => (hasPick() && (ctx.st.iron < 64 || ctx.st.coal < 64 || ctx.st.cobble < 64 || ctx.st.bread < 24)) ? PRIORITY.stock_resources : 0,
      run: async (c, ctx, deadline) => stockResources(c),
    },
  ];

  const PRIORITY = {
    kit_store: 106,
    water_well: 105,
    water_pad: 104,
    water_ring: 95, // below planting: at 102 it ran in 37 of 99 rounds, mostly 0 planted, while the farm lost 170 plots in 6 h
    salvage_chests_lacking: 101,
    wood_bootstrap: 100,
    water_well_mine: 100,
    wood_bootstrap_trees: 99,
    store_haul_tight: 98,
    harvest_ripe: 97,
    pick_drops: 96.5,
    thin_chests_tight: 96.8, // at 55 it ran once in 8 hours while 303 stone swords filled the chests and nothing could be stored
    plant_seeds: 96,
    spread_water: 94,
    plant_saplings: 92,
    sapling_forest_urgent: 90,
    dark_lighting_many: 90,
    expand_farm_young: 87,
    spread_water_mine: 86,
    gather_seeds_young: 86,
    dark_lighting_cap: 85,
    expand_farm_cap: 84,
    gather_seeds_cap: 83,
    perimeter_fort_cap: 82,
    salvage_chests: 80,
    store_haul: 80,
    sapling_forest: 74,
    dark_lighting_mine: 62,
    perimeter_fort_mine: 58,
    stock_resources: 55,
    gather_seeds_base: 39,
    expand_farm_base: 40,
    dark_lighting_base: 50,
    dark_lighting_step: 2,
    perimeter_fort_base: 45,
    perimeter_fort_step: 0.4,
    young_farm_plots: 64,
    forest_urgent_logs: 40,
    forest_urgent_saplings: 20,
    dark_lighting_many_spots: 40,
    farm_score_divisor: 5,
  };

  function pickBottleneck(c) {
    const { st } = chestTotals(c);
    const plots = livePlotCount(), logsHere = estate.spawnTreeLogs?.() ?? 0;
    const sapsPlanted = countPlantedSaplings(c), sapsHeld = countMatch(SAPLING_RE), seedsHeld = has('wheat_seeds');
    const emptyFarm = farmBlocks(['farmland'], 64, 100).filter((p) => body.isAir(p.offset(0, 1, 0))).length;
    const ripe = farmBlocks(['wheat'], 64, 1200).filter((p) => reachableCrop(p) && Number(body.at(p)?.getProperties?.().age) >= 7).length;
    const darkN = findDarkSpots(c, false).length, pStat = scanPerimeter(c, false), wellOk = hasValidWell(c);
    const drySites = plots < TARGET_PLOTS ? findDryWaterTargets(c, 4, false).length : 0;
    const handWood = has('log') + Math.floor(has('planks') / 4);
    const wellReady = has('water_bucket') >= 2 || has('bucket') + has('water_bucket') >= 2 || has('iron_ingot') >= 6;
    const waterReady = has('water_bucket') > 0 || has('bucket') > 0 || has('iron_ingot') >= 3 || (st.bucket || 0) > 0;
    const lightReady = has('torch') > 0 || has('coal') + has('charcoal') > 0;
    const fortReady = true; // dirt is skimmed by hand when nothing else is held (gatherDirt)
    const lacking = (has('bucket') + has('water_bucket') < 2 && has('iron_ingot') < 6) || !hasPick() || !body.weapon() || !hasHoe() || has('log') + has('planks') / 4 < 4;
    const ctx = lastCtx = { c, st, plots, logsHere, sapsPlanted, sapsHeld, seedsHeld, emptyFarm, ripe, darkN, pStat, wellOk, drySites, handWood, wellReady, waterReady, lightReady, fortReady, lacking };
    const list = [];
    for (const job of JOBS) {
      const score = job.score(ctx);
      if (score > 0) list.push({ id: job.id, score });
    }
    list.sort((a, b) => b.score - a.score);
    return {
      top: list[0] || { id: 'maintain', score: 0 },
      ranked: list,
      metrics: { plots, logsHere, sapsPlanted, sapsHeld, seedsHeld, emptyFarm, darkN, fortPct: pStat.pct, wellOk, drySites, st },
    };
  }

  // One part of the round. A walk that failed in it (no path, too long) ends that part, not the round: in one hour (26 Dec 22:00) 25
  // farmer steps were thrown away by one. Cancelled, dead or disconnected still ends everything.
  async function part(name, f) {
    const t0 = Date.now();
    try { return await f(); } catch (e) {
      body.check();
      if (!/path|walk|stuck|goal|too long|took over|reach|Took to long|in the cave/i.test(e.message)) throw e;
      T.record(`farmer.part.${name}`, false, Date.now() - t0, e.message.slice(0, 80));
      log(`[farmer] ${name}: ${e.message.slice(0, 90)} (${Math.round((Date.now() - t0) / 1000)}s); on to the next job`);
      return 0;
    }
  }
  async function runBottleneck(id, c, deadline = 0) {
    if (id === 'wood_bootstrap') {
      const got = (await tryDo(() => fetchFromStorage(c, [[/_(log|stem)$/, 16], [/_pickaxe$/, 1], [/_hoe$/, 1], [/_sword$/, 1], [/_axe$/, 1]]))) || 0;
      if (got && has('log') + has('planks') / 4 >= 6 && hasPick() && hasHoe() && body.weapon()) return got;
    }
    const job = JOBS.find((j) => j.id === id);
    if (job) return job.run(c, lastCtx || { c }, deadline); // ctx of the last pick (the one that chose this job)
    return 0;
  }

  function maybeReportProgress(c, force = false) {
    const now = Date.now();
    if (!force && now - stats.windowAt < reportMs) return;
    const dtHr = Math.max(1 / 60, (now - stats.windowAt) / 3600000);
    const plotHr = Math.round(stats.plotsNew / dtHr), harvHr = Math.round(stats.harvested / dtHr), breadHr = Math.round(stats.breadBaked / dtHr);
    const { st, count } = chestTotals(c);
    const pStat = scanPerimeter(c, false), darkN = findDarkSpots(c, false).length;
    const msg = `Farm ${livePlotCount()}/${TARGET_PLOTS}(+${stats.plotsNew},${plotHr}/hr) | ${harvHr}/hr h ${breadHr}/hr b | fort ${pStat.pct}% dark ${darkN} | top=${lastBottleneck} | chests(${count}):${st.bread}b ${st.iron}fe ${st.torch}t ${st.log}l`.slice(0, 140);
    log(`[farmer] ${msg} | well=${hasValidWell(c) ? 'ok' : 'no'} trees=${estate.spawnTreeLogs?.() ?? '?'} pack=${has('bread')}b ${has('iron_ingot')}fe ${has('wheat_seeds')}s ${has('torch')}t ${has('log')}l`);
    if (!swarm || swarm.claim('task:farmer.report', botName, reportMs * 2)) say?.(msg, { force: true }); // one status line for the whole crew
    Object.assign(stats, { windowAt: now, harvested: 0, plotsNew: 0, breadBaked: 0, breadTossed: 0 });
  }

  async function feedAndStore(c) {
    if (has('bread') > 2 && swarm?.bots) {
      const now = Date.now();
      const botEntries = swarm.bots instanceof Map ? [...swarm.bots.entries()] : Object.entries(swarm.bots);
      for (const [name, info] of botEntries) {
        if (name === botName || !info?.connected || info.dim !== 'overworld') continue;
        const hungry = (info.food ?? 20) < 16 || (info.foodCount ?? 0) < 4 || (info.respawnedAt && now - info.respawnedAt < 45000);
        if (!hungry || (now - (lastFedAt.get(name) || 0) < 20000)) continue;
        const ent = Object.values(bot.entities).find((e) => (e.username || e.name) === name && e.position.distanceTo(body.pos) < 18);
        if (!ent) continue;
        const qty = Math.min(6, has('bread') - 2);
        if (qty <= 0) break;
        try {
          await body.goto(new goals.GoalNear(ent.position.x, ent.position.y, ent.position.z, 3), 8000);
          await bot.lookAt(ent.position.offset(0, 1.4, 0), true);
          await withTimeout(bot.toss(idOf('bread'), null, qty), 4000, 'toss bread');
          stats.breadTossed += qty;
          lastFedAt.set(name, Date.now());
          log(`[farmer] tossed ${qty} bread to ${name}`);
        } catch (e) { body.check(); }
      }
    }

    // Starter kit for the runners (they respawn here with nothing, and 111 of 261 deaths in a day came while they looked
    // for wood unarmed): two stone swords and two stone pickaxes in the chest, crafted from cobble and wood in hand.
    { const { st: k } = chestTotals(c);
      for (const [tool, slot, cobble] of [['stone_sword', 'sword', 2], ['stone_pickaxe', 'pick', 3]]) {
        if (tool === 'stone_sword' && (storage.stockOf(storage.chestsOf(swarm, mem), 'stone_sword') >= 1 || (k[slot] || 0) >= 1)) continue; /* no fresh stone sword while the chests hold one */
        if ((k[slot] || 0) + Math.max(0, has(tool) - 1) < 2 && has('cobblestone') >= cobble + 2 && (has('planks') >= 3 || has('log') >= 2)) {
          await tryDo(() => withTimeout(sk.obtain(tool, has(tool) + 1), 30000, `kit ${tool}`));
        }
      } }
    const keep = { bread: 2, iron_ingot: 6, coal: 8, cobblestone: 32, torch: 16 };
    keep.wheat_seeds = livePlotCount() >= TARGET_PLOTS ? 16 : 48; // a death took every seed it held
    if ((estate.spawnTreeLogs?.() ?? 200) >= 160) keep.sapling = 8;
    const totKey = { bread: 'bread', iron_ingot: 'iron', coal: 'coal', cobblestone: 'cobble', wheat_seeds: 'seeds', torch: 'torch', log: 'log' };
    const { st } = chestTotals(c);
    const extra = [];
    for (const [n, k] of Object.entries(keep)) {
      const capLeft = totKey[n] ? Math.max(0, 64 - (st[totKey[n]] || 0)) : 64;
      const amt = Math.min(has(n) - k, capLeft);
      if (amt > 0) extra.push([n, amt]);
    }
    if (has('log') > 10 && st.log < 64) extra.push(['log', Math.min(has('log') - 10, 64 - st.log)]);
    // Spare tools beyond the one it works with go to the kit.
    for (const t of ['stone_sword', 'stone_pickaxe', 'wooden_sword', 'wooden_pickaxe']) {
      const keepN = (t === 'wooden_sword' && (has('stone_sword') || has('iron_sword'))) || (t === 'wooden_pickaxe' && (has('stone_pickaxe') || has('iron_pickaxe'))) ? 0 : 1;
      if (has(t) > keepN && storage.mayStore(storage.chestsOf(swarm, mem), t, 'goods')) extra.push([t, has(t) - keepN]);
    }
    if (!extra.length) return;

    mem.farmChests ||= [];
    let chests = findFarmChests(c, 32).filter((v) => body.at(v)?.name === 'chest' && kindOf(v) !== 'kit');
    if (!chests.length) {
      await placeHomeChest(c);
      chests = findFarmChests(c, 32).filter((v) => body.at(v)?.name === 'chest' && kindOf(v) !== 'kit');
    }
    for (const ch of chests.slice(0, 3)) {
      if (!extra.length) break;
      await withClaimedChest(ch, async (win) => {
        for (const it of [...extra]) {
          for (let tries = 0; tries < 6 && it[1] > 0; tries++) {
            const item = body.find(it[0]);
            if (!item) { it[1] = 0; break; }
            const qty = Math.min(it[1], item.count);
            try {
              await withTimeout(win.deposit(item.type, null, qty), 4000, 'deposit');
              it[1] -= qty;
            } catch (_) { break; }
          }
          if (it[1] <= 0) extra.splice(extra.indexOf(it), 1);
        }
        ch.entry.stored = snapshotChest(win.containerItems());
        ch.entry.breadCount = ch.entry.stored.bread;
        save();
      });
    }
    if (extra.length && chests.length < 3 && (has('chest') || has('log') >= 2 || has('planks') >= 8)) {
      const ch2 = await placeHomeChest(c);
      if (ch2) {
        await withClaimedChest(ch2, async (win) => {
          for (const it of [...extra]) {
            const item = body.find(it[0]);
            if (!item) continue;
            try { await withTimeout(win.deposit(item.type, null, Math.min(it[1], item.count)), 4000, 'deposit'); } catch (_) { break; }
          }
          ch2.entry.stored = snapshotChest(win.containerItems());
          ch2.entry.breadCount = ch2.entry.stored.bread;
          save();
        });
      }
    }
  }

  async function clearPackSpace() {
    if ((bot.inventory.emptySlotCount?.() ?? 20) > 5) return;
    for (const it of [...bot.inventory.items()]) {
      if ((bot.inventory.emptySlotCount?.() ?? 20) > 6) break;
      if (CAVE_CLUTTER.test(it.name) || (it.name === 'cobblestone' && has('cobblestone') > 64)) {
        await tryDo(() => body.toss(it));
      }
    }
  }

  async function tendEstate() {
    if (body.dim !== 'overworld') return 'farmer not in overworld';
    const c0 = estate.center();
    // Estate hills sit at y 64-66 under overhangs while spawn records sit at 70-79. That returned
    // "farmer still underground" in 0s (QwenVoyager4) and spun. Only climb out of the cave below.
    const caveDeep = () => body.underground?.() && body.pos.y < 56;
    if (caveDeep()) {
      await tryDo(() => body.outOfWater());
      await tryDo(() => sk.climbToward?.(c0.x, c0.y, c0.z));
      if (caveDeep() && Date.now() - (mem.surfaceFailAt || 0) > 90000) await tryDo(() => sk.surface());
      if (caveDeep()) await tryDo(() => sk.escapeLedge?.());
      if (caveDeep()) await tryDo(() => body.forceUnstick?.());
      if (caveDeep()) return 'farmer still underground';
    }
    if (estate.upATree?.()) await tryDo(() => estate.getDown());
    await body.outOfWater();
    const c = estate.center();
    // Cave lip at y 59-60 counted as estate height (spawn-12), so tend_estate looped there. Climb to spawn ground.
    const sp = body.spawnGround?.();
    const caveLip = () => !!(sp && body.dim === 'overworld' && Math.hypot(body.pos.x - sp.x, body.pos.z - sp.z) < 80 && ((typeof body.roof === 'function' && body.roof() !== null && body.pos.y <= Math.min(sp.y - 8, 62)) || body.pos.y < 59));
    if (caveLip()) {
      log(`[farmer] climbing from the cave lip at y=${Math.round(body.pos.y)} to estate ${c.x},${c.y},${c.z}`);
      await tryDo(() => body.outOfWater());
      await tryDo(() => body.goto(new goals.GoalNear(c.x, c.y, c.z, 6), 8000));
      if (caveLip()) await tryDo(() => sk.climbToward?.(c.x, c.y, c.z));
      if (caveLip() && body.pos.y < 56 && Date.now() - (mem.surfaceFailAt || 0) > 90000) await tryDo(() => sk.surface?.());
      if (caveLip()) await tryDo(() => sk.escapeLedge?.());
      if (caveLip()) await tryDo(() => body.forceUnstick?.());
      // Farming from y 57 walked into trees it could not reach and stood still (QwenVoyager2). Keep climbing.
      if (caveLip()) return `climbing from the cave lip at y=${Math.round(body.pos.y)}`;
    }
    const inPit = () => body.pos.y < 56 && !body.blocks(['farmland', 'wheat'], 10, 1).length && !body.blocks(['water'], 4, 1).some((w) => body.isAir(w.offset(0, 1, 0)));
    if (inPit() || dist2D(body.pos, c) > 64) {
      log(`[farmer] returning to spawn estate at ${c.x},${c.y},${c.z} (y=${Math.round(body.pos.y)}, dist=${Math.round(dist2D(body.pos, c))})`);
      await tryDo(() => body.goto(new goals.GoalNear(c.x, c.y, c.z, 6), 20000));
      if (inPit()) await tryDo(() => sk.climbToward?.(c.x, c.y, c.z));
      if (inPit()) await tryDo(() => sk.escapeLedge?.());
      if (dist2D(body.pos, c) > 64) await tryDo(() => sk.walkOverland?.(c.x, c.z, 14));
      if (body.dim !== 'overworld' || inPit() || dist2D(body.pos, c) > 84) {
        return `returning to spawn estate (y=${Math.round(body.pos.y)}, dist=${Math.round(dist2D(body.pos, c))})`;
      }
    }
    ensurePerimeter(c);
    const until = Date.now() + 140000;
    let expanded = 0, unsafeSince = 0, wellFailAt = 0, spreadFailAt = 0, lastIdleLogAt = 0;
    let stillAt = body.pos.clone(), stillSince = Date.now(), stillStrikes = 0;
    const maybeRestockWood = async () => {
      if (has('log') >= 5 || !areaSafe() || !body.blocks(LOG_NAMES, 48, 1).length || (woodFailAt && Date.now() - woodFailAt < 600000)) return false;
      const before = has('log');
      log(`[farmer] holding ${before} wood with trees nearby: gathering to 10`);
      await acquireWoodAndSaplings(c, { minLogs: 10, wantSaplings: 16 });
      if (has('log') > before) { await ensureGear(c); return true; }
      if (body.isDay() && bot.health >= 10) woodFailAt = Date.now();
      return false;
    };
    body.disableScaffold = true;
    try {
    while (Date.now() < until && body.dim === 'overworld') {
      await body.gate();
      if (caveDeep() || caveLip()) return `climbing from the cave lip at y=${Math.round(body.pos.y)}`;
      if (body.pos.distanceTo(stillAt) >= 1.5) { stillAt = body.pos.clone(); stillSince = Date.now(); stillStrikes = 0; }
      else if (Date.now() - stillSince > 18000) {
        stillStrikes++;
        log(`[farmer] still at ${body.pos.floored()} for ${Math.round((Date.now() - stillSince) / 1000)}s (strike ${stillStrikes}); forcing a step`);
        await tryDo(() => body.forceUnstick?.({ allowHard: stillStrikes >= 2 }));
        if (stillStrikes >= 2 && body.pos.distanceTo(stillAt) < 1.5) await tryDo(() => sk.escapeLedge?.());
        if (stillStrikes >= 3 && body.pos.distanceTo(stillAt) < 1.5 && typeof body.forceUnstick === 'function') {
          const escapedHard = await tryDo(() => body.forceUnstick({ allowHard: true }));
          if (escapedHard === false && body.pos.distanceTo(stillAt) < 1.5) throw new Error(`watchdog: stuck_pos (farmer trapped at ${body.pos.floored()})`);
        }
        if (body.pos.distanceTo(stillAt) >= 1.5) stillStrikes = 0;
        stillAt = body.pos.clone(); stillSince = Date.now();
      }
      if (bot.health < 10 && (bot.food >= 18 || body.foodCount() > 0)) {
        unsafeSince ||= Date.now();
        if (body.foodCount() > 0 && bot.food < 20 && typeof body.eat === 'function') await tryDo(() => body.eat());
        else await body.wait(1500);
        if (bot.health < 10 && (bot.food >= 18 || body.foodCount() > 0)) { if (Date.now() - unsafeSince > 8000) break; continue; }
      }
      const hs = body.hostiles(14, 5);
      if (hs.length > 0) {
        if (!body.weapon()) await part('gear', () => ensureGear(c));
        if (body.weapon() && bot.health >= 12 && hs.length <= 2 && typeof body.fight === 'function') {
          await tryDo(() => body.fight(hs[0], { ms: 12000, flee: 10, leash: 18 }));
          unsafeSince = 0;
          continue;
        }
        // Night hostiles: step clear and keep working. Returning at once made tend_estate finish in 0 s and the plan
        // call it again immediately (QwenVoyager2, five times in 3 s).
        unsafeSince ||= Date.now();
        const mPos = hs[0].position, d = Math.max(0.5, dist2D(body.pos, mPos));
        const kx = Math.round(body.pos.x + ((body.pos.x - mPos.x) / d) * 16);
        const kz = Math.round(body.pos.z + ((body.pos.z - mPos.z) / d) * 16);
        await tryDo(() => body.goto(new goals.GoalNear(kx, body.pos.y, kz, 3), 6000));
        if (bot.health < 14 && body.foodCount() > 0 && typeof body.eat === 'function') await tryDo(() => body.eat());
        if (Date.now() - unsafeSince > 12000) {
          if (!body.weapon() && has('log') < 2 && body.blocks(LOG_NAMES, 56, 4).length < 4) {
            await acquireWoodAndSaplings(c, { minLogs: 8, wantSaplings: 16 });
          }
          break;
        }
        continue;
      }
      unsafeSince = 0;
      if (bot.health < 16 && body.foodCount() > 0 && bot.food < 20 && typeof body.eat === 'function') await tryDo(() => body.eat());

      await part('restock', () => ensureHomeChestAndRestock(c));
      const t = (await part('harvest', () => harvestAndBonemeal(c))) || 0;
      await part('packSpace', () => clearPackSpace());
      await part('gear', () => ensureGear(c));
      await part('wood', () => maybeRestockWood());

      const bn = pickBottleneck(c);
      let didWork = t > 0;
      const tried = [];
      for (const bItem of bn.ranked) {
        if (jobCooling(bItem.id)) { tried.push(`${bItem.id}:cooling`); continue; }
        if (bItem.id === 'water_well' && wellFailAt && Date.now() - wellFailAt < 60000) continue;
        if (bItem.id === 'spread_water' && spreadFailAt && Date.now() - spreadFailAt < 45000 && !has('water_bucket') && !has('bucket')) continue;
        if ((bItem.id === 'sapling_forest' || bItem.id === 'wood_bootstrap') && woodFailAt && Date.now() - woodFailAt < 45000) continue;
        // Several base builders share the estate: one bot per site-wide job, so they spread across the work instead of
        // all walling the same 16 segments. Personal jobs (tools, seeds, saplings, tilling) run side by side.
        const jobKey = /^(water_well|dark_lighting|perimeter_fort|stock_resources|sapling_forest)$/.test(bItem.id) ? `task:farmer.${bItem.id}` : null;
        if (jobKey && swarm && !swarm.claim(jobKey, botName, 600000)) { tried.push(`${bItem.id}:taken`); continue; }
        lastBottleneck = bItem.id; body.job = bItem.id;
        const bt0 = Date.now();
        let w = 0;
        try { w = (await part(bItem.id, () => runBottleneck(bItem.id, c, until))) || 0; } finally { if (jobKey && swarm) swarm.release(jobKey, botName); }
        T.record(`farmer.job.${bItem.id}`, w > 0, Date.now() - bt0, w > 0 ? '' : 'did nothing');
        tried.push(`${bItem.id}:${w}`); noteJobResult(bItem.id, w);
        if (bItem.id === 'plant_seeds' || bItem.id === 'expand_farm') expanded += w;
        if (bItem.id === 'water_well' && !w) wellFailAt = Date.now();
        if (bItem.id === 'spread_water' && !w) spreadFailAt = Date.now();
        if ((bItem.id === 'sapling_forest' || bItem.id === 'wood_bootstrap') && !w && body.isDay() && bot.health >= 10) woodFailAt = Date.now();
        if ((bItem.id === 'wood_bootstrap' || bItem.id === 'sapling_forest' || bItem.id === 'stock_resources') && (w > 0 || has('log') > 0)) await part('gear', () => ensureGear(c));
        if (w > 0) { didWork = true; break; }
      }
      if (await part('wood', () => maybeRestockWood())) didWork = true;
      await part('store', () => feedAndStore(c));
      maybeReportProgress(c);
      if (!didWork) {
        if (Date.now() - lastIdleLogAt > 60000) {
          lastIdleLogAt = Date.now();
          log(`[farmer] idle: plots=${livePlotCount()} hoe=${hasHoe()} pick=${hasPick()} wep=${!!body.weapon()} logs=${has('log')} planks=${has('planks')} seeds=${has('wheat_seeds')} bkt=${has('bucket')}/${has('water_bucket')} tried=${tried.join(',')}`);
        }
        await body.wait(4000);
      }
      if (Date.now() + 5000 >= until) break;
    }
    } finally {
      body.disableScaffold = false;
    }
    maybeReportProgress(c);
    return `tended estate: ${livePlotCount()}/${TARGET_PLOTS} plots (+${expanded} new), ${has('bread')} bread`;
  }

  // Bread in the farm chests, from the shared ledger (any dimension).
  function breadBank() { return findFarmChests(estate.center(), 48).reduce((a, ch) => a + (ch.entry?.breadCount ?? ch.entry?.stored?.bread ?? 0), 0); }
  // How much a runner carries away. The farmers eat about 14 bread/h between them; 48 in the chests is over 3 h of theirs,
  // kept back. Above that the runner may take up to 32 (regen on a blaze fight is ~1.5 hunger a health point).
  const BREAD_RESERVE = 48;
  function runnerBreadTarget() { return 6 + Math.min(26, Math.max(0, breadBank() - BREAD_RESERVE)); }
  function hasSpawnFood({ far = false } = {}) {
    if (body.dim !== 'overworld') return false;
    const c = estate.center();
    // far: worth a walk back from the portal (y -55 under the estate) or a mine, which the 24-block band never let it.
    if (far) return dist2D(body.pos, c) <= 200 && breadBank() > 0;
    if (dist2D(body.pos, c) > 80 || Math.abs(body.pos.y - c.y) > 24) return false;
    if (Object.values(bot.entities).some((e) => e.name === 'item' && e.position.distanceTo(body.pos) < 16 && /^(bread|cooked_)/.test(body.dropName?.(e) || e.getDroppedItem?.()?.name || ''))) return true;
    return findFarmChests(c, 36).some((ch) => (ch.entry?.breadCount ?? ch.entry?.stored?.bread ?? 0) > 0);
  }

  // The starter kit, for a runner that respawned with nothing: logs, a sword, a pickaxe and a little food from the spawn
  // chests, so it skips the unarmed search for trees that killed most lives within minutes of respawning.
  function kitAvailable() {
    if (body.dim !== 'overworld') return false;
    const c = estate.center();
    if (dist2D(body.pos, c) > 40 || body.pos.y > c.y + 12 || body.pos.y < c.y - 24 /* the chests stand 17 below the centre */) return false;
    return findFarmChests(c, 36).some((ch) => { if (kindOf(ch) === 'kit') return false; const s = ch.entry?.stored || {}; return (s.log || 0) >= 2 || (s.sword || 0) > 0 || (s.pick || 0) > 0 || (s.bread || ch.entry?.breadCount || 0) > 0; });
  }
  async function takeKit() {
    if (!kitAvailable()) return 'no kit in the spawn chests';
    const c = estate.center(), took = [];
    // The chests that hold what is missing first: the nearest three could have neither sword nor pickaxe.
    let sword = !!body.weapon(), pickaxe = !!body.best('pickaxe');
    const use = (ch) => { const s = ch.entry?.stored || {}; return (!sword && s.sword > 0 ? 2 : 0) + (!pickaxe && s.pick > 0 ? 2 : 0) + (has('log') < 8 && s.log > 1 ? 1 : 0) + (body.foodCount() < 3 && s.bread > 0 ? 1 : 0); };
    for (const ch of findFarmChests(c, 36).filter((v) => kindOf(v) !== 'kit').sort((a, b) => use(b) - use(a)).slice(0, 3)) {
      if (!use(ch) && took.length) break;
      await tryDo(() => withClaimedChest(ch, async (win) => {
        for (const item of [...win.containerItems()]) {
          let n = 0;
          if (/_(log|stem)$/.test(item.name) && has('log') < 8) n = Math.min(item.count, 8 - has('log'));
          else if (/_sword$/.test(item.name) && !sword) n = 1;
          else if (/_pickaxe$/.test(item.name) && !pickaxe) n = 1;
          else if ((item.name === 'bread' || /^cooked_/.test(item.name)) && body.foodCount() < 3) n = Math.min(item.count, 3 - body.foodCount());
          if (n <= 0) continue;
          try { await withTimeout(win.withdraw(item.type, null, n), 4000, 'withdraw kit'); took.push(`${n} ${item.name}`); if (/_sword$/.test(item.name)) sword = true; if (/_pickaxe$/.test(item.name)) pickaxe = true; } catch (_) {}
        }
        ch.entry.stored = snapshotChest(win.containerItems());
        ch.entry.breadCount = ch.entry.stored.bread;
        save();
      }));
    }
    if (!took.length) return 'nothing useful in the spawn chests';
    log(`[kit] took ${took.join(', ')}`);
    return `took ${took.join(', ')} from the spawn chest`;
  }

  // The runner is short of a bow or arrows and the farm chests have them.
  function wantsArrows() {
    if (role === 'farmer' || (has('bow') && has('arrow') >= 24)) return false;
    const list = swarm?.shared?.farmChests || mem.farmChests || [], sum = (k) => list.reduce((a, e) => a + (Number(e?.items?.[k]) || 0), 0);
    return (has('bow') > 0 || sum('bow') > 0) && sum('arrow') >= 16;
  }
  // Supply run: one farmer at a time leaves its post, mines and makes a runner's whole gear, and puts it in a chest kept for that.
  // The runner spent 21 to 37 minutes of every life on it before the Nether.
  const SHELF_JUNK = /^(stone|wooden|golden)_(sword|pickaxe|axe|hoe|shovel)$|_sapling$|_log$|^torch$/;
  const GEAR = ['diamond_pickaxe', 'iron_chestplate', 'iron_leggings', 'iron_helmet', 'shield', 'diamond_sword'];
  const wearing = (n) => bot.inventory?.slots ? [5, 6, 7, 8, 45].some((s) => bot.inventory.slots[s]?.name === n) : false, owns = (n) => has(n) > 0 || wearing(n);
  const kitCount = (n) => (swarm?.shared?.farmChests || mem.farmChests || []).filter((e) => e.kind === 'kit').reduce((a, e) => a + (Number(e.items?.[n]) || 0), 0);
  const kitsReady = () => Math.min(...GEAR.slice(0, 4).map(kitCount));
  function wantsSupply() {
    if (role !== 'farmer' || body.dim !== 'overworld' || !run || !swarm || T.culled('farmer.supplyRun')) return false;
    const on = mem.supply?.life === mem.lives; // part way already: go on with it
    if (!on && (kitsReady() >= 2 || breadBank() < 200 || bot.health < 14 || !body.isDay() || Date.now() - (mem.supplyAt || 0) < 900000)) return false;
    return swarm.claim('supply_run', botName, 1500000);
  }
  // An empty pack first: with it full of seeds and saplings nothing mined or crafted went in, 4 minutes for no table (28 Dec).
  async function emptyPack(c) {
    const KEEP = /(_pickaxe|_sword|_log|_stem|_planks|_ingot)$|^(bread|torch|crafting_table|furnace|stick|coal|charcoal|raw_iron|raw_gold|diamond|flint|flint_and_steel|bucket|water_bucket|shield|chest)$|^(iron|diamond)_/, spare = () => bot.inventory.items().filter((i) => !KEEP.test(i.name) || /^(wooden|golden)_/.test(i.name)), e0 = bot.inventory.emptySlotCount();
    for (const ch of findFarmChests(c, 48).filter((v) => kindOf(v) === 'goods' && (v.entry?.free ?? 0) >= 3).slice(0, 6)) { if (!spare().length || bot.inventory.emptySlotCount() >= 28) break; await tryDo(() => withClaimedChest(ch, async (win) => { for (const i of spare()) { try { await withTimeout(win.deposit(i.type, null, i.count), 4000, 'emptying'); } catch (_) { break; } } return true; })); }
    for (const i of spare()) { if (bot.inventory.emptySlotCount() >= 20) break; await tryDo(() => body.toss(i)); }
    T.record('farmer.supply.emptyPack', bot.inventory.emptySlotCount() >= 18, 0, `${e0}->${bot.inventory.emptySlotCount()}`); log(`[supply] free slots ${e0} -> ${bot.inventory.emptySlotCount()}`);
  }
  async function supplyRun() {
    const t0 = Date.now(), c = estate.center(), late = () => Date.now() - t0 > 1080000, home = () => dist2D(body.pos, c) < 30 && Math.abs(body.pos.y - c.y) < 14, lacks = () => GEAR.filter((n) => !owns(n));
    if (mem.supply?.life !== mem.lives) { mem.supply = { life: mem.lives, at: Date.now() }; mem.supplyAt = Date.now(); save(); log(`[supply] leaving the fields to gear up a runner; ${kitsReady()} kits on the shelf`); }
    const done = (ok, note) => { const s = mem.supply; mem.supply = null; mem.supplyAt = Date.now(); save(); swarm?.release('supply_run', botName); T.record('farmer.supply.kit', ok, Date.now() - (s?.at || t0), note); };
    body.caveOk = true;
    try {
      if (lacks().length && home() && bot.inventory.emptySlotCount() < 18) await emptyPack(c);
      if (lacks().length && home() && (Date.now() - mem.supply.at < 180000 || !body.best('pickaxe'))) {
        await tryDo(() => fetchFromStorage(c, [[/_(log|stem)$/, 12], [/^(stone|iron)_pickaxe$/, 3], [/^stone_sword$/, 1], [/^crafting_table$/, 1], [/^bread$/, 20], [/^torch$/, 16], [/^diamond$/, 5], [/^(iron_ingot|raw_iron)$/, 27]]));
      }
      for (let k = 0; k < 4 && !late() && !has('diamond_pickaxe') && has('diamond') < 3; k++) { let r = null, why = ''; try { r = await run.toDiamonds(); } catch (e) { why = e.message; } log(`[supply] ${r || `no diamonds yet: ${String(why).slice(0, 90)}`}`); body.check(); }
      body.check();
      for (const n of GEAR) { if (owns(n) || late()) continue; await tryDo(() => sk.obtain(n, 1)); body.check(); }
      if (late() && lacks().length && Date.now() - mem.supply.at < 3000000) return `gear so far: ${GEAR.filter(owns).join(', ') || 'none'}; going on`;
      if (!GEAR.some(owns)) { done(false, 'no gear made'); throw new Error('no gear made'); }
      for (let k = 0; k < 3 && !home(); k++) { if (body.underground?.() || body.pos.y < c.y - 12) await tryDo(() => sk.surface()); if (dist2D(body.pos, c) > 20) await tryDo(() => sk.walkOverland(c.x, c.z, 12, 240000)); if (!home()) await tryDo(() => body.goto(new goals.GoalNear(c.x, c.y, c.z, 6), 60000)); body.check(); }
      if (!home()) { if (Date.now() - mem.supply.at < 3600000) return 'geared up; still on the way home'; done(false, 'could not get home'); throw new Error('geared up but could not get home'); }
      let ch = findFarmChests(c, 48).find((v) => kindOf(v) === 'kit' && body.at(v)?.name === 'chest' && ((v.entry?.free ?? 1) > 0 || Object.keys(v.entry?.items || {}).some((n) => SHELF_JUNK.test(n))));
      if (!ch) { if (!has('chest')) await tryDo(() => fetchFromStorage(c, [[/^chest$/, 1]])); const q = await placeStorageChest(c, 'kit'); ch = q && findFarmChests(c, 48).find((v) => v.equals(q) && kindOf(v) === 'kit'); }
      if (!ch) throw new Error('no chest for the kit');
      const put = []; body.noGear = true;
      try {
        for (let k = 0; k < 3 && GEAR.some(owns); k++) {
          await tryDo(() => body.near(ch, 3, 10000));
          for (const [n, dest] of [['iron_helmet', 'head'], ['iron_chestplate', 'torso'], ['iron_leggings', 'legs'], ['shield', 'off-hand']]) if (wearing(n)) await tryDo(() => withTimeout(bot.unequip(dest), 3000, 'taking it off'));
          await tryDo(() => withClaimedChest(ch, async (win) => { /* full of old stone swords it took no gear, 11 runs in a row */ for (const i of win.containerItems().filter((x) => SHELF_JUNK.test(x.name))) { if (bot.inventory.emptySlotCount() < 3) break; await withTimeout(win.withdraw(i.type, null, i.count), 4000, 'junk off the shelf').catch(() => {}); } for (const i of bot.inventory.items().filter((x) => GEAR.includes(x.name) || /^(golden_boots|flint_and_steel)$/.test(x.name))) { await withTimeout(win.deposit(i.type, null, i.count), 5000, i.name); put.push(i.name); } return true; }));
        }
      } finally { body.noGear = false; }
      log(`[supply] on the shelf: ${put.join(', ') || 'nothing'} at ${ch}; ${kitsReady()} whole kits there`); done(put.length > 0, `${put.length} pieces`);
      if (!put.length) throw new Error('the kit chest took nothing');
      return `put ${put.join(', ')} on the runner's shelf`;
    } finally { body.caveOk = false; }
  }
  // Everything it owns into the farm chests, worn things too: for a change of name, which the server takes for a new player
  // with empty pockets. The runner's gear goes on the runner's shelf.
  async function moveOut() {
    if (body.dim !== 'overworld') throw new Error('the chests are at the estate, in the overworld');
    const c = estate.center(), t0 = Date.now(), home = () => dist2D(body.pos, c) < 30 && Math.abs(body.pos.y - c.y) < 14, left = () => bot.inventory.items().length + body.armor().length + (bot.inventory.slots[45] ? 1 : 0); body.caveOk = true;
    try {
      for (let k = 0; k < 4 && !home(); k++) { if (body.underground?.() || body.pos.y < c.y - 12) await tryDo(() => sk.surface()); if (dist2D(body.pos, c) > 20) await tryDo(() => sk.walkOverland(c.x, c.z, 12, 240000)); if (!home()) await tryDo(() => body.goto(new goals.GoalNear(c.x, c.y, c.z, 6), 60000)); body.check(); }
      if (!home()) throw new Error('could not get home to the chests');
      const n0 = left(); body.noGear = true;
      for (const i of bot.inventory.items()) { const g = glutOf(i.name); if (g && stockOf(g[0]) >= g[1]) await tryDo(() => body.toss(i)); }
      for (let k = 0; k < 14 && left() && Date.now() - t0 < 420000; k++) {
        body.check(); for (const dest of ['head', 'torso', 'legs', 'feet', 'off-hand']) if (bot.inventory.emptySlotCount() > 0) await tryDo(() => withTimeout(bot.unequip(dest), 3000, 'taking it off'));
        const gear = bot.inventory.items().some((i) => GEAR.includes(i.name)), all = findFarmChests(c, 48).filter((v) => body.at(v)?.name === 'chest' && !(moveOut.shut ||= new Set()).has(String(v)));
        let ch = (gear && all.find((v) => kindOf(v) === 'kit' && (v.entry?.free ?? 1) > 0)) || all.filter((v) => kindOf(v) === 'goods' && (v.entry?.free ?? 0) > 0).sort((a, b) => Math.min(20, b.entry.free) - Math.min(20, a.entry.free) + (a.distanceTo(body.pos) - b.distanceTo(body.pos)) * 0.2)[0];
        if (!ch) { if (!has('chest')) await tryDo(() => fetchFromStorage(c, [[/^chest$/, 2]])); ch = await placeStorageChest(c, 'goods'); if (!ch) break; }
        const only = gear && kindOf(ch) === 'kit', m0 = left();
        await tryDo(() => withClaimedChest(ch, async (win) => { for (const i of bot.inventory.items()) { if (only && !GEAR.includes(i.name) && !/^(golden_boots|flint_and_steel)$/.test(i.name)) continue; try { await withTimeout(win.deposit(i.type, null, i.count), 4000, 'moving out'); } catch (e) { if (/full/.test(e.message)) break; } } return true; }, { nearMs: 20000 }));
        if (left() >= m0) moveOut.shut.add(String(ch));
      }
      mem.movedOut = left() === 0; save(); T.record('farmer.moveOut', mem.movedOut, Date.now() - t0, `${n0}->${left()}`); log(`[move] ${n0} stacks -> ${left()} left in hand (${bot.inventory.items().map((i) => i.name).join(', ')}), ${Math.round((Date.now() - t0) / 1000)}s`);
      if (!mem.movedOut) throw new Error(`${left()} stacks still in hand`);
      await body.wait(20000); return 'everything is in the chests';
    } finally { body.noGear = false; body.caveOk = false; }
  }
  const wantsGear = () => role !== 'farmer' && body.dim === 'overworld' && GEAR.some((n) => !owns(n) && !(n === 'diamond_pickaxe' && has('iron_pickaxe')) && kitCount(n) > 0);
  // The runner's side: one of each piece it lacks, put on at once.
  async function takeGear() {
    if (role === 'farmer' || body.dim !== 'overworld') return [];
    const want = [...GEAR, 'golden_boots', 'flint_and_steel'].filter((n) => !owns(n) && kitCount(n) > 0); if (!want.length) return [];
    await tryDo(() => fetchFromStorage(estate.center(), want.map((n) => [new RegExp(`^${n}$`), 1]), { kit: true }));
    // A farmer at the chest, or a walk that gave up: the shelf had a whole set and the runner left without it (life #754).
    if (!want.some(owns)) { for (const v of findFarmChests(estate.center(), 48)) if (kindOf(v) === 'kit') chestFailUntil.delete(v.toString()); await body.wait(1500); await tryDo(() => fetchFromStorage(estate.center(), want.map((n) => [new RegExp(`^${n}$`), 1]), { kit: true })); }
    const got = want.filter(owns); if (got.length) { await body.wearBest(); log(`[kit] from the farmers' shelf: ${got.join(', ')}`); }
    T.record('farmer.takeGear', got.length > 0, 0, `${got.length} of ${want.length}`); return got;
  }
  // Blaze rods and pearls wait in a farm chest until both are there: 8, 11 and 7 rods died with their owner in one day.
  const BANK = { blaze_rod: 'rodBank', ender_pearl: 'pearlBank', ender_eye: 'eyeBank', wither_skeleton_skull: 'skullBank', soul_sand: 'soulBank', nether_star: 'starBank', dragon_egg: 'eggBank', dragon_head: 'headBank' };
  async function bankRods({ take = false, only = null } = {}) {
    if (body.dim !== 'overworld') throw new Error('the rod chest is at the estate, in the overworld');
    const kinds = Object.keys(BANK).filter((k) => (!only || only.test(k)) && (take ? mem[BANK[k]]?.n > 0 : has(k) > 0)), c = estate.center(), away = () => Math.round(dist2D(body.pos, c) + Math.max(0, Math.abs(body.pos.y - c.y) - 12)), t0 = Date.now();
    if (!kinds.length) { if (take) throw new Error('nothing in the bank'); return 'no blaze rods, pearls or eyes to put away'; }
    for (let k = 0; k < 3 && away() > 24 && Date.now() - t0 < 420000; k++) {
      if (body.underground?.() || body.pos.y < c.y - 12) await tryDo(() => sk.surface());
      if (dist2D(body.pos, c) > 20) await tryDo(() => sk.walkOverland(c.x, c.z, 14, 180000));
      if (away() > 24) await tryDo(() => body.goto(new goals.GoalNear(c.x, c.y, c.z, 6), 60000));
    }
    if (away() > 30) { T.record('farmer.bankRods.walk', false, Date.now() - t0, `${away()} short`); throw new Error(`could not get to the estate: ${away()} blocks short`); }
    const said = [], shut = []; let sum = 0;
    for (const kind of kinds) {
      const key = BANK[kind], bank = mem[key], had = has(kind), list = findFarmChests(c, 48), near = (ch) => (bank?.x !== undefined && ch.x === bank.x && ch.y === bank.y && ch.z === bank.z ? 0 : 1);
      let seen = false; // the bank's own chest was opened
      for (const ch of (take ? [...list] : list.filter((v) => kindOf(v) !== 'kit')).sort((a, b) => near(a) - near(b) || (take ? 0 : ((b.entry?.free ?? 1) > 0) - ((a.entry?.free ?? 1) > 0))).slice(0, take ? 20 : 8)) {
        if (take ? has(kind) >= had + bank.n : !has(kind)) break;
        const c0 = has(kind), opened = { v: false };
        await tryDo(() => withClaimedChest(ch, async (win) => {
          opened.v = true;
          // Every chest full, a third of the slots old stone swords: the eyes of ender found no place. One junk tool out makes room.
          if (!take && win.containerItems().length >= 27 && !win.containerItems().some((x) => x.name === kind && x.count < 16)) {
            const old = win.containerItems().find((x) => /^(stone|wooden)_(sword|hoe|shovel|axe)$|^rotten_flesh$/.test(x.name)) || win.containerItems().find((x) => /^(stone|wooden)_pickaxe$/.test(x.name));
            if (old) { if ((bot.inventory.emptySlotCount?.() ?? 9) < 1) { const own = bot.inventory.items().find((x) => /^(stone|wooden)_(sword|hoe|shovel|axe)$|^(netherrack|gravel|dirt)$/.test(x.name)); if (own) await body.toss(own); } await withTimeout(win.withdraw(old.type, null, old.count), 5000, 'junk out').catch(() => {}); T.record('farmer.bankRods.swap', win.containerItems().length < 27, 0, old.name); }
          }
          for (const i of (take ? win.containerItems() : bot.inventory.items()).filter((x) => x.name === kind)) await withTimeout(take ? win.withdraw(i.type, null, i.count) : win.deposit(i.type, null, i.count), 5000, kind);
          const there = win.containerItems().filter((x) => x.name === kind).reduce((a, x) => a + x.count, 0);
          if (!near(ch)) seen = true;
          if (!take && there) mem[key] = { n: there + (bank && near(ch) ? bank.n : 0), x: ch.x, y: ch.y, z: ch.z, at: Date.now() };
          ch.entry.stored = snapshotChest(win.containerItems()); save();
        }, near(ch) ? {} : { nearMs: 40000 }).catch((e) => { shut.push(`${ch.x},${ch.y},${ch.z}: ${e.message}`); throw e; }));
        if (!take && has(kind) === c0 && opened.v) shut.push(`${ch.x},${ch.y},${ch.z}: open, took none`);
        if (take && !near(ch) && !seen) { const up = body.at(ch.offset(0, 1, 0))?.name; log(`[rods] the bank chest at ${ch.x},${ch.y},${ch.z} would not open: ${Math.round(ch.distanceTo(body.pos))} off at ${body.cell()}, ${body.at(ch)?.name} with ${up} over it`); }
      }
      await body.wait(600); const moved = Math.abs(has(kind) - had); sum += moved;
      // Forgotten once they are in the pack, or its chest was open and empty; a chest that would not open keeps its count: at the fifth try 8 rods in a chest under water were nearly forgotten, 12 pearls in hand.
      if (take && bank) { const left = bank.n - moved, tries = (bank.tries || 0) + 1; mem[key] = left <= 0 || seen || tries >= 60 ? null : { ...bank, n: left, tries }; save(); }
      T.record(take ? 'farmer.bankRods.take' : 'farmer.bankRods.put', moved > 0, Date.now() - t0, `${kind} ${had}->${has(kind)}`);
      if (take && kind === 'ender_eye' && moved && has('ender_eye') >= 9) { mem.eyesOut = mem.lives; save(); } // on its way to the End: not back into the chest this life
      said.push(`${moved} ${kind.replace('_', ' ')}s`); log(`[rods] ${take ? 'took' : 'put away'} ${moved} ${kind.replace('_', ' ')}s${mem[key] ? `; ${mem[key].n} in the chest at ${mem[key].x},${mem[key].y},${mem[key].z}` : ''}`);
    }
    if (!sum && shut.length) log(`[rods] from ${body.pos.floored()}: ${shut.slice(0, 5).join('; ')}`.slice(0, 400));
    if (!sum) throw new Error(take ? 'nothing of the bank in the chests' : 'no chest took them');
    return `${take ? 'took' : 'put away'} ${said.join(', ')}`;
  }
  // What the chests hold towards a bow and 32 arrows: string, and gravel to dig over for flint. 'obtain bow' hunted spiders 150 times with 36 string in the chests.
  async function dragonKit() {
    const c = estate.center(), t0 = Date.now(), away = () => dist2D(body.pos, c) + Math.max(0, Math.abs(body.pos.y - c.y) - 12);
    if (body.dim !== 'overworld') throw new Error('the farm chests are in the overworld');
    if (away() > 24) { if (body.underground?.() || body.pos.y < c.y - 12) await tryDo(() => sk.surface()); if (dist2D(body.pos, c) > 20) await tryDo(() => sk.walkOverland(c.x, c.z, 14, 180000)); if (away() > 24) await tryDo(() => body.goto(new goals.GoalNear(c.x, c.y, c.z, 6), 60000)); }
    if (away() > 30) { T.record('farmer.dragonKit', false, Date.now() - t0, `${Math.round(away())} short`); throw new Error(`could not get to the estate: ${Math.round(away())} blocks short`); }
    const batches = Math.max(0, Math.ceil((32 - has('arrow')) / 4)), got = [];
    for (const w of [[/^bow$/, 1], [/^arrow$/, 64], [/^string$/, (has('bow') ? 0 : 3) + 48], [/^stick$/, batches + 3], ...(batches ? [[/^flint$/, batches], [/^feather$/, batches], [/^gravel$/, 64]] : []), [/_bed$/, 6], [/^white_wool$/, 18]]) { /* a bed set off under the perched dragon takes more off it than anything else */
      const h0 = countMatch(w[0]), vital = /string|_bed|wool/.test(w[0].source);
      /* 30 string lay in 12 chests: one round of 5 brought a single one, and no bow came of it (life #758) */
      for (let k = 0; k < (vital ? 3 : 1) && countMatch(w[0]) < w[1]; k++) {
        if (k) { for (const v of findFarmChests(c, 48)) if (Object.keys(v.entry?.items || {}).some((n) => w[0].test(n))) chestFailUntil.delete(v.toString()); await body.wait(1500); }
        if (!catalogHas(c, w[0])) { if (k) break; if (!vital) break; continue; }
        await tryDo(() => fetchFromStorage(c, [w], vital ? { max: 12, most: true } : {}));
      }
      if (countMatch(w[0]) > h0) got.push(`${countMatch(w[0]) - h0} ${w[0].source.replace(/[\^$]/g, '')}`);
    }
    /* four string make a wool; three stay for the bow */
    const spare = () => has('string') - (has('bow') ? 0 : 3), wool = Math.floor(spare() / 4); if (wool > 0 && Math.floor((has('white_wool') + wool) / 3) > 0) { const w0 = has('white_wool'); await tryDo(() => (sk.craft || ((n, k) => sk.obtain(n, w0 + k)))('white_wool', wool)); if (has('white_wool') > w0) got.push(`${has('white_wool') - w0} wool from string`); }
    for (let k = 0; k < 6 && has('white_wool') >= 3; k++) { const n = countMatch(/_bed$/); await tryDo(() => sk.obtain('white_bed', has('white_bed') + 1)); if (countMatch(/_bed$/) <= n) break; got.push('a bed from wool'); }
    T.record('farmer.dragonKit', got.length > 0, Date.now() - t0, got.join(', '));
    log(`[kit] for the dragon: ${got.join(', ') || 'nothing in the chests'}`);
    return `took ${got.join(', ') || 'nothing'} for the bow and arrows`;
  }
  async function grabFood({ target = null } = {}) {
    if (body.dim !== 'overworld') return 'not at spawn';
    const c = estate.center(), want = target || (role === 'farmer' ? 6 : runnerBreadTarget()), f0 = body.foodCount();
    if (dist2D(body.pos, c) > 30 || Math.abs(body.pos.y - c.y) > 12) {
      log(`[food] walking to the estate for bread (${f0} carried, want ${want}, ${breadBank()} in the chests)`);
      // One walk gave up 60 blocks short, the chests were out of reach, and the trip counted as done with no bow (life #689).
      // On the surface all the way: aimed at x and z only it tunnelled in 30 blocks under the chests, among four zombies.
      const t0 = Date.now(), away = () => Math.round(dist2D(body.pos, c) + Math.max(0, Math.abs(body.pos.y - c.y) - 12)); let why = '';
      for (let k = 0; k < 3 && away() > 24 && Date.now() - t0 < 420000; k++) {
        if (body.underground?.() || body.pos.y < c.y - 12) await tryDo(() => sk.surface());
        try { if (dist2D(body.pos, c) > 20) await sk.walkOverland(c.x, c.z, 14, 180000); } catch (e) { body.check?.(); why = e.message; }
        if (away() > 24) await tryDo(() => body.goto(new goals.GoalNear(c.x, c.y, c.z, 6), 60000));
      }
      if (away() > 6) await tryDo(() => body.goto(new goals.GoalNear(c.x, c.y, c.z, 6), 60000));
      T.record('farmer.grabFood.walk', away() <= 30, Date.now() - t0, `${away()} short: ${why}`.slice(0, 80));
      if (away() > 30) throw new Error(`could not get to the estate: ${away()} blocks short (${why})`);
    }
    await tryDo(() => body.collect(16, 4000, { want: 'bread' }));
    // With bread enough it returned here, before the bow and arrows: 5 arrows against 14 blazes, 120 in the chests (life #689).
    if (body.foodCount() >= want && !wantsArrows() && !wantsGear() && !(role !== 'farmer' && sk.pickUses?.() < 600)) return `picked up food (${body.foodCount()} carried)`;
    let took = 0;
    for (const ch of findFarmChests(c, 48).filter((ch) => kindOf(ch) !== 'kit' && (ch.entry?.breadCount ?? ch.entry?.stored?.bread ?? 1) > 0).slice(0, 6)) {
      if (body.foodCount() >= want) break;
      await tryDo(() => withClaimedChest(ch, async (win) => {
        for (const item of win.containerItems().filter((i) => i.name === 'bread' || /^cooked_/.test(i.name))) {
          const n = Math.min(item.count, want - body.foodCount());
          if (n <= 0) break;
          await withTimeout(win.withdraw(item.type, null, n), 4000, 'withdraw bread');
          took += n;
        }
        ch.entry.stored = snapshotChest(win.containerItems());
        ch.entry.breadCount = ch.entry.stored.bread;
        save();
      }));
    }
    T.record('farmer.grabFood.took', body.foodCount() >= Math.min(want, 6), 0, `${f0}->${body.foodCount()} want ${want} bank ${breadBank()}`);
    // Room first: back from the fortress with 0 free slots (netherrack, basalt, gravel) every fetch quit at once, 6 of 7 trips
    // for a bow (25 Dec). One stack of building blocks stays, the rest of the rubble goes in a chest with space.
    try {
      if (role !== 'farmer' && bot.inventory.emptySlotCount() < 8) {
        const e0 = bot.inventory.emptySlotCount(), RUBBLE = /^(netherrack|basalt|smooth_basalt|blackstone|gravel|andesite|diorite|granite|tuff|cobbled_deepslate|cobblestone|dirt|raw_copper|wheat_seeds|crimson_\w+|warped_\w+|soul_\w+|magma_block|leaf_litter|flint|\w+_sapling|rotten_flesh|stone_sword|wooden_\w+)$/;
        const spare = () => { let kept = 0; return bot.inventory.items().filter((i) => RUBBLE.test(i.name) && !(/^(cobblestone|cobbled_deepslate)$/.test(i.name) && i.count >= 32 && kept++ < 2)); };
        for (const ch of findFarmChests(c, 48).filter((v) => kindOf(v) !== 'kit' && (v.entry?.free ?? 0) >= 4).slice(0, 4)) {
          if (bot.inventory.emptySlotCount() >= 10 || !spare().length) break;
          await tryDo(() => withClaimedChest(ch, async (win) => { for (const i of spare()) { if (bot.inventory.emptySlotCount() >= 12) break; try { await withTimeout(win.deposit(i.type, null, i.count), 4000, 'rubble'); } catch (_) { break; } } return true; }));
        }
        for (const i of spare()) { if (bot.inventory.emptySlotCount() >= 6) break; await body.toss(i); } // no chest with space
        T.record('farmer.grabFood.room', bot.inventory.emptySlotCount() >= 4, 0, `free ${e0}->${bot.inventory.emptySlotCount()}`);
        log(`[kit] made room: ${e0} -> ${bot.inventory.emptySlotCount()} free slots`);
      }
    } catch (_) { body.check?.(); }
    await tryDo(() => takeGear());
    // The runner's food trip also takes a bow and arrows: the chests hold 7 bows and 185 arrows from salvaged death chests,
    // and a blaze shot from the alcove never has to come into sword reach.
    try {
      if (role !== 'farmer' && (!has('bow') || has('arrow') < 32) && (catalogHas(c, /^bow$/) || catalogHas(c, /^arrow$/))) {
        const b0 = has('bow'), a0 = has('arrow');
        await tryDo(() => fetchFromStorage(c, [[/^bow$/, 1], [/^arrow$/, 64]]));
        T.record('farmer.grabFood.bow', has('bow') > 0 && has('arrow') >= 16, 0, `bow ${b0}->${has('bow')} arrows ${a0}->${has('arrow')}`);
      }
    } catch (_) {} // never costs the bread
    // The runner's kit: what earlier lives left in the chests (11 diamonds, 43 logs, 13 flint, 22 tables on 25 Dec) is what
    // each life spent its first 15 minutes on, and a life with no wood climbed 140 blocks for a table (life #689).
    try {
      if (role !== 'farmer') {
        const golden = has('golden_boots') || body.armor().some((a) => /^golden_/.test(a)), kit = [[/_log$/, 8], [/^crafting_table$/, 1], [/^flint$/, 1], ...(has('diamond_pickaxe') ? [] : [[/^(iron|diamond)_pickaxe$/, 1]]), ...(sk.pickUses() < 1000 ? [[/^stone_pickaxe$/, 6]] : []) /* the shelf's diamond pickaxe had 59 uses left (life #747) */, [/^(cobblestone|cobbled_deepslate)$/, 128] /* mining it took 4 minutes */, ...(golden ? [] : [[/^(gold_ingot|raw_gold)$/, 4]]), [/^diamond$/, (has('diamond_pickaxe') ? 0 : 3) + (has('diamond_sword') ? 0 : 2)], [/^(iron_ingot|raw_iron)$/, 16], [/^(bucket|water_bucket)$/, 1]];
        const got = [];
        for (const w of kit) { const h0 = countMatch(w[0]); if (h0 >= w[1] || !catalogHas(c, w[0])) continue; await tryDo(() => fetchFromStorage(c, [w])); if (countMatch(w[0]) > h0) got.push(`${countMatch(w[0]) - h0} ${w[0].source.replace(/[\^$()\\]/g, '')}`); }
        if (got.length) log(`[kit] runner took ${got.join(', ')}`);
        T.record('farmer.runnerKit', got.length > 0, 0, got.join(', '));
      }
    } catch (_) {}
    // ...and torches (with coal and sticks to make more): the blaze spawner is lit dark while the alcove goes up.
    try {
      if (role !== 'farmer' && has('torch') < 24 && (catalogHas(c, /^torch$/) || catalogHas(c, /^(coal|charcoal)$/))) {
        const t0 = has('torch');
        await tryDo(() => fetchFromStorage(c, [[/^torch$/, 32], [/^(coal|charcoal)$/, 6], [/^stick$/, 6]]));
        T.record('farmer.grabFood.torch', has('torch') > t0, 0, `torch ${t0}->${has('torch')}`);
      }
    } catch (_) {}
    return took ? `took ${took} bread from farm chest (${body.foodCount()} carried, want ${want})` : `collected ${body.foodCount()} food at spawn`;
  }

  let lastTorchAt = 0;
  const torchTimer = setInterval(async () => {
    try {
      if (!bot.entity || body.dim !== 'overworld' || !has('torch') || bot.targetDigBlock || Date.now() - lastTorchAt < 4000) return;
      const c = estate.center();
      if (dist2D(body.pos, c) > 50 || !(body.underground?.() || body.pos.y < c.y - 4)) return;
      const f = body.pos.floored();
      if ((body.at(f)?.light ?? 15) >= 8) return;
      if (body.blocks(['torch', 'wall_torch'], 6, 1).length) return;
      const cell = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => f.offset(dx, 0, dz))
        .find((q) => body.isAir(q) && body.solid(q.offset(0, -1, 0)) && !body.isWater(q) && !body.isProtected(q));
      if (!cell) return;
      lastTorchAt = Date.now();
      const held = bot.heldItem?.name;
      await body.placeAt(cell, 'torch');
      if (held && held !== 'torch') { const it = body.find(held); if (it) await body.equip(it); }
      T.record('farmer.torchAsGo', body.at(cell)?.name === 'torch', 0, '');
    } catch (_) { T.record('farmer.torchAsGo', false, 0, 'place failed'); }
  }, 2500);
  if (typeof bot.once === 'function') bot.once('end', () => clearInterval(torchTimer));
  tendEstate = T.track('farmer.tendEstate', tendEstate);
  grabFood = T.track('farmer.grabFood', grabFood); supplyRun = T.track('farmer.supplyRun', supplyRun); bankRods = T.track('farmer.bankRods', bankRods);
  takeKit = T.track('farmer.takeKit', takeKit);
  reclaimStrayWater = T.track('farmer.reclaimStrayWater', reclaimStrayWater);
  chainWaterTo = T.track('farmer.chainWaterTo', chainWaterTo);
  spreadWaterGrid = T.track('farmer.spreadWaterGrid', spreadWaterGrid);
  /* Where plots go: 1019 on 27 Dec, 488 two days later, with every harvested plot replanted. */
  if (typeof bot.on === 'function') bot.on('blockUpdate', (was, now) => {
    if (!was || !now || was.name !== 'farmland' || now.name === 'farmland' || body.dim !== 'overworld') return; const p = now.position, c = estate.center(); if (dist2D(p, c) > 90 || p.distanceTo(body.pos) > 24) return;
    const who = Object.values(bot.entities).filter((e) => e.position && !/^(item|experience_orb|arrow)$/.test(e.name || '') && Math.hypot(e.position.x - p.x - 0.5, e.position.z - p.z - 0.5) < 1.3 && e.position.y > p.y && e.position.y < p.y + 2.5).map((e) => e === bot.entity ? 'self' : e.username ? 'another player or bot' : e.name)[0] || 'nobody on it';
    const up = body.at(p.offset(0, 1, 0))?.name; T.record('farmer.plotLost', false, 0, `${now.name}, ${who}, over it ${up}`); if (who === 'self') T.record('farmer.trample', false, 0, `${body.phase || '?'}`.slice(0, 40)); log(`[farmer] plot lost at ${p}: ${now.name}, ${who}, over it ${up}`);
  });
  return { moveOut, wantsGear, wantsArrows, breadBank, runnerBreadTarget, storeHaul, fetchFromStorage, surplus, jobCooling, catalogEntry, waterPad, dirtRing, ringGaps, fillWaterRings, salvageChests, salvageNear, tendEstate, grabFood, supplyRun, wantsSupply, kitsReady, takeGear, bankRods, dragonKit, takeKit, kitAvailable, livePlotCount, hasSpawnFood, scanPerimeter, findDarkSpots, pickBottleneck, ensureWaterWell, spamPlantSaplings, lightBlocked, reclaimStrayWater, chainWaterTo, containBasin, irrigateNextHole, spreadWaterGrid, coverWaterWithWalkable, isWaterlogged, isHydratingWater, findEstateWaters, findDryWaterTargets, hydratesActive, reclaimable };
};
