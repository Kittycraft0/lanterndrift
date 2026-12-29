// The hub: a sealed, lit room deep underground with a bed (the respawn point), a chest, a crafting table and a
// furnace, next to lava, water and diamond level. Every death then restarts here at full health beside the stored
// gear, instead of on the surface far from trees. Beds need no sheep: twelve string (cobwebs cut with a sword, and
// abandoned mineshafts are full of them) make three wool.
const { goals, Vec3, sleep, withTimeout } = require('./body');
const T = require('../../agent/telemetry');

module.exports = (body, sk, run, log, mem, save) => {
  const bot = body.bot, R = bot.registry;
  const has = (n) => body.count(n);
  const trace = (s) => log(`  · ${s}`);
  const tryDo = async (f) => { try { return await f(); } catch (e) { body.check(); trace(`hub: ${e.message}`); return null; } };
  const hub = () => (mem.hub && mem.hub.dim === body.dim ? mem.hub : null);
  const near = (r = 120) => { const h = hub(); return h && Math.hypot(h.x - body.pos.x, h.z - body.pos.z) < r && Math.abs(h.y - body.pos.y) < 60 ? h : null; };

  // ---- a bed, by whatever is cheapest ----
  async function getBed() {
    if (body.find('bed')) return true;
    const wool = () => body.items().find((i) => /_wool$/.test(i.name) && i.count >= 3);
    if (!wool() && has('string') < 12) {
      if (!body.items().some((i) => /_sword$/.test(i.name))) await tryDo(() => sk.obtain('stone_sword', 1));
      const webs = () => body.blocks(['cobweb'], 40, 200).filter((p) => !body.lavaNear(p)).sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos));
      trace(`hub: ${webs().length} cobwebs in view; need ${12 - has('string')} more string`);
      const t0 = Date.now();
      while (has('string') < 12 && Date.now() - t0 < 90000) {
        const w = webs()[0]; if (!w) break;
        const before = has('string');
        try {
          if (w.offset(0.5, 0.5, 0.5).distanceTo(body.pos.offset(0, 1.6, 0)) > 4.2) await body.goto(new goals.GoalGetToBlock(w.x, w.y, w.z), 45000);
          const sw = body.items().find((i) => /_sword$/.test(i.name)); if (sw) await body.equip(sw);
          await body.dig(body.at(w), { force: true }); await body.wait(250);
          if (has('string') <= before) await body.collect(4, 2500);
        } catch (e) { body.check(); }
        if (has('string') <= before) body.blacklist(w);
      }
      trace(`hub: ${has('string')} string`);
    }
    if (!wool() && has('string') >= 12) await tryDo(() => sk.obtain('white_wool', 3));
    if (!wool()) { const sheep = body.mob(/^sheep$/, 32); if (sheep) await tryDo(() => sk.obtain('bed', 1)); }
    if (wool() && !body.find('bed')) await tryDo(() => sk.obtain(wool().name.replace('_wool', '_bed'), 1));
    return !!body.find('bed');
  }

  // ---- the room ----
  const liquid = (c) => body.isLava(c) || body.isWater(c);
  function siteOk(c) { // a 5x3 floor, 2 high, with no liquid within 2 blocks of the walls
    for (let x = -3; x <= 3; x++) for (let z = -2; z <= 2; z++) for (let y = -1; y <= 3; y++) if (liquid(c.offset(x, y, z))) return false;
    for (let x = -2; x <= 2; x++) for (let z = -1; z <= 1; z++) if (!body.at(c.offset(x, -1, z))) return false;
    return true;
  }
  async function build() {
    if (body.dim !== 'overworld') throw new Error('beds only work in the overworld');
    if (!(await getBed())) throw new Error('no bed: no cobwebs, string or sheep found');
    // An earlier attempt left its furniture at its site: go back and pick it up rather than make it all again.
    const old = mem.hubSite && mem.hubSite.dim === body.dim ? new Vec3(mem.hubSite.x, mem.hubSite.y, mem.hubSite.z) : null;
    if (old && old.distanceTo(body.pos) < 60 && ['chest', 'crafting_table', 'furnace'].some((k) => !has(k))) {
      trace(`hub: going back to the earlier site at ${old}`);
      await tryDo(() => sk.goTo(old.x, old.y, old.z));
      for (const p of body.blocks(['chest', 'crafting_table', 'furnace'], 6, 6)) if (!has(body.at(p).name)) await tryDo(async () => { await body.dig(body.at(p)); await body.collect(4, 2500); });
    }
    // Only from what is carried: the bed is what matters, and a trip to the surface for planks would defeat the point.
    const planks = () => has('planks') + 4 * has('log'), stone = () => has('cobblestone') + has('cobbled_deepslate') + has('blackstone');
    const canMake = { chest: () => planks() >= 8, crafting_table: () => planks() >= 4, furnace: () => stone() >= 8 };
    for (const item of ['crafting_table', 'furnace', 'chest']) if (!has(item)) { if (canMake[item]()) await tryDo(() => sk.obtain(item, 1)); else trace(`hub: no ${item} (not enough carried to make one); the bed comes first`); }
    if (!has('torch') && (has('coal') || has('charcoal'))) await tryDo(() => sk.obtain('torch', 4));
    let c = body.pos.floored();
    if (!siteOk(c)) {
      let best = null;
      for (let r = 2; r <= 10 && !best; r++) for (let x = -r; x <= r && !best; x++) for (let z = -r; z <= r && !best; z++) { const q = c.offset(x, 0, z); if (Math.max(Math.abs(x), Math.abs(z)) === r && siteOk(q)) best = q; }
      if (!best) throw new Error('no dry spot for the hub here');
      trace(`hub: moving to a dry spot at ${best}`); await body.goto(new goals.GoalBlock(best.x, best.y, best.z), 45000); c = body.pos.floored();
    }
    trace(`hub: building at ${c}`);
    mem.hubSite = { x: c.x, y: c.y, z: c.z, dim: body.dim }; save();
    // Hollow out 5x3x2, close every opening around it with cobblestone, and floor it.
    for (let x = -2; x <= 2; x++) for (let z = -1; z <= 1; z++) for (const y of [1, 0]) { const b = body.at(c.offset(x, y, z)); if (b?.boundingBox === 'block') await tryDo(() => body.dig(b)); }
    await body.collect(4, 2000);
    const fill = () => body.items().find((i) => /^(cobblestone|cobbled_deepslate|dirt|andesite|diorite|granite|tuff)$/.test(i.name));
    const shell = [];
    for (let x = -3; x <= 3; x++) for (let z = -2; z <= 2; z++) for (let y = -1; y <= 2; y++) {
      const inside = Math.abs(x) <= 2 && Math.abs(z) <= 1 && y >= 0 && y <= 1; if (inside) continue;
      const edge = Math.abs(x) === 3 || Math.abs(z) === 2 || y === -1 || y === 2; if (!edge || (Math.abs(x) === 3 && Math.abs(z) === 2)) continue;
      shell.push(c.offset(x, y, z));
    }
    for (const p of shell) if (!body.solid(p) && fill()) await tryDo(() => body.placeAt(p, fill().name));
    // Furniture along the back wall; the bed's two halves along x.
    const spots = { bed: c.offset(-1, 0, -1), chest: c.offset(1, 0, -1), crafting_table: c.offset(2, 0, -1), furnace: c.offset(2, 0, 1) };
    await tryDo(() => body.goto(new goals.GoalBlock(c.x, c.y, c.z), 10000));
    await tryDo(() => placeBed(c, [spots.chest, spots.crafting_table, spots.furnace]));
    for (const k of ['chest', 'crafting_table', 'furnace']) if (has(k)) await tryDo(() => body.placeAt(spots[k], k));
    if (has('torch')) for (const t of [c.offset(-2, 0, 1), c.offset(0, 0, 1)]) await tryDo(() => body.placeAt(t, 'torch'));
    const bed = body.blocks(Object.keys(R.blocksByName).filter((n) => /_bed$/.test(n)), 5, 2)[0];
    const chest = body.blocks(['chest'], 5, 1)[0];
    if (!bed) throw new Error('could not place the bed');
    const set = await setSpawn(bed);
    mem.hub = { x: c.x, y: c.y, z: c.z, dim: body.dim, bed: { x: bed.x, y: bed.y, z: bed.z }, chest: chest ? { x: chest.x, y: chest.y, z: chest.z } : null, at: new Date().toISOString(), spawnSet: set };
    if (chest) { mem.places.base = { x: chest.x, y: chest.y, z: chest.z, dim: body.dim }; mem.baseItems = []; }
    mem.places.hub = { x: c.x, y: c.y, z: c.z, dim: body.dim };
    save();
    trace(`hub: done at ${c}; respawn point ${set ? 'set' : 'not confirmed'}`);
    if (chest) await tryDo(() => sk.stash(true));
    return `hub built at ${c} (bed, chest, table, furnace${has('torch') ? '' : ', no torches'}); respawn ${set ? 'set here' : 'not confirmed'}`;
  }
  // A bed's head goes the way the bot faces, and placing turns the bot toward the block it clicks. So stand behind the
  // foot cell, in line with the pair, and click the floor under the foot: the gaze then runs along the pair.
  async function placeBed(c, reserved) {
    const isBed = (p) => /_bed$/.test(body.at(p)?.name || '');
    const free = (p) => !body.solid(p) && !body.solid(p.offset(0, 1, 0)) && !liquid(p) && body.at(p.offset(0, -1, 0))?.boundingBox === 'block' && !reserved.some((r) => r.equals(p));
    const tries = [];
    for (let r = 0; r <= 4; r++) for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z++) {
      if (Math.max(Math.abs(x), Math.abs(z)) !== r) continue;
      const foot = c.offset(x, 0, z);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const head = foot.offset(dx, 0, dz), stand = foot.offset(-dx, 0, -dz);
        if (free(foot) && free(head) && free(stand)) tries.push({ foot, head, stand, dx, dz });
      }
    }
    trace(`hub: ${tries.length} places a bed fits`);
    for (const t of tries.slice(0, 8)) {
      const item = body.items().find((i) => /_bed$/.test(i.name)); if (!item) break;
      try {
        await body.goto(new goals.GoalBlock(t.stand.x, t.stand.y, t.stand.z), 10000);
        await body.equip(item);
        await bot.lookAt(t.foot.offset(0.5, 0, 0.5), true);
        await withTimeout(bot.placeBlock(body.at(t.foot.offset(0, -1, 0)), new Vec3(0, 1, 0)), 4000, 'placing the bed');
      } catch (e) { body.check(); }
      await sleep(300);
      if (isBed(t.foot) || isBed(t.head)) { trace(`hub: bed placed at ${t.foot}`); return; }
      trace(`hub: bed would not go at ${t.foot} facing ${t.dx},${t.dz}`);
    }
    throw new Error('could not place the bed anywhere in the room');
  }

  // Using a bed sets the respawn point even by day; the server says so in chat.
  async function setSpawn(bed) {
    let heard = '';
    const on = (m) => { const j = JSON.stringify(m.json || m); if (/set_spawn|respawn point set|no_sleep|not_safe|occupied/i.test(j)) heard = j; };
    bot.on('message', on);
    try {
      await body.near(bed, 2, 15000);
      await bot.lookAt(bed.offset(0.5, 0.5, 0.5), true);
      await withTimeout(bot.activateBlock(body.at(bed)), 3000, 'using the bed');
      for (let i = 0; i < 20 && !heard; i++) await sleep(100);
      if (bot.isSleeping) { try { await withTimeout(bot.wake(), 3000, 'waking'); } catch (_) {} }
    } catch (e) { body.check(); trace(`hub: bed: ${e.message}`); } finally { bot.removeListener('message', on); }
    trace(`hub: bed said ${heard.slice(0, 120) || 'nothing'}`);
    return /set_spawn|respawn point set/i.test(heard) || /no_sleep|not_safe/i.test(heard); // those come after the spawn is set
  }
  async function home() { // walk back to the hub (underground route is fine: it is underground)
    const h = hub(); if (!h) throw new Error('no hub');
    await sk.goTo(h.x, h.y, h.z);
    return `at the hub ${h.x},${h.y},${h.z}`;
  }

  // The bed is the whole point: if it is gone (broken by a mob, a dig or a creeper) the hub no longer exists.
  function verify() {
    const h = hub(); if (!h?.bed) return;
    const p = new Vec3(h.bed.x, h.bed.y, h.bed.z), b = bot.blockAt(p);
    if (!b || p.distanceTo(body.pos) > 48) return; // not loaded or too far to judge
    if (!/_bed$/.test(b.name)) { log(`  hub: the bed at ${p} is gone (${b.name}); the hub must be rebuilt`); mem.hubSite = { x: h.x, y: h.y, z: h.z, dim: h.dim }; delete mem.hub; save(); }
  }
  // Telemetry: every call of each subroutine, its time and whether it worked (agent/telemetry.js).
  getBed = T.track('hub.getBed', getBed); build = T.track('hub.build', build); placeBed = T.track('hub.placeBed', placeBed); setSpawn = T.track('hub.setSpawn', setSpawn); home = T.track('hub.home', home);
  return { hub, near, getBed, build, home, setSpawn, placeBed, verify };
};
