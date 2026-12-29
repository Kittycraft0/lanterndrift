// What the bot can do in Minecraft. Every function works from any starting state: "obtain" works out what is
// missing (tools, fuel, ingredients, a furnace) and gets it, so the model can simply ask for the thing it wants.
const { strongholdFrom } = require('./stronghold');
const { goals, Vec3, sleep, withTimeout, FILLER, SIDES } = require('./body');
const T = require('../../agent/telemetry');

const O = (n) => [`${n}_ore`, `deepslate_${n}_ore`];
// item -> where it is mined: blocks, pickaxe tier needed (0 wood, 1 stone, 2 iron, 3 diamond; -1 none), best height
const MINE = {
  cobblestone: { from: ['stone', 'cobblestone'], pick: 0 }, cobbled_deepslate: { from: ['deepslate', 'cobbled_deepslate'], pick: 0, y: -20 },
  coal: { from: O('coal'), pick: 0, y: 48 }, raw_iron: { from: O('iron'), pick: 1, y: 16 }, raw_copper: { from: O('copper'), pick: 1, y: 48 },
  raw_gold: { from: O('gold'), pick: 2, y: -16 }, diamond: { from: O('diamond'), pick: 2, y: -57 }, redstone: { from: O('redstone'), pick: 2, y: -57 },
  lapis_lazuli: { from: O('lapis'), pick: 1, y: 0 }, emerald: { from: O('emerald'), pick: 2, y: 90 },
  dirt: { from: ['dirt', 'grass_block'], pick: -1 }, sand: { from: ['sand'], pick: -1 }, gravel: { from: ['gravel'], pick: -1 }, flint: { from: ['gravel'], pick: -1 },
  clay_ball: { from: ['clay'], pick: -1 }, wheat_seeds: { from: ['short_grass', 'tall_grass', 'grass', 'fern'], pick: -1 }, sugar_cane: { from: ['sugar_cane'], pick: -1 }, soul_sand: { from: ['soul_sand'], pick: -1 }, netherrack: { from: ['netherrack'], pick: 0 },
  gold_nugget: { from: ['nether_gold_ore'], pick: 0 }, quartz: { from: ['nether_quartz_ore'], pick: 0 }, glowstone_dust: { from: ['glowstone'], pick: -1 },
};
const SMELT = { iron_ingot: 'raw_iron', gold_ingot: 'raw_gold', copper_ingot: 'raw_copper', glass: 'sand', charcoal: 'log', stone: 'cobblestone', cooked_beef: 'beef', cooked_porkchop: 'porkchop', cooked_mutton: 'mutton', cooked_chicken: 'chicken', cooked_rabbit: 'rabbit' };
const MOB = { string: 'spider', ender_pearl: 'enderman', blaze_rod: 'blaze', leather: 'cow', feather: 'chicken', bone: 'skeleton', gunpowder: 'creeper', wool: 'sheep', white_wool: 'sheep', beef: 'cow', porkchop: 'pig', mutton: 'sheep', chicken: 'chicken', rabbit: 'rabbit' };
const PREY = /^(cow|pig|sheep|chicken|rabbit|mooshroom)$/;
const PICKS = ['wooden_pickaxe', 'stone_pickaxe', 'iron_pickaxe', 'diamond_pickaxe', 'netherite_pickaxe'];
const pickTier = (n) => ({ golden: 0, copper: 1 }[n.split('_')[0]] ?? PICKS.indexOf(n));

module.exports = (body, log, mem, save, opts = {}) => {
  const { swarm = null, botName = body.bot?.username || 'QwenVoyager', botIndex = 0, botCount = 1, role = 'runner' } = opts;
  const bot = body.bot, R = bot.registry;
  const P = () => (body.dim === 'the_nether' ? body.pos.offset(0, 0.2, 0).floored() : body.pos.floored()); // soul sand is 14/16 high: its feet are in the block it stands on, and every corridor over it ended there
  const has = (n) => body.count(n);
  const idOf = (n) => { const i = R.itemsByName[n]; if (!i) throw new Error(`there is no item called "${n}"`); return i.id; };
  const tryDo = async (f) => { try { return await f(); } catch (e) { body.check(); return null; } };
  const mark = (k, p) => { mem.places ||= {}; mem.places[k] = { x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z), dim: body.dim }; save(); };
  const placed = [];
  const trace = (s) => log(`  · ${s}`);

  // ---------- getting about ----------
  const HEADINGS = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]];
  let heading = botCount > 1 ? ((botIndex * 3) % 8) : Math.floor(Math.random() * 8);
  async function explore({ hops = 4, step = 36, until = () => null, dir } = {}) {
    if (dir) { const i = { east: 0, south: 1, west: 2, north: 3, southeast: 4, southwest: 5, northwest: 6, northeast: 7 }[dir]; if (i !== undefined) heading = i; }
    let fails = 0;
    for (let i = 0; i < hops; i++) {
      body.check();
      const hit = until(); if (hit) return hit;
      const p = P();
      if (body.dim === 'overworld' && body.roof() === null) { // turn away from open water
        for (let k = 0; k < 8; k++) { const [a, c] = HEADINGS[heading]; const wet = [12, 24, step].filter((d) => /water|kelp|seagrass/.test(body.topAt(p.x + a * d, p.z + c * d) || '')).length; if (wet < 2) break; heading = (heading + 1) % 8; }
      }
      if (!dir && i === 0 && mem.visited) { // head for ground not yet walked: searching old ground finds nothing new
        const fresh = (k) => { const [a, c] = HEADINGS[k]; if (body.roof() === null && /water|kelp|seagrass/.test(body.topAt(p.x + a * 24, p.z + c * 24) || '')) return -1; let n = 0; for (const dd of [16, 32, 48, 64, 96]) if (!mem.visited[`${body.dim}:${Math.floor((p.x + a * dd) / 16)},${Math.floor((p.z + c * dd) / 16)}`]) n++; return n; };
        let best = heading; for (let k = 0; k < 8; k++) if (fresh(k) > fresh(best)) best = k;
        if (best !== heading) { heading = best; log(`  explore: heading ${['east', 'south', 'west', 'north', 'southeast', 'southwest', 'northwest', 'northeast'][heading]}, toward unvisited ground`); }
      }
      // Basalt deltas (basalt, blackstone, magma) breed magma cubes: five killed it in two seconds. Turn away from them.
      if (body.dim === 'the_nether') {
        const d = body.blocks(['basalt', 'polished_basalt', 'blackstone', 'magma_block'], 32, 200);
        if (d.length > 40) {
          const cx = d.reduce((a, q) => a + q.x, 0) / d.length - p.x, cz = d.reduce((a, q) => a + q.z, 0) / d.length - p.z;
          let best = heading, bestDot = Infinity;
          for (let k = 0; k < 8; k++) { const [a, c] = HEADINGS[k]; const dot = a * cx + c * cz; if (dot < bestDot) { bestDot = dot; best = k; } }
          if (best !== heading) { heading = best; log(`  explore: basalt deltas this way (${d.length} blocks); heading ${['east', 'south', 'west', 'north', 'southeast', 'southwest', 'northwest', 'northeast'][heading]}`); }
        }
      }
      const [dx, dz] = HEADINGS[heading];
      try {
        const before = body.pos.clone();
        // On the surface, aim for the ground there, so the path does not wander down a cave.
        const tx = p.x + dx * step, tz = p.z + dz * step, ty = body.dim === 'overworld' && body.roof() === null ? body.topY(tx, tz) : null;
        await body.goto(ty === null ? new goals.GoalNearXZ(tx, tz, 6) : new goals.GoalNear(tx, ty + 1, tz, 7), 50000);
        if (body.pos.distanceTo(before) < 8) throw new Error('did not move');
      } catch (e) { body.check(); heading = (heading + 1 + Math.floor(Math.random() * 3)) % 8; if (++fails >= 5 || (body.noPathCount || 0) >= 4) break; }
    }
    return until();
  }
  // Overland walking: straight at the target, sprinting, steering around water, lava and drops. The pathfinder
  // likes caves and ravines on long trips; this stays on top. Short pathfinder hops only when blocked.
  const bridgeBlocks = () => body.items().filter((i) => /^(dirt|cobblestone|cobbled_deepslate|netherrack|andesite|diorite|granite|tuff|stone|coarse_dirt|end_stone|sandstone)$/.test(i.name));
  async function dirtForBridge(n = 24) { // hand-dig soft ground nearby
    const t0 = Date.now();
    for (const p of body.blocks(['dirt', 'grass_block', 'coarse_dirt'], 6, 60)) {
      if (bridgeBlocks().reduce((a, i) => a + i.count, 0) >= n || Date.now() - t0 > 40000) break;
      if (p.y >= Math.floor(body.pos.y) || p.equals(body.pos.floored().offset(0, -1, 0)) || body.wetNear(p) || body.placedByUs?.(p)) continue;
      await tryDo(() => (body.harvestDig ? body.harvestDig(body.at(p), { allowBreach: false }) : body.dig(body.at(p))));
    }
    await body.collect(6, 3000);
  }
  async function bridgeStep(yaw) { // put a block on the water ahead and step onto it
    let dx = Math.round(-Math.sin(yaw)), dz = Math.round(-Math.cos(yaw)); if (dx && dz) { if (Math.abs(Math.sin(yaw)) > Math.abs(Math.cos(yaw))) dz = 0; else dx = 0; }
    const f = body.pos.floored(), ahead = f.offset(dx, -1, dz);
    if (!body.isWater(ahead) && body.at(ahead)?.name !== 'air') return false;
    if (body.solid(f.offset(dx, 0, dz)) || body.solid(f.offset(dx, 1, dz))) return false;
    if (!bridgeBlocks().length) { await dirtForBridge(); if (!bridgeBlocks().length) return false; }
    const ref = body.at(f.offset(0, -1, 0)); if (ref?.boundingBox !== 'block') return false;
    try {
      await body.equip(bridgeBlocks()[0]); bot.setControlState('sneak', true);
      await bot.lookAt(f.offset(0.5 + dx * 0.5, -0.1, 0.5 + dz * 0.5), true);
      await withTimeout(bot.placeBlock(ref, new Vec3(dx, 0, dz)), 2500, 'bridging');
    } catch (e) { body.check(); }
    if (!body.solid(ahead)) { bot.clearControlStates(); return false; }
    await bot.look(Math.atan2(-dx, -dz), 0, true); bot.setControlState('forward', true);
    for (let i = 0; i < 16 && !body.pos.floored().equals(f.offset(dx, 0, dz)); i++) await sleep(60);
    bot.clearControlStates();
    return true;
  }
  // A dry route over the loaded surface: a grid search (2-block cells) that treats water and lava as walls and steps
  // of more than 2 blocks per cell as cliffs. It returns waypoints toward (x, z), or toward the reachable cell closest
  // to it when the goal is outside the loaded area; null when there is no dry way at all.
  async function landRoute(x, z, R = 112) {
    const S = 2, ox = Math.floor(body.pos.x), oz = Math.floor(body.pos.z), top = Math.min(200, Math.floor(body.pos.y) + 30), N = Math.floor(R / S);
    const hs = new Map();
    const surf = (i, j) => {
      const k = i * 4096 + j; if (hs.has(k)) return hs.get(k);
      let h = null;
      for (let y = top; y > top - 70; y--) {
        const b = bot.blockAt(new Vec3(ox + i * S, y, oz + j * S)); if (!b) break;
        if (/water|lava|seagrass|kelp|bubble/.test(b.name)) { h = false; break; }
        if (b.boundingBox === 'block' && !/leaves/.test(b.name)) { h = y; break; }
      }
      hs.set(k, h); return h;
    };
    const gi = Math.round((x - ox) / S), gj = Math.round((z - oz) / S);
    const key = (i, j) => (i + N) * (2 * N + 1) + (j + N), prev = new Map([[key(0, 0), null]]), q = [[0, 0]];
    let best = [0, 0], bd = Math.hypot(gi, gj);
    const t0 = Date.now();
    for (let h = 0; h < q.length && h < 9000; h++) {
      if (h && h % 150 === 0) { await new Promise((r) => setImmediate(r)); body.check(); }
      const [i, j] = q[h], hy = surf(i, j) || Math.floor(body.pos.y) - 1;
      const d = Math.hypot(gi - i, gj - j); if (d < bd) { bd = d; best = [i, j]; } if (d < 2) break;
      for (const [a, c] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const ni = i + a, nj = j + c; if (Math.abs(ni) > N || Math.abs(nj) > N || prev.has(key(ni, nj))) continue;
        const ny = surf(ni, nj); if (!ny || ny - hy > 1 || hy - ny > 2) continue;
        if (a && c && (!surf(i + a, j) || !surf(i, j + c))) continue; // no cutting corners past water
        prev.set(key(ni, nj), [i, j]); q.push([ni, nj]);
      }
    }
    if (best[0] === 0 && best[1] === 0) return null;
    const path = []; for (let c = best; c; c = prev.get(key(c[0], c[1]))) path.push({ x: ox + c[0] * S + 0.5, z: oz + c[1] * S + 0.5 });
    path.reverse();
    log(`  land route: searched ${Math.min(q.length, 9000)} cells in ${Date.now() - t0} ms`);
    const out = []; for (let k = 2; k < path.length; k += 2) out.push(path[k]); out.push(path[path.length - 1]);
    return { pts: out, len: path.length * S * 1.1, gap: bd * S };
  }
  // Out on its own bridge, high over the ground: back along it to where it began, a cell at a time by what can be walked on.
  const natural = (q) => [1, 2, 3, 4].every((k) => body.solid(q.offset(0, -k, 0)));
  async function offBridge() {
    const s = body.cell(); if (body.dim !== 'overworld' || !bot.entity.onGround || !body.solid(s.offset(0, -1, 0)) || [2, 3, 4, 5, 6, 7].some((k) => body.solid(s.offset(0, -k, 0)) || body.isWater(s.offset(0, -k, 0)))) return false;
    const t0 = Date.now(), key = (q) => `${q.x},${q.y},${q.z}`, prev = new Map([[key(s), null]]), q = [s]; let hit = null;
    for (let h = 0; h < q.length && h < 3000 && !hit; h++) {
      const c = q[h]; if (h && natural(c)) { hit = c; break; }
      for (const [dx, dz] of SIDES) for (const dy of [0, 1, -1]) { const n = c.offset(dx, dy, dz); if (prev.has(key(n)) || !body.solid(n.offset(0, -1, 0)) || !open2(n) || (dy > 0 && body.solid(c.offset(0, 2, 0))) || (dy < 0 && body.solid(n.offset(0, 2, 0)))) continue; prev.set(key(n), c); q.push(n); break; }
    }
    if (!hit) { T.record('skill.offBridge', false, Date.now() - t0, `no ground among ${q.length}`); return false; }
    const way = []; for (let c = hit; c; c = prev.get(key(c))) way.unshift(c);
    log(`  on a bridge at ${s}: back along it to the ground at ${hit}, ${way.length} blocks`);
    for (let i = Math.min(12, way.length - 1); ; i = Math.min(i + 12, way.length - 1)) { const w = way[i]; await tryDo(() => body.goto(new goals.GoalNear(w.x, w.y, w.z, 1), 15000)); if (body.pos.distanceTo(w) > 6 || i === way.length - 1) break; }
    const ok = body.pos.distanceTo(hit) < 4; T.record('skill.offBridge', ok, Date.now() - t0, `${way.length} blocks`); return ok;
  }
  // Over open water on a floor laid at walking pace: a block at a time it made about one a second, slid off and went on
  // along the sea bed, into a hole at (-11, 57, 909) (life #756).
  async function waterRun(x, z) {
    const f = body.cell(); if (!bot.entity.onGround || !body.solid(f.offset(0, -1, 0)) || body.isWater(f)) return false;
    const rx = x - body.pos.x, rz = z - body.pos.z, ax = [Math.sign(rx) || 1, 0, Math.abs(rx)], az = [0, Math.sign(rz) || 1, Math.abs(rz)];
    for (const [dx, dz, far] of ax[2] > az[2] ? [ax, az] : [az, ax]) {
      const run = []; let fill = body.items().filter((i) => FILLER.includes(i.name)).reduce((a, i) => a + i.count, 0) - 4, wet = 0, land = 0;
      for (let k = 1; k <= Math.min(40, Math.ceil(far)) && land < 3; k++) {
        const q = f.offset(dx * k, 0, dz * k), u = q.offset(0, -1, 0);
        if (!open2(q) || body.isLava(u) || body.isLava(u.offset(0, -1, 0))) break;
        if (body.solid(u)) land = wet ? land + 1 : 0; else { if (!body.isWater(u) && !(/^(air|cave_air)$/.test(body.at(u)?.name || '') && (body.isWater(u.offset(0, -1, 0)) || body.isWater(u.offset(0, -2, 0))))) break; /* water only: over air it laid a bridge off a mountain, 40 above the grave it was going to (life #756) */ if (--fill < 0) break; wet++; land = 0; }
        run.push(q);
      }
      if (run.length < 3 || !wet) continue;
      const t0 = Date.now(), went = await dash(run); T.record('skill.waterRun', went >= 3, Date.now() - t0, `${went} of ${run.length}`);
      if (went > 0) return true;
    }
    return false;
  }
  /* A long walk starts under the open sky: the dry way is planned over the surface, and under an overhang at y 68 every step of
     it was a wall. Eight minutes went by within 15 blocks of one spot, all of its gear in the pack (life #762). */
  async function skyFirst(x, z) {
    if (body.dim !== 'overworld' || body.roof() === null || Math.hypot(x - body.pos.x, z - body.pos.z) < 60 || (!body.best('pickaxe') && body.roof() - body.pos.y > 14)) return false; /* a thin roof goes by hand */
    if (skyFirst.p && Date.now() - skyFirst.at < 120000 && body.pos.distanceTo(skyFirst.p) < 12) return false;
    const t0 = skyFirst.at = Date.now(), y0 = body.pos.y; skyFirst.p = body.pos.clone(); log(`  overland walk: a roof at y ${body.roof()} over ${body.pos.floored()}: up into the open first`);
    try { await surface(); } catch (e) { body.check(); log(`  overland walk: not up: ${e.message}`); }
    const ok = body.roof() === null; T.record('skill.skyFirst', ok, Date.now() - t0, `${Math.round(body.pos.y - y0)} up`); return ok;
  }
  /* At the bottom of a hole (its own for the night, grown into a flooded cave) the sky is open, so the walk took it for open country and
     "bridged" the water down there for minutes. Out over the rim first. */
  const rims = () => { const f = body.pos.floored(), r = []; for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) { const y = dx || dz ? body.topY(f.x + dx, f.z + dz) : null; if (y !== null && y >= f.y + 1 && y <= f.y + 12 && !body.isWater(new Vec3(f.x + dx, y + 1, f.z + dz))) r.push(new Vec3(f.x + dx, y + 1, f.z + dz)); } return r; };
  const sunk = () => { const f = body.pos.floored(), up = (dx, dz) => { const y = body.topY(f.x + dx, f.z + dz); return y !== null && y >= f.y + 1; }; return body.dim === 'overworld' && body.roof() === null && [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([x, z]) => up(x, z) || up(2 * x, 2 * z)).length >= 3 && rims().length >= 16; };
  async function outOfPit(x, z) {
    if (!sunk() || (outOfPit.p && Date.now() - outOfPit.at < 20000 && body.pos.distanceTo(outOfPit.p) < 6)) return false;
    const t0 = outOfPit.at = Date.now(), y0 = body.pos.y; outOfPit.p = body.pos.clone(); bot.clearControlStates();
    const cost = (q) => q.distanceTo(body.pos) + Math.hypot(x - q.x, z - q.z), top = rims().sort((a, b) => cost(a) - cost(b)), /* the side of the goal: over the near rim it walked straight back in */ high = top[0].y; log(`  overland walk: in a pit at ${body.pos.floored()}, rim at y ${high}: out of it first`);
    for (const q of [top[0], top.find((p) => p.distanceTo(top[0]) > 3)].filter(Boolean)) { if (!sunk()) break; try { await body.goto(new goals.GoalNear(q.x, q.y, q.z, 1), 20000); } catch (e) { body.check(); } }
    if (sunk() && body.best('pickaxe')) await tryDo(() => toY(high));
    const ok = !sunk(); if (ok) outOfPit.p = null; T.record('skill.outOfPit', ok, Date.now() - t0, `${Math.round(body.pos.y - y0)} up of ${Math.round(high - y0)}`); return ok;
  }
  /* Afloat in open water there is nothing to bridge from: it hung in the middle of a lake for ten minutes. Swim on toward the
     goal, or to the bank nearest to that way, until there is ground under the feet. */
  const afloat = () => { const f = body.pos.floored(); return body.isWater(f) || (body.isWater(f.offset(0, -1, 0)) && !bot.entity.onGround && !body.solid(f.offset(0, -1, 0))); }; /* on the lake bed too, the water over its feet */
  /* The nearest open water on the goal's side: five by five of one level under the sky, no flooded pit in the bank. */
  function openWater(x, z) {
    const f = body.pos.floored(), top = new Map(), level = (qx, qz) => { const k = `${qx},${qz}`; if (top.has(k)) return top.get(k); let r = null; const t = body.topY(qx, qz); if (t !== null) { let y = t; while (y < t + 40 && body.isWater(new Vec3(qx, y + 1, qz))) y++; if (y > t + 1 && body.isAir(new Vec3(qx, y + 1, qz))) r = y; } top.set(k, r); return r; };
    let best = null; for (let dx = -14; dx <= 14; dx++) for (let dz = -14; dz <= 14; dz++) { const qx = f.x + dx, qz = f.z + dz, c = Math.hypot(dx, dz) + 1.5 * (Math.hypot(x - qx, z - qz) - Math.hypot(x - f.x, z - f.z)); if (best && c >= best.c) continue; const y = level(qx, qz); if (y === null || Math.abs(y - f.y) > 5) continue; let all = true; for (let a = -2; a <= 2 && all; a++) for (let b = -2; b <= 2 && all; b++) if (level(qx + a, qz + b) !== y) all = false; if (all) best = { x: qx, y, z: qz, c }; }
    return best;
  }
  let crossing = 0; // until then only banks well nearer to the goal count: the shore it came from is always the nearest
  async function swimOn(x, z, ms = 30000) {
    const t0 = Date.now(), a = body.pos.clone(), d0 = Math.hypot(x - a.x, z - a.z), over = Date.now() < crossing; let bank = null, bankAt = 0, top = d0, topAt = t0, turn = 0;
    const land = () => { let best = null; for (let k = 0; k < 24; k++) for (const r of [4, 8, 12, 18, 24, 32]) { const an = k * Math.PI / 12, qx = Math.floor(body.pos.x + Math.cos(an) * r), qz = Math.floor(body.pos.z + Math.sin(an) * r), y = body.topY(qx, qz); if (y === null || y < body.pos.y - 1.5 || y > body.pos.y + 1.2 || body.isWater(new Vec3(qx, y + 1, qz)) || (over && Math.hypot(x - qx, z - qz) > d0 - 4)) continue; const c = r + Math.hypot(x - qx, z - qz); if (!best || c < best.c) best = { x: qx + 0.5, z: qz + 0.5, c }; } return best; };
    try {
      while (Date.now() - t0 < ms && !body.ended) {
        body.swimmingUntil = Date.now() + 25000; await body.gate(); if (!afloat() && bot.entity.onGround) break;
        if (Date.now() - bankAt > 2500) { bank = land(); bankAt = Date.now(); }
        const g = bank || { x, z }, d = Math.hypot(g.x - body.pos.x, g.z - body.pos.z); if (d < top - 0.8) { top = d; topAt = Date.now(); } else if (d > top + 4) { top = d; topAt = Date.now(); }
        if (Date.now() - topAt > 4000) { turn = turn === 0 ? 0.9 : turn > 0 ? -0.9 : 0; topAt = Date.now(); bankAt = 0; if (Date.now() - t0 > 14000 && body.pos.distanceTo(a) < 3) break; }
        await bot.look(Math.atan2(-(g.x - body.pos.x), -(g.z - body.pos.z)) + turn, 0, true);
        bot.setControlState('forward', true); bot.setControlState('sprint', bot.food > 6); bot.setControlState('jump', true); await sleep(150);
      }
    } finally { bot.clearControlStates(); body.swimmingUntil = 0; }
    const went = body.pos.distanceTo(a), ok = went > 3; T.record('skill.swimOn', ok, Date.now() - t0, `${Math.round(went)} blocks`); log(`  overland walk: afloat at ${a.floored()}: swam ${Math.round(went)} blocks in ${Math.round((Date.now() - t0) / 1000)} s, ${afloat() ? 'still afloat' : 'on the ground'}`);
    return ok;
  }
  async function walkOverland(x, z, near = 6, ms = 240000) {
    await skyFirst(x, z);
    const t0 = Date.now(); let deadHops = 0, last = body.pos.clone(), lastT = Date.now(), hops = 0, bridged = 0, route = null, planned = 0, replans = 0;
    // Overland stays over the land: below sea level here is a ravine or a cave mouth. One walk south of spawn stepped down
    // a ravine from y 68 to 44, into 15 mobs and a cave waterfall that dropped it 16 blocks (life #211).
    const floorY = body.dim === 'overworld' ? Math.min(62, Math.floor(body.pos.y) - 6) : -999;
    const ok = (yaw, far = 2.5) => {
      // Half-block steps too, and a wider stance: walking (not sprinting) west by the spawn pit, the checks at 1 and 2 missed
      // its edge and it fell 18 blocks into the cave, dead in 4 s (life #251).
      for (const r of [0.6, 1, 1.5, 2, 2.5, 3, 3.5, 4]) if (r <= far) for (const side of [0, 0.35, -0.35]) { /* sprint covers 2.5 blocks while look() runs: a cobble lip at (-144, 78, 329) dropped it 20 blocks (life #753) */
        const q = body.pos.offset(-Math.sin(yaw) * r + Math.cos(yaw) * side, 0, -Math.cos(yaw) * r - Math.sin(yaw) * side).floored();
        let y = null; for (let d = 2; d >= -3; d--) { const c = q.offset(0, d, 0); if (body.solid(c) && !body.solid(c.offset(0, 1, 0)) && !body.solid(c.offset(0, 2, 0))) { y = d; break; } }
        if (y === null) return false; // a wall over a block high, or a drop of more than three
        const feet = q.offset(0, y + 1, 0);
        if (feet.y < floorY) return false;
        if (body.isWater(feet) || body.isWater(feet.offset(0, -1, 0)) || body.isLava(feet) || body.isLava(feet.offset(0, -1, 0))) return false;
      }
      return true;
    };
    try {
      let best = Math.hypot(x - body.pos.x, z - body.pos.z), bestT = Date.now();
      while (Math.hypot(x - body.pos.x, z - body.pos.z) > near && Date.now() - t0 < ms) {
        await body.gate();
        // No nearer in 45 s, whatever the reason: it stood 4 minutes at one spot 33 blocks from a tree (life #211), the
        // walk silent until its 4-minute limit. A dry way round may lead away for a while, so allow it time, not forever.
        { const d = Math.hypot(x - body.pos.x, z - body.pos.z); if (d < best - 3) { best = d; bestT = Date.now(); } else if (Date.now() - bestT > (route ? 75000 : 45000)) throw new Error(`no nearer in ${route ? 75 : 45} s at ${body.pos.floored()} (${Math.round(d)} away)`); }
        while (route && route.pts.length > 1 && Math.hypot(route.pts[0].x - body.pos.x, route.pts[0].z - body.pos.z) < 2.5) route.pts.shift();
        if (!T.culled('skill.outOfPit') && await outOfPit(x, z)) { route = null; planned = 0; last = body.pos.clone(); lastT = Date.now(); continue; }
        if (afloat() && !T.culled('skill.swimOn')) { if (await swimOn(x, z)) { route = null; planned = 0; last = body.pos.clone(); lastT = Date.now(); continue; } }
        const aim = route && route.pts.length ? route.pts[0] : { x, z };
        if (route && route.pts.length === 1 && Math.hypot(aim.x - body.pos.x, aim.z - body.pos.z) < 2.5) route = null; // end of the known dry way: plan again from here
        const want = Math.atan2(-(aim.x - body.pos.x), -(aim.z - body.pos.z));
        let yaw = null; for (const turn of [0, 0.35, -0.35, 0.7, -0.7, 1.1, -1.1]) if (ok(want + turn)) { yaw = want + turn; break; }
        if (yaw === null && !route && Date.now() - planned > 8000) { // water across the way: first look for a dry way round
          planned = Date.now(); bot.clearControlStates(); /* the last step's keys stay down while it plans: 1611 ms of that sprinted it off a 20-block lip (life #755) */
          const r = await landRoute(x, z), direct = Math.hypot(x - body.pos.x, z - body.pos.z);
          if (r && r.pts.length && r.gap < direct - 15 && r.len < 2.5 * Math.min(direct, 112)) { route = r; log(`  overland walk: water ahead; dry way round, ${Math.round(r.len)} blocks, ending ${Math.round(r.gap)} from the goal`); continue; }
          log(`  overland walk: water ahead and ${r ? 'the dry way round is ' + Math.round(r.len) + ' blocks, ending ' + Math.round(r.gap) + ' from the goal' : 'no dry way round'}; bridging`);
        }
        if (yaw === null && route && route.pts.length) {
          const d0 = Math.hypot(aim.x - body.pos.x, aim.z - body.pos.z);
          const gy = body.topY(aim.x, aim.z);
          bot.clearControlStates();
          try { await body.goto(gy !== null ? new goals.GoalNear(aim.x, gy + 1, aim.z, 2) : new goals.GoalNearXZ(aim.x, aim.z, 2), 8000); } catch (e) { body.check(); }
          const d1 = Math.hypot(aim.x - body.pos.x, aim.z - body.pos.z);
          if (d1 < d0 - 1.5 || d1 < 2.5) { last = body.pos.clone(); lastT = Date.now(); continue; }
        }
        if (yaw === null && route && (!walkOverland.rp || body.pos.distanceTo(walkOverland.rp) > 2) && ++replans <= 6) { walkOverland.rp = body.pos.clone(); log(`  overland walk: water across the dry way at ${body.pos.floored()} (next point ${Math.round(route.pts[0].x)},${Math.round(route.pts[0].z)}); planning again`); route = null; planned = 0; continue; } // the dry way ran into water: plan again from here
        if (yaw === null && duskIn() < 60000 && body.dim === 'overworld' && Math.hypot(x - body.pos.x, z - body.pos.z) > 40 && body.best('pickaxe') && Date.now() - (walkOverland.held || 0) > 120000) { // no bridge into the night
          bot.clearControlStates(); walkOverland.held = Date.now();
          if (await nightHold({ early: true })) { route = null; planned = 0; bestT = lastT = Date.now(); last = body.pos.clone(); continue; }
        }
        if (yaw === null) { // water across the way: bridge it rather than swim with the drowned
          if (!bot.entity.onGround) { bot.clearControlStates(); for (let k = 0; k < 20 && !bot.entity.onGround && !afloat(); k++) await sleep(40); if (afloat()) continue; } /* asked in mid-hop, both bridges said no */
          const f = body.pos.floored(), w = [1, 2, 3].some((r) => body.isWater(body.pos.offset(-Math.sin(want) * r, -1, -Math.cos(want) * r).floored()));
          if (!T.culled('skill.waterRun') && await waterRun(x, z)) { bridged++; last = body.pos.clone(); lastT = Date.now(); continue; }
          if (w && await bridgeStep(want)) { bridged++; last = body.pos.clone(); lastT = Date.now(); continue; }
          for (const turn of [1.6, -1.6]) if (ok(want + turn)) { yaw = want + turn; break; }
        }
        if (yaw === null || (Date.now() - lastT > 3000 && body.pos.distanceTo(last) < 1.5)) {
          bot.clearControlStates();
          if (++hops > 25) throw new Error('blocked overland');
          if (route) log(`  overland walk: stuck at ${body.pos.floored()} on the dry way; dropping it`);
          if (await skyFirst(x, z)) { route = null; planned = 0; bestT = Date.now(); last = body.pos.clone(); lastT = Date.now(); continue; }
          route = null;
          const s = Math.min(12, Math.hypot(x - body.pos.x, z - body.pos.z)) / Math.hypot(x - body.pos.x, z - body.pos.z);
          const wx = body.pos.x + (x - body.pos.x) * s, wz = body.pos.z + (z - body.pos.z) * s, gy = body.topY(wx, wz);
          const h0 = body.pos.clone();
          /* Out of blocks at a lake: the "ground" 12 ahead is the lake bed, and it dived for it, out of air, back into its own pit, for ten minutes. Across at the surface instead. */
          if (gy !== null && !afloat() && body.isWater(new Vec3(Math.floor(wx), gy + 1, Math.floor(wz))) && !T.culled('skill.wade')) {
            const t1 = Date.now(), d1 = Math.hypot(x - h0.x, z - h0.z); crossing = Date.now() + 90000; log(`  overland walk: nothing to bridge with at ${h0.floored()}; swimming across`);
            const q = openWater(x, z); if (q) { try { await body.goto(new goals.GoalNear(q.x, q.y, q.z, 1), 15000); } catch (e) { body.check(); } }
            if (!q) T.record('skill.wade.water', false, 0, 'no open water near');
            if (q && afloat() && Math.hypot(q.x - body.pos.x, q.z - body.pos.z) < 5) await swimOn(x, z, 60000); const near1 = d1 - Math.hypot(x - body.pos.x, z - body.pos.z); T.record('skill.wade', near1 > 4, Date.now() - t1, `${Math.round(near1)} nearer`); if (near1 > 4) { last = body.pos.clone(); lastT = Date.now(); continue; }
          }
          try { await body.goto(gy !== null ? new goals.GoalNear(wx, gy + 1, wz, 3) : new goals.GoalNearXZ(wx, wz, 3), 20000); } catch (e) { body.check(); }
          // Hops that go nowhere: it stood 4 minutes on one hill (silent hops until the walk timed out). Three in a row
          // ends the walk, so the caller can try something else.
          if (body.pos.distanceTo(h0) < 3) { if (++deadHops >= 3) throw new Error(`blocked overland at ${body.pos.floored()}`); } else deadHops = 0;
          last = body.pos.clone(); lastT = Date.now(); continue;
        }
        if (!ok(yaw, 4) || !ok(bot.entity.yaw, 4)) bot.clearControlStates(); /* a lip or a wall within 4, ahead or the way it still faces: stop before turning; on open ground it keeps its pace */
        await bot.look(yaw, 0, true);
        if (!ok(yaw)) { bot.clearControlStates(); continue; } /* look() holds the last keys: recheck the lip before stepping */
        // Sprinting only with 4 blocks of good ground ahead: a sprint during look() carried it off a cobble lip, 20 blocks
        // down into water (life #753). On a slope it walks, with the shorter look ahead: hills fall more than 3 in 4 blocks.
        const sg = body.spawnGround?.(), bySpawn = sg && body.dim === 'overworld' && Math.hypot(sg.x - body.pos.x, sg.z - body.pos.z) < 45;
        bot.setControlState('forward', true); bot.setControlState('sprint', bot.food > 6 && !bySpawn && ok(yaw, 4)); bot.setControlState('jump', bot.entity.isCollidedHorizontally && ok(yaw, 1.5)); /* jump at a lip carried life #755 over the edge */
        await sleep(150);
        if (body.pos.distanceTo(last) > 2) { last = body.pos.clone(); lastT = Date.now(); }
      }
    } finally { bot.clearControlStates(); if (bridged) log(`  overland walk: bridged ${bridged} blocks of water`); }
    if (Math.hypot(x - body.pos.x, z - body.pos.z) > near) throw new Error(`still ${Math.round(Math.hypot(x - body.pos.x, z - body.pos.z))} blocks away`);
  }
  async function goTo(x, y, z) {
    // The model walked 12 minutes across the overworld to the blaze spawner's Nether coordinates (life #701).
    for (const [k, p] of Object.entries(mem.places || {})) if (p?.dim && p.dim !== body.dim && Math.hypot(p.x - x, p.z - z) < 24 && !Object.values(mem.places).some((o) => o?.dim === body.dim && Math.hypot(o.x - x, o.z - z) < 24)) { T.record('skill.goTo.wrongDim', false, 0, k); throw new Error(`${k} at ${p.x},${p.y},${p.z} is in ${p.dim}, not here: use_portal first`); }
    if (!bot.inventory.emptySlotCount()) await tryDo(() => freeSlots(4));
    /* a long way: legs of 200 with the nights spent under a lid, as on the way to the stronghold; home from the dragon it met every skeleton of the night (life #762) */
    if (body.dim === 'overworld' && (y === undefined || y > 55)) for (let k = 0, still = 0; k < 14 && still < 2; k++) {
      const d = Math.hypot(x - body.pos.x, z - body.pos.z); if (d < 220) break;
      await skyFirst(x, z); if (body.best('pickaxe')) await nightHold(); const g = 200 / d;
      await tryDo(() => walkOverland(body.pos.x + (x - body.pos.x) * g, body.pos.z + (z - body.pos.z) * g, 12, 240000)); body.check();
      const now = Math.hypot(x - body.pos.x, z - body.pos.z); still = now > d - 25 ? still + 1 : 0; log(`  long walk: ${Math.round(d)} -> ${Math.round(now)} blocks to go`); T.record('skill.goTo.leg', !still, 0, '');
    }
    if (y === undefined || y > 55) await skyFirst(x, z);
    if (body.dim === 'overworld' && body.roof() === null && Math.hypot(x - body.pos.x, z - body.pos.z) > 20 && (y === undefined || y > 40)) {
      try { await walkOverland(x, z, 8); } catch (e) { body.check(); log(`  overland walk: ${e.message}`); }
    }
    let stalls = 0;
    for (let i = 0; i < 12; i++) {
      const dx = x - body.pos.x, dz = z - body.pos.z, d = Math.hypot(dx, dz);
      if (d < 50) { await body.near({ x, y, z }, 2, 120000); return `at ${P()}`; }
      const s = 40 / d, wx = body.pos.x + dx * s, wz = body.pos.z + dz * s;
      // Overland trips stay overland: aim at the ground height of the waypoint, or the pathfinder takes the caves.
      const gy = body.dim === 'overworld' && body.roof() === null ? body.topY(wx, wz) : null;
      // Under a roof with the target's height known, aim at that height too: an XZ-only goal let it dig 37 blocks straight
      // down by hand, 4 minutes, walking to a farm at y 70 from y 62 (life #239).
      const ty = gy !== null ? gy + 1 : (y !== undefined && body.dim === 'overworld' ? Math.round(body.pos.y + Math.max(-8, Math.min(8, y - body.pos.y))) : null);
      const before = body.pos.clone();
      try { await body.goto(ty !== null ? new goals.GoalNear(wx, ty, wz, 6) : new goals.GoalNearXZ(wx, wz, 6), 60000); }
      catch (e) { body.check(); if ((body.noPathCount || 0) >= 4 || (body.pos.distanceTo(before) < 2 && ++stalls >= 2)) break; if (body.dim === 'the_nether' && body.best('pickaxe')) { if (y !== undefined && Math.abs(P().y - y) > 3) await tryDo(() => toY(y)); await tryDo(() => tunnelTo(x, z, 6)); } else { await explore({ hops: 1, step: 20 }); } }
    }
    throw new Error(`still ${Math.round(Math.hypot(x - body.pos.x, z - body.pos.z))} blocks away, at ${P()}`);
  }
  // One-block-at-a-time staircase or tunnel (dy -1, 0 or +1 per step). Turns away from lava, water and drops.
  let dirI = 0;
  // A straight level run at walking pace, the floor laid up to four blocks ahead of the feet as it goes. Block by block and
  // crouched it made about one block a second. It crouches only where the next floor is not there yet.
  const open2 = (q) => [q, q.offset(0, 1, 0)].every((w) => { const m = body.at(w)?.name || ''; return m && !body.solid(w) && !body.isLava(w) && !body.isWater(w) && !/portal|fire|rose|cobweb|powder_snow/.test(m); });
  const floorOk = (q) => { const f = q.offset(0, -1, 0); return body.solid(f) ? !/magma|campfire|cactus|chest|soul_sand|slab|stairs|fence|wall|farmland|path$/.test(body.at(f).name) : /^(air|cave_air|void_air)$/.test(body.at(f)?.name || ''); };
  // Rock the pickaxe in the pack breaks in under 0.8 s, with nothing wet, hot, falling or guarded about it: dug in passing.
  const quick = (w) => {
    const b = body.at(w), pick = body.best('pickaxe'); if (!b || !pick || !body.solid(w) || body.isProtected(w)) return false;
    if (/bedrock|spawner|portal|chest|nether_brick|obsidian|debris|gravel|sand$|concrete_powder|magma|_door|_bed$|glass|torch/.test(b.name) || body.lavaNear(w) || body.wetNear(w) || /^(gravel|sand|red_sand)$/.test(body.at(w.offset(0, 1, 0))?.name || '')) return false;
    const t = b.digTime(pick.type, false, false, false, [], {}); return Number.isFinite(t) && t <= 800;
  };
  const passable = (q) => open2(q) || [q, q.offset(0, 1, 0)].every((w) => quick(w) || /^(air|cave_air|void_air)$/.test(body.at(w)?.name || ''));
  // Standing on the rim of a block with nothing under its own cell: every step from there was refused, 40 times over (life
  // #749). Back onto the block that holds it, crouched, before anything else.
  async function footing() {
    const c = body.cell(); if (!bot.entity.onGround || body.solid(c.offset(0, -1, 0)) || body.solid(c) || body.isWater(c)) return true;
    const off = (q) => Math.max(Math.abs(q.x + 0.5 - body.pos.x), Math.abs(q.z + 0.5 - body.pos.z)), t0 = Date.now();
    const q = [-1, 0, 1].flatMap((x) => [-1, 0, 1].map((z) => c.offset(x, 0, z))).filter((w) => body.solid(w.offset(0, -1, 0)) && !body.solid(w) && !body.solid(w.offset(0, 1, 0)) && !body.isLava(w) && off(w) < 0.82).sort((a, b) => off(a) - off(b))[0];
    bot.setControlState('sneak', true); /* first, and kept: let go on the rim it slid off */ if (!q) return false; bot.pathfinder.setGoal(null); for (const k of ['forward', 'back', 'left', 'right', 'jump', 'sprint']) bot.setControlState(k, false);
    try { while (Date.now() - t0 < 1800 && off(q) > 0.25 && bot.health > 0 && body.pos.y > c.y - 0.5) { body.check(); await bot.look(Math.atan2(-(q.x + 0.5 - body.pos.x), -(q.z + 0.5 - body.pos.z)), 0, true); bot.setControlState('sneak', true); bot.setControlState('forward', true); await sleep(40); } } finally { bot.setControlState('forward', false); }
    await sleep(80); const ok = body.cell().equals(q); if (ok) bot.setControlState('sneak', false); T.record('skill.footing', ok, Date.now() - t0, ''); return ok;
  }
  async function dash(cells, until = () => null) {
    const c = body.cell(), dx = cells[0].x - c.x, dz = cells[0].z - c.z, fl = cells.map((q) => q.offset(0, -1, 0)), t0 = Date.now(), h0 = bot.health, sent = new Map();
    const along = () => (body.pos.x - c.x - 0.5) * dx + (body.pos.z - c.z - 0.5) * dz, aside = () => (body.pos.x - c.x - 0.5) * dz - (body.pos.z - c.z - 0.5) * dx, laid0 = fl.filter((f) => !body.solid(f)).length;
    let why = '', best = 0, bestAt = Date.now(), hold = null, laid = 0, dug = 0, digging = null; const pickNow = () => body.best('pickaxe');
    const soft1 = (i) => (/^(netherrack|dirt)$/.test(i.name) ? 1 : 0), filler = () => body.items().filter((i) => FILLER.includes(i.name)).sort((x, y) => soft1(x) - soft1(y) || (y.slot >= 36) - (x.slot >= 36))[0];
    bot.pathfinder.setGoal(null); bot.clearControlStates();
    // The feet are held on every physics tick, not in the loop below: when the process stalled for 0.3 s the ticks caught up
    // with the last keys still down and it ran off the end of its floor.
    let face = Infinity, go = false; const hold1 = () => { if (!go || body.fighting) return; const a = along(), g = fl.findIndex((f, i) => i + 1 > a - 0.8 && !body.solid(f)), past = cells[cells.length - 1], open = [1, 2].some((k) => !body.solid(past.offset(dx * k, -1, dz * k))), near = g >= 0 ? g + 0.5 - a : open ? cells.length + 0.5 - a : Infinity; /* the end of the run is an edge too: stalled there, it sprinted on, 28 blocks into lava (life #751) */ bot.setControlState('sneak', near < 0.75); bot.setControlState('sprint', near > 2.4 && face - a > 0.3 && bot.food > 8); bot.setControlState('forward', near > -0.12); };
    bot.on('physicsTick', hold1);
    try {
      for (;;) {
        await sleep(25); if (body.cancelled || body.ended || bot.health <= 0) break; if (body.fighting) { why = 'reflex'; break; } body.dashing = Date.now();
        const a = along(), gap = fl.findIndex((f) => !body.solid(f)), edge = gap < 0 ? Infinity : gap + 0.5;
        if (a > best + 0.1) { best = a; bestAt = Date.now(); body.lastWorkAt = Date.now(); }
        if (a >= cells.length - 0.12) break;
        if (until()) { why = 'until'; break; } if (Date.now() - bestAt > 1600) { why = 'no headway'; break; } if (bot.health < h0 - 4) { why = 'hurt'; break; } if (Math.abs(aside()) > 0.75 || body.pos.y < c.y - 0.3) { why = 'off the line'; break; }
        const nx = Math.min(cells.length - 1, Math.max(0, Math.floor(a + 0.5))); /* rock ahead: the nearest block of it, head height first, broken while walking up to it */
        const wall = cells.findIndex((q, i) => i >= nx && !open2(q)), rock = wall < 0 ? null : [cells[wall].offset(0, 1, 0), cells[wall]].find((w) => body.solid(w)), first = gap < 0 || (wall >= 0 && wall <= gap);
        if (wall >= 0 && wall + 1 - a < 4) {
          if (!rock || !quick(rock)) { if (wall === nx || wall + 1 - a < 1.2) { why = 'way shut'; break; } }
          else if (first && !digging) {
            const pk = pickNow();
            if (bot.heldItem?.name !== pk.name) { hold ||= withTimeout(bot.equip(pk, 'hand'), 1500, 'x').catch(() => {}).finally(() => { hold = null; }); }
            else { const b = body.at(rock), t = bot.digTime(b); digging = withTimeout(bot.dig(b, 'ignore'), t + 1500, 'digging on the run').then(() => { dug++; bestAt = body.lastDigAt = body.lastWorkAt = Date.now(); body.noteWork(rock); }, () => {}).finally(() => { digging = null; }); }
          }
        }
        if (!digging && !(first && wall >= 0 && wall + 1 - a < 4) && gap >= 0 && gap + 1 - a < 4.2 && Date.now() - (sent.get(gap) || 0) > 260) {
          const it = filler(); if (!it) { why = 'no blocks'; break; }
          if (bot.heldItem?.name !== it.name) { hold ||= withTimeout(bot.equip(it, 'hand'), 1500, 'x').catch(() => {}).finally(() => { hold = null; }); }
          else { const ref = body.at(gap ? fl[gap - 1] : c.offset(0, -1, 0)); if (ref?.boundingBox !== 'block') { why = 'nothing to build on'; break; } sent.set(gap, Date.now()); bot.placeBlock(ref, new Vec3(dx, 0, dz), 'blind').then(() => { laid++; }, () => {}); }
        }
        await bot.look(Math.atan2(-(dx - dz * aside() * 0.8), -(dz + dx * aside() * 0.8)), 0, true);
        face = wall < 0 ? Infinity : wall + 0.2; go = true; if (edge - a > 5) hold1();
      }
    } finally { go = false; body.dashing = 0; bot.removeListener('physicsTick', hold1); if (!body.fighting) bot.clearControlStates(); bot.setControlState('sneak', true); if (digging) { await Promise.race([digging, sleep(900)]); if (bot.targetDigBlock) bot.stopDigging(); } }
    // Stopped over the edge: back onto the last floor. Centred on the cell it leaned over, it fell 11 blocks (life #747).
    const last = Math.round(along()), hollow = last > 0 && last <= fl.length && !body.solid(fl[last - 1]);
    if (hollow && bot.health > 0) {
      const b0 = Date.now(); while (Date.now() - b0 < 900 && along() > last - 0.75 && body.pos.y > c.y - 0.3) { await bot.look(Math.atan2(-dx, -dz), 0, true); bot.setControlState('sneak', true); bot.setControlState('back', true); await sleep(40); }
      bot.setControlState('back', false); T.record('skill.dash.backUp', along() < last - 0.5, Date.now() - b0, '');
    }
    await sleep(100); if (Math.abs(along() - Math.round(along())) > 0.2) await body.centre(700, true); if (body.solid(body.cell().offset(0, -1, 0)) || !(await footing())) bot.setControlState('sneak', !body.solid(body.cell().offset(0, -1, 0)));
    const went = Math.max(0, Math.round(along())); T.record('skill.dash', went >= Math.min(cells.length, 3), Date.now() - t0, why); T.record('skill.dash.pace', !why, 0, `${went} of ${cells.length}, ${laid} of ${laid0} laid, ${dug} dug, ${((Date.now() - t0) / Math.max(1, went) / 1000).toFixed(2)} s a block`);
    body.check(); return went;
  }
  async function stairs(steps, dy, until = () => null, { wetOk = false, allowHand = false } = {}) {
    let turns = 0, done = 0, stalls = 0;
    while (done < steps) {
      await body.gate();
      const hit = until(); if (hit) return hit;
      if (!body.best('pickaxe') && (done % 10 === 0 || stalls) && (dy <= 0 || has('log') >= 2 || has('planks') >= 8)) await ensurePick(0); // going up too when the wood is in hand (no gathering from inside a climb): stone steps refuse bare hands, and 6900 climbs failed 'no safe way to dig' // it broke (and a stall right after: 'no tool for copper_ore' eleven times at one spot, life #245)
      if (body.isWater(body.pos)) await body.outOfWater();
      if (body.dim === 'the_nether') await footing();
      if (dy === 0 && (body.dim === 'the_nether' || body.roof() !== null) && steps - done >= 3 && (stairs.slowUntil || 0) < Date.now()) { // open ahead: walk it, laying floor
        const s = P(), [ex, ez] = SIDES[dirI], run = []; let fillN = body.items().filter((i) => FILLER.includes(i.name)).reduce((x, i) => x + i.count, 0) - 4;
        for (let k = 1; k <= Math.min(steps - done, 40); k++) { const q = s.offset(ex * k, 0, ez * k), u = q.offset(0, -1, 0); if (!passable(q) || !floorOk(q) || body.lavaNear(q) || (body.dim !== 'the_nether' && (body.wetNear(q) || body.wetNear(q.offset(0, 1, 0)) || body.isWater(u))) || body.isLava(u.offset(0, -1, 0)) || (!body.solid(u) && --fillN < 0)) break; run.push(q); }
        // A gap ahead, few blocks, and thick rock underfoot: dig them here, not at the end of a bridge (life #747 ended on one with 3 left).
        if (body.dim === 'the_nether' && fillN < 70 && Date.now() - (stairs.quarryAt || 0) > 60000 && body.best('pickaxe') && [1, 2, 3].every((d) => body.solid(s.offset(0, -d, 0))) && [1, 2, 3, 4, 5, 6].some((k) => /^(air|cave_air|void_air)$/.test(body.at(s.offset(ex * k, -1, ez * k))?.name || ''))) { stairs.quarryAt = Date.now(); const got = await tryDo(() => quarry(130, 25000)); T.record('skill.stairs.stock', got > 10, 0, `+${got || 0}`); await body.centre(700); continue; }
        if (run.length >= 3 && body.solid(s.offset(0, -1, 0)) && !body.hostiles(6).some((e) => e.name !== 'ghast')) { const went = await dash(run, until); if (went > 0) { done += went; turns = 0; stalls = Math.max(0, stalls - 1); if (went >= 3) continue; } stairs.slowUntil = Date.now() + 4000; continue; }
      }
      const f = P(), [dx, dz] = SIDES[dirI], n = f.offset(dx, dy, dz);
      const cells = dy < 0 ? [n.offset(0, 2, 0), n.offset(0, 1, 0), n] : dy > 0 ? [f.offset(0, 2, 0), n.offset(0, 1, 0), n] : [n.offset(0, 1, 0), n];
      // Falling blocks over the opening bury it: gravel suffocated it twice on staircases up.
      const falls = (c) => /^(gravel|sand|red_sand|suspicious_gravel|suspicious_sand)$|concrete_powder$/.test(body.at(c)?.name || '');
      const inWet = body.isWater(f) || body.isWater(f.offset(0, 1, 0));
      let bad = cells.some((c) => /nether_portal/.test(body.at(c)?.name || '') /* it is walked through, not dug round: back in the overworld it tunnelled 160 blocks to a Nether spot */ || body.lavaNear(c) || (!wetOk && (body.isWater(c) || (body.solid(c) && body.wetNear(c)) || (!inWet && body.wetNear(c)))) || (body.solid(c) && /bedrock|spawner|portal|chest/.test(body.at(c).name)) || (!body.best('pickaxe') && body.solid(c) && bot.digTime(body.at(c)) > (allowHand ? 12000 : 3500))) || body.isLava(n.offset(0, -1, 0)) || body.isLava(n.offset(0, -2, 0)) || (!wetOk && body.isWater(n.offset(0, -1, 0))) || body.at(n.offset(0, -1, 0))?.name === 'magma_block'
        || (dy >= 0 && [n.offset(0, 2, 0), n.offset(0, 3, 0), f.offset(0, 3, 0)].some(falls)) || (dy > 0 && falls(n.offset(0, 4, 0)));
      if (!bad && !body.solid(n.offset(0, -1, 0))) { // no floor there: bridge it
        const fill = FILLER.find((x) => has(x));
        if (fill && dy <= 0) { for (const c of cells) if (body.solid(c)) await body.dig(body.at(c)); bad = !(await tryDo(async () => { await body.placeAt(n.offset(0, -1, 0), fill); return true; })); } else bad = true;
      }
      if (!bad) {
        try {
          for (const c of cells) for (let k = 0; k < 4 && body.solid(c); k++) { await body.dig(body.at(c), { force: allowHand }); await sleep(80); }
          // The pathfinder said "no path" to the dug step beside it, again and again, in a pit under spawn (life #228):
          // one block over and up needs no pathfinder. Walk and jump onto it by hand when the search fails.
          // By hand first (life #239: every 8 s pathfinder step up "took too long" by hand-dug stone, and it wandered a
          // room wide at y 26 for 6 minutes); the pathfinder only when the hop does not land.
          const hop = async () => {
            await bot.lookAt(n.offset(0.5, 1.6, 0.5), true);
            bot.setControlState('forward', true); if (dy > 0) bot.setControlState('jump', true);
            try { await sleep(dy > 0 ? 700 : 500); } finally { bot.setControlState('forward', false); bot.setControlState('jump', false); }
            await sleep(300); return P().equals(n);
          };
          // ...only where the hop cannot carry it past the step: walled beyond it, and never in the Nether. 700 ms of forward
          // in an open basalt delta carried it off a ledge, 30 blocks into lava (life #242).
          const walled = body.solid(n.offset(dx, 0, dz)) && body.solid(n.offset(dx, 1, dz));
          if (!(body.dim !== 'the_nether' && walled && await hop())) {
            try { await body.goto(new goals.GoalBlock(n.x, n.y, n.z), 8000); } catch (e) { body.check(); if (/cannot break|sync/.test(e.message) || !walled || body.dim === 'the_nether' || !(await hop())) throw e; }
          }
          done++; turns = 0; stalls = Math.max(0, stalls - 1); continue;
        } catch (e) { body.check(); log(`step at ${f} -> ${n}: ${e.message}`); if (/cannot break|sync/.test(e.message)) throw e; }
      }
      dirI = (dirI + 1) % 4;
      if (++stalls > 24) throw new Error('no safe way to dig from here');
      if (++turns >= 4) { // boxed in by hazards: let the pathfinder find a way round
        try { await body.goto(new goals.GoalNear(f.x + SIDES[dirI][0] * 8, f.y + dy * 4, f.z + SIDES[dirI][1] * 8, 2), 30000); turns = 0; } catch (e) { body.check(); if (turns >= 8) throw new Error('no safe way to dig from here'); }
        turns++;
      }
    }
    return until();
  }
  // Deep below a target, the pathfinder gives up (no path up a 1x1 shaft): dig a staircase up, heading toward it.
  async function climbToward(x, y, z) {
    const up = y - P().y; if (up < 5 && Math.hypot(x - body.pos.x, z - body.pos.z) < 24) return;
    const dx = x - body.pos.x, dz = z - body.pos.z;
    dirI = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 0 : 1) : (dz > 0 ? 2 : 3);
    trace(`climb: ${up} blocks up toward ${x},${y},${z}`);
    const t0 = Date.now(), y0 = P().y;
    // Straight up first: dig the block overhead, jump, place one underfoot. About a block a second, against a
    // block every three seconds by staircase (45 blocks took 2:20). Stops at falling blocks, water or lava overhead.
    let stuck = 0, sides = 0, swims = 0;
    while (P().y < y - 1) {
      await body.gate();
      const f = P(), head = f.offset(0, 2, 0), above = f.offset(0, 3, 0);
      // Swimming already: water overhead is the way up, not a hazard. In the flooded cave under the farm it called that a
      // hazard, stepped 3 aside, gave up and began again for 4 minutes (QwenVoyager3, 25 Dec).
      const wet = body.isWater(f) || body.isWater(f.offset(0, 1, 0));
      if (wet && swims < 6 && !body.solid(head) && (body.isWater(f.offset(0, 1, 0)) || body.isWater(head))) {
        const s0 = Date.now(), from = body.pos.y; let top = from, topAt = s0; swims++;
        try { while (Date.now() - s0 < 12000 && Date.now() - topAt < 1500 && !body.ended && !body.lavaNear(P().offset(0, 2, 0)) && body.isWater(P())) { body.check(); bot.setControlState('jump', true); await sleep(100); if (body.pos.y > top + 0.15) { top = body.pos.y; topAt = Date.now(); } } } finally { bot.setControlState('jump', false); }
        T.record('skill.climbSwim', top - from >= 1, Date.now() - s0, `rose ${Math.round(top - from)}`);
        if (top - from >= 1) { trace(`climb: swam up ${Math.round(top - from)} blocks to y ${Math.round(top)}`); continue; }
      }
      const barred = body.solid(head) && (body.isProtected(head) || /chest|barrel|bedrock|obsidian/.test(body.at(head).name));
      if (barred || body.lavaNear(head) || (!wet && (body.isWater(head) || body.wetNear(head))) || body.lavaNear(above) || (!wet && (body.isWater(above) || body.wetNear(above))) || /gravel|sand|powder/.test(body.at(head)?.name || '') || /gravel|sand/.test(body.at(above)?.name || '')) {
        // Water, lava or gravel overhead: shift a few blocks toward the target and go up there instead.
        if (++sides > 4) { trace(`climb: hazard above ${f} again; staircase from here`); break; }
        trace(`climb: hazard above ${f}; moving over 3`); const d0 = dirI; await tryDo(() => stairs(3, 0)); dirI = d0; continue;
      }
      if (body.solid(head) && !body.best('pickaxe') && body.at(head).digTime(null, false, false, false, [], bot.entity.effects) > 3500) {
        trace('climb: stone overhead and no pickaxe; stopping pillar'); break;
      }
      if (body.solid(head)) await body.dig(body.at(head));
      const blk = body.items().find((i) => FILLER.includes(i.name)); if (!blk) break;
      await withTimeout(bot.equip(blk, 'hand'), 4000, 'equipping'); await bot.look(bot.entity.yaw, -Math.PI / 2, true);
      bot.setControlState('jump', true);
      for (let i = 0; i < (wet ? 50 : 20) && body.pos.y < f.y + 1.1; i++) await sleep(25);
      bot.setControlState('jump', false);
      try { await withTimeout(bot.placeBlock(body.at(f.offset(0, -1, 0)), new Vec3(0, 1, 0)), 1500, 'pillar'); } catch (_) {}
      for (let i = 0; i < 25 && !bot.entity.onGround; i++) await sleep(40);
      if (P().y <= f.y) { if (++stuck > 4) { trace('climb: pillar not rising; staircase from here'); break; } } else stuck = 0;
    }
    if (P().y > y0) trace(`climb: pillared ${P().y - y0} blocks in ${Math.round((Date.now() - t0) / 1000)}s`);
    if (y - P().y >= 2) await stairs(y - P().y, 1);
    await tunnelTo(x, z);
  }
  // Straight across in a dug corridor, one axis at a time: the pathfinder takes cave systems (mobs) on long
  // underground trips; a corridor of its own meets only what it digs into.
  let netherRoad = null; // pearls.js, from the chart of the Nether: the way round a fortress
  async function tunnelTo(x, z, near = 3, { direct = false } = {}) {
    // Home from the forest with 8 pearls the straight corridor ran through the fortress: five wither skeletons (life #746).
    for (let k = 0; !direct && netherRoad && body.dim === 'the_nether' && k < 24 && Math.hypot(x - P().x, z - P().z) > 40; k++) {
      const w = netherRoad(P(), x, z); if (!w) break; const a = body.pos.clone();
      if (k === 0) trace(`tunnel: round the fortress on the way to ${x},${z}, by ${w.x},${w.z}`);
      await tunnelTo(w.x, w.z, 6, { direct: true }); const ok = body.pos.distanceTo(a) > 6; T.record('skill.tunnelTo.road', ok, 0, ''); if (!ok) break;
    }
    // stairs() turns to the next side on a hazard, and the next side of +x is -x: a corridor that turned dug 11
    // blocks the wrong way. Hold the heading; on a hazard, side-step two blocks across and carry on.
    const leg = async (want, n) => { dirI = want; return tryDo(() => stairs(n, 0, () => (dirI !== want ? 'off course' : body.dim !== dim0 ? 'other world' : null))); };
    let best = Infinity, stuck = 0; const dim0 = body.dim;
    for (let k = 0; k < 12 && stuck < 3; k++) {
      if (body.dim !== dim0) { T.record('skill.tunnelTo.otherWorld', false, 0, dim0); throw new Error(`now in ${body.dim}: that way was in ${dim0}`); }
      const dx = x - P().x, dz = z - P().z, d = Math.hypot(dx, dz);
      if (Math.abs(dx) <= near && Math.abs(dz) <= near) break;
      if (d < best - 1) { best = d; stuck = 0; } else stuck++;
      const alongX = Math.abs(dx) > near && (Math.abs(dx) >= Math.abs(dz) || Math.abs(dz) <= near);
      const want = alongX ? (dx > 0 ? 0 : 1) : (dz > 0 ? 2 : 3);
      const r = await leg(want, Math.abs(alongX ? dx : dz) - near + 1);
      if (r === 'off course') {
        const across = alongX ? (dz >= 0 ? 2 : 3) : (dx >= 0 ? 0 : 1);
        if ((await leg(across, 2)) === 'off course') await leg(across ^ 1, 2);
      }
    }
    trace(`tunnel: now at ${P()}, ${Math.round(Math.hypot(x - P().x, z - P().z))} from ${x},${z}`);
  }
  async function toY(y, until) {
    if (y < 20 && P().y - y > 6 && !body.underground() && !has('log') && has('planks') < 8 && body.items().filter((i) => /_pickaxe$/.test(i.name)).length < 2) await tryDo(() => logs(2));
    if (P().y - y > 6) await ensurePick(0); // digging stone by hand takes for ever
    for (let i = 0; i < 8 && Math.abs(P().y - y) > 2; i++) { const d = y - P().y, hit = await stairs(Math.abs(d), Math.sign(d), until); if (hit) return hit; }
    return null;
  }
  // Lift this skill's watchdog hold, but keep an outer one (the unstick that called it): deleting it outright let the
  // watchdog cancel the rest of the rescue mid-way.
  const unquiet = () => { const q = global.watchdogQuiet; if (!q) return; const hold = (global.watchdogHold || {})[botName] || 0; if (hold > Date.now()) q[botName] = hold; else delete q[botName]; };
  async function resetEntombed(opts = {}) {
    trace(`surface: entombed at ${P()} (roof y ${body.roof()}) with no pickaxe or wood; resetting life to spawn`);
    body.resettingLife = true;
    (global.watchdogQuiet ||= {})[botName] = Date.now() + 240000; // drowning stands still; the watchdog cancelled it at 60 s
    const digOut = async () => {
      // Sealed in a stone pocket (stone overhead, no path to the water): 25 minutes looping there. Dig up by hand:
      // stone at ~7 s a block is slow, but out in minutes.
      (global.watchdogQuiet ||= {})[botName] = Date.now() + 600000;
      body.resettingLife = false; // reflexes back on for the long dig
      if (await tryDo(() => walkOut())) return;
      await tryDo(() => body.forceUnstick?.());
      if (await tryDo(() => walkOut())) return;
      const g = body.spawnGround?.(), top = body.roof() ?? (g ? g.y : P().y + 20);
      await tryDo(() => stairs(Math.min(40, top - P().y + 2), 1, () => (body.roof() === null ? true : null), { allowHand: true, wetOk: true }));
    };
    // With health to lose, never die on purpose: it went to step off a 23-block drop at 20/20 (the farmer). Dig out.
    if (!opts.force && bot.health > 6 && (mem.digOutFails || 0) < 3) {
      trace('surface: healthy, so digging out by hand rather than ending this life');
      const y0 = P().y;
      try { await digOut(); } finally { body.resettingLife = false; unquiet(); }
      // In the flooded cave under spawn every dig failed in 2 s, retried every 30 s at 20/20 (the farmer): after three
      // digs that do not rise, a healthy bot accepts its fate too.
      mem.digOutFails = P().y < y0 + 3 && body.roof() !== null ? (mem.digOutFails || 0) + 1 : 0; save();
      return;
    }
    if (bot.health > 6 && !opts.force) trace(`surface: dug out by hand ${mem.digOutFails} times without rising; ending this life`);
    mem.digOutFails = 0; save();
    body.resettingLife = true; (global.watchdogQuiet ||= {})[botName] = Date.now() + 240000;
    // Dying is the fallback, not the job: a forced end gets 90 s of quick tries, then the bot goes back to work.
    const dl = opts.force ? Date.now() + 90000 : Infinity, inTime = () => Date.now() < dl;
    try {
      // 40 min of end_life on a perch above water it could not reach (QwenVoyager4, health 15): no gravel, lava, drop or
      // deep water. Ask the server first; if it refuses /kill once, never ask again.
      if (opts.force && mem.killCmd !== false && !body.ended && bot.health > 0) {
        const d0 = body.deaths; let reply = '';
        const onMsg = (m) => { const t = String(m); if (/unknown|permission|not allowed|incomplete|cannot|can't|don't have/i.test(t)) reply = t; };
        bot.on('messagestr', onMsg);
        try { bot.chat('/kill'); for (let i = 0; i < 16 && body.deaths === d0 && bot.health > 0 && !reply; i++) await sleep(250); } finally { bot.removeListener('messagestr', onMsg); }
        const died = body.deaths !== d0 || bot.health <= 0;
        T.record('skill.killCmd', died, 0, died ? '' : (reply.slice(0, 60) || 'no death'));
        trace(`surface: /kill ${died ? 'worked' : `refused (${reply.slice(0, 60) || 'no death in 4 s'})`}`);
        if (died) { mem.killCmd = true; mem.entombedFails = 0; save(); return; }
        mem.killCmd = false; save();
      }
      const fallIt = () => body.find('gravel') || body.find('sand') || body.find('red_sand');
      const fallN = () => has('gravel') + has('sand') + has('red_sand');
      if (fallN() < 2) {
        const piles = body.blocks(['gravel', 'sand', 'red_sand'], 16, 6).filter((p) => !body.lavaNear(p) && !body.isProtected(p));
        for (const p of piles) {
          if (fallN() >= 2 || !inTime()) break;
          await tryDo(async () => { await body.near(p, 2, 12000); await body.dig(body.at(p), { force: true }); await body.collect(5, 3000, { want: /^(gravel|sand|red_sand)$/ }); });
        }
      }
      if (fallN() >= 2 && !body.ended && bot.health > 0) {
        const f = P(), top = f.offset(0, 2, 0);
        const topBlk = body.at(top);
        if (topBlk && body.solid(top) && !body.isProtected(top) && !/bedrock|obsidian|spawner|chest|portal/.test(topBlk.name)) {
          await tryDo(() => body.dig(topBlk, { force: true }));
        }
        const adjRef = () => {
          for (const [rx, ry, rz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]]) {
            const q = top.offset(rx, ry, rz), blk = body.at(q);
            if (blk?.boundingBox === 'block') return { rx, ry, rz, blk };
          }
          return null;
        };
        if (!adjRef()) {
          const fill = FILLER.find((k) => has(k));
          if (fill) for (const [sx, sz] of SIDES) {
            for (const q of [f.offset(sx, 0, sz), f.offset(sx, 1, sz), f.offset(sx, 2, sz)]) if (!body.solid(q)) await tryDo(() => body.placeAt(q, fill));
            if (adjRef()) break;
          }
        }
        for (let k = 0; k < 4 && !body.ended && bot.health > 0 && !body.solid(f.offset(0, 1, 0)); k++) {
          const r = adjRef(), it = fallIt();
          if (!r || !it) break;
          try { await body.equip(it); await withTimeout(bot.placeBlock(r.blk, new Vec3(-r.rx, -r.ry, -r.rz)), 2500, 'gravel'); } catch (_) {}
          await sleep(500);
        }
        for (let i = 0; i < 50 && !body.ended && bot.health > 0; i++) await sleep(500);
      }
      if (!body.ended && bot.health > 0 && inTime()) {
        const lv = body.blocks(['lava'], 32, 4)[0];
        if (lv) { await tryDo(() => body.goto(new goals.GoalBlock(lv.x, lv.y, lv.z), 15000)); for (let i = 0; i < 30 && !body.ended && bot.health > 0; i++) await sleep(500); }
      }
      if (!body.ended && bot.health > 0 && inTime()) {
        const m = body.hostiles(32)[0];
        if (m) await tryDo(() => body.goto(new goals.GoalFollow(m, 0), 20000));
      }
      // No gravel, lava or mobs: 15+ minutes looping 23 below spawn with no pickaxe (QwenVoyager, 04:12). Drown in
      // the cave's water, or fall off a pillar of what it carries. A death is a fresh life at spawn with full health.
      const alive = () => !body.ended && bot.health > 0 && body.deaths === body.mark;
      // A drop does it at low health (a fall does damage = height - 3), and caves are full of them.
      if (alive() && inTime()) {
        const f0 = P(), drops = [];
        for (let r = 1; r <= 12 && drops.length < 4; r++) for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          for (let dy = -2; dy <= 0; dy++) { // not above it: the 4-block drop 3 up was out of reach in a pit
            const q = f0.offset(dx, dy, dz);
            if (body.solid(q) || body.solid(q.offset(0, 1, 0)) || body.isWater(q)) continue;
            let d = 0; while (d < 24 && !body.solid(q.offset(0, -d - 1, 0)) && !body.isWater(q.offset(0, -d - 1, 0)) && !body.lavaNear(q.offset(0, -d - 1, 0))) d++;
            if (d - 3 < Math.ceil(bot.health)) continue;
            const n = SIDES.map(([x, z]) => q.offset(x, 0, z)).find((c) => body.solid(c.offset(0, -1, 0)) && !body.solid(c) && !body.solid(c.offset(0, 1, 0)));
            if (n && !drops.some((o) => o.q.distanceTo(q) < 3)) drops.push({ q, n, d });
          }
        }
        for (const drop of drops) {
          if (!alive()) break;
          await tryDo(() => body.goto(new goals.GoalBlock(drop.n.x, drop.n.y, drop.n.z), 15000));
          if (body.pos.distanceTo(drop.n.offset(0.5, 0, 0.5)) > 1.5) continue;
          trace(`surface: stepping off a ${drop.d}-block drop at ${drop.q} to respawn`);
          await bot.lookAt(drop.q.offset(0.5, 0, 0.5), true); bot.setControlState('forward', true); await sleep(1200); bot.clearControlStates();
          for (let i = 0; i < 40 && alive() && !bot.entity.onGround; i++) await sleep(100);
          await sleep(500);
        }
      }
      if (alive() && inTime()) {
        // Two-deep water left the eyes at the surface: 49 s 'under' at 20/20 with air never falling (the farmer). Prefer
        // water three deep, or two deep under a solid ceiling, so the head really is under. Prefer pools at or below
        // this height: walking to water above is how a cheap-water path climbed the waterfall back onto the perch.
        // Head under, not feet wet: 'in the pool' at the 1-deep edge stood 90 s with air full (QwenVoyager4, 21:44).
        const inPool = () => body.isWater(P().offset(0, 1, 0));
        const wat = body.blocks(['water'], 24, 300).filter((p) => body.isWater(p.offset(0, 1, 0)) && !body.lavaNear(p));
        const sub = (p) => body.isWater(p.offset(0, 2, 0)) || body.solid(p.offset(0, 2, 0));
        const ranked = [...wat.filter(sub), ...wat.filter((p) => !sub(p))].slice(0, 400)
          .sort((x, y) => ((y.y <= P().y) - (x.y <= P().y)) || (sub(y) - sub(x)) || (x.distanceTo(body.pos) - y.distanceTo(body.pos)));
        const tries = []; for (const q of ranked) { if (tries.length >= 3) break; if (q.y > P().y + 1) continue; if (!tries.some((o) => o.distanceTo(q) < 4)) tries.push(q); }
        let deep = tries[0] || null;
        for (const q of tries) {
          if (!alive() || inPool()) break;
          deep = q; trace(`surface: drowning in the water at ${q} to respawn`);
          body.walkOut = true; body.drownTo = true;
          try { await tryDo(() => body.goto(new goals.GoalNear(q.x, q.y, q.z, 1), 18000)); } finally { body.walkOut = false; body.drownTo = false; }
          if (inPool()) break;
        }
        T.record('skill.drownReach', !!deep && inPool(), 0, deep ? '' : 'no water');
        if (deep) {
          // The pathfinder found no path to water one diagonal step away (the farmer, 3 tries in the spawn cave): walk in.
          // No jump: jumping is how it bobbed back to the surface.
          for (let k = 0; k < 6 && alive() && !inPool() && body.pos.distanceTo(deep.offset(0.5, 0, 0.5)) < 8; k++) {
            await bot.lookAt(deep.offset(0.5, 0.2, 0.5), true); bot.setControlState('forward', true); bot.setControlState('jump', false); await sleep(700); bot.clearControlStates();
          }
          if (inPool()) {
            trace(`surface: in the water at ${P()}; sinking`);
            try { bot.pathfinder.setGoal(null); } catch (_) {}
            bot.clearControlStates(); bot.setControlState('sneak', true); bot.setControlState('jump', false);
            try { await bot.look(bot.entity.yaw, -Math.PI / 2, true); } catch (_) {}
            let dug = false;
            for (let i = 0; i < 90 && alive(); i++) {
              if (!inPool()) {
                await bot.lookAt(deep.offset(0.5, 0.2, 0.5), true); bot.setControlState('forward', true); bot.setControlState('jump', false); await sleep(500); bot.setControlState('forward', false);
              } else {
                bot.setControlState('jump', false); bot.setControlState('sneak', true);
                try { await bot.look(bot.entity.yaw, -Math.PI / 2, true); } catch (_) {}
                if (!dug && i >= 8 && (bot.oxygenLevel ?? 20) >= 20) {
                  const floor = P().offset(0, -1, 0), blk = body.at(floor);
                  if (blk && body.solid(floor) && !body.isProtected(floor) && !/bedrock|obsidian|chest|portal|spawner/.test(blk.name)) {
                    trace(`surface: deepening the pool by digging ${blk.name} underfoot`);
                    await tryDo(() => body.dig(blk, { force: true }));
                  }
                  dug = true;
                }
              }
              await sleep(500);
              if (i === 50 && (bot.oxygenLevel ?? 20) >= 20) { trace(`surface: air still full after 25 s at ${P()}; the water is too shallow`); break; }
            }
            bot.clearControlStates();
          } else trace(`surface: could not get into the water at ${P()}`);
        }
      }
      if (alive() && inTime()) {
        const roof = body.roof(), fillN = () => body.items().filter((i) => FILLER.includes(i.name)).reduce((n, i) => n + i.count, 0);
        const room = roof === null ? 30 : roof - P().y - 3;
        if (room >= 6 && fillN() >= 4) {
          trace(`surface: pillaring ${Math.min(room, fillN())} up to jump off and respawn`);
          for (let k = 0; k < Math.min(room, fillN(), 30) && alive(); k++) {
            const f = P(), blk = body.items().find((i) => FILLER.includes(i.name)); if (!blk) break;
            try { await withTimeout(bot.equip(blk, 'hand'), 4000, 'equipping'); await bot.look(bot.entity.yaw, -Math.PI / 2, true); } catch (_) { break; }
            bot.setControlState('jump', true);
            for (let i = 0; i < 20 && body.pos.y < f.y + 1.1; i++) await sleep(25);
            bot.setControlState('jump', false);
            try { await withTimeout(bot.placeBlock(body.at(f.offset(0, -1, 0)), new Vec3(0, 1, 0)), 1500, 'pillar'); } catch (_) {}
            for (let i = 0; i < 25 && !bot.entity.onGround; i++) await sleep(40);
          }
          for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
            if (!alive()) break;
            const y0 = body.pos.y;
            await bot.look(yaw, 0, true); bot.setControlState('forward', true); await sleep(900); bot.clearControlStates();
            for (let i = 0; i < 40 && alive() && !bot.entity.onGround; i++) await sleep(100);
            if (body.pos.y < y0 - 2) break;
          }
        }
      }
      if (alive() && !opts.force) {
        // Sealed in a stone pocket (stone overhead, no path to the water): 25 minutes looping there. Dig up by hand:
        // stone at ~7 s a block is slow, but out in minutes.
        trace('surface: could not end this life; digging up through the stone by hand');
        await digOut();
      }
      T.record('skill.resetEntombed', !alive(), 0, alive() ? 'still alive' : '');
      if (bot.health <= 0 || body.deaths !== body.mark) { mem.entombedFails = 0; save(); }
    } finally { body.resettingLife = false; unquiet(); }
  }
  // Out of a cave on foot: the farmer hand-dug stone for minutes in the cave under spawn it had walked into.
  const walkOut = T.track('skill.walkOut', async () => {
    const g = body.spawnGround?.(), s = body.skySpot || (mem.skySpot ? new Vec3(mem.skySpot.x, mem.skySpot.y, mem.skySpot.z) : null);
    const t = body.dim === 'overworld' && g && Math.hypot(g.x - P().x, g.z - P().z) < 150 ? g : (s && s.distanceTo(body.pos) < 300 ? s : null);
    if (!t || body.roof() === null) return false;
    const y0 = P().y, p0 = P(); trace(`surface: walking out toward ${t.x},${t.y},${t.z} without digging`);
    // Spawn ground is the lowest respawn (y 67) under an estate at 71: every pocket at y 65+ counted as out, so the hand
    // dig-out returned "walked out" without moving (QwenVoyager2, 34 tries, 1 h 05 at -84,67,222). Out needs sky or travel.
    const reached = () => body.roof() === null || (P().y >= t.y - 2 && (Math.hypot(P().x - t.x, P().z - t.z) <= 6 || P().distanceTo(p0) >= 6));
    // 150 s here outlasted the 120 s stuck_pos watchdog, so the walk never reached its own unstick (QwenVoyager4 in water at y 49).
    body.walkOut = true;
    try { await tryDo(() => body.goto(new goals.GoalNear(t.x, t.y + 1, t.z, 3), 40000)); } finally { body.walkOut = false; }
    let out = reached();
    // Waterfalls: a column of water up to the surface can be swum straight up (holding jump), which the pathfinder never plans.
    if (!out) {
      const d0 = body.deaths, alive = () => !body.ended && bot.health > 0 && body.deaths === d0;
      const col = (p) => { let k = 0; while (k < 40 && body.isWater(p.offset(0, k, 0))) k++; return k; };
      const falls = body.blocks(['water'], 20, 300).filter((p) => !body.isWater(p.offset(0, -1, 0)) && col(p) >= 4 && !body.lavaNear(p))
        .map((p) => ({ p, h: col(p) })).sort((a, b) => (b.h - a.h) || (a.p.distanceTo(body.pos) - b.p.distanceTo(body.pos))).slice(0, 0); // 0 of 3532 rose: off
      for (const { p, h } of falls) {
        trace(`surface: swimming up a ${h}-block waterfall at ${p}`);
        body.walkOut = true;
        try { await tryDo(() => body.goto(new goals.GoalNear(p.x, p.y, p.z, 1), 40000)); } finally { body.walkOut = false; }
        const yA = P().y, tA = Date.now();
        while (Date.now() - tA < 30000 && alive() && (body.isWater(P()) || body.isWater(P().offset(0, 1, 0)))) {
          body.check();
          await bot.lookAt(p.offset(0.5, P().y - p.y + 1.6, 0.5), true); bot.setControlState('jump', true); bot.setControlState('forward', body.pos.distanceTo(new Vec3(p.x + 0.5, body.pos.y, p.z + 0.5)) > 0.4); await sleep(250);
        }
        bot.setControlState('forward', true); await sleep(600); bot.clearControlStates();
        T.record('skill.waterfall', P().y >= yA + 3, Date.now() - tA, `rose ${P().y - yA}`);
        if (P().y >= yA + 3) { out = reached(); if (!out) { body.walkOut = true; try { await tryDo(() => body.goto(new goals.GoalNear(t.x, t.y + 1, t.z, 3), 60000)); } finally { body.walkOut = false; } out = reached(); } }
        if (out) break;
      }
    }
    trace(`surface: walk out ${out ? 'reached open ground' : 'fell short'} at ${P()} (from y ${y0})`);
    // Sealed in at y 27 with no pickaxe: pathfinder hops in place. Punch/step out, then walk again (QwenVoyager at 68,27,217).
    if (!out) {
      await tryDo(() => body.forceUnstick?.());
      if (reached() || P().y >= y0 + 3) out = true;
      else {
        body.walkOut = true;
        try { await tryDo(() => body.goto(new goals.GoalNear(t.x, t.y + 1, t.z, 3), 40000)); } finally { body.walkOut = false; }
        out = reached();
      }
    }
    if (!out) throw new Error('walk out fell short');
    return true;
  });

  /* Under a lake bed every way up is wet, and wet was a hazard: it walked to and fro in its own tunnel, 125 blocks from the goal.
     A few blocks of rock, then no more than 14 of water, then air: break through and swim, 14 blocks take under 8 of 15 s of breath. */
  function lakeAbove(c) {
    let y = 2, rock = 0, water = 0; const at = (d) => c.offset(0, d, 0);
    for (; y < 7 && !body.isWater(at(y)); y++) { const b = body.at(at(y)); if (!b || body.isLava(at(y)) || /bedrock|obsidian|gravel|sand$/.test(b.name) || (body.solid(at(y)) && body.isProtected(at(y)))) return null; if (body.solid(at(y))) rock++; }
    if (!body.isWater(at(y)) || !rock) return null; const from = y;
    for (; water <= 14 && body.isWater(at(y)); y++) water++;
    return water <= 14 && /^(air|cave_air)$/.test(body.at(at(y))?.name || '') && [1, 2, 6].every((d) => !body.solid(at(y + d))) ? { from, water, top: c.y + y } : null;
  }
  async function throughLake() {
    if (body.dim !== 'overworld' || bot.health < 12 || T.culled('skill.throughLake')) return false;
    const c = P(), l = lakeAbove(c); if (!l) return false;
    const t0 = Date.now(), h0 = bot.health; body.swimmingUntil = t0 + 30000; log(`  surface: under a lake bed at ${c}: through ${l.from - 2} blocks and up ${l.water} of water`);
    try {
      await body.centre?.(700); const up = () => bot.setControlState('jump', body.isWater(body.pos.floored()) || body.isWater(body.pos.floored().offset(0, 1, 0)));
      for (let k = 0; k < 14 && Date.now() - t0 < 30000; k++) { const b = [2, 3, 4, 5, 6].map((d) => c.offset(0, d, 0)).find((q) => q.y > body.pos.y + 1 && body.solid(q)); if (!b) break; if (b.offset(0.5, 0.5, 0.5).distanceTo(body.pos.offset(0, 1.62, 0)) > 4.4) { up(); await sleep(150); continue; } up(); await body.dig(body.at(b), { force: true }); }
      const s0 = Date.now(); while (Date.now() - s0 < 14000 && !/^(air|cave_air)$/.test(body.at(body.pos.offset(0, 1.62, 0).floored())?.name || '') && !body.ended) { body.check(); bot.setControlState('jump', true); await sleep(80); }
    } finally { bot.setControlState('jump', false); }
    const ok = body.pos.y > l.top - 2.5; T.record('skill.throughLake', ok, Date.now() - t0, `up ${Math.round(body.pos.y - c.y)} of ${l.top - c.y}, health ${Math.round(h0)}->${Math.round(bot.health)}`); return ok;
  }
  async function surface() {
    if (await tryDo(() => throughLake())) { if (body.roof() === null) return `up through the lake at ${P()}`; }
    await tryDo(() => body.outOfWater());
    // Estate height under a hillside: stairs from y 65 failed "no safe way to dig" for 2 minutes (QwenVoyager3).
    // Spawn's ground band is already the estate; only climb from the cave below.
    { const g = body.spawnGround?.(); if (body.dim === 'overworld' && g && Math.hypot(g.x - P().x, g.z - P().z) < 90 && (body.roof() === null ? P().y >= Math.min(g.y - 8, 62) : P().y >= Math.min(g.y - 5, 64))) return `already at estate height ${P()}`; }
    // Bare hands at y 33: it dug stairs up through stone at 3 blocks a minute, 5 minutes on, though it had walked down
    // through caves. Without a pickaxe, walk back to the last open sky first.
    const s = body.skySpot || (mem.skySpot && body.dim === 'overworld' ? new Vec3(mem.skySpot.x, mem.skySpot.y, mem.skySpot.z) : null);
    const isEntombed = () => body.dim === 'overworld' && body.roof() !== null && (body.roof() - P().y > 16) && !body.best('pickaxe') && (has('planks') + has('log') * 4 < 3 + (has('stick') < 2 ? 2 : 0));
    if (!isEntombed() && mem.entombedFails) { mem.entombedFails = 0; save(); }
    const startY = P().y;
    // Only a spot above, at most once a minute: under an overhang at y 73 with the spot at y 64 it looped every second.
    if (body.underground() && !body.best('pickaxe')) {
      if (await tryDo(() => walkOut())) return `walked out to ${P()}`;
      if (isEntombed() && P().y < 56 && !has('log') && has('planks') < 5) {
        const hadPlanks = has('planks');
        const planks = body.blocks(['oak_planks', 'dark_oak_planks', 'spruce_planks', 'birch_planks'], 32, 8).filter((p) => !body.lavaNear(p) && p.y >= P().y - 4).sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos));
        for (const p of planks) {
          if (has('planks') >= 5) break;
          await tryDo(async () => { await body.near(p, 2, 15000); await body.dig(body.at(p), { force: true }); await body.collect(5, 3000, { want: /_planks$/ }); });
        }
        if (has('planks') > hadPlanks && has('planks') >= 3 + (has('stick') < 2 ? 2 : 0)) { mem.entombedFails = 0; save(); return 'gathered underground planks for tools'; }
      }
      if (s && s.distanceTo(body.pos) < 500 && s.y > body.pos.y + 2 && Date.now() - (surface.skyTry || 0) > 60000) {
        surface.skyTry = Date.now();
        trace(`surface: no pickaxe; walking back up to the open sky at ${s}`);
        await tryDo(() => body.goto(new goals.GoalNear(s.x, s.y, s.z, 2), 45000));
        // Stuck 4 minutes in a spawn pit holding cobblestone (watchdog stuck_pos x4): pillar and stair up toward the sky.
        if (body.underground() && s.distanceTo(body.pos) > 4 && body.items().filter((i) => FILLER.includes(i.name)).reduce((n, i) => n + i.count, 0) >= 3) {
          await tryDo(() => climbToward(s.x, s.y, s.z));
        }
      }
      const cap = Date.now() + 90000;
      for (let hop = 0; hop < 10 && body.underground() && Date.now() < cap; hop++) {
        const f0 = P(), now = Date.now(), cands = [];
        for (let dy = 1; dy <= 10; dy++) for (let dx = -14; dx <= 14; dx += 2) for (let dz = -14; dz <= 14; dz += 2) {
          if (!dx && !dz) continue;
          const p = f0.offset(dx, dy, dz);
          if ((body.bad?.get(p.toString()) || 0) > now) continue;
          if (body.solid(p) && !body.solid(p.offset(0, 1, 0)) && !body.solid(p.offset(0, 2, 0)) && !body.isWater(p.offset(0, 1, 0)) && !body.lavaNear(p.offset(0, 1, 0))) cands.push(p);
        }
        cands.sort((a, b) => (a.distanceTo(body.pos) - (a.y - f0.y) * 1.5) - (b.distanceTo(body.pos) - (b.y - f0.y) * 1.5));
        let rose = false;
        for (const q of cands.slice(0, 5)) {
          await tryDo(() => body.goto(new goals.GoalNear(q.x, q.y + 1, q.z, 2), 14000));
          if (P().y > f0.y) { rose = true; break; }
          body.blacklist(q, 120000);
        }
        if (!rose) break;
      }
      if (P().y >= startY + 4 && mem.entombedFails) { mem.entombedFails = 0; save(); }
    }
    try {
      /* Pillaring straight up breaks 1 block per y instead of 3 in a staircase (sparing carried pickaxes 3x) and punches through a dirt roof by hand. */
      if (body.dim === 'overworld' && body.roof() !== null && body.items().some((i) => FILLER.includes(i.name))) {
        const p0 = Date.now(), yP0 = P().y, maxSteps = Math.min(60, Math.max(4, body.roof() - yP0 + 2));
        let stuck = 0;
        for (let step = 0; step < maxSteps && body.roof() !== null && Date.now() - p0 < 90000; step++) {
          await body.gate();
          const f = P(), head = f.offset(0, 2, 0), above = f.offset(0, 3, 0);
          const barred = body.solid(head) && (body.isProtected(head) || /chest|barrel|bedrock|obsidian/.test(body.at(head)?.name || ''));
          if (barred || body.lavaNear(head) || body.lavaNear(above) || body.isWater(head) || body.wetNear(head) || body.isWater(above) || body.wetNear(above) || /gravel|sand|powder/.test(body.at(head)?.name || '') || /gravel|sand|powder/.test(body.at(above)?.name || '')) break;
          if (body.solid(head) && !body.best('pickaxe')) {
            const hb = body.at(head);
            const hMs = hb?.digTime ? hb.digTime(null, false, false, false, [], bot.entity?.effects || []) : (bot.digTime?.(hb) ?? 7500);
            if (!Number.isFinite(hMs) || hMs > 3500) break;
          }
          const blk = body.items().find((i) => FILLER.includes(i.name)); if (!blk) break;
          if (body.solid(head)) await body.dig(body.at(head), { force: true });
          await withTimeout(bot.equip(blk, 'hand'), 4000, 'equipping'); await bot.look(bot.entity.yaw, -Math.PI / 2, true);
          bot.setControlState('jump', true);
          for (let i = 0; i < 20 && body.pos.y < f.y + 1.1; i++) await sleep(25);
          bot.setControlState('jump', false);
          try { await withTimeout(bot.placeBlock(body.at(f.offset(0, -1, 0)), new Vec3(0, 1, 0)), 1500, 'pillar'); } catch (_) {}
          for (let i = 0; i < 25 && !bot.entity.onGround; i++) await sleep(40);
          if (P().y <= f.y) { if (++stuck > 3) break; } else stuck = 0;
        }
        if (P().y > yP0) T.record('skill.surface.pillar', body.roof() === null, Date.now() - p0, `${P().y - yP0} up`);
      }
      for (let i = 0; i < 6; i++) {
        if (body.dim !== 'overworld' || body.roof() === null) { if (mem.entombedFails) { mem.entombedFails = 0; save(); } return `on the surface at ${P()}`; }
        await stairs(Math.min(40, body.roof() - P().y + 1), 1, () => body.roof() === null, { allowHand: !body.best('pickaxe') && body.roof() - P().y <= 10 });
      }
      if (body.roof() !== null) throw new Error('could not reach the surface');
      return `on the surface at ${P()}`;
    } catch (e) {
      if (isEntombed() && P().y < startY + 4) {
        mem.entombedFails = (mem.entombedFails || 0) + 1; save();
        if (mem.entombedFails >= 2) { await resetEntombed(); body.check(); }
      }
      throw e;
    }
  }
  async function escapeLedge() {
    const f = P();
    const canDig = (p) => {
      const b = body.at(p);
      if (!b || b.boundingBox !== 'block' || body.isProtected(p) || /bedrock|obsidian|spawner|chest|portal/.test(b.name)) return false;
      const tool = body.toolFor(b);
      if (b.harvestTools && !(tool && b.harvestTools[tool.type])) return false;
      const t = b.digTime(tool?.type ?? null, false, false, false, [], bot.entity.effects);
      return Number.isFinite(t) && t < 3500;
    };
    const walkDir = async (to, jump = false, ms = 550) => {
      await bot.lookAt(to.offset(0.5, 1.6, 0.5), true);
      bot.setControlState('forward', true); if (jump) bot.setControlState('jump', true);
      try { await sleep(ms); } finally { bot.clearControlStates(); }
      await sleep(250);
    };
    // A. Adjacent ledge blocked at head or feet height
    for (const [dx, dz] of SIDES) {
      const n = f.offset(dx, 0, dz);
      const fl = [-1, -2, -3].map((y) => n.offset(0, y, 0)).find((c) => body.solid(c));
      if (!fl || body.isLava(fl) || body.isLava(n)) continue;
      if (!body.solid(n) && !body.solid(n.offset(0, 1, 0))) continue;
      const blockers = [n.offset(0, 1, 0), n].filter((q) => body.solid(q));
      if (!blockers.every(canDig)) continue;
      for (const q of blockers) await tryDo(() => body.dig(body.at(q)));
      if (!body.solid(n) && !body.solid(n.offset(0, 1, 0))) {
        await walkDir(n, false, 550);
        if (!P().equals(f)) { body.noPathCount = 0; return `cleared ledge and stepped to ${P()}`; }
      }
    }
    // B. Step up onto an adjacent block 1 higher
    for (const [dx, dz] of SIDES) {
      const n = f.offset(dx, 1, dz);
      if (!body.solid(f.offset(dx, 0, dz)) || body.isLava(f.offset(dx, 0, dz)) || body.isLava(n)) continue;
      const blockers = [f.offset(0, 2, 0), n, n.offset(0, 1, 0)].filter((q) => body.solid(q));
      if (!blockers.every(canDig)) continue;
      for (const q of blockers) await tryDo(() => body.dig(body.at(q)));
      if (!body.solid(f.offset(0, 2, 0)) && !body.solid(n) && !body.solid(n.offset(0, 1, 0))) {
        await walkDir(n, true, 650);
        if (!P().equals(f)) { body.noPathCount = 0; return `climbed off ledge to ${P()}`; }
      }
    }
    // C. Bridge 1 block across if carrying filler
    const fill = FILLER.find((k) => has(k));
    if (fill) {
      for (const [dx, dz] of SIDES) {
        const gap = f.offset(dx, -1, dz);
        if (body.solid(gap) || body.solid(f.offset(dx, 0, dz)) || body.solid(f.offset(dx, 1, dz)) || body.isLava(gap) || !body.solid(f.offset(dx * 2, -1, dz * 2))) continue;
        if (await tryDo(async () => { await body.placeAt(gap, fill); return true; })) {
          await walkDir(f.offset(dx, 0, dz), false, 500);
          if (!P().equals(f)) { body.noPathCount = 0; return `bridged off ledge to ${P()}`; }
        }
      }
    }
    // D. Isolated pillar: step off toward water or the lowest non-lava drop
    let best = null;
    const dirs8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
    for (const [dx, dz] of dirs8) {
      const c = f.offset(dx, 0, dz);
      if (body.solid(c) || body.solid(c.offset(0, 1, 0))) continue;
      if (dx && dz && (body.solid(f.offset(dx, 0, 0)) || body.solid(f.offset(dx, 1, 0)) || body.solid(f.offset(0, 0, dz)) || body.solid(f.offset(0, 1, dz)))) continue;
      let d = 0, water = false, lava = false, landed = false;
      for (let k = 1; k <= 40; k++) {
        const q = c.offset(0, -k, 0);
        if (body.isLava(q)) { lava = true; break; }
        if (body.isWater(q)) { d = k; water = true; landed = true; break; }
        if (body.solid(q)) { d = k - 1; landed = true; break; }
      }
      if (lava || !landed) continue;
      const land = c.offset(0, -d, 0);
      if (body.lavaNear(land) || body.lavaNear(land.offset(0, 1, 0))) continue;
      if (!water && d > 12 && bot.inventory.items().length > 3) continue;
      const score = water ? -1000 + d : (d <= 12 ? d : 500 + d);
      if (!best || score < best.score) best = { c, d, water, score };
    }
    if (best) {
      trace(`escape: stepping off isolated perch ${f} toward ${best.c} (${best.water ? 'water' : best.d + '-block drop'})`);
      await walkDir(best.c, false, 550);
      await sleep(1200);
      if (P().equals(f) && best.d <= 1) {
        await walkDir(best.c, true, 650);
        await sleep(600);
      }
      if (!P().equals(f)) { body.noPathCount = 0; return `stepped off perch to ${P()}`; }
    }
    // Water pocket: carve a 2-high dry shelf 1 block up before falling back
    const inW = body.isWater(f) || body.isWater(f.offset(0, 1, 0));
    if (inW) {
      for (const [dx, dz] of SIDES) {
        const base = f.offset(dx, 0, dz), a = f.offset(dx, 1, dz), b = f.offset(dx, 2, dz);
        if (!body.solid(base) || body.lavaNear(a) || body.lavaNear(b) || body.isWater(a) || body.isWater(b)) continue;
        if ((body.solid(a) && !canDig(a)) || (body.solid(b) && !canDig(b))) continue;
        for (const q of [b, a]) if (body.solid(q)) await tryDo(() => body.dig(body.at(q), { force: true }));
        await walkDir(a, true, 700);
        if (!P().equals(f) && !body.isWater(P())) { body.noPathCount = 0; return `climbed out of water to ${P()}`; }
      }
    }
    // E. Sealed in solid rock on all 4 sides: dig out the softest pair with safe ground beyond
    const sides = SIDES.map(([dx, dz]) => {
      const a = f.offset(dx, 0, dz), b = f.offset(dx, 1, dz);
      if (!canDig(a) && body.solid(a)) return null;
      if (!canDig(b) && body.solid(b)) return null;
      if (body.lavaNear(a) || body.lavaNear(b) || (inW ? (body.isWater(a) || body.isWater(b)) : (body.wetNear(a) || body.wetNear(b)))) return null;
      let drop = 40, water = false, lava = false;
      for (let k = 1; k <= 40; k++) { const q = a.offset(0, -k, 0); if (body.isLava(q)) { lava = true; break; } if (body.isWater(q)) { water = true; drop = k; break; } if (body.solid(q)) { drop = k - 1; break; } }
      if (lava || (!water && drop > 12 && bot.inventory.items().length > 3)) return null;
      const ms = [a, b].reduce((s, q) => { const k = body.at(q); return s + (k?.boundingBox === 'block' ? k.digTime(body.toolFor(k)?.type ?? null, false, false, false, [], bot.entity.effects) : 0); }, 0);
      return { n: a, a, b, safeFloor: drop <= 3 || water ? 0 : 1, drop, ms };
    }).filter(Boolean).sort((x, y) => x.safeFloor - y.safeFloor || x.ms - y.ms);
    if (sides[0]) {
      for (const q of [sides[0].b, sides[0].a]) if (body.solid(q)) await tryDo(() => body.dig(body.at(q), { force: inW }));
      await walkDir(sides[0].n, false, 500);
      if (!P().equals(f)) { body.noPathCount = 0; return `dug out of enclosure to ${P()}`; }
    }
    // F. Stuck in a shallow hole/ledge with open headroom: pillar up with filler
    if (fill && body.solid(f.offset(0, -1, 0)) && !body.solid(f.offset(0, 2, 0)) && !body.isLava(f.offset(0, 2, 0))) {
      for (let t = 0; t < 2; t++) {
        const it = body.find(fill); if (!it) break;
        await tryDo(() => bot.equip(it, 'hand'));
        await bot.look(bot.entity.yaw, -Math.PI / 2, true);
        bot.setControlState('jump', true);
        for (let i = 0; i < 20 && body.pos.y < f.y + 1.1; i++) await sleep(25);
        bot.setControlState('jump', false);
        try { await withTimeout(bot.placeBlock(body.at(f.offset(0, -1, 0)), new Vec3(0, 1, 0)), 1500, 'pillar'); } catch (_) {}
        for (let i = 0; i < 25 && !bot.entity.onGround; i++) await sleep(40);
        if (P().y > f.y) { body.noPathCount = 0; return `pillared out of pit to ${P()}`; }
      }
    }
    // G. Bare-hand emergency breakout through 1-2 blocks (prioritizes breaking into open air)
    if (!body.best('pickaxe')) {
      const canHandDig = (p) => {
        const b = body.at(p);
        if (!b || b.boundingBox !== 'block') return true;
        if (body.isProtected(p) || /bedrock|obsidian|spawner|chest|portal/.test(b.name)) return false;
        const t = b.digTime(null, false, false, false, [], bot.entity.effects);
        return Number.isFinite(t) && t <= 20000;
      };
      const cands = [];
      for (const [dx, dz] of SIDES) {
        const a = f.offset(dx, 0, dz), b = f.offset(dx, 1, dz);
        const fl = [-1, -2, -3].map((y) => a.offset(0, y, 0)).find((c) => body.solid(c));
        if (fl && !body.isLava(fl) && !body.lavaNear(a) && !body.lavaNear(b) && !body.isWater(a) && !body.isWater(b) && (body.solid(a) || body.solid(b)) && canHandDig(a) && canHandDig(b)) {
          const blks = [b, a].filter((q) => body.solid(q));
          const openBeyond = !body.solid(a.offset(dx, 0, dz)) && !body.solid(b.offset(dx, 0, dz));
          const ms = blks.reduce((s, q) => s + body.at(q).digTime(null, false, false, false, [], bot.entity.effects), 0);
          cands.push({ n: a, jump: false, blks, openBeyond: openBeyond ? 0 : 1, ms });
        }
        const u0 = f.offset(0, 2, 0), u1 = f.offset(dx, 1, dz), u2 = f.offset(dx, 2, dz);
        if (body.solid(a) && !body.isLava(a) && !body.lavaNear(u0) && !body.isWater(u0) && !body.lavaNear(u1) && !body.lavaNear(u2) && !body.isWater(u1) && !body.isWater(u2) && (body.solid(u0) || body.solid(u1) || body.solid(u2)) && canHandDig(u0) && canHandDig(u1) && canHandDig(u2)) {
          const blks = [u0, u2, u1].filter((q) => body.solid(q));
          const openBeyond = !body.solid(u1.offset(dx, 0, dz)) && !body.solid(u2.offset(dx, 0, dz));
          const ms = blks.reduce((s, q) => s + body.at(q).digTime(null, false, false, false, [], bot.entity.effects), 0);
          cands.push({ n: u1, jump: true, blks, openBeyond: openBeyond ? 0 : 1, ms });
        }
      }
      cands.sort((x, y) => x.openBeyond - y.openBeyond || x.ms - y.ms);
      if (cands[0]) {
        for (const q of cands[0].blks) if (body.solid(q)) await tryDo(() => body.dig(body.at(q), { force: true }));
        await walkDir(cands[0].n, cands[0].jump, 650);
        if (!P().equals(f)) { body.noPathCount = 0; return `broke out bare-handed to ${P()}`; }
      }
    }
    if (P().equals(f) && typeof body.forceUnstick === 'function') {
      if (await tryDo(() => body.forceUnstick({ allowHard: true }))) { body.noPathCount = 0; return `forced breakout to ${P()}`; }
    }
    body.noPathCount = 0;
    throw new Error('could not escape ledge');
  }

  // ---------- tables, furnaces, fuel ----------
  async function station(name) { // crafting_table or furnace within reach
    // One far up (the table left at the top of a shaft) is not worth the climb: the pathfinder spent 11 cobblestone
    // pillaring back up to it. Place the carried one, or for a table make a new one from a log.
    let p = body.blocks([name], 20, 4)[0]; const far = p;
    // Carrying a table/furnace: place it here unless one is right beside us (walking 3-8 blocks stood still at -64,70,185).
    if (has(name) && (!p || Math.abs(p.y - body.pos.y) > 2 || p.distanceTo(body.pos) > 3.5)) p = null;
    else if (p && (Math.abs(p.y - body.pos.y) > 4 || p.distanceTo(body.pos) > 8) && name === 'crafting_table' && (has('planks') >= 4 || has('log'))) p = null;
    // A table found and used is taken along too: one left at y 7 sent it pillaring 18 blocks back up for the diamond
    // pickaxe, 2:24 between diamonds and the pickaxe (life #242). Not the ones that belong to the base or the hub.
    const homeTable = (q) => [mem.places?.base, mem.hub].some((h) => h && Math.hypot(h.x - q.x, h.z - q.z) < 10 && Math.abs(h.y - q.y) < 6);
    if (p) { try { await body.near(p, 2, 25000); if (!homeTable(p) && !placed.some((q) => q.equals(p))) placed.push(p.clone()); return body.at(p); } catch (e) { body.check(); body.blacklist(p); } }
    // Out of wood for a new table: walk back to any table left within 64 rather than fail the craft.
    if (!has(name) && name === 'crafting_table' && has('planks') < 4 && !has('log')) { const q = body.blocks([name], 64, 1)[0]; if (q) {
      try { await body.near(q, 2, 40000); } catch (e) { body.check(); trace(`${name}: ${e.message} on the way to the one at ${q}; climbing toward it`); await tryDo(() => climbToward(q.x, q.y, q.z)); await body.near(q, 2, 40000); }
      return body.at(q);
    } }
    if (!has(name)) await obtain(name, 1, 1);
    let b;
    try { b = await body.placeNear(name); } catch (e) { // no room here (a tree, a ledge): the one further off still works
      body.check(); if (!far || p) throw e; trace(`${name}: ${e.message}; using the one at ${far}`);
      await body.near(far, 2, 25000); return body.at(far);
    }
    placed.push(b.position.clone());
    return b;
  }
  async function packUp() { // take back what we set down
    for (const p of placed.splice(0)) {
      const b = body.at(p);
      if (b && /crafting_table|furnace/.test(b.name) && p.distanceTo(body.pos) < 12 && (b.name !== 'furnace' || body.best('pickaxe'))) await tryDo(async () => { await body.dig(b); await body.collect(5, 5000, { want: b.name, points: [p] }); });
    }
  }
  // While furnaces cook, mine visible nearby ores (or wall stone for furnaces/bridging) without leaving the area.
  async function smeltWork(furnaces, readyAt) {
    const anchor = furnaces[0], stopAt = readyAt - 4000;
    if (!anchor || stopAt - Date.now() < 8000 || body.hostiles(14).length || bot.health < 12 || !body.best('pickaxe')) return 0;
    if (bot.inventory.emptySlotCount() <= 3) await tryDo(() => body.tidy());
    const tried = new Set(), t0 = Date.now();
    let mined = 0;
    while (Date.now() < stopAt) {
      await body.gate();
      if (body.hostiles(12).length || bot.health < 12 || !body.best('pickaxe')) break;
      const pt = pickTier(body.best('pickaxe').name);
      const groups = [
        pt >= 2 && { blocks: O('diamond'), want: 'diamond', r: 12 },
        pt >= 2 && has('gold_ingot') + has('raw_gold') < 16 && { blocks: O('gold'), want: 'raw_gold', r: 12 },
        pt >= 1 && has('iron_ingot') + has('raw_iron') < 20 && { blocks: O('iron'), want: 'raw_iron', r: 12 },
        pt >= 0 && has('coal') < 16 && { blocks: O('coal'), want: 'coal', r: 12 },
        pt >= 0 && has('cobblestone') + has('cobbled_deepslate') < 64 && bot.inventory.emptySlotCount() > 2 && { blocks: ['stone', 'deepslate'], want: /^(cobblestone|cobbled_deepslate)$/, r: 6, wallOnly: true },
      ].filter(Boolean);
      const safe = (p, wallOnly) => !tried.has(p.toString())
        && p.distanceTo(anchor) <= (wallOnly ? 6 : 12) && Math.abs(p.y - anchor.y) <= (wallOnly ? 1 : 4)
        && (!wallOnly || p.y >= Math.floor(anchor.y))
        && !furnaces.some((f) => f.distanceTo(p) <= 1.6)
        && !body.lavaNear(p) && !body.wetNear(p) && !body.isProtected(p)
        && !/gravel|sand|powder/.test(body.at(p.offset(0, 1, 0))?.name || '')
        && (!body.exposedFace || body.exposedFace(p))
        && (!wallOnly || !body.clearFace || body.clearFace(p));
      let pick = null, group = null;
      const rank = (a, b) => ((body.clearFace ? (body.clearFace(a) ? 0 : 1) : 0) - (body.clearFace ? (body.clearFace(b) ? 0 : 1) : 0)) || (a.distanceTo(body.pos) - b.distanceTo(body.pos));
      for (const g of groups) {
        const c = body.blocks(g.blocks, g.r, 60).filter((p) => safe(p, g.wallOnly)).sort(rank)[0];
        if (c) { pick = c; group = g; break; }
      }
      if (!pick) break;
      tried.add(pick.toString());
      const rem = stopAt - Date.now();
      if (pick.offset(0.5, 0.5, 0.5).distanceTo(body.pos.offset(0, 1.6, 0)) > 4.3) {
        if (rem < 3000) break;
        try { await body.goto(new goals.GoalGetToBlock(pick.x, pick.y, pick.z), Math.min(8000, rem)); } catch (e) { body.check(); continue; }
      }
      if (Date.now() >= stopAt || pick.offset(0.5, 0.5, 0.5).distanceTo(body.pos.offset(0, 1.6, 0)) > 4.8) continue;
      try {
        const isNamed = typeof group.want === 'string';
        const before = isNamed ? has(group.want) : has('cobblestone') + has('cobbled_deepslate');
        const digFn = body.harvestDig ? () => body.harvestDig(body.at(pick), { allowBreach: !group.wallOnly, maxBreaches: 1, avoid: furnaces }) : () => body.dig(body.at(pick));
        await digFn();
        await body.wait(200);
        const colMs = Math.min(group.want === 'diamond' ? 6000 : 4500, Math.max(2000, readyAt - 1500 - Date.now()));
        await body.collect(5, colMs, { want: group.want, points: [pick] });
        if (group.want === 'diamond' && has('diamond') <= before) {
          const leftDiamond = Object.values(bot.entities || {}).some((e) => e.name === 'item' && e.position.distanceTo(pick.offset(0.5, 0.5, 0.5)) < 6 && (!body.dropName || body.dropName(e) === 'diamond'));
          if (leftDiamond) await body.collect(6, 4000, { want: 'diamond', points: [pick] });
        }
        const after = isNamed ? has(group.want) : has('cobblestone') + has('cobbled_deepslate');
        if (after > before) mined++;
      } catch (e) { body.check(); }
    }
    for (let k = 0; k < 2 && body.pos.distanceTo(anchor) > 3.5; k++) await tryDo(() => body.near(anchor, 2, 12000));
    if (mined > 0) trace(`smelt: mined ${mined} nearby blocks while waiting (${Math.round((Date.now() - t0) / 1000)}s)`);
    return mined;
  }
  // Two furnaces side by side halve the wait (10 s an item): 8 cobblestone for a second furnace buys ~35 s per run.
  async function smeltTwin(out, n) {
    const rawName = SMELT[out], batch = Math.min(16, n - has(out), has(rawName));
    const fuel = body.find('coal') || body.find('charcoal') || body.find('planks');
    const per = fuel && /coal/.test(fuel.name) ? 8 : 1.5, half = Math.ceil(batch / 2), need = Math.ceil(half / per);
    const stone = () => has('cobblestone') + has('cobbled_deepslate');
    const near = body.blocks(['furnace'], 20, 2).length, needFurn = Math.max(0, 2 - has('furnace') - near);
    // A few short of needed stone: the walls around are stone, a couple of seconds of digging.
    if (needFurn > 0 && batch >= 3 && stone() < needFurn * 8 && stone() >= Math.max(2, needFurn * 8 - 6) && body.best('pickaxe')) for (const q of body.blocks(['stone', 'deepslate', 'cobblestone', 'cobbled_deepslate'], 4, 12)) { if (stone() >= needFurn * 8) break; if (q.y < body.pos.y - 0.5) continue; await tryDo(async () => { await (body.harvestDig ? body.harvestDig(body.at(q), { allowBreach: false }) : body.dig(body.at(q))); }); }
    if (needFurn > 0 && stone() < needFurn * 8) await body.collect(4, 1500);
    if (batch < (needFurn === 0 ? 2 : 3) || !fuel || fuel.count < need * 2 || stone() < needFurn * 8) return 0;
    const t0 = Date.now(), load = async (block, k) => {
      await body.gate();
      const fur = await withTimeout(bot.openFurnace(block), 8000, 'opening the furnace');
      try {
        if (fur.outputItem()) await withTimeout(fur.takeOutput(), 5000, 'furnace');
        if (!fur.fuelItem()) await withTimeout(fur.putFuel(body.find(fuel.name).type, null, need), 6000, 'furnace');
        await withTimeout(fur.putInput(body.find(rawName).type, null, k), 6000, 'furnace');
      } finally { try { fur.close(); } catch (_) {} await sleep(300); await body.syncWindow(); }
    };
    // Both furnaces in one crafting visit: each separate visit to a table cost ~25 s, eating the whole gain.
    if (has('furnace') + near < 2) await obtain('furnace', 2 - near, 1);
    const a = await station('furnace'); await load(a, half);
    if (!has('furnace')) await obtain('furnace', 1, 1);
    const b = await body.placeNear('furnace'); placed.push(b.position.clone());
    await load(b, batch - half);
    const readyAt = Date.now() + half * 10000 + 1500;
    await tryDo(() => smeltWork([a.position, b.position], readyAt));
    if (Date.now() < readyAt - 2000) await body.wait(readyAt - 2000 - Date.now());
    for (const blk of [a, b]) {
      await tryDo(async () => {
        await body.near(blk.position, 3, 15000);
        const fur = await withTimeout(bot.openFurnace(body.at(blk.position)), 8000, 'opening the furnace');
        try { const t = Date.now(), waitMs = Math.max(15000, readyAt - Date.now() + 10000); while (fur.inputItem() && Date.now() - t < waitMs) await body.wait(1000); if (fur.outputItem()) await withTimeout(fur.takeOutput(), 6000, 'furnace'); } finally { try { fur.close(); } catch (_) {} await sleep(300); await body.syncWindow(); }
      });
    }
    trace(`smelt: ${batch} ${rawName} in two furnaces in ${Math.round((Date.now() - t0) / 1000)}s`);
    return batch;
  }
  async function smelt(out, n) {
    const rawName = SMELT[out];
    if (has(out) < n) await tryDo(() => smeltTwin(out, n));
    while (has(out) < n) {
      const before = has(out), batch = Math.min(16, n - before, has(rawName));
      if (batch < 1) throw new Error(`no ${rawName} to smelt`);
      let fuel = body.find('coal') || body.find('charcoal') || (rawName !== 'log' && has('log') > 4 && body.find('log')) || body.find('planks');
      const per = () => (/coal/.test(fuel.name) ? 8 : 1.5);
      if (!fuel || fuel.count * per() < batch) {
        const c = body.blocks(O('coal'), 32, 1)[0];
        if (c && body.best('pickaxe')) await tryDo(() => mine('coal', 3));
        fuel = body.find('coal') || body.find('charcoal') || body.find('planks') || body.find('log');
        if (!fuel || fuel.count * per() < Math.min(batch, 1.5)) { await logs(6); fuel = body.find('log'); }
      }
      const block = await station('furnace');
      await body.gate();
      let put = 0;
      const fur = await withTimeout(bot.openFurnace(block), 8000, 'opening the furnace');
      try {
        if (fur.outputItem()) await withTimeout(fur.takeOutput(), 5000, 'furnace');
        const raw = body.find(rawName);
        if (fur.inputItem() && fur.inputItem().name !== raw?.name) await withTimeout(fur.takeInput(), 5000, 'furnace');
        if (!fur.fuelItem() || fur.fuelItem().name === fuel.name) await withTimeout(fur.putFuel(fuel.type, null, Math.min(fuel.count, Math.ceil(batch / per()))), 6000, 'furnace');
        const inWin = () => (raw ? fur.items().filter((i) => i.name === raw.name).reduce((a, i) => a + i.count, 0) : 0);
        put = Math.min(batch, inWin());
        if (put > 0 && raw) await withTimeout(fur.putInput(raw.type, null, put), 6000, 'furnace');
        if (put === 1) {
          const t = Date.now();
          while (Date.now() - t < 23000) { await body.wait(1000); if ((fur.outputItem()?.count || 0) >= put || !fur.inputItem()) break; }
          if (fur.outputItem()) await withTimeout(fur.takeOutput(), 6000, 'furnace');
        }
      } finally { try { fur.close(); } catch (_) {} await sleep(400); await body.syncWindow(); }
      if (put >= 2) {
        const readyAt = Date.now() + put * 10000 + 500;
        await tryDo(() => smeltWork([block.position], readyAt));
        if (Date.now() < readyAt - 2000) await body.wait(readyAt - 2000 - Date.now());
        try { await body.near(block.position, 3, 20000); } catch (e) { body.check(); await body.near(block.position, 3, 20000); }
        const fur2 = await withTimeout(bot.openFurnace(body.at(block.position)), 8000, 'opening the furnace');
        try {
          const t = Date.now(), waitMs = Math.max(15000, readyAt - Date.now() + 12000);
          while (Date.now() - t < waitMs) { await body.wait(1000); if ((fur2.outputItem()?.count || 0) >= put || !fur2.inputItem()) break; }
          if (fur2.outputItem()) await withTimeout(fur2.takeOutput(), 6000, 'furnace');
        } finally { try { fur2.close(); } catch (_) {} await sleep(400); await body.syncWindow(); }
      }
      if (has(out) <= before) throw new Error(`the furnace produced no ${out}`);
    }
  }

  // ---------- crafting ----------
  const nameOf = (id) => R.items[id]?.name;
  const ingredients = (r) => r.delta.filter((d) => d.count < 0).map((d) => ({ name: nameOf(d.id), n: -d.count }));
  const costOf = (n) => (/_planks$/.test(n) ? (has(n.replace('_planks', '_log')) ? 0.5 : 2) : /_(log|stem)$/.test(n) ? 2 : n === 'stick' ? 1 : MINE[n] || SMELT[n] || MOB[n] ? (n === 'cobblestone' ? 1 : 5) : bot.recipesAll(idOf(n), null, true).length ? 25 : 1000);
  function bestRecipe(name, n) {
    let best = null;
    for (const r of bot.recipesAll(idOf(name), null, true)) {
      // Unpacking a storage block (hay_block -> 9 wheat) is never the way to get it: making bread looped wheat<->hay for 3 minutes.
      if (ingredients(r).some((i) => /(_block|^hay_block)$/.test(i.name) && has(i.name) === 0)) continue;
      const times = Math.ceil(n / r.result.count);
      const score = ingredients(r).reduce((a, i) => a + Math.max(0, i.n * times - has(i.name)) * costOf(i.name), 0);
      if (!best || score < best.score) best = { r, score, times };
    }
    return best;
  }
  // Rubbish out of a full pack, least useful first: with no free slot nothing crafted lands ('did not register', 26 planks spent on no stick) and no pearl can be picked up.
  const RUBBISH = [/^(warped|crimson)_(roots|fungus)$|^nether_sprouts$|_vines$|^(shroomlight|rotten_flesh|leaf_litter|dandelion|poppy|magma_block|soul_soil|spider_eye|poisonous_potato)$/, /^(wooden|stone)_(sword|hoe|shovel|axe)$/, /^(wheat_seeds|glowstone_dust|quartz|raw_copper|copper_ingot|andesite|diorite|granite|tuff)$/, /_wart_block$|_nylium$|^(basalt|smooth_basalt|wheat|furnace)$/, /^(dirt|gravel|gold_nugget|netherrack)$/];
  async function freeSlots(want = 3, away = null) { // away: thrown to the other side of that spot, or it is picked up again on the way there
    const f0 = bot.inventory.emptySlotCount(); if (f0 >= want) return f0; const out = []; if (away) await tryDo(() => bot.look(Math.atan2(away.x - body.pos.x, away.z - body.pos.z), 0.3, true));
    for (const re of RUBBISH) for (const i of body.items().filter((x) => re.test(x.name) && x.slot >= 9 && x.slot < 45)) {
      if (bot.inventory.emptySlotCount() >= want) break;
      if (/_sword$/.test(i.name) && body.weapon()?.name === i.name || (i.name === 'gravel' && has('flint') < 8 && body.dim === 'overworld')) continue;
      if (await tryDo(async () => { (globalThis.__dumps ||= []).push({ p: body.pos.clone(), at: Date.now() }); await body.toss(i); return true; })) out.push(`${i.count} ${i.name}`);
    }
    if (out.length) log(`room in the pack: ${f0} -> ${bot.inventory.emptySlotCount()} free slots, threw out ${out.join(', ')}`);
    T.record('skill.freeSlots', bot.inventory.emptySlotCount() >= Math.min(want, 1), 0, `${f0}->${bot.inventory.emptySlotCount()}`);
    return bot.inventory.emptySlotCount();
  }
  body.freeSlots = freeSlots;
  async function craft(name, n) {
    if (bot.inventory.emptySlotCount?.() < 1) await tryDo(() => freeSlots(2));
    const want = has(name) + n;
    for (let attempt = 0; attempt < 4 && has(name) < want; attempt++) {
      await body.gate();
      const pickR = () => { const b = bestRecipe(name, want - has(name)); return b && b.score === 0 ? b : null; };
      let b = pickR(); if (!b) throw new Error(`missing ingredients for ${name}`);
      let table = null;
      if (b.r.requiresTable) table = await station('crafting_table');
      else { const p = body.blocks(['crafting_table'], 4, 1)[0]; if (p) table = body.at(p); } // 2x2 crafts are more reliable at a table too
      b = pickR(); if (!b) continue;
      const before = has(name);
      if ([0, 1, 2, 3, 4].some((k) => bot.inventory.slots[k]) || bot.inventory.selectedItem) await body.syncWindow();
      try { for (let k = 0; k < Math.min(b.times, 8); k++) await withTimeout(bot.craft(b.r, 1, table), 20000, `crafting ${name}`); }
      catch (e) { body.check(); log(`craft ${name}: ${e.message.slice(0, 90)}`); }
      for (let i = 0; i < 8 && has(name) <= before; i++) await body.wait(150);
      await body.syncWindow();
      if (has(name) <= before) log(`craft ${name} did not register (try ${attempt + 1})`);
      if (has(name) <= before && attempt >= 2) body.resync(`crafting ${name}`);
    }
    if (has(name) < want) throw new Error(`only made ${has(name)} of ${want} ${name}`);
  }

  // ---------- gathering ----------
  function tree(anyMobs = false) { // trunks of real trees: leaves close by, not in water, lowest log first
    const all = Object.keys(R.blocksByName).filter((n) => /^(?!stripped).*_(log|stem)$/.test(n) && !/mushroom/.test(n));
    const cands = body.blocks(all, 56, 240).filter((p) => {
      if (Math.abs(p.y - body.pos.y) > 20 || swarm?.isClaimedPos(body.dim, p, botName, 4)) return false;
      // Shaded spawn trees keep zombies alive by day: unarmed, take a tree with no mob within 12 of it.
      if (!anyMobs && !body.weapon() && body.hostiles(48).some((m) => m.position.distanceTo(p) < 12)) return false;
      if (body.isWater(p) || body.isWater(p.offset(0, -1, 0)) || SIDES.some(([dx, dz]) => body.isWater(p.offset(dx, 0, dz)))) return false; // swamp trees drown the bot
      if (/crimson|warped/.test(body.at(p)?.name || '')) return true;
      for (let y = 0; y <= 6; y++) for (const [x, z] of [[0, 0], ...SIDES]) if (/leaves/.test(body.at(p.offset(x, y, z))?.name || '')) return true;
      return false;
    });
    const score = (p) => Math.hypot(p.x - body.pos.x, p.z - body.pos.z) + Math.abs(p.y - body.pos.y) * 2;
    const grounded = cands.filter((p) => {
      let y = 1;
      while (y < 32 && /_(log|stem)$/.test(body.at(p.offset(0, -y, 0))?.name || '')) y++;
      const u = body.at(p.offset(0, -y, 0));
      return u?.boundingBox === 'block' && !/leaves/.test(u.name);
    });
    if (grounded.length) return grounded.sort((a, b) => score(a) - score(b))[0];
    const hanging = cands.filter((p) => {
      for (let d = 1; d <= 4; d++) {
        const u = body.at(p.offset(0, -d, 0));
        if (u && !body.isWater(u.position) && u.boundingBox === 'block' && !/leaves|log|stem/.test(u.name)) return true;
      }
      return false;
    });
    return hanging.sort((a, b) => score(a) - score(b))[0];
  }
  async function logs(n) {
    const want = has('log') + n;
    // A roof it cannot dig out from (twice at spawn, 50 s each, the whole run failing): look for trees from here anyway.
    if (body.underground() && P().y < 56) { const r = body.roof(); if (!(await tryDo(async () => { await surface(); return true; }))) trace(`logs: could not get out from under the roof at y ${r}; looking from here`); }
    let miss = 0, wentBack = false, wentForest = false;
    while (has('log') < want) {
      await body.gate();
      // Fell into a cave on the way (spawn sits over one): straight back up, not 12 minutes exploring the cave.
      if (body.underground() && P().y < 56) await tryDo(() => surface());
      // At the bottom of an open pit under spawn (sky overhead, so not "underground"): 15 below the ground with water
      // round it, every walk "blocked overland", 4 runs in a row (life #230). Stairs up to the ground first.
      { const g = body.spawnGround?.(); if (g && body.dim === 'overworld' && Math.hypot(g.x - body.pos.x, g.z - body.pos.z) < 40 && P().y < g.y - 5) { // the death-chest pit spans y 48-65: a cap at 58 left the top of it "found no trees"
        trace(`logs: in a pit ${g.y - P().y} below spawn's ground; stairs up first`);
        // In the water at the bottom (life #235): every step beside water was refused and it looped every 2 s for minutes.
        // A few blocks below the ground, a little water coming in is no danger: dig beside it.
        await tryDo(() => stairs(g.y - P().y + 1, 1, () => (P().y >= g.y - 1 ? true : null), { wetOk: true }));
      } }
      const w = mem.places?.wood; // where it last found (and replanted) trees
      if (!tree() && !wentBack && w && w.dim === body.dim && Math.hypot(w.x - body.pos.x, w.z - body.pos.z) < 150 && Math.abs(w.y - body.pos.y) < 25) {
        wentBack = true; trace(`logs: no trees in view; going back to the known wood at ${w.x},${w.y},${w.z}`);
        await tryDo(() => goTo(w.x, w.y, w.z));
      }
      // No tree here and none where it last cut: the nearest forest it has logged (40+ logs, within 400) before any
      // exploring. Five minutes of exploring from spawn found nothing, with forests of 255 and 162 logs 140 blocks off.
      // A tree here with only mobs beside it (dawn at spawn, 8 of them about): wait for them to burn or wander off, not
      // 5:40 to the forest across the lake for the first log.
      if (!tree() && !wentForest && body.isDay()) {
        const q = tree(true);
        if (q && q.distanceTo(body.pos) < 48) {
          trace(`logs: a tree at ${q} has mobs by it; waiting up to 45 s for them to go`);
          const until = Date.now() + 45000;
          while (Date.now() < until && !tree()) { await body.gate(); await sleep(3000); }
          trace(tree() ? `logs: the tree is clear after ${Math.round((45000 - (until - Date.now())) / 1000)} s` : 'logs: mobs still by the tree after 45 s');
        }
      }
      // Enough for a speedrun's tools (4 logs: table, pickaxes, all the sticks) and nothing left near: go on, not 4 minutes
      // across the lake to the forest for the last two (life #212).
      if (!tree() && !wentForest && body.logsEnough && has('log') >= body.logsEnough) { trace(`logs: ${has('log')} logs is enough; not going to the forest for more`); break; }
      if (!tree() && !wentForest && !body.localWoodOnly) {
        wentForest = true;
        mem.forests = (mem.forests || []).filter((o) => !(o.dim === body.dim && Math.hypot(o.x - body.pos.x, o.z - body.pos.z) < 40 && !tree()));
        // Not a forest whose trips failed 5 times running: three forests with 82-392 failed trips each kept being chosen,
        // and the trips across the lake drowned or lost one life after another.
        const f = (mem.forests || []).filter((o) => o.dim === body.dim && o.logs >= 40 && (o.fails || 0) < 5 && Math.hypot(o.x - body.pos.x, o.z - body.pos.z) < 400).sort((a, c) => Math.hypot(a.x - body.pos.x, a.z - body.pos.z) * (1 + (a.fails || 0)) - Math.hypot(c.x - body.pos.x, c.z - body.pos.z) * (1 + (c.fails || 0)))[0];
        if (f) {
          // A forest whose way killed it (the drowned lake on the way east: four deaths in 15 minutes) counts as further
          // off each time, until a nearer-looking dry one wins. A trip that ends among trees clears the count.
          trace(`logs: no trees in view; heading to the forest of ${f.logs} logs at ${f.x},${f.z}${f.fails ? ` (${f.fails} failed trips)` : ''}`);
          f.fails = (f.fails || 0) + 1; save();
          await tryDo(() => (body.roof() === null ? walkOverland(f.x, f.z, 12) : goTo(f.x, f.y, f.z)));
          if (tree()) { f.fails = 0; save(); }
          if (!tree() && Math.hypot(f.x - body.pos.x, f.z - body.pos.z) < 30) { trace(`logs: no trees at the forest at ${f.x},${f.z}; forgetting it`); mem.forests = mem.forests.filter((o) => o !== f); save(); }
        }
      }
      const p = tree() || (body.localWoodOnly ? null : await explore({ hops: 6, until: tree }));
      if (!p) { if (++miss >= 4 || (body.noPathCount || 0) >= 4) throw new Error('found no trees'); continue; }
      swarm?.claimPos(body.dim, p, botName, 4, 25000);
      const before = has('log');
      try {
        const dug = [p];
        await body.dig(body.at(p));
        for (let y = 1; y <= 5; y++) { const u = p.offset(0, y, 0); if (/_(log|stem)$/.test(body.at(u)?.name || '') && u.distanceTo(body.pos) < 5.5) { await body.dig(body.at(u)); dug.push(u); } }
        await body.gatherDrops(dug, 9000, { want: /_(log|stem)$|^mangrove_propagule$|_sapling$/ });
        if (has('log') <= before) await body.collect(8, 5000, { want: 'log', points: dug });
        await tryDo(() => replant(p));
      } catch (e) {
        body.check(); if (/sync/.test(e.message)) throw e; body.blacklist(p); if (miss < 4) trace(`logs: ${body.at(p)?.name || '?'} at ${p}: ${e.message}`);
        // Stuck in a pit below the trees (four tries, two minutes, at spawn): climb out toward the tree first.
        if (/stuck/.test(e.message) && p.y - body.pos.y > 3) await tryDo(() => climbToward(p.x, p.y, p.z));
        // In the spawn canopy the pathfinder gave up on trunks 7 blocks off, one after another ("took too long to decide",
        // "walking took too long"), 2 minutes for no log (life #251). Close and level: cut a straight way to it.
        else if (/too long|No path|no path/i.test(e.message) && Math.hypot(p.x - body.pos.x, p.z - body.pos.z) < 14 && Math.abs(p.y - body.pos.y) < 5) {
          trace(`logs: cutting straight through to the trunk at ${p}`);
          // By hand, one block a step: tunnelTo wants a pickaxe first, and with no planks it could not make one (life #251).
          const reached = await tryDo(async () => {
            for (let i = 0; i < 16 && body.pos.distanceTo(p.offset(0.5, 0, 0.5)) > 3.5; i++) {
              await body.gate();
              const f = P(), dx = p.x - f.x, dz = p.z - f.z, step = Math.abs(dx) >= Math.abs(dz) ? [Math.sign(dx), 0] : [0, Math.sign(dz)];
              const n = f.offset(step[0], 0, step[1]);
              if (!body.solid(n.offset(0, -1, 0)) || body.lavaNear(n) || body.isWater(n)) break; // no floor, or a hazard: stop here
              if ([n, n.offset(0, 1, 0)].some((c) => body.solid(c) && !body.best('pickaxe') && body.at(c).digTime(null, false, false, false, [], bot.entity.effects) > 3500)) break;
              for (const c of [n, n.offset(0, 1, 0)]) if (body.solid(c)) await body.dig(body.at(c));
              await bot.lookAt(n.offset(0.5, 1.6, 0.5), true); bot.setControlState('forward', true);
              try { await sleep(450); } finally { bot.setControlState('forward', false); }
              await sleep(150); if (P().equals(f)) break;
            }
            return body.pos.distanceTo(p.offset(0.5, 0, 0.5)) <= 4.5;
          });
          if (reached) await tryDo(async () => { await body.dig(body.at(p)); await body.gatherDrops([p], 6000, { want: /_(log|stem)$|^mangrove_propagule$|_sapling$/ }); await replant(p); });
        }
      }
      if (has('log') <= before) { body.blacklist(p); if (++miss > 14) throw new Error('cannot reach any trees here'); }
    }
  }
  // Break a few leaves for saplings and plant one where the trunk stood, so wood grows back where it is known.
  async function replant(p) {
    if (has('log') > 0) mark('wood', p);
    const sap = () => body.items().find((i) => /_sapling$|^mangrove_propagule$/.test(i.name));
    if (mem.keepSaplings) { // forestry voyage: gather saplings to take home
      const leaves = body.blocks(Object.keys(R.blocksByName).filter((n) => /_leaves$/.test(n)), 6, 40).filter((q) => q.distanceTo(body.pos.offset(0, 1.6, 0)) < 4.5).slice(0, 24);
      const done = []; for (const q of leaves) if (await tryDo(async () => { await body.dig(body.at(q)); return true; })) done.push(q);
      await body.gatherDrops(done, 10000, { want: /_(sapling|log|stem)$|^mangrove_propagule$/ }); return;
    }
    // More back than was taken: two saplings for every trunk cut, one where it stood and one beside it. One per trunk at
    // best (often none dropped) cut the trees round spawn down to nothing.
    const ground = body.at(p.offset(0, -1, 0))?.name || '';
    if (/_log$/.test(ground)) return; // an upper log of the same trunk: the bottom one is replanted
    const spList = (mem.spawns || []).filter((s) => s.dim === 'overworld').slice(-8);
    const atSp = body.dim === 'overworld' && spList.length && (() => {
      const mid = (k) => spList.map((o) => o[k]).sort((a, b) => a - b)[Math.floor(spList.length / 2)];
      return Math.hypot(p.x - mid('x'), p.z - mid('z')) < 72;
    })();
    const WANT = atSp ? 3 : (role === 'farmer' ? 6 : 3), names = Object.keys(R.blocksByName).filter((n) => /_leaves$/.test(n));
    const count = () => body.items().filter((i) => /_sapling$|^mangrove_propagule$/.test(i.name)).reduce((a, i) => a + i.count, 0);
    for (let round = 0; round < 3 && count() < WANT; round++) {
      const leaves = body.blocks(names, 6, 30).filter((q) => q.offset(0.5, 0.5, 0.5).distanceTo(body.pos.offset(0, 1.6, 0)) < 4.5 && body.at(q)?.getProperties?.()?.persistent !== true).slice(0, 12);
      if (!leaves.length) break;
      const done = [];
      for (const q of leaves) { if (count() >= WANT) break; if (await tryDo(async () => { await body.dig(body.at(q)); return true; })) done.push(q); }
      await body.gatherDrops(done.concat([p]), 8000, { want: /_(sapling|log|stem)$|^mangrove_propagule$/ });
    }
    if (!atSp && (role === 'farmer' || (mem.spawnTreeLogs ?? 0) < 160)) {
      trace(`replant: keeping ${count()} saplings to bring back to spawn`);
      return;
    }
    const soil = (q) => /dirt|grass_block|podzol|moss_block|mud|rooted_dirt/.test(body.at(q.offset(0, -1, 0))?.name || '') && !body.solid(q) && !body.solid(q.offset(0, 1, 0)) && !body.isWater(q) && !body.wetNear(q);
    const spots = [p];
    for (const [x, z] of [[2, 0], [-2, 0], [0, 2], [0, -2], [2, 2], [-2, -2], [2, -2], [-2, 2], [4, 0], [-4, 0], [0, 4], [0, -4], [3, 3], [-3, -3], [3, -3], [-3, 3]]) for (const dy of [0, 1, -1]) { const q = p.offset(x, dy, z); if (soil(q)) { spots.push(q); break; } }
    let n = 0;
    for (const q of spots) {
      if (n >= WANT) break;
      const s = sap(); if (!s) break;
      if (!soil(q)) { if (q === p) trace(`replant: cannot plant on ${body.at(q.offset(0, -1, 0))?.name} at ${q}`); continue; }
      if (await tryDo(async () => { await body.placeAt(q, s.name); return true; })) n++;
    }
    trace(`replant: planted ${n} for the trunk at ${p} (${count()} saplings left)`);
    if (!n && !sap()) trace(`replant: no sapling dropped at ${p}`);
    mem.planted = (mem.planted || 0) + n; save();
  }
  async function ensurePick(t) {
    if (t < 0) return;
    const b = body.bot.inventory.items().filter((i) => /_pickaxe$/.test(i.name)).some((i) => pickTier(i.name) >= t);
    if (!b) { await obtain(PICKS[t], 1, 1); if (t === 0 && has('cobblestone') + has('cobbled_deepslate') >= 3) await tryDo(() => freshPicks(300)); } // at the table already: better than one wooden one
  }
  // Pickaxe uses left, all of them together. Three nearly worn-out pickaxes went into the Nether with 3 diamonds and 450
  // cobblestone beside them, and broke within half a minute of each other in the first corridor (life #689).
  const pickUses = () => body.items().filter((i) => /_pickaxe$/.test(i.name)).reduce((a, i) => a + Math.max(0, (i.maxDurability || bot.registry.items[i.type]?.maxDurability || 0) - (i.durabilityUsed || 0)), 0);
  async function freshPicks(min = 600) {
    const u0 = pickUses(); if (u0 >= min) return u0;
    const t0 = Date.now(), wood = () => has('stick') >= 2 || has('planks') >= 2 || has('log') >= 1, table = () => has('crafting_table') || has('planks') >= 4 || has('log') >= 1 || body.blocks(['crafting_table'], 24, 1).length;
    trace(`pickaxes: ${u0} uses left, want ${min}`);
    for (let k = 0; k < 5 && pickUses() < min && wood() && table(); k++) {
      const kind = has('diamond') >= 3 ? 'diamond_pickaxe' : has('iron_ingot') >= 3 ? 'iron_pickaxe' : has('cobblestone') + has('cobbled_deepslate') + has('blackstone') >= 3 ? 'stone_pickaxe' : null;
      if (!kind) break;
      if (kind === 'stone_pickaxe' && (() => { const g = body.spawnGround?.(); return !g || (body.dim === 'overworld' && Math.hypot(g.x - body.pos.x, g.z - body.pos.z) < 150); })()) { /* only near those chests: 1600 blocks away they are no help */ const stored = (swarm?.shared?.farmChests || mem.farmChests || []).reduce((a, c) => a + (Number(c?.items?.stone_pickaxe) || 0), 0); if (stored >= 24) { trace(`pickaxes: farm chests already hold ${stored} stone pickaxes; not making more`); break; } } /* 209 stone picks sat in the farm chests while freshPicks kept crafting */
      const n0 = has(kind); await tryDo(() => obtain(kind, n0 + 1)); if (has(kind) <= n0) break;
    }
    await tryDo(() => packUp());
    T.record('skill.freshPicks', pickUses() >= min, Date.now() - t0, `${u0}->${pickUses()}`);
    trace(`pickaxes: ${pickUses()} uses now`);
    return pickUses();
  }
  async function mine(item, n) {
    const m = MINE[item], want = has(item) + n;
    let miss = 0, tunnels = 0;
    // Flint from gravel already carried: set it down beside the feet and dig it again. Walking to each gravel block took
    // 55 s for 24 tries with 11 gravel in the pack the whole time (life #227); in place it is about a second a try.
    if (item === 'flint' && has('gravel')) {
      let tries = 0; const t = Date.now();
      while (has(item) < want && has('gravel') && tries < 40) {
        await body.gate(); tries++;
        try {
          if (body.isWater(body.pos) || body.isWater(body.pos.offset(0, -1, 0))) await body.outOfWater(); // afloat it sank with each dig, up for air and down again (life #753)
          const b = await body.placeNear('gravel'); await body.wait(150);
          const at = body.at(b.position); if (!at || at.name !== 'gravel') continue; // it fell: try again
          await body.dig(at, { force: true }); await body.wait(250);
          await body.collect(4, 2500, { want: /^(flint|gravel)$/, points: [at.position] });
        } catch (e) { body.check(); if (/sync/.test(e.message)) throw e; if (/no room/.test(e.message)) break; }
      }
      trace(`flint: ${has(item) >= want ? 'got it' : 'none'} from ${tries} placed gravel in ${Math.round((Date.now() - t) / 1000)}s`);
    }
    while (has(item) < want) {
      await body.gate();
      await body.tidy();
      await ensurePick(m.pick);
      // Nearest reachable one; never next to lava (the drop burns).
      // Dirt dug from the crust over the spawn cave fell into the cave ("dug dirt; no dirt", twenty times) and opened the
      // holes it then fell through. Loose blocks only with two solid blocks under them.
      // Stone overhead: it pillared up on its own cobblestone to reach it, and the drops fell where it could not follow
      // (11 cobblestone and the pickaxe gone, nothing gained). Blocks above head height count as much further away.
      const up = (p) => p.distanceTo(body.pos) + 8 * Math.max(0, p.y - body.pos.y - 1);
      const crust = (p) => m.pick >= 0 || !/^(dirt|grass_block|sand|red_sand|gravel|coarse_dirt|rooted_dirt)$/.test(body.at(p)?.name || '') || (body.solid(p.offset(0, -1, 0)) && body.solid(p.offset(0, -2, 0)));
      const seen = () => body.blocks(m.from, 40, 80).filter((p) => !body.lavaNear(p) && crust(p) && (item === 'clay_ball' || item === 'sugar_cane' || !body.wetNear(p))).sort((a, b) => up(a) - up(b))[0];
      const p = seen();
      if (p) {
        const before = has(item), snap = {}; for (const i of body.items()) snap[i.name] = (snap[i.name] || 0) + i.count;
        try {
          const b = body.at(p);
          if (p.distanceTo(body.pos.offset(0, 1.6, 0)) > 4.3) await body.goto(new goals.GoalGetToBlock(p.x, p.y, p.z), 60000);
          await (body.harvestDig ? body.harvestDig(b, { allowBreach: m.pick >= 0, maxBreaches: 2, force: m.pick < 0 }) : body.dig(b, { force: m.pick < 0 }));
          await body.wait(350);
          if (has(item) <= before && (item !== 'wheat_seeds' || Object.values(bot.entities).some((e) => e.name === 'item' && e.position.distanceTo(body.pos) < 6))) await body.collect(6, 6000, { want: item, points: [p] });
          if (has(item) > before) { miss = 0; continue; }
          if (miss < 2) { const now = {}; for (const i of body.items()) now[i.name] = (now[i.name] || 0) + i.count; const diff = Object.keys({ ...now, ...snap }).filter((k) => (now[k] || 0) !== (snap[k] || 0)).map((k) => `${k} ${snap[k] || 0}->${now[k] || 0}`); trace(`mine ${item}: dug ${body.at(p)?.name || '?'} at ${p} (was ${b.name}); no ${item}; inventory changes: ${diff.join(', ') || 'none'}; items near: ${Object.values(bot.entities).filter((e) => e.name === 'item' && e.position.distanceTo(body.pos) < 6).length}`); }
        } catch (e) { body.check(); if (/sync|cannot break/.test(e.message)) throw e; }
        body.blacklist(p);
        if (item !== 'flint' && ++miss > (item === 'wheat_seeds' ? 90 : 12)) throw new Error(`cannot reach any ${m.from[0]} here`);
        continue;
      }
      if (body.dim !== 'overworld' || m.y === undefined || m.pick < 0) { if (body.underground() && m.pick < 0) await surface(); if (!(await explore({ hops: 5, until: seen })) && ++tunnels > 5) throw new Error(`found no ${m.from[0]} nearby`); continue; }
      // Ore: go to its best depth, then tunnel, looking around as we go.
      if (!has('cobblestone') && item !== 'cobblestone' && m.pick > 0 && has('cobbled_deepslate') < 8) await mine('cobblestone', 16);
      if (Math.abs(P().y - m.y) > 4) { log(`going to y ${m.y} for ${item}`); await toY(m.y, seen); continue; }
      trace(`mine ${item}: none in sight at y ${P().y}; tunnel ${tunnels + 1}/14, have ${has(item)}/${want}`);
      if (++tunnels > 14) throw new Error(`tunnelled a long way without finding ${item}`);
      if (tunnels % 4 === 0) dirI = (dirI + 1) % 4;
      await stairs(20, 0, seen);
    }
  }
  const surplus = (e) => Object.values(bot.entities).filter((o) => o.name === e.name && o.position.distanceTo(e.position) < 32).length >= 3;
  async function hunt(kind, n = 1, { item } = {}) {
    const re = new RegExp(`^${kind}$`);
    const start = item ? has(item) : 0;
    let kills = 0, dry = 0;
    const done = () => (item ? has(item) - start >= n : kills >= n);
    // Bounded: an open-ended hunt walked 550 blocks in 17 minutes away from everything it had built.
    const t0 = Date.now(), from = body.pos.clone(), capMs = PREY.test(kind) ? 180000 : 300000;
    const bounded = () => { if (Date.now() - t0 > capMs) throw new Error(`hunted ${kind} for ${capMs / 60000} minutes; ${kills} killed`); if (body.pos.distanceTo(from) > 140) throw new Error(`no ${kind} within 140 blocks; ${kills} killed`); };
    if (PREY.test(kind) && T.dead(`skill.hunt:${kind}`)) throw new Error(`hunting ${kind} never works; not looking`);
    if (PREY.test(kind) && body.underground()) await surface();
    while (!done()) {
      await body.gate(); bounded();
      // Farm animals: only from a herd of 3 or more, so 2 stay to breed. Hunting every last one for meat left none
      // anywhere near spawn. Prey already in loaded chunks only: exploring for pigs was 0 of 48741.
      const find = () => PREY.test(kind) ? body.bot.nearestEntity((e) => re.test(e.name || '') && e.position.distanceTo(body.pos) < 56 && surplus(e)) : body.mob(re, 56);
      const m = PREY.test(kind) ? find() : (find() || await explore({ hops: 6, until: find }));
      if (!m) { if (PREY.test(kind) || ++dry >= 4) throw new Error(`found no ${kind}`); continue; }
      try { if (m.position.distanceTo(body.pos) > 6) await body.goto(new goals.GoalFollow(m, 4), 30000); } catch (e) { body.check(); if (++dry >= 8) throw new Error(`cannot reach any ${kind}`); continue; }
      await body.gate();
      body.noReflexFight = kind === 'blaze' || kind === 'enderman';
      let won = false;
      try { won = await body.fight(m, { ms: 30000, flee: 8, leash: 40 }); } finally { body.noReflexFight = false; }
      body.check();
      if (won) { kills++; dry = 0; await body.wait(600); await body.collect(8, 6000); } else if (++dry >= 8) throw new Error(`could not kill a ${kind}`);
    }
    return kills;
  }
  // Food that lasts: a wheat farm it returns to, breeding, and hunting only where a herd can spare one.
  const BREED = { cow: 'wheat', sheep: 'wheat', mooshroom: 'wheat', pig: 'carrot', chicken: 'wheat_seeds', rabbit: 'carrot' };
  const herd = (name) => Object.values(bot.entities).filter((e) => e.name === name && e.position.distanceTo(body.pos) < 32);
  const near = (k, r = 400) => { const f = mem.places?.[k]; return f && f.dim === body.dim && Math.hypot(f.x - body.pos.x, f.z - body.pos.z) < r ? f : null; };
  async function plantSeeds(cells) {
    let n = 0;
    for (const c of cells) {
      if (!has('wheat_seeds')) break;
      if (body.at(c)?.name !== 'farmland' || body.at(c.offset(0, 1, 0))?.name !== 'air') continue;
      try { await body.near(c, 3, 20000); await body.equip(body.find('wheat_seeds')); await bot.lookAt(c.offset(0.5, 1, 0.5), true); await withTimeout(bot.activateBlock(body.at(c), new Vec3(0, 1, 0)), 3000, 'planting'); await body.wait(250); if (body.at(c.offset(0, 1, 0))?.name === 'wheat') n++; } catch (e) { body.check(); }
    }
    return n;
  }
  async function harvestFarm() {
    const f = near('farm'); if (!f) return false;
    // It walked 130 blocks up from y -25 to a farm with 0 wheat plants, the 4-minute food search spent on it (life #235).
    // A farm found bare is not worth the trip again for 40 minutes, unless it is close.
    if (Date.now() - (mem.farmBareAt || 0) < 2400000 && Math.hypot(f.x - body.pos.x, f.z - body.pos.z) > 40) { trace('farm: bare when last seen; not walking there'); return false; }
    // From deep below, the farm is a climb plus a walk: from y -46 it dug about at depth for the whole 4-minute food
    // search and never got near (life #244). Only when it is near in height too.
    if (Math.abs(f.y - P().y) > 30 && Math.hypot(f.x - body.pos.x, f.z - body.pos.z) > 40) { trace(`farm: ${Math.round(f.y - P().y)} blocks up and far; not from here`); return false; }
    trace(`farm: going to the wheat farm at ${f.x},${f.y},${f.z}`);
    await tryDo(() => goTo(f.x, f.y, f.z));
    // The walk from a tunnel 200 blocks off gave up short, and it counted '0 wheat plants' where it stood: 33 were ripe.
    // Again, overland, before judging the farm.
    const far = () => Math.hypot(f.x - body.pos.x, f.z - body.pos.z) > 12;
    if (far()) { if (body.underground()) await tryDo(() => surface()); await tryDo(() => (body.roof() === null ? walkOverland(f.x, f.z, 6) : goTo(f.x, f.y, f.z))); }
    if (far()) { trace(`farm: could not reach the wheat farm at ${f.x},${f.y},${f.z} (${Math.round(Math.hypot(f.x - body.pos.x, f.z - body.pos.z))} off)`); return false; }
    const crops = body.blocks(['wheat'], 10, 40), ripe = crops.filter((p) => Number(body.at(p).getProperties().age) >= 7);
    trace(`farm: ${crops.length} wheat plants, ${ripe.length} ripe`);
    if (!ripe.length) { mem.farmBareAt = Date.now(); save(); }
    for (const p of ripe) { await tryDo(async () => { await body.dig(body.at(p), { force: true }); }); } // crops have no collision box: without force, dig skipped every one
    if (ripe.length) await body.collect(10, 5000);
    const empty = body.blocks(['farmland'], 10, 120).filter((p) => body.at(p.offset(0, 1, 0))?.name === 'air');
    const re = await plantSeeds(empty);
    if (re) trace(`farm: replanted ${re}`);
    if (has('wheat') >= 3) { await tryDo(() => obtain('bread', has('bread') + Math.floor(has('wheat') / 3), 1)); trace(`farm: have ${has('bread')} bread`); }
    return true;
  }
  async function startFarm() {
    if (body.dim !== 'overworld' || near('farm', 90)) return;
    if (has('wheat_seeds') < 4) { trace('farm: collecting seeds from grass'); await tryDo(() => mine('wheat_seeds', 6)); }
    if (!has('wheat_seeds')) { trace('farm: no seeds; no farm this time'); return; }
    if (!body.items().some((i) => /_hoe$/.test(i.name))) await tryDo(() => obtain('wooden_hoe', 1, 1));
    const hoe = body.items().find((i) => /_hoe$/.test(i.name)); if (!hoe) { trace('farm: could not make a hoe'); return; }
    const soil = (c) => /^(dirt|grass_block|farmland)$/.test(body.at(c)?.name || '') && body.at(c.offset(0, 1, 0))?.name === 'air';
    let water = null, cells = [];
    for (const w of body.blocks(['water'], 40, 60)) {
      if (Math.abs(w.y - body.pos.y) > 6 || body.at(w.offset(0, 1, 0))?.name !== 'air') continue;
      const cs = []; for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) { const c = w.offset(x, 0, z); if (soil(c)) cs.push(c); }
      if (cs.length >= 4) { water = w; cells = cs.slice(0, Math.min(12, has('wheat_seeds'))); break; }
    }
    if (!water) { trace('farm: no dirt beside water near here'); return; }
    trace(`farm: tilling ${cells.length} blocks beside water at ${water}`);
    for (const c of cells) {
      if (body.at(c)?.name === 'farmland') continue;
      try { await body.near(c, 3, 20000); await body.equip(body.find(hoe.name)); await bot.lookAt(c.offset(0.5, 1, 0.5), true); await withTimeout(bot.activateBlock(body.at(c), new Vec3(0, 1, 0)), 3000, 'tilling'); await body.wait(250); } catch (e) { body.check(); }
    }
    const n = await plantSeeds(cells);
    trace(`farm: planted ${n} wheat; it ripens in about 20-40 minutes`);
    if (n) mark('farm', water);
  }
  async function breed() {
    for (const [kind, feed] of Object.entries(BREED)) {
      const h = herd(kind); if (h.length < 2 || has(feed) < 2) continue;
      trace(`breed: feeding two ${kind} with ${feed}`);
      for (const e of h.slice(0, 2)) await tryDo(async () => { await body.goto(new goals.GoalFollow(e, 2), 20000); await body.equip(body.find(feed)); await bot.lookAt(e.position.offset(0, e.height / 2, 0), true); await bot.activateEntity(e); await body.wait(300); });
    }
  }
  // Mushroom stew from a mooshroom and a bowl: food that costs the herd nothing. Mooshrooms graze 30-80 blocks east of
  // spawn, where every food search came back empty (no herd of 3 to hunt, the farm bare), 4 minutes a time.
  async function milk(n) {
    if (body.dim !== 'overworld') return;
    const moo = () => body.mob(/^mooshroom$/, 64);
    if (!moo()) return;
    if (!has('bowl') && !has('mushroom_stew')) await tryDo(() => obtain('bowl', 1));
    let got = 0;
    for (let i = 0; i < 8 && (body.foodCount() < n || bot.food < 18) && (has('bowl') || has('mushroom_stew')); i++) {
      await body.gate();
      if (has('mushroom_stew') && bot.food < 20) { await tryDo(() => body.eat()); continue; }
      const e = moo(); if (!e || !has('bowl')) break;
      const ok = await tryDo(async () => {
        await body.goto(new goals.GoalFollow(e, 2), 20000);
        await body.equip(body.find('bowl')); await bot.lookAt(e.position.offset(0, e.height / 2, 0), true);
        const before = has('mushroom_stew'); await bot.activateEntity(e); await body.wait(500);
        return has('mushroom_stew') > before;
      });
      if (ok) got++; else if (i >= 2 && !got) break;
    }
    if (got) trace(`food: ${got} mushroom stew from the mooshrooms; food ${bot.food}, health ${Math.round(bot.health)}`);
  }
  async function forageMushrooms(n = 4) {
    if (!has('bowl') && has('planks') < 3 && has('log') < 1) return 0;
    const cap = Math.min(n, Math.max(0, bot.inventory.emptySlotCount() - 2));
    if (cap < 1) return 0;
    const nearMush = (name) => body.blocks([name], 36, 40).filter((p) => Math.abs(p.y - body.pos.y) <= 8 && !body.lavaNear(p)).sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos));
    const reds = nearMush('red_mushroom'), browns = nearMush('brown_mushroom');
    if (has('red_mushroom') + reds.length < 1 || has('brown_mushroom') + browns.length < 1) return 0;
    const want = Math.min(cap, has('red_mushroom') + reds.length, has('brown_mushroom') + browns.length);
    const until = Date.now() + 45000;
    for (const [name, list] of [['red_mushroom', reds], ['brown_mushroom', browns]]) {
      for (const p of list) {
        if (has(name) >= want || Date.now() > until) break;
        await tryDo(async () => {
          if (p.offset(0.5, 0.5, 0.5).distanceTo(body.pos.offset(0, 1.6, 0)) > 4.3) await body.near(p, 2, 12000);
          await body.dig(body.at(p), { force: true }); await body.wait(200); await body.collect(4, 2000);
        });
      }
    }
    const stews = Math.min(want, has('red_mushroom'), has('brown_mushroom'));
    if (stews < 1) return 0;
    const makeCount = Math.min(stews, has('bowl') + (has('planks') >= 3 || has('log') >= 1 ? 4 : 0));
    if (makeCount < 1) return 0;
    const before = has('mushroom_stew');
    await tryDo(() => obtain('mushroom_stew', before + makeCount, 1));
    const got = has('mushroom_stew') - before;
    if (got > 0) trace(`food: foraged ${got} mushroom_stew`);
    return got;
  }
  async function forageBerries(n = 8) {
    if (body.dim !== 'overworld') return 0;
    const bushes = body.blocks(['sweet_berry_bush'], 40, 60)
      .filter((p) => Number(body.at(p)?.getProperties?.().age ?? 0) >= 2 && !body.lavaNear(p))
      .sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos)).slice(0, 10);
    if (!bushes.length) return 0;
    const before = has('sweet_berries'), until = Date.now() + 30000;
    for (const p of bushes) {
      if (Date.now() > until || has('sweet_berries') - before >= n) break;
      await tryDo(async () => {
        await body.near(p, 2, 12000);
        const blk = body.at(p);
        if (!blk || blk.name !== 'sweet_berry_bush' || Number(blk.getProperties?.().age ?? 0) < 2) return;
        await bot.lookAt(p.offset(0.5, 0.5, 0.5), true);
        await withTimeout(bot.activateBlock(blk, new Vec3(0, 1, 0)), 2500, 'picking berries');
        await body.wait(250);
      });
    }
    await tryDo(() => body.collect(4, 2000));
    const got = has('sweet_berries') - before;
    if (got > 0) trace(`food: foraged ${got} sweet_berries`);
    return got;
  }
  async function grabLocalChestFood(n) {
    if (body.dim !== 'overworld' || body.underground()) return 0;
    const chests = (swarm?.shared?.farmChests || mem.farmChests || [])
      .filter((ch) => (!ch.dim || ch.dim === 'overworld') && (ch.breadCount ?? ch.stored?.bread ?? 0) > 0 && Math.hypot(ch.x - body.pos.x, ch.z - body.pos.z) <= 80 && Math.abs(ch.y - body.pos.y) <= 24)
      .sort((a, b) => Math.hypot(a.x - body.pos.x, a.z - body.pos.z) - Math.hypot(b.x - body.pos.x, b.z - body.pos.z));
    let took = 0;
    for (const ch of chests.slice(0, 2)) {
      if (body.foodCount() >= n) break;
      const pos = new Vec3(Math.floor(ch.x), Math.floor(ch.y), Math.floor(ch.z));
      const key = `chest:${pos.x},${pos.y},${pos.z}`;
      if (swarm && !swarm.claim(key, botName, 25000)) continue;
      let win;
      try {
        await body.near(pos, 3, 14000);
        const blk = body.at(pos);
        if (blk?.name !== 'chest' || body.solid(pos.offset(0, 1, 0))) continue;
        win = await withTimeout(bot.openContainer(blk), 8000, 'opening farm chest');
        ch.touchedAt = Date.now(); // the catalog does not see this open: no theft is judged on it
        for (const item of win.containerItems().filter((i) => i.name === 'bread' || /^cooked_/.test(i.name))) {
          const want = Math.min(item.count, n - body.foodCount());
          if (want <= 0) break;
          await withTimeout(win.withdraw(item.type, null, want), 4000, 'withdraw bread');
          took += want;
        }
        const remFood = win.containerItems().filter((i) => i.name === 'bread' || /^cooked_/.test(i.name)).reduce((a, i) => a + i.count, 0);
        const remBread = win.containerItems().filter((i) => i.name === 'bread').reduce((a, i) => a + i.count, 0);
        ch.breadCount = remFood;
        if (ch.stored) ch.stored.bread = remBread;
        save();
      } catch (e) { body.check(); }
      finally {
        try { win?.close(); } catch (_) {}
        if (swarm) swarm.release(key, botName);
      }
    }
    return took;
  }
  // Food routes from what the bot already knows, at no cost: its inventory, the chests it has recorded, and the blocks
  // and animals in the chunks it has loaded. No walking about to look (the old search: 6 of 544 worked, 6.6 hours lost).
  // A route whose telemetry says it never works (hunting pigs: 0 of 48741) is left out.
  const FOODS = /^(bread|cooked_\w+|baked_potato|carrot|apple|golden_carrot|sweet_berries|mushroom_stew|pumpkin_pie|cookie|melon_slice)$/;
  function foodRoutes() {
    const out = [], ow = body.dim === 'overworld', open = ow && !body.underground();
    const ok = (k) => !T.dead(`food.route:${k}`);
    if (has('wheat') >= 3 && ok('bread')) out.push({ kind: 'bread', why: `${has('wheat')} wheat to bake` });
    const chests = (swarm?.shared?.farmChests || mem.farmChests || []).filter((ch) => (!ch.dim || ch.dim === 'overworld') && (ch.breadCount ?? ch.stored?.bread ?? 0) > 0 && Math.hypot(ch.x - body.pos.x, ch.z - body.pos.z) <= 80 && Math.abs(ch.y - body.pos.y) <= 24);
    if (open && chests.length && ok('chest')) out.push({ kind: 'chest', why: `bread in ${chests.length} farm chest(s)` });
    const base = near('base', 100);
    if (base && (mem.baseItems || []).some((s) => FOODS.test(s.split(' ')[0])) && ok('base')) out.push({ kind: 'base', why: 'food in the base chest' });
    if (ow && ok('berries') && body.blocks(['sweet_berry_bush'], 40, 20).some((p) => Number(body.at(p)?.getProperties?.().age ?? 0) >= 2 && !body.lavaNear(p))) out.push({ kind: 'berries', why: 'ripe berry bushes in sight' });
    if (ow && ok('harvest') && body.blocks(['wheat'], 28, 80).some((p) => Number(body.at(p)?.getProperties?.().age) >= 7)) out.push({ kind: 'harvest', why: 'ripe wheat in sight' });
    if ((has('bowl') || has('bucket')) && body.mob(/^(cow|mooshroom)$/, 16) && ok('milk')) out.push({ kind: 'milk', why: 'a cow or mooshroom beside it' });
    if (ow && ok('mushrooms') && body.blocks(['red_mushroom', 'brown_mushroom'], 24, 2).length >= 2) out.push({ kind: 'mushrooms', why: 'mushrooms in sight' });
    if (open) {
      const seen = new Set();
      for (const e of Object.values(bot.entities)) {
        if (!PREY.test(e.name || '') || seen.has(e.name) || e.position.distanceTo(body.pos) > 40) continue;
        seen.add(e.name);
        if (herd(e.name).length >= 3 && ok(`hunt:${e.name}`) && !T.dead(`skill.hunt:${e.name}`)) out.push({ kind: 'hunt', mob: e.name, why: `${herd(e.name).length} ${e.name} in sight` });
      }
    }
    return out;
  }
  async function takeBaseFood(n) {
    const c = await openBase(false); let took = 0;
    try { for (const i of c.containerItems().filter((x) => FOODS.test(x.name))) { const k = Math.min(i.count, n - body.foodCount()); if (k <= 0) break; await withTimeout(c.withdraw(i.type, null, k), 5000, 'taking food'); took += k; } }
    finally { mem.baseItems = c.containerItems().map((i) => `${i.name} ${i.count}`); closeChest(c); save(); }
    return took;
  }
  async function food(n) {
    const routes = foodRoutes();
    if (!routes.length) { trace(`food: no food route known here (have ${body.foodCount()}); not searching`); mem.foodFailAt = Date.now(); save(); throw new Error('no local food available: no food route known here'); }
    trace(`food: routes ${routes.map((r) => r.why).join('; ')}`);
    for (const r of routes) {
      if (body.foodCount() >= n) break;
      const before = body.foodCount(), t = Date.now(), k = `food.route:${r.kind}${r.mob ? ':' + r.mob : ''}`;
      try {
        if (r.kind === 'bread') await obtain('bread', has('bread') + Math.floor(has('wheat') / 3), 1);
        else if (r.kind === 'chest') await grabLocalChestFood(n);
        else if (r.kind === 'base') await takeBaseFood(n);
        else if (r.kind === 'berries') await forageBerries(Math.max(4, n - body.foodCount()));
        else if (r.kind === 'harvest') await harvestFarm();
        else if (r.kind === 'milk') await milk(n);
        else if (r.kind === 'mushrooms') await forageMushrooms(Math.min(4, n - body.foodCount()));
        else if (r.kind === 'hunt') { await withTimeout(hunt(r.mob, 1), 45000, 'hunt'); for (const [out, raw] of Object.entries(SMELT)) if (/cooked/.test(out) && has(raw) && body.best('pickaxe')) await tryDo(() => smelt(out, has(out) + has(raw))); }
        T.record(k, body.foodCount() > before, Date.now() - t, body.foodCount() > before ? '' : 'no food from it');
      } catch (e) { T.record(k, body.foodCount() > before, Date.now() - t, e.message); body.check(); }
    }
    if (!body.foodCount()) { mem.foodFailAt = Date.now(); save(); throw new Error('no local food available'); }
  }
  // ---------- the one skill that gets anything ----------
  async function obtain(item, n = 1, depth = 0) {
    if (depth > 10) throw new Error(`too many steps to get ${item}`);
    item = { wood: 'log', logs: 'log', plank: 'planks', iron: 'iron_ingot', gold: 'gold_ingot', diamonds: 'diamond', cooked_food: 'food', sticks: 'stick', meat: 'food', steak: 'food' }[item] || item;
    if (item === 'bread' && has('wheat') < 3) item = 'food'; // wheat farms are rare; animals are not
    if (item === 'food') { trace(`food: have ${body.foodCount()}, want ${n}`); await food(n); return; }
    if (has(item) >= n) return;
    if (item === 'arrow') { /* what the pack holds first: with 6 feathers it asked for 8, found no chicken and went to the dragon with 2 arrows */
      const k = Math.min(has('feather'), has('flint'), has('stick'), Math.ceil((n - has('arrow')) / 4));
      if (k > 0) { const a0 = has('arrow'), t0 = Date.now(); await tryDo(() => craft('arrow', 4 * k)); T.record('skill.arrowsFromPack', has('arrow') > a0, Date.now() - t0, `${has('arrow') - a0} arrows`); if (has(item) >= n) return; }
    }
    trace(`${'  '.repeat(depth)}obtain ${item}: have ${has(item)}, want ${n}`);
    if (item === 'log' || /_(log|stem)$/.test(item)) return logs(n - has('log'));
    if (item === 'planks') {
      if (body.underground() && !has('log')) {
        const planks = body.blocks(['oak_planks', 'dark_oak_planks', 'spruce_planks', 'birch_planks'], 32, 8)
          .filter((p) => !body.lavaNear(p)).sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos));
        for (const p of planks) {
          if (has('planks') >= n) break;
          await tryDo(async () => { await body.near(p, 2, 15000); await body.dig(body.at(p), { force: true }); await body.collect(5, 3000, { want: /_planks$/ }); });
        }
      }
      for (let dry = 0; has('planks') < n;) {
        const had = has('planks');
        if (!has('log')) await logs(Math.ceil((n - has('planks')) / 4));
        const l = body.find('log');
        if (!l) throw new Error('no logs for planks');
        await craft(l.name.replace(/_(log|stem)$/, '_planks'), Math.min(l.count * 4, n - has('planks')));
        if (has('planks') <= had && ++dry >= 2) { T.record('loop.guard:planks', false, 0, `${has('planks')}/${n}`); throw new Error(`crafting made no planks (${has('planks')}/${n})`); }
      }
      return;
    }
    if (item === 'bed') {
      const colour = () => body.items().find((i) => /_wool$/.test(i.name) && i.count >= 3);
      if (!colour() && has('string') >= 12) await tryDo(() => craft('white_wool', 3 - has('white_wool')));
      for (let i = 0; i < 6 && !colour(); i++) await hunt('sheep', 1);
      if (!colour()) throw new Error('not enough wool of one colour');
      return obtain(colour().name.replace('_wool', '_bed'), 1, depth + 1);
    }
    if (item === 'obsidian') return obsidian(n - has('obsidian'));
    if (item === 'water_bucket' || item === 'lava_bucket') return fillBucket(item.split('_')[0]);
    if (MINE[item]) return mine(item, n - has(item));
    if (SMELT[item]) {
      const raw = SMELT[item];
      for (let i = 0; i < 4 && has(item) < n; i++) { await obtain(raw, n - has(item), depth + 1); await smelt(item, Math.min(n, has(item) + has(raw))); }
      return;
    }
    if (item === 'ender_pearl' && body.dim === 'the_nether' && has('gold_ingot') >= 4 && body.mob(/^piglin$/, 40)) { await tryDo(() => barter(8)); if (has(item) >= n) return; }
    if (MOB[item]) { // a recipe that can be made from what is carried beats a hunt (string -> wool, not sheep)
      const r = bestRecipe(item, n - has(item));
      if (r && r.score === 0) { await tryDo(() => craft(item, n - has(item))); if (has(item) >= n) return; }
      await hunt(MOB[item], n - has(item), { item }); return;
    }
    let problem = null;
    for (let i = 0; i < 5 && has(item) < n; i++) {
      const b = bestRecipe(item, n - has(item));
      if (!b) throw new Error(`no known way to get ${item}`);
      if (b.score >= 1000) throw new Error(`no practical recipe for ${item}`);
      trace(`${'  '.repeat(depth)}${item}: recipe needs ${ingredients(b.r).map((g) => `${g.n * b.times} ${g.name} (have ${has(g.name)})`).join(', ')}${b.r.requiresTable ? ', at a crafting table' : ''}`);
      // The table first, or making it eats the ingredients.
      if (b.r.requiresTable && !has('crafting_table') && !body.blocks(['crafting_table'], has('planks') < 4 && !has('log') ? 64 : 20, 1).length) await obtain('crafting_table', 1, depth + 1);
      for (const g of ingredients(b.r)) {
        const need = g.n * b.times;
        if (has(g.name) >= need) continue;
        if (!/_planks$/.test(g.name)) { await obtain(g.name, need + (g.name === 'cobblestone' ? 5 : 0), depth + 1); continue; } // walking may use up some cobblestone
        // Any one kind of planks will do; the recipe is picked again afterwards.
        const kinds = body.items().filter((x) => /_(log|stem)$/.test(x.name)).map((x) => x.name);
        const kind = kinds.find((k) => has(k) * 4 + has(k.replace(/_(log|stem)$/, '_planks')) >= need);
        if (kind) { const pl = kind.replace(/_(log|stem)$/, '_planks'); if (has(pl) < need) await craft(pl, need - has(pl)); } else await logs(Math.ceil(need / 4));
      }
      const b2 = bestRecipe(item, n - has(item));
      if (b2.score === 0) { try { await craft(item, n - has(item)); } catch (e) { body.check(); problem = e.message; } }
    }
    if (problem && has(item) < n) throw new Error(problem);
    if (has(item) < n) throw new Error(`could not get ${n} ${item} (have ${has(item)})`);
  }

  // ---------- rest ----------
  async function sleepNight() {
    if (body.dim !== 'overworld') throw new Error('beds explode outside the overworld');
    if (body.isDay()) return 'it is day: nothing to sleep through';
    let bed = body.blocks(Object.keys(R.blocksByName).filter((n) => /_bed$/.test(n)), 24, 1)[0];
    if (!bed) { if (!has('bed')) return shelter(); const b = await body.placeNear(body.find('bed').name); bed = b.position; placed.length = 0; }
    await body.near(bed, 2, 30000);
    const mine_ = bed.clone();
    try { await withTimeout(bot.sleep(body.at(bed)), 8000, 'getting into bed'); } catch (e) { if (!/day|possible/.test(e.message)) return shelter(); }
    const t = Date.now();
    while (bot.isSleeping && Date.now() - t < 60000) await body.wait(500);
    const b = body.at(mine_); if (/_bed$/.test(b?.name || '')) await tryDo(async () => { await body.dig(b); await body.collect(6, 5000, { want: 'bed', points: [mine_] }); });
    return body.isDay() ? 'slept until morning' : 'used the bed (spawn point set), but the night goes on';
  }
  async function shelter() {
    if (!body.sealed() && !body.hostiles(22, 8).length) return 'no hostiles nearby: not sheltering';
    if (body.fatalist?.()) return 'hid too long without healing: carrying on instead';
    (body.evadeLog ||= []).push({ t: Date.now(), hp: bot.health });
    let ok = await body.bunker();
    if (!ok) { // the ground here is too hard to dig by hand: move to soft ground and try again
      const soft = body.blocks(['dirt', 'grass_block', 'coarse_dirt', 'podzol', 'sand'], 24, 400).filter((p) => !body.solid(p.offset(0, 1, 0)) && !body.solid(p.offset(0, 2, 0)) && !body.wetNear(p) && body.solid(p.offset(0, -1, 0)))
        .sort((x, y) => x.distanceTo(body.pos) - y.distanceTo(body.pos))[0];
      trace(`shelter: could not dig in here; ${soft ? 'soft ground at ' + soft : 'no soft ground within 24'}`);
      if (soft) { await tryDo(() => body.near(soft.offset(0, 1, 0), 0, 20000)); ok = await body.bunker(); }
    }
    if (!ok) { mem.shelterFailedAt = Date.now(); return 'could not dig in anywhere near: carrying nothing, so carry on rather than stand in the open'; }
    const t = Date.now(); let clearSince = 0;
    while (Date.now() - t < 240000 && !body.fatalist?.() && (body.shieldNow?.() ?? 1) > 0) {
      if (body.hostiles(18, 8).length === 0) { if (!clearSince) clearSince = Date.now(); if (Date.now() - clearSince >= 3000) break; }
      else clearSince = 0;
      if (body.isDay() && (bot.health >= 14 || (bot.food < 18 && !body.foodCount()))) break;
      if (!body.isDay() && Date.now() - t > 120000 && bot.health >= 16 && body.weapon() && body.armor().length >= 2) break;
      await tryDo(() => body.peekAttack?.());
      await body.wait(1000);
    }
    if (ok) { mem.lastShelteredAt = Date.now(); save(); }
    return ok ? `sheltered; health ${Math.round(bot.health)}` : 'hid, but could not seal the hole';
  }

  // ---------- obsidian and portals ----------
  async function fillBucket(kind, nearOnly = false, opts = {}) {
    if (!has('bucket')) await obtain('bucket', 1, 1);
    const farmSafe = !!opts.farmSafe;
    const before = has(`${kind}_bucket`);
    const needMore = () => has(`${kind}_bucket`) <= before;
    // Sources above the head cost the most: the tunnel goes level, so it ended under a pond 5 up with deepslate between,
    // and four tries at that one pond took 3.5 minutes (life #227). Rank them as if further off.
    // One the eye already sees, in reach, first: "did not fill", the cursor on the tuff between, then 18 s "stuck while
    // walking" to the next, about half of each 45 s obsidian (life #232), with a visible source two blocks off.
    const inSight = (p) => { try { const b = body.at(p); return b && p.offset(0.5, 0.5, 0.5).distanceTo(body.pos.offset(0, 1.62, 0)) < 4.4 && bot.canSeeBlock(b); } catch (e) { return false; } };
    const cost = (p) => (inSight(p) ? -100 : 0) + p.distanceTo(body.pos) + 6 * Math.max(0, p.y - body.pos.y - 1);
    const validSrc = (p) => { const b = body.at(p); return b && Number(b.getProperties().level ?? b.metadata) === 0 && /air/.test(body.at(p.offset(0, 1, 0))?.name || '') && (!farmSafe || !opts.allowSource || opts.allowSource(p)); };
    const src = () => body.blocks([kind], 64, 2500).filter(validSrc).sort((a, b) => cost(a) - cost(b))[0];
    let p = src();
    trace(`bucket: looking for a still ${kind} source: ${p ? `found at ${p}` : 'none in view'}`);
    if (!p && (nearOnly || farmSafe)) throw new Error(`no ${kind} in reach`);
    if (!p) p = body.blocks([kind], 96, 3000).find(validSrc) || null;
    if (!p) { if (kind === 'water' && body.underground()) await surface(); p = await explore({ hops: 8, until: src }); }
    if (!p) throw new Error(`found no ${kind}`);
    for (let k = 0; k < 6 && p && needMore(); k++, p = src()) { // another source if one is out of view
      trace(`bucket: try ${k + 1}/6 at ${kind} source ${p} (${Math.round(p.distanceTo(body.pos))} away)`);
      try {
        // Underground the walk to a source 56 blocks off timed out after a minute and the run failed: dig straight there
        // when the walk does not get there quickly.
        // Ten lava sources "did not fill" from 3 away, the cursor each time on the pool's deepslate rim: after a miss, stand at the edge.
        if (!inSight(p)) try { await body.near(p.offset(0, 1, 0), kind === 'lava' ? (k ? 1.6 : 3) : 2, 30000); } catch (err) {
          // Never toward lava: the tunnel to a lava source 6 off opened into the pool and it burned from 4 to dead (life #235).
          body.check(); if (!body.best('pickaxe') || p.distanceTo(body.pos) < 4 || kind === 'lava' || (farmSafe && p.y < body.pos.y - 2)) throw err;
          trace(`bucket: ${err.message}; tunnelling to the source`);
          await tryDo(() => tunnelTo(p.x, p.z, 3));
          if (p.y - body.pos.y > 2.5) throw new Error(`the source is ${Math.round(p.y - body.pos.y)} above the tunnel`);
          await body.near(p.offset(0, 1, 0), kind === 'lava' ? 3 : 2, 30000);
        }
        for (let i = 0; i < 4 && needMore(); i++) {
          await body.gate(); await body.equip(body.find('bucket'));
          await bot.lookAt(p.offset(0.5, [0.9, 0.5, 0.8, 0.2][i], 0.5), true); await sleep(150);
          /* one block of rock between the eye and the water: out of the way with it (never beside lava) */
          if (kind === 'water' && !farmSafe) { const c = bot.blockAtCursor?.(4.5); if (c && !c.position.equals(p) && c.boundingBox === 'block' && c.position.y >= p.y && c.position.distanceTo(p) < 3 && !body.isProtected(c.position) && !body.lavaNear(c.position)) { await tryDo(() => body.dig(c)); T.record('skill.fillBucket.clear', !body.solid(c.position), 0, c.name); await body.equip(body.find('bucket')); await bot.lookAt(p.offset(0.5, 0.8, 0.5), true); await sleep(150); } }
          bot.activateItem(); await body.wait(700);
          if (i === 3 && needMore()) { const e = body.pos.offset(0, 1.62, 0), seen = bot.blockAtCursor(5); trace(`bucket: holding ${bot.heldItem?.name || 'nothing'} (buckets ${has('bucket')}), eye ${e.floored()} ${e.distanceTo(p.offset(0.5, 0.5, 0.5)).toFixed(1)} from the source, pitch ${bot.entity.pitch.toFixed(2)}, cursor on ${seen ? seen.name + ' ' + seen.position : 'nothing'}`); }
        }
      } catch (err) { body.check(); trace(`bucket: ${err.message}`); }
      if (needMore()) { trace(`bucket: source ${p} did not fill; skipping it`); body.blacklist(p, 90000); } else trace(`bucket: filled with ${kind}`);
    }
    if (needMore()) throw new Error(`could not fill the bucket with ${kind}`);
  }
  // Fastest obsidian: water poured on a lava pool turns its whole top layer to obsidian at once. Mine only blocks with
  // solid ground under them and no lava beside them (the drop would burn), always from the pool's edge.
  async function pourOnPool(want) {
    const still = (q) => { const b = body.at(q); return b && Number(b.getProperties().level ?? b.metadata) === 0; };
    // Only lava one deep (solid under it): over a deeper pool the obsidian has lava under it, nothing is safe to mine
    // (20 sources poured on, 0 mined, 50 s lost).
    const srcs = body.blocks(['lava'], 48, 2000).filter((q) => still(q) && body.at(q.offset(0, 1, 0))?.name === 'air' && body.solid(q.offset(0, -1, 0)));
    if (srcs.length < 6) { trace(`obsidian pool: only ${srcs.length} open lava sources in view`); return false; }
    const crowd = (q) => srcs.filter((o) => o.distanceTo(q) < 3.5).length;
    // An edge: solid ground beside a pool source, with room to stand and no lava where the feet go.
    let best = null;
    for (const S of srcs.sort((a, b) => crowd(b) - crowd(a)).slice(0, 40)) {
      for (const [dx, dz] of SIDES) {
        const E = S.offset(dx, 0, dz), K = E.offset(dx, 0, dz); /* the water goes on the rim E, the bot stands behind it on K: the stream pushes it away from the pool */
        const flat = (q) => body.solid(q) && !body.solid(q.offset(0, 1, 0)) && !body.solid(q.offset(0, 2, 0)) && !body.isLava(q.offset(0, 1, 0));
        if (!flat(E) || !flat(K) || SIDES.some(([x, z]) => body.isLava(K.offset(x, 0, z)) || body.isLava(K.offset(x, 1, z)))) continue;
        const score = crowd(S) * 10 - K.distanceTo(body.pos);
        if (!best || score > best.score) best = { S, E, K, score };
      }
    }
    if (!best) { trace('obsidian pool: no dry edge to stand on'); return false; }
    const { S, E, K } = best, W = E.offset(0, 1, 0), at0 = Date.now();
    trace(`obsidian pool: ${crowd(S)} lava sources around ${S}; water on the rim ${E}, standing at ${K.offset(0, 1, 0)}`);
    await body.goto(new goals.GoalBlock(K.x, K.y + 1, K.z), 60000);
    if (!has('water_bucket')) { await fillBucket('water'); await body.goto(new goals.GoalBlock(K.x, K.y + 1, K.z), 60000); }
    await body.equip(body.find('water_bucket'));
    /* Into the lava it replaced one block and turned four, each with lava beside it: 0 to mine, every time. On the rim it runs over the whole top. */
    await bot.lookAt(E.offset(0.5, 1, 0.5), true); await sleep(150);
    { const c = bot.blockAtCursor(4.5); if (!c || !c.position.equals(E) || c.face !== 1) { trace(`obsidian pool: no clear aim at the rim (${c ? c.name + ' ' + c.position : 'nothing'})`); return false; } }
    bot.activateItem(); let n0 = -1; const count = () => body.blocks(['obsidian'], 12, 200).length;
    for (let k = 0; k < 12; k++) { await body.wait(600); const n = count(); if (k > 3 && n === n0) break; n0 = n; }
    /* Take the water back so it can be used again, and the stream dries up before the mining. */
    for (let k = 0; k < 3 && has('bucket') && !has('water_bucket') && body.isWater(W); k++) { await body.equip(body.find('bucket')); await bot.lookAt(W.offset(0.5, 0.4, 0.5), true); await sleep(150); bot.activateItem(); await body.wait(500); }
    for (let k = 0; k < 16 && body.blocks(['water'], 9, 20).some((q) => q.y === W.y); k++) await body.wait(250);
    const safe = (o) => { const below = body.at(o.offset(0, -1, 0)); if (!below || below.boundingBox !== 'block' || body.isLava(o.offset(0, -1, 0))) return false; return !SIDES.some(([x, z]) => body.isLava(o.offset(x, 0, z))); };
    const made = () => body.blocks(['obsidian'], 12, 200).filter((o) => safe(o) && Math.abs(o.y - S.y) <= 1 && !((body.bad?.get(o.toString()) || 0) > Date.now())).sort((p, q) => p.distanceTo(body.pos) - q.distanceTo(body.pos));
    trace(`obsidian pool: ${made().length} of ${count()} obsidian safe to mine, after ${Math.round((Date.now() - at0) / 1000)} s`);
    let got = 0;
    for (let i = 0; i < 20 && has('obsidian') < want; i++) {
      const o = made()[0]; if (!o) break;
      const before = has('obsidian');
      if (o.offset(0.5, 0.5, 0.5).distanceTo(body.pos.offset(0, 1.6, 0)) > 4.2) await tryDo(() => body.goto(new goals.GoalNear(o.x, o.y + 1, o.z, 2), 10000));
      await tryDo(() => body.dig(body.at(o))); await body.wait(300);
      if (has('obsidian') <= before) await tryDo(() => body.goto(new goals.GoalNear(o.x, o.y + 1, o.z, 1), 6000)), await body.collect(3, 2000);
      if (has('obsidian') > before) got++; else body.blacklist(o);
      if (bot.entity.isInLava) break;
    }
    T.record('skill.obsidian.pool', got > 0, Date.now() - at0, `${got} mined`); trace(`obsidian pool: mined ${got}; have ${has('obsidian')}/${want}`);
    if (has('bucket') && !has('water_bucket')) await tryDo(() => fillBucket('water', true));
    return got > 0;
  }
  // Cast obsidian one block at a time in a hole well away from the lava: water stands in hole A, and each bucket of
  // lava emptied into hole B beside it turns to obsidian at once. Never mines over, or stands above, a lava pool.
  let shaft = null; // speedrun.js: straight down a column checked in advance, a block in half a second against three seconds on the stairs
  /* A pool of open lava anywhere in the loaded chunks, with rock over it: down beside it in a straight shaft. */
  async function toPool() {
    if (!shaft || body.dim !== 'overworld' || P().y < -20) return false;
    const t0 = Date.now(), y0 = P().y, seen = body.blocks(['lava'], 110, 4000).filter((q) => q.y < -40 && Number(body.at(q)?.getProperties().level) === 0 && /air/.test(body.at(q.offset(0, 1, 0))?.name || '')), byCell = new Map();
    for (const q of seen) { const k = `${q.x >> 3},${q.y},${q.z >> 3}`, c = byCell.get(k); if (c) c.n++; else byCell.set(k, { q, n: 1 }); }
    const flat = (q) => Math.hypot(q.x - body.pos.x, q.z - body.pos.z), best = [...byCell.values()].filter((c) => c.n >= 6).sort((a, b) => flat(a.q) - flat(b.q) - (a.n - b.n))[0];
    if (best) { trace(`obsidian: a lava pool at ${best.q}, ${Math.round(flat(best.q))} away and ${y0 - best.q.y} down`); if (flat(best.q) > 14) await tryDo(() => body.goto(new goals.GoalNearXZ(best.q.x, best.q.z, 10), 60000)); }
    await tryDo(() => shaft(best ? best.q.y + 2 : -53)); const ok = y0 - P().y > 20; T.record('skill.obsidian.shaft', ok, Date.now() - t0, `${y0} -> ${P().y}`); return ok;
  }
  async function obsidian(n) {
    const want = has('obsidian') + n;
    trace(`obsidian: want ${want}, have ${has('obsidian')}; diamond pickaxe ${has('diamond_pickaxe') ? 'yes' : 'no'}, water bucket ${has('water_bucket') ? 'yes' : 'no'}, buckets ${has('bucket')}`);
    await ensurePick(3);
    const lavaWithin = (p, r) => { for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z++) for (let y = -1; y <= 2; y++) if (body.isLava(p.offset(x, y, z))) return true; return false; };
    const lava = () => body.blocks(['lava'], 40, 1500).find((q) => Number(body.at(q).getProperties().level) === 0 && /air/.test(body.at(q.offset(0, 1, 0))?.name || ''));
    // Loose obsidian with no lava about (ruined portals) is free.
    for (const p of body.blocks(['obsidian'], 24, 12)) { if (has('obsidian') >= want) return; if (!lavaWithin(p, 2)) await tryDo(async () => { await body.dig(body.at(p)); await body.wait(400); await body.collect(5, 4000, { want: 'obsidian', points: [p] }); }); }
    if (has('obsidian') >= want) return;
    // Water fetched from the sea above left it on the sea, where every step down is wet: it drifted 300 blocks east.
    // Back down to where it was before going for the water.
    const home = P().clone();
    const backDown = async () => { if (home.y < P().y - 4 && home.distanceTo(P()) < 60) { trace(`obsidian: back down to ${home} with the water`); await tryDo(() => goTo(home.x, home.y, home.z)); } };
    if (!has('water_bucket')) { trace('obsidian: getting a water bucket for the mould'); await fillBucket('water'); await backDown(); }
    for (let k = 0; k < 3 && has('obsidian') < want; k++) { const r = await tryDo(() => pourOnPool(want)); if (!r) break; }
    if (has('obsidian') >= want) return;
    if (!has('water_bucket')) { await tryDo(() => fillBucket('water')); await backDown(); }
    for (let round = 0; round < 6 && has('obsidian') < want; round++) {
      await body.tidy();
      let q = lava();
      trace(`obsidian round ${round + 1}/6: lava ${q ? `found at ${q}` : `not in view at y ${P().y}; heading down to lava level`}`);
      if (!q && P().y > -20 && await toPool()) { q = lava(); if (q && has('water_bucket')) { await tryDo(() => pourOnPool(want)); if (has('obsidian') >= want) return; q = lava(); } }
      if (!q) { if (P().y > -50) await toY(-53, lava); q = lava() || await stairs(60, 0, lava); }
      if (!q) { trace('obsidian: still no lava pool found this round'); continue; }
      await tryDo(() => body.near(q, 5, 90000));
      /* Lava at y -55 seen from y -23: the mould was built 32 blocks over it, 'no lava in reach' 12 times (speedrun plot 3). Down first, beside the pool. */
      if (q.distanceTo(body.pos) > 9) {
        const d0 = q.distanceTo(body.pos), at = Date.now();
        if (Math.hypot(q.x - body.pos.x, q.z - body.pos.z) < 6) await tryDo(() => stairs(6, 0));
        if (P().y - q.y > 4) await tryDo(() => toY(q.y + 2));
        await tryDo(() => body.near(q, 5, 45000)); const d1 = q.distanceTo(body.pos); T.record('skill.obsidian.toLava', d1 <= 9, Date.now() - at, `${Math.round(d0)} -> ${Math.round(d1)}`);
        if (d1 > 14) { trace(`obsidian: could not get to the lava at ${q} (${Math.round(d1)} away)`); body.blacklist(q, 120000); continue; }
        if (has('water_bucket')) { await tryDo(() => pourOnPool(want)); if (has('obsidian') >= want) return; }
      }
      trace(`obsidian: near lava at ${q}; looking for a safe two-hole mould`);
      let spot = null;
      const c = P();
      for (let r = 1; r <= 9 && !spot; r++) for (let x = -r; x <= r && !spot; x++) for (let z = -r; z <= r && !spot; z++) for (const y of [-1, 0, -2]) {
        if (Math.max(Math.abs(x), Math.abs(z)) !== r) continue;
        const B = c.offset(x, y, z);
        const hole = (p) => body.solid(p) && !/bedrock|obsidian/.test(body.at(p).name) && body.solid(p.offset(0, -1, 0)) && !body.solid(p.offset(0, 1, 0)) && !body.solid(p.offset(0, 2, 0));
        const walled = (p, skip) => SIDES.every(([a, d]) => { const w = p.offset(a, 0, d); return w.equals(skip) || body.solid(w); });
        for (const [dx, dz] of SIDES) {
          const A = B.offset(dx, 0, dz), C = B.offset(-dx, 0, -dz);
          if (hole(A) && hole(B) && body.solid(C) && !body.solid(C.offset(0, 1, 0)) && !body.solid(C.offset(0, 2, 0)) && walled(A, B) && walled(B, A) && !lavaWithin(A, 2) && !lavaWithin(B, 2) && !lavaWithin(C, 2)) { spot = { A, B, stand: C.offset(0, 1, 0) }; break; }
        }
        if (spot) break;
      }
      if (!spot) { log('no safe place to cast obsidian here; moving along'); body.blacklist(q); await tryDo(() => stairs(8, 0)); continue; }
      const { A, B, stand } = spot;
      trace(`obsidian: mould water hole ${A}, lava hole ${B}, standing at ${stand}`);
      const atStand = () => body.goto(new goals.GoalBlock(stand.x, stand.y, stand.z), 45000);
      // Pour only when the crosshair is verifiably inside the mould: a miss puts lava at the bot's own feet.
      const pour = async (bucket, cell) => {
        await atStand();
        for (let k = 0; k < 8 && Math.hypot(body.pos.x - stand.x - 0.5, body.pos.z - stand.z - 0.5) > 0.2; k++) { // stand in the middle
          await bot.lookAt(stand.offset(0.5, 1.6, 0.5), true); bot.setControlState('sneak', true); bot.setControlState('forward', true); await sleep(120); bot.clearControlStates(); await sleep(120);
        }
        await body.gate(); await body.equip(body.find(bucket));
        const ux = Math.sign(A.x - B.x), uz = Math.sign(A.z - B.z);
        for (const push of [0.3, 0.15, 0, 0.4]) {
          await bot.lookAt(cell.offset(0.5 + ux * push, 0, 0.5 + uz * push), true); await sleep(120);
          const hit = bot.blockAtCursor(5);
          if (bucket !== 'bucket' && !(hit && hit.position.equals(cell.offset(0, -1, 0)) && hit.face === 1)) continue;
          bot.activateItem(); await body.wait(900); return;
        }
        throw new Error('no clear aim into the mould');
      };
      // Two buckets: lava goes into hole B, water is poured on top of A beside it and runs onto the lava, and the
      // water is scooped back. Nothing is left standing to go wrong, and no trip for water between casts.
      const buckets = () => has('bucket') + has('water_bucket') + has('lava_bucket');
      if (buckets() >= 2) {
        const W = A.offset(0, 1, 0);
        try {
          await atStand();
          if (body.solid(B)) await body.dig(body.at(B));
          await body.collect(3, 2500);
          trace('obsidian: two buckets: lava into the hole, water on top, water back');
          let bad = 0;
          while (has('obsidian') < want && bad < 4) {
            await body.gate();
            const before = has('obsidian');
            try {
              if (body.solid(B) && body.at(B).name !== 'obsidian') await body.dig(body.at(B));
              if (!has('water_bucket')) await fillBucket('water', true);
              if (body.at(B)?.name !== 'obsidian') {
                if (!body.isLava(B)) { if (!has('lava_bucket')) await fillBucket('lava', true); await pour('lava_bucket', B); }
                if (!body.isLava(B)) throw new Error(`the lava did not land in the hole (it holds ${body.at(B)?.name})`);
                await pour('water_bucket', W); await body.wait(600);
                if (has('bucket') && body.isWater(W)) await tryDo(() => pour('bucket', W));
              }
              trace(`obsidian: hole now holds ${body.at(B)?.name}`);
              // Every other cast took 50 s, not 11: mined while the poured water still ran round its feet (5x slower in
              // water or off the ground). Let it drain first.
              if (body.at(B)?.name === 'obsidian') { for (let i = 0; i < 20 && (bot.entity.isInWater || !bot.entity.onGround); i++) await body.wait(200);
                await body.dig(body.at(B)); await body.wait(500); if (has('obsidian') <= before) await body.collect(5, 5000, { want: 'obsidian', points: [B] }); }
            } catch (err) { body.check(); log(`casting: ${err.message}`); }
            log(`obsidian ${has('obsidian')}/${want}`);
            if (has('obsidian') > before) bad = 0; else { bad++; log(`hole holds ${body.at(B)?.name}, beside it ${body.at(W)?.name}`); }
          }
        } catch (err) { body.check(); log(`casting stopped: ${err.message}`); }
        if (has('bucket') && body.isWater(W)) await tryDo(() => pour('bucket', W));
        if (has('obsidian') < want && !has('water_bucket')) await tryDo(() => fillBucket('water'));
        continue;
      }
      try {
        await atStand();
        await body.dig(body.at(B)); await body.dig(body.at(A)); await body.collect(3, 2500);
        trace('obsidian: holes dug; pouring water');
        await pour('water_bucket', A);
        if (!body.isWater(A)) throw new Error('the water did not land in its hole');
        trace('obsidian: water in place; fetching and pouring lava');
        let bad = 0;
        while (has('obsidian') < want && bad < 5) {
          await body.gate();
          const before = has('obsidian');
          try {
            if (!has('lava_bucket')) await fillBucket('lava', true);
            trace('obsidian: pouring lava into the mould');
            await pour('lava_bucket', B);
            trace(`obsidian: mould now holds ${body.at(B)?.name}`);
            if (body.at(B)?.name === 'obsidian') { await body.dig(body.at(B)); await body.wait(500); if (has('obsidian') <= before) await body.collect(5, 5000, { want: 'obsidian', points: [B] }); }
          } catch (err) { body.check(); log(`casting: ${err.message}`); }
          log(`obsidian ${has('obsidian')}/${want}`);
          if (has('obsidian') > before) bad = 0; else { bad++; log(`mould holds ${body.at(B)?.name}, water hole holds ${body.at(A)?.name}`); if (body.isLava(B)) throw new Error('lava stayed in the mould'); }
        }
        if (has('bucket') && body.isWater(A)) { await tryDo(() => pour('bucket', A)); }
      } catch (err) { body.check(); log(`casting stopped: ${err.message}`); }
      if (has('obsidian') < want && !has('water_bucket')) { if (body.isWater(A) && has('bucket')) await tryDo(() => pour('bucket', A)); if (!has('water_bucket')) await fillBucket('water'); }
    }
    trace(`obsidian: finished with ${has('obsidian')}/${want}`);
    if (has('obsidian') < want) throw new Error(`made ${has('obsidian')} of ${want} obsidian`);
  }
  async function changeDim(p, ms = 25000) { // walk into a portal block and wait for the world to change
    const from = body.dim;
    // Mobs chasing it come through the portal too: four zombies followed it and knocked it into Nether lava.
    // Let the reflexes deal with them (up to 30 s) before stepping in.
    // 10 blocks was not enough: two zombies 10-16 off walked in behind it during the 4 s in the portal and took it
    // from 20 health to dead 5 s after arriving. Clear 16 blocks first, and step out if one closes in while waiting.
    // Just arrived through it, still standing in it: the game sends nobody back until they have stepped out once ("standing
    // in the portal did nothing" twice, and it went on to the fortress unfed and died). Out first, then in.
    if (/nether_portal/.test(body.at(body.pos.floored())?.name || '') || /nether_portal/.test(body.at(body.pos.floored().offset(0, 1, 0))?.name || '')) {
      const out = SIDES.map(([dx, dz]) => p.offset(dx * 2, 0, dz * 2)).find((c) => !body.solid(c) && !body.solid(c.offset(0, 1, 0)) && body.solid(c.offset(0, -1, 0)));
      if (out) { trace(`portal: stepping out to ${out} before going back in`); try { await body.goto(new goals.GoalBlock(out.x, out.y, out.z), 6000); } catch (e) { body.check(); } await body.wait(1500); }
    }
    // The end portal takes at a touch and its room has a silverfish spawner that never runs dry: stepping out to fight them
    // went on for a minute and ended in the room's lava. Straight in, whatever follows.
    if (body.at(p)?.name === 'end_portal') {
      const t0 = Date.now(), was = body.noReflexFight, mid = p.offset(0.5, 0, 0.5); body.noReflexFight = true;
      try {
        for (let k = 0; k < 5 && body.dim === from; k++) {
          try { await body.goto(new goals.GoalNear(p.x, p.y, p.z, 1), 9000); } catch (e) { body.check(); }
          if (body.dim !== from || Math.hypot(mid.x - body.pos.x, mid.z - body.pos.z) > 4) continue;
          for (const s0 = Date.now(); Date.now() - s0 < 3000 && body.dim === from;) { await bot.lookAt(mid.offset(0, 1, 0), true); bot.setControlState('forward', true); bot.setControlState('jump', !!bot.entity.isCollidedHorizontally); await sleep(50); }
          bot.clearControlStates(); await body.wait(300);
        }
      } finally { bot.clearControlStates(); body.noReflexFight = was; T.record('skill.portal.end', body.dim !== from, Date.now() - t0, `hp ${Math.round(bot.health)}`); }
    }
    for (let tries = 0; tries < 4 && body.dim === from; tries++) {
      // Armed and healthy: go and end it. Waiting for a skeleton to leave was 30 s of being shot at, three times (life #705).
      // Going home nothing that follows matters: chasing a magma cube from the portal took it off its own bridge into lava.
      const home = from === 'the_nether';
      for (let k = 0; k < 3 && !home && body.weapon() && bot.health >= 13; k++) {
        const m = body.hostiles(16, 5).filter((e) => !/creeper|enderman|ghast|warden|blaze/.test(e.name)).sort((a, b) => a.position.distanceTo(body.pos) - b.position.distanceTo(body.pos))[0];
        if (!m || body.hostiles(16, 5).length > 3) break;
        const t0 = Date.now(), hp0 = bot.health; let won = false;
        try { won = await body.fight(m, { ms: 12000, flee: 9, leash: 18 }); } catch (_) { body.check(); }
        T.record('skill.portal.clear', !!won, Date.now() - t0, `${m.name} hp ${Math.round(hp0)}->${Math.round(bot.health)}`);
        if (!won) break;
      }
      for (let i = 0; i < 60 && !home && body.hostiles(16).length; i++) { if (i === 0) trace(`portal: ${body.hostiles(16).map((m) => m.name).join(',')} close by; not stepping in with them`); await body.wait(500); await body.gate(); }
      const beside = from === 'the_nether' && besidePortal(body.cell()) && body.pos.distanceTo(p.offset(0.5, 0, 0.5)) < 1.8; // often on blocks of its own over lava: in by hand, crouched
      if (beside) { try { bot.setControlState('sneak', true); for (const s0 = Date.now(); Date.now() - s0 < 4000 && body.dim === from && body.pos.distanceTo(p.offset(0.5, 0, 0.5)) > 0.4;) { await bot.lookAt(p.offset(0.5, 1, 0.5), true); bot.setControlState('forward', true); await sleep(50); } } finally { bot.setControlState('forward', false); } }
      else try { await body.goto(new goals.GoalBlock(p.x, p.y, p.z), 30000); } catch (e) { body.check(); }
      let followed = false; const t = Date.now(); // from here: the wait for mobs used to eat the time for standing in it
      while (body.dim === from && Date.now() - t < ms) {
        if (!home && body.hostiles(6).length && tries < 3) { followed = true; break; }
        if (body.pos.distanceTo(p.offset(0.5, 0, 0.5)) > 0.7) { await bot.lookAt(p.offset(0.5, 1, 0.5), true); bot.setControlState('forward', true); await sleep(250); bot.setControlState('forward', false); }
        await body.wait(400);
      }
      bot.clearControlStates();
      if (!followed) break;
      trace(`portal: ${body.hostiles(6).map((m) => m.name).join(',')} coming in with us; stepping out to deal with them`);
      const out = SIDES.map(([dx, dz]) => p.offset(dx * 3, 0, dz * 3)).find((c) => !body.solid(c) && body.solid(c.offset(0, -1, 0))) || p.offset(3, 0, 0);
      try { await body.goto(new goals.GoalNear(out.x, out.y, out.z, 1), 5000); } catch (e) { body.check(); }
      await body.wait(1500); await body.gate();
    }
    bot.clearControlStates();
    if (body.dim === from) throw new Error('standing in the portal did nothing');
    await body.wait(4000);
    return body.dim;
  }
  // Block by block, crouched, digging and placing as it goes: the last stretch over ground the pathfinder will not cross.
  // It may not place blocks in the Nether, so from a one-block ledge eight blocks off the portal it said 'no path' in 0 s,
  // was sent exploring with 8 blaze rods, and walked into lava (life #735).
  async function creepRoute(c0, done, to, banned, dear = null) {
    const key = (p) => `${p.x},${p.y},${p.z}`, memo = new Map(), glance = (p) => { const k = key(p); let v = memo.get(k); if (!v) { const b = body.at(p), n = b?.name || ''; memo.set(k, v = { none: !b, solid: body.solid(p), lava: body.isLava(p), hot: /^(fire|soul_fire|magma_block|campfire|soul_campfire|wither_rose|sweet_berry_bush|cactus)$/.test(n), fixed: /bedrock|obsidian|portal|chest|spawner|barrel|reinforced/.test(n), wet: /water/.test(n) }); } return v; };
    const nearLava = (p) => [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]].some(([x, y, z]) => glance(p.offset(x, y, z)).lava);
    const blocks = body.items().filter((i) => FILLER.includes(i.name)).reduce((a, i) => a + i.count, 0);
    const clear = (cells, out) => { let cost = 0; for (const w of cells) { const g = glance(w); if (g.none || g.lava || g.wet || g.hot) return null; if (g.solid) { if (g.fixed || nearLava(w) || body.isProtected(w)) return null; out.dig.push(w); cost += 1.2; } } return cost; };
    const ground = (p) => { const g = glance(p); return g.solid && !g.hot; };
    const step = (c, [dx, dz], dy, left) => {
      const q = c.offset(dx, dy, dz), side = c.offset(dx, 0, dz), out = { q, dy, dig: [], place: [], undig: null };
      const cells = dy < 0 ? [side.offset(0, 1, 0), side, q] : dy > 0 ? [c.offset(0, 2, 0), q.offset(0, 1, 0), q] : [q.offset(0, 1, 0), q];
      let cost = clear(cells, out); if (cost === null) return null; cost += 1;
      const fl = q.offset(0, -1, 0), g = glance(fl); if (g.none || (g.solid && g.hot)) return null;
      if (!ground(fl)) {
        const held = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]].some(([x, y, z]) => ground(fl.offset(x, y, z)));
        if (dy > 0) { if (!held && !ground(side.offset(0, -1, 0))) { out.place.push(side.offset(0, -1, 0)); cost += 1.5; } }
        else if (dy < 0 && !held && !glance(q).solid) { out.place.push(q); out.undig = q; cost += 3; } // hang one beside the floor, one under it, take the first away
        out.place.push(fl); cost += 1.5;
      }
      if (out.place.length > left) return null;
      if (nearLava(q)) cost += 4;
      if (dear) cost += dear(q);
      return { ...out, cost };
    };
    const h = (p) => 1.6 * (Math.abs(p.x - to.x) + Math.abs(p.z - to.z)) + 0.8 * Math.abs(p.y - to.y);
    const open = [{ p: c0, left: blocks - 2, g: 0, f: h(c0), from: null, s: null }], best = new Map([[key(c0), 0]]); let near = open[0], n = 0;
    const back = (e) => { const r = []; for (; e.from; e = e.from) r.unshift(e.s); return r; };
    while (open.length && n++ < 4000) {
      if (n % 150 === 0) { await new Promise((r) => setImmediate(r)); body.check(); } // the other bots live in this process too
      let top = open[0]; const last = open.pop(); if (open.length) { let i = 0; for (;;) { let k = 2 * i + 1; if (k >= open.length) break; if (k + 1 < open.length && open[k + 1].f < open[k].f) k++; if (open[k].f >= last.f) break; open[i] = open[k]; i = k; } open[i] = last; }
      if (top.g > best.get(key(top.p))) continue;
      if (done(top.p)) return { steps: back(top), whole: true, seen: n };
      if (h(top.p) < h(near.p)) near = top;
      for (const d of SIDES) for (const dy of [0, 1, -1]) {
        const s = step(top.p, d, dy, top.left); if (!s) continue;
        const k = key(s.q), g = top.g + s.cost + (top.s && (top.s.q.x - top.from.p.x !== d[0] || top.s.q.z - top.from.p.z !== d[1]) ? 0.15 : 0) /* straight runs go at a walk */; if (banned.has(`${key(top.p)}>${k}`) || g >= (best.get(k) ?? Infinity)) continue;
        best.set(k, g); const e = { p: s.q, left: top.left - s.place.length, g, f: g + h(s.q), from: top, s }; let i = open.push(e) - 1;
        while (i > 0 && open[(i - 1) >> 1].f > e.f) { open[i] = open[(i - 1) >> 1]; i = (i - 1) >> 1; } open[i] = e;
      }
    }
    return h(near.p) < h(c0) - 3 ? { steps: back(near), whole: false, seen: n, h: h(near.p) } : null;
  }
  // walled: shut in again after every step, healing in there when low. Blazes about: 14 steps of it cost nothing, a walk 15 health.
  async function creep(done, to, ms = 120000, { walled = false, dear = null } = {}) {
    const was = body.noReflexFight; if (walled) body.noReflexFight = true;
    const shut = async () => {
      if (!walled) return; body.blazeSwordUntil = Date.now() + 20000; if (!body.hostiles(18).length) return;
      // One in the gap cannot be walled out: hit it. Walking on with the cell open was 20 to dead in 9 s (arena --chest).
      for (const z0 = Date.now(); !body.sealed() && bot.health > 0 && Date.now() - z0 < 12000;) {
        body.check(); await tryDo(() => body.wallIn('creep cell')); if (body.sealed()) break;
        const e = body.hostiles(5).filter((x) => /^(blaze|wither_skeleton|skeleton|magma_cube)$/.test(x.name) && body.mobReachInfo(x).eyeSurfD <= 2.95).sort((x, y) => x.position.distanceTo(body.pos) - y.position.distanceTo(body.pos))[0];
        if (e) await tryDo(() => body.fight(e, { ms: 1300, flee: 0, leash: 2, commit: true, hold: true })); else await body.wait(60);
      }
      for (const h0 = Date.now(); body.sealed() && bot.health < 14 && Date.now() - h0 < 40000;) { body.check(); body.blazeSwordUntil = Date.now() + 20000; if (bot.food < 20 && body.foodCount()) await tryDo(() => body.eat()); else if (bot.food < 18) break; else await body.wait(400); }
    };
    const t0 = Date.now(), banned = new Set(), c0 = body.cell(); let bad = 0, n = 0, bestH = Infinity, bestN = Infinity, why = 'no route';
    const wide = (q) => Math.max(Math.abs(body.pos.x - q.x - 0.5), Math.abs(body.pos.z - q.z - 0.5));
    const go = async (c, s) => {
      const q = s.q, fl = q.offset(0, -1, 0);
      bot.setControlState('sneak', true);
      for (const w of s.place.filter((w) => !w.equals(fl) || !s.dig.some((d) => d.equals(w)))) { if (body.solid(w)) continue; bot.setControlState('sneak', true); await body.rawPlace(w); if (!body.solid(w)) { why = `place: ${body.placeErr}`; return false; } }
      const room = s.dy < 0 ? [q.offset(0, 2, 0), q.offset(0, 1, 0), q] : s.dy > 0 ? [c.offset(0, 2, 0), q.offset(0, 1, 0), q] : [q.offset(0, 1, 0), q]; // its own walls stand in the way since the route was made
      for (const w of room) { if (body.solid(w) && !w.equals(s.undig || c0.offset(0, -999, 0)) && s.dig.some((d) => d.equals(w)) && body.lavaNear(w)) { why = 'lava behind it now'; return false; } for (let k = 0; k < 4 && body.solid(w); k++) { await tryDo(() => body.dig(body.at(w), { force: true })); await sleep(60); } bot.setControlState('sneak', true); }
      if (!body.solid(fl) || body.solid(q) || body.solid(q.offset(0, 1, 0)) || body.isLava(q) || body.isLava(q.offset(0, 1, 0))) { why = 'cell not ready'; return false; }
      if (!body.cell().equals(c)) { why = 'moved off'; return false; }
      bot.pathfinder.setGoal(null); let at = 0; const y0 = body.pos.y; // on a chest it stands an eighth lower than the cell
      // On every physics tick, not every turn of a loop: a stall of the process walked it over the landing of a step down, 18 blocks into lava (life #748).
      let live = true; const drive = () => {
        if (!live || body.cancelled || body.ended || body.fighting) return; if (at || (body.cell().equals(q) && bot.entity.onGround && wide(q) < 0.22)) { at = 1; bot.setControlState('forward', false); bot.setControlState('jump', false); bot.setControlState('sneak', true); return; }
        bot.look(Math.atan2(-(q.x + 0.5 - body.pos.x), -(q.z + 0.5 - body.pos.z)), 0, true)?.catch?.(() => {});
        // Crouched it will not step down, and at a walk it sails over a one-block landing: crouched to the very edge, then let go.
        bot.setControlState('sneak', !(s.dy < 0 && body.pos.y > y0 - 0.1 && wide(q) < 0.29));
        bot.setControlState('jump', s.dy > 0 && body.pos.y < q.y - 0.05);
        bot.setControlState('forward', bot.entity.onGround || s.dy > 0 || wide(q) > 0.15);
      };
      bot.on('physicsTick', drive);
      try {
        for (const s0 = Date.now(); Date.now() - s0 < 2600 && bot.health > 0 && !at;) { if (body.cancelled || body.ended) break; await sleep(25); }
      } finally { live = false; bot.removeListener('physicsTick', drive); bot.setControlState('forward', false); bot.setControlState('jump', false); bot.setControlState('sneak', true); }
      if (!at && body.cell().equals(q)) await body.centre(900, true);
      if (!body.cell().equals(q) || !bot.entity.onGround || wide(q) > 0.3 || bot.entity.isInLava) { why = `step ended at ${body.cell().minus(c)} for ${q.minus(c)}`; return false; }
      return true;
    };
    let ok = false;
    try {
      while (Date.now() - t0 < ms && bad < 8 && bot.health > 0) {
        body.check(); await body.gate(); if (done(body.cell())) { ok = true; break; }
        bot.setControlState('sneak', true); await footing(); bot.setControlState('sneak', true); await body.centre(900, true); const c = body.cell(), r = await creepRoute(c, done, to, banned, dear); if (!r) { why = `no route (${why})`; break; }
        if (!r.whole && r.h > bestH - 2 && r.steps.length > bestN - 5) { why = `no nearer than ${Math.round(bestH)}`; break; } if (!r.whole) { bestH = r.h; bestN = r.steps.length; } // half routes must gain, or it goes to and fro
        if (n === 0) await shut();
        if (n === 0) trace(`creep: ${r.steps.length} steps ${r.whole ? 'to' : 'toward'} ${to.x},${to.y},${to.z} from ${c}, ${r.steps.reduce((a, s) => a + s.place.length, 0)} blocks to place`);
        let at = c;
        const part = r.steps.slice(0, r.whole ? 40 : 60); let skip = 0;
        for (const s of part) {
          if (skip-- > 0) continue; skip = 0;
          body.check(); await body.gate(); if (!body.cell().equals(at)) break;
          if (!walled && s.dy === 0) { // three or more straight on with nothing to dig: at a walk
            const i0 = part.indexOf(s), d = s.q.minus(at), run = []; for (let i = i0; i < part.length; i++) { const x = part[i], from = i > i0 ? part[i - 1].q : at; if (x.dy !== 0 || x.dig.length || !x.q.minus(from).equals(d) || x.place.some((w) => !w.equals(x.q.offset(0, -1, 0))) || !open2(x.q) || !floorOk(x.q)) break; run.push(x.q); }
            if (run.length >= 3 && !body.hostiles(6).some((e) => e.name !== 'ghast')) { const went = await dash(run); if (went > 0 && body.cell().equals(run[Math.min(went, run.length) - 1])) { n += went; at = body.cell(); bad = Math.max(0, bad - 0.5); skip = went - 1; body.lastWorkAt = Date.now(); if (went < run.length) break; continue; } if (!body.cell().equals(at)) break; }
          }
          if (await go(at, s)) { n++; at = s.q; bad = Math.max(0, bad - 0.5); body.lastWorkAt = Date.now(); await shut(); } else { trace(`creep: ${why}: ${s.dy < 0 ? 'down' : s.dy > 0 ? 'up' : 'level'} step at ${at}, health ${Math.round(bot.health)}, at ${body.pos}`); bad++; banned.add(`${at.x},${at.y},${at.z}>${s.q.x},${s.q.y},${s.q.z}`); break; }
        }
        await sleep(20);
      }
    } finally { bot.clearControlStates(); body.noReflexFight = was; if (ok) await tryDo(() => body.centre()); T.record('skill.creep.steps', ok, Date.now() - t0, ok ? '' : why.replace(/-?\d+/g, 'N')); }
    trace(`creep: ${ok ? 'there' : `gave up (${why})`} after ${n} steps in ${Math.round((Date.now() - t0) / 1000)}s, ${c0} -> ${P()}`);
    if (!ok) throw new Error(`could not creep there: ${why}`);
    return true;
  }
  // Nether side: any portal goes home. The one asked for first, then the others about, each on foot and by hand.
  async function reachPortal(p, known) {
    const base = (q) => { q = q.clone(); while (portalAt(q.offset(0, -1, 0))) q = q.offset(0, -1, 0); return q; }, list = [base(p)];
    for (const q of [...body.blocks(['nether_portal'], 64, 40).map(base), ...(known ? [new Vec3(known.x, known.y, known.z)] : [])]) if (!list.some((x) => x.distanceTo(q) < 4)) list.push(q);
    let err = null; const t0 = Date.now(), late = () => Date.now() - t0 > 480000; // the whole step is stopped at 20 min
    for (const q of list.slice(0, 4)) {
      const off = () => Math.hypot(q.x - body.pos.x, q.y - body.pos.y, q.z - body.pos.z), by = (c) => (portalAt(q) ? besidePortal(c) && c.distanceTo(q) < 4 : c.distanceTo(q) <= 2);
      for (let k = 0; k < 3 && !late(); k++) {
        if (off() < 20 && !body.blocks(['nether_portal'], 24, 40).some((x) => x.distanceTo(q) < 6)) { err = new Error(`the portal at ${q} is gone`); break; }
        if (by(body.cell()) || portalAt(body.cell())) { T.record('skill.portal.reach', true, Date.now() - t0, `${k} tries`); return portalAt(q) ? q : base(body.blocks(['nether_portal'], 8, 1)[0] || q); }
        if (off() > 24 && body.best('pickaxe')) await tryDo(() => tunnelTo(q.x, q.z, 12));
        if (off() > 24 || k === 1) { try { await body.near(q, 2, 45000); } catch (e) { body.check(); err = e; } }
        if (!by(body.cell()) && off() < 48) { try { await creep(by, q, 120000); } catch (e) { body.check(); err = e; } }
      }
      trace(`portal: could not get to the one at ${q} (${err?.message || ''}); ${list.length} known here`);
    }
    T.record('skill.portal.reach', false, Date.now() - t0, `${list.length} portals`);
    throw err || new Error('no way to a portal');
  }
  const portalAt = (q) => /nether_portal/.test(body.at(q)?.name || ''), besidePortal = (c) => !portalAt(c) && SIDES.some(([x, z]) => portalAt(c.offset(x, 0, z)) && !portalAt(c.offset(x, -1, z))); // its bottom row: that one has a floor
  async function usePortal(fast = false) {
    body.phase = 'using portal';
    const from = body.dim, key = from === 'the_nether' ? 'nether_side_portal' : 'overworld_portal';
    if (from === 'overworld' && !fast && bot.health < 10 && bot.food >= 18) {
      for (let i = 0; i < 20 && bot.health < 10 && bot.food >= 18; i++) await body.wait(1000);
    }
    if (from === 'overworld' && !fast && (bot.health < 10 || (bot.food < 8 && !body.foodCount()))) {
      const foodUnavailable = T.culled('step.obtain:food') || (mem.foodFailAt && Date.now() - mem.foodFailAt < 1800000);
      if (foodUnavailable && (bot.health >= 10 || (bot.health >= 5 && body.armor().some((a) => /_chestplate$/.test(a))))) {
        trace('portal: food unavailable, but armoured or healthy; proceeding to the Nether');
      } else {
        throw new Error(foodUnavailable
          ? `not ready for the Nether: health ${Math.round(bot.health)}/20 and ${body.foodCount()} food; grab bread at spawn (grab_food) or stash gear`
          : `not ready for the Nether: health ${Math.round(bot.health)}/20 and ${body.foodCount()} food; get food (obtain food) and heal first`);
      }
    }
    if (from === 'the_nether' && mem.places?.blaze_spawner) await quitRoom(mem.places.blaze_spawner);
    let p = body.blocks(['nether_portal'], 64, 1)[0];
    const known = mem.places?.[key];
    const canBuild = from === 'overworld' && has('obsidian') >= 10 && has('flint_and_steel');
    if (!p && known && known.dim === from && !(canBuild && Math.hypot(known.x - body.pos.x, known.z - body.pos.z) > 48)) {
      if (from === 'the_nether' && body.best('pickaxe') && Math.hypot(known.x - body.pos.x, known.z - body.pos.z) > 16) {
        if (Math.abs(P().y - known.y) > 3) await tryDo(() => toY(known.y));
        await tryDo(() => tunnelTo(known.x, known.z, 4));
        // Four from the portal and three below it, the climb to its level walked 20 blocks off (life #735): in sight, creep.
        if (Math.abs(P().y - known.y) > 2 && !body.blocks(['nether_portal'], 24, 1)[0]) await tryDo(() => toY(known.y));
      }
      if (!body.blocks(['nether_portal'], 32, 1)[0]) await goTo(known.x, known.y, known.z);
      p = body.blocks(['nether_portal'], 32, 1)[0];
    }
    // A ghast's shot puts a portal out: back at it with 4 rods, 11 obsidian, iron and flint in the pack it said 'no portal
    // known here' and went back to the blazes without food (life #738).
    if (!p && from === 'the_nether') { await relight(known?.dim === from ? new Vec3(known.x, known.y, known.z) : body.pos); p = body.blocks(['nether_portal'], 24, 1)[0]; }
    if (!p) { if (from !== 'overworld') throw new Error('no portal known here'); await buildPortal(); p = body.blocks(['nether_portal'], 16, 1)[0]; }
    if (body.isLava(p)) throw new Error('portal is in lava');
    while (/nether_portal/.test(body.at(p.offset(0, -1, 0))?.name || '')) p = p.offset(0, -1, 0);
    if (from === 'the_nether') p = await reachPortal(p, known?.dim === from ? known : null);
    mark(key, p);
    await body.near(p, 2, 60000);
    trace(`portal: walking into the portal at ${p}`);
    const now = await changeDim(p);
    mark(now === 'the_nether' ? 'nether_side_portal' : 'overworld_portal', body.pos);
    return `now in ${now} at ${P()}`;
  }
  const byCage = (sp) => (q) => { const h = Math.hypot(q.x - sp.x, q.z - sp.z); return Math.abs(q.y - sp.y) > 4 || h > 5 ? 0 : (6 - h) * 2.5; }; // round the spawner, through the rock, not past it
  // Away from the blazes behind walls, whoever sends it: with 11 rods and 6 health it stood boxed in for 7 minutes while the
  // cover reflex broke off every walk to the portal, and died there (life #738).
  async function quitRoom(sp) {
    const flat = (c) => Math.hypot(c.x - sp.x, c.z - sp.z), h0 = bot.health, c = body.cell();
    if (body.dim !== 'the_nether' || flat(c) > 14 || !body.mob(/^blaze$/, 16)) return;
    const home = mem.places?.nether_side_portal, l = Math.hypot((home?.x ?? c.x) - sp.x, (home?.z ?? c.z) - sp.z) || 1, ux = ((home?.x ?? c.x + 1) - sp.x) / l, uz = ((home?.z ?? c.z) - sp.z) / l;
    const ok = await tryDo(() => creep((q) => flat(q) >= 17, new Vec3(Math.round(sp.x + ux * 20), c.y, Math.round(sp.z + uz * 20)), 200000, { walled: true, dear: byCage(sp) }));
    if (!ok || flat(body.cell()) < 17) T.record('skill.blaze.quit', false, 0, `${Math.round(flat(body.cell()))} from the spawner`);
    if (!ok || flat(body.cell()) < 17) throw new Error(`could not get clear of the blaze spawner (${Math.round(flat(body.cell()))} blocks away); retrying under cover`);
    T.record('skill.blaze.quit', !!ok, 0, `hp ${Math.round(h0)}->${Math.round(bot.health)}`); trace(`blaze: walked off behind walls: ${ok ? 'out' : 'not out'}, ${Math.round(flat(body.cell()))} from the spawner, health ${Math.round(h0)}->${Math.round(bot.health)}`);
  }
  // Chests of earlier lives in the room itself, by the same walk: life #738 left 11 rods in one, all that is needed.
  async function roomChests(n, sp) {
    const list = (mem.rodGraves || []).filter((g) => g.dim === 'the_nether' && !g.done && g.rods >= 3 && (g.tries || 0) < 3 && Math.hypot(g.x - sp.x, g.z - sp.z) <= 12).sort((a, b) => b.rods - a.rods);
    for (const g of list) {
      if (has('blaze_rod') >= n || bot.health <= 0) break;
      const gp = new Vec3(g.x, g.y, g.z), p = body.blocks(['chest'], 40, 120).filter((q) => q.distanceTo(gp) <= 3.5).sort((a, b) => a.distanceTo(gp) - b.distanceTo(gp))[0];
      if (!p) { trace(`blaze: no chest of life #${g.life} by ${gp}`); g.done = true; save(); continue; }
      const t0 = Date.now(), r0 = has('blaze_rod'), deaths0 = body.deaths; let cut = true; g.tries = (g.tries || 0) + 1; save();
      trace(`blaze: life #${g.life} left ${g.rods} rods at ${p}; to it behind walls`);
      const by = (c) => (c.x === p.x && c.z === p.z ? c.y === p.y + 1 : Math.abs(c.x - p.x) + Math.abs(c.z - p.z) === 1 && (c.y === p.y || c.y === p.y - 1));
      try {
        await tryDo(() => creep(by, p, 300000, { walled: true, dear: byCage(sp) }));
        if (by(body.cell())) {
          const lid = p.offset(0, 1, 0), own = lid.x === body.cell().x && lid.z === body.cell().z; // a chest under a block does not open
          for (let k = 0; k < 3 && has('blaze_rod') === r0; k++) { if (!own && body.solid(lid)) await tryDo(() => body.dig(body.at(lid), { force: true })); openedGraves.delete(p.toString()); await tryDo(() => lootGraves(3)); }
          await tryDo(() => body.wallIn('creep cell'));
        }
        cut = false; if (by(body.cell())) g.done = true;
      } finally { if (cut && body.deaths === deaths0) g.tries--; save(); }
      T.record('skill.blaze.roomChest', has('blaze_rod') > r0, Date.now() - t0, `hp ${Math.round(bot.health)}`);
      trace(`blaze: life #${g.life}'s chest: rods ${r0}->${has('blaze_rod')} in ${Math.round((Date.now() - t0) / 1000)}s, health ${Math.round(bot.health)}`);
    }
  }
  const frameCells = (o, [ax, az]) => { const c = (i, h) => o.offset(ax * i, h, az * i); return { ring: [c(1, 0), c(2, 0), c(0, 1), c(0, 2), c(0, 3), c(3, 1), c(3, 2), c(3, 3), c(1, 4), c(2, 4)], hole: [1, 2].flatMap((i) => [1, 2, 3].map((h) => c(i, h))) }; };
  async function relight(near) { // the frame that stands there, mended and lit; or a new one from what it carries
    const t0 = Date.now(), ob = (q) => body.at(q)?.name === 'obsidian'; let best = null;
    for (const q of body.blocks(['obsidian'], 40, 60).filter((x) => x.distanceTo(near) < 24)) for (const ax of [[1, 0], [0, 1]]) for (const i of [1, 2]) {
      const o = q.offset(-ax[0] * i, 0, -ax[1] * i), { ring } = frameCells(o, ax), miss = ring.filter((x) => !ob(x)); if (!best || miss.length < best.miss.length) best = { o, ax, miss };
    }
    trace(`portal: out here; ${best ? `a frame at ${best.o} lacks ${best.miss.length}` : 'no frame'}; obsidian ${has('obsidian')}, flint and steel ${has('flint_and_steel')}, iron ${has('iron_ingot')}, flint ${has('flint')}`);
    if (!has('flint_and_steel')) { if (!has('iron_ingot') || !has('flint')) { T.record('skill.portal.relight', false, 0, 'nothing to light it'); throw new Error('the portal is out and there is nothing to light it with'); } await obtain('flint_and_steel', 1); }
    if (!best || best.miss.length > Math.min(5, has('obsidian'))) { if (has('obsidian') < 10) { T.record('skill.portal.relight', false, 0, 'no obsidian'); throw new Error('the portal is out and there is no obsidian to mend it'); } const r = await buildPortal(); T.record('skill.portal.relight', true, Date.now() - t0, 'new frame'); return r; }
    const { hole } = frameCells(best.o, best.ax), side = [best.ax[1], best.ax[0]], front = (c) => !hole.some((h) => h.equals(c)) && [1, -1].some((k) => [1, 2].some((i) => c.equals(best.o.offset(best.ax[0] * i + side[0] * k, 1, best.ax[1] * i + side[1] * k))));
    if (!front(body.cell())) await creep(front, best.o.offset(best.ax[0], 1, best.ax[1]), 90000);
    for (const q of best.miss) await tryDo(() => body.placeAt(q, 'obsidian'));
    for (const q of hole) if (body.solid(q)) await tryDo(() => body.dig(body.at(q), { force: true }));
    for (let t = 0; t < 4 && !body.blocks(['nether_portal'], 12, 1).length; t++) {
      const base = best.o.offset(best.ax[0] * (1 + (t % 2)), 0, best.ax[1] * (1 + (t % 2)));
      await body.equip(body.find('flint_and_steel')); await bot.lookAt(base.offset(0.5, 1, 0.5), true);
      try { await withTimeout(bot.activateBlock(body.at(base), new Vec3(0, 1, 0)), 4000, 'lighting'); } catch (_) {}
      await body.wait(900);
    }
    const lit = body.blocks(['nether_portal'], 12, 1).length > 0; T.record('skill.portal.relight', lit, Date.now() - t0, `${best.miss.length} mended`);
    trace(`portal: ${lit ? 'lit again' : 'would not light'} at ${best.o}`); if (!lit) throw new Error('the portal would not light');
  }
  async function buildPortal() {
    if (body.dim !== 'overworld' && has('obsidian') < 10) throw new Error('build the portal in the overworld');
    trace(`portal: have ${has('obsidian')} obsidian, flint and steel ${has('flint_and_steel') ? 'yes' : 'no'}`);
    await obtain('obsidian', 10); await obtain('flint_and_steel', 1);
    const fill = FILLER.find((x) => has(x) >= 8) || 'cobblestone';
    if (has(fill) < 8) await obtain('cobblestone', 12);
    // A spot whose 4 base cells and the row in front have solid ground and no liquid in the way.
    const c = P(); let o = null;
    for (let r = 2; r <= 8 && !o; r++) for (let x = -r; x <= r && !o; x++) for (let z = -r; z <= r && !o; z++) for (const y of [0, -1, 1]) {
      const b = c.offset(x, y, z); let ok = true;
      for (let i = 0; i < 4 && ok; i++) for (let k = 0; k <= 2 && ok; k++) {
        if (!body.solid(b.offset(i, -1, k))) ok = false;
        for (let h = 0; h < 5 && ok; h++) { const n = body.at(b.offset(i, h, k))?.name || 'x'; if (/water|lava|bedrock|chest|^x$/.test(n)) ok = false; if (body.solid(b.offset(i, h, k)) && body.underground() === false && h > 0 && !/leaves|log|grass|dirt|stone/.test(n)) ok = false; }
      }
      if (ok) { o = b; break; }
    }
    if (!o) { trace('portal: no flat clear 4x3 spot within 8 blocks; moving'); if (body.dim === 'overworld') await explore({ hops: 1, step: 24 }); else await tryDo(() => stairs(6, 0)); throw new Error('no flat spot for a portal here; moved on'); }
    trace(`portal: building the frame at ${o} (filler ${fill})`);
    for (let k = 0; k <= 2; k++) for (let i = 0; i < 4; i++) for (let h = 4; h >= 0; h--) { const b = body.at(o.offset(i, h, k)); if (b?.boundingBox === 'block' && b.name !== 'obsidian') await body.dig(b); }
    await body.near(o.offset(1, 0, 2), 1, 20000);
    const put = async (i, h, n) => { try { await body.placeAt(o.offset(i, h, 0), n); } catch (e) { trace(`portal: placing ${n} at ${o.offset(i, h, 0)} failed: ${e.message}`); throw e; } };
    await put(0, 0, fill); await put(3, 0, fill); await put(1, 0, 'obsidian'); await put(2, 0, 'obsidian');
    for (let h = 1; h <= 3; h++) { await put(0, h, 'obsidian'); await put(3, h, 'obsidian'); }
    await put(0, 4, fill); await put(3, 4, fill); await put(1, 4, 'obsidian'); await put(2, 4, 'obsidian');
    for (let h = 1; h <= 3; h++) for (const i of [1, 2]) { const b = body.at(o.offset(i, h, 0)); if (b?.boundingBox === 'block') await body.dig(b); }
    trace(`portal: frame done (${[0, 1, 2, 3].map((i) => [0, 1, 2, 3, 4].map((h) => (body.at(o.offset(i, h, 0))?.name || '?')[0]).join('')).join(' ')}); lighting it`);
    for (let t = 0; t < 4; t++) {
      await body.near(o.offset(1, 0, 2), 2, 15000);
      trace(`portal: lighting try ${t + 1}/4`);
      await body.equip(body.find('flint_and_steel'));
      await bot.lookAt(o.offset(1.5, 1, 0.5), true);
      try { await withTimeout(bot.activateBlock(body.at(o.offset(1 + (t % 2), 0, 0)), new Vec3(0, 1, 0)), 4000, 'lighting'); } catch (_) {}
      await body.wait(900);
      if (body.blocks(['nether_portal'], 10, 1).length) { mark(body.dim === 'overworld' ? 'overworld_portal' : 'nether_side_portal', o.offset(1, 1, 0)); return `portal lit at ${o}`; }
    }
    throw new Error('built the frame but it did not light');
  }

  // ---------- nether ----------
  // Netherrack from the walls at its own height: the nearest one mine() picked from a bridge over a cavern was 20
  // blocks down by the lava lake, and every drop burned (0 netherrack in the whole log).
  async function rackUp(n, ms) {
    const fills = () => FILLER.reduce((a, k) => a + has(k), 0), until = Date.now() + ms, want = fills() + n;
    let dry = 0;
    while (fills() < want && Date.now() < until && dry < 5) {
      const f = P();
      const q = body.blocks(['netherrack', 'basalt', 'blackstone', 'polished_basalt', 'smooth_basalt', 'cobblestone', 'stone'], 32, 6000).filter((p) => p.y >= f.y - 4 && p.y <= f.y + 8 && !body.lavaNear(p) && (p.y === f.y - 1 || body.solid(p.offset(0, -1, 0)))).sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos))[0];
      if (!q) { trace(`fortress: no netherrack, basalt or blackstone in reach at ${f}`); break; }
      const below = q.y === f.y - 1 && q.x === f.x && q.z === f.z;
      if (below) { body.blacklist(q, 60000); continue; }
      const f0 = fills(); const ok = await tryDo(async () => { await (body.harvestDig ? body.harvestDig(body.at(q), { allowBreach: false }) : body.dig(body.at(q))); await body.wait(250); await body.collect(4, 2000); return true; }); if (fills() > f0) dry = 0; else if (++dry >= 5) trace('fortress: five blocks dug and none picked up (nothing drops here)');
      if (!ok) body.blacklist(q, 60000);
    }
  }
  async function findFortress() {
    body.phase = 'finding fortress';
    if (body.dim !== 'the_nether') await usePortal();
    const seen = () => body.mob(/^blaze$/, 64)?.position || body.blocks(['nether_bricks'], 96, 1)[0] || null;
    let p = seen();
    // Walking the Nether's surface fell 20 blocks off a failed bridge, and pathing out of a sealed tunnel went
    // nowhere for minutes. A straight corridor at this height meets nothing but what it digs, and nether bricks
    // show through the rock from 96 blocks away.
    if (!p && body.dim === 'the_nether' && body.best('pickaxe')) {
      const t0 = Date.now(), y0 = P().y;
      if (y0 < 40 || y0 > 90) await tryDo(() => toY(64));
      // Hold the heading: stairs() turns on a hazard, and its next side of +x is -x (the second leg dug straight back).
      // Away from the arrival portal: its crowd of angry zombified piglins killed every arrival that went near it.
      const op = mem.places?.overworld_portal, np = body.blocks(['nether_portal'], 128, 1)[0] || (op ? { x: op.x / 8, z: op.z / 8 } : null);
      let want = dirI, fails = 0, want0;
      if (np) { const dx = body.pos.x - np.x, dz = body.pos.z - np.z; want = Math.abs(dx) >= Math.abs(dz) ? (dx >= 0 ? 0 : 1) : (dz >= 0 ? 2 : 3); trace(`fortress: tunnelling away from the portal at ${Math.round(np.x)},${Math.round(np.z)} (heading ${want})`); }
      // Basalt deltas (magma floors, crowds of magma cubes) killed the first life to tunnel into one: of the headings that
      // do not lead back to the portal, take the one with the least delta ahead.
      { const delta = body.blocks(['basalt', 'blackstone', 'magma_block'], 64, 3000), here = body.pos;
        const ahead = (d) => delta.filter((q) => { const dx = q.x - here.x, dz = q.z - here.z; return d === 0 ? dx > Math.abs(dz) : d === 1 ? -dx > Math.abs(dz) : d === 2 ? dz > Math.abs(dx) : -dz > Math.abs(dx); }).length;
        const back = np ? (Math.abs(body.pos.x - np.x) >= Math.abs(body.pos.z - np.z) ? (body.pos.x >= np.x ? 1 : 0) : (body.pos.z >= np.z ? 3 : 2)) : -1;
        const opts = [0, 1, 2, 3].filter((d) => d !== back).map((d) => ({ d, n: ahead(d) })).sort((a, b) => a.n - b.n);
        if (opts.length && opts[0].d !== want && ahead(want) > opts[0].n + 20) { trace(`fortress: basalt delta ahead on heading ${want} (${ahead(want)} blocks); taking heading ${opts[0].d} (${opts[0].n})`); want = opts[0].d; }
      }
      want0 = want;
      const leg = async (d, n) => { dirI = d; const r = await tryDo(() => stairs(n, 0, () => seen() || (dirI !== d ? 'off course' : null))); return r; };
      for (let k = 0; k < 14 && !p && Date.now() - t0 < 360000; k++) {
        const x0 = P();
        // Crossing a cavern on a bridge of its own used up all 43 blocks it carried, and every later step was refused.
        if (FILLER.reduce((a, n) => a + has(n), 0) < 16) { await rackUp(40, 60000); trace(`fortress: ${FILLER.reduce((a, n) => a + has(n), 0)} blocks for bridging`); }
        const r = await leg(want, 48);
        p = seen();
        if (!p && r === 'off course') { const across = want < 2 ? 2 : 0; if ((await leg(across, 3)) === 'off course') await leg(across + 1, 3); p = seen(); }
        const gained = Math.abs(want < 2 ? P().x - x0.x : P().z - x0.z);
        if (gained < 4 && ++fails >= 2) { const back = want0 ^ 1; let n2 = want < 2 ? 2 + (k % 2) : (k % 2); if (n2 === back) n2 = want0; want = n2; fails = 0; const up = await tryDo(() => stairs(6, P().y < 80 ? 1 : -1)); trace(`fortress: blocked this way (an open cavern, likely); ${up === null ? 'could not change height' : `now at y ${P().y}`}; turning to heading ${want}`); } else if (gained >= 4) fails = 0;
        trace(`fortress: corridor at ${P()} after ${Math.round((Date.now() - t0) / 1000)}s${p ? `; nether bricks or a blaze at ${p.floored ? p.floored() : p}` : ''}`);
      }
    }
    p = p || await explore({ hops: 14, step: 40, until: seen });
    if (!p) throw new Error('no fortress yet; kept looking');
    mark('fortress', p);
    if (body.dim === 'the_nether' && body.best('pickaxe') && Math.hypot(p.x - body.pos.x, p.z - body.pos.z) > 12) await tryDo(() => tunnelTo(Math.round(p.x), Math.round(p.z), 6));
    try { await body.near(p, 4, 120000); } catch (e) { body.check(); }
    const sp = body.blocks(['spawner'], 64, 1)[0]; if (sp) { mark('blaze_spawner', sp); await tryDo(() => body.near(sp, 5, 90000)); }
    return `fortress near ${p}`;
  }
  // Build or reuse a 2-high alcove near a blaze spawner: forces blazes to drop low to shoot and blocks 2.4-tall wither skeletons.
  async function buildBlazeAlcove(sp) {
    let best = null;
    for (let dx = -9; dx <= 9; dx++) for (let dz = -9; dz <= 9; dz++) for (let dy = -2; dy <= 2; dy++) {
      const A = sp.offset(dx, dy, dz), d = Math.hypot(dx, dz);
      if (d < 3.5 || d > 9) continue;
      const fl = body.at(A.offset(0, -1, 0));
      if (!fl || fl.boundingBox !== 'block' || fl.name === 'magma_block' || /lava|fire/.test(fl.name)) continue;
      if (SIDES.filter(([sx, sz]) => body.solid(A.offset(sx, -1, sz))).length < 3) continue;
      if (body.solid(A) || body.solid(A.offset(0, 1, 0)) || body.lavaNear(A) || body.lavaNear(A.offset(0, 1, 0))) continue;
      const vx = sp.x - A.x, vz = sp.z - A.z;
      const front = Math.abs(vx) >= Math.abs(vz) ? [Math.sign(vx) || 1, 0] : [0, Math.sign(vz) || 1];
      if (!body.solid(A.offset(front[0], -1, front[1])) || !body.solid(A.offset(front[0] * 2, -1, front[1] * 2)) || body.lavaNear(A.offset(front[0], 0, front[1]))) continue;
      if (body.solid(A.offset(front[0], 0, front[1])) || body.solid(A.offset(front[0], 1, front[1]))) continue;
      const back = [-front[0], -front[1]], left = [-front[1], front[0]], right = [front[1], -front[0]];
      const cells = [
        A.offset(back[0], 0, back[1]), A.offset(back[0], 1, back[1]),
        A.offset(left[0], 0, left[1]), A.offset(left[0], 1, left[1]),
        A.offset(right[0], 0, right[1]), A.offset(right[0], 1, right[1]),
        A.offset(0, 2, 0), A.offset(front[0], 2, front[1]),
      ];
      const existing = cells.filter((c) => body.solid(c)).length;
      const score = existing * 3 + (fl.name === 'nether_bricks' ? 6 : 0) - Math.abs(d - 5) - Math.min(10, A.distanceTo(body.pos)); // near: the walk there is under fire
      if (!best || score > best.score) best = { A, front, back, left, right, cells, existing, score };
    }
    if (!best) return null;
    const { A, front, back, left, right, cells, existing } = best;
    if (existing === cells.length) return { pos: A, front, back };
    const totalFill = FILLER.reduce((a, k) => a + has(k), 0);
    if (totalFill < 10) return null;
    await body.goto(new goals.GoalBlock(A.x, A.y, A.z), 15000);
    const putCell = async (p) => {
      if (body.solid(p)) return true;
      const it = FILLER.find((k) => has(k));
      if (!it) return false;
      return !!(await tryDo(async () => { await body.placeAt(p, it); return true; }));
    };
    const order = [
      A.offset(back[0], 0, back[1]), A.offset(left[0], 0, left[1]), A.offset(right[0], 0, right[1]),
      A.offset(back[0], 1, back[1]), A.offset(left[0], 1, left[1]), A.offset(right[0], 1, right[1]),
      A.offset(back[0], 2, back[1]), A.offset(0, 2, 0), A.offset(front[0], 2, front[1]),
    ];
    for (const q of order) await putCell(q);
    await tryDo(() => body.goto(new goals.GoalBlock(A.x, A.y, A.z), 8000));
    return body.solid(A.offset(0, 2, 0)) ? { pos: A, front, back } : null;
  }
  // Its own 1x2 tunnel is the best alcove there is: rock on both sides and overhead, one opening. From where it broke out
  // into the fortress, look back along the four headings for the last cell still in the rock, facing the opening.
  async function tunnelAlcove(sp) {
    const c = P(), free = (q) => !body.solid(q) && !body.solid(q.offset(0, 1, 0)) && body.solid(q.offset(0, -1, 0)) && !body.isLava(q) && !body.isLava(q.offset(0, 1, 0));
    let best = null;
    for (const [dx, dz] of SIDES) for (let k = 0; k <= 12; k++) {
      const A = c.offset(dx * k, 0, dz * k); if (!free(A)) break;
      for (const front of k ? [[-dx, -dz]] : SIDES) {
        const F = A.offset(front[0], 0, front[1]); if (!free(F)) continue;
        const l = [-front[1], front[0]], r = [front[1], -front[0]], walls = [A.offset(l[0], 0, l[1]), A.offset(l[0], 1, l[1]), A.offset(r[0], 0, r[1]), A.offset(r[0], 1, r[1]), A.offset(0, 2, 0)];
        const missing = walls.filter((q) => !body.solid(q)); if (missing.length > 1) continue;
        // toward the spawner, or it looks out on nothing; and near the opening
        const ahead = (sp.x - A.x) * front[0] + (sp.z - A.z) * front[1]; if (ahead < 3 || A.distanceTo(sp) > 20) continue;
        const openAt = SIDES.filter(([x, z]) => !body.solid(F.offset(x, 0, z)) && !body.solid(F.offset(x, 1, z))).length >= 3 ? 6 : 0;
        const score = openAt - k - missing.length * 2;
        if (!best || score > best.score) best = { A, front, missing, l, score };
      }
    }
    if (!best) return null;
    const { A, front, missing } = best, back = [-front[0], -front[1]];
    if (P().distanceTo(A) > 0.5) await body.goto(new goals.GoalBlock(A.x, A.y, A.z), 12000);
    for (const q of [...missing, A.offset(back[0], 0, back[1]), A.offset(back[0], 1, back[1])]) if (!body.solid(q)) { const it = FILLER.find((k) => has(k)); if (it) await tryDo(() => body.placeAt(q, it)); }
    const ok = P().distanceTo(A) < 1.5;
    T.record('skill.blaze.tunnelAlcove', ok, 0, `${Math.round(A.distanceTo(sp))} from the spawner`);
    if (ok) trace(`blaze: alcove in its own tunnel at ${A}, facing ${front}, ${Math.round(A.distanceTo(sp))} from the spawner`);
    return ok ? { pos: A, front, back, tunnel: true } : null;
  }
  // Already in the room, 3-10 from the spawner: box in on the spot and open the side toward it. The other two look for a cell
  // whose front is open now; here the skill opened the front and the danger reflex walled it up again for 16 minutes, 12
  // blazes round it, health 20 and 0 rods (life #689). The reflex is held off while the box goes up.
  // How much a front shows: clear lines to the blazes about count most, then how far it is open in a fan of rays.
  function nookView(c, [fx, fz]) {
    const eye = c.offset(0.5 + fx * 0.3, 1.62, 0.5 + fz * 0.3);
    // The front itself counts as open (it will be), and so does its own rubble in the two cells past it (openFront digs that).
    const mine = (q) => { const a = (q.x - c.x) * fx + (q.z - c.z) * fz, l = Math.abs((q.x - c.x) * fz) + Math.abs((q.z - c.z) * fx); return l === 0 && (q.y === c.y || q.y === c.y + 1) && (a <= 1 || (a <= 3 && FILLER.includes(body.at(q)?.name))); };
    const clear = (dir, len) => { for (let k = 0.3; k < len; k += 0.4) { const q = eye.plus(dir.scaled(k)).floored(); if (body.solid(q) && !mine(q)) return k; } return len; };
    let open = 0, seen = 0, ahead = 0; // ahead: on that side but hidden; idle blazes sink below the floor and rise again when they see it
    for (const a of [-0.7, -0.35, 0, 0.35, 0.7]) for (const up of [0, 0.35]) open += clear(new Vec3(fx * Math.cos(a) - fz * Math.sin(a), up, fz * Math.cos(a) + fx * Math.sin(a)).normalize(), 10);
    for (const e of Object.values(bot.entities)) {
      if (e.name !== 'blaze' || e.position.distanceTo(body.pos) > 20) continue;
      const d = e.position.offset(0, 0.9, 0).minus(eye), len = d.norm() || 1, flat = Math.hypot(d.x, d.z) || 1; if ((d.x * fx + d.z * fz) / flat < 0.6) continue; // outside what the opening shows
      ahead++;
      if (clear(d.scaled(1 / len), len - 0.6) >= len - 0.6) seen++;
    }
    return { seen, ahead, open: Math.round(open), score: seen * 25 + ahead * 8 + open };
  }
  async function nookAlcove(sp, { not = [] } = {}) {
    const c = P(), far = Math.hypot(sp.x - c.x, sp.z - c.z);
    if (far < 3 || far > 13 || Math.abs(sp.y - c.y) > 4 || !body.solid(c.offset(0, -1, 0)) || body.lavaNear(c) || bot.health < 10) return null;
    // Facing a wall it sat four minutes among 14 blazes unhurt and with nothing to shoot at: the front is the side with the best view.
    const views = SIDES.filter((q) => !not.includes(String(q))).map((q) => ({ q, ...nookView(c, q) })).sort((a, b2) => b2.score - a.score);
    const front = views[0].q, back = [-front[0], -front[1]];
    const sides = SIDES.filter(([x, z]) => x !== front[0] || z !== front[1]);
    const missing = () => [...sides.flatMap(([x, z]) => [c.offset(x, 0, z), c.offset(x, 1, z)]), c.offset(0, 2, 0)].filter((q) => !body.solid(q));
    const t0 = Date.now(), held = body.noReflexFight; body.noReflexFight = true;
    try {
      bot.pathfinder.setGoal(null); bot.clearControlStates();
      const h0 = bot.health;
      for (let k = 0; k < 3 && missing().length && bot.health >= 10 && bot.health > h0 - 5; k++) { await body.wallIn('blaze nook'); if (missing().length) await body.wait(300); }
      if (missing().length > 1 || bot.health <= h0 - 5) { T.record('skill.blaze.nook', false, Date.now() - t0, `under fire hp ${Math.round(h0)}->${Math.round(bot.health)}`); trace(`blaze: nook at ${c} not closing under fire, health ${Math.round(h0)}->${Math.round(bot.health)}; giving it up`); return null; } // the reflex takes over
      const F = [c.offset(front[0], 1, front[1]), c.offset(front[0], 0, front[1])];
      if (missing().length <= 1) for (const q of F) if (body.solid(q)) await tryDo(() => body.rawDig(q));
      // The lip of the floor too: it hid everything below.
      for (const k of [2, 3]) for (const y of [1, 0, -1]) { const q = c.offset(front[0] * k, y, front[1] * k); if (body.solid(q) && FILLER.includes(body.at(q)?.name) && !body.lavaNear(q)) await tryDo(() => body.rawDig(q)); }
      { // what the room looks like at head height, for reading the log
        const rows = []; for (let z = -7; z <= 7; z++) { let r = ''; for (let x = -7; x <= 7; x++) { const q = c.offset(x, 1, z), k = body.at(q); const bl = Object.values(bot.entities).some((e) => e.name === 'blaze' && Math.floor(e.position.x) === q.x && Math.floor(e.position.z) === q.z); r += !x && !z ? '@' : bl ? 'B' : k?.name === 'spawner' ? 'S' : !body.solid(q) ? '.' : /nether_brick/.test(k.name) ? '#' : 'o'; } rows.push(r); }
        const low = []; for (let z = -7; z <= 7; z++) { let r = ''; for (let x = -7; x <= 7; x++) { const q = c.offset(x, -1, z); r += !body.solid(q) ? '.' : /nether_brick/.test(body.at(q).name) ? '#' : 'o'; } low.push(r); }
        trace(`blaze: room at head height, north up (# fortress, o other, B blaze): ${rows.join(' ')}; at floor height: ${low.join(' ')}; blazes ${Object.values(bot.entities).filter((e) => e.name === 'blaze' && e.position.distanceTo(body.pos) < 20).map((e) => ['x', 'y', 'z'].map((k) => Math.round(e.position[k] - c[k])).join(',')).join(' ')}`); }
      const ok = missing().length <= 1 && F.every((q) => !body.solid(q)) && P().equals(c);
      T.record('skill.blaze.nook', ok, Date.now() - t0, `${missing().length} cells open, ${Math.round(far)} from the spawner`);
      trace(`blaze: nook at ${c} facing ${front} (views ${views.map((v) => `${v.q}: ${v.seen} blazes in view of ${v.ahead}, open ${v.open}`).join('; ')}): ${ok ? 'ready' : `not ready (${missing().length} cells open, front ${F.map((q) => (body.solid(q) ? 'shut' : 'open')).join('/')})`}`);
      return ok ? { pos: c, front, back, nook: true } : null;
    } finally { body.noReflexFight = held; }
  }
  // Without a bow the far nook is a waiting room: 43 looks out from 11 blocks away, 1 rod. The life that took 5 rods in a
  // minute (#666) went straight to the floor by the spawner, 4 away, and hit them as they came.
  const archerNow = () => has('bow') > 0 && has('arrow') >= 4;
  const blazeAlcove = async (sp) => (!archerNow() && await tryDo(() => buildBlazeAlcove(sp))) || (await tryDo(() => nookAlcove(sp))) || (await tryDo(() => tunnelAlcove(sp))) || buildBlazeAlcove(sp);
  // A roof 3 up over the ground in front of the alcove. A blaze rises when it sees its target; under the roof it cannot
  // get above ~1.2 over the alcove floor, so the ones that come to look in are in sword reach (13 min at the spawner,
  // 0 kills, 'cannot close distance' at 4-5 blocks: life #684). Built outward from the alcove's own front roof.
  async function capAlcove(alcove) {
    const A = alcove.pos, [fx, fz] = alcove.front, lx = -fz, lz = fx, y = A.y + 3;
    const cells = [];
    for (let f = 1; f <= 5; f++) for (let l = -2; l <= 2; l++) cells.push(new Vec3(A.x + fx * f + lx * l, y, A.z + fz * f + lz * l));
    const want = cells.filter((q) => !body.solid(q));
    if (!want.length) return 0;
    if (FILLER.reduce((a, k) => a + has(k), 0) < want.length + 8) return 0;
    let placed = 0, t0 = Date.now();
    // Each pass places what touches something solid already; the front roof cell (A+front, y-1) starts it.
    for (let pass = 0; pass < 6 && Date.now() - t0 < 45000; pass++) {
      let any = false;
      for (const q of cells) {
        if (body.solid(q) || Date.now() - t0 > 45000) continue;
        if (Object.values(bot.entities).filter((e) => e.name === 'blaze' && e.position.distanceTo(body.pos) < 20).length > 2 || bot.health < 12) return placed;
        if (![[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0], [0, 1, 0]].some(([a, b2, c]) => body.solid(q.offset(a, b2, c)))) continue;
        const it = FILLER.find((k) => has(k)); if (!it) return placed;
        if (await tryDo(async () => { await body.placeAt(q, it); return true; })) { placed++; any = true; }
      }
      if (!any) break;
    }
    T.record('skill.blaze.cap', placed > 0, Date.now() - t0, `${placed}/${want.length}`);
    trace(`blaze: roof over the alcove front: ${placed} of ${want.length} placed`);
    await tryDo(() => body.goto(new goals.GoalBlock(A.x, A.y, A.z), 8000));
    return placed;
  }
  // Spawner lock: a fortress blaze spawner spawns only at block light 11 or less, and a torch lights 12+ within 2 blocks
  // (taxicab). Lighting every open 2-high cell of its spawn box (±4 across, -1..+1 up) stops it while the alcove and the
  // roof go up; a spawner retries every tick when its spot is lit, so a part-lit box is no lock and is not attempted.
  // The torches come down again before farming. Returns the torch cells placed, or null.
  function spawnerLockPlan(sp) {
    const lit = (q) => (body.at(q)?.light ?? 0) >= 12;
    const cells = [];
    for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) for (let dy = -1; dy <= 1; dy++) {
      const q = sp.offset(dx, dy, dz);
      if (body.solid(q) || body.solid(q.offset(0, 1, 0)) || body.isLava(q) || lit(q)) continue;
      cells.push(q);
    }
    const spots = [];
    for (let dx = -5; dx <= 5; dx++) for (let dz = -5; dz <= 5; dz++) for (let dy = -2; dy <= 2; dy++) {
      const q = sp.offset(dx, dy, dz), fl = body.at(q.offset(0, -1, 0)), here = body.at(q);
      if (!here || !/^(air|cave_air)$/.test(here.name) || fl?.boundingBox !== 'block' || /magma|soul_sand|lava/.test(fl.name) || body.lavaNear(q)) continue;
      spots.push(q);
    }
    const near = (a, b2) => Math.abs(a.x - b2.x) + Math.abs(a.y - b2.y) + Math.abs(a.z - b2.z) <= 2;
    let left = cells.slice(); const plan = [];
    while (left.length && plan.length < 40) {
      let best = null, bestN = 0;
      for (const q of spots) { const k = left.filter((c) => near(q, c)).length; if (k > bestN) { best = q; bestN = k; } }
      if (!best) break;
      plan.push(best); left = left.filter((c) => !near(best, c));
    }
    return { cells: cells.length, plan, uncovered: left.length };
  }
  async function lockSpawner(sp) {
    const t0 = Date.now(), { cells, plan, uncovered } = spawnerLockPlan(sp);
    if (!plan.length && !uncovered) return [];
    if (uncovered) { T.record('skill.blaze.lock', false, 0, `uncoverable ${uncovered}/${cells}`); trace(`blaze: spawner lock: ${uncovered} of ${cells} cells cannot take a torch; no lock`); return null; }
    if (has('torch') < plan.length && has('stick') + 2 * has('planks') > 0 && has('coal') + has('charcoal') > 0) await tryDo(() => craft('torch', Math.min(4 * (has('coal') + has('charcoal')), plan.length - has('torch') + 3)));
    if (has('torch') < plan.length) { T.record('skill.blaze.lock', false, 0, `torches ${has('torch')}/${plan.length}`); trace(`blaze: spawner lock needs ${plan.length} torches, have ${has('torch')}; no lock`); return null; }
    const foes = Object.values(bot.entities).filter((e) => /^(blaze|wither_skeleton|skeleton)$/.test(e.name || '') && e.position.distanceTo(sp) < 14).length;
    if (foes > 1 || bot.health < 15) { T.record('skill.blaze.lock', false, 0, `${foes} mobs there`); trace(`blaze: spawner lock: ${foes} mobs round it at health ${Math.round(bot.health)}; no lock`); return null; }
    const placed = [];
    plan.sort((a, b2) => a.distanceTo(body.pos) - b2.distanceTo(body.pos));
    for (const q of plan) {
      if (bot.health < 10 || Date.now() - t0 > 60000) break;
      if (await tryDo(async () => { await body.placeAt(q, 'torch'); return true; })) placed.push(q);
    }
    const ok = placed.length === plan.length;
    T.record('skill.blaze.lock', ok, Date.now() - t0, `${placed.length}/${plan.length} over ${cells} cells`);
    trace(`blaze: spawner lock: ${placed.length} of ${plan.length} torches over ${cells} open cells${ok ? '; no new blazes while we build' : ''}`);
    return placed;
  }
  async function unlockSpawner(placed) {
    if (!placed?.length) return 0;
    const t0 = Date.now(); let n = 0;
    for (const q of placed.slice().sort((a, b2) => a.distanceTo(body.pos) - b2.distanceTo(body.pos))) {
      const k = body.at(q); if (!k || !/torch/.test(k.name)) continue;
      if (bot.health < 10 || Date.now() - t0 > 45000) break;
      if (await tryDo(async () => { await body.dig(k); return true; })) n++;
    }
    T.record('skill.blaze.unlock', n >= placed.length - 1, Date.now() - t0, `${n}/${placed.length}`);
    trace(`blaze: spawner unlocked: ${n} of ${placed.length} torches taken down`);
    return n;
  }
  // The sword fight. A fortress spawner stands on a platform inside a wall with a fence on it: the shelter outside that wall
  // left it at 20 health swinging at nothing, 'cannot close distance 3.8 away', while they piled up (0 kills in 5 minutes
  // in tests/blaze_arena.js and in most lives). The life with 5 rods had dug right in, 2 from the spawner. So: in through the
  // wall, stand by the spawner, hit what is in reach before it has charged up, back down its own tunnel to heal.
  // The server puts what a life carried into a chest where it died. Rods of 11 lives lay round the spawner (6 of life #725,
  // 5 of #733) while each new one fought for its own.
  const GRAVE = /^(blaze_rod|blaze_powder|ender_pearl|ender_eye|bread|cooked_\w+|golden_apple|golden_carrot|diamond|iron_ingot|arrow|bow|diamond_\w+|iron_(sword|pickaxe|helmet|chestplate|leggings|boots)|shield)$/;
  const openedGraves = new Map();
  const clearTo = (p, e = body.pos.offset(0, 1.62, 0)) => { const d = p.offset(0.5, 0.45, 0.5).minus(e), l = d.norm() || 1; for (let k = 0.2; k < l; k += 0.15) { const q = e.plus(d.scaled(k / l)).floored(); if (q.equals(p)) return true; if (body.solid(q)) return false; } return true; };
  async function lootGraves(max = 3, fresh = 1800000) {
    const eye = body.pos.offset(0, 1.62, 0), now = Date.now();
    const list = body.blocks(['chest'], 6, 60).filter((p) => p.offset(0.5, 0.5, 0.5).distanceTo(eye) < 4.3 && !((openedGraves.get(p.toString()) || 0) > now) && !/^(?!.*chest)/.test(body.at(p)?.name || '') && !(body.solid(p.offset(0, 1, 0)) && !/chest|slab|stairs|fence|spawner/.test(body.at(p.offset(0, 1, 0)).name)) && clearTo(p)).sort((a, b) => a.distanceTo(eye) - b.distanceTo(eye)).slice(0, max);
    let opened = 0, took = 0; const r0 = has('blaze_rod'), t0 = Date.now();
    for (const p of list) {
      body.check(); openedGraves.set(p.toString(), now + fresh); let w = null;
      try {
        w = await withTimeout(bot.openContainer(body.at(p)), 2500, 'opening a chest'); opened++;
        const rank = (i) => (/^blaze|^ender/.test(i.name) ? 0 : /bread|cooked|golden/.test(i.name) ? 1 : 2);
        for (const i of [...w.containerItems()].filter((i) => GRAVE.test(i.name)).sort((a, b) => rank(a) - rank(b))) {
          if (rank(i) === 1 && body.foodCount() >= 40) continue;
          if (rank(i) === 2 && (/_|bow|shield/.test(i.name) && i.name !== 'iron_ingot' && has(i.name) > 0)) continue;
          if (bot.inventory.emptySlotCount() < 1 && !(has(i.name) > 0)) { if (rank(i) !== 0) continue; const j = body.items().find((x) => x.slot >= 9 && x.slot < 45 && /^(gravel|andesite|diorite|granite|tuff|dirt|netherrack|cobbled_deepslate|rotten_flesh|sand|flint|\w+_sapling|wheat_seeds)$/.test(x.name)); if (!j) continue; try { await withTimeout(w.deposit(j.type, null, j.count), 1500, 'making room'); } catch (_) { continue; } }
          try { await withTimeout(w.withdraw(i.type, null, i.count), 2000, 'taking'); took += i.count; } catch (_) {}
        }
      } catch (_) {} finally { try { w?.close(); } catch (_) {} }
    }
    const rods = has('blaze_rod') - r0;
    if (opened) { T.record('skill.blaze.loot', took > 0, Date.now() - t0, `${opened} chests`); trace(`blaze: ${opened} chests of earlier lives: ${took} items, ${rods} blaze rods (${has('blaze_rod')} now), ${body.foodCount()} food`); }
    return opened;
  }
  // The chests away from the spawner first: nobody shoots there.
  async function fetchGraves(n, s, sea = 45) {
    if (!mem.graveSeeded && !process.env.MC_HOST) { try { mem.rodGraves = [...JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '../../memory/rod_graves_seed.json'), 'utf8')), ...(mem.rodGraves || [])]; } catch (_) {} mem.graveSeeded = true; save(); } // read off the log of lives before this was kept
    const far = (g) => (s ? Math.hypot(g.x - s.x, g.z - s.z) : 99);
    const list = (mem.rodGraves || []).filter((g) => g.dim === 'the_nether' && (g.y > sea || g.rods >= 3) && g.rods > 0 && !g.done && (g.tries || 0) < (g.y > sea ? 3 : 1) && far(g) > 9).sort((a, b) => Math.hypot(a.x - body.pos.x, a.z - body.pos.z) - Math.hypot(b.x - body.pos.x, b.z - body.pos.z));
    for (const g of list) {
      if (has('blaze_rod') >= n || body.dim !== 'the_nether') break;
      const t0 = Date.now(), r0 = has('blaze_rod'), off = () => Math.hypot(g.x + 0.5 - body.pos.x, g.z + 0.5 - body.pos.z); g.tries = (g.tries || 0) + 1; save();
      trace(`blaze: ${g.rods} rods of life #${g.life} lie at ${g.x},${g.y},${g.z}; going there`); let cut = true, opened = 0; const deaths0 = body.deaths;
      try {
      const deep = g.y <= sea; // in or by the lava sea: over it on blocks, never a staircase into it
      if (deep) {
        if (P().y < g.y + 3) await tryDo(() => toY(g.y + 8));
        for (let k = 0; k < 3 && off() > 20; k++) await tryDo(() => tunnelTo(g.x, g.z, 14));
        const by = (c) => { const e = c.offset(0.5, 1.62, 0.5), p = new Vec3(g.x, g.y, g.z); return Math.hypot(c.x - g.x, c.z - g.z) >= 1.4 && c.y > g.y && e.distanceTo(p.offset(0.5, 0.5, 0.5)) < 4 && clearTo(p, e); };
        for (let k = 0; k < 3 && !by(body.cell()); k++) await tryDo(() => creep(by, new Vec3(g.x, g.y + 2, g.z), 150000));
      } else {
        if (Math.abs(P().y - g.y) > 2) await tryDo(() => toY(g.y));
        for (let k = 0; k < 3 && off() > 4; k++) await tryDo(() => tunnelTo(g.x, g.z, 2));
        if (Math.abs(P().y - g.y) > 2) await tryDo(() => toY(g.y));
      }
      for (const p of body.blocks(['chest'], 8, 12).filter((q) => Math.hypot(q.x - g.x, q.y - g.y, q.z - g.z) <= 5)) { if (!deep && (!clearTo(p) || p.offset(0.5, 0.5, 0.5).distanceTo(body.pos.offset(0, 1.62, 0)) > 4.2)) await tryDo(() => body.goto(new goals.GoalGetToBlock(p.x, p.y, p.z), 12000)); opened += await tryDo(() => lootGraves(4)) || 0; if (has('blaze_rod') - r0 >= g.rods) break; }
      const seen = body.blocks(['chest'], 16, 20).filter((q) => Math.hypot(q.x - g.x, q.y - g.y, q.z - g.z) <= 9); cut = false; if (opened || (!seen.length && off() < 5 && Math.abs(P().y - g.y) < 6)) g.done = true; // nothing there: gone, or burnt with its owner
        if (!opened) trace(`blaze: ${seen.length} chests by ${g.x},${g.y},${g.z}${seen.length ? `: ${seen.slice(0, 4).join(' ')}, none within reach and sight from ${P()}` : ''}`);
      } finally { if (cut && body.deaths === deaths0) g.tries--; save(); } // stopped from outside: not a try
      T.record('skill.blaze.grave', has('blaze_rod') > r0, Date.now() - t0, `${opened} chests, ${Math.round(off())} away`);
      trace(`blaze: life #${g.life}'s chest: ${opened} opened, rods ${r0}->${has('blaze_rod')}`);
    }
  }
  // A long walk stops at dusk: eight minutes in a sealed hole against a life and its gear (lives #753 and #755 died walking at night).
  const duskIn = () => { const t = bot.tod?.(); return t == null || t > 23300 ? 600000 : t < 12300 ? (12300 - t) * 50 : 0; };
  async function toLand(min = 0) { // min: at least so far off, because the hole here filled with water
    const c = body.pos.floored(), spots = [], wet = (q) => [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].some(([x, z]) => [1, 2, 3, 4, 5, 6, 7].some((d) => body.isWater(q.offset(x, -d, z))));
    for (let dx = -28; dx <= 28; dx += 2) for (let dz = -28; dz <= 28; dz += 2) {
      const y = body.topY(c.x + dx, c.z + dz); if (y === null || Math.abs(y + 1 - c.y) > 10) continue;
      const q = new Vec3(c.x + dx, y, c.z + dz); if (!body.solid(q) || /leaves|log|planks|ice/.test(body.at(q)?.name || '')) continue;
      if ([[0, 0], [2, 0], [-2, 0], [0, 2], [0, -2]].some(([x, z]) => [1, 0, -1].some((d) => body.isWater(q.offset(x, d, z))))) continue;
      spots.push(q);
    }
    const near = spots.filter((q) => Math.hypot(q.x - c.x, q.z - c.z) >= min).sort((a, b) => a.distanceTo(c) - b.distanceTo(c)), q = near.find((p) => !wet(p)) || (min ? null : near[0]); if (!q) return false;
    log(`  night ${min ? 'with a wet hole' : 'over water'} at ${c}: to the land at ${q} first`);
    try { await body.goto(new goals.GoalNear(q.x, q.y + 1, q.z, 1), 40000); } catch (e) { body.check(); }
    return body.pos.distanceTo(q) < 4;
  }
  /* In the morning, before it leaves the hole: blocks for bridges and for the next lid out of the walls round it. With two left the shelter stayed open. */
  async function stockFill(want = 48, ms = 75000) {
    const n = () => body.items().filter((i) => FILLER.includes(i.name)).reduce((a, i) => a + i.count, 0), n0 = n(), t0 = Date.now(); if (n0 >= want / 2 || body.dim !== 'overworld' || !body.isDay() || !body.best('pickaxe')) return false;
    const c = body.pos.floored(), cells = []; for (let r = 1; r <= 3; r++) for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z++) if (Math.max(Math.abs(x), Math.abs(z)) === r) for (const y of [1, 0]) cells.push(c.offset(x, y, z));
    for (const p of cells) {
      body.check(); if (n() >= want || Date.now() - t0 > ms || body.hostiles(8).length) break;
      const k = body.at(p); if (!k || !/^(stone|cobblestone|sandstone|dirt|grass_block|coarse_dirt|podzol|andesite|diorite|granite|deepslate|tuff|netherrack)$/.test(k.name) || body.isProtected(p) || body.lavaNear(p) || SIDES.some(([dx, dz]) => body.isWater(p.offset(dx, 0, dz))) || body.isWater(p.offset(0, 1, 0)) || /sand|gravel/.test(body.at(p.offset(0, 1, 0))?.name || '')) continue;
      if (p.offset(0.5, 0.5, 0.5).distanceTo(body.pos.offset(0, 1.6, 0)) > 4.2) continue;
      await tryDo(() => body.dig(k));
    }
    await tryDo(() => body.collect(6, 10000)); T.record('skill.stockFill', n() > n0 + 8, Date.now() - t0, `${n0} -> ${n()}`); log(`  blocks for the road: ${n0} -> ${n()} in ${Math.round((Date.now() - t0) / 1000)}s`); return n() > n0;
  }
  async function nightHold({ early = false } = {}) {
    const dark = () => !body.isDay() || (early && duskIn() < 60000);
    if (body.dim !== 'overworld' || !dark() || T.culled('skill.nightHold')) return false;
    /* On its bridge over water it walked on into the night: three drowned, 20 health in 8 s (life #765). To the land first. */
    const wetFoot = () => { const c = body.pos.floored(); return [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => [0, -1, -2].some((dy) => body.isWater(c.offset(dx, dy, dz)))); };
    if (wetFoot()) { const at = Date.now(), ok = await toLand(); T.record('skill.nightHold.toLand', ok, Date.now() - at, ''); }
    const f = body.pos.floored(); if (body.isWater(f) || body.isWater(f.offset(0, -1, 0)) || !bot.entity.onGround) return false;
    const t0 = Date.now(), h0 = bot.health; body.phase = 'waiting for morning'; let holes = 0;
    /* on a timer: a step inside the loop can outlast any one-off quiet time, and the watchdog threw the runner out of its hole at midnight twice (132 s, 168 s) */
    const quiet = () => { (global.watchdogQuiet ||= {})[botName] = Date.now() + 45000; }, hush = setInterval(quiet, 10000); quiet();
    log(`  night at ${f}: digging in until morning (time ${bot.tod?.()})`);
    try {
      while (dark() && Date.now() - t0 < 660000) {
        body.check();
        if (!body.sealed()) { if (++holes > 6) break; if (!await body.bunker() && !body.sealed()) {
          /* water two down on a beach: it gave the hole up after 8 s and bridged on in the dark. A dry place first, then walls above ground. */
          const at = Date.now(), moved = holes <= 3 && !body.hostiles(10).length && await toLand(4); body.check(); if (moved) { T.record('skill.nightHold.dryer', true, Date.now() - at, ''); continue; }
          const ok = await body.wallIn('night').catch(() => false); T.record('skill.nightHold.walls', !!body.sealed(), Date.now() - at, ok ? '' : 'not closed'); if (!body.sealed()) { await body.wait(1500); if (holes > 3) break; } continue; } }
        await body.eatInCover?.(); await body.wait(1000);
      }
    } finally { clearInterval(hush); (global.watchdogQuiet ||= {})[botName] = Date.now() + 15000; T.record('skill.nightHold', body.isDay(), Date.now() - t0, `${holes} holes, hp ${Math.round(h0)}->${Math.round(bot.health)}`); log(`  night: ${body.isDay() ? 'morning' : 'gave up the hole'} after ${Math.round((Date.now() - t0) / 1000)}s, health ${Math.round(h0)} -> ${Math.round(bot.health)}`); }
    if (body.isDay()) await tryDo(() => stockFill());
    return body.isDay();
  }
  async function takeKitFrom(w) {
    for (const [re, n] of [[/^ender_pearl$/, 16], [/^bow$/, 1], [/^arrow$/, 128], [/^(iron|diamond|netherite)_chestplate$/, 1], [/^(iron|diamond|netherite)_leggings$/, 1], [/^(iron|diamond|netherite)_helmet$/, 1], [/^(iron|diamond|netherite|golden)_boots$/, 1], [/^shield$/, 1], [/^(iron|diamond|netherite)_sword$/, 1], [/^diamond_pickaxe$/, 1], [/^(bread|cooked_\w+)$/, 48], [/^(cobblestone|cobbled_deepslate)$/, 192], [/^(bucket|water_bucket)$/, 1], [/_bed$/, 6]]) {
      for (const i of w.containerItems().filter((x) => re.test(x.name))) {
        const own = body.count(re) + (/chestplate|leggings|helmet|boots/.test(re.source) ? body.armor().filter((a) => re.test(a)).length : 0); if (own >= n || bot.inventory.emptySlotCount() < 2) break;
        try { await withTimeout(w.withdraw(i.type, null, Math.min(i.count, n - own)), 2000, 'taking gear'); } catch (_) {}
      }
    }
  }
  async function eggGrave(g) {
    const t0 = Date.now(), life0 = mem.lives, far = () => Math.hypot(g.x - body.pos.x, g.z - body.pos.z), PRIZE = /^dragon_(egg|head)$/, n = () => has('dragon_egg') + has('dragon_head'), n0 = n(); body.phase = 'recovering the dragon egg';
    for (let k = 0, still = 0; far() > 6 && k < 60 && still < 4; k++) {
      await offBridge(); if (body.underground()) await tryDo(() => surface()); if (far() > 30) await nightHold(); if (mem.lives !== life0) throw new Error('died on the way');
      const a = far(), s = Math.min(a, 200) / a; await tryDo(() => walkOverland(body.pos.x + (g.x + 0.5 - body.pos.x) * s, body.pos.z + (g.z + 0.5 - body.pos.z) * s, a > 200 ? 12 : 5, Math.max(45000, Math.min(240000, duskIn())))); still = a - far() < 15 ? still + 1 : 0;
      log(`  egg grave: ${Math.round(far())} blocks to go`);
    }
    if (far() > 60) { T.record('skill.eggGrave', false, Date.now() - t0, 'not there'); return `${Math.round(far())} blocks short`; }
    await tryDo(() => goTo(g.x, g.y, g.z)); if (Math.hypot(g.x - body.pos.x, g.y - body.pos.y, g.z - body.pos.z) > 8 && Math.abs(P().y - g.y) > 3) await tryDo(() => toY(g.y));
    await tryDo(() => body.collect(16, 8000, { want: (x) => PRIZE.test(x) }));
    const chests = body.blocks(['chest'], 16, 40).filter((p) => Math.hypot(p.x - g.x, p.y - g.y, p.z - g.z) <= 10).sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos)); let opened = 0;
    for (const p of chests) {
      let w = null; try {
        if (p.distanceTo(body.pos) > 4.5 || !clearTo(p)) await body.goto(new goals.GoalGetToBlock(p.x, p.y, p.z), 15000);
        // One opening in two went unanswered in the test: a solid block on the lid goes first, and a second try from another place.
        const lid = body.at(p.offset(0, 1, 0)); if (lid && lid.boundingBox === 'block' && !/chest|slab|stairs|glass|leaves/.test(lid.name)) await tryDo(() => body.dig(lid));
        for (let k = 0; !w && k < 3; k++) { try { w = await withTimeout(bot.openContainer(body.at(p)), 4000, 'opening the egg grave'); } catch (e) { body.check(); T.record('eggGrave.reopen', k < 2, 4000, e.message); if (k === 2) throw e; await body.wait(500); await tryDo(() => body.goto(new goals.GoalNear(p.x + (k ? -2 : 2), p.y, p.z, 1), 6000)); if (p.distanceTo(body.pos) > 4.5) await tryDo(() => body.goto(new goals.GoalGetToBlock(p.x, p.y, p.z), 8000)); } }
        opened++;
        if (w.containerItems().some((x) => PRIZE.test(x.name)) && bot.inventory.emptySlotCount() < 2) { try { w.close(); } catch (_) {} w = null; const junk = body.items().find((i) => /_sapling$|seeds$|^(dirt|gravel|rotten_flesh|bone|leaf_litter)$/.test(i.name)); if (junk) await body.toss(junk); w = await withTimeout(bot.openContainer(body.at(p)), 4000, 'opening the egg grave'); }
        for (const i of w.containerItems().filter((x) => PRIZE.test(x.name))) await withTimeout(w.withdraw(i.type, null, i.count), 5000, 'taking the egg');
        await takeKitFrom(w);
      } catch (e) { body.check(); log(`  egg grave: chest at ${p}: ${e.message}`); } finally { try { w?.close(); } catch (_) {} }
      if (has('dragon_egg') > 0) break;
    }
    await body.wait(400); await tryDo(() => body.wearBest()); const got = n() - n0; if (got > 0) g.done = true;
    T.record('skill.eggGrave', got > 0, Date.now() - t0, `${got} out of ${opened} of ${chests.length} chests`); return got > 0 ? `${got} out of the chest at the grave` : `${opened} of ${chests.length} chests opened, no egg`;
  }
  async function eyeGraves() {
    const g = (mem.rodGraves || []).filter((x) => x.dim === body.dim && x.eyes > 0 && !x.done && (x.tries || 0) < 3).sort((a, b) => (b.life || 0) - (a.life || 0))[0];
    if (!g) return 'no eyes in graves here';
    const t0 = Date.now(), before = has('ender_eye'), d0 = Math.hypot(g.x - body.pos.x, g.z - body.pos.z), life0 = mem.lives; g.tries = (g.tries || 0) + 1; save();
    try {
      if (body.dim === 'overworld' && body.underground()) await tryDo(() => surface());
      // The last life's own grave lies on the way there: its armour first.
      { const d = mem.death, h = (p, q) => Math.hypot(p.x - q.x, p.z - q.z); if (d && d.dim === body.dim && !d.eyeWay && Date.now() - d.at < 3600000 && d.cause !== 'lava' && h(d, body.pos) + h(d, g) < h(body.pos, g) + 250 && h(d, g) > 30) { d.eyeWay = true; save(); await tryDo(() => recover()); } }
      // In stretches of 200: one walk gives up after 4 minutes, and the grave may be 1800 blocks off.
      const far = () => Math.hypot(g.x - body.pos.x, g.z - body.pos.z);
      for (let k = 0, still = 0; body.dim === 'overworld' && far() > 6 && k < 60 && still < 3; k++) { await offBridge(); if (body.underground()) await tryDo(() => surface()); if (far() > 60) await nightHold(); const a = far(), s = Math.min(a, 200) / a; await tryDo(() => walkOverland(body.pos.x + (g.x + 0.5 - body.pos.x) * s, body.pos.z + (g.z + 0.5 - body.pos.z) * s, a > 200 ? 12 : 5, Math.max(45000, Math.min(240000, duskIn())))); still = a - far() < 15 ? still + 1 : 0; }
      if (body.pos.y - g.y > 8) { await offBridge(); await tryDo(() => body.goto(new goals.GoalNear(g.x, g.y, g.z, 3), 90000)); }
      if (far() > 60) throw new Error(`could not get to the grave with ${g.eyes} eyes: ${Math.round(far())} blocks short`);
      if (Math.hypot(g.x - body.pos.x, g.z - body.pos.z) > 7) await tryDo(() => tunnelTo(g.x, g.z, 2));
      if (Math.abs(P().y - g.y) > 3) await tryDo(() => toY(g.y));
      let chests = body.blocks(['chest'], 12, 40).filter((p) => Math.hypot(p.x - g.x, p.y - g.y, p.z - g.z) <= 8).sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos));
      if (!chests.length && Math.hypot(g.x - body.pos.x, g.y - body.pos.y, g.z - body.pos.z) <= 9) g.done = true; /* from 40 above it saw no chest and wrote off 12 eyes */
      for (const p of chests) {
        let w = null;
        try {
          if (p.distanceTo(body.pos) > 4.5 || !clearTo(p)) await body.goto(new goals.GoalGetToBlock(p.x, p.y, p.z), 12000);
          w = await withTimeout(bot.openContainer(body.at(p)), 2500, 'opening an eye grave');
          for (const i of w.containerItems().filter((x) => x.name === 'ender_eye')) try { await withTimeout(w.withdraw(i.type, null, i.count), 2000, 'taking eyes'); } catch (_) {}
          await takeKitFrom(w); // then what the way on needs: bow, arrows and armour of that life lie there too, 1800 blocks from the farm
          if (!w.containerItems().some((x) => x.name === 'ender_eye')) g.done = true;
        } catch (_) {} finally { try { w?.close(); } catch (_) {} }
        if (has('ender_eye') > before) break;
      }
      if (has('ender_eye') >= 9) mem.eyesOut = mem.lives; /* under way with them: 9 will do from here */
      save(); await tryDo(() => body.wearBest());
      const got = has('ender_eye') - before;
      T.record('skill.eyeGraves', got > 0 || g.done, Date.now() - t0, `${got} eyes, ${g.done ? 'done' : 'open'}`);
      return `${got} eyes recovered${g.done ? '; grave done' : ''}`;
    } catch (e) { /* cut short on the way, but 150 blocks nearer: no try spent */ if (mem.lives === life0 && body.dim === 'overworld' && d0 - Math.hypot(g.x - body.pos.x, g.z - body.pos.z) > 150) g.tries--; T.record('skill.eyeGraves', false, Date.now() - t0, e.message.slice(0, 80)); save(); throw e; }
  }
  async function swordRoom(n, sp, hole, until) {
    const mid = sp.offset(0.5, 0, 0.5), flat = () => Math.hypot(body.pos.x - mid.x, body.pos.z - mid.z), t0 = Date.now(), r0 = has('blaze_rod');
    let heals = 0, saidAt = 0, kills = 0, fightAt = Date.now();
    const angry = (e) => (body.angry?.get(e.id) || 0) > Date.now() && e.position.distanceTo(body.pos) < 5; // it hit us: 10 to dead, never struck back (arena). Only that: striking one that stood by cost 14 health
    const foes = (d) => Object.values(bot.entities).filter((e) => (/^(blaze|wither_skeleton|skeleton|magma_cube)$/.test(e.name || '') || angry(e)) && e.position.distanceTo(body.pos) < d && !((body.ignore?.get(e.id) || 0) > Date.now()));
    const reach = (e) => body.mobReachInfo(e).eyeSurfD;
    // On the platform: standing room beside the spawner, on its level.
    const spots = () => { const l = []; for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) for (const y of [0, 1, -1]) { const q = sp.offset(x, y, z); if ((x || z) && body.solid(q.offset(0, -1, 0)) && !body.solid(q) && !body.solid(q.offset(0, 1, 0)) && !body.lavaNear(q)) l.push(q); } return l.sort((a, b2) => a.distanceTo(body.pos) - b2.distanceTo(body.pos)); };
    // Nothing between it and the cage: 3.8 away in its own tunnel, a fence short of the room, also counted as in, and it
    // pressed against that fence for 200 s with six blazes behind it.
    const open = () => [0.4, 1.5].every((h) => { const a = body.pos.offset(0, h, 0), d = mid.offset(0, 0.4 + (body.pos.y > sp.y + 0.6 ? 1 : 0), 0).minus(a), l = Math.hypot(d.x, d.z) || 1; for (let k = 0.3; k < l - 0.75; k += 0.25) { const q = a.offset(d.x * k / l, 0, d.z * k / l).floored(); if (body.solid(q)) return false; } return true; });
    // One below the spawner is the floor of the live room, where 700 lives have dug: called out of the room, it walked 'in' again
    // for 10 s of every 15 (life #719). Two below is the hole.
    const inRoom = () => flat() <= 4 && body.pos.y >= sp.y - 1.1 && body.pos.y <= sp.y + 1.6 && open();
    // Under fire on the way in it walked on, 20 to dead in 9 s (arena --live): stop at once and take cover there.
    const guarded = async (what, fn) => {
      const MINE = `blaze fire ${what}`, watch = setInterval(() => { if (!body.cancelled && bot.health > 0 && !body.sealed() && bot.health < 1 + low(foes(12).length) && foes(12).length) { body.cancelled = MINE; try { bot.pathfinder.setGoal(null); } catch (_) {} } }, 100);
      try { return await fn(); } catch (e) { if (body.cancelled !== MINE) throw e; trace(`blaze: ${MINE}: health ${Math.round(bot.health)}, ${flat().toFixed(1)} from the spawner; cover here`); return false; } finally { clearInterval(watch); if (body.cancelled === MINE) body.cancelled = null; }
    };
    const goIn = () => guarded('on the way in', () => goInside());
    // Out of a pit: up its own column, a block underfoot at each jump. The walk cannot leave a 1x1 shaft.
    const rise = async () => {
      const y0 = body.cell().y, t1 = Date.now(); let miss = 0;
      while (body.cell().y < sp.y - 1 && miss < 5 && Date.now() - t1 < 30000 && bot.health > 0) {
        body.check(); await body.gate(); await body.centre();
        const c = body.cell(), top = c.offset(0, 2, 0);
        if (body.lavaNear(top) || /spawner|bedrock/.test(body.at(top)?.name || '')) break;
        if (body.solid(top)) await tryDo(() => body.dig(body.at(top), { force: true }));
        const blk = body.items().filter((i) => FILLER.includes(i.name)).sort((a, b2) => (b2.slot >= 36) - (a.slot >= 36))[0]; if (!blk) break;
        await tryDo(() => withTimeout(bot.equip(blk, 'hand'), 2000, 'equipping')); await tryDo(() => bot.look(bot.entity.yaw, -Math.PI / 2, true));
        bot.setControlState('sneak', true); bot.setControlState('jump', true);
        for (let i = 0; i < 24 && body.pos.y < c.y + 1.02; i++) await sleep(20);
        bot.setControlState('jump', false);
        const under = body.at(c.offset(0, -1, 0)); if (under?.boundingBox === 'block') await tryDo(() => withTimeout(bot.placeBlock(under, new Vec3(0, 1, 0), true), 900, 'rising'));
        for (let i = 0; i < 25 && !bot.entity.onGround; i++) await sleep(30);
        bot.setControlState('sneak', false);
        if (body.cell().y <= c.y) miss++; else miss = 0;
      }
      T.record('skill.blaze.rise', body.cell().y > y0, Date.now() - t1, `${sp.y - body.cell().y} below`);
      trace(`blaze: rose ${body.cell().y - y0} to ${sp.y - body.cell().y} below the spawner in ${Math.round((Date.now() - t1) / 1000)}s`);
    };
    // Holes in the room's floor: 700 lives dug it through. Rods fell down them, and so did the bot.
    let mendAt = 0;
    const mend = async () => {
      if (Date.now() - mendAt < 2500 || !inRoom()) return; mendAt = Date.now();
      const y = Math.min(body.cell().y, sp.y) - 1, eye = body.pos.offset(0, 1.62, 0), holes = []; let put = 0;
      for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) { const q = new Vec3(sp.x + x, y, sp.z + z); if (!body.solid(q) && !body.solid(q.offset(0, -1, 0)) && !body.solid(q.offset(0, 1, 0)) && q.offset(0.5, 0.5, 0.5).distanceTo(eye) < 4.3) holes.push(q); }
      if (!holes.length || body.items().filter((i) => FILLER.includes(i.name)).reduce((a, i) => a + i.count, 0) < 40) return;
      for (const q of holes.sort((a, b2) => a.distanceTo(eye) - b2.distanceTo(eye)).slice(0, 10)) { if (foes(4).some((e) => reach(e) <= 2.95)) break; await tryDo(() => body.rawPlace(q)); if (body.solid(q)) put++; }
      T.record('skill.blaze.mend', put > 0, Date.now() - mendAt, `${holes.length} holes`);
    };
    const goInside = async () => {
      {
        if (body.cell().y < sp.y - 1 && flat() < 6) await rise();
        for (let k = 0; k < 4 && !inRoom(); k++) {
          if (Math.abs(P().y - sp.y) <= 2 && flat() > 1.6 && !open()) await tryDo(() => tunnelTo(sp.x, sp.z, flat() > 3.2 ? 2 : 1)); // through the wall
          if (!inRoom()) { const q = spots()[0]; await tryDo(() => (q ? body.goto(new goals.GoalBlock(q.x, q.y, q.z), 9000) : body.near(sp, 2, 6000))); }
          body.check();
        }
      }
      return inRoom();
    };
    const low = (many) => (many >= 5 ? 16 : many >= 3 ? 14 : 11);
    const heal = async () => {
      heals++; const h0 = bot.health, w0 = Date.now();
      // The nearer of its tunnel and a free cell of the room: 10 s on the way to the tunnel from the far wall, under fire
      // from six, took it from 13 to 6 before the first block was placed.
      const off = (q) => body.pos.distanceTo(q.offset(0.5, 0, 0.5)), room = spots().filter((q) => q.y <= sp.y)[0];
      const to = [hole && off(hole) < 5 ? hole : null, room].filter(Boolean);
      const c0 = body.cell(), gaps = SIDES.flatMap(([x, z]) => [c0.offset(x, 0, z), c0.offset(x, 1, z)]).filter((q) => !body.solid(q)).length;
      if (gaps > 3) for (const q of to) { if (off(q) <= 1.2) break; await tryDo(() => body.goto(new goals.GoalBlock(q.x, q.y, q.z), 3000)); if (off(q) <= 1.2) break; }
      // One in the gap cannot be walled out: hit it.
      // A cell that will not close is no cover: ten seconds at a time it 'healed' from 12 to 4 in one (life #736). Another one.
      if (!(await shutIn('blaze heal', 3500))) for (const q of [...spots().filter((x) => x.y <= sp.y && off(x) > 1.2).slice(0, 2), hole].filter(Boolean)) {
        await tryDo(() => body.goto(new goals.GoalBlock(q.x, q.y, q.z), 3000)); const shut = await shutIn('blaze heal', 3000);
        T.record('skill.blaze.otherCell', shut, Date.now() - w0, `hp ${Math.round(bot.health)}`); if (shut || bot.health <= 0) break;
      }
      while (Date.now() - w0 < 45000 && bot.health > 0 && bot.health < 19.5 && body.sealed()) { body.check(); await tryDo(() => lootGraves(1)); if (bot.food < 20 && body.foodCount()) await tryDo(() => body.eat()); else if (bot.food < 18) break; await body.wait(400); }
      T.record('skill.blaze.heal', bot.health > h0, Date.now() - w0, `hp ${Math.round(h0)}->${Math.round(bot.health)}`);
      trace(`blaze: healed ${Math.round(h0)}->${Math.round(bot.health)} in ${Math.round((Date.now() - w0) / 1000)}s, ${foes(16).filter((e) => e.name === 'blaze').length} blazes about, rods ${has('blaze_rod')}/${n}`);
    };
    // After a rod or a blaze the walk dug through the floor, and it stood in the hole two below them for the rest of the fight.
    // Six gather while it heals, and out among them it lost 20 health in 6 s before the nine blocks of the next cell were up
    // (arena --live). So while more than two are about it fights from inside the cell it healed in, through windows at head
    // height: none can come in, and shutting all four takes 0.2 s.
    const shutIn = async (why, ms = 9000) => { // one in the gap cannot be walled out: hit it
      for (const z0 = Date.now(); !body.sealed() && bot.health > 0 && Date.now() - z0 < ms;) { body.check(); await tryDo(() => body.wallIn(why)); if (body.sealed()) break; const e = foes(4).filter((x) => reach(x) <= 2.95).sort((x, y) => reach(x) - reach(y))[0]; if (e) await body.fight(e, { ms: 1300, flee: 0, leash: 2, commit: true, hold: true }); else await body.wait(50); }
      return body.sealed();
    };
    const thin = async () => {
      const w0 = Date.now(), h0 = bot.health, r0 = has('blaze_rod'); let downed = 0, swings = 0, shut = 0, quiet = 0, dashes = 0, sallies = 0;
      const crowd = () => foes(10).filter((e) => e.name === 'blaze' || e.name === 'wither_skeleton');
      while (Date.now() - w0 < 300000 && bot.health > 0 && has('blaze_rod') < n && quiet < 3 && body.sealed() && crowd().length > 1) {
        body.check(); await body.gate(); body.blazeSwordUntil = Date.now() + 20000;
        const f = body.cell(), wins = SIDES.map(([x, z]) => f.offset(x, 1, z)).filter((w) => { const k = body.at(w); return k && !/spawner|bedrock/.test(k.name) && !body.lavaNear(w); });
        for (const w of wins) { if (bot.health < 13) break; await tryDo(() => body.dig(body.at(w), { force: true })); }
        const o0 = Date.now(); let swungAt = o0;
        while (bot.health >= 12 && Date.now() - swungAt < 6000 && crowd().length && has('blaze_rod') < n) {
          body.check(); const e = crowd().filter((x) => body.sees(x)).sort((x, y) => reach(x) - reach(y))[0];
          if (!e) { await body.wait(100); continue; }
          await body.fight(e, { ms: 1500, flee: 12, leash: 3, commit: true, hold: true });
          const lf = body.lastFight || {}; downed += lf.kills || 0; swings += lf.swings || 0; if (lf.swings) swungAt = Date.now();
        }
        quiet = swungAt === o0 ? quiet + 1 : 0; shut++;
        await shutIn('blaze window'); await tryDo(() => lootGraves(2));
        while (body.sealed() && bot.health > 0 && bot.health < 19) { body.check(); if (bot.food < 20 && body.foodCount()) await tryDo(() => body.eat()); else if (bot.food < 18) break; await body.wait(300); }
        // Out for the rods at full health, and a new cell where it ends up.
        if (body.sealed() && bot.health >= 18 && rodsDown(6).some((e) => Math.abs(e.position.y - body.pos.y) < 2.5)) { dashes++; await guarded('fetching a rod', () => tryDo(() => body.collect(6, 1800, { want: 'blaze_rod' }))); await shutIn('blaze window'); }
        // They hover just out of reach of the windows (29 swings in 5 min on hard): at full health go out at the nearest for a
        // few seconds, and wall in where that ends.
        else if (quiet && body.sealed() && bot.health >= 18) {
          const e = crowd().filter((x) => Math.abs(x.position.y - body.pos.y) < 3 && x.position.distanceTo(body.pos) < 6).sort((x, y) => reach(x) - reach(y))[0];
          if (e) {
            const c = body.cell(), dx = e.position.x - c.x - 0.5, dz = e.position.z - c.z - 0.5, [x, z] = Math.abs(dx) >= Math.abs(dz) ? [Math.sign(dx), 0] : [0, Math.sign(dz)], s0 = Date.now(), h1 = bot.health;
            for (const h of [1, 0]) { const q = c.offset(x, h, z); if (body.solid(q) && !/spawner|bedrock/.test(body.at(q).name)) await tryDo(() => body.dig(body.at(q), { force: true })); }
            await guarded('on a sally', () => body.fight(e, { ms: 5000, flee: 14, leash: 5, commit: true }));
            const lf = body.lastFight || {}; downed += lf.kills || 0; swings += lf.swings || 0; sallies++; if (lf.swings) quiet = 0;
            await shutIn('blaze sally');
            T.record('skill.blaze.sally2', (lf.kills || 0) > 0, Date.now() - s0, `${lf.swings || 0} swings, hp ${Math.round(h1)}->${Math.round(bot.health)}`);
            while (body.sealed() && bot.health > 0 && bot.health < 19) { body.check(); if (bot.food < 20 && body.foodCount()) await tryDo(() => body.eat()); else if (bot.food < 18) break; await body.wait(300); }
          }
        }
      }
      kills += downed;
      T.record('skill.blaze.window', downed > 0, Date.now() - w0, `${downed} down, hp ${Math.round(h0)}->${Math.round(bot.health)}`);
      trace(`blaze: from the windows: ${downed} down, ${swings} swings, opened ${shut} times, ${dashes} rod dashes, ${sallies} sallies, rods ${r0}->${has('blaze_rod')} in ${Math.round((Date.now() - w0) / 1000)}s, health ${Math.round(h0)}->${Math.round(bot.health)}, ${foes(10).length} about`);
    };
    // Blazes about and not one swing for 12 s is a fault in where it stands: another cell of the room, then out and in again.
    let swungAt = Date.now(), idle = 0, idleRow = 0;
    const unstick = async () => {
      idle++; idleRow++; swungAt = Date.now(); const p0 = body.pos.clone(), l = foes(12);
      trace(`blaze: watchdog: ${l.length} about and no swing for 12 s at ${P()}, nearest ${l.length ? Math.min(...l.map(reach)).toFixed(1) : '-'} away; ${idle % 2 ? 'other place in the room' : 'back to the tunnel and in again'}`);
      if (idleRow % 4 === 0) { await leave(); body.keepFloor = sp.y - 1; } // three moves did not help: right out, and in by another way
      else if (idle % 2 === 0 && hole) await tryDo(() => body.goto(new goals.GoalBlock(hole.x, hole.y, hole.z), 5000));
      else { const e = l.sort((x, y) => reach(x) - reach(y))[0], q = spots().filter((c) => c.distanceTo(p0) > 1.5).sort((x, y) => (e ? x.distanceTo(e.position) - y.distanceTo(e.position) : 0))[0]; if (q) await tryDo(() => body.goto(new goals.GoalBlock(q.x, q.y, q.z), 5000)); }
      await goIn(); T.record('skill.blaze.watchdog', body.pos.distanceTo(p0) > 1, Date.now() - swungAt, `idle ${idle}`); swungAt = Date.now();
    };
    // The room as it is now, for tests/blaze_arena.js --live: 700 lives have rebuilt it, and the arena's is as generated.
    if (!process.env.MC_HOST && Date.now() - (mem.roomSavedAt || 0) > 1800000) {
      mem.roomSavedAt = Date.now(); const pal = [], cells = [];
      for (let y = -10; y <= 13; y++) for (let z = -16; z <= 15; z++) for (let x = -16; x <= 15; x++) { const k = bot.blockAt(sp.offset(x, y, z), false); let nm = k?.name || 'air'; const pr = k?.getProperties?.() || {}, ks = Object.keys(pr); if (ks.length) nm += `[${ks.map((q) => `${q}=${pr[q]}`).join(',')}]`; let i = pal.indexOf(nm); if (i < 0) i = pal.push(nm) - 1; cells.push(i); }
      const file = require('path').join(__dirname, '../../memory/blaze_room.json');
      require('fs').writeFile(file, JSON.stringify({ pal, cells, sp }), () => {});
      T.record('skill.blaze.roomSaved', pal.length > 3, 0, `${pal.length} kinds`);
    }
    // Away from the spawner in a moving cell: dig two, step, wall in, about a second and a half a step. With 6 of 7 rods and
    // no food it walked out among twenty of them and was dead in 6 s (life #725).
    const leave = async () => {
      if (foes(14).filter((e) => e.name === 'blaze').length < 2 || bot.health <= 0) return;
      const t1 = Date.now(), h1 = bot.health, d0 = flat(); let steps = 0, bad = 0, dir = null;
      await shutIn('blaze exit', 6000); body.keepFloor = null;
      while (bot.health > 0 && steps < 26 && bad < 6 && Date.now() - t1 < 90000 && flat() < 16) {
        body.check(); await body.gate(); body.blazeSwordUntil = Date.now() + 20000;
        while (body.sealed() && bot.health < 14 && bot.food >= 18 && Date.now() - t1 < 60000) { body.check(); await body.wait(400); }
        const c = body.cell(), out = (q) => Math.hypot(q.x + 0.5 - mid.x, q.z + 0.5 - mid.z);
        const free = ([x, z]) => { const q = c.offset(x, 0, z); return body.solid(q.offset(0, -1, 0)) && ![q, q.offset(0, 1, 0)].some((w) => body.lavaNear(w) || /spawner|bedrock/.test(body.at(w)?.name || 'bedrock')); };
        const way = SIDES.filter(free).sort((p, q) => out(c.offset(q[0], 0, q[1])) - out(c.offset(p[0], 0, p[1])) + (q === dir ? 0.6 : 0) - (p === dir ? 0.6 : 0))[bad % 2]; if (!way) break;
        const q = c.offset(way[0], 0, way[1]);
        for (const w of [q.offset(0, 1, 0), q]) for (let k = 0; k < 2 && body.solid(w); k++) await tryDo(() => body.dig(body.at(w), { force: true }));
        if (!body.solid(q) && !body.solid(q.offset(0, 1, 0))) {
          await tryDo(() => bot.lookAt(q.offset(0.5, 1.6, 0.5), true)); bot.setControlState('forward', true);
          for (const s0 = Date.now(); Date.now() - s0 < 900 && !(body.cell().equals(q) && Math.max(Math.abs(body.pos.x - q.x - 0.5), Math.abs(body.pos.z - q.z - 0.5)) < 0.25);) await sleep(30);
          bot.setControlState('forward', false);
        }
        if (body.cell().equals(q)) { steps++; bad = 0; dir = way; } else bad++;
        await tryDo(() => body.wallIn('blaze exit'));
      }
      T.record('skill.blaze.leave', flat() > d0 + 3 && bot.health > 0, Date.now() - t1, `${steps} steps`);
      trace(`blaze: left in a moving cell: ${steps} steps, ${d0.toFixed(1)} -> ${flat().toFixed(1)} from the spawner in ${Math.round((Date.now() - t1) / 1000)}s, health ${Math.round(h1)}->${Math.round(bot.health)}`);
    };
    body.noReflexFight = true; body.roomFight = mid; body.keepFloor = sp.y - 1; body.blazeStand = null;
    try {
      const inside = await goIn();
      trace(`blaze: ${inside ? 'in the room' : 'could not get in'}, ${flat().toFixed(1)} from the spawner, health ${Math.round(bot.health)}`); swungAt = Date.now();
      while (has('blaze_rod') < n && Date.now() < until && bot.health > 0) {
        body.check(); await body.gate(); body.blazeSwordUntil = Date.now() + 20000;
        // Four loaves for the way home: 5 rods got out of the room at 8 health with nothing to eat, and a magma cube had them (life #733).
        if (has('blaze_rod') >= 2 && body.foodCount() <= 4 && bot.health >= 17) { trace(`blaze: ${body.foodCount()} food left, kept for the way home; ${has('blaze_rod')} rods`); break; }
        const near = foes(16), many = near.filter((e) => e.position.distanceTo(body.pos) < 10).length;
        if (bot.health < low(many)) { if (!body.foodCount() && bot.food < 18) { trace(`blaze: health ${Math.round(bot.health)} and no food left; ${has('blaze_rod')} rods`); break; } await heal(); if (bot.health >= 14) { if (foes(10).length > 2) await thin(); if (bot.health >= low(foes(10).length)) await goIn(); } fightAt = swungAt = Date.now(); continue; }
        if (!near.length) swungAt = Date.now(); else if (Date.now() - swungAt > 12000) { if (idleRow >= 9) { trace('blaze: nothing came into reach in nine places; leaving'); break; } await unstick(); continue; }
        if (body.pos.y < sp.y - 1.1) { await goIn(); }
        if (!near.some((e) => reach(e) <= 2.95)) { await mend(); if (near.length <= 2 && bot.health >= 14) { await lootGraves(2); if (has('blaze_rod') >= n) break; } }
        const inReach = near.filter((e) => reach(e) <= 2.95).sort((x, y) => reach(x) - reach(y))[0];
        if (!inReach && rodsDown(9).some((e) => Math.abs(e.position.y - body.pos.y) < 2)) { await tryDo(() => body.collect(9, 1800, { want: 'blaze_rod' })); if (!rodsDown(4).length) continue; }
        if (!inReach && bot.food < (bot.health < 18 ? 19 : 17) && body.foodCount() && !near.some((e) => e.position.distanceTo(body.pos) < (many <= 2 ? 3.6 : 5))) { await tryDo(() => body.eat()); continue; }
        const prey = inReach || near.filter((e) => Math.abs(e.position.y - body.pos.y) < 3.5 && Math.hypot(e.position.x - mid.x, e.position.z - mid.z) < 6 && body.sees(e)).sort((x, y) => x.position.distanceTo(body.pos) - y.position.distanceTo(body.pos))[0];
        if (prey) {
          const h0 = bot.health, f0 = Date.now(), won = await body.fight(prey, { ms: 5000, flee: low(many), leash: 10, commit: true });
          kills += body.lastFight?.kills ?? (won ? 1 : 0); fightAt = Date.now(); if (body.lastFight?.swings) { swungAt = Date.now(); idleRow = 0; }
          if (!won && process.env.MC_HOST) { const e = prey, d = e.position.minus(body.pos); trace(`miss: ${e.name} at ${d.x.toFixed(1)},${d.y.toFixed(1)},${d.z.toFixed(1)} from us, ${e.position.minus(sp)} from the cage; we ${body.pos.minus(sp)}; ${JSON.stringify(body.lastFight)}`); }
          T.record('skill.blaze.room', !!won || body.lastFight?.kills > 0, Date.now() - f0, `${prey.name}, ${near.length} about, hp ${Math.round(h0)}->${Math.round(bot.health)}`);
          if (Date.now() - saidAt > 15000) { saidAt = Date.now(); trace(`blaze: room: ${kills} down, ${near.length} about, health ${Math.round(bot.health)}, rods ${has('blaze_rod')}/${n}`); }
          continue;
        }
        if (!inRoom()) await goIn();
        await mend(); await body.wait(150);
        if (Date.now() - fightAt > 60000 && !near.length) { trace('blaze: none came for a minute'); break; }
      }
      await leave();
    } finally { body.noReflexFight = false; body.roomFight = false; body.keepFloor = null; }
    T.record('skill.blaze.swordRoom', has('blaze_rod') > r0, Date.now() - t0, `${kills} down, ${heals} heals, rods ${r0}->${has('blaze_rod')}`);
    trace(`blaze: sword room: ${kills} down, ${heals} heals, rods ${r0}->${has('blaze_rod')} in ${Math.round((Date.now() - t0) / 1000)}s`);
  }
  const rodsDown = (d = 26) => Object.values(bot.entities).filter((e) => e.name === 'item' && (body.dropName?.(e) || e.getDroppedItem?.()?.name) === 'blaze_rod' && e.position.distanceTo(body.pos) < d).sort((a, b) => a.position.distanceTo(body.pos) - b.position.distanceTo(body.pos));
  async function blazeRods(n) {
    body.phase = 'fighting blazes';
    const tactics = mem.tactics || {}, minHp = Math.max(10, Math.min(16, Number(tactics.blazeMinHealth) || 13)), approach = tactics.blazeApproach || 'alcove';
    // Three diamonds in the pack and a stone sword: two blazes rated a fight it would lose, and it ran (life #243).
    if (!has('diamond_sword') && has('diamond') >= 2 && (has('stick') >= 1 || has('planks') >= 2 || has('log') >= 1)) await tryDo(() => obtain('diamond_sword', 1));
    if (!has('shield') && has('iron_ingot') >= 1 && (has('planks') >= 6 || has('log') >= 2)) await tryDo(() => obtain('shield', 1));
    await tryDo(() => packUp());
    await body.wearBest();
    await tryDo(() => freshPicks(400));
    if (body.dim !== 'the_nether') await usePortal();
    let wayBack = null; // where the walk to the spawner began: the tunnel back to there is dug
    const gotoTarget = async () => {
      let s = mem.places?.blaze_spawner || mem.places?.fortress;
      if (s && body.dim === 'the_nether' && Math.hypot(s.x - body.pos.x, s.z - body.pos.z) > 100) wayBack = body.pos.clone();
      if (!s) { await findFortress(); s = mem.places?.blaze_spawner || mem.places?.fortress; }
      if (s && body.dim === 'the_nether') {
        if (Math.abs(P().y - s.y) > 2 && body.best('pickaxe')) await tryDo(() => toY(s.y));
        // Stop inside its own 1x2 tunnel, at the first place that looks out on the spawner: rock on five sides, and a
        // wither skeleton does not fit. Tunnelling to 3 came out beside the spawner, in the open between a wither skeleton,
        // a skeleton and four blazes: 20 to dead in 24 s (life #687).
        const open = () => { const e = body.pos.offset(0, 1.62, 0), d = new Vec3(s.x + 0.5, s.y + 0.5, s.z + 0.5).minus(e), n = d.norm() || 1; for (let k = 0.8; k < Math.min(4, n - 0.9); k += 0.4) if (body.solid(e.plus(d.scaled(k / n)).floored())) return false; return true; };
        const off = Math.hypot(s.x - body.pos.x, s.z - body.pos.z), there = () => Math.hypot(s.x - body.pos.x, s.z - body.pos.z) < 12 && (open() || !!body.mob(/^blaze$/, 10)), inRoom = (off <= 8 || (off <= 12 && there())) && Math.abs(P().y - s.y) <= 3 && body.solid(P().offset(0, -1, 0));
        if (inRoom) trace(`blaze: already ${Math.round(Math.hypot(s.x - body.pos.x, s.z - body.pos.z))} from the spawner at ${P()}: boxing in here`);
        else if (body.best('pickaxe')) {
          if (Math.hypot(s.x - body.pos.x, s.z - body.pos.z) > 10) await tryDo(() => tunnelTo(s.x, s.z, 9));
          if (Math.abs(P().y - s.y) > 2) await tryDo(() => toY(s.y));
          // Blazes about count as there: its own cover walls shut the view, and it crept and walled in turn for 3 minutes.
          for (const r of [8, 7, 6, 5, 4]) { if (there() || Math.hypot(s.x - body.pos.x, s.z - body.pos.z) < 5) break; await tryDo(() => tunnelTo(s.x, s.z, r)); }
          trace(`blaze: tunnel mouth at ${P()}, ${Math.round(Math.hypot(s.x - body.pos.x, s.z - body.pos.z))} from the spawner, ${open() ? 'open to it' : 'no view of it'}`);
        } else await tryDo(() => body.near(s, 7, 45000));
        const sp = body.blocks(['spawner'], 48, 1)[0];
        if (sp) { mark('blaze_spawner', sp); s = mem.places.blaze_spawner; }
      }
      return s;
    };
    if (body.dim === 'the_nether') await tryDo(() => fetchGraves(n, mem.places?.blaze_spawner || mem.places?.fortress));
    if (has('blaze_rod') >= n) return;
    let s = await gotoTarget();
    if (body.foodCount() < 2 && bot.food < 18) await tryDo(() => forageMushrooms(3));
    // With a bow too: the alcove for archers was dead 12 s after it stood (life #729), 1 success in 111 calls.
    if (s && body.dim === 'the_nether') {
      // A blaze met on the way ended the tunnel 41 blocks short: on to the spawner itself before anything else.
      const far = () => Math.hypot(s.x - body.pos.x, s.z - body.pos.z);
      for (let k = 0; k < 4 && far() > 12 && bot.health > 0; k++) { trace(`blaze: ${Math.round(far())} short of the spawner; going on`); if (bot.food < 20 && bot.health < 16 && body.foodCount()) await tryDo(() => body.eat()); s = await gotoTarget() || s; body.check(); }
      noteForest(); T.record('skill.blaze.arrive', far() <= 12, 0, `${Math.round(far())} away`);
      const cage = body.blocks(['spawner'], 24, 1)[0];
      // From the lava sea it came up 12 below the room and was shot at from there: 'could not get in' (life #738). To the
      // room's level first, by hand, 8 to 15 out where the rock still covers it.
      if (cage && Math.abs(P().y - cage.y) > 3) {
        const t0 = Date.now(), y0 = P().y, dx = P().x - cage.x, dz = P().z - cage.z, l = Math.hypot(dx, dz), ux = l > 1 ? dx / l : 1, uz = l > 1 ? dz / l : 0;
        const ring = (c) => { const h = Math.hypot(c.x - cage.x, c.z - cage.z); return Math.abs(c.y - cage.y) <= 1 && h >= 8 && h <= 15; };
        const up = await tryDo(() => creep(ring, new Vec3(Math.round(cage.x + ux * 11), cage.y, Math.round(cage.z + uz * 11)), 150000));
        T.record('skill.blaze.level', !!up, Date.now() - t0, `${y0 - cage.y} -> ${P().y - cage.y}`); trace(`blaze: to the room's level: ${y0 - cage.y} -> ${P().y - cage.y} of the spawner, ${Math.round(far())} away, health ${Math.round(bot.health)}`);
      }
      if (cage) await roomChests(n, cage);
      if (cage && has('blaze_rod') >= n) { await quitRoom(cage); return; }
      if (cage) {
        await swordRoom(n, cage, body.roof() !== null && Math.hypot(cage.x - P().x, cage.z - P().z) > 3.5 ? P() : null, Date.now() + 1020000); // the whole task is stopped at 20 min, wherever it stands
        if (has('blaze_rod') < n) throw new Error(`have ${has('blaze_rod')} of ${n} blaze rods`);
        return;
      }
    }
    // Lock the spawner with torches while the alcove and its roof go up, then take them down to farm.
    const spB = body.blocks(['spawner'], 24, 1)[0];
    const locked = spB && body.dim === 'the_nether' ? await tryDo(() => lockSpawner(spB)) : null;
    if (!archerNow() && bot.health >= 14) body.blazeSwordUntil = Date.now() + 25000; // on the way to its place too
    let alcove = s ? await tryDo(() => blazeAlcove(new Vec3(s.x, s.y, s.z))) : null, alcoveRetryAt = 0;
    if (alcove) trace(`blaze: alcove ready at ${alcove.pos} (facing ${alcove.front})`);
    let capped = false;
    if (alcove && !capped && archerNow()) { capped = true; /* without a bow the 47 s of roofing under fire is the fight lost (life #705) */ await tryDo(() => capAlcove(alcove)); }
    if (locked?.length) { await tryDo(() => unlockSpawner(locked)); if (alcove) await tryDo(() => body.goto(new goals.GoalBlock(alcove.pos.x, alcove.pos.y, alcove.pos.z), 20000)); }
    const deadline = Date.now() + 600000, rodsAtStart = has('blaze_rod');
    // Combat watchdog: progress here is kills, not movement. No kill for 4 min while blazes pile up or health falls:
    // back off past the spawner's 16-block range (no new spawns), heal, come back. At most 3 times a trip.
    let lastProgressAt = Date.now(), rods0 = has('blaze_rod'), retreats = 0;
    const combatWatchdog = async () => {
      if (has('blaze_rod') > rods0) { rods0 = has('blaze_rod'); lastProgressAt = Date.now(); return false; }
      if (Date.now() - lastProgressAt < 240000 || retreats >= 3 || !s) return false;
      const many = blazesNear().length;
      if (many < 5 && bot.health >= minHp) return false;
      // Safe in the alcove: stay. Leaving it unhurt with 14 blazes about cost 11 health in 20 s (life #689).
      if (alcove && bot.health >= 10) { lastProgressAt = Date.now(); return false; }
      retreats++; lastProgressAt = Date.now();
      const sp = new Vec3(s.x, s.y, s.z);
      trace(`blaze: combat watchdog: no kill in 4 min, ${many} blazes, health ${Math.round(bot.health)}; backing off past the spawner's range (${retreats}/3)`);
      T.record('skill.blaze.combatWatchdog', true, 0, `${many} blazes hp ${Math.round(bot.health)}`);
      body.noReflexFight = false;
      try { await body.goto(new goals.GoalInvert(new goals.GoalNear(sp.x, sp.y, sp.z, 22)), 40000); } catch (_) { body.check?.(); }
      await tryDo(() => body.wallIn('blaze retreat'));
      for (const w0 = Date.now(); Date.now() - w0 < 60000 && !body.ended && bot.health > 0 && bot.health < 19;) { if (body.foodCount() && bot.food < 20) await tryDo(() => body.eat()); await body.wait(1500); }
      trace(`blaze: back after the retreat at health ${Math.round(bot.health)}, ${has('blaze_rod')} rods`);
      if (alcove) await tryDo(() => body.goto(new goals.GoalBlock(alcove.pos.x, alcove.pos.y, alcove.pos.z), 30000));
      return true;
    };
    let lastBlazeAt = Date.now();
    const blazesNear = () => Object.values(bot.entities).filter((e) => e.name === 'blaze' && e.position.distanceTo(body.pos) < 36 && !((body.ignore?.get(e.id) || 0) > Date.now()));
    const door0 = () => (alcove ? alcove.pos.offset(alcove.front[0], 0, alcove.front[1]) : null);
    const door1 = () => (alcove ? alcove.pos.offset(alcove.front[0], 1, alcove.front[1]) : null);
    let fetchedAt = 0;
    let roundAt = 0, shotAt = Date.now(), peekUntil = 0, shutRounds = 0, peeks = 0, peekRods = has('blaze_rod');
    const looked = new Set(); // sides that showed nothing
    const turnNook = async () => {
      looked.add(String(alcove.front)); if (looked.size >= 4) { looked.clear(); looked.add(String(alcove.front)); }
      const t = await tryDo(() => nookAlcove(new Vec3(s.x, s.y, s.z), { not: [...looked] }));
      T.record('skill.blaze.turn', !!t, 0, `${alcove.front} -> ${t ? t.front : 'none'}`);
      return t || null;
    };
    let storms = 0, preyAt = Date.now(), closer = 0;
    while (has('blaze_rod') < n && Date.now() < deadline) {
      if (Date.now() - roundAt < 150) await body.wait(150); // no branch may spin: one process runs all the bots
      roundAt = Date.now();
      if (!archerNow()) body.blazeSwordUntil = Date.now() + 20000; // the reflex kept walling in while it burned, and the sword never came out
      body.blazeStand = alcove ? { at: alcove.pos.offset(0.5, 0, 0.5), until: Date.now() + 9000 } : null;
      await body.gate();
      if (body.foodCount() > 0 && (bot.food < 18 || (bot.health < 18 && bot.food < 20))) await tryDo(() => body.eat()); // regen stops below 18
      if (bot.health < 11 && bot.food < 18 && !body.foodCount()) { trace(`blaze: low health (${Math.round(bot.health)}) with no food; breaking off with ${has('blaze_rod')} rods`); break; }
      if (!alcove && s && bot.health >= 14 && body.pos.distanceTo(new Vec3(s.x, s.y, s.z)) < 14 && Date.now() - alcoveRetryAt > 30000) {
        alcoveRetryAt = Date.now();
        alcove = await tryDo(() => blazeAlcove(new Vec3(s.x, s.y, s.z)));
        if (alcove) trace(`blaze: alcove ready at ${alcove.pos} (facing ${alcove.front})`);
        if (alcove && !capped && archerNow()) { capped = true; /* without a bow the 47 s of roofing under fire is the fight lost (life #705) */ await tryDo(() => capAlcove(alcove)); }
      }
      if (await combatWatchdog()) continue;
      // Rods fall to the lower floor, out of the 12-block sweep: two blazes shot from the nook and 0 rods (life #689).
      if (bot.health >= 14 && Date.now() - fetchedAt > 8000) {
        const rod = rodsDown()[0];
        const guards = rod ? blazesNear().filter((e) => e.position.distanceTo(rod.position) < 9).length : 0;
        if (rod && guards <= (bot.health >= 18 ? 5 : 2)) { // past 7 it took the rod, could not get back and died in 30 s (life #689)
          fetchedAt = Date.now(); const r0 = has('blaze_rod'), hp0 = bot.health, q = rod.position.clone();
          trace(`blaze: a rod lies at ${q.floored()}, ${Math.round(q.distanceTo(body.pos))} away, ${guards} blazes by it; fetching it`);
          body.blazeStand = null; body.noReflexFight = true;
          try {
            await tryDo(() => body.goto(new goals.GoalNear(q.x, q.y, q.z, 1), 15000));
            await tryDo(() => body.collect(6, 3000, { want: 'blaze_rod' }));
            // Back in, whatever it takes: one failed walk here and it stood in the open until it died.
            for (let k = 0; alcove && k < 4 && body.pos.distanceTo(alcove.pos.offset(0.5, 0, 0.5)) > 1.2 && bot.health > 0; k++) { await tryDo(() => body.goto(new goals.GoalBlock(alcove.pos.x, alcove.pos.y, alcove.pos.z), 7000)); if (body.pos.distanceTo(alcove.pos.offset(0.5, 0, 0.5)) > 1.2) await body.wait(150); }
            if (alcove && body.pos.distanceTo(alcove.pos.offset(0.5, 0, 0.5)) > 1.5) { // no way back: out of their reach, into its own tunnel
              const v = body.pos.minus(new Vec3(s.x, s.y, s.z)), m = Math.hypot(v.x, v.z) || 1;
              await tryDo(() => tunnelTo(Math.round(alcove.pos.x + (alcove.pos.x - s.x) / Math.max(1, Math.hypot(alcove.pos.x - s.x, alcove.pos.z - s.z)) * 14), Math.round(alcove.pos.z + (alcove.pos.z - s.z) / Math.max(1, Math.hypot(alcove.pos.x - s.x, alcove.pos.z - s.z)) * 14), 3));
              await tryDo(() => body.wallIn('blaze dash'));
              T.record('skill.blaze.dashLost', body.sealed(), 0, `hp ${Math.round(bot.health)} ${Math.round(m)} from the spawner`);
            }
          } finally { body.noReflexFight = false; }
          body.check();
          if (alcove && body.pos.distanceTo(alcove.pos.offset(0.5, 0, 0.5)) > 1.5) alcove = null; // box in again where it is
          T.record('skill.blaze.fetchRod', has('blaze_rod') > r0, Date.now() - fetchedAt, `hp ${Math.round(hp0)}->${Math.round(bot.health)}`);
          trace(`blaze: rods ${has('blaze_rod')}/${n} after fetching, health ${Math.round(hp0)}->${Math.round(bot.health)}`);
          continue;
        }
      }
      if (!alcove && bot.health < minHp && (bot.food >= 18 || body.foodCount() > 0)) {
        const covered = await tryDo(() => body.wallIn('blaze heal'));
        if (covered || SIDES.some(([x, z]) => body.solid(P().offset(x, 0, z)) && body.solid(P().offset(x, 1, z)))) {
          const w0 = Date.now();
          while (Date.now() - w0 < 25000 && !body.ended && bot.health > 0 && bot.health < Math.min(20, minHp + 3) && (bot.food >= 18 || body.foodCount() > 0)) {
            if (body.foodCount() > 0 && bot.food < 18) await tryDo(() => body.eat());
            await body.wait(1000);
          }
          if (s) {
            const vx = s.x - P().x, vz = s.z - P().z;
            const fd = Math.abs(vx) >= Math.abs(vz) ? [Math.sign(vx) || 1, 0] : [0, Math.sign(vz) || 1];
            for (const p of [P().offset(fd[0], 1, fd[1]), P().offset(fd[0], 0, fd[1])]) {
              if (body.solid(p)) await tryDo(() => body.dig(body.at(p)));
            }
          }
          continue;
        }
      }
      const blazes = blazesNear();
      // With a bow a crowd is the point: sealed in at 4+ blazes it looped here and never reached the shooting (13 min, 0 rods).
      const archer = !!(alcove && has('bow') && has('arrow') >= 4);
      // No bow: at them while they are few, in and out of the alcove; back in under 10 health, and thin a crowd out first.
      if (!archerNow() && blazes.length && s) {
        // Walking out 128 blocks so that a crowd of six vanished left it 40 s in the open without a swing (life #709), after three
        // sword rounds among 4-6 had cost it no health. It stays and fights.
        const pest = body.hostiles(4.5).find((e) => /^(skeleton|wither_skeleton)$/.test(e.name) && Math.abs(e.position.y - body.pos.y) < 2); // the reflex leaves these to this fight
        const prey = pest || blazes.filter((e) => Math.abs(e.position.y - body.pos.y) < 3.2 && e.position.distanceTo(body.pos) < 12).sort((a, b2) => a.position.distanceTo(body.pos) - b2.position.distanceTo(body.pos))[0];
        const go = bot.health >= (blazes.length <= 3 ? 14 : 17);
        if (prey && go && storms < 40) {
          storms++; preyAt = Date.now(); const hp0 = bot.health, r0 = has('blaze_rod'), t0 = Date.now(), had = blazes.length; let won = false;
          body.blazeStand = null; body.noReflexFight = true;
          try {
            won = await body.fight(prey, { ms: 15000, flee: 10, leash: 12, commit: true });
            if (bot.health >= 10) await tryDo(() => body.collect(9, 2500, { want: 'blaze_rod' }));
            if (alcove && bot.health < 14) for (let k = 0; k < 3 && body.pos.distanceTo(alcove.pos.offset(0.5, 0, 0.5)) > 1.2 && bot.health > 0; k++) await tryDo(() => body.goto(new goals.GoalBlock(alcove.pos.x, alcove.pos.y, alcove.pos.z), 6000));
          } finally { body.noReflexFight = false; }
          body.check();
          T.record('skill.blaze.storm', !!won, Date.now() - t0, `${had} about, hp ${Math.round(hp0)}->${Math.round(bot.health)}, rods ${r0}->${has('blaze_rod')}`);
          trace(`blaze: sword: ${had} about, won=${!!won}, health ${Math.round(hp0)}->${Math.round(bot.health)}, rods ${has('blaze_rod')}/${n}`);
          continue;
        }
        // None in sword reach for 25 s: they are not coming here. Nearer, and a new alcove there.
        if (!prey && bot.health >= 14 && Date.now() - preyAt > 25000) {
          preyAt = Date.now();
          if (++closer > 4) throw new Error(`no blaze came into sword reach in ${closer - 1} places; ${blazes.length} about, ${has('blaze_rod')} rods, no bow`);
          const d0 = Math.round(Math.hypot(s.x - body.pos.x, s.z - body.pos.z));
          body.blazeStand = null;
          if (d0 > 4) await tryDo(() => tunnelTo(s.x, s.z, 3));
          alcove = await tryDo(() => blazeAlcove(new Vec3(s.x, s.y, s.z)));
          T.record('skill.blaze.closer', !!alcove, Date.now() - preyAt, `${d0} -> ${Math.round(Math.hypot(s.x - body.pos.x, s.z - body.pos.z))} from the spawner`);
          trace(`blaze: none in sword reach for 25 s; from ${d0} to ${Math.round(Math.hypot(s.x - body.pos.x, s.z - body.pos.z))} blocks from the spawner`);
          continue;
        }
      }
      if (alcove && (bot.health < minHp || (blazes.length >= 3 && !archer && bot.health < 14 && Date.now() > peekUntil))) {
        await tryDo(() => body.goto(new goals.GoalBlock(alcove.pos.x, alcove.pos.y, alcove.pos.z), 12000));
        const d0 = door0(), d1 = door1();
        if ((bot.health < minHp || blazes.length >= 3) && d0 && d1) {
          for (const p of [d0, d1]) if (!body.solid(p)) { const it = FILLER.find((k) => has(k)); if (it) await tryDo(() => body.placeAt(p, it)); }
        }
        const w0 = Date.now(), wMax = bot.health < minHp ? 25000 : 10000;
        while (Date.now() - w0 < wMax && !body.ended && bot.health > 0) {
          if (bot.health >= 17 && blazesNear().length <= 2) break;
          if (body.foodCount() > 0 && bot.food < 18) await tryDo(() => body.eat());
          await body.wait(1000);
        }
        if (bot.health < minHp && (bot.food >= 18 || body.foodCount() > 0)) continue; // still healing: the door stays shut
        // Behind a shut door at full health is idling (11 min of it, life #689, the bow lost): after two rounds open up for 12 s
        // and hit what comes; four looks without a rod and the plan gets its turn (the trip for a bow, or another place).
        if (!archer && blazesNear().length >= 4 && !blazesNear().some((e) => e.position.distanceTo(body.pos) <= 3.8)) {
          if (bot.health < 17 || ++shutRounds < 2) continue;
          shutRounds = 0; peekUntil = Date.now() + 12000;
          T.record('skill.blaze.peek', has('blaze_rod') > peekRods, 0, `${blazesNear().length} blazes, look ${peeks + 1}`);
          if (has('blaze_rod') > peekRods) { peeks = 0; peekRods = has('blaze_rod'); }
          if (++peeks > 4) { mem.blazeStallLife = mem.lives; save(); throw new Error(`no kill in ${peeks - 1} looks out at ${blazesNear().length} blazes without a bow; ${has('blaze_rod')} rods`); }
          if (peeks > 1) { const t = await turnNook(); if (t) alcove = t; }
        }
        if (d1 && body.solid(d1)) await tryDo(() => body.dig(body.at(d1)));
        if (d0 && body.solid(d0)) await tryDo(() => body.dig(body.at(d0)));
      }
      const ws = body.mob(/^wither_skeleton$/, 6);
      if (ws) {
        if (alcove && body.pos.distanceTo(alcove.pos) > 2) await tryDo(() => body.goto(new goals.GoalBlock(alcove.pos.x, alcove.pos.y, alcove.pos.z), 8000));
        body.noReflexFight = true;
        try { await body.fight(ws, { ms: 15000, flee: 8, leash: 12, commit: true }); } finally { body.noReflexFight = false; }
        body.check(); continue;
      }
      if (!blazes.length) {
        await tryDo(() => body.collect(14, 3000, { want: 'blaze_rod' }));
        if (alcove && body.pos.distanceTo(alcove.pos) > 3) await tryDo(() => body.goto(new goals.GoalBlock(alcove.pos.x, alcove.pos.y, alcove.pos.z), 10000));
        else if (s && Math.hypot(body.pos.x - s.x, body.pos.z - s.z) > 12) await tryDo(() => body.near(s, 10, 15000));
        await body.wait(3000);
        if (Date.now() - lastBlazeAt > 90000 && !body.blocks(['spawner'], 32, 1).length) {
          await tryDo(findFortress); s = mem.places?.blaze_spawner || mem.places?.fortress;
          alcove = s ? await tryDo(() => blazeAlcove(new Vec3(s.x, s.y, s.z))) : null;
          lastBlazeAt = Date.now();
        }
        continue;
      }
      lastBlazeAt = Date.now();
      blazes.sort((a, b) => ((Math.abs(a.position.y - body.pos.y) > 3.5 ? 20 : 0) + a.position.distanceTo(body.pos)) - ((Math.abs(b.position.y - body.pos.y) > 3.5 ? 20 : 0) + b.position.distanceTo(body.pos)));
      const target = blazes[0];
      if (target.position.y - body.pos.y > 4 && alcove) {
        await tryDo(() => body.goto(new goals.GoalBlock(alcove.pos.x, alcove.pos.y, alcove.pos.z), 8000));
        await body.wait(3000);
      }
      if (bot.health <= 10) { if (bot.food < 18 && !body.foodCount()) break; continue; }
      if (has('bow') && has('arrow') >= 4 && bot.health >= minHp && (approach === 'bow' || alcove || (target.position.distanceTo(body.pos) > 4.2 && !body.safeStep(1)))) { // from the alcove, any blaze in sight
        const a0 = has('arrow'), r0 = has('blaze_rod'), hp0 = bot.health;
        if (alcove && body.pos.distanceTo(alcove.pos.offset(0.5, 0, 0.5)) > 1.5) await tryDo(() => body.goto(new goals.GoalBlock(alcove.pos.x, alcove.pos.y, alcove.pos.z), 8000));
        const seen = blazes.find((e) => { try { return bot.world.raycast(body.pos.offset(0, 1.62, 0), e.position.offset(0, 0.9, 0).minus(body.pos.offset(0, 1.62, 0)).normalize(), Math.max(1, e.position.distanceTo(body.pos) - 1)) === null; } catch (_) { return true; } });
        if (!seen) { // none in the line of fire: let them come to the front, and after 20 s of that look out of another side
          await body.wait(700);
          if (Date.now() - shotAt > 20000 && s) { const turned = await turnNook(); shotAt = Date.now(); if (turned) alcove = turned; }
          continue;
        }
        shotAt = Date.now();
        body.noReflexFight = true;
        try { for (let k = 0; k < 4 && bot.entities[seen.id] && has('arrow') > 0 && bot.health >= minHp; k++) await tryDo(() => shoot(seen)); } finally { body.noReflexFight = false; }
        const down = !bot.entities[seen.id];
        if (down) { await body.wait(700); trace(`blaze: drops in sight after the kill: ${Object.values(bot.entities).filter((e) => e.name === 'item' && e.position.distanceTo(seen.position) < 12).map((e) => body.dropName?.(e) || '?').join(', ') || 'none'}`); }
        if (has('arrow') === a0) await body.wait(500); // nothing shot: never spin here (15,000 rounds in a few seconds, 25 Dec)
        T.record('skill.blaze.bow', down, 0, `${a0 - has('arrow')} arrows at ${Math.round(seen.position.distanceTo(body.pos))}, hp ${Math.round(hp0)}->${Math.round(bot.health)}`);
        trace(`blaze: bow: ${a0 - has('arrow')} arrows, target ${down ? 'down' : 'still up'}, health ${Math.round(bot.health)}, rods ${has('blaze_rod')}/${n}, ${has('arrow')} arrows left`);
        if (down && bot.health >= minHp && blazesNear().length <= 3) await tryDo(() => body.collect(12, 3500, { want: 'blaze_rod' }));
        if (has('blaze_rod') > r0) T.record('skill.blaze.rod', true, 0, 'bow');
        continue;
      }
      if (blazesNear().length >= 4 && target.position.distanceTo(body.pos) > 4.2 && alcove) {
        await tryDo(() => body.goto(new goals.GoalBlock(alcove.pos.x, alcove.pos.y, alcove.pos.z), 8000));
        await body.wait(2500);
        continue;
      }
      // Few arrows and only one or two blazes about: out, kill the near one, and back in. They hang at 5-10 blocks and shoot
      // at anyone they can see, so waiting in the alcove for one to come into reach brought no kills.
      if (alcove && blazes.length <= 2 && bot.health >= 17 && target.position.distanceTo(body.pos) <= 9 && target.position.y - body.pos.y < 3 && !T.culled('skill.blaze.sally')) {
        const hp0 = bot.health, t0 = Date.now(); let won = false;
        body.blazeStand = null; body.noReflexFight = true;
        try { won = await body.fight(target, { ms: 12000, flee: 0, leash: 10, commit: true }); if (won) await tryDo(() => body.collect(10, 3000, { want: 'blaze_rod' })); } finally { body.noReflexFight = false; }
        body.check();
        T.record('skill.blaze.sally', !!won, Date.now() - t0, `hp ${Math.round(hp0)}->${Math.round(bot.health)} rods ${has('blaze_rod')}`);
        trace(`blaze: sally: won=${!!won}, health ${Math.round(hp0)}->${Math.round(bot.health)}, rods ${has('blaze_rod')}/${n}`);
        body.noReflexFight = true;
        try { await tryDo(() => body.goto(new goals.GoalBlock(alcove.pos.x, alcove.pos.y, alcove.pos.z), 6000)); } finally { body.noReflexFight = false; }
        continue;
      }
      // From the alcove: let them come to the front (they must, to see in) and hit only what is in reach. Chasing out
      // with a 22-block leash is how every fight ended at 4-5 blocks with the blaze above it.
      if (alcove && body.pos.distanceTo(alcove.pos.offset(0.5, 0, 0.5)) < 1.5 && (target.position.distanceTo(body.pos) > 4 || target.position.y - body.pos.y > 2.6)) {
        body.noReflexFight = true;
        try { await bot.lookAt(target.position.offset(0, 1, 0), true); if (body.foodCount() && bot.food < 20 && bot.health < 18) await tryDo(() => body.eat()); await body.wait(1200); } finally { body.noReflexFight = false; }
        continue;
      }
      body.noReflexFight = true;
      let won = false;
      try { won = await body.fight(target, alcove ? { ms: 8000, flee: 0, leash: 2.5, commit: true } : { ms: 20000, flee: 9, leash: 22, commit: true }); }
      finally { body.noReflexFight = false; }
      body.check();
      if (won || bot.health >= 10) { await body.wait(400); await tryDo(() => body.collect(12, 4500, { want: 'blaze_rod' })); }
      trace(`blaze: won=${won}, rods ${has('blaze_rod')}/${n}, health ${Math.round(bot.health)}, food ${bot.food}`);
      if (!won && bot.entities[target.id]) {
        if (alcove) { await tryDo(() => body.goto(new goals.GoalBlock(alcove.pos.x, alcove.pos.y, alcove.pos.z), 8000)); await body.wait(4000); }
        else { await tryDo(() => body.rawBlastWall(target)); await body.wait(3500); }
        if (blazesNear().length <= 2 && bot.health >= minHp + 1 && s && Math.hypot(s.x - body.pos.x, s.z - body.pos.z) > 4) {
          await tryDo(() => tunnelTo(s.x, s.z, 3));
        }
      }
      if (alcove && body.pos.distanceTo(alcove.pos) > 6) await tryDo(() => body.goto(new goals.GoalBlock(alcove.pos.x, alcove.pos.y, alcove.pos.z), 10000));
    }
    // Ten minutes, no rod and the arrows gone: more of the same will not do it. The plan reads this and goes for arrows once.
    if (has('blaze_rod') <= rodsAtStart && has('arrow') < 4 && Date.now() >= deadline) { mem.blazeStallLife = mem.lives; save(); }
    if (has('blaze_rod') < n) throw new Error(`have ${has('blaze_rod')} of ${n} blaze rods`);
  }
  async function barter(n = 8) {
    body.phase = 'bartering piglins';
    if (has('gold_ingot') < n && has('gold_nugget') >= 9) await tryDo(() => craft('gold_ingot', Math.min(n - has('gold_ingot'), Math.floor(has('gold_nugget') / 9))));
    if (!body.armor().some((a) => /golden/.test(a))) { const g = body.items().find((i) => /^golden_(boots|helmet)$/.test(i.name)); if (!g) throw new Error('wear one piece of gold armor first (obtain golden_boots)'); await bot.equip(g, g.name === 'golden_boots' ? 'feet' : 'head'); }
    const before = has('ender_pearl');
    for (let i = 0; i < n && has('gold_ingot'); i++) {
      const pig = body.mob(/^piglin$/, 40) || await explore({ hops: 6, until: () => body.mob(/^piglin$/, 40) });
      if (!pig) throw new Error('found no piglins');
      await body.goto(new goals.GoalFollow(pig, 3), 30000);
      await bot.lookAt(pig.position.offset(0, 1, 0), true);
      await withTimeout(bot.toss(idOf('gold_ingot'), null, 1), 4000, 'toss');
      await body.wait(8000); await body.collect(8, 5000);
    }
    return `got ${has('ender_pearl') - before} pearls`;
  }

  // ---------- stronghold, end ----------
  // One eye of ender thrown: which way it flew from here, kept in mem.eyeThrows; the eye itself is fetched back.
  async function throwEye() {
    const eye = body.find('ender_eye'); if (!eye) throw new Error('no eyes of ender');
    await body.equip(eye);
    const seen = [], n0 = has('ender_eye'), from = body.pos.clone();
    const on = (e) => { if (e.name === 'eye_of_ender') seen.push(e); };
    bot.on('entitySpawn', on);
    try {
      await bot.look(bot.entity.yaw, 0.6, true);
      bot.activateItem(); await body.wait(700);
      const e = seen[0]; if (!e) throw new Error('the eye did not fly');
      await body.wait(1500);
      const end = e.position.clone(), d = Math.hypot(end.x - from.x, end.z - from.z), flat = d < 4;
      // It drops as an item where it ended, some 12 blocks off: without that spot named it stayed there, 4 of 4 lost in the first search.
      await body.wait(2600);
      const drop = () => Object.values(bot.entities).filter((x) => x.name === 'item' && x.position.distanceTo(end) < 24 && /ender_eye/.test(x.getDroppedItem?.()?.name || '')).sort((p, q) => p.position.distanceTo(end) - q.position.distanceTo(end))[0];
      const fell = !!drop();
      for (let k = 0; k < 4 && has('ender_eye') < n0 && drop(); k++) { const at = drop().position; await tryDo(() => body.near(at, 1, 20000)); await body.wait(500); }
      const kept = has('ender_eye') >= n0, t = { x: +from.x.toFixed(2), z: +from.z.toFixed(2), dx: d ? +((end.x - from.x) / d).toFixed(4) : 0, dz: d ? +((end.z - from.z) / d).toFixed(4) : 0, flat };
      T.record('skill.throwEye', true, 0, `${kept ? 'kept' : fell ? 'fell, not fetched' : 'broke'}, ${has('ender_eye')} left`);
      log(`eye of ender flew ${flat ? 'no way off' : `${t.dx}, ${t.dz}`} from ${from.floored()}; ${kept ? 'picked up again' : fell ? 'it fell and was not fetched' : 'it broke'}, ${has('ender_eye')} left`);
      mem.eyeThrows = [...(mem.eyeThrows || []), t].slice(-8); save();
      return t;
    } finally { bot.removeListener('entitySpawn', on); }
  }
  // The throws and the estimate stay in memory: two server restarts sent the first search back to its start each time.
  async function findStronghold() {
    if (body.dim === 'the_nether') await usePortal();
    const frame = () => body.blocks(['end_portal_frame'], 96, 1)[0] || null, off = (p) => Math.hypot(p.x - body.pos.x, p.z - body.pos.z);
    // Feathers for the arrows: no chicken lives near the farm (0 of 151 tries), the way there leads past new country.
    const birds = async () => { if (has('arrow') >= 32 || has('feather') >= 8 || !Object.values(bot.entities).some((e) => e.name === 'chicken' && e.position.distanceTo(body.pos) < 48)) return; const f0 = has('feather'); await tryDo(() => hunt('chicken', 8 - f0, { item: 'feather' })); T.record('skill.stronghold.birds', has('feather') > f0, 0, `${f0}->${has('feather')}`); };
    const known = mem.places?.end_portal, deadline = Date.now() + 3000000; // known: found by an earlier life, no more eyes thrown
    // Nine eyes stay in the pack for the frames: with a crossing known, no more are thrown away for a sharper one.
    const spare = () => has('ender_eye') > 9 || !strongholdFrom(mem.eyeThrows || []);
    let still = 0, digs = 0;
    while (Date.now() < deadline) {
      await body.gate();
      const f = frame(); if (f) { mark('end_portal', f); await body.near(f, 3, 180000); return `end portal at ${f}`; }
      const est = known ? { x: known.x, z: known.z, err: 0 } : strongholdFrom(mem.eyeThrows || []);
      if (est && !known) mem.stronghold = est;
      const last = (mem.eyeThrows || []).at(-1), d = est ? off(est) : Infinity;
      if (est && d < 40 && (known || est.err <= 40 || !spare())) { // above it: dig down and look
        if (++digs > 3) throw new Error(`dug ${digs - 1} times at the stronghold, no portal`);
        // The frames show from some 80 blocks off, but the portal room may lie further than that from the place the eyes point to: once round it.
        if (digs === 2) { for (const [x, z] of [[90, 0], [0, 90], [-90, 0], [0, -90]]) { if (frame()) break; if (body.underground()) await tryDo(() => surface()); await tryDo(() => walkOverland(est.x + x, est.z + z, 12, 180000)); } T.record('skill.stronghold.round', !!frame(), 0, `${est.x},${est.z}`); if (frame()) continue; }
        if (d > 6 || digs > 1) { if (body.underground()) await tryDo(() => surface()); await tryDo(() => walkOverland(est.x, est.z, 5, 120000)); if (frame()) continue; }
        const h = await toY(30, frame) || await stairs(40, 0, frame); if (h) continue;
        await surface(); if (!known && spare()) { await throwEye(); if (strongholdFrom(mem.eyeThrows)?.err > 40) mem.eyeThrows = mem.eyeThrows.slice(-1); save(); } continue;
      }
      if (d > 60) await nightHold(); /* also right after a reconnect in the dark */ await offBridge();
      if (body.underground()) await tryDo(() => surface());
      // A throw from a new place sharpens the crossing: at the first, half way there, and once near.
      if (!known && spare() && (!last || (off(last) > 150 && (!est || d < Math.max(120, Math.min(520, est.err * 2)))))) { await throwEye(); const e = strongholdFrom(mem.eyeThrows); log(`stronghold estimate: ${e ? `${e.x}, ${e.z}, give or take ${e.err}; ${Math.round(off(e))} blocks off` : 'one line only'}`); if (e && off(e) < 40 && e.err > 40) mem.eyeThrows = mem.eyeThrows.slice(-2); continue; }
      // With one line only: along it and off to the side, so the next line crosses it well.
      // A far estimate is come at from the side: a throw from straight ahead on the old line left it 176 blocks unsure, from 300 beside it 20.
      const side = est && !known && last && est.err > 60 && d > 520 ? 300 : 0;
      const aim = side ? { x: est.x - last.dz * side, z: est.z + last.dx * side } : est || { x: last.x + last.dx * 300 - last.dz * 250, z: last.z + last.dz * 300 + last.dx * 250 }, a = Math.max(1, off(aim)), hop = Math.min(a, 200), p0 = body.pos.clone(), t0 = Date.now();
      try { await walkOverland(p0.x + (aim.x - p0.x) * hop / a, p0.z + (aim.z - p0.z) * hop / a, 12, Math.max(45000, Math.min(240000, duskIn()))); } catch (e) { body.check(); log(`  to the stronghold: ${e.message}`); }
      const won = a - off(aim); T.record('skill.stronghold.hop', won > 40 || won > a - 40, Date.now() - t0, `${Math.round(won)} of ${Math.round(hop)}`);
      if (won < 20 && a > 40) { if (++still >= 4) throw new Error(`no nearer to the stronghold from ${P()}, ${Math.round(a)} blocks off`); await tryDo(() => goTo(p0.x + (aim.x - p0.x) * Math.min(1, 60 / a), body.pos.y, p0.z + (aim.z - p0.z) * Math.min(1, 60 / a))); } else still = 0;
      if (est && a <= 40 && est.err > 40 && !known && spare()) { await throwEye(); if (strongholdFrom(mem.eyeThrows)?.err > 40) mem.eyeThrows = mem.eyeThrows.slice(-2); save(); }
      await birds();
    }
    throw new Error(`still on the way to the stronghold near ${JSON.stringify(mem.stronghold)}`);
  }
  const End = require('./dragon')({ body, log, mem, save, findStronghold, changeDim, tryDo, creep, dash, toY: (...a) => toY(...a), takeKitFrom: (w) => takeKitFrom(w) });
  async function enterEnd() { return End.enterEnd(); }
  function bowPitch(dist, dy) { return End.bowPitch(dist, dy); }
  async function shoot(target) { return End.shoot(target); }
  async function dragon() { return End.dragon(); }
  const Beacon = require('./beacon')({ body, log, mem, save, tryDo, changeDim, shoot, obtain: (...a) => obtain(...a), craft: (...a) => craft(...a), goTo: (...a) => goTo(...a), tunnelTo: (...a) => tunnelTo(...a), toY: (...a) => toY(...a), usePortal: (...a) => usePortal(...a), findFortress: (...a) => findFortress(...a), enterEnd: () => End.enterEnd(), leaveEnd: () => End.leaveEnd(), toIsland: () => End.toIsland() });

  // ---------- base chest: spares survive a death ----------
  body.saveMem = save;
  body.makeChest = async () => {
    if (has('chest')) return true;
    const needTable = !has('crafting_table') && !body.blocks(['crafting_table'], 20, 1).length;
    const need = needTable ? 12 : 8;
    const gap = need - has('planks') - has('log') * 4;
    if (gap > 0 && body.dim === 'overworld' && body.roof() === null) {
      const f0 = body.bot.inventory.emptySlotCount();
      if (f0 < 2 && body.tossTempAndRecord) await body.tossTempAndRecord(2 - f0, 'log');
      if (body.bot.inventory.emptySlotCount() >= 1 || has('log') > 0) {
        await tryDo(() => logs(Math.max(1, Math.min(3, Math.ceil(gap / 4)))));
      }
    }
    if (has('planks') + has('log') * 4 < need) return false;
    const f1 = body.bot.inventory.emptySlotCount();
    if (f1 < 2 && body.tossTempAndRecord) await body.tossTempAndRecord(2 - f1, 'chest');
    await obtain('chest', 1, 1);
    await tryDo(() => packUp());
    return has('chest') > 0;
  };
  const baseNear = (r = 300) => { const b = mem.places?.base; return b && b.dim === body.dim && Math.hypot(b.x - body.pos.x, b.z - body.pos.z) < r ? b : null; };
  let openChestKey = null;
  const closeChest = (c) => { try { c.close(); } finally { if (openChestKey) { swarm?.release(openChestKey, botName); openChestKey = null; } } };
  async function openBase(make) {
    let b = baseNear(make ? 80 : 300);
    if (b) { trace(`base: going to the chest at ${b.x},${b.y},${b.z}`); await goTo(b.x, b.y, b.z); }
    let chest = body.blocks(['chest'], 6, 4).filter((q) => `${q.x},${q.y},${q.z}` !== mem.deadChest)[0];
    if (!chest && b && !make) { trace('base: the chest is gone'); delete mem.places.base; save(); throw new Error('the base chest is gone'); }
    if (!chest) {
      if (body.dim !== 'overworld') throw new Error('keep the base in the overworld');
      if (body.underground()) await surface();
      if (!has('chest')) await obtain('chest', 1, 1);
      const blk = await body.placeNear('chest', { clearAbove: true }); chest = blk.position; placed.length = 0;
      trace(`base: placed a new chest at ${chest}`);
    }
    mark('base', chest);
    if (swarm) {
      const k = `chest:${chest.x},${chest.y},${chest.z}`, until = Date.now() + 5000;
      while (!swarm.claim(k, botName, 30000)) { if (Date.now() > until) throw new Error('chest busy'); await body.wait(250); }
      openChestKey = k;
    }
    try { return await withTimeout(bot.openContainer(body.at(chest)), 8000, 'opening the chest'); }
    catch (e) {
      if (openChestKey) { swarm?.release(openChestKey, botName); openChestKey = null; }
      const k = `${chest.x},${chest.y},${chest.z}`; mem.chestFails = mem.chestFails?.k === k ? { k, n: mem.chestFails.n + 1 } : { k, n: 1 };
      if (mem.chestFails.n >= 2) { trace(`base: the chest at ${k} would not open twice; given up`); mem.deadChest = k; delete mem.places.base; delete mem.baseItems; delete mem.chestFails; T.record('base.chestGivenUp', true, 0, ''); }
      save(); throw e;
    }
  }
  function spare() { // what can wait in the chest: second-best gear, surplus materials
    const out = [], keep = { iron_ingot: 3, diamond: has('diamond_sword') ? 0 : 2, gold_ingot: 6, obsidian: 0, coal: 8, raw_iron: (has('bucket') || has('water_bucket') || has('lava_bucket')) ? 0 : Math.max(0, 3 - has('iron_ingot')) };
    const tierOf = (n) => ['wooden', 'stone', 'iron', 'diamond', 'netherite'].indexOf(n.split('_')[0]);
    for (const kind of ['pickaxe', 'sword', 'axe']) {
      const own = body.items().filter((i) => i.name.endsWith('_' + kind)).sort((a, b) => tierOf(b.name) - tierOf(a.name));
      for (const i of own.slice(1)) if (tierOf(i.name) >= 2) out.push([i.name, i.count]);
    }
    for (const [n, k] of Object.entries(keep)) if (has(n) > k && !(n === 'obsidian' && !mem.places?.overworld_portal)) out.push([n, has(n) - k]);
    const logsHeld = body.items().filter((i) => /_log$/.test(i.name)); let extra = has('log') - 8;
    for (const i of logsHeld) { if (extra <= 0) break; const k = Math.min(i.count, extra); out.push([i.name, k]); extra -= k; }
    if (body.foodCount() > 16) { const f = body.foods()[0]; out.push([f.name, Math.min(f.count, body.foodCount() - 16)]); }
    return out;
  }
  async function stash() {
    const list = spare(); if (!list.length) return 'nothing spare to store';
    // A farm chest already beside it: don't walk off to place a new base chest.
    const off = (ch) => Math.hypot(ch.x - body.pos.x, ch.z - body.pos.z), farm = (swarm?.shared?.farmChests || mem.farmChests || []).filter((ch) => (!ch.dim || ch.dim === 'overworld') && !/^(kit|chests)$/.test(ch.kind || '') && off(ch) < 24 && Math.abs(ch.y - body.pos.y) < 8).sort((p, q) => ((q.free > 0) - (p.free > 0)) || off(p) - off(q))[0]; /* one with room first: a full one left the diamonds in the pack */
    if (farm) {
      const pos = new Vec3(Math.floor(farm.x), Math.floor(farm.y), Math.floor(farm.z));
      const key = `chest:${pos.x},${pos.y},${pos.z}`;
      if (!swarm || swarm.claim(key, botName, 25000)) {
        let win;
        try {
          await body.near(pos, 3, 12000);
          const blk = body.at(pos);
          if (blk?.name === 'chest' && !body.solid(pos.offset(0, 1, 0))) {
            win = await withTimeout(bot.openContainer(blk), 8000, 'opening farm chest');
            farm.touchedAt = Date.now();
            const done = [];
            for (const [n, k] of list) { try { await withTimeout(win.deposit(idOf(n), null, k), 5000, 'depositing'); done.push(`${k} ${n}`); } catch (e) { trace(`base: could not store ${n}: ${e.message}`); } }
            farm.stored = farm.stored || {};
            mem.stashedAt = Date.now(); save();
            return `stored ${done.join(', ') || 'nothing'} in the farm chest`;
          }
        } catch (e) { body.check(); }
        finally { try { win?.close(); } catch (_) {} if (swarm) swarm.release(key, botName); }
      }
    }
    const c = await openBase(true);
    const done = [];
    try { for (const [n, k] of list) { try { await withTimeout(c.deposit(idOf(n), null, k), 5000, 'depositing'); done.push(`${k} ${n}`); } catch (e) { trace(`base: could not store ${n}: ${e.message}`); } } }
    finally { mem.baseItems = c.containerItems().map((i) => `${i.name} ${i.count}`); closeChest(c); save(); }
    mem.stashedAt = Date.now(); save();
    trace(`base: chest now holds ${mem.baseItems.join(', ')}`);
    return `stored ${done.join(', ') || 'nothing'}`;
  }
  async function restock() {
    const c = await openBase(false), got = [];
    try { for (const i of c.containerItems()) { if (bot.inventory.emptySlotCount() < 2) break; try { await withTimeout(c.withdraw(i.type, null, i.count), 5000, 'withdrawing'); got.push(`${i.count} ${i.name}`); } catch (e) { trace(`base: could not take ${i.name}: ${e.message}`); } } }
    finally { mem.baseItems = c.containerItems().map((i) => `${i.name} ${i.count}`); closeChest(c); save(); }
    await body.wearBest();
    return `took ${got.join(', ') || 'nothing'}`;
  }

  async function recover() {
    body.phase = 'recovering items';
    const d = mem.death; if (!d) return 'nothing to recover';
    delete mem.death; save();
    if (d.dim !== body.dim) throw new Error('died in another dimension');
    // Every death leaves its pack in a chest where it fell; loose things are gone after 5 minutes, the chest is not.
    const away = () => Math.hypot(d.x - body.pos.x, d.z - body.pos.z), life0 = mem.lives, t0 = Date.now(), n0 = bot.inventory.items().length + body.armor().length;
    if (body.dim === 'overworld') for (let k = 0, still = 0; away() > 40 && k < 20 && still < 3; k++) { if (body.underground()) await tryDo(() => surface()); if (away() > 60) await nightHold(); const a = away(), s = Math.min(a, 200) / a; await tryDo(() => walkOverland(body.pos.x + (d.x + 0.5 - body.pos.x) * s, body.pos.z + (d.z + 0.5 - body.pos.z) * s, 12, Math.max(45000, Math.min(240000, duskIn())))); if (mem.lives !== life0) return 'died on the way'; still = a - away() < 15 ? still + 1 : 0; }
    await goTo(d.x, d.y, d.z); if (Date.now() - d.at < 290000) await body.collect(16, 25000);
    for (const p of body.blocks(['chest'], 10, 20).filter((q) => Math.hypot(q.x - d.x, q.y - d.y, q.z - d.z) <= 6).slice(0, 3)) {
      let w = null; try { if (p.distanceTo(body.pos) > 4.5 || !clearTo(p)) await body.goto(new goals.GoalGetToBlock(p.x, p.y, p.z), 12000); w = await withTimeout(bot.openContainer(body.at(p)), 2500, 'opening the last grave'); await takeKitFrom(w); } catch (_) { body.check(); } finally { try { w?.close(); } catch (_) {} }
    }
    await tryDo(() => body.wearBest()); T.record('skill.recover.chest', bot.inventory.items().length + body.armor().length > n0, Date.now() - t0, `${n0}->${bot.inventory.items().length + body.armor().length}`);
    return `picked up what was left; carrying ${bot.inventory.items().length} stacks`;
  }

  // Telemetry: every call of each subroutine, its time and whether it worked (agent/telemetry.js).
  explore = T.track('skill.explore', explore); dirtForBridge = T.track('skill.dirtForBridge', dirtForBridge); bridgeStep = T.track('skill.bridgeStep', bridgeStep); walkOverland = T.track('skill.walkOverland', walkOverland); goTo = T.track('skill.goTo', goTo); stairs = T.track('skill.stairs', stairs); climbToward = T.track('skill.climbToward', climbToward); tunnelTo = T.track('skill.tunnelTo', tunnelTo); toY = T.track('skill.toY', toY); surface = T.track('skill.surface', surface); escapeLedge = T.track('skill.escapeLedge', escapeLedge); station = T.track('skill.station', station); packUp = T.track('skill.packUp', packUp); smeltWork = T.track('skill.smeltWork', smeltWork); smeltTwin = T.track('skill.smeltTwin', smeltTwin); smelt = T.track('skill.smelt', smelt); craft = T.track('skill.craft', craft); logs = T.track('skill.logs', logs); replant = T.track('skill.replant', replant); ensurePick = T.track('skill.ensurePick', ensurePick); mine = T.track('skill.mine', mine); hunt = T.track('skill.hunt', hunt); plantSeeds = T.track('skill.plantSeeds', plantSeeds); harvestFarm = T.track('skill.harvestFarm', harvestFarm); startFarm = T.track('skill.startFarm', startFarm); breed = T.track('skill.breed', breed); milk = T.track('skill.milk', milk); forageMushrooms = T.track('skill.forageMushrooms', forageMushrooms); forageBerries = T.track('skill.forageBerries', forageBerries); food = T.track('skill.food', food); obtain = T.track('skill.obtain', obtain); sleepNight = T.track('skill.sleepNight', sleepNight); shelter = T.track('skill.shelter', shelter); fillBucket = T.track('skill.fillBucket', fillBucket); pourOnPool = T.track('skill.pourOnPool', pourOnPool); obsidian = T.track('skill.obsidian', obsidian); changeDim = T.track('skill.changeDim', changeDim); usePortal = T.track('skill.usePortal', usePortal); creep = T.track('skill.creep', creep); relight = T.track('skill.relight', relight); roomChests = T.track('skill.roomChests', roomChests); quitRoom = T.track('skill.quitRoom', quitRoom); reachPortal = T.track('skill.reachPortal', reachPortal); fetchGraves = T.track('skill.fetchGraves', fetchGraves); buildPortal = T.track('skill.buildPortal', buildPortal); rackUp = T.track('skill.rackUp', rackUp); findFortress = T.track('skill.findFortress', findFortress); buildBlazeAlcove = T.track('skill.buildBlazeAlcove', buildBlazeAlcove); blazeRods = T.track('skill.blazeRods', blazeRods); barter = T.track('skill.barter', barter); throwEye = T.track('skill.throwEye', throwEye); findStronghold = T.track('skill.findStronghold', findStronghold); enterEnd = T.track('skill.enterEnd', enterEnd); shoot = T.track('skill.shoot', shoot); dragon = T.track('skill.dragon', dragon); openBase = T.track('skill.openBase', openBase); stash = T.track('skill.stash', stash); restock = T.track('skill.restock', restock); recover = T.track('skill.recover', recover);
  // It reported 'ended a hopeless life' at health 15, alive, eight times in a row: say so when it fails.
  const endLife = T.track('skill.endLife', async (opts = {}) => { const d0 = body.deaths; await resetEntombed(opts); body.check(); if (body.deaths === d0 && bot.health > 0 && !body.ended) { mem.endLifeFailAt = Date.now(); save(); throw new Error(`could not end this life at ${P()}`); } return 'ended a hopeless life'; });
  { const sh = shelter; shelter = (...a) => (body.shielded ? body.shielded('shelter', () => sh(...a)) : sh(...a)); }
  // Out of a pocket with bare hands: walk/swim out, else a staircase up dug by hand (dirt in a second, stone in ~7 s).
  // Sealed in under mining fatigue (an elder guardian within 50 blocks renews it every minute): every block is minutes
  // and every path needing one was 'no path' (QwenVoyager4, a stone tube, 90 min). Plan the fewest seconds of digging
  // to open sky over the blocks in view, then dig only those, with the slow-dig guard lifted for this job alone.
  // Trapped with open air beside it: QwenVoyager3 stood 10.5 h on a dirt pillar in a tree (ground 12 below, sky open)
  // while every escape walked, dug up or looked for water. Walk off the edge: a hard fall beats a frozen bot.
  const stepOff = T.track('skill.stepOff', async () => {
    const f = P(), opts = [];
    const open = (c) => !body.solid(c) && !body.solid(c.offset(0, 1, 0)) && !body.lavaNear(c);
    for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) for (const r of [1, 2]) {
      const c = f.offset(x * r, 0, z * r); if (!open(c) || (r === 2 && !open(f.offset(x, 0, z)))) continue;
      if (x && z && (body.solid(f.offset(x, 0, 0)) || body.solid(f.offset(0, 0, z)))) continue;
      let d = 0; while (d < 60 && !body.solid(c.offset(0, -d - 1, 0)) && !body.isWater(c.offset(0, -d - 1, 0))) { if (body.lavaNear(c.offset(0, -d - 1, 0))) { d = 99; break; } d++; }
      if (d < 1 || d >= 60) continue;
      const wet = body.isWater(c.offset(0, -d - 1, 0)) || body.isWater(c);
      // Safe falls first, water landings next, then any fall (a death respawns at home, which still ends the freeze).
      opts.push({ c, d, wet, cost: (d - 3 < bot.health - 2 ? 0 : 100) + (wet ? -20 : 0) + d + r });
      break;
    }
    if (!opts.length) throw new Error(`no edge to step off at ${f}`);
    opts.sort((a, b) => a.cost - b.cost);
    const p0 = body.pos.clone(), d0 = body.deaths;
    for (const o of opts.slice(0, 3)) {
      trace(`stepping off a ${o.d}-block drop${o.wet ? ' into water' : ''} at ${o.c} (trapped at ${f})`);
      try { bot.pathfinder.setGoal(null); } catch (_) {}
      await bot.lookAt(o.c.offset(0.5, 0.2, 0.5), true);
      bot.setControlState('sneak', false); bot.setControlState('sprint', false);
      const keys = ['forward'].concat(body.solid(o.c.offset(0, -1, 0)) || body.isWater(f) ? ['jump'] : []);
      body.heldKeys = { keys, until: Date.now() + 1000 };
      try { for (let i = 0; i < 18; i++) { for (const k of keys) bot.setControlState(k, true); await sleep(50); } }
      finally { const h = body.heldKeys; body.heldKeys = null; if (h?.n) T.record('skill.heldKeysCleared', false, 0, `stepOff ${h.n}`); bot.clearControlStates(); }
      for (let i = 0; i < 50 && !bot.entity.onGround && !bot.entity.isInWater && body.deaths === d0; i++) await sleep(100);
      if (body.deaths !== d0 || body.pos.distanceTo(p0) >= 2.5) { T.record('skill.stepOff.drop', true, 0, `${o.d}${o.wet ? 'w' : ''}`); return `stepped off a ${o.d}-block drop to ${P()}`; }
    }
    throw new Error(`stepping off went nowhere at ${P()}`);
  });
  // Same spot after a dozen escalations (the runner, 5 h on a chest in a waterfall pool: swim up, fall back, 120 times):
  // no planner, no reflex. Hold forward and jump in one straight line, a new direction each try, for up to 12 s.
  const bm = {};
  const bruteMove = T.track('skill.bruteMove', async (k = 0) => {
    const p0 = body.pos.clone(), d0 = body.deaths, yaw = (k * 2.39996) % (2 * Math.PI);
    trace(`brute move: straight out at yaw ${yaw.toFixed(1)} from ${P()} (try ${k})`);
    try { bot.pathfinder.setGoal(null); } catch (_) {}
    body.resettingLife = true;
    try {
      await bot.look(yaw, 0, true);
      const keys = ['forward', 'jump', 'sprint'];
      body.heldKeys = { keys, until: Date.now() + 13000 };
      // Moves of ~1 block after 12 s of forward+jump in open air: count the server's position corrections and the
      // furthest it got, to tell a server snap-back (blocks the client does not see) from a client that never moves.
      bm.snaps = 0; bm.far = 0; const onSnap = () => { bm.snaps++; }; bot.on('forcedMove', onSnap); bm.off = () => bot.removeListener('forcedMove', onSnap);
      for (let i = 0; i < 240 && body.deaths === d0 && body.pos.distanceTo(p0) < 8; i++) { bm.far = Math.max(bm.far, body.pos.distanceTo(p0)); for (const k of keys) bot.setControlState(k, true); await sleep(50); if (i % 10 === 9) await bot.look(yaw, bot.entity.isInWater ? 0.4 : 0, true); }
    } finally { const h = body.heldKeys; body.heldKeys = null; if (h?.n) T.record('skill.heldKeysCleared', false, 0, `bruteMove ${h.n}`); bot.clearControlStates(); body.resettingLife = false; bm.off?.(); }
    const moved = body.pos.distanceTo(p0);
    if (body.deaths === d0 && moved < 2.5) {
      trace(`brute move: ${bm.snaps} server corrections, furthest ${bm.far.toFixed(1)}, vel ${bot.entity.velocity.x.toFixed(2)},${bot.entity.velocity.z.toFixed(2)}, onGround ${bot.entity.onGround}`);
      T.record('skill.bruteMove.snapBack', bm.snaps === 0, 0, `${bm.snaps} snaps far ${bm.far.toFixed(1)}`);
      throw new Error(`brute move went ${moved.toFixed(1)} blocks`);
    }
    return `brute move went ${moved.toFixed(1)} blocks to ${P()}`;
  });
  const patientDigOut = T.track('skill.patientDigOut', async ({ maxMs = 3000000, margin = 50.5 } = {}) => {
    const f0 = P(), t0 = Date.now(), key = (p) => `${p.x},${p.y},${p.z}`;
    // Out of the guardian's 50 blocks is as good as open sky: the fatigue then wears off and digging is normal again.
    // QwenVoyager4 sat 46 from one; open sky was 9 blocks of stone up (over 50 min), out of range 1 or 2 blocks.
    const eg = body.mob(/^elder_guardian$/, 80)?.position?.floored();
    const gd = (p) => (eg ? p.offset(0.5, 0.9, 0.5).distanceTo(eg.offset(0.5, 0.5, 0.5)) : 0), away = (p) => !!eg && gd(p) > margin;
    const dt = (p) => { const k = body.at(p); if (!k || k.boundingBox !== 'block') return 0; if (body.isProtected?.(p) || /bedrock|chest|spawner|portal|obsidian|furnace|crafting/.test(k.name)) return Infinity; const t = bot.digTime(k); return Number.isFinite(t) ? t : Infinity; };
    const sky = (p) => { for (let y = p.y + 2; y < Math.min(p.y + 40, 319); y++) { const k = body.at(new Vec3(p.x, y, p.z)); if (k && k.boundingBox === 'block' && !/leaves|log/.test(k.name)) return false; } return true; };
    const plan = async () => {
      // Binary heap: a linear scan over tens of thousands of open cells would block every bot's event loop.
      const start = P(), best = new Map([[key(start), 0]]), from = new Map(), h = []; let goal = null, goalWet = false, n = 0, far = 0;
      const push = (e) => { h.push(e); let i = h.length - 1; while (i) { const j = (i - 1) >> 1; if (h[j][0] <= h[i][0]) break; [h[i], h[j]] = [h[j], h[i]]; i = j; } };
      const pop = () => { const top = h[0], last = h.pop(); if (h.length) { h[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < h.length && h[l][0] < h[m][0]) m = l; if (r < h.length && h[r][0] < h[m][0]) m = r; if (m === i) break; [h[i], h[m]] = [h[m], h[i]]; i = m; } } return top; };
      const q = { push }; push([0, start]);
      while (h.length && n++ < 60000) {
        if (n % 1500 === 0) { await new Promise((r) => setImmediate(r)); body.check(); } // other bots keep their ticks
        const [c, p] = pop(); if (c > (best.get(key(p)) ?? Infinity)) continue; far = Math.max(far, gd(p));
        // Or deep water beside it: drowning there respawns it at the estate, often far fewer blocks than either.
        const wet = (q) => SIDES.some(([x, z]) => body.isWater(q.offset(x, 0, z)) && body.isWater(q.offset(x, 1, z)));
        if ((sky(p) || away(p) || wet(p)) && !p.equals(start)) { goal = p; goalWet = wet(p) && !sky(p) && !away(p); break; }
        if (c > maxMs) break;
        for (const [dx, dz] of SIDES) for (const dy of [1, 0, -1]) {
          const m = p.offset(dx, dy, dz);
          if (Math.abs(m.x - f0.x) > 10 || Math.abs(m.z - f0.z) > 10 || m.y < f0.y - 6 || m.y > f0.y + 14) continue;
          const cells = dy > 0 ? [p.offset(0, 2, 0), m, m.offset(0, 1, 0)] : dy < 0 ? [m.offset(0, 2, 0), m.offset(0, 1, 0), m] : [m, m.offset(0, 1, 0)];
          if (cells.some((x) => body.lavaNear(x) || body.isWater(x)) || !body.solid(m.offset(0, -1, 0))) continue;
          const w = cells.reduce((a, x) => a + dt(x), 400); if (!Number.isFinite(w)) continue;
          const nc = c + w, k = key(m); if (nc >= (best.get(k) ?? Infinity)) continue;
          best.set(k, nc); from.set(k, p); q.push([nc, m]);
        }
      }
      if (!goal) { trace(`surface: patient dig-out search: ${n} cells, guardian ${eg ? Math.round(gd(start) * 10) / 10 + ' -> best ' + Math.round(far * 10) / 10 : 'unknown'}, open ${h.length}`); return null; }
      const path = []; for (let p = goal; p && !p.equals(start); p = from.get(key(p))) path.unshift(p);
      return { path, ms: best.get(key(goal)), wet: goalWet };
    };
    let pl = await plan();
    if (!pl) throw new Error(`no way to open sky within reach of ${P()} under mining fatigue`);
    trace(`surface: patient dig-out from ${P()}: ${pl.path.length} moves, ~${Math.round(pl.ms / 60000)} min of digging under mining fatigue ${body.fatigue()}`);
    const hold = Date.now() + Math.min(maxMs, pl.ms * 1.5) + 720000; // + 10 min to wait the fatigue out
    (global.watchdogQuiet ||= {})[botName] = Math.max(hold, global.watchdogQuiet[botName] || 0);
    body.slowDigOk = true; let replans = 0, slow = true; const d0 = body.deaths;
    try {
      for (let i = 0; i < pl.path.length; i++) {
        if (Date.now() - t0 > maxMs) throw new Error(`patient dig-out ran ${Math.round(maxMs / 60000)} min; at ${P()}`);
        const p = P(), m = pl.path[i], dy = m.y - p.y;
        const cells = dy > 0 ? [p.offset(0, 2, 0), m, m.offset(0, 1, 0)] : dy < 0 ? [m.offset(0, 2, 0), m.offset(0, 1, 0), m] : [m, m.offset(0, 1, 0)];
        for (const c of cells) for (let k = 0; k < 3 && body.solid(c); k++) { const nm = body.at(c)?.name; trace(`surface: patient dig ${nm} at ${c} (~${Math.round(dt(c) / 1000)} s)`); const d1 = Date.now(), beat = setInterval(() => trace(`surface: still digging ${nm} at ${c}, ${Math.round((Date.now() - d1) / 60000)} min in`), 240000); /* run.js reconnects a bot silent 10 min, which cut every long dig */ try { await body.dig(body.at(c), { force: true }); } finally { clearInterval(beat); } await sleep(100); }
        body.walkOut = true;
        try { await tryDo(() => body.goto(new goals.GoalBlock(m.x, m.y, m.z), 10000)); } finally { body.walkOut = false; }
        if (!P().equals(m)) { await bot.lookAt(m.offset(0.5, 1.6, 0.5), true); bot.setControlState('forward', true); if (dy > 0) bot.setControlState('jump', true); try { await sleep(600); } finally { bot.clearControlStates(); } await sleep(300); }
        if (!P().equals(m)) { if (++replans > 3) throw new Error(`patient dig-out could not step to ${m} from ${P()}`); pl = await plan(); if (!pl) throw new Error(`patient dig-out lost its way at ${P()}`); i = -1; }
      }
      T.record('skill.patientDigOut.rose', P().y - f0.y >= 0, Date.now() - t0, `${f0} -> ${P()}`);
      if (pl.wet) { trace(`surface: dug through to the water at ${P()}; drowning there to respawn at the estate`); slow = false; body.slowDigOk = false; try { await endLife({ force: true }); } catch (e) { trace(`surface: drowning after the dig-out: ${e.message}`); } return `dug through to the water under mining fatigue and ${body.deaths !== d0 ? 'respawned' : 'is at ' + P()}`; }
      if (away(P()) && body.fatigue() >= 2) { // out of range: wait out the effect here rather than walk back into it
        trace(`surface: ${Math.round(P().distanceTo(eg))} from the elder guardian; waiting for the mining fatigue to wear off`);
        const fd = () => { const R = bot.registry, id = (R.effectsByName?.MiningFatigue || R.effectsByName?.mining_fatigue)?.id; return bot.entity?.effects?.[id]?.duration ?? '?'; };
        const w0 = Date.now(), d0 = fd(); let last = d0; while (body.fatigue() >= 2 && Date.now() - w0 < 600000) { await body.wait(5000); last = fd(); }
        // Duration is in server ticks as sent: if it never drops, the guardian keeps renewing it (still in range); if it drops slowly, the server is slow.
        const live = body.mob(/^elder_guardian$/, 80); trace(`surface: fatigue ${body.fatigue() >= 2 ? 'still on' : 'gone'} after ${Math.round((Date.now() - w0) / 60000)} min (duration ${d0} -> ${last}; guardian ${live ? Math.round(live.position.distanceTo(body.pos)) + ' away now' : 'not in view'})`);
        T.record('skill.patientDigOut.fatigueGone', body.fatigue() < 2, Date.now() - w0, `${P()}`);
      }
      return `dug out under mining fatigue to ${P()} in ${Math.round((Date.now() - t0) / 60000)} min`;
    } finally { body.slowDigOk = false; unquiet(); }
  });
  const handDigOut = T.track('skill.handDigOut', async () => {
    (global.watchdogQuiet ||= {})[botName] = Date.now() + 600000;
    try {
      if (await tryDo(() => walkOut())) return `walked out to ${P()}`;
      const g = body.spawnGround?.(), top = body.roof() ?? (g ? g.y : P().y + 20), y0 = P().y, p0h = P();
      // Under open sky the old stop (roof gone) held at once: 899 "did not rise" / "did not move" from pools and pits
      // 5-10 deep. Then the goal is the highest standable ground within 4 blocks, at least 3 up.
      let rimY = null;
      if (body.roof() === null) {
        rimY = y0 + 3;
        for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) for (let dy = 12; dy >= 1; dy--) {
          const q = p0h.offset(dx, dy, dz);
          if (body.solid(q) && !body.solid(q.offset(0, 1, 0)) && !body.solid(q.offset(0, 2, 0))) { rimY = Math.max(rimY, q.y + 1); break; }
        }
      }
      const out = () => (body.roof() === null && (rimY === null || P().y >= rimY - 0.5) ? true : null);
      trace(`surface: digging a staircase up by hand from ${P()} (roof y ${body.roof()}${rimY !== null ? `, rim y ${rimY}` : ''})`);
      await tryDo(() => stairs(Math.min(40, (rimY ?? top) - P().y + 2), 1, out, { allowHand: true, wetOk: true }));
      T.record('skill.handDigOut.rim', rimY === null || P().y >= rimY - 0.5, 0, rimY === null ? 'roofed' : `${y0} -> ${P().y} of ${rimY}`);
      if (body.roof() !== null && P().y < y0 + 3) throw new Error(`hand dig-out did not rise at ${P()}`);
      if (P().y < y0 + 3 && P().distanceTo(p0h) < 2) throw new Error(`hand dig-out: open sky but did not move from ${P()}`);
      return `dug out to ${P()}`;
    } finally { unquiet(); }
  });
  // Trapped with nothing to lose: go at the mobs instead of drowning (746 end_life calls, 43 worked; drowning spent
  // minutes bobbing). Walk to them without digging, swing whatever is in hand, and keep going until out or dead.
  const chargeMobs = T.track('skill.chargeMobs', async (opts = {}) => {
    const d0 = body.deaths, p0 = P(), ms = opts.ms || 90000, until = Date.now() + ms;
    const near = () => body.hostiles(40).filter((m) => m.name !== 'creeper' || opts.creepers !== false).sort((a, b) => a.position.distanceTo(body.pos) - b.position.distanceTo(body.pos));
    if (!near().length) throw new Error('no hostile mobs within 40 to go at');
    (global.watchdogQuiet ||= {})[botName] = Date.now() + ms + 20000;
    body.acceptFateUntil = Date.now() + ms; // reflexes fight rather than flee or hide
    trace(`charge: trapped at ${p0}; going at ${near().slice(0, 3).map((m) => m.name).join(', ')} rather than waiting`);
    body.walkOut = true;
    try {
      while (Date.now() < until && body.deaths === d0 && bot.health > 0) {
        const m = near()[0]; if (!m) break;
        if (m.position.distanceTo(body.pos) > 3) {
          try { await body.goto(new goals.GoalNear(m.position.x, m.position.y, m.position.z, 1), 15000); } catch (e) { if (body.deaths !== d0) break; }
        }
        if (body.deaths !== d0) break;
        if (m.isValid !== false && m.position.distanceTo(body.pos) < 4) { try { if (body.weapon()) await body.equip(body.weapon()); await bot.lookAt(m.position.offset(0, 1, 0), true); bot.attack(m); } catch (_) {} }
        await sleep(600);
        if (P().distanceTo(p0) >= 6 && !body.underground?.()) break; // the walk got it out
        if (Date.now() > until - ms + 20000 && body.pos.distanceTo(p0.offset(0.5, 0, 0.5)) < 1.5) break; // 1% of 790 worked at 95 s each
      }
    } finally { body.walkOut = false; body.acceptFateUntil = 0; unquiet(); }
    if (body.deaths !== d0) return 'went at the mobs and respawned';
    if (P().distanceTo(p0) >= 4) return `went at the mobs; now at ${P()}`;
    throw new Error(`could not reach the mobs from ${p0}`);
  });
  // Stuck: pathfind to some standable block within a 5-block sphere, a few tries at different ones. 'none' means
  // there is nowhere to stand in reach, so the caller should fall or build out instead.
  const hopFailed = new Map();
  const BAD_FLOOR = /lava|magma|fire|cactus|sweet_berry|powder_snow|campfire|pointed_dripstone|wither_rose/;
  const nearHop = T.track('skill.nearHop', async ({ r = 5, tries = 4, ms = 8000 } = {}) => {
    const f = P().floored(), now = Date.now(), open = (b) => b && b.boundingBox === 'empty' && !/lava|water|fire|web|powder_snow|sweet_berry/.test(b.name);
    for (const [k, t] of hopFailed) if (now - t > 300000) hopFailed.delete(k);
    const cands = [];
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) for (let dz = -r; dz <= r; dz++) {
      const d = Math.hypot(dx, dy, dz), hd = Math.hypot(dx, dz); if (d > r || hd < 1 || (hd < 2 && dy < 1)) continue; // a step up beside it counts: the runner's way out of a 1-deep trench was the block next to it
      const q = f.offset(dx, dy, dz), floor = body.at(q.offset(0, -1, 0));
      if (!floor || floor.boundingBox !== 'block' || BAD_FLOOR.test(floor.name)) continue;
      if (!open(body.at(q)) || !open(body.at(q.offset(0, 1, 0)))) continue;
      if (hopFailed.has(q.toString())) continue;
      cands.push({ q, score: d + (dy < -3 ? 3 : 0) + (hd < 2 && body.bot.entity?.isInWater ? 6 : 0) + Math.random() * 2 }); // afloat: climb out beside it first // a bit of chance so it does not retry the same spot
    }
    if (!cands.length) { trace(`near hop: nowhere to stand within ${r} of ${f}`); T.record('skill.nearHop.none', true, 0, `${f}`); return 'none'; }
    cands.sort((a, b) => b.score - a.score);
    const picks = [];
    for (const c of cands) { if (picks.every((x) => x.q.distanceTo(c.q) >= 3)) picks.push(c); if (picks.length >= tries) break; }
    for (const { q } of picks) {
      if (body.cancelled && !body.unsticking) break;
      trace(`near hop: pathing to ${q} (${cands.length} spots in reach)`);
      body.walkOut = true;
      try { await tryDo(() => body.goto(new goals.GoalBlock(q.x, q.y, q.z), ms)); } finally { body.walkOut = false; }
      if (P().floored().distanceTo(q) <= 1.5 || P().distanceTo(f) >= 2.5) { T.record('skill.nearHop.reached', true, 0, `${f}->${q}`); return `hopped to ${P().floored()}`; }
      // The pathfinder plans nothing from flowing water or a half-block (QwenVoyager2 afloat at -93,68,218, 47 spots, all
      // timed out): steer straight at it, forward + jump (swims up in water), for 4 s.
      try {
        await bot.lookAt(q.offset(0.5, 1.2, 0.5), true);
        // Steering blind: only where the ground between here and there holds. In the Nether this went off a ledge into lava at 20 health.
        const safeWay = [0.25, 0.5, 0.75].every((k) => { const c = body.pos.plus(q.offset(0.5, 0, 0.5).minus(body.pos).scaled(k)).floored(); for (let y = 1; y >= -4; y--) { const p = c.offset(0, y, 0); if (body.isLava(p)) return false; if (body.isWater(p) || body.solid(p)) return true; } return false; });
        if (!safeWay && (body.dim === 'the_nether' || !bot.entity.isInWater)) { T.record('skill.nearHop.unsafe', false, 0, `${f}->${q}`); hopFailed.set(q.toString(), Date.now()); continue; }
        bot.setControlState('forward', true); bot.setControlState('jump', true); bot.setControlState('sprint', !bot.entity.isInWater);
        for (let i = 0; i < 20 && P().distanceTo(f) < 2.5; i++) { await new Promise((res) => setTimeout(res, 200)); await bot.lookAt(q.offset(0.5, 1.2, 0.5), true); }
      } catch (_) {} finally { bot.setControlState('forward', false); bot.setControlState('jump', false); bot.setControlState('sprint', false); }
      if (P().distanceTo(f) >= 2.5) { T.record('skill.nearHop.steered', true, 0, `${f}->${P()}`); return `steered to ${P().floored()}`; }
      T.record('skill.nearHop.steered', false, 0, `${f}`);
      hopFailed.set(q.toString(), Date.now());
    }
    T.record('skill.nearHop.reached', false, 0, `${f} ${picks.length} tried`);
    return 'failed';
  });
  const { quarry, bigForest, pearlDen, huntPearls, noteForest, forestKnown } = require('./pearls')({ body, log, mem, save, creep, tunnelTo: (...a) => tunnelTo(...a), toY, tryDo, loot: () => lootGraves(4, 60000), setRoad: (f) => { netherRoad = f; } });
  return { setShaft: (f) => { shaft = f; }, craft, footing, bigForest, dash, freshPicks, pickUses, chargeMobs, nearHop, walkOut, handDigOut, patientDigOut, stepOff, bruteMove, foodRoutes, hasSpare: () => spare().length > 0, endLife, surplus, dirtForBridge, climbToward, tunnelTo, walkOverland, fillBucket, mine, smelt, stash, restock, obtain, explore, goTo, surface, escapeLedge, toY, hunt, food, sleepNight, shelter, nightHold, stockFill, eggGrave, usePortal, relight, creep, fetchGraves, eyeGraves, findFortress, blazeRods, pearlDen, huntPearls, noteForest, forestKnown, barter, findStronghold, enterEnd, dragon, takeEndBed: () => End.takeBed(), toFountain: () => End.toFountain(), witherSkulls: Beacon.witherSkulls, skullStats: () => Beacon.witherSkulls.last || null, fightWither: Beacon.fightWither, placeBeacon: Beacon.placeBeacon, recover, packUp, replant, _smeltWork: smeltWork };
};
