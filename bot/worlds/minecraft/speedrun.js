// The fast road: diamonds in about five minutes and the Nether in about ten, from an empty inventory.
// The server sends every block of the loaded chunks, so ores, lava, water and caves are known before digging:
// targets are picked by x-ray and the descent is a straight shaft down a column checked in advance.
// One call runs the whole pipeline, with no model round trips inside it; a second call resumes where it stopped.
const { goals, Vec3, sleep, withTimeout } = require('./body');
const T = require('../../agent/telemetry');

const LOGS = ['oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log', 'dark_oak_log', 'cherry_log', 'mangrove_log', 'pale_oak_log'];
const IRON = ['iron_ore', 'deepslate_iron_ore'], DIAMOND = ['diamond_ore', 'deepslate_diamond_ore'], COAL = ['coal_ore', 'deepslate_coal_ore'];

module.exports = (body, sk, log, mem, save, opts = {}) => {
  const { swarm = null, botName = body.bot?.username || 'QwenVoyager', botIndex = 0, botCount = 1 } = opts;
  const bot = body.bot, R = bot.registry;
  let hub = null, farm = null; // set by the world once the hub module exists
  const has = (n) => body.count(n);
  const P = () => body.pos.floored();
  const tier = () => Math.max(-1, ...bot.inventory.items().filter((i) => /_pickaxe$/.test(i.name)).map((i) => ['wooden', 'stone', 'iron', 'diamond', 'netherite'].indexOf(i.name.split('_')[0])));
  const tryDo = async (f) => { try { return await f(); } catch (e) { body.check(); log(`  run: ${e.message}`); return null; } };

  // ---- the clock: from the first speedrun call of this life ----
  const clock = () => { const s = Math.round((Date.now() - mem.run.at) / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const phase = (name) => { if (mem.run.marks.some((m) => m.startsWith(name + ' '))) return; mem.run.marks.push(`${name} ${clock()}`); save(); log(`[run] ${clock()} ${name} (life #${mem.lives})`); };
  // A run that made no progress yet (cut off by a restart, or a night spent dug in) starts its clock again.
  const begin = () => { if (!mem.run || mem.run.life !== mem.lives || (!mem.run.marks.length && (mem.lastShelteredAt || 0) > mem.run.at && !body.items().some((i) => /_log$|_planks$|_pickaxe$|_sword$|iron_|diamond/.test(i.name)))) { mem.run = { life: mem.lives, at: Date.now(), marks: [] }; save(); log(`[run] 0:00 start (life #${mem.lives})`); } };

  // ---- hazards, known in advance ----
  const AROUND = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]];
  const hot = (c) => body.isLava(c) || AROUND.some(([x, y, z]) => body.isLava(c.offset(x, y, z)));
  const wet = (c) => body.isWater(c) || AROUND.some(([x, y, z]) => body.isWater(c.offset(x, y, z)));
  function columnSafe(x, z, fromY, toY) { // no lava, water, bedrock or drop of more than 3 between here and toY
    let air = 0;
    // Always look at least 6 below: with the target one block down it checked a single block and dug into a 55-block drop.
    for (let y = fromY - 1; y >= Math.min(toY - 1, fromY - 6); y--) {
      const c = new Vec3(x, y, z), b = body.at(c);
      if (!b || b.name === 'bedrock' || hot(c) || wet(c)) return false; // water beside the shaft floods it
      if (body.isProtected?.(c)) return false; // the refuge floor: digging it failed the run twice at once (life #238)
      if (b.boundingBox === 'empty') { if (++air > 3) return false; } else air = 0;
    }
    return true;
  }
  // A safe column reachable by walking straight along one axis: [dx, dz, steps].
  function sideColumn(f, toY) {
    let best = null;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (let r = 1; r <= 4; r++) {
      const c = f.offset(dx * r, 0, dz * r);
      if (hot(c) || hot(c.offset(0, 1, 0)) || wet(c) || wet(c.offset(0, 1, 0))) break; // corridor blocked
      if (columnSafe(c.x, c.z, f.y, Math.max(toY, f.y - 10))) { if (!best || r < best[2]) best = [dx, dz, r]; break; }
    }
    return best;
  }
  async function stepSide(dx, dz) { // dig the way one block sideways and walk into it
    const f = P(), c = f.offset(dx, 0, dz);
    for (const y of [1, 0]) { const bl = body.at(c.offset(0, y, 0)); if (bl?.boundingBox === 'block') await body.dig(bl); }
    if (!body.solid(c.offset(0, -1, 0))) { const fill = body.items().find((i) => /cobble|dirt|netherrack/.test(i.name)); if (fill) await body.placeAt(c.offset(0, -1, 0), fill.name); }
    await bot.lookAt(new Vec3(c.x + 0.5, body.pos.y + 1.6, c.z + 0.5), true);
    bot.setControlState('forward', true);
    for (let i = 0; i < 30 && !(P().x === c.x && P().z === c.z); i++) await sleep(50);
    bot.clearControlStates(); await center();
  }
  async function center() {
    const c = P();
    if (Math.hypot(body.pos.x - c.x - 0.5, body.pos.z - c.z - 0.5) < 0.3) return;
    for (let k = 0; k < 8 && Math.hypot(body.pos.x - c.x - 0.5, body.pos.z - c.z - 0.5) > 0.2; k++) {
      await bot.lookAt(new Vec3(c.x + 0.5, body.pos.y + 1.6, c.z + 0.5), true);
      bot.setControlState('sneak', true); bot.setControlState('forward', true); await sleep(80); bot.clearControlStates(); await sleep(50);
    }
  }
  // Straight down: one dig per block, three times faster than a staircase. Steps aside when the column is unsafe.
  // A shaft must start on dry ground: water beside the bot makes every dig five times slower and floods the hole.
  async function dryStart() {
    const f = P();
    if (!wet(f) && !wet(f.offset(0, -1, 0)) && columnSafe(f.x, f.z, f.y, f.y - 6)) return;
    const near = (c) => { for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) for (let y = -1; y <= 1; y++) if (body.isWater(c.offset(x, y, z))) return true; return false; };
    let best = null;
    for (let r = 2; r <= 14 && !best; r++) for (let x = -r; x <= r && !best; x++) for (let z = -r; z <= r && !best; z++) {
      if (Math.max(Math.abs(x), Math.abs(z)) !== r) continue;
      const ty = body.topY(f.x + x, f.z + z); if (ty === null) continue;
      const c = new Vec3(f.x + x, ty + 1, f.z + z);
      if (!near(c) && body.solid(c.offset(0, -1, 0)) && columnSafe(c.x, c.z, c.y, c.y - 8)) best = c;
    }
    if (!best) return;
    log(`  run: wet ground here; starting the shaft on dry ground at ${best}`);
    await tryDo(() => body.goto(new goals.GoalBlock(best.x, best.y, best.z), 25000));
  }
  function safeNear(f, toY, from = 2, ok = () => true) {
    for (let r = from; r <= 16; r++) for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z++) {
      if (Math.max(Math.abs(x), Math.abs(z)) !== r) continue;
      for (const dy of [0, -1, 1, -2, 2, -3, 3]) {
        const c = f.offset(x, dy, z);
        if (!body.solid(c.offset(0, -1, 0)) || body.solid(c) || body.solid(c.offset(0, 1, 0)) || wet(c) || wet(c.offset(0, -1, 0))) continue;
        if (columnSafe(c.x, c.z, c.y, Math.max(toY, c.y - 8)) && ok(c)) return c;
      }
    }
    return null;
  }
  // Shaft starts that ended in 'no safe column' (a cave or aquifer below): the next run went to the same spot and failed
  // again in 24 s (life #212). Start 12-30 blocks from any of them for 2 hours.
  const badShafts = () => (mem.badShafts || []).filter((d) => d.dim === body.dim && Date.now() - d.at < 7200000);
  async function awayFromBadShaft() {
    // Only at the start of a shaft, near where the bad one began: at y -14 beside a diamond it climbed 100 blocks back up
    // 'out of the shaft' and wore the iron pickaxe out on the way (life #226).
    let f = P(); const bad = badShafts(); if (!bad.some((d) => Math.hypot(d.x - f.x, d.z - f.z) < 10 && d.y !== undefined && Math.abs(d.y - f.y) < 12)) return;
    // Underground, sideways through the rock at this depth rather than back up: from y 42 it climbed 26 blocks to start
    // again on the surface (life #237).
    if (body.roof() !== null || f.y < 50) {
      const near = bad.filter((d) => Math.hypot(d.x - f.x, d.z - f.z) < 10); let ax = 0, az = 0; for (const d of near) { ax += f.x - d.x; az += f.z - d.z; }
      let n = Math.hypot(ax, az); if (n < 1) { ax = 1; az = 0; n = 1; }
      const tx = Math.round(f.x + (ax / n) * 14), tz = Math.round(f.z + (az / n) * 14);
      log(`  run: a shaft by here found no way down earlier; tunnelling 14 over to ${tx},${tz} at this depth`);
      await tryDo(() => sk.tunnelTo(tx, tz, 2)); return;
    }
    const farOk = (x, z) => !bad.some((d) => Math.hypot(d.x - x, d.z - z) < 12);
    for (let r = 12; r <= 30; r += 3) for (let a = 0; a < 16; a++) {
      const x = Math.round(f.x + r * Math.cos(a * Math.PI / 8)), z = Math.round(f.z + r * Math.sin(a * Math.PI / 8)), ty = body.topY(x, z);
      if (ty === null || !farOk(x, z)) continue;
      const c = new Vec3(x, ty + 1, z);
      if (body.solid(c.offset(0, -1, 0)) && !wet(c) && !wet(c.offset(0, -1, 0)) && columnSafe(x, z, c.y, c.y - 8)) {
        log(`  run: a shaft by here found no way down earlier; starting this one at ${c}`);
        await tryDo(() => sk.walkOverland(x, z, 2)); return;
      }
    }
  }
  async function digDown(toY, until = () => false) {
    await awayFromDanger();
    await awayFromBadShaft();
    if (body.roof() === null) await dryStart();
    let stuck = 0, moves = 0, relocs = 0, digMs = 0, digs = 0; const y0 = P().y, t0 = Date.now(), top = P().clone();
    const noteBad = () => { mem.badShafts = badShafts().concat([{ x: top.x, y: top.y, z: top.z, dim: body.dim, at: Date.now() }]).slice(-12);
      // Kept a day: after two hours it was sent back to the pit at -12,155.
      if (top.y > 55 && body.dim === 'overworld') mem.wetSpots = [...(mem.wetSpots || []).filter((d) => Date.now() - d.at < 86400000 && Math.hypot(d.x - top.x, d.z - top.z) > 8), { x: top.x, z: top.z, at: Date.now() }].slice(-40);
      save(); };
    while (P().y > toY && !until()) {
      await body.gate();
      const f = P();
      if (!columnSafe(f.x, f.z, f.y, Math.max(toY, f.y - 4))) {
        const alt = sideColumn(f, toY);
        if (!alt) { // nothing within 4 blocks in a straight line: walk to the nearest safe column within 16, twice at most
          // Not toward the mobs: the column it walked to (life #209) was a ledge of the cave under spawn with 4 skeletons,
          // 6 zombies and a creeper in it, dead in 8 s. A column with any hostile within 12 of it, or of the way there, is no column.
          const foes = body.hostiles(40), clear = (c) => !foes.some((m) => { const q = m.position; if (q.distanceTo(c) < 12) return true; const t = Math.max(0, Math.min(1, ((q.x - f.x) * (c.x - f.x) + (q.z - f.z) * (c.z - f.z)) / Math.max(1, (c.x - f.x) ** 2 + (c.z - f.z) ** 2))); return Math.hypot(q.x - (f.x + t * (c.x - f.x)), q.z - (f.z + t * (c.z - f.z))) < 6 && Math.abs(q.y - c.y) < 12; });
          // Three mobs within 40 (in caves far off) failed a whole run at 5 min (life #212): loosen in steps rather than give up.
          const loose = (c) => !foes.some((m) => Math.abs(m.position.y - c.y) < 16 && m.position.distanceTo(c) < 7);
          let c = ++relocs <= 2 && (safeNear(f, toY, 2, clear) || safeNear(f, toY, 2, loose) || (foes.length <= 4 && safeNear(f, toY)));
          if (!c && relocs <= 2 && foes.length) log(`  run: every safe column near ${f} has mobs by it or on the way (${foes.length} within 40)`);
          if (!c) { noteBad(); throw new Error(`no safe column down near ${f}`); }
          log(`  run: no safe column at ${f}; moving to ${c} to dig down there`);
          await tryDo(() => body.goto(new goals.GoalBlock(c.x, c.y, c.z), 30000));
          continue;
        }
        if (++moves > 8) throw new Error(`no safe column down near ${f}`);
        log(`  run: lava, water or a drop below ${f}; stepping ${alt[2]} ${alt[0] ? (alt[0] > 0 ? 'east' : 'west') : (alt[1] > 0 ? 'south' : 'north')}`);
        for (let k = 0; k < alt[2]; k++) await stepSide(alt[0], alt[1]);
        continue;
      }
      // Walled in three times in 64 s, one block lower each time, beside a cave of skeletons and a creeper (life #233): the
      // mobs stay, so the shaft moves. Twice here within 2 minutes: dig down somewhere away from them.
      if ((body.wallIns || []).filter((w) => Date.now() - w.at < 120000 && Math.hypot(w.x - f.x, w.z - f.z) < 4).length >= 2) {
        body.wallIns = [];
        const c = ++relocs <= 3 && safeNear(f, toY, 6, (q) => !body.hostiles(40).some((e) => Math.hypot(e.position.x - q.x, e.position.z - q.z) < 12 && Math.abs(e.position.y - q.y) < 20));
        if (!c) { noteBad(); throw new Error(`mobs keep walling it in by the shaft at ${f}`); }
        log(`  run: walled in twice by this shaft at ${f}; digging down at ${c} instead`);
        await tryDo(() => body.goto(new goals.GoalBlock(c.x, c.y, c.z), 30000));
        continue;
      }
      // About to open into a cave with mobs in it (at night they gather there): dig down somewhere else.
      if (body.at(f.offset(0, -2, 0))?.boundingBox === 'empty' && body.hostiles(16).filter((e) => e.position.y < f.y - 1).length >= 2) {
        const c = ++relocs <= 3 && safeNear(f, toY, 6, (q) => !body.hostiles(40).some((e) => e.position.y < q.y && Math.hypot(e.position.x - q.x, e.position.z - q.z) < 12));
        if (!c) throw new Error(`a cave full of mobs below ${f}`);
        log(`  run: a cave with ${body.hostiles(16).filter((e) => e.position.y < f.y - 1).length} mobs below ${f}; digging down at ${c} instead`);
        await tryDo(() => body.goto(new goals.GoalBlock(c.x, c.y, c.z), 30000));
        continue;
      }
      // Digging while falling or not standing takes five times as long: land first.
      for (let i = 0; i < 25 && !bot.entity.onGround; i++) await sleep(40);
      await center();
      const below = body.at(f.offset(0, -1, 0));
      const td = Date.now();
      if (below?.boundingBox === 'block') await body.dig(below, { overDrop: true });
      digMs += Date.now() - td; digs++;
      for (let i = 0; i < 25 && (P().y >= f.y || !bot.entity.onGround); i++) await sleep(40);
      if (P().y >= f.y) { if (++stuck > 6) throw new Error(`stuck digging down at ${f}`); } else stuck = 0;
    }
    const d = y0 - P().y; if (d > 3) log(`  run: shaft ${y0} -> ${P().y}: ${d} blocks in ${((Date.now() - t0) / 1000).toFixed(0)}s (digging ${(digMs / Math.max(1, digs) / 1000).toFixed(2)}s a block)`);
  }

  // ---- x-ray targets ----
  const airAround = (p) => { let n = 0; for (let x = -2; x <= 2; x++) for (let y = -1; y <= 2; y++) for (let z = -2; z <= 2; z++) if (/^(air|cave_air)$/.test(body.at(p.offset(x, y, z))?.name || '')) n++; return n; }; // caves hold mobs
  const cost = (p) => (Math.abs(p.x - body.pos.x) + Math.abs(p.z - body.pos.z)) * 2 + Math.max(0, body.pos.y - p.y) + Math.max(0, p.y - body.pos.y) * 3;
  const dangers = () => (mem.danger || []).filter((d) => d.dim === body.dim && Date.now() - d.at < 21600000);
  // Spawners (dungeons: mossy cobblestone, three skeletons) are seen by x-ray: ore within 12 of one is left alone.
  let spawnerCache = { at: 0, list: [] };
  const spawners = () => { if (Date.now() - spawnerCache.at > 5000) spawnerCache = { at: Date.now(), list: body.blocks(['spawner'], 96, 20) }; return spawnerCache.list; };
  const risky = (p) => dangers().some((d) => Math.hypot(d.x - p.x, d.z - p.z) < 16 && Math.abs(d.y - p.y) < 12) || spawners().some((q) => q.distanceTo(p) < 12);
  const visible = (names, dist, n = 300) => body.blocks(names, dist, n).filter((p) => !body.lavaNear(p) && !body.wetNear(p) && !risky(p)).sort((a, b) => cost(a) - cost(b));
  // Starting a shaft above a cave where a crowd killed it: walk 28 blocks away from that spot first.
  async function awayFromDanger() {
    const ds = dangers().filter((q) => q.y < body.pos.y);
    const clear = (x, z) => Math.min(...ds.map((q) => Math.hypot(q.x - x, q.z - z)));
    if (!ds.length || clear(body.pos.x, body.pos.z) >= 20) return;
    // Several bad spots around spawn: pick the point 28 blocks out that is farthest from all of them, not just one.
    let best = null;
    for (let k = 0; k < 16; k++) { const a = (k / 16) * 2 * Math.PI, x = Math.round(body.pos.x + Math.cos(a) * 28), z = Math.round(body.pos.z + Math.sin(a) * 28), c = clear(x, z); if (!best || c > best.c) best = { x, z, c }; }
    log(`  run: ${ds.length} places where a crowd killed it are close below; starting the shaft at ${best.x},${best.z} (${Math.round(best.c)} from the nearest)`);
    await tryDo(() => (body.roof() === null ? sk.walkOverland(best.x, best.z, 4) : body.goto(new goals.GoalNearXZ(best.x, best.z, 4), 40000)));
  }

  async function mineAt(p, item) {
    if (bot.health < 8) await mend(); // per ore, not per gather: one long gather ran two minutes at 1 health
    // Shafts and tunnels wear the stone pickaxe out: with none left, make another before the ore, not punch it.
    // A wooden one left counts as none for iron: the stone one wore out mid-gather and seven iron ores in a row failed with
    // "no tool that gets anything", the last ones punched by hand (life #232).
    const ht = body.at(p)?.harvestTools, canMine = () => !ht || body.items().some((i) => ht[i.type]);
    if (!body.items().some((i) => /_pickaxe$/.test(i.name)) || !canMine()) {
      const want = canMine() || !/diamond|gold|redstone|emerald/.test(body.at(p)?.name || '') ? 'stone_pickaxe' : 'iron_pickaxe';
      log(`  run: no pickaxe for ${body.at(p)?.name || 'this'}; making a ${want.split('_')[0]} one`); await tryDo(() => sk.obtain(want, 1));
      if (!canMine()) { log(`  run: still no pickaxe for ${body.at(p)?.name}; skipping it`); return false; }
    }
    const before = has(item);
    try {
      if (p.offset(0.5, 0.5, 0.5).distanceTo(body.pos.offset(0, 1.6, 0)) > 4.3) {
        // Down first even when the column here is unsafe: digDown moves over to a safe one. Skipping it let the
        // pathfinder walk 55 blocks down through a lush cave full of mobs, where it fled off a 14-block drop.
        if (body.pos.y - p.y > 3) { if (columnSafe(P().x, P().z, P().y, p.y + 1)) await digDown(p.y + 1); else await tryDo(() => digDown(p.y + 1)); }
        // Far across underground: dig a corridor of its own rather than let the pathfinder walk the caves (a cave
        // with a witch, three zombies and two skeletons on the way to a diamond 56 blocks off).
        if (body.roof() !== null && Math.abs(body.pos.y - p.y) < 4 && Math.hypot(p.x - body.pos.x, p.z - body.pos.z) > 8) await tryDo(() => sk.tunnelTo(p.x, p.z, 2));
        await body.goto(new goals.GoalGetToBlock(p.x, p.y, p.z), 60000);
      }
      await (body.harvestDig ? body.harvestDig(body.at(p), { allowBreach: true, maxBreaches: 2 }) : body.dig(body.at(p))); await body.wait(200);
      if (has(item) <= before) await body.collect(6, 5000, { want: item, points: [p] });
      if (has(item) <= before && Object.values(bot.entities || {}).some((e) => e.name === 'item' && e.position.distanceTo(p.offset(0.5, 0.5, 0.5)) < 6 && (!body.dropName || body.dropName(e) === item))) {
        await body.collect(6, 5000, { want: item, points: [p] });
      }
    } catch (e) { body.check(); log(`  run: ${item} at ${p}: ${e.message}`); }
    if (has(item) <= before) body.blacklist(p);
    return has(item) > before;
  }
  async function gather(names, item, want, dist, why) {
    let miss = 0;
    while (has(item) < want) {
      await body.gate();
      // Down to 1 health with food 16 (no healing), it went on mining past skeletons and lava: food first.
      if (bot.health < 8) await mend();
      // Gravel for flint buried it 3 times in 14s: it dug gravel under more gravel. Take column tops at or below the feet first.
      // Walled in five times in 2.5 minutes mining iron by a cave of skeletons (life #233): after two wall-ins here, ores
      // within 10 of the spot are left for elsewhere.
      const hot = (body.wallIns || []).filter((w) => Date.now() - w.at < 120000);
      const crowded = hot.filter((w) => Math.hypot(w.x - body.pos.x, w.z - body.pos.z) < 4).length >= 2;
      if (crowded && !gather.warned) { gather.warned = true; log(`  run: walled in twice here; ${item} within 10 of ${P()} left for elsewhere`); }
      if (!crowded) gather.warned = false;
      // It never left: the wall-in reflex fired again within 2 s each time, a creeper waiting outside (life #233). Tunnel
      // 16 away from the mobs, through the rock, before looking again.
      if (crowded && (body.roof() !== null || P().y < 40)) { // at the bottom of its own shaft the sky is open
        const foes = body.hostiles(24); let ax = 0, az = 0; for (const m of foes) { ax += body.pos.x - m.position.x; az += body.pos.z - m.position.z; }
        const n = Math.hypot(ax, az) || 1, tx = Math.round(body.pos.x + (ax / n) * 16), tz = Math.round(body.pos.z + (az / n) * 16);
        log(`  run: tunnelling 16 away from ${foes.length} mobs, toward ${tx},${tz}`);
        body.wallIns = []; gather.warned = false;
        // The wall-in reflex fired 1 s into the tunnel and sealed it in again (life #233): not while it tunnels away.
        body.escapeUntil = Date.now() + 45000;
        try { await tryDo(() => sk.tunnelTo(tx, tz, 2)); } finally { body.escapeUntil = 0; }
        continue;
      }
      const away = (q) => (!crowded || !hot.some((w) => Math.hypot(w.x - q.x, w.z - q.z) < 10)) && !swarm?.isClaimedPos(body.dim, q, botName, 3);
      let p = visible(names, dist).filter(away)[0];
      if (names.includes('gravel')) {
        const falls = (q) => /gravel|sand$|concrete_powder/.test(bot.blockAt(q.offset(0, 1, 0))?.name || '');
        const score = (q) => q.distanceTo(P()) + (falls(q) ? 40 : 0) + (q.y > P().y + 0.5 ? 20 : 0);
        p = visible(names, dist).filter(away).slice(0, 60).sort((a, b) => score(a) - score(b))[0];
      }
      if (!p) { if (++miss > 3 || P().y < -50) throw new Error(`no ${item} in sight for ${why}`); log(`  run: no ${names[0]} in sight; going down 16`); await digDown(Math.max(-58, P().y - 16)); continue; }
      swarm?.claimPos(body.dim, p, botName, 3, 15000);
      if (!(await mineAt(p, item)) && ++miss > 10) throw new Error(`cannot reach ${item}`);
    }
  }

  // ---- wood: the base chest first, then trees in sight, then a known forest ----
  const leafIds = () => Object.keys(R.blocksByName).filter((n) => /_leaves$/.test(n)).map((n) => R.blocksByName[n].id);
  const leafSet = new Set(leafIds());
  function trees(dist = 128, maxCount = 200) {
    const scan = (r, lim) => body.blocks(LOGS, r, lim).filter((p) => {
      for (let y = 1; y <= 8; y++) { const b = bot.blockAt(p.offset(0, y, 0)); if (!b) return false; if (leafSet.has(b.type)) return true; if (!/_log$|air/.test(b.name)) return false; }
      return false;
    });
    if (dist > 64) {
      const near = scan(64, Math.min(maxCount, 200));
      if (near.length >= 12) return near.sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos));
    }
    const lim = dist > 64 ? Math.min(maxCount, 120) : maxCount;
    return scan(Math.min(dist, 128), lim).sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos));
  }
  function noteForest() {
    const t = trees(48); if (t.length < 12) return; // twelve log blocks is about three trees
    const f = { x: t[0].x, y: t[0].y, z: t[0].z, logs: t.length, at: new Date().toISOString(), dim: body.dim };
    mem.forests = (mem.forests || []).filter((o) => Math.hypot(o.x - f.x, o.z - f.z) > 60).concat([f]).slice(-20); save();
  }
  const baseHolds = (re) => (mem.baseItems || []).some((s) => re.test(s.split(' ')[0]));
  // 4 logs and 6 planks (22 planks' worth) sent it 300 blocks for two more logs: count the planks with the logs.
  const woodHeld = () => has('log') * 4 + has('planks') + Math.floor(has('stick') / 2);
  async function wood(n) {
    if (woodHeld() >= n * 4 - 4) return;
    const b = mem.places?.base;
    if (baseHolds(/_log$|_planks$/) && b && b.dim === body.dim && Math.hypot(b.x - body.pos.x, b.z - body.pos.z) < 250) { log('  run: logs wait in the base chest'); await tryDo(() => sk.restock()); }
    if (woodHeld() >= n * 4 - 4) return;
    // The way to the trees: each life found its own way across the lake (4 to 10 minutes, bridging somewhere new each
    // time). Record the way of a life that got there; later lives walk it, over the bridges already built.
    const t0 = Date.now(), from = body.pos.clone(), crumbs = [];
    const rec = setInterval(() => { const e = bot.entity; if (!e || e.isInWater || !e.onGround || body.dim !== 'overworld') return; const l = crumbs[crumbs.length - 1]; if (!l || Math.hypot(l.x - e.position.x, l.z - e.position.z) >= 5) crumbs.push({ x: Math.floor(e.position.x), y: Math.floor(e.position.y), z: Math.floor(e.position.z) }); }, 700);
    let followed = false;
    const span = (r) => { const a = r.pts[0], z = r.pts[r.pts.length - 1]; return Math.hypot(z.x - a.x, z.z - a.z); };
    try {
    // A route that ends near where it starts is no route across the lake (one recorded a climb out of the spawn cave to a
    // sapling grown at spawn, then sent the next life down into the cave for a tree already cut).
    if (mem.woodRoute && span(mem.woodRoute) < 40) { log('  run: the recorded way to the trees is too short to be the lake crossing; dropping it'); mem.woodRoute = null; save(); }
    const wr = mem.woodRoute;
    if (wr && wr.ms < 240000 && body.dim === 'overworld' && Math.hypot(wr.pts[0].x - from.x, wr.pts[0].z - from.z) < 20 && !trees(40, 40).some((q) => q.distanceTo(body.pos) < 40)) {
      log(`  run: walking the recorded way to the trees (${wr.pts.length} points, ${Math.round(wr.ms / 1000)}s last time)`);
      followed = true; let miss = 0;
      for (const w of wr.pts) { const ok = await tryDo(async () => { await body.goto(new goals.GoalNear(w.x, w.y, w.z, 2), 20000); return true; }); if (!ok && ++miss >= 4) { log('  run: the recorded way is blocked; finding my own'); break; } }
    }
    const t = trees(128, 80).find((q) => body.weapon() || !body.hostiles(48).some((m) => m.position.distanceTo(q) < 12));
    if (!t) {
      // A forest logged here earlier and cut down since (spawn itself: 12 logs, now none) is no forest: forget it, and
      // head for the nearest other one rather than exploring (4:45 for wood, wandering west).
      mem.forests = (mem.forests || []).filter((o) => !(o.dim === body.dim && Math.hypot(o.x - body.pos.x, o.z - body.pos.z) < 40)); save();
      const f = (mem.forests || []).filter((o) => o.dim === body.dim && o.logs >= 40).sort((a, c) => Math.hypot(a.x - body.pos.x, a.z - body.pos.z) - Math.hypot(c.x - body.pos.x, c.z - body.pos.z))[0];
      if (f) { log(`  run: no trees in sight; heading to the forest at ${f.x},${f.z}`); await tryDo(() => sk.goTo(f.x, f.y, f.z)); }
    } else if (t.distanceTo(body.pos) > 32) { log(`  run: nearest tree is ${Math.round(t.distanceTo(body.pos))} blocks away at ${t}`); await tryDo(() => (body.roof() === null ? sk.walkOverland(t.x, t.z, 5) : body.goto(new goals.GoalNear(t.x, t.y, t.z, 3), 120000))); }
    noteForest();
    // Three logs make the table, the pickaxes and the sticks: with 4 in hand it spent 6 minutes under cherry trees
    // whose logs were out of reach, then gave the whole run up.
    body.logsEnough = 4;
    try { await sk.obtain('log', n); } catch (e) { body.check(); if (has('log') + has('planks') / 4 < 3) throw e; log(`  run: ${e.message}; going on with ${has('log')} logs`); }
    } finally { clearInterval(rec); body.logsEnough = 0; }
    const ms = Date.now() - t0, c = mem.spawns?.slice(-1)[0];
    if (has('log') >= 3 && crumbs.length >= 4 && span({ pts: crumbs }) >= 40 && ms < 240000 && c && Math.hypot(c.x - from.x, c.z - from.z) < 24 && (!mem.woodRoute || ms < mem.woodRoute.ms || (followed && ms > mem.woodRoute.ms * 1.5 && !mem.woodRoute.retry))) {
      mem.woodRoute = { pts: crumbs, ms, at: new Date().toISOString(), retry: followed && mem.woodRoute && ms >= mem.woodRoute.ms }; save();
      log(`  run: recorded the way to the trees: ${crumbs.length} points, ${Math.round(ms / 1000)}s`);
    }
  }

  // With a standing portal from an earlier life, the bucket and flint and steel are not needed: 3 iron, not 7.
  // Every overworld portal it has lit or come out of, not only the last: two stood 100 blocks nearer than the one it
  // remembered, 152 away, and it went for obsidian instead, 6 minutes on the water bucket alone, dead by the spawn cave
  // (life #250). The nearest within 300 that has not been found gone.
  const owPortals = () => {
    mem.owPortals ||= [{ x: -47, y: -55, z: 227, dim: 'overworld' }, { x: -13, y: -13, z: 245, dim: 'overworld' }];
    const k = mem.places?.overworld_portal;
    if (k && k.dim === 'overworld' && !mem.owPortals.some((q) => Math.hypot(q.x - k.x, q.z - k.z) < 8 && Math.abs(q.y - k.y) < 8)) { mem.owPortals.push({ x: k.x, y: k.y, z: k.z, dim: 'overworld' }); save(); }
    // A portal found gone stays gone until it is used again: after an hour it was "known" once more, and lives #687 and
    // #688 both walked back to the same empty frame. One it could not get to sits out an hour.
    if (k && k.dim === 'overworld') { const v = mem.owPortals.find((q) => Math.hypot(q.x - k.x, q.z - k.z) < 8 && Math.abs(q.y - k.y) < 8); if (v && !v.okAt && !v.goneAt) v.okAt = Date.now(); }
    return mem.owPortals.filter((q) => (!q.goneAt || (q.okAt || 0) > q.goneAt) && Date.now() - (q.failAt || 0) > 3600000);
  };
  const nearestPortal = () => body.dim !== 'overworld' ? null : owPortals().map((q) => ({ q, d: Math.hypot(q.x - body.pos.x, q.z - body.pos.z) })).filter((o) => o.d < 300).map((o) => ({ q: o.q, d: o.d + Math.abs(o.q.y - body.pos.y) * 1.5 /* down through rock is slower than over grass */ })).sort((a, b) => (a.d + (a.q.okAt ? 0 : 120)) - (b.d + (b.q.okAt ? 0 : 120)))[0]?.q || null; // one it has been through before one only remembered
  const portalKnown = () => !!nearestPortal();
  const ironNeed = () => (portalKnown() ? 3 : 7);
  // Sustainable early food: pick ripe sweet berries without breaking bushes.
  async function pickBerries() {
    if (body.dim !== 'overworld' || body.foodCount() >= 10) return 0;
    const bushes = body.blocks(['sweet_berry_bush'], 20, 40)
      .filter((p) => Number(body.at(p)?.getProperties?.().age ?? 0) >= 2 && !body.lavaNear(p))
      .sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos)).slice(0, 6);
    if (!bushes.length) return 0;
    const before = has('sweet_berries'), until = Date.now() + 15000;
    for (const p of bushes) {
      if (Date.now() > until || body.foodCount() >= 10) break;
      try {
        await body.near(p, 2, 10000);
        const blk = body.at(p);
        if (!blk || blk.name !== 'sweet_berry_bush' || Number(blk.getProperties?.().age ?? 0) < 2) continue;
        await bot.lookAt(p.offset(0.5, 0.5, 0.5), true);
        await withTimeout(bot.activateBlock(blk, new Vec3(0, 1, 0)), 2500, 'picking berries');
        await body.wait(250);
      } catch (e) { body.check(); }
    }
    await tryDo(() => body.collect(4, 1500));
    const got = has('sweet_berries') - before;
    if (got > 0) log(`  run: picked ${got} sweet_berries`);
    return got;
  }
  // ---- the pipeline ----
  async function toDiamonds() {
    // Night, empty-handed, with a lake of drowned between spawn and the trees: two lives died within 6 minutes of
    // respawning in the dark. Wait for morning underground; the clock starts when it sets out.
    if (body.dim === 'overworld' && !body.isDay() && body.hostiles(24, 8).length > 0 && !body.weapon() && !body.best('pickaxe') && Date.now() - (mem.shelterFailedAt || 0) > 300000) {
      log('  run: night with hostiles nearby and nothing in hand; sheltering until clear before setting out');
      const r = await tryDo(() => sk.shelter()); log(`  run: ${r}`);
    }
    begin();
    // Respawned at the hub: the chest holds what earlier lives stored.
    if (hub?.near(40) && (mem.baseItems || []).length && tier() < 2) { log('  run: at the hub; taking what the chest holds'); await tryDo(() => sk.restock()); phase('restock'); }
    if (tier() < 0) {
      body.phase = 'gathering wood';
      await wood(8); phase('wood'); // 8, not 6: out of wood at y 34 with both stone pickaxes worn out, no table to make another, it climbed 17 blocks to an old one and dug by hand for 2 minutes (life #245) // 5 logs, 20 planks: table, wooden and stone tools, all the sticks, some fuel
      await tryDo(() => pickBerries());
      // Three sheep close by are a bed: the respawn point can then move down to the work.
      // Without a hub every death starts at world spawn, which mobs camp at night (four deaths there in an hour). A bed
      // is the best investment there is: three sheep within 48 blocks are worth a bounded detour.
      const sheep = Object.values(bot.entities).filter((e) => e.name === 'sheep' && e.position.distanceTo(body.pos) < 48);
      if (!mem.hub && !body.find('bed') && sheep.length >= 3 && body.isDay()) { log(`  run: ${sheep.length} sheep close by: wool for a bed`); const t = Date.now(); await tryDo(() => sk.obtain('bed', 1)); log(`  run: bed ${body.find('bed') ? 'made' : 'not made'} in ${Math.round((Date.now() - t) / 1000)}s`); }
      body.phase = 'wooden tools';
      await sk.obtain('crafting_table', 1); await sk.obtain('wooden_pickaxe', 1); await sk.obtain('stick', 6);
      // Bare hands lose to one spider; a sword is two planks and a stick, seconds at the table already out.
      if (!body.weapon()) await tryDo(() => sk.obtain('wooden_sword', 1));
      // One farm animal close by is cheap food (now armed); health only regenerates with a nearly full food bar.
      const prey = body.foodCount() < 2 && bot.nearestEntity((e) => /^(cow|pig|sheep|chicken|rabbit)$/.test(e.name || '') && e.position.distanceTo(body.pos) < 24 && Math.abs(e.position.y - body.pos.y) < 5 && sk.surplus(e));
      if (prey) { // capped: a chase is not worth more than half a minute
        log(`  run: a ${prey.name} close by: food`);
        const t = Date.now();
        await tryDo(async () => { if (prey.position.distanceTo(body.pos) > 3) await body.goto(new goals.GoalFollow(prey, 2), 10000); await body.fight(prey, { ms: 12000, flee: 3, leash: 12 }); await body.collect(5, 3000); });
        log(`  run: food hunt ${body.foodCount() ? 'worked' : 'failed'} in ${Math.round((Date.now() - t) / 1000)}s`);
      }
      if (body.foodCount() < 4 && body.mob(/^mooshroom$/, 24)) await tryDo(() => sk.obtain('food', 4));
      await tryDo(() => sk.packUp()); phase('wooden pickaxe');
    }
    const se = mem.tactics?.spawnEscape || 'walk';
    if (se === 'shelter_night' && body.dim === 'overworld' && !body.isDay() && body.hostiles(24, 8).length > 0 && !body.armor().length && Date.now() - (mem.shelterFailedAt || 0) > 300000) {
      body.phase = 'night shelter';
      log('  run: spawnEscape=shelter_night: sheltering before walking off spawn');
      await tryDo(() => sk.shelter());
    }
    // The cave under spawn spreads 30 blocks round it: shafts dug at spawn opened into it run after run (lives #232-#237,
    // a creeper, skeletons, "a cave full of mobs below", 5 minutes for iron). Walk out on the surface first.
    mem.wetSpots ||= (mem.badShafts || []).filter((d) => d.y > 55 && d.dim === 'overworld').map((d) => ({ x: d.x, z: d.z, at: d.at }));
    const noShaft = (x, z, r) => [...badShafts().filter((d) => !(d.y <= 55)), ...(mem.wetSpots || []).filter((d) => Date.now() - d.at < 86400000)].some((d) => Math.hypot(d.x - x, d.z - z) < r);
    { const g = body.spawnGround?.(); if (g && body.dim === 'overworld' && tier() < 2 && ((P().y >= g.y - 3 && Math.hypot(g.x - body.pos.x, g.z - body.pos.z) < 32) || (P().y > 55 && body.roof() === null && noShaft(body.pos.x, body.pos.z, 20)))) { // or stuck where no shaft can start: 38 minutes there (life #740)
      body.phase = 'walking off spawn';
      // ...out and away from where it has died: deaths within 90 of spawn push the heading away.
      let ax = body.pos.x - g.x, az = body.pos.z - g.z;
      if (botCount > 1) { const ang = (botIndex * 2 * Math.PI) / botCount; ax = Math.cos(ang); az = Math.sin(ang); }
      else { const n0 = Math.hypot(ax, az); if (n0 < 2) { ax = 1; az = 0; } else { ax /= n0; az /= n0; } }
      for (const d of (mem.danger || []).filter((d) => d.dim === 'overworld' && Math.hypot(d.x - g.x, d.z - g.z) < 90)) { const dx = g.x - d.x, dz = g.z - d.z, dd = Math.hypot(dx, dz) || 1; ax += (dx / dd) * 0.5 * (d.n || 1); az += (dz / dd) * 0.5 * (d.n || 1); }
      const walkDist = se === 'dig_early' ? 35 : 70;
      const n = Math.hypot(ax, az) || 1; let tx = Math.round(g.x + (ax / n) * walkDist), tz = Math.round(g.z + (az / n) * walkDist);
      // The same heading every life ended in the flooded pit at -12,155 where no shaft can start: 19 of 42 lives lost 6
      // minutes each there. Turn until the ground is dry with rock below, away from shafts that failed.
      { const a0 = Math.atan2(az, ax), rate = (x, z) => { // 3 dry with rock below, 2 not seen yet, 1 dry, 0 no
          if (noShaft(x, z, 20)) return 0; const ty = body.topY(x, z); if (ty === null || ty === undefined) return 2;
          const c = new Vec3(x, ty + 1, z); if (!body.solid(c.offset(0, -1, 0)) || wet(c) || wet(c.offset(0, -1, 0))) return 0; return columnSafe(x, z, c.y, c.y - 8) ? 3 : 1; };
        let top = null; for (const r of [walkDist, 50, 90]) for (const k of [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6, 7, -7, 8, -8, 9]) { const a = a0 + k * Math.PI / 9, x = Math.round(g.x + Math.cos(a) * r), z = Math.round(g.z + Math.sin(a) * r), v = rate(x, z) - Math.abs(k) * 0.05 - Math.abs(r - walkDist) * 0.005; if (v > 0 && (!top || v > top.v)) top = { x, z, v }; }
        if (top) { tx = top.x; tz = top.z; }
        T.record('run.dryHeading', !!top, 0, top ? `rated ${top.v.toFixed(1)}` : 'nowhere'); }
      log(`  run: off the spawn cave first: walking to ${tx},${tz} to dig there`);
      await tryDo(() => sk.walkOverland(tx, tz, 6));
    } }
    if (tier() < 1) {
      body.phase = 'stone tools';
      if (has('cobblestone') + has('cobbled_deepslate') < 11) await digDown(P().y - 30, () => has('cobblestone') + has('cobbled_deepslate') >= 11);
      if (has('cobblestone') + has('cobbled_deepslate') < 11) await gather(['stone', 'deepslate'], 'cobblestone', 11, 8, 'a stone pickaxe');
      await sk.obtain('stone_pickaxe', 1); phase('stone pickaxe');
      // A spare: the shaft and tunnels wear one out before the iron (lives #232, #233), and the remake then needs a table
      // and sticks down there. 3 cobblestone and 2 sticks now, while both are at hand.
      if (has('cobblestone') + has('cobbled_deepslate') >= 3) await tryDo(() => sk.obtain('stone_pickaxe', 2));
      if (!has('stone_sword') && !has('iron_sword') && has('cobblestone') + has('cobbled_deepslate') >= 2) await tryDo(() => sk.obtain('stone_sword', 1));
    }
    // Three diamonds from the chests need no iron pickaxe first.
    if (tier() < 3 && has('diamond') >= 3 && woodHeld() >= 2) { body.phase = 'diamond tools'; await tryDo(() => sk.obtain('diamond_pickaxe', 1)); await tryDo(() => sk.packUp()); if (tier() >= 3) phase('diamond pickaxe'); }
    if (tier() < 2) {
      if (has('iron_ingot') < 3) {
        body.phase = 'mining iron';
        await gather(IRON, 'raw_iron', ironNeed() - has('iron_ingot'), 48, 'iron tools, a bucket and flint and steel'); phase('iron ore');
        if (has('coal') < 3 && visible(COAL, 20)[0]) await tryDo(() => gather(COAL, 'coal', 5, 20, 'fuel, and torches for spawn'));
        if (has('cobblestone') + has('cobbled_deepslate') < 8) await gather(['stone', 'deepslate'], 'cobblestone', 8, 8, 'a furnace');
        body.phase = 'smelting iron';
        await sk.obtain('iron_ingot', Math.min(ironNeed(), has('raw_iron') + has('iron_ingot'))); phase('smelted iron');
      }
      body.phase = 'iron pickaxe';
      await sk.obtain('iron_pickaxe', 1);
      if (has('iron_ingot') >= 3 && !has('bucket') && !has('water_bucket')) await tryDo(() => sk.obtain('bucket', 1));
      // Two sticks for the diamond pickaxe, made now while planks or logs are in the pack: one short stick at diamond
      // depth sent it up a 13-minute staircase to the trees for wood.
      // ...and a third for the diamond sword: in the Nether with 2 diamonds and 1 plank, no sword, and the blazes won (life #255).
      if (has('stick') < 3 && body.items().some((i) => /_(planks|log|stem)$/.test(i.name))) await tryDo(() => sk.obtain('stick', 3));
      if (!has('chest') && has('planks') + has('log') * 4 >= 12) await tryDo(() => sk.obtain('chest', 1));
      await tryDo(() => sk.packUp()); phase('iron pickaxe');
      const eg = mem.tactics?.earlyGear || 'fast';
      if (eg === 'shield' && !has('shield') && has('planks') + has('log') * 4 >= 6) {
        body.phase = 'early iron gear';
        await tryDo(async () => {
          if (has('iron_ingot') < 1 && visible(IRON, 36).length) { if (has('raw_iron') < 1) await gather(IRON, 'raw_iron', 1, 36, 'a shield'); await sk.obtain('iron_ingot', 1); }
          if (has('iron_ingot') >= 1) { await sk.obtain('shield', 1); await body.wearBest(); await sk.packUp(); }
        });
      } else if (eg === 'iron_first' && ((!body.armor().some((a) => /_chestplate$/.test(a)) && !has('iron_chestplate')) || !has('shield')) && (has('iron_ingot') + has('raw_iron') >= 8 || visible(IRON, 36).length)) {
        body.phase = 'early iron gear';
        const whyEg = 'earlyGear took over 90 s', egTimer = setTimeout(() => { body.cancelled = whyEg; }, 90000);
        try {
          const needIron = (!body.armor().some((a) => /_chestplate$/.test(a)) && !has('iron_chestplate') ? 8 : 0) + (!has('shield') ? 1 : 0);
          if (has('iron_ingot') + has('raw_iron') < needIron && visible(IRON, 36).length) await gather(IRON, 'raw_iron', Math.max(1, needIron - has('iron_ingot')), 36, 'early chestplate+shield');
          clearTimeout(egTimer);
          const targetSmelt = Math.min(has('raw_iron') + has('iron_ingot'), needIron);
          if (has('iron_ingot') < targetSmelt && has('raw_iron') > 0) await sk.obtain('iron_ingot', targetSmelt);
          if (!body.armor().some((a) => /_chestplate$/.test(a)) && !has('iron_chestplate') && has('iron_ingot') >= 8) await sk.obtain('iron_chestplate', 1);
          if (!has('shield') && has('iron_ingot') >= 1 && has('planks') + has('log') * 4 >= 6) await sk.obtain('shield', 1);
          await body.wearBest(); await tryDo(() => sk.packUp());
        } catch (e) { if (body.cancelled !== whyEg) { clearTimeout(egTimer); body.check(); } log(`  run: earlyGear: ${e.message}`); }
        finally { clearTimeout(egTimer); if (body.cancelled === whyEg) body.cancelled = null; }
      }
      // A bed already carried is the cheapest insurance there is: set the respawn point down here before anything risky.
      if (hub && !hub.hub() && body.find('bed') && P().y < 10) { const r = await tryDo(() => hub.build()); if (r) { log(`  run: ${r}`); phase('hub'); } }
      // Water for the obsidian mould is easy to reach up here and rare down by the lava.
      if (has('bucket') && !has('water_bucket')) {
        const w = body.blocks(['water'], 48, 3000).filter((q) => Number(body.at(q).getProperties().level ?? 1) === 0 && /air/.test(body.at(q.offset(0, 1, 0))?.name || '')).sort((a, c) => cost(a) - cost(c))[0];
        if (w && cost(w) < 90) { log(`  run: still water at ${w}; filling the bucket now`); await tryDo(() => sk.fillBucket('water', true)); }
      }
    }
    if (has('diamond') < 3 && tier() < 3) {
      body.phase = 'mining diamonds';
      let rounds = 0;
      while (has('diamond') < 3 && rounds++ < 14) {
        await body.gate();
        const d = body.blocks(DIAMOND, 128, 300).filter((p) => !hot(p) && !wet(p) && !wet(p.offset(0, 1, 0)) && airAround(p) < 6 && !risky(p)).sort((a, b) => cost(a) - cost(b))[0];
        if (!d) { log(`  run: no diamond ore within 128; shaft down from y ${P().y}`); await digDown(Math.max(-58, P().y - 32)); continue; }
        log(`  run: diamond ore at ${d}, ${Math.round(d.distanceTo(body.pos))} blocks away`);
        await mineAt(d, 'diamond');
      }
      if (has('diamond') < 3) throw new Error(`found only ${has('diamond')} diamonds`);
      phase('diamonds');
    }
    if (tier() < 3) { body.phase = 'diamond tools'; await sk.obtain('diamond_pickaxe', 1); await tryDo(() => sk.packUp()); phase('diamond pickaxe'); }
    if (has('diamond') >= 2 && !has('diamond_sword')) { body.phase = 'diamond tools'; await tryDo(() => sk.obtain('diamond_sword', 1)); await tryDo(() => sk.packUp()); }
    // After the diamonds (the 5-minute mark first). Unarmoured on hard, two zombies took it from 20 to dead in 7 s, three times this evening, each time with the
    // diamond kit. An iron chestplate (8 iron) takes a third off every hit: up to 90 s for it, from ore in sight; also craft shield/sword/optional full armor here.
    const fullArmor = mem.tactics?.portalPrep === 'full_armor';
    const wantChest = () => !body.armor().some((a) => /_chestplate$/.test(a)) && !has('iron_chestplate');
    const wantShield = () => !has('shield') && (has('planks') + 4 * has('log') >= 6);
    const wantSword = () => !has('diamond_sword') && !has('iron_sword') && has('diamond') < 2;
    const wantHelmet = () => fullArmor && !body.armor().some((a) => /_helmet$/.test(a)) && !has('iron_helmet');
    const wantLegs = () => fullArmor && !body.armor().some((a) => /_leggings$/.test(a)) && !has('iron_leggings');
    if (wantChest() || wantShield() || wantSword() || wantHelmet() || wantLegs()) {
      body.phase = 'crafting iron armor';
      const t = Date.now(), why = 'chestplate took over 120 s', timer = setTimeout(() => { body.cancelled = why; }, 120000);
      const targetIron = (wantChest() ? 8 : 0) + (wantShield() ? 1 : 0) + (wantSword() ? 2 : 0) + (wantHelmet() ? 5 : 0) + (wantLegs() ? 7 : 0) + (portalKnown() ? 0 : ((has('bucket') || has('water_bucket') ? 0 : 3) + (has('flint_and_steel') ? 0 : 1)));
      const craftGear = async () => {
        const smeltTo = Math.min(has('raw_iron') + has('iron_ingot'), Math.max(targetIron, 8));
        if (has('iron_ingot') < smeltTo && has('raw_iron') > 0) await sk.obtain('iron_ingot', smeltTo);
        if (wantChest() && has('iron_ingot') >= 8) await sk.obtain('iron_chestplate', 1);
        if (wantShield() && has('iron_ingot') >= 1) await sk.obtain('shield', 1);
        if (wantSword() && has('iron_ingot') >= 2 && (has('stick') >= 1 || has('planks') >= 2 || has('log') >= 1)) await sk.obtain('iron_sword', 1);
        if (!body.armor().some((a) => /_helmet$/.test(a)) && !has('iron_helmet') && has('iron_ingot') >= 5) await sk.obtain('iron_helmet', 1);
        if (wantLegs() && has('iron_ingot') >= 7) await sk.obtain('iron_leggings', 1);
        await body.wearBest();
        await tryDo(() => sk.packUp());
      };
      try {
        const need = () => targetIron - has('iron_ingot') - has('raw_iron');
        if (need() > 0 && visible(IRON, 36).length) await gather(IRON, 'raw_iron', has('raw_iron') + need(), 36, 'an iron chestplate');
        clearTimeout(timer); // the ore is in hand: the limit was for finding it (it cut off the furnaces, ore mined, 90 s for nothing)
        if (has('raw_iron') + has('iron_ingot') >= 1) await craftGear();
      } catch (e) { if (body.cancelled !== why) { clearTimeout(timer); body.check(); } log(`  run: chestplate: ${e.message}`); }
      finally { clearTimeout(timer); if (body.cancelled === why) body.cancelled = null; }
      // The limit fired mid-gather with 13 raw iron already in the pack (life #208): the ore is the slow part, so make it.
      if ((wantChest() || wantShield() || wantSword() || wantHelmet() || wantLegs()) && has('raw_iron') + has('iron_ingot') >= 1) await tryDo(async () => { await craftGear(); return true; });
      const on = body.armor().some((a) => /_chestplate$/.test(a)); log(`  run: iron chestplate ${on ? 'on' : 'not made'}${has('shield') ? ', shield ready' : ''} in ${Math.round((Date.now() - t) / 1000)}s`); if (on) phase('iron chestplate'); if (has('shield')) phase('shield');
    }
    return `diamond pickaxe at ${clock()} [${mem.run.marks.join(', ')}]`;
  }
  // Health below 10 with nothing to eat cannot heal: food first, capped, and not again for 8 minutes if it found none.
  // Blocks for a perch on the far side: zombies wait at the Nether portal, and with the pillar blocks used up on the
  // climb it had nothing to build with and ran instead (dead in 14 s, a third time).
  const fillers = () => body.items().filter((i) => /^(cobblestone|cobbled_deepslate|netherrack|dirt|andesite|diorite|granite|tuff|stone|deepslate|blackstone)$/.test(i.name)).reduce((a, i) => a + i.count, 0);
  async function perchStock() {
    // Blocks broken in this server's Nether drop nothing (no netherrack in the pack in the whole log): every block
    // for sealing in at the portal and bridging the caverns has to come from here. A fortress search ran dry after
    // one 41-block bridge. A stack, from the stone at hand.
    if (body.dim === 'overworld' && fillers() < 64 && body.best('pickaxe')) await tryDo(() => sk.obtain('cobblestone', has('cobblestone') + 64 - fillers()));
    if (fillers() >= 12) return;
    const near = body.blocks(['stone', 'deepslate', 'andesite', 'diorite', 'granite', 'tuff', 'netherrack', 'dirt'], 6, 40).filter((p) => p.y >= Math.floor(body.pos.y) && p.distanceTo(body.pos) < 4.5);
    for (const p of near) { if (fillers() >= 12) break; await tryDo(() => (body.harvestDig ? body.harvestDig(body.at(p), { allowBreach: false }) : body.dig(body.at(p)))); }
    await tryDo(() => body.collect(5, 3000));
    log(`  run: ${fillers()} blocks in the pack for a perch`);
  }
  async function mend() {
    if (bot.health >= 14 || bot.food >= 18 || Date.now() - (mem.foodFailAt || 0) < 1800000) return;
    if (body.foodCount()) { await tryDo(() => body.eat()); if (bot.food >= 18) return; }
    if (body.dim !== 'overworld' || body.underground()) return;
    if (!body.isDay()) { log(`  run: health ${Math.round(bot.health)} and nothing to eat, but it is night out here; going below instead of to a farm`); return; }
    const chests = swarm?.shared?.farmChests || mem.farmChests || [];
    const hasChestFood = chests.some((ch) => (!ch.dim || ch.dim === 'overworld') && (ch.breadCount ?? ch.stored?.bread ?? 0) > 0 && Math.hypot(ch.x - body.pos.x, ch.z - body.pos.z) <= 80 && Math.abs(ch.y - body.pos.y) <= 24);
    const hasRipeWheat = body.blocks(['wheat'], 36, 80).some((p) => Number(body.at(p)?.getProperties?.().age) >= 7);
    const hasBerries = body.blocks(['sweet_berry_bush'], 24, 1).length > 0;
    const hasHerd = Object.values(bot.entities).some((e) => /^(cow|pig|sheep|chicken|rabbit|mooshroom)$/.test(e.name || '') && e.position.distanceTo(body.pos) < 48 && Object.values(bot.entities).filter((o) => o.name === e.name && o.position.distanceTo(e.position) < 32).length >= 3);
    if (!hasChestFood && has('wheat') < 3 && !hasRipeWheat && !hasBerries && !hasHerd) {
      mem.foodFailAt = Date.now(); save();
      return;
    }
    log(`  run: health ${Math.round(bot.health)} and nothing to eat; grabbing nearby food before going on`);
    const why = 'food search took over 45s', timer = setTimeout(() => { body.cancelled = why; }, 45000);
    try { await sk.obtain('food', 3); } catch (e) { if (body.cancelled !== why) { clearTimeout(timer); body.check(); } log(`  run: food: ${e.message}`); }
    finally { clearTimeout(timer); if (body.cancelled === why) { body.cancelled = null; mem.foodFailAt = Date.now(); save(); } }
  }
  async function toNether() {
    // With the obsidian and a lighter in hand, diamonds no longer matter: a broken diamond pickaxe is no reason to go mining.
    const ready = () => has('obsidian') >= 10 && has('flint_and_steel');
    await mend();
    // A portal stands already: a sword, armour and any pickaxe are enough. It mined 14 minutes for a new diamond pickaxe beside one (life #747).
    const armed = () => /^(diamond|iron|netherite|stone)_sword$/.test(body.weapon()?.name || '') && body.armor().filter((x) => /^(iron|diamond|netherite)_/.test(x)).length >= 2 && vest() && tier() >= 1;
    // Through the portal without a chestplate or bread the plan turned it round at once (life #748): the farm's shelf and bread first.
    const vest = () => body.items().some((i) => /^(iron|diamond|netherite)_chestplate$/.test(i.name)), packed = () => vest() && body.foodCount() >= 8;
    const packUp = async () => { if (packed() || body.dim !== 'overworld' || !farm?.hasSpawnFood?.() || !portalKnown()) return; const f0 = body.foodCount(), t = Date.now(); log(`  run: ${vest() ? '' : 'no chestplate, '}${f0} food: by the farm first`); await tryDo(() => farm.grabFood()); T.record('run.packUp', body.foodCount() >= 8, Date.now() - t, `${f0}->${body.foodCount()} ${vest() ? 'vest' : 'no vest'}`); };
    if (!ready() && tier() >= 2) await packUp(); // geared from here: nothing to mine
    const direct = !ready() && body.dim === 'overworld' && armed() && portalKnown();
    if (direct) { begin(); log('  run: armed, and a portal stands: straight there'); } else if (!ready()) await toDiamonds(); else begin();
    T.record('run.direct', direct, 0, `pick ${tier()}, armour ${body.armor().length}`);
    if (body.dim === 'the_nether') return 'already in the Nether';
    // Piglins attack anyone without gold on, and one killed it 24 s after arriving. Golden boots are 4 gold ore, which
    // x-ray finds at diamond depth: done here, at the bottom, before the climb to the portal. Capped at 2.5 minutes.
    if (!body.armor().some((a) => /^golden_/.test(a)) && !has('golden_boots') && Date.now() - (globalThis.__bootsFailedAt || 0) > 1200000 && (!direct || has('gold_ingot') + has('raw_gold') >= 4)) { // a second try in the same life cost 150 s more for none (life #238)
      body.phase = 'mining gold';
      const t = Date.now(), GOLD = ['gold_ore', 'deepslate_gold_ore'];
      const timer = setTimeout(() => { body.cancelled = 'gold took over 2.5 minutes'; }, 150000);
      let r = null;
      try {
        if (has('gold_ingot') + has('raw_gold') < 4) await gather(GOLD, 'raw_gold', 4 - has('gold_ingot'), 56, 'golden boots');
        if (has('gold_ingot') + has('raw_gold') < 4) throw new Error(`only ${has('gold_ingot') + has('raw_gold')} gold found; boots skipped`); // obtain() then hunted 60 s more for none (life #238)
        await sk.obtain('gold_ingot', 4); await sk.obtain('golden_boots', 1); await tryDo(() => sk.packUp()); r = true;
      } catch (e) { if (body.cancelled !== 'gold took over 2.5 minutes') { clearTimeout(timer); body.check(); } log(`  run: ${e.message}`); } // "no raw_gold to smelt" ended a whole run: the boots are a nicety
      finally { clearTimeout(timer); if (body.cancelled === 'gold took over 2.5 minutes') body.cancelled = null; }
      if (r) { await body.wearBest(); phase('golden boots'); } else globalThis.__bootsFailedAt = Date.now();
      log(`  run: golden boots ${has('golden_boots') || body.armor().some((a) => /^golden_/.test(a)) ? 'made' : 'not made'} in ${Math.round((Date.now() - t) / 1000)}s`);
    }
    await mend();
    if (!direct && !ready()) await packUp();
    // A portal built in an earlier life still stands: walk to it with the gear just made; no obsidian needed.
    const k = nearestPortal();
    if (!ready() && k) {
      body.phase = 'heading to portal';
      log(`  run: the portal from an earlier life is at ${k.x},${k.y},${k.z}; going through it`);
      const away = () => Math.hypot(k.x - body.pos.x, k.z - body.pos.z), t0 = Date.now(), d0 = Math.round(away());
      if (body.roof() === null && Math.abs(k.y - P().y) < 24) await tryDo(() => sk.walkOverland(k.x, k.z, 6, 180000)); // both on the surface
      if (away() < 12 && Math.abs(k.y - P().y) < 12) { /* goTo below does the rest */ }
      else if (k.y - P().y > 4) await tryDo(() => sk.climbToward(k.x, k.y, k.z));
      else if (P().y - k.y > 2 && body.best('pickaxe')) {
        if (P().y - k.y > 12) await tryDo(() => digDown(Math.max(-54, k.y + 1))); // half a second a block; the staircase took 5 minutes for 70
        await tryDo(() => sk.toY(Math.max(-58, k.y)));
      }
      // A corridor of its own: the pathfinder took the caves for a portal 57 blocks off, 6 minutes and 50 blocks the wrong way (life #689).
      for (let i = 0; i < 3 && body.dim === 'overworld' && body.best('pickaxe') && body.roof() !== null && away() > 8; i++) await tryDo(() => sk.tunnelTo(k.x, k.z, 3));
      await tryDo(() => sk.goTo(k.x, k.y, k.z));
      if (body.blocks(['nether_portal'], 12, 1)[0]) {
        await tryDo(() => sk.freshPicks(600)); await perchStock();
        const r = await tryDo(() => sk.usePortal(true));
        // "Standing in the portal did nothing", then the teleport landed 4 s later: wait for it before building another portal.
        for (let i = 0; i < 16 && body.dim !== 'the_nether'; i++) await sleep(500);
        T.record('run.oldPortal', body.dim === 'the_nether', Date.now() - t0, `${d0} blocks`);
        if (body.dim === 'the_nether') { k.okAt = Date.now(); phase('Nether'); await netherEscape(); mem.runs = (mem.runs || []).concat([{ life: mem.lives, marks: mem.run.marks }]).slice(-50); save(); return `${r} [${mem.run.marks.join(', ')}]`; }
      } else if (body.dim === 'overworld' && body.pos.distanceTo(new Vec3(k.x, k.y, k.z)) >= 8) { k.failAt = Date.now(); save(); log(`  run: could not get to that portal (${Math.round(away())} off after ${Math.round((Date.now() - t0) / 1000)}s)`);
      } else if (body.pos.distanceTo(new Vec3(k.x, k.y, k.z)) < 8) { k.goneAt = Date.now(); mem.portalGoneAt = Date.now(); save(); log('  run: the old portal is gone; building a new one'); }
    }
    if (direct && body.dim === 'overworld' && !ready()) await toDiamonds(); // that portal is gone or out of reach: build one
    if (body.dim === 'the_nether') { phase('Nether'); await netherEscape(); mem.runs = (mem.runs || []).concat([{ life: mem.lives, marks: mem.run.marks }]).slice(-50); save(); return `in the Nether [${mem.run.marks.join(', ')}]`; }
    if (!ready() && !has('bucket') && !has('water_bucket') && !has('lava_bucket')) {
      body.phase = 'casting obsidian';
      if (has('iron_ingot') < 3) { await gather(IRON, 'raw_iron', 3 - has('iron_ingot') + (has('flint_and_steel') ? 0 : 1), 48, 'a bucket'); await sk.obtain('iron_ingot', 3 + (has('flint_and_steel') ? 0 : 1)); }
      await sk.obtain('bucket', 1);
    }
    await mend();
    if (!has('flint_and_steel')) {
      if (!has('iron_ingot')) { await gather(IRON, 'raw_iron', 1, 48, 'flint and steel'); await sk.obtain('iron_ingot', 1); }
      if (!has('flint') && has('gravel')) await tryDo(() => sk.obtain('flint', 1)); // re-digs carried gravel in place
      if (!has('flint')) await tryDo(() => gather(['gravel'], 'flint', 1, 32, 'flint'));
      await sk.obtain('flint_and_steel', 1);
    }
    await tryDo(() => sk.packUp()); phase('bucket and flint and steel');
    // The hub: bed (respawn point), chest and furnace down here by the lava. Built once; every later death starts here.
    hub?.verify();
    // A hub with no bed in hand cost a run 6 minutes (a sheep hunt up to y 44, then 'no safe way to dig'): only with one ready.
    const bedReady = () => body.find('bed') || body.items().some((i) => /_wool$/.test(i.name) && i.count >= 3);
    if (!hub?.hub() && (P().y < 10 || mem.hubSite) && bedReady()) { const r = await tryDo(() => hub.build()); if (r) { log(`  run: ${r}`); phase('hub'); } }
    else if (hub?.near(60)) await tryDo(() => sk.stash(true));
    // A second bucket makes casting self-contained (water is kept, lava fetched): 3 iron is about a minute.
    const buckets = () => has('bucket') + has('water_bucket') + has('lava_bucket');
    // Smelting needs a furnace, and a new furnace a table: with no wood that meant a 140-block climb to a forest (life #226).
    const canSmelt = () => has('iron_ingot') >= 3 || has('furnace') || body.blocks(['furnace'], 20, 1).length || has('crafting_table') || has('planks') >= 4 || has('log') || body.blocks(['crafting_table'], 20, 1).length;
    if (has('obsidian') < 10 && buckets() < 2 && !canSmelt()) log('  run: one bucket only; no furnace, table or wood here');
    if (has('obsidian') < 10 && buckets() < 2 && canSmelt()) await tryDo(async () => {
      if (has('iron_ingot') < 3) { await gather(IRON, 'raw_iron', 3 - has('iron_ingot'), 48, 'a second bucket'); await sk.obtain('iron_ingot', 3); }
      await sk.obtain('bucket', has('bucket') + 1); log(`  run: ${buckets()} buckets`);
    });
    if (has('obsidian') < 10) { body.phase = 'casting obsidian'; await sk.obtain('obsidian', 10); phase('10 obsidian'); }
    await tryDo(() => sk.freshPicks(600)); await perchStock();
    body.phase = 'crossing portal';
    const r = await sk.usePortal(true);
    if (body.dim === 'the_nether') { phase('Nether'); await netherEscape(); }
    mem.runs = (mem.runs || []).concat([{ life: mem.lives, marks: mem.run.marks }]).slice(-50); save();
    return `${r} [${mem.run.marks.join(', ')}]`;
  }

  // The zombified piglins at the arrival portal are angry before it does anything: seven killed it 9 s after arriving,
  // the first hit coming from one at arm's length. Down into the netherrack at once, seal the hole, and tunnel away
  // from the crowd before coming up.
  async function netherEscape() {
    if (body.dim !== 'the_nether') return;
    body.phase = 'nether portal cover';
    const zp = () => Object.values(bot.entities).filter((e) => /^zombified_piglin$/.test(e.name || '') && e.position.distanceTo(body.pos) < 32);
    const crowd = zp(); if (crowd.length < 3) return;
    const cx = crowd.reduce((a, e) => a + e.position.x, 0) / crowd.length, cz = crowd.reduce((a, e) => a + e.position.z, 0) / crowd.length;
    let ax = body.pos.x - cx, az = body.pos.z - cz; const m = Math.hypot(ax, az) || 1; ax /= m; az /= m;
    if (Math.hypot(body.pos.x - cx, body.pos.z - cz) < 1) { ax = 1; az = 0; }
    log(`  run: ${crowd.length} zombified piglins at the portal; digging in and tunnelling away`);
    const t0 = Date.now();
    // Off the portal's obsidian: two steps away from the crowd.
    await tryDo(() => body.goto(new goals.GoalNear(Math.round(body.pos.x + ax * 3), P().y, Math.round(body.pos.z + az * 3), 1), 4000));
    const onObs = /obsidian/.test(body.at(P().offset(0, -1, 0))?.name || '');
    const hid = (!onObs && await tryDo(() => body.bunker())) || await tryDo(() => body.wallIn('portal cover'));
    log(`  run: ${hid ? 'sealed in' : 'could not seal in'} after ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    if (body.dim !== 'the_nether') return;
    // Not through the portal behind it: that led back out.
    for (let k = 0; k < 3; k++) { const [sx, sz] = Math.abs(ax) >= Math.abs(az) ? [Math.sign(ax), 0] : [0, Math.sign(az)]; if (![1, 2, 3].some((i) => /nether_portal/.test(body.at(P().offset(sx * i, 0, sz * i))?.name || ''))) break; [ax, az] = [-az, ax]; }
    // On the way to where it is going, when that is known: 56 blocks east for a forest in the west, and back again (life #747).
    const aim = sk.bigForest?.(); let run = aim ? 16 : 80;
    if (aim) {
      const ex = aim.x - body.pos.x, ez = aim.z - body.pos.z, sides = [[Math.sign(ex) || 1, 0, Math.abs(ex)], [0, Math.sign(ez) || 1, Math.abs(ez)]].sort((p, q) => q[2] - p[2]);
      const clear = ([x, z]) => (cx - body.pos.x) * x + (cz - body.pos.z) * z < 3 && ![1, 2, 3].some((i) => /nether_portal|obsidian/.test(body.at(P().offset(x * i, 0, z * i))?.name || ''));
      const s = sides.find(clear); if (s) { [ax, az] = s; run = 28; }
    }
    const tx = Math.round(body.pos.x + ax * run), tz = Math.round(body.pos.z + az * run);
    await tryDo(() => sk.tunnelTo(tx, tz, 4));
    log(`  run: tunnelled to ${P()} (${zp().length} zombified piglins within 32)`);
  }

  // Telemetry: every call of each subroutine, its time and whether it worked (agent/telemetry.js).
  stepSide = T.track('run.stepSide', stepSide); center = T.track('run.center', center); dryStart = T.track('run.dryStart', dryStart); awayFromBadShaft = T.track('run.awayFromBadShaft', awayFromBadShaft); digDown = T.track('run.digDown', digDown); awayFromDanger = T.track('run.awayFromDanger', awayFromDanger); mineAt = T.track('run.mineAt', mineAt); gather = T.track('run.gather', gather); wood = T.track('run.wood', wood); pickBerries = T.track('run.pickBerries', pickBerries); toDiamonds = T.track('run.toDiamonds', toDiamonds); perchStock = T.track('run.perchStock', perchStock); mend = T.track('run.mend', mend); toNether = T.track('run.toNether', toNether); netherEscape = T.track('run.netherEscape', netherEscape);
  return { setHub: (h) => { hub = h; }, setFarm: (f) => { farm = f; }, toDiamonds, toNether, digDown, trees, noteForest, columnSafe };
};
