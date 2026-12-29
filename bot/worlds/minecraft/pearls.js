// Ender pearls from a low den. An enderman is 2.9 tall: it cannot stand under a roof two blocks up, so three by three of
// roof keep it 1.8 from the bot in the middle, past its arm (1.4) and inside the sword's reach (3). A ring of blocks at foot
// height keeps out what is two tall, and leaves a slit at eye height to strike through. One that is angry teleports off when
// its eyes are met within 4 blocks, so far ones are stared at and near ones are struck at the legs, with the roof between the eyes.
const { goals, Vec3, sleep, withTimeout, FILLER } = require('./body');
const T = require('../../agent/telemetry');
const RING = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
const NEED = 24; // blocks for a den: 8 of ring, 9 of roof, a post, and floor
const SOFT = /^(warped_roots|crimson_roots|nether_sprouts|twisting_vines|twisting_vines_plant|weeping_vines|weeping_vines_plant|warped_fungus|crimson_fungus|short_grass|tall_grass|fern|snow|vine)$/;

module.exports = ({ body, log, mem, save, creep, tunnelTo, toY, tryDo, loot = null, setRoad = null }) => {
  const bot = body.bot, trace = (s) => log(`  · ${s}`), has = (n) => body.count(n);
  const fills = () => body.items().filter((i) => FILLER.includes(i.name)).reduce((a, i) => a + i.count, 0);
  const endermen = (d) => Object.values(bot.entities).filter((e) => e.name === 'enderman' && e.isValid !== false && hpOf(e) > 0 && e.position.distanceTo(body.pos) < d);
  const reach = (e) => body.mobReachInfo(e).eyeSurfD;
  const angry = (e) => e.metadata?.[17] === true, // it screams and comes. 18 only says it was looked at once, and stays set
    hpOf = (e) => { const h = Number(e.metadata?.[9]); return Number.isFinite(h) ? h : 40; };
  const lookDown = async () => { if (bot.entity.pitch > -1.1) await bot.look(bot.entity.yaw, -1.3, true); }; // an angry one stands still for as long as it is looked at
  const airy = (p) => !body.solid(p) && !body.isLava(p) && !body.isWater(p);

  // Where a warped forest was seen, for later lives. Called near the fortress and before a hunt. Its floor, not nylium buried in
  // rock: the cell with the most open floor round it, near ones first.
  const openFloor = (p) => airy(p.offset(0, 1, 0)) && airy(p.offset(0, 2, 0)) && airy(p.offset(0, 3, 0));
  function noteForest(r = 64) {
    if (body.dim !== 'the_nether') return null;
    const known = mem.places?.warped_forest || null, floor = body.blocks(['warped_nylium'], r, 3000).filter((p) => openFloor(p) && p.y > 31 && !body.isLava(p.offset(0, -2, 0)));
    if (floor.length < 12) { if (!known && !floor.length) { const w = body.blocks(['warped_stem', 'warped_wart_block'], r, 8); if (w.length >= 8) { (mem.places ||= {}).warped_forest = { x: w[0].x, y: w[0].y, z: w[0].z, dim: body.dim }; save(); } } return known; }
    const set = new Set(floor.map((p) => `${p.x},${p.y},${p.z}`)), room = (p) => { let n = 0; for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) for (const y of [0, 1, -1]) if (set.has(`${p.x + x},${p.y + y},${p.z + z}`)) { n++; break; } return n; };
    let best = null; for (const p of floor.length > 600 ? floor.filter((_, i) => i % Math.ceil(floor.length / 600) === 0) : floor) { const s = room(p) - p.distanceTo(body.pos) * 0.25; if (!best || s > best.s) best = { p, s, n: room(p) }; }
    const q = best.p; mem.places ||= {}; mem.places.warped_forest = { x: q.x, y: q.y + 1, z: q.z, dim: body.dim }; save();
    if (!known || Math.hypot(known.x - q.x, known.z - q.z) > 16) trace(`pearls: warped forest floor at ${q}, ${best.n} of 49 open round it, ${floor.length} open cells seen`);
    return mem.places.warped_forest;
  }
  // Floor inside the warped-forest biome, whatever it is made of: endermen spawn by biome, and nylium alone was 19 cells of it
  // (life #745). One block column in sixteen, straight from the chunk sections.
  function biomeFloor(r = 96) {
    const id = bot.registry.biomesByName?.warped_forest?.id ?? bot.registry.biomesByName?.['minecraft:warped_forest']?.id; if (id === undefined || !bot.world?.getColumn) return [];
    const out = [], me = body.pos.floored(), solid = (col, x, y, z) => bot.registry.blocksByStateId[col.getBlockStateId({ x, y, z })];
    for (let cx = (me.x - r) >> 4; cx <= (me.x + r) >> 4; cx++) for (let cz = (me.z - r) >> 4; cz <= (me.z + r) >> 4; cz++) {
      const col = bot.world.getColumn(cx, cz); if (!col) continue;
      for (let x = 1; x < 16; x += 4) for (let z = 1; z < 16; z += 4) {
        if (Math.hypot(cx * 16 + x - me.x, cz * 16 + z - me.z) > r) continue;
        let air = 0; for (let y = 122; y > 31; y--) { const b = solid(col, x, y, z); if (b?.boundingBox === 'empty' && !/lava|water/.test(b.name)) { air++; continue; } if (air >= 3 && b?.boundingBox === 'block' && !/magma|leaves/.test(b.name) && col.getBiome({ x, y: y + 1, z }) === id) out.push(new Vec3(cx * 16 + x, y, cz * 16 + z)); air = 0; }
      }
    }
    return out;
  }
  // Which chunks of the Nether are warped forest, noted on every trip. The one by the fortress is a sliver 20 wide on a cliff
  // between basalt deltas, 40 chunks of the wrong mobs round it: four lives brought one pearl from there.
  const seenNow = new Set(); let fortIds = null;
  const fortStates = () => { if (!fortIds) { fortIds = new Set(); for (const n of ['nether_bricks', 'nether_brick_fence', 'nether_brick_stairs']) { const b = bot.registry.blocksByName[n]; if (b) for (let i = b.minStateId; i <= b.maxStateId; i++) fortIds.add(i); } } return fortIds; };
  // The next bend of a way to x,z over the chart, chunk by chunk, that keeps a chunk clear of fortresses; null when straight on is fine.
  function road(from, x, z) {
    const F = mem.nether?.forts || {}; if (!Object.keys(F).length) return null;
    const ax = from.x >> 4, az = from.z >> 4, bx = Math.floor(x / 16), bz = Math.floor(z / 16), end = `${bx},${bz}`;
    const bad = (a, b) => { let c = 0; for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) if (F[`${a + i},${b + j}`]) c = Math.max(c, i || j ? 4 : 9); return c; };
    // The corridor digs the longer side first, then the other: that corner is the way to look along.
    const xFirst = Math.abs(x - from.x) >= Math.abs(z - from.z), cx = xFirst ? bx : ax, cz = xFirst ? az : bz; let hits = 0;
    for (const [a0, b0, a1, b1] of [[ax, az, cx, cz], [cx, cz, bx, bz]]) for (let i = 0, n = Math.max(Math.abs(a1 - a0), Math.abs(b1 - b0)); i <= n; i++) if (F[`${a0 + Math.sign(a1 - a0) * i},${b0 + Math.sign(b1 - b0) * i}`]) hits++;
    if (!hits) return null;
    const best = new Map([[`${ax},${az}`, { g: 0, from: null }]]), open = [{ k: `${ax},${az}`, a: ax, b: az, f: 0 }], shut = new Set();
    for (let i = 0; i < 6000 && open.length; i++) {
      let m = 0; for (let j = 1; j < open.length; j++) if (open[j].f < open[m].f) m = j; const t = open.splice(m, 1)[0]; if (shut.has(t.k)) continue; shut.add(t.k); if (t.k === end) break;
      for (const [i2, j2] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const a = t.a + i2, b = t.b + j2, k = `${a},${b}`; if (shut.has(k)) continue; const g = best.get(t.k).g + 1 + bad(a, b); if (g < (best.get(k)?.g ?? Infinity)) { best.set(k, { g, from: t.k }); open.push({ k, a, b, f: g + Math.abs(a - bx) + Math.abs(b - bz) }); } }
    }
    if (!best.has(end)) return null; const way = []; for (let k = end; k; k = best.get(k).from) way.unshift(k.split(',').map(Number));
    let i = 1; const d0 = way[1] && [way[1][0] - way[0][0], way[1][1] - way[0][1]]; while (i + 1 < way.length && i < 8 && way[i + 1][0] - way[i][0] === d0[0] && way[i + 1][1] - way[i][1] === d0[1]) i++; // on to where it bends
    return way[i] && i < way.length - 1 ? { x: way[i][0] * 16 + 8, z: way[i][1] * 16 + 8 } : null;
  }
  setRoad?.(road);
  function chart() {
    if (body.dim !== 'the_nether' || !bot.world?.getColumns) return 0;
    const id = bot.registry.biomesByName?.warped_forest?.id ?? bot.registry.biomesByName?.['minecraft:warped_forest']?.id; if (id === undefined) return 0;
    const m = (mem.nether ||= { warped: {}, seen: {} }), bricks = fortStates(); m.forts ||= {}; let fresh = 0;
    for (const { chunkX, chunkZ, column } of bot.world.getColumns()) {
      const k = `${chunkX},${chunkZ}`; if (seenNow.has(k) || !column?.getBiome) continue; seenNow.add(k); fresh++;
      m.seen[`${chunkX >> 2},${chunkZ >> 2}`] = 1;
      let n = 0; for (let x = 2; x < 16; x += 4) for (let z = 2; z < 16; z += 4) if (column.getBiome({ x, y: 60, z }) === id) n++;
      if (n >= 4) m.warped[k] = n; else delete m.warped[k];
      if ((column.sections || []).slice(2, 7).some((s) => (s?.data?.palette || []).some((id2) => bricks.has(id2)))) m.forts[k] = 1; else delete m.forts[k];
    }
    if (fresh) save(); return fresh;
  }
  if (bot.on) { const tick = setInterval(() => { try { if (bot._client?.ended || body.ended) clearInterval(tick); else chart(); } catch (e) { clearInterval(tick); trace(`pearls: chart stopped: ${e.message}`); } }, 12000); tick.unref?.(); }
  // The forests charted, chunks that touch counted as one, each with the chunk that has the most forest round it.
  function forests() {
    const w = mem.nether?.warped || {}, left = new Set(Object.keys(w)), out = [];
    while (left.size) {
      const open = [left.values().next().value]; left.delete(open[0]);
      for (let i = 0; i < open.length; i++) { const [x, z] = open[i].split(',').map(Number); for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const k = `${x + a},${z + b}`; if (left.delete(k)) open.push(k); } }
      const deep = (k) => { const [x, z] = k.split(',').map(Number); let n = 0; for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) n += w[`${x + a},${z + b}`] || 0; return n; };
      const ranked = open.map((k) => ({ k, n: deep(k) })).sort((a, b) => b.n - a.n), free = ranked.find((c) => { const [x, z] = c.k.split(',').map(Number); return !barren({ x: x * 16 + 8, z: z * 16 + 8 }); }); // hunted out: the best ground elsewhere in the same forest
      const core = free && free.n >= BIG ? free : ranked[0], [x, z] = core.k.split(',').map(Number);
      out.push({ n: open.length, x: x * 16 + 8, z: z * 16 + 8, deep: core.n });
    }
    return out;
  }
  const BIG = 160, barren = (f) => (mem.nether?.barren || []).some((b) => Date.now() - (b.at || 0) < 1800000 && Math.hypot(b.x - f.x, b.z - f.z) < 48); // 160 of 400: a core 5 chunks square, 40% forest
  const bigForest = () => forests().filter((f) => f.deep >= BIG && !barren(f)).sort((a, b) => Math.hypot(a.x - body.pos.x, a.z - body.pos.z) - Math.min(600, a.n * 8) - Math.hypot(b.x - body.pos.x, b.z - body.pos.z) + Math.min(600, b.n * 8))[0] || null;
  // By tunnel to ground not charted yet, until a big one shows. The corridor is one wide: nothing big follows into it.
  async function seekForest(ms = 900000) {
    const t0 = Date.now(), p0 = body.pos.clone(); let legs = 0, dry = 0; chart();
    while (!bigForest() && Date.now() - t0 < ms && dry < 6 && body.dim === 'the_nether') {
      body.check(); if (!body.best('pickaxe')) throw new Error('no pickaxe to look for a forest with');
      const s = mem.nether?.seen || {}, me = body.pos; let best = null; const shut = (seekForest.shut ||= []);
      for (let h = 0; h < 16; h++) { const a = h * Math.PI / 8, dx = Math.cos(a), dz = Math.sin(a); let n = 0; for (let d = 64; d <= 384; d += 32) for (const o of [-64, 0, 64]) if (!s[`${Math.floor((me.x + dx * d - dz * o) / 64)},${Math.floor((me.z + dz * d + dx * o) / 64)}`]) n += d <= 224 ? 2 : 1; const small = forests().filter((f) => !barren(f) && (f.x - me.x) * dx + (f.z - me.z) * dz > 0).length; const sc = n + Math.min(3, small) + (seekForest.h === h ? 4 : 0) - (shut.some((q) => q.h === h && Math.hypot(q.x - me.x, q.z - me.z) < 40) ? 60 : 0); if (!best || sc > best.sc) best = { h, dx, dz, sc, n }; }
      seekForest.h = best.h; const a = me.clone(), x = Math.round(me.x + best.dx * 96), z = Math.round(me.z + best.dz * 96); legs++;
      trace(`pearls: looking for a forest: leg ${legs} to ${x},${z}, ${best.n} unseen that way, ${Object.keys(s).length} regions seen, forests ${forests().map((f) => `${f.n}/${f.deep}@${f.x},${f.z}`).join(' ') || 'none'}; health ${Math.round(bot.health)}`);
      if (bot.food < 17 && body.foodCount()) await tryDo(() => body.eat());
      const w = setInterval(() => { try { if (chart() && bigForest() && !body.cancelled) { body.cancelled = 'pearls: forest in view'; } } catch (_) {} }, 3000);
      try { await tunnelTo(x, z, 6); } catch (e) { if (body.cancelled !== 'pearls: forest in view') body.check(); trace(`pearls: ${e.message.slice(0, 80)}`); } finally { clearInterval(w); if (body.cancelled === 'pearls: forest in view') body.cancelled = null; }
      // The corridor ends where the rock does (soul sand, a drop, a lake): across that by the bridging walk, 40 blocks on.
      if (!bigForest() && body.pos.distanceTo(a) < 60 && Math.hypot(x - body.pos.x, z - body.pos.z) > 20) {
        const b = body.pos.clone(), to = new Vec3(Math.round(b.x + best.dx * 40), Math.round(Math.max(48, b.y)), Math.round(b.z + best.dz * 40)); await tryDo(() => creep((c) => Math.hypot(c.x - to.x, c.z - to.z) <= 4, to, 60000));
        const on = body.pos.distanceTo(b); T.record('skill.pearls.seekCreep', on > 15, 0, `${Math.round(on)} of 40`); if (on < 15) shut.push({ h: best.h, x: b.x, z: b.z });
      }
      const went = body.pos.distanceTo(a); T.record('skill.pearls.seekLeg', went > 40, 0, `${Math.round(went)} of 96`); if (went < 20) { dry++; seekForest.h = null; mem.nether.seen[`${Math.floor(x / 64)},${Math.floor(z / 64)}`] = 1; } else dry = 0;
    }
    const f = bigForest(); T.record('skill.pearls.seek', !!f, Date.now() - t0, `${legs} legs`);
    trace(`pearls: ${f ? `a forest of ${f.n} chunks at ${f.x},${f.z}` : 'no big forest found'} after ${legs} legs, ${Math.round(body.pos.distanceTo(p0))} blocks off, ${Math.round((Date.now() - t0) / 1000)}s`);
    return f;
  }
  // The ground round the bot as the server sent it, for tests that replay it (memory/ is not in git).
  async function dump(r = 80) {
    const c = body.pos.floored(), y0 = 20, h = 108, n = r * 2, buf = Buffer.alloc(n * n * h * 2), bio = Buffer.alloc(n * n * h / 64);
    for (let x = 0; x < n; x++) { if (x % 16 === 0) await sleep(0); for (let z = 0; z < n; z++) { const X = c.x - r + x, Z = c.z - r + z, col = bot.world.getColumn(X >> 4, Z >> 4); if (!col) continue; for (let y = 0; y < h; y++) { const p = { x: X & 15, y: y0 + y, z: Z & 15 }; buf.writeUInt16LE(col.getBlockStateId(p) & 0xffff, ((y * n + z) * n + x) * 2); if (!(x & 3) && !(z & 3) && !(y & 3)) bio[((y >> 2) * (n >> 2) + (z >> 2)) * (n >> 2) + (x >> 2)] = col.getBiome(p); } } }
    const names = {}; for (const [k, b] of Object.entries(bot.registry.biomes || {})) names[k] = b?.name; const pal = {}; for (let i = 0; i < buf.length; i += 2) { const s = buf.readUInt16LE(i); pal[s] ||= bot.registry.blocksByStateId[s]?.name; }
    const head = Buffer.from(JSON.stringify({ x: c.x - r, y: y0, z: c.z - r, n, h, biomes: names, palette: pal, endermen: endermen(80).map((e) => e.position.floored()), at: Date.now() }) + '\n');
    require('fs').writeFileSync(require('path').join(__dirname, `../../memory/${process.env.MC_HOST ? 'arena' : 'forest'}_dump.gz`), require('zlib').gzipSync(Buffer.concat([head, buf, bio])));
    trace(`pearls: ground saved, ${n} by ${n} by ${h} round ${c}`);
  }
  // The one a runner saw before places were kept, as with the chests of earlier lives.
  const forestKnown = () => {
    if (!mem.places?.warped_forest && !process.env.MC_HOST) { try { (mem.places ||= {}).warped_forest = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '../../memory/warped_forest_seed.json'), 'utf8')); save(); } catch (_) {} }
    return mem.places?.warped_forest || null;
  };
  // Ground a ghast can blow a hole in without dropping the bot into lava: life #743's den stood three over the lava sea.
  // Cobblestone, basalt and the like stand up to a ghast's shot; netherrack does not. The bridges the bots left over the lava are cobbled deepslate.
  const HARD = /cobble|blackstone|deepslate|basalt|obsidian|brick|^stone$|^andesite$|^granite$|^diorite$|^tuff$/, firm = (q) => [-1, 0, 1].every((x) => [-1, 0, 1].every((z) => { const f = q.offset(x, -1, z); return HARD.test(body.at(f)?.name || '') || (x || z ? body.solid(q.offset(x, 0, z)) : false); }));
  const sound = (q) => { if (firm(q)) return true; for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) for (let y = -1; y >= -6; y--) if (body.isLava(q.offset(x, y, z))) return false; return body.solid(q.offset(0, -2, 0)) && body.solid(q.offset(0, -3, 0)); };
  // A cell whose surroundings an enderman can stand in: floor two and three out with three of air over it.
  function site(r = 7, c = body.cell(), room = 14) {
    let best = null;
    for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z++) for (let y = -2; y <= 2; y++) {
      const q = c.offset(x, y, z); if (!body.solid(q.offset(0, -1, 0)) || !airy(q) || !airy(q.offset(0, 1, 0))) continue;
      if (!sound(q)) continue;
      let stand = 0, inner = 0, lava = 0;
      for (let a = -3; a <= 3; a++) for (let b = -3; b <= 3; b++) {
        const w = q.offset(a, 0, b), d = Math.max(Math.abs(a), Math.abs(b)); if (body.isLava(w) || body.isLava(w.offset(0, -1, 0)) || body.isLava(w.offset(0, 1, 0))) lava++;
        if (d <= 1) { for (const h of [1, 2]) if (body.solid(w.offset(0, h, 0)) && h === 1) inner++; continue; }
        if ([0, -1].some((k) => body.solid(w.offset(0, k - 1, 0)) && [0, 1, 2].every((h) => airy(w.offset(0, k + h, 0))))) stand += d === 2 ? 2 : 1; // one lower is in reach through the slit too
      }
      const s = stand - inner * 2 - lava * 6 - Math.hypot(x, z) * 0.6; if (stand >= room && (!best || s > best.s)) best = { q, s, stand, lava };
    }
    return best;
  }
  const ringOf = (c) => RING.map(([x, z]) => c.offset(x, 0, z));
  const roofOf = (c) => [[1, 0], [0, 0], ...RING.slice(1)].map(([x, z]) => c.offset(x, 2, z));
  const whole = (c) => [...ringOf(c), ...roofOf(c)].every((q) => body.solid(q));
  const clear = async (q) => { if (body.solid(q) || SOFT.test(body.at(q)?.name || '')) await tryDo(() => body.dig(body.at(q), { force: true })); };
  // Fire in or beside its cell: hit it out. It stood in one from a ghast's shot, 20 to dead in 60 s (arena).
  async function douse() {
    const f = body.cell(); let n = 0;
    for (const q of [f, f.offset(0, 1, 0), ...ringOf(f), ...ringOf(f).map((p) => p.offset(0, 1, 0))]) if (/^(fire|soul_fire)$/.test(body.at(q)?.name || '')) { n++; await tryDo(() => withTimeout(bot.dig(body.at(q), true), 1200, 'fire')); }
    if (n) T.record('skill.pearls.douse', !/fire/.test(body.at(f)?.name || ''), 0, `${n} fires`);
    return n;
  }
  async function build(c) {
    const t0 = Date.now();
    for (let k = 0; k < 3 && !whole(c) && Date.now() - t0 < 40000 && bot.health > 0; k++) {
      body.check(); await douse();
      if (!body.solid(c.offset(0, -1, 0)) && !body.cell().equals(c)) return false; // its floor is gone: another place
      if (!body.cell().equals(c)) await tryDo(() => body.goto(new goals.GoalBlock(c.x, c.y, c.z), 8000));
      await body.centre(); if (!body.cell().equals(c)) continue;
      if (body.solid(c.offset(0, 2, 0)) === false && SOFT.test(body.at(c.offset(0, 2, 0))?.name || '')) await clear(c.offset(0, 2, 0));
      for (const q of ringOf(c)) { const d = q.minus(c), out = c.offset(d.x * 2, 1, d.z * 2); if (airy(out) || !body.solid(q.offset(0, 1, 0))) await clear(q.offset(0, 1, 0)); /* rock with rock behind it needs no slit */ if (!body.solid(q)) { if (!body.solid(q.offset(0, -1, 0))) await tryDo(() => body.rawPlace(q.offset(0, -1, 0))); await tryDo(() => body.rawPlace(q)); } }
      const roof = roofOf(c), post = c.offset(1, 1, 0);
      if (!roof.some((q) => body.solid(q))) await tryDo(() => body.rawPlace(post)); // the first roof block needs something to hold to
      for (let j = 0; j < 2; j++) for (const q of roof) if (!body.solid(q)) await tryDo(() => body.rawPlace(q));
      await clear(post);
    }
    const ok = whole(c); T.record('skill.pearls.den', ok, Date.now() - t0, `${[...ringOf(c), ...roofOf(c)].filter((q) => !body.solid(q)).length} open`);
    return ok;
  }
  // Its eyes, held in view for longer than the five ticks it takes to notice.
  async function stare(e) {
    const t0 = Date.now(); body.stareAt = e.id; // the gaze guard (aim.js) lets this one through
    try { while (Date.now() - t0 < 2500 && bot.entities[e.id] && !angry(e) && e.position.distanceTo(body.pos) > 3.8) { await bot.lookAt(e.position.offset(0, 2.55, 0), true); await sleep(50); } } finally { body.stareAt = null; }
    return angry(e);
  }
  const sees = (e) => { const a = body.pos.offset(0, 1.62, 0), d = e.position.offset(0, 2.55, 0).minus(a), n = d.norm() || 1; for (let k = 0.4; k < n - 0.3; k += 0.3) if (body.solid(a.plus(d.scaled(k / n)).floored())) return false; return true; };
  const pearlsAbout = (c) => Object.values(bot.entities).filter((e) => e.name === 'item' && e.position.distanceTo(c) < 14 && (body.dropName?.(e) || e.getDroppedItem?.()?.name) === 'ender_pearl');

  // Can it walk to the den? Over floor with three of air, a step up, up to three down. The den is no use against one that cannot come.
  function wayTo(e, c) {
    const fit = (p) => body.solid(p.offset(0, -1, 0)) && [0, 1, 2].every((h) => airy(p.offset(0, h, 0))), k = (p) => `${p.x},${p.y},${p.z}`;
    let a = e.position.floored(); for (let d = 0; d < 3 && !fit(a); d++) a = a.offset(0, -1, 0);
    const near = (p) => Math.max(Math.abs(p.x - c.x), Math.abs(p.z - c.z)) <= 2 && Math.abs(p.y - c.y) <= 1;
    const open = [a], seen = new Set([k(a)]), far = a.distanceTo(c) + 12;
    for (let i = 0; i < open.length && i < 3000; i++) {
      const p = open[i]; if (near(p)) return true;
      for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const y of [0, 1, -1, -2, -3]) { const q = p.offset(x, y, z); if (seen.has(k(q)) || !fit(q) || q.distanceTo(c) > far) continue; seen.add(k(q)); open.push(q); break; }
    }
    return false;
  }
  const sword = async () => { const sw = body.weapon(); if (sw && bot.heldItem?.name !== sw.name) await tryDo(() => withTimeout(bot.equip(sw, 'hand'), 1500, 'sword')); };
  // Take the den down again: its 17 blocks are the next one.
  async function takeDown(c) {
    const t0 = Date.now(), n0 = fills(); for (const q of [...roofOf(c), ...ringOf(c)]) if (Date.now() - t0 < 9000 && FILLER.includes(body.at(q)?.name || '')) await tryDo(() => withTimeout(body.dig(body.at(q), { force: true }), 1500, 'den block'));
    await tryDo(() => body.collect(5, 4000)); T.record('skill.pearls.takeDown', fills() > n0, Date.now() - t0, `${fills() - n0} blocks`);
  }

  // Blocks from the ground about: nylium comes up as netherrack, a tenth of a second each. The hunt stopped at 4 pearls with
  // none left, on a forest floor made of them, and then could not even bridge the 17 blocks back (life #746).
  async function quarry(want = 110, ms = 30000) {
    const t0 = Date.now(), n0 = fills(); if (n0 >= want || !body.best('pickaxe')) return 0;
    for (let k = 0; k < 4 && fills() < want && Date.now() - t0 < ms; k++) {
      const f = body.cell(), own = (p) => Math.max(Math.abs(p.x - f.x), Math.abs(p.z - f.z)) <= 1 && p.y < f.y;
      const l = body.blocks(['warped_nylium', 'netherrack', 'basalt', 'blackstone', 'crimson_nylium'], 5, 400).filter((p) => !own(p) && (p.y >= f.y || body.solid(p.offset(0, -1, 0))) /* not its own bridge: it dug that away over the lava sea */ && p.y >= f.y - 2 && p.distanceTo(body.pos.offset(0, 1.6, 0)) < 4.6 && !body.lavaNear(p) && !body.isLava(p.offset(0, -2, 0)) && [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].some(([x, y, z]) => airy(p.offset(x, y, z)))).slice(0, want - fills());
      for (const p of l) { body.check(); if (Date.now() - t0 > ms || foes(3.2).length || endermen(12).some(angry)) break; await tryDo(() => withTimeout(body.dig(body.at(p), { force: true }), 1500, 'quarry')); }
      await tryDo(() => body.collect(6, 5000)); if (l.length < 6 || foes(3.2).length || endermen(12).some(angry)) break;
    }
    T.record('skill.pearls.quarry', fills() > n0 + 5, Date.now() - t0, `+${fills() - n0}`); trace(`pearls: dug ${fills() - n0} blocks (${fills()}) in ${Math.round((Date.now() - t0) / 1000)}s`);
    return fills() - n0;
  }
  // A pack of magma cubes or the like: nine took it from 20 to dead in 8 s in the open (life #744). In a den they come one at a time.
  const PACK = /^(magma_cube|hoglin|zoglin|wither_skeleton|skeleton|zombie|husk|spider|slime)$/, pack = (d) => body.hostiles(d, 6).filter((e) => PACK.test(e.name));
  // One den: put up for an enderman that is angry, or about to be made so, and can walk here. Left as soon as none is.
  async function denFight(n, c, st, until) {
    let last = 0, target = null, open = 0, waitAt = 0, idleAt = 0, healAt = 0; const shunned = new Map(), struck = new Map(), t0 = Date.now(), k0 = st.kills; // struck: enderman id -> when last hit
    const ways = new Map(), comes = (e) => { const w = ways.get(e.id); if (w && Date.now() - w.at < 4000) return w.ok; const ok = wayTo(e, c); ways.set(e.id, { ok, at: Date.now() }); return ok; };
    await build(c); let openAt = 0;
    while (has('ender_pearl') < n && Date.now() < until) {
      body.check(); st.low = Math.min(st.low, bot.health); body.lastWorkAt = Date.now();
      if (bot.health <= 0) throw new Error('died in the den');
      if (bot.health < 7 && !body.foodCount()) return 'hurt and no food';
      await douse();
      // Low: shut the slit, eat, heal, open it again. It struck on for 83 s in there without a bite and died (arena).
      if (bot.health < 10 && body.foodCount() && body.cell().equals(c) && Date.now() - healAt > 6000) {
        const h = bot.health, t1 = Date.now(), slit = RING.map(([x, z]) => c.offset(x, 1, z)).slice(0, 4), shut = () => slit.every((q) => body.solid(q));
        while (!shut() && Date.now() - t1 < 4000 && bot.health > 0) { const e = body.hostiles(3, 3).filter((x) => reach(x) <= 2.95)[0]; for (const q of slit) if (!body.solid(q)) await tryDo(() => body.rawPlace(q)); if (!shut() && e && Date.now() - last > 640) { await sword(); await bot.lookAt(e.position.offset(0, 0.4, 0), true); bot.attack(e); last = Date.now(); st.hits++; } await sleep(20); }
        while (bot.health > 0 && bot.health < 17 && Date.now() - t1 < 40000 && (shut() || bot.health < 6)) { body.check(); body.lastWorkAt = Date.now(); if (bot.food < 20 && body.foodCount()) await tryDo(() => body.eat()); else if (bot.food < 18) break; else await sleep(200); if (!shut() && Date.now() - t1 > 8000) break; }
        healAt = Date.now(); T.record('skill.pearls.heal', bot.health > h, healAt - t1, `shut ${shut()}`); trace(`pearls: healed ${Math.round(h)}->${Math.round(bot.health)} in the den, ${shut() ? 'shut' : 'not shut'}, ${Math.round((healAt - t1) / 1000)}s`);
        for (const q of slit) await clear(q); continue;
      }
      if (!body.cell().equals(c) || !whole(c)) {
        const quick = [...endermen(3), ...body.hostiles(3, 3)].some((x) => reach(x) <= 2.95); // no time to build with it in the gap
        openAt ||= Date.now(); if ((!quick || Date.now() - last < 400) && await build(c)) { open = 0; openAt = 0; }
        else { // one of them stands in the gap: hit it, then try again
          const e = [...endermen(4), ...body.hostiles(4, 3)].filter((x) => reach(x) <= 2.95)[0];
          if (e) { await sword(); await bot.lookAt(e.position.offset(0, 1, 0), true); if (Date.now() - last > 640) { bot.attack(e); last = Date.now(); st.hits++; if (e.name === 'enderman') struck.set(e.id, last); } }
          await sleep(40); if (Date.now() - openAt > 12000 || (!e && ++open > 4)) return 'would not close';
          if (bot.health < 7) return 'hurt in an open den';
          continue;
        }
      }
      for (const [id, at] of struck) { const e = bot.entities[id]; if (e && hpOf(e) > 0 && Date.now() - at < 60000) continue; struck.delete(id); if (target?.id === id) target = null; if (e ? hpOf(e) <= 0 : Date.now() - at < 3000) { st.kills++; T.record('skill.pearls.kill', true, 0, ''); } }
      openAt = 0; const near = endermen(6).filter((e) => reach(e) <= 2.95).sort((a, b) => a.position.distanceTo(body.pos) - b.position.distanceTo(body.pos));
      // Something else in the slit or right outside: strike it too, or a creeper opens the den.
      const other = body.hostiles(4.5, 3).filter((e) => e.name !== 'enderman' && reach(e) <= 2.95)[0], foe = (target && near.find((e) => e.id === target.id)) || other || near[0];
      if (foe) {
        await sword(); idleAt = 0;
        await bot.lookAt(new Vec3(foe.position.x, Math.min(body.pos.y + 1.5, foe.position.y + 1.5), foe.position.z), true);
        if (Date.now() - last > 640) { bot.attack(foe); last = Date.now(); st.hits++; if (foe.name === 'enderman') { target = foe; struck.set(foe.id, last); waitAt = 0; } }
        await sleep(50); continue;
      }
      if (bot.food < 20 && (bot.health < 16 || bot.food < 15) && body.foodCount()) { await tryDo(() => body.eat()); continue; }
      const cross = endermen(48).filter(angry), coming = cross.some(comes); if (!coming) waitAt = 0; else waitAt ||= Date.now();
      if (Date.now() - last > 700) await lookDown();
      if (coming && Date.now() - waitAt < 12000) { idleAt = 0; await sleep(60); continue; } // on its way; one that is not here after 12 s will not be
      if (pearlsAbout(c).length && !cross.some((e) => e.position.distanceTo(body.pos) < 9)) return 'pearls outside';
      // Another in view that can come: call it from in here.
      const far = endermen(48).filter((e) => !angry(e) && (shunned.get(e.id) || 0) < Date.now() && e.position.distanceTo(body.pos) > 3.8 && sees(e) && comes(e)).sort((a, b) => a.position.distanceTo(body.pos) - b.position.distanceTo(body.pos))[0];
      if (far && Date.now() - last > 900) { st.stares++; if (await stare(far)) st.calls++; shunned.set(far.id, Date.now() + 8000); await lookDown(); idleAt = 0; continue; }
      if (pack(9).length && Date.now() - Math.max(last, t0) < 15000) { idleAt = 0; await sleep(60); continue; }
      idleAt ||= Date.now(); if (Date.now() - idleAt > (endermen(20).some((e) => (shunned.get(e.id) || 0) < Date.now() && comes(e)) ? 5000 : 1500)) return st.kills > k0 ? 'none left that can come' : 'none came'; // nothing angry, nothing in view
      await sleep(80);
    }
    return Date.now() < until ? 'done' : 'time';
  }

  // In the open with something at its heels: stand, shield up, and strike whatever is nearest each time the sword is ready.
  // Life #745 broke off at 19 health, ran 6 s, then ate among four magma cubes without a single blow and was dead in 11 s.
  const foes = (d) => [...body.hostiles(d + 2, 4).filter((e) => !/^(ghast|enderman|zombified_piglin)$/.test(e.name) || (body.angry?.get(e.id) || 0) > Date.now()), ...endermen(d + 1).filter(angry)].filter((e) => reach(e) <= d).sort((a, b) => reach(a) - reach(b));
  async function brawl(st, maxMs = 25000) {
    if (!foes(3.2).length) return 0;
    const t0 = Date.now(), h0 = bot.health, n0 = foes(6).length, guard = /shield/.test(bot.inventory.slots[45]?.name || ''); let last = 0, hits = 0, up = false; body.phase = 'hunting pearls: at close quarters';
    try {
      await sword();
      while (Date.now() - t0 < maxMs && bot.health > 0) {
        body.check(); st.low = Math.min(st.low, bot.health); body.lastWorkAt = Date.now();
        const e = foes(4.5)[0]; if (!e || (bot.health < 7 && foes(3.2).length < 2 && body.foodCount())) break;
        await bot.lookAt(e.position.offset(0, Math.min(1, (e.height || 1) / 2), 0), true);
        if (guard && !up) { bot.activateItem(true); up = true; }
        if (reach(e) <= 2.95 && Date.now() - last > 640) { bot.attack(e); last = Date.now(); hits++; st.hits++; }
        await sleep(50);
      }
    } finally { if (up) bot.deactivateItem(); body.phase = 'hunting pearls'; }
    T.record('skill.pearls.brawl', bot.health > 0 && h0 - bot.health < 8, Date.now() - t0, `lost ${Math.round(h0 - bot.health)}`); trace(`pearls: at close quarters with ${n0}: ${hits} blows, ${foes(6).length} left, health ${Math.round(h0)}->${Math.round(bot.health)}, ${Math.round((Date.now() - t0) / 1000)}s`);
    return hits;
  }
  // A walk that ends the moment a pack closes in or an angry enderman is on its way.
  // Angry, and not one that a den was already up for in vain: every walk was broken off for one that never came (life #752).
  const vain = new Map(), mad = (e) => angry(e) && (vain.get(e.id) || 0) < Date.now();
  async function stroll(fn) {
    const MINE = 'pearls: company', w = setInterval(() => { if (!body.cancelled && (pack(8).length >= 2 || foes(3).length || endermen(20).some(mad))) { body.cancelled = MINE; try { bot.pathfinder.setGoal(null); } catch (_) {} } }, 100);
    try { return await fn(); } catch (e) { if (body.cancelled !== MINE) body.check(); return null; } finally { clearInterval(w); if (body.cancelled === MINE) body.cancelled = null; }
  }
  // n pearls in the pack. Walks the forest with its eyes off them until one is in view that can walk to it, calls it, and only
  // then puts a den up; walks on when none is left. Sitting in one den for 3 minutes got 0 pearls (life #743): none could see it.
  async function pearlDen(n, { ms = 1080000, dry = 300000 } = {}) {
    const t0 = Date.now(), until = t0 + ms, p0 = has('ender_pearl'), was = body.noReflexFight, h0 = bot.health, st = { kills: 0, hits: 0, stares: 0, calls: 0, low: bot.health }, been = [body.pos.clone()], shy = new Map(); let why = 'time', dens = 0, gotAt = Date.now(), stuck = 0, walked = 0, saidAt = 0, metAt = Date.now(), floorAt = 0, floor = [], fortAt = 0;
    if (!/sword/.test(body.weapon()?.name || '')) throw new Error('a den needs a sword');
    let quarryAt = 0; if (fills() < NEED + 26) await quarry();
    if (fills() < NEED) throw new Error(`a den needs ${NEED} blocks, ${fills()} here`);
    body.phase = 'hunting pearls'; body.noReflexFight = true; /* its own fights: the reflex runs off, and then eats among them */ const cage = mem.places?.blaze_spawner;
    try {
      while (has('ender_pearl') < n && Date.now() < until) {
        body.check(); st.low = Math.min(st.low, bot.health); body.lastWorkAt = Date.now();
        if (Date.now() - gotAt > dry) { why = 'no pearls for minutes'; break; }
        if (bot.health < 8 && !body.foodCount()) { why = 'hurt and no food'; break; }
        if (fills() < NEED + 26 && Date.now() - quarryAt > 20000 && !pack(10).length && !endermen(16).some(angry)) { quarryAt = Date.now(); await quarry(); }
        if (fills() < NEED) { why = 'no blocks for a den'; break; }
        if (foes(3.2).length && await brawl(st)) continue;
        if (pack(10).length >= 2) {
          const q = site(3)?.q || (body.solid(body.cell().offset(0, -1, 0)) && !body.lavaNear(body.cell()) ? body.cell() : null);
          if (q && Date.now() - fortAt > 1500) { const h = bot.health, m = pack(10).length, tb = Date.now(); body.noReflexFight = true; let how = ''; try { how = await denFight(n, q, st, Math.min(until, Date.now() + 90000)); } finally { body.noReflexFight = true; } fortAt = Date.now(); T.record('skill.pearls.fort', pack(10).length < m, Date.now() - tb, how); trace(`pearls: a den against ${m} ${pack(10)[0]?.name || 'mobs'}: ${how}, ${pack(10).length} left, health ${Math.round(h)}->${Math.round(bot.health)}, ${Math.round((Date.now() - tb) / 1000)}s`); continue; }
        }
        const lie = pearlsAbout(body.pos);
        if (lie.length && !endermen(10).some(angry)) {
          const k = has('ender_pearl'), t1 = Date.now(); body.noReflexFight = true;
          if (!k && !bot.inventory.emptySlotCount()) await tryDo(() => body.freeSlots?.(1, lie[0].position)); // the rubbish thrown out earlier is back in the pack by now: 17 walks to a pearl and none picked up
          try { await tryDo(() => body.collect(14, 9000, { want: (x) => x === 'ender_pearl', points: lie.map((e) => e.position.floored()) })); } finally { body.noReflexFight = true; }
          T.record('skill.pearls.fetch', has('ender_pearl') > k, Date.now() - t1, `${lie.length} lying`); trace(`pearls: fetched ${has('ender_pearl') - k} of ${lie.length} lying (${has('ender_pearl')}/${n}), health ${Math.round(bot.health)}`);
          if (has('ender_pearl') > k) { gotAt = Date.now(); continue; }
        }
        if (bot.food < 20 && (bot.health < 16 || bot.food < 15) && body.foodCount() && !endermen(16).some(angry)) await tryDo(() => body.eat());
        // One that can come here, or already does.
        const spot = site(5) || site(5, body.cell(), 9), list = !spot ? [] : endermen(40).filter((e) => (angry(e) || (shy.get(e.id) || 0) < Date.now()) && (angry(e) || (sees(e) && e.position.distanceTo(body.pos) > 2.5))).sort((a, b) => (angry(b) - angry(a)) || a.position.distanceTo(body.pos) - b.position.distanceTo(body.pos));
        const e = list.slice(0, 4).find((x) => wayTo(x, spot.q));
        if (e) {
          body.noReflexFight = true; let how = 'not roused';
          try {
            const c = spot.q, d = e.position.distanceTo(body.pos), tb = Date.now();
            if (!body.cell().equals(c)) await tryDo(() => body.goto(new goals.GoalBlock(c.x, c.y, c.z), 6000));
            // Called first when it is far enough off to be shut in before it is here; from close by the den comes first.
            let hot = angry(e); if (!hot && d >= 18 && sees(e)) { st.stares++; hot = await stare(e); if (hot) st.calls++; await lookDown(); }
            if (hot || d < 18) { dens++; metAt = Date.now(); how = await denFight(n, c, st, until); trace(`pearls: den ${dens} at ${c}, enderman ${Math.round(d)} off: ${how}; ${st.kills} down in all, ${has('ender_pearl')}/${n} pearls, health ${Math.round(bot.health)}, ${Math.round((Date.now() - tb) / 1000)}s`); if (fills() < 70 && !endermen(16).some(angry)) await takeDown(c); }
          } finally { body.noReflexFight = true; }
          T.record('skill.pearls.denFight', /pearls|none left|done/.test(how), 0, how); if (/would not|hurt/.test(how)) await sleep(300); shy.set(e.id, Date.now() + (/not roused|none came|would not/.test(how) ? 15000 : 3000)); continue;
        }
        // One is coming that no way was found for: they jump. A den here and now, not another walk.
        for (const x of endermen(20).filter(mad)) if (x.position.distanceTo(body.pos) > 12 || Math.abs(x.position.y - body.pos.y) > 6) vain.set(x.id, Date.now() + 8000); // not here yet: go on meanwhile
        const wild = endermen(20).find(mad);
        if (wild) {
          const q = site(3)?.q || (body.solid(body.cell().offset(0, -1, 0)) ? body.cell() : null), tb = Date.now(); let how = 'no ground'; dens++;
          try { if (q) how = await denFight(n, q, st, Math.min(until, Date.now() + 60000)); } finally { body.noReflexFight = true; }
          if (!/pearls|done/.test(how)) vain.set(wild.id, Date.now() + 30000); T.record('skill.pearls.wild', /pearls|none left|done/.test(how), Date.now() - tb, how); trace(`pearls: den ${dens} at ${q}, one that jumps: ${how}; ${st.kills} down in all, ${has('ender_pearl')}/${n} pearls, health ${Math.round(bot.health)}, ${Math.round((Date.now() - tb) / 1000)}s`); continue;
        }
        // None can come here: to ground one of them can already walk to. Seven stood about and none had a way to it (life #744).
        const far3 = (x) => Math.hypot(x.position.x - body.pos.x, x.position.z - body.pos.z) + 3 * Math.abs(x.position.y - body.pos.y); /* a block up costs three along */ const theirs = endermen(56).filter((x) => (shy.get(x.id) || 0) < Date.now()).sort((a, b) => far3(a) - far3(b)).slice(0, 4).map((x) => { const at = site(9, x.position.floored(), 9); return at && at.q.distanceTo(body.pos) > 3 && wayTo(x, at.q) ? { x, q: at.q } : null; }).find(Boolean);
        if (theirs) {
          const { x, q } = theirs, a0 = body.pos.clone(), t1 = Date.now(), got = () => body.pos.distanceTo(q) < 3;
          await stroll(async () => { try { await body.goto(new goals.GoalNear(q.x, q.y, q.z, 1), 12000); } catch (e) { body.check(); } if (!got()) await creep((c) => c.distanceTo(q) < 2, q, 40000); });
          walked += body.pos.distanceTo(a0); been.push(body.pos.clone()); T.record('skill.pearls.approach', got(), Date.now() - t1, `${Math.round(q.distanceTo(a0))} off`);
          trace(`pearls: ${got() ? 'on' : 'could not get to'} the ground of an enderman at ${q}, ${Math.round(q.distanceTo(a0))} off, in ${Math.round((Date.now() - t1) / 1000)}s`);
          if (!got()) shy.set(x.id, Date.now() + 60000); if (got() || body.pos.distanceTo(a0) > 6) { stuck = 0; continue; }
        }
        // Walk on: open floor not walked yet, away from the fortress (its mobs fill the same mob cap), a short way at a time.
        if (Date.now() - floorAt > 8000) { floorAt = Date.now(); floor = body.blocks(['warped_nylium'], 96, 9000).filter((p) => openFloor(p) && !body.isLava(p.offset(0, -2, 0)) && !body.isLava(p.offset(0, -3, 0)) && p.y > 31); await sleep(0); }
        if (Date.now() - saidAt > 30000 && floor.length) { saidAt = Date.now(); const l = endermen(64), v = l.filter(sees), xs = floor.map((p) => p.x), zs = floor.map((p) => p.z), ys = floor.map((p) => p.y); trace(`pearls: walking at ${body.cell()}: ${l.length} endermen about, ${v.length} in view, ${spot ? v.filter((x) => wayTo(x, spot.q)).length : 'no den site here,'} can come; floor ${floor.length} cells, x ${Math.min(...xs)}..${Math.max(...xs)} y ${Math.min(...ys)}..${Math.max(...ys)} z ${Math.min(...zs)}..${Math.max(...zs)}`); }
        const wide = Math.min(1, (Date.now() - metAt) / 60000); // none met for a while: farther off
        const here = body.pos, tries = floor.filter((_, i) => i % Math.max(1, Math.floor(floor.length / 300)) === 0).map((p) => { const d = p.distanceTo(here), old = Math.min(...been.map((b) => b.distanceTo(p))); const seenOne = Math.min(40, ...endermen(56).filter((x) => (shy.get(x.id) || 0) < Date.now()).map((x) => x.position.distanceTo(p))); return { p, s: Math.min(old, 24 + 40 * wide) - Math.abs(d - 14 - 30 * wide) * (0.6 - 0.4 * wide) - Math.abs(p.y - here.y) * 0.8 - seenOne * (0.4 + 0.4 * wide) + (cage ? Math.min(90, Math.hypot(p.x - cage.x, p.z - cage.z)) * 0.15 : 0) }; }).sort((a, b) => b.s - a.s);
        const to = tries[Math.min(stuck, tries.length - 1)]?.p; if (!to || stuck > 7) { why = to ? 'cannot walk on' : 'no forest floor in view'; break; }
        const a = body.pos.clone(); await stroll(async () => { try { await body.goto(new goals.GoalNear(to.x, to.y + 1, to.z, 2), 9000 + 9000 * wide); } catch (e) { body.check(); } if (body.pos.distanceTo(a) < 3) await creep((c) => c.distanceTo(to) <= 3.5, to.offset(0, 1, 0), 12000); });
        const went = body.pos.distanceTo(a); walked += went; if (went < 3) stuck++; else stuck = 0; been.push(body.pos.clone(), to); if (been.length > 80) been.splice(0, 2);
      }
      if (has('ender_pearl') >= n) why = 'done';
    } finally {
      body.noReflexFight = was; body.stareAt = null; const got = has('ender_pearl') - p0;
      T.record('skill.pearls.hunt', got > 0, Date.now() - t0, why);
      trace(`pearls: ${why}: ${got} pearls, ${st.kills} endermen down in ${dens} dens, ${st.hits} hits, ${st.calls} of ${st.stares} stares answered, walked ${Math.round(walked)}, health ${Math.round(h0)}->${Math.round(bot.health)} (lowest ${Math.round(st.low)}) in ${Math.round((Date.now() - t0) / 1000)}s`);
    }
    if (has('ender_pearl') <= p0 && has('ender_pearl') < n) throw new Error(`${has('ender_pearl')} of ${n} pearls: ${why}`);
    return `${has('ender_pearl')} of ${n} pearls: ${why}`; // some is a success: the rest is another trip
  }

  // Pearls that died with an earlier life lie in the chest its death left. A pack on the way is met from a den.
  async function pearlGraves(n) {
    const sea = 35, near = (g) => Math.hypot(g.x - body.pos.x, g.z - body.pos.z), list = () => (mem.rodGraves || []).filter((g) => g.dim === 'the_nether' && g.pearls > 0 && !g.done && (g.tries || 0) < (g.y > sea ? 3 : 1)).sort((a, b) => near(a) - near(b));
    const clearTo = (p, e) => { const d = p.offset(0.5, 0.45, 0.5).minus(e), l = d.norm() || 1; for (let k = 0.2; k < l; k += 0.15) { const q = e.plus(d.scaled(k / l)).floored(); if (q.equals(p)) return true; if (body.solid(q) && !/chest/.test(body.at(q)?.name || '')) return false; } return true; };
    for (let g; (g = list()[0]) && has('ender_pearl') < n;) {
      if (!/sword/.test(body.weapon()?.name || '') || fills() < NEED + 20) { trace('pearls: no sword or blocks to fetch the lost ones with'); return; }
      const t0 = Date.now(), p0 = has('ender_pearl'), was = body.noReflexFight, st = { kills: 0, hits: 0, stares: 0, calls: 0, low: bot.health }, to = new Vec3(g.x, g.y, g.z); g.tries = (g.tries || 0) + 1; save(); let opened = 0;
      trace(`pearls: ${g.pearls} of life #${g.life} lie at ${g.x},${g.y},${g.z}, ${Math.round(near(g))} off; going there`);
      try {
        if (near(g) > 24) await tryDo(() => tunnelTo(g.x, g.z, 14)); body.noReflexFight = true;
        const deep = () => g.y <= sea || body.isLava(to);
        const box = () => body.blocks(['chest'], 24, 12).filter((q) => q.distanceTo(to) < 5).sort((a, b) => a.distanceTo(to) - b.distanceTo(to))[0] || to;
        const by = (c) => { const e = c.offset(0.5, 1.62, 0.5), ch = box(); return deep() ? Math.hypot(c.x - g.x, c.z - g.z) >= 1.4 && c.y > g.y && e.distanceTo(ch.offset(0.5, 0.5, 0.5)) < 4 && clearTo(ch, e) : e.distanceTo(ch.offset(0.5, 0.5, 0.5)) < 3.8; };
        for (let k = 0; k < 14 && Date.now() - t0 < 420000 && !opened; k++) {
          body.check(); if (bot.health < 8 && !body.foodCount()) break;
          if (deep() && near(g) < 20 && body.at(to) && body.isLava(to) && !body.blocks(['chest'], 24, 12).some((q) => q.distanceTo(to) < 5)) { g.done = true; trace(`pearls: no chest above lava by ${to}`); break; }
          if (pack(9).length >= 2) { const q = site(3)?.q || body.cell(), how = await denFight(99, q, st, Date.now() + 80000); trace(`pearls: a den on the way: ${how}, ${pack(9).length} left, health ${Math.round(bot.health)}`); if (fills() < NEED + 20) await takeDown(q); }
          else if (foes(3.2).length) await brawl(st);
          else if (endermen(20).some(angry) && fills() >= NEED + 4) { const q = site(3)?.q; if (q) { const how = await denFight(99, q, st, Date.now() + 45000); trace(`pearls: an angry one on the way: ${how}, ${has('ender_pearl')} pearls, health ${Math.round(bot.health)}`); await tryDo(() => body.collect(8, 4000, { want: 'ender_pearl' })); if (fills() < NEED + 20) await takeDown(q); } }
          while (bot.health < 15 && body.foodCount() && !pack(8).length) { body.check(); if (bot.food < 20) await tryDo(() => body.eat()); else await body.wait(600); }
          const ch = box(), aim = deep() ? new Vec3(ch.x, Math.max(g.y, ch.y) + 2, ch.z) : ch;
          if (!by(body.cell())) await stroll(async () => { await tryDo(() => creep(by, aim, 60000)); });
          if (by(body.cell())) { opened = await tryDo(() => loot?.()) || 0; if (!opened && !body.blocks(['chest'], 6, 4).some((q) => q.distanceTo(to) < 5)) { g.done = true; trace(`pearls: no chest left by ${to}`); break; } if (!opened) await body.wait(1000); }
        }
      } finally { body.noReflexFight = was; if (opened) g.done = true; save(); }
      const got = has('ender_pearl') - p0; T.record('skill.pearls.grave', got > 0, Date.now() - t0, `${opened} opened`); trace(`pearls: life #${g.life}'s chest: ${opened} opened, ${got} pearls back (${has('ender_pearl')}), health ${Math.round(bot.health)}, ${Math.round((Date.now() - t0) / 1000)}s`);
      if (!g.done && g.tries < (g.y > sea ? 3 : 1)) break; /* the hunt goes on; another try on the next trip */
    }
  }
  // In the Nether: to the warped forest, then a den there.
  async function huntPearls(n = 12) {
    if (body.dim !== 'the_nether') throw new Error('the warped forest is in the Nether');
    await tryDo(() => body.freeSlots?.(4)); // a pearl needs a slot to land in
    if (fills() < 130) await quarry(180, 40000); if (fills() < 10) await tryDo(() => dump());
    // Nothing to dig where it stands (its own bridge): to the nearest thick rock, and dig there.
    for (let k = 0; k < 3 && fills() < 40; k++) {
      const n0 = fills(), rock = body.blocks(['netherrack', 'warped_nylium', 'crimson_nylium', 'blackstone', 'basalt'], 28, 600).filter((p) => p.distanceTo(body.pos) > 5 && airy(p.offset(0, 1, 0)) && airy(p.offset(0, 2, 0)) && !body.lavaNear(p) && [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]].every(([x, y, z]) => body.solid(p.offset(x, y, z)))).sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos));
      if (!rock.length) break; const p = rock[Math.min(rock.length - 1, k * 12)];
      const ok = await tryDo(async () => { await body.near(p.offset(0, 1, 0), 1, 20000); return true; }); if (ok) await quarry(); T.record('skill.pearls.rock', fills() > n0 + 10, 0, `${n0}->${fills()}`);
    }
    chart(); await tryDo(() => pearlGraves(n)); if (has('ender_pearl') >= n) return `${has('ender_pearl')} of ${n} pearls, out of the lost chest`; const big = bigForest() || await seekForest(); if (!big) throw new Error('no big warped forest found yet');
    let p = { x: big.x, y: body.pos.y, z: big.z }; if (Math.hypot(p.x - body.pos.x, p.z - body.pos.z) > 40) await tryDo(() => tunnelTo(p.x, p.z, 24));
    p = noteForest(48) || p; if (Math.hypot(p.x - big.x, p.z - big.z) > 72) p = { x: big.x, y: body.pos.y, z: big.z };
    const off = () => Math.hypot(p.x - body.pos.x, p.z - body.pos.z), t0 = Date.now(), inside = () => off() < 7 && Math.abs(body.pos.y - p.y) < 4 && !!site();
    for (let k = 0; k < 5 && !inside() && Date.now() - t0 < 480000; k++) {
      body.check(); if (off() > 26 && body.best('pickaxe')) await tryDo(() => tunnelTo(p.x, p.z, 16));
      p = noteForest() || p; // nearer now: the floor itself, not the stem seen from afar
      if (off() < 48 && !inside()) await tryDo(() => creep((c) => Math.hypot(c.x - p.x, c.z - p.z) <= 3 && Math.abs(c.y - p.y) <= 2, new Vec3(p.x, p.y, p.z), 150000));
    }
    T.record('skill.pearls.reach', inside(), Date.now() - t0, `${Math.round(off())} away`);
    trace(`pearls: ${inside() ? 'in the forest' : 'not in the forest'} at ${body.cell()}, ${Math.round(off())} from ${p.x},${p.y},${p.z}, in ${Math.round((Date.now() - t0) / 1000)}s, health ${Math.round(bot.health)}`);
    if (!site() || !body.blocks(['warped_nylium'], 10, 200).some(openFloor)) throw new Error(`could not get to the warped forest: ${Math.round(off())} short`);
    await tryDo(() => body.freeSlots?.(3)); await tryDo(() => dump()); { const f = biomeFloor(), y = f.map((p) => p.y); trace(`pearls: ${f.length} columns of forest floor by biome, x ${Math.min(...f.map((p) => p.x))}..${Math.max(...f.map((p) => p.x))} y ${Math.min(...y)}..${Math.max(...y)} z ${Math.min(...f.map((p) => p.z))}..${Math.max(...f.map((p) => p.z))}`); }
    try { return await pearlDen(n); } catch (e) { if (/no pearls for minutes|cannot walk on|no forest floor/.test(e.message)) mem.nether.barren = [...(mem.nether.barren || []).filter((b) => Date.now() - (b.at || 0) < 1800000), { x: big.x, z: big.z, at: Date.now() }], save(); /* that spot, for half an hour: a mark for good shut a forest of 231 chunks and it went looking for another, into lava (life #751) */ throw e; }
  }
  return { quarry, chart, road, pearlGraves, forests, bigForest, seekForest, pearlDen: T.track('skill.pearlDen', pearlDen), huntPearls: T.track('skill.huntPearls', huntPearls), noteForest, forestKnown };
};
