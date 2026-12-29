// The End: fill the portal, bridge off the obsidian platform, break the crystals, kill the dragon.
// Beds explode in the End and take a perched dragon down fast; arrows break crystals from the island floor.
const { goals, Vec3, withTimeout, FILLER } = require('./body');
const T = require('../../agent/telemetry');
const Aim = require('./arrowaim');

module.exports = ({ body, log, mem, save, findStronghold, changeDim, tryDo, creep, dash, toY, takeKitFrom }) => {
  const bot = body.bot;
  const has = (n) => body.count(n);
  const find = (n) => Object.values(bot.entities).filter((e) => e.name === n && e.isValid !== false).sort((a, b) => a.position.distanceTo(body.pos) - b.position.distanceTo(body.pos));
  const hpOf = (e) => { const h = Number(e?.metadata?.[9]); return Number.isFinite(h) ? h : null; };
  const lookDown = async () => { await bot.look(bot.entity.yaw, -1.25, true); }; /* calm endermen: a hundred live on the island */
  const filler = () => { const first = body.best('pickaxe') ? 'cobblestone' : 'dirt'; return body.items().filter((i) => FILLER.includes(i.name)).sort((a, b) => (a.name === first ? 0 : 1) - (b.name === first ? 0 : 1))[0]; };
  const hold = async (it) => { if (!it) return; if (bot.heldItem?.name === it.name) return; await tryDo(() => body.equip(it)); };
  const beds = () => body.items().filter((i) => /_bed$/.test(i.name)).reduce((a, i) => a + i.count, 0);
  const onIsland = () => body.dim === 'the_end' && Math.hypot(body.pos.x, body.pos.z) < 52 && body.blocks(['end_stone'], 10, 4).length > 0;
  /* what the dragon is doing, as the game tells it: 0 circling, 1 strafing, 2 and 3 coming in to land, 4 taking off, 5 breathing, 6 looking round, 7 roaring, 8 charging, 9 dying */
  const phase = (d) => { const n = Number(d?.metadata?.[16]); return Number.isInteger(n) ? n : null; };
  const perched = (d) => d && (phase(d) !== null ? phase(d) >= 5 && phase(d) <= 7 : Math.hypot(d.position.x, d.position.z) < 3 && d.position.y < 78);
  /* the head of a sitting dragon: 6.5 out from its middle, one below; it flies tail first as far as yaw is concerned */
  const headOf = (d) => d.position.offset(Math.sin(d.yaw) * 6.5, -0.5, Math.cos(d.yaw) * 6.5);
  const won = () => body.blocks(['dragon_egg', 'end_portal'], 48, 2).length > 0 || mem.dragonDead;

  /* One bed of several goes beside the portal and is used once: the respawn point. From the farm it is 1800 blocks and a night. */
  async function anchorBed(frames) {
    const old = mem.endSpawn, isBed = (p) => /_bed$/.test(body.at(p)?.name || '');
    if (!body.hub || !frames.length || body.dim !== 'overworld') return;
    if (old && isBed(new Vec3(old.x, old.y, old.z))) return;
    if (!beds()) return;
    const t0 = Date.now(), was = body.noReflexFight, mid = frames.reduce((a, f) => a.plus(f), new Vec3(0, 0, 0)).scaled(1 / frames.length); let set = false, bed = null;
    body.noReflexFight = true; /* its silverfish never end while the spawner stands */
    try {
      const sp = body.blocks(['spawner'], 20, 1)[0], pick = body.best('pickaxe');
      if (sp && pick) await tryDo(async () => { await body.near(sp, 3, 15000); await body.equip(pick); await withTimeout(bot.dig(body.at(sp), true), 8000, 'the spawner'); log('end portal: silverfish spawner broken'); });
      /* firm floor, free above, no lava within 3, room for the bed beside it; the nearest to the bot */
      const lava = (q) => { for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) for (let y = -2; y <= 0; y++) if (body.isLava(q.offset(x, y, z))) return true; return false; };
      const free = (q) => body.solid(q.offset(0, -1, 0)) && !body.solid(q) && !body.solid(q.offset(0, 1, 0)) && !body.isWater(q) && !/end_portal|stairs|bars|frame/.test(`${body.at(q)?.name} ${body.at(q.offset(0, -1, 0))?.name}`);
      const cells = []; for (let x = -11; x <= 11; x++) for (let z = -11; z <= 11; z++) for (let y = -4; y <= 2; y++) { const q = new Vec3(Math.floor(mid.x) + x, Math.floor(mid.y) + y, Math.floor(mid.z) + z); if (free(q) && [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([a, b]) => free(q.offset(a, 0, b))).length >= 2 && !lava(q)) cells.push(q); }
      cells.sort((a, b) => a.distanceTo(body.pos) - b.distanceTo(body.pos));
      for (const q of cells.filter((_, i) => i % 3 === 0).slice(0, 4)) {
        await tryDo(() => body.goto(new goals.GoalNear(q.x, q.y, q.z, 1), 12000));
        await tryDo(() => body.hub.placeBed(q, [])); bed = body.blocks(Object.keys(bot.registry.blocksByName).filter((n) => /_bed$/.test(n)), 8, 1)[0];
        if (bed) { set = await body.hub.setSpawn(bed); break; }
      }
      if (bed && set) { mem.endSpawn = { x: bed.x, y: bed.y, z: bed.z, at: Date.now(), life: mem.lives, n: 0 }; save(); }
    } finally { body.noReflexFight = was; T.record('skill.dragon.anchorBed', set, Date.now() - t0, bed ? (set ? 'set' : 'bed, not set') : 'no bed placed'); log(`end portal: respawn bed ${bed ? `at ${bed}${set ? ', set' : ', NOT confirmed'}` : 'not placed'} in ${Math.round((Date.now() - t0) / 1000)}s`); }
  }
  /* after the win the bed by the portal only costs: a death in the Nether woke up 2000 blocks from the farm (life #762). Without it the world's spawn, by the farm, counts again */
  async function takeBed() {
    const s = mem.endSpawn; if (!s) return 'no bed by the portal'; const t0 = Date.now(), q = new Vec3(s.x, s.y, s.z);
    if (q.distanceTo(body.pos) > 4) await tryDo(() => body.near(q, 3, 30000));
    const bed = body.blocks([...new Set(Object.values(bot.registry.blocksByName).map((b) => b.name).filter((n) => /_bed$/.test(n)))], 8, 6).find((p) => p.distanceTo(q) < 2.5);
    if (bed) await withTimeout(bot.dig(body.at(bed), true), 6000, 'the bed by the portal'); else if (q.distanceTo(body.pos) > 5) throw new Error(`could not get to the bed at ${q}`);
    mem.endSpawn = null; save(); T.record('skill.dragon.takeBed', !!bed, Date.now() - t0, bed ? `at ${bed}` : 'gone already'); await tryDo(() => body.collect(5, 3000)); return bed ? 'took the bed by the portal: the next life starts by the farm' : 'the bed was gone already';
  }
  async function enterEnd() {
    if (body.dim === 'the_end' && mem.dragonDead) return leaveEnd();
    if (body.dim === 'the_end') return 'already in the_end';
    let frames = body.blocks(['end_portal_frame'], 48, 12);
    if (!frames.length) { await findStronghold(); frames = body.blocks(['end_portal_frame'], 48, 12); }
    // Eyes set in the frames stay there: later lives need only what is still missing, none once it is open.
    const empty = () => frames.filter((f) => { const e = body.at(f)?.getProperties?.().eye; return e !== true && e !== 'true'; }).length, count = () => { if (frames.length === 12 && body.dim === 'overworld') { mem.endMissing = body.blocks(['end_portal'], 24, 1).length ? 0 : empty(); save(); } };
    await tryDo(() => anchorBed(frames));
    count(); log(`end portal: ${frames.length} frames, ${empty()} without an eye, ${has('ender_eye')} eyes here`);
    for (const f of frames) {
      if (body.dim === 'the_end') { T.record('skill.enterEnd', true, 0, 'already through'); return `now in ${body.dim}`; }
      if (body.at(f).getProperties().eye === true || body.at(f).getProperties().eye === 'true') continue;
      if (!has('ender_eye')) throw new Error('not enough eyes of ender to fill the portal');
      await body.near(f, 3, 30000);
      await body.equip(body.find('ender_eye'));
      await withTimeout(bot.activateBlock(body.at(f), new Vec3(0, 1, 0)), 4000, 'placing the eye'); await body.wait(400); count();
    }
    /* the last eye opens the portal; the bot can fall in during the wait, and then the frames are gone from this world */
    let p = null; for (let i = 0; i < 25 && !p && body.dim !== 'the_end'; i++) { p = body.blocks(['end_portal'], 24, 1)[0]; if (!p) await body.wait(200); }
    count(); T.record('skill.enterEnd.fill', mem.endMissing === 0 || body.dim === 'the_end', 0, `${mem.endMissing} missing`);
    if (body.dim === 'the_end') { T.record('skill.enterEnd', true, 0, 'fell in'); return `now in ${body.dim}`; }
    // All twelve filled and no portal seen: the client missed it. Its middle is the middle of the frames; failing that, read it all afresh.
    if (!p && frames.length === 12 && mem.endMissing === 0) { const m = (k) => Math.floor(frames.reduce((a, f) => a + f[k] + 0.5, 0) / 12); p = new Vec3(m('x'), frames[0].y, m('z')); log(`  end portal: filled but not seen; going in at its middle ${p}`); }
    if (!p) { mem.endMissing = null; save(); throw new Error('the portal did not open'); }
    return `now in ${await changeDim(p, 20000)}`;
  }
  // Bow aim: simulate the arrow and pick the lowest pitch that hits.
  function bowPitch(dist, dy) {
    let best = 0, err = 1e9;
    for (let a = -0.9; a < 1.3; a += 0.01) {
      let x = 0, y = 0, vx = Math.cos(a) * 3, vy = Math.sin(a) * 3;
      for (let t = 0; t < 90 && x < dist; t++) { x += vx; y += vy; vx *= 0.99; vy = vy * 0.99 - 0.05; }
      const e = Math.abs(y - dy) + (x < dist ? 50 : 0); if (e < err) { err = e; best = a; }
    }
    return best;
  }
  const solidAt = (x, y, z) => body.solid(new Vec3(x, y, z));
  const aimAt = (c) => Aim.solve(solidAt, body.pos.offset(0, 1.52, 0), c.position);
  /* the island's surface at x, z: two free cells over firm ground */
  const groundAt = (x, z) => { for (let y = 74; y >= 50; y--) if (solidAt(x, y - 1, z)) return y < 74 && !solidAt(x, y, z) && !solidAt(x, y + 1, z) ? y : null; return null; };
  async function shoot(target) {
    const t0 = Date.now(), a0 = has('arrow');
    await body.gate(); const bow = body.find('bow') || body.items().find((i) => i.name === 'bow'); if (!bow) throw new Error('no bow');
    if (!a0) throw new Error('no arrows');
    await hold(bow);
    if (bot.heldItem?.name !== 'bow') throw new Error(`bow not in hand (${bot.heldItem?.name || 'empty'})`);
    const aim = async () => { const hit = target.name === 'end_crystal' && aimAt(target); if (hit) { await bot.look(hit.yaw, hit.pitch, true); return; } const p = target.position || target, d = p.minus(body.pos.offset(0, 1.6, 0)); await bot.look(Math.atan2(-d.x, -d.z), bowPitch(Math.hypot(d.x, d.z), d.y + (target.height || 1.2) / 2), true); };
    try {
      while (body.dodging) await body.wait(60);
      await hold(bow); await aim(); bot.activateItem();
      for (const d0 = Date.now(); Date.now() - d0 < 1150;) { await body.wait(50); if (body.dodging) { log('dragon: shot broken off for the breath'); return 0; } }
      await aim(); bot.deactivateItem(); await body.wait(400);
    } finally { try { if (!body.dodging) bot.deactivateItem(); } catch (_) {} while (body.dodging && bot.health > 0 && !body.ended) await new Promise((r) => setTimeout(r, 60)); /* its hand holds the block it climbs on */ const w = body.weapon(); if (w) await tryDo(() => body.equip(w)); await lookDown(); } /* bow in hand turns off the gaze guard */
    const used = a0 - has('arrow'); T.record('skill.shoot', used > 0, Date.now() - t0, `${used} arrows`);
    if (!used) log(`dragon: bow drew but no arrow left the bow (${has('arrow')} still held)`);
    return used;
  }

  async function handleMen() {
    /* the angry flag is not always there: one that is close when a blow lands counts too. Calm ones are left alone, a blow makes an enemy of them */
    const struck = Date.now() - ((body.hurtTimes || []).at(-1) || 0) < 2500, near = struck ? find('enderman').filter((e) => e.position.distanceTo(body.pos) < 4.5) : [];
    const angry = find('enderman').filter((e) => e.metadata?.[17] === true && e.position.distanceTo(body.pos) < 7.5);
    const list = (near.length ? near : angry);
    if (!list.length) return false;
    const e = list.sort((a, b) => a.position.distanceTo(body.pos) - b.position.distanceTo(body.pos))[0];
    const w = body.weapon(); if (w) await tryDo(() => body.equip(w));
    const t1 = Date.now(); await body.wait(60); /* always a real pause: 'handled' without one spun the loop until the process was killed, and the bot stood still in the End (life #758) */
    while (bot.entities[e.id] && e.position.distanceTo(body.pos) < 8 && Date.now() - t1 < 8000 && bot.health > 0) {
      await bot.lookAt(e.position.offset(0, 0.15, 0), true); /* looking at the legs: an angry enderman stands still */
      if (e.position.distanceTo(body.pos) > 3.2) await tryDo(() => body.near(e.position, 2, 2000));
      if (bot.entities[e.id] && e.position.distanceTo(body.pos) < 4) { bot.attack(e); await body.wait(620); } else await body.wait(200);
    }
    await lookDown();
    T.record('skill.dragon.men', !bot.entities[e.id], Date.now() - t1, `${list.length} near`);
    return true;
  }

  /* The dragon's breath lies on the ground as a cloud half a block high: 4 health a second for as long as the bot stands in it.
     Life #756 stood in one for five seconds and died at full health. Out of it on foot, or up two blocks where there is no way out. */
  const cloudHere = (pad = 0.35) => find('area_effect_cloud').find((c) => { const r = Number(c.metadata?.[8]); return Math.hypot(c.position.x - body.pos.x, c.position.z - body.pos.z) < (Number.isFinite(r) ? r : 3) + pad && body.pos.y < c.position.y + 0.7 && body.pos.y + 1.8 > c.position.y - 0.2; });
  /* one block under the feet at a time, set at the top of a jump, until the feet are above the cloud */
  async function upOver(forCloud = true, yWant = Infinity) {
    const t0 = Date.now(), nap = (ms) => new Promise((r) => setTimeout(r, ms)); let why = '';
    for (let k = 0; k < 8 && (forCloud ? cloudHere() : body.pos.y < yWant - 0.4) && Date.now() - t0 < 6000 && bot.health > 0 && !body.ended; k++) {
      const it = filler(); if (!it) { why = 'no blocks'; break; }
      if (bot.heldItem?.name !== it.name) { try { await withTimeout(bot.equip(it, 'hand'), 1500, 'x'); } catch (_) {} }
      for (let i = 0; i < 20 && !bot.entity.onGround; i++) await nap(40); /* knocked off: wait to land */
      if (!bot.entity.onGround) { why = 'not on ground'; continue; }
      const f = body.cell(), ref = body.at(f.offset(0, -1, 0)); if (ref?.boundingBox !== 'block') { why = 'no floor'; await nap(80); continue; }
      const head = body.at(f.offset(0, 2, 0)); if (head?.boundingBox === 'block' && head.diggable) { try { await withTimeout(bot.dig(head, true), 3000, 'x'); } catch (_) {} continue; }
      bot.look(bot.entity.yaw, -Math.PI / 2, true).catch(() => {}); bot.setControlState('jump', true);
      for (let i = 0; i < 20 && body.pos.y < f.y + 1.01; i++) await nap(25);
      bot.setControlState('jump', false);
      try { await withTimeout(bot.placeBlock(ref, new Vec3(0, 1, 0)), 1200, 'under the feet'); } catch (_) { try { await body.rawPlace(f); } catch (__) {} }
      if (!body.solid(f)) why = `place refused (${body.placeErr || body.at(f)?.name || '?'})`;
      for (let i = 0; i < 12 && !bot.entity.onGround; i++) await nap(40);
    }
    if (forCloud && cloudHere() && !why) why = 'still in cloud';
    upOver.why = why; return why;
  }
  async function outOfCloud() {
    if (body.dodging || body.dim !== 'the_end' || bot.health <= 0 || body.resting && body.sealed()) return;
    const c0 = cloudHere(); if (!c0) return;
    const t0 = Date.now(), h0 = bot.health, was = body.fighting, again = t0 - (outOfCloud.at || 0) < 10000; let how = 'walked';
    body.dodging = true; body.fighting = true;
    try {
      try { bot.pathfinder.setGoal(null); } catch (_) {} try { bot.stopDigging(); } catch (_) {} try { bot.deactivateItem(); } catch (_) {}
      bot.clearControlStates();
      const clouds = find('area_effect_cloud'), rad = (c) => { const r = Number(c.metadata?.[8]); return Number.isFinite(r) ? r : 3; };
      const floorAt = (x, z, y) => { for (const dy of [1, 0, -1, -2, -3]) { const q = new Vec3(Math.floor(x), y + dy, Math.floor(z)); if (body.solid(q.offset(0, -1, 0)) && !body.solid(q) && !body.solid(q.offset(0, 1, 0))) return q.y; } return null; };
      let best = null;
      for (let k = 0; k < 24; k++) {
        const a = k * Math.PI / 12, dx = Math.cos(a), dz = Math.sin(a); let y = body.cell().y, d = 0;
        for (d = 1; d <= 12; d++) {
          const x = body.pos.x + dx * d, z = body.pos.z + dz * d, f = floorAt(x, z, y); if (f === null) { d = 99; break; } y = f;
          if (clouds.every((c) => Math.hypot(c.position.x - x, c.position.z - z) > rad(c) + 1.5)) break;
        }
        if (d <= 12 && (!best || d < best.d)) best = { d, dx, dz };
      }
      /* on the island a walk out beats a pillar: upOver failed in 0.6 s at (-2,63,28) and the bot died in the cloud */
      const walkOut = async (ms) => {
        if (!best) return;
        const x = body.pos.x + best.dx * (best.d + 2), z = body.pos.z + best.dz * (best.d + 2), t1 = Date.now();
        while (cloudHere(1) && Date.now() - t1 < ms && bot.health > 0 && !body.ended) {
          await bot.look(Math.atan2(-(x - body.pos.x), -(z - body.pos.z)), -0.9, true);
          bot.setControlState('sprint', true); bot.setControlState('forward', true); bot.setControlState('jump', !!bot.entity.isCollidedHorizontally);
          await new Promise((r) => setTimeout(r, 60)); if (Math.hypot(x - body.pos.x, z - body.pos.z) < 0.6) break;
        }
        bot.clearControlStates();
      };
      if (!body.bridging && best) { how = 'walked'; await walkOut(5000); }
      else if (filler() && (body.bridging || again || !best || best.d > 3)) { how = 'up'; await upOver(); if (upOver.why) how += ` (${upOver.why})`; }
      if (best && cloudHere()) { how = how === 'walked' ? 'walked' : `${how}, then walked`; await walkOut(4000); }
      if (cloudHere() && filler() && bot.health > 0 && !body.ended) { how = `${how}, then up`; await upOver(); if (upOver.why) how += ` (${upOver.why})`; }
      if (cloudHere() && best) await walkOut(3000);
    } finally {
      outOfCloud.at = Date.now(); bot.clearControlStates(); body.fighting = was; body.dodging = false;
      const ok = !cloudHere() && bot.health > 0; T.record('skill.dragon.breath', ok, Date.now() - t0, how);
      log(`dragon: breath cloud: ${ok ? 'out of it' : 'still in it'} (${how}, ${((Date.now() - t0) / 1000).toFixed(1)}s, health ${Math.round(h0)} -> ${Math.round(bot.health)})`);
    }
  }

  /* Hurt: into the ground and shut the lid until it is whole. Neither breath nor dragon gets through end stone; standing in
     the open at 2 and 3 health with 72 bread in the pack it shot on and died (arena, five crystals down). */
  async function rest(under = 11) {
    if (bot.health >= under || !body.foodCount() || body.bridging || Date.now() - (rest.at || 0) < 8000) return false;
    const t0 = Date.now(), h0 = bot.health; body.resting = true; let shut = false;
    try {
      while (body.dodging) await body.wait(100);
      if (body.at(body.cell().offset(0, -1, 0))?.name !== 'end_stone') await climbDown();
      const y0 = body.pos.y;
      for (let k = 0; k < 3 && !shut && bot.health > 0; k++) { while (body.dodging) await body.wait(100); shut = body.sealed() || !!await body.bunker() || body.sealed(); if (!shut) await body.wait(300); }
      while (bot.health < 18 && Date.now() - t0 < 50000 && (shut || Date.now() - t0 < 9000)) { body.check(); if (bot.food < 20) await tryDo(() => body.eat()); await body.wait(400); if (shut && !body.sealed()) { shut = !!await body.bunker(); if (!shut) break; } }
      if (body.pos.y < y0 - 0.5) await upOver(false, y0);
    } finally { body.resting = false; rest.at = Date.now(); T.record('skill.dragon.rest', bot.health > h0 + 3, Date.now() - t0, shut ? 'sealed' : 'open'); log(`dragon: rest ${shut ? 'under a lid' : 'in the open'}: health ${Math.round(h0)} -> ${Math.round(bot.health)} in ${Math.round((Date.now() - t0) / 1000)}s`); }
    return true;
  }
  async function eatIfLow() {
    if (await rest()) return true;
    if (bot.health >= 16) return false;
    await lookDown();
    if (body.foodCount() && bot.food < 18) { await tryDo(() => body.eat()); return true; }
    if (body.foodCount()) { await tryDo(() => body.eat()); return true; }
    return false;
  }

  // One crouched step toward tx,tz: fill a void gap with cobble, never walk off an edge.
  async function bridgeStep(tx, tz) {
    const t0 = Date.now();
    const ax = tx - body.pos.x, az = tz - body.pos.z;
    const sx = Math.abs(ax) >= Math.abs(az) ? Math.sign(ax) : 0, sz = sx ? 0 : Math.sign(az);
    if (!sx && !sz) return false;
    const feet = body.cell(), next = feet.offset(sx, 0, sz), under = next.offset(0, -1, 0);
    if (body.solid(next) && !body.solid(next.offset(0, 1, 0)) && !body.solid(feet.offset(0, 2, 0))) { /* island lip one block up: step onto it */
      await bot.look(Math.atan2(-sx, -sz), -0.3, true); bot.setControlState('jump', true); bot.setControlState('forward', true); await body.wait(350); bot.setControlState('forward', false); bot.setControlState('jump', false);
      if (body.pos.y > feet.y + 0.4) { T.record('skill.dragon.bridge', true, Date.now() - t0, `up ${body.pos.floored()}`); return true; } /* else dig through */
    }
    /* the island's rim hangs at head height: with only the lower cell cleared it pushed against y 50 at x 86 for three minutes (arena) */
    for (const q of [next.offset(0, 1, 0), next]) if (body.solid(q)) { const pick = body.best('pickaxe'); if (pick) await tryDo(() => body.equip(pick)); await tryDo(() => withTimeout(bot.dig(body.at(q), true), pick ? 6000 : 17000, 'bridge wall')); /* end stone takes 15 s by hand */ }
    if (!body.solid(under)) {
      const it = filler(); if (!it) { T.record('skill.dragon.bridge', false, Date.now() - t0, 'no blocks'); throw new Error('no blocks to bridge off the platform'); }
      bot.setControlState('sneak', true);
      for (let k = 0; k < 5 && !body.solid(under); k++) { try { await body.rawPlace(under); } catch (_) {} await body.wait(150); }
    }
    if (!body.solid(under)) { log(`dragon: bridge gap at ${under} from ${body.pos.floored()} (${body.placeErr || 'no place'})`); T.record('skill.dragon.bridge', false, Date.now() - t0, 'gap'); return false; }
    const edge = !body.solid(next.offset(sx, -1, sz));
    bot.setControlState('sneak', edge);
    await bot.look(Math.atan2(-sx, -sz), edge ? -0.9 : -0.2, true);
    const p0 = body.pos.clone();
    bot.setControlState('forward', true); for (let i = 0; i < 14 && body.pos.distanceTo(p0) < 0.9; i++) await body.wait(50); bot.setControlState('forward', false);
    const moved = body.pos.distanceTo(p0) > 0.35;
    if (!moved) log(`dragon: bridge step stuck at ${body.pos.floored()} toward ${next}: x ${body.pos.x.toFixed(2)} y ${body.pos.y.toFixed(2)} z ${body.pos.z.toFixed(2)}, under/feet/head there ${[-1, 0, 1].map((y) => body.at(next.offset(0, y, 0))?.name).join('/')}, own head ${body.at(feet.offset(0, 1, 0))?.name}, collided ${!!bot.entity.isCollidedHorizontally}, near ${Object.values(bot.entities).filter((e) => e !== bot.entity && e.position?.distanceTo(body.pos) < 3).map((e) => e.name).join(',') || 'nothing'}`);
    T.record('skill.dragon.bridge', moved, Date.now() - t0, `${body.pos.floored()}`);
    return moved;
  }

  async function leavePlatform() {
    const t0 = Date.now(); log(`dragon: leaving the platform at ${body.pos.floored()}`);
    if (body.solid(body.pos.floored()) || body.solid(body.pos.floored().offset(0, 1, 0))) { /* inside stone: dig out */
      const pick = body.best('pickaxe'); if (pick) await tryDo(() => body.equip(pick));
      for (const q of [body.pos.floored(), body.pos.floored().offset(0, 1, 0)]) if (body.solid(q) && body.at(q)?.diggable) await tryDo(() => bot.dig(body.at(q)));
    }
    let stuck = 0; body.bridging = true;
    try { while (Date.now() - t0 < 180000 && !onIsland()) {
      body.check(); if (cloudHere()) await outOfCloud(); while (body.dodging) await body.wait(100); await eatIfLow();
      if (body.pos.y < 0) throw new Error('fell into the void leaving the platform');
      /* walk only from the island's own rock, and not again for a while when it led nowhere: seen from the bridge at x 77 the walk wanted
         down a ledge it would not take, went back to x 93, and the bridge began again, for three minutes (life #758) */
      if (Date.now() > (leavePlatform.walkAt || 0) && (!filler() || body.at(body.cell().offset(0, -1, 0))?.name === 'end_stone' && Math.hypot(body.pos.x, body.pos.z) < 78)) { /* with nothing to build with, over its own old bridge */
        const r0 = Math.hypot(body.pos.x, body.pos.z); await tryDo(() => body.goto(new goals.GoalNearXZ(0, 0, 24), 12000)); if (Math.hypot(body.pos.x, body.pos.z) > r0 - 4) { log(`dragon: the walk led nowhere: ${body.pos.floored()}, ${Math.round(r0)} -> ${Math.round(Math.hypot(body.pos.x, body.pos.z))} from the middle`); leavePlatform.walkAt = Date.now() + (filler() ? 30000 : 3000); }
        if (onIsland()) break;
      }
      const moved = await bridgeStep(0, 0);
      if (!moved) { if (++stuck >= 2) { log(`dragon: sidestep from ${body.pos.floored()}`); await bridgeStep(body.pos.x, body.pos.z >= 0 ? body.pos.z + 6 : body.pos.z - 6); stuck = 0; } } else stuck = 0;
    } } finally { body.bridging = false; }
    bot.setControlState('sneak', false);
    if (onIsland() || Math.hypot(body.pos.x, body.pos.z) < 55) await tryDo(() => body.goto(new goals.GoalNearXZ(0, 0, 20), 25000));
    const ok = onIsland() || Math.hypot(body.pos.x, body.pos.z) < 55;
    T.record('skill.dragon.island', ok, Date.now() - t0, `${body.pos.floored()}`);
    if (!ok) throw new Error(`still off the island at ${body.pos.floored()}`);
    log(`dragon: on the island at ${body.pos.floored()}`);
    return ok;
  }

  function crystalCaged(c) {
    const p = c.position.floored();
    for (let y = 0; y <= 3; y++) for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]) if (/iron_bars/.test(body.at(p.offset(x, y, z))?.name || '')) return true;
    return false;
  }

  /* Two towers wear a cage of iron bars. Up beside the tower, the bars on this side and on top off, down again: the shot
     comes from afar, since a crystal going off at arm's length kills. */
  async function breakCage(c) {
    const t0 = Date.now(), p = c.position.floored(); let r = 1; while (r < 8 && solidAt(p.x + r, p.y - 3, p.z)) r++;
    const sides = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([x, z]) => ({ x: p.x + x * Math.max(3, r), z: p.z + z * Math.max(3, r) })).map((q) => ({ ...q, y: groundAt(q.x, q.z) })).filter((q) => q.y !== null).sort((u, v) => Math.hypot(u.x - body.pos.x, u.z - body.pos.z) - Math.hypot(v.x - body.pos.x, v.z - body.pos.z));
    let n = 0;
    for (const q of sides.slice(0, 2)) {
      await tryDo(() => body.goto(new goals.GoalBlock(q.x, q.y, q.z), 20000));
      if (Math.hypot(q.x + 0.5 - body.pos.x, q.z + 0.5 - body.pos.z) > 1.5) continue;
      if (!await climbTo(p.y)) { log(`dragon: cage: only up to ${body.pos.floored()}`); await climbDown(); continue; }
      const pick = body.best('pickaxe'); if (pick) await tryDo(() => body.equip(pick));
      const bars = []; for (let y = -1; y <= 4; y++) for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) { const k = p.offset(x, y, z); if (/iron_bars/.test(body.at(k)?.name || '')) bars.push(k); }
      const eye = () => body.pos.offset(0, 1.62, 0), off = (k) => k.offset(0.5, 0.5, 0.5).distanceTo(eye());
      for (const k of bars.sort((u, v) => off(u) - off(v))) { if (off(k) > 4.4) break; if (body.dodging || bot.health < 8) break; await tryDo(() => withTimeout(bot.dig(body.at(k), true), 4000, 'cage')); if (!body.solid(k)) n++; }
      await climbDown(); if (n) break;
    }
    T.record('skill.dragon.cage', n > 0, Date.now() - t0, `${n} bars off`); log(`dragon: cage at ${p}: ${n} bars off in ${Math.round((Date.now() - t0) / 1000)}s`);
    return n > 0;
  }
  /* straight up on its own pillar to height y; loose dirt first when there is no pickaxe to come down with */
  async function climbTo(y) {
    const t0 = Date.now(), y0 = body.pos.y; let still = 0;
    while (body.pos.y < y - 0.4 && Date.now() - t0 < 60000 && still < 4) {
      body.check(); while (body.dodging) await body.wait(60); const was = body.pos.y;
      await upOver(false, y); still = body.pos.y > was + 0.5 ? 0 : still + 1; if (still) await body.wait(200);
    }
    const ok = body.pos.y >= y - 0.4; T.record('skill.dragon.climb', ok, Date.now() - t0, `${Math.round(body.pos.y - y0)} up${ok ? '' : `, ${upOver.why || 'slow'}`}`);
    return ok;
  }
  /* down its own pillar, block by block from under the feet */
  async function climbDown() {
    const t0 = Date.now(), pick = body.best('pickaxe'); if (pick) await tryDo(() => body.equip(pick));
    while (Date.now() - t0 < 40000) {
      body.check(); const g = groundAt(body.cell().x, body.cell().z), f = body.cell(), u = body.at(f.offset(0, -1, 0));
      if (!u || u.boundingBox !== 'block' || !FILLER.includes(u.name) || u.name === 'end_stone') { if (bot.entity.onGround || g === null) break; await body.wait(100); continue; }
      try { await withTimeout(bot.dig(u, true), 4000, 'down'); } catch (_) { await body.wait(100); }
      for (let i = 0; i < 12 && !bot.entity.onGround; i++) await body.wait(50);
    }
  }
  async function hitCrystal(c) {
    const t0 = Date.now(), p = c.position, gone = () => !bot.entities[c.id];
    if (!body.find('bow') || !has('arrow')) return meleeCrystal(c, t0);
    const spot = async () => Aim.findSpot(solidAt, groundAt, body.pos, p, { ok: (x, y, z) => Math.hypot(x, z) < 70 && !find('area_effect_cloud').some((k) => Math.hypot(k.position.x - x, k.position.z - z) < 6) });
    let hit = aimAt(c), where = null;
    if (crystalCaged(c) && !(hit && hit.p >= 0.9)) { if (await meleeCrystal(c, t0)) return true; hit = aimAt(c); }
    const good = (w) => w && w.hit.p >= 0.45;
    if (!hit || hit.p < 0.6) { where = await spot(); if (!good(where) && !(hit && hit.p >= 0.45) && crystalCaged(c)) { if (!await breakCage(c)) return false; where = await spot(); } }
    if (where && (!hit || where.hit.p > hit.p + 0.1)) { await tryDo(() => body.goto(new goals.GoalBlock(where.x, where.y, where.z), 20000)); hit = aimAt(c);
      if (!hit || hit.p < where.hit.p - 0.15) { /* the line past a rim or through bars is narrow: to the middle of the block */
        const mid = new Vec3(where.x + 0.5, where.y, where.z + 0.5); if (Math.hypot(mid.x - body.pos.x, mid.z - body.pos.z) < 2) { bot.setControlState('sneak', true); for (let i = 0; i < 30 && Math.hypot(mid.x - body.pos.x, mid.z - body.pos.z) > 0.12; i++) { await bot.look(Math.atan2(-(mid.x - body.pos.x), -(mid.z - body.pos.z)), -0.9, true); bot.setControlState('forward', true); await body.wait(50); } bot.clearControlStates(); await body.wait(150); hit = aimAt(c); }
      } }
    const a0 = has('arrow'), said = hit ? `${Math.round(hit.dist)} off, ${hit.lob ? 'lob' : 'flat'}, ${Math.round(hit.p * 100)}%` : 'no clear shot';
    log(`dragon: crystal at ${p.floored()}: ${said} from ${body.pos.floored()}${where ? '' : ', no walk'}`);
    if (!hit) { T.record('skill.dragon.crystal', false, Date.now() - t0, 'no clear shot'); return false; }
    for (let k = 0; k < 4 && !gone() && has('arrow'); k++) {
      body.check(); while (body.dodging) await body.wait(100); if (bot.health < 10) break; const now = aimAt(c); if (!now || now.p < 0.25) break;
      try { await shoot(c); } catch (e) { body.check(); log(`dragon: no shot: ${e.message}`); break; }
      for (let i = 0; i < 16 && !gone(); i++) await body.wait(200); /* a lob flies up to 4 s */
    }
    T.record('skill.dragon.crystal', gone(), Date.now() - t0, `${said.replace(/\d+/g, 'N')}, ${a0 - has('arrow')} arrows`); if (gone()) log(`dragon: crystal at ${p.floored()} gone with ${a0 - has('arrow')} arrows`);
    return gone();
  }
  /* By hand, no arrow and no opened cage needed: up beside the tower until the head is just under the crystal's foot. The
     reach goes through bars and rim, the blast does not go through the bedrock and obsidian between. */
  async function meleeCrystal(c, t0) {
    const p = c.position.floored(), gone = () => !bot.entities[c.id]; let r = 1; while (r < 8 && solidAt(p.x + r, p.y - 3, p.z)) r++;
    if (r > 4) { T.record('skill.dragon.melee', false, Date.now() - t0, 'tower too wide'); log(`dragon: crystal at ${p}: tower ${r} wide, out of reach by hand`); return false; }
    const near = (u, v) => Math.hypot(u.x - body.pos.x, u.z - body.pos.z) - Math.hypot(v.x - body.pos.x, v.z - body.pos.z);
    const sides = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([x, z]) => ({ x: p.x + x * r, z: p.z + z * r })).map((q) => ({ ...q, y: groundAt(q.x, q.z) })).filter((q) => q.y !== null).sort(near);
    const y = p.y - 2; let why = sides.length ? 'not reached' : 'no side to climb';
    for (const q of sides.slice(0, 3)) {
      if (gone()) break;
      const blocks = body.items().filter((i) => FILLER.includes(i.name)).reduce((n, i) => n + i.count, 0); if (blocks < y - q.y + 2) { why = `${blocks} blocks for ${y - q.y} up`; break; }
      await tryDo(() => body.goto(new goals.GoalBlock(q.x, q.y, q.z), 25000));
      if (Math.hypot(q.x + 0.5 - body.pos.x, q.z + 0.5 - body.pos.z) > 1.2) continue;
      if (!await climbTo(y)) { why = `only up to ${Math.round(body.pos.y)} of ${y}: ${upOver.why}`; await climbDown(); continue; }
      const w = body.weapon(); if (w) await tryDo(() => body.equip(w));
      for (let k = 0; k < 4 && !gone(); k++) {
        body.check(); while (body.dodging) await body.wait(60);
        if (body.pos.y > y + 0.6) { const f = body.at(body.cell().offset(0, -1, 0)); if (f && FILLER.includes(f.name)) await tryDo(() => withTimeout(bot.dig(f, true), 12000, 'down')); await body.wait(300); if (body.pos.y > y + 0.6) { why = 'too high'; break; } }
        if (body.pos.y < y - 0.6) { why = 'knocked off'; break; }
        await bot.lookAt(c.position.offset(0, 0.3, 0), true); bot.attack(c); await body.wait(700); why = 'struck, still up';
      }
      await lookDown(); const ok = gone(); if (ok) log(`dragon: crystal at ${p} struck by hand, health ${Math.round(bot.health)}`);
      await climbDown(); if (ok) break;
    }
    T.record('skill.dragon.melee', gone(), Date.now() - t0, gone() ? 'hit' : why); if (!gone()) log(`dragon: crystal at ${p} by hand: ${why}`);
    return gone();
  }

  async function breakCrystals(deadline) {
    const t0 = Date.now(); let idle = 0, lastN = find('end_crystal').length; const skip = new Map();
    while (Date.now() < deadline && Date.now() - t0 < 300000) {
      body.check(); await body.wait(50); await lookDown(); if (await handleMen()) continue; await eatIfLow();
      const list = find('end_crystal').filter((c) => (skip.get(c.id) || 0) < Date.now());
      if (!list.length) { if (++idle > 8) break; await body.wait(400); continue; }
      idle = 0; if (cover() !== null && Date.now() - (toTop.at || 0) > 30000) { await toTop(); toTop.at = Date.now(); }
      const open = list.filter((c) => !crystalCaged(c)), c = (open[0] || list[0]);
      log(`dragon: crystal at ${c.position.floored()} ${crystalCaged(c) ? 'caged' : 'open'}, ${list.length} left, arrows ${has('arrow')}`);
      const ok = await hitCrystal(c); if (!ok) skip.set(c.id, Date.now() + 25000);
      const n = find('end_crystal').length; if (n >= lastN) idle++; else idle = 0; lastN = n;
      if (idle > 12) break;
    }
    const left = find('end_crystal').length; T.record('skill.dragon.crystals', left === 0, Date.now() - t0, `${left} left`);
    return left;
  }

  async function fountainTop() {
    const t0 = Date.now();
    for (let y = 80; y >= 50; y--) { const b = body.at(new Vec3(0, y, 0)); if (b?.name === 'bedrock') { T.record('skill.dragon.fountain', true, Date.now() - t0, `y ${y}`); return y; } }
    T.record('skill.dragon.fountain', false, Date.now() - t0, 'no bedrock'); return 64;
  }

  async function bedOnce(d, top) {
    const t0 = Date.now(), bed = body.items().find((i) => /_bed$/.test(i.name)); if (!bed) return false;
    if (cloudHere()) await outOfCloud();
    const stand = new Vec3(3, Math.max(body.pos.y, top - 1), 3);
    if (body.pos.distanceTo(stand.offset(0.5, 0, 0.5)) > 2.4) await tryDo(() => body.goto(new goals.GoalNear(stand.x, stand.y, stand.z, 1), 8000));
    await lookDown();
    if (!perched(d)) return false;
    const spots = [new Vec3(1, top + 1, 0), new Vec3(-1, top + 1, 0), new Vec3(0, top + 1, 1), new Vec3(0, top + 1, -1), new Vec3(2, top + 1, 0), new Vec3(0, top + 1, 2)];
    let bpos = spots.find((q) => /_bed$/.test(body.at(q)?.name || ''));
    if (!bpos) {
      await hold(bed);
      for (const q of spots) {
        const ref = body.at(q.offset(0, -1, 0)); if (ref?.boundingBox !== 'block') continue;
        bot.setControlState('sneak', true);
        try { await withTimeout(bot.placeBlock(ref, new Vec3(0, 1, 0)), 4000, 'bed'); } catch (e) { log(`dragon: bed place ${e.message}`); }
        bot.setControlState('sneak', false);
        if (/_bed$/.test(body.at(q)?.name || '')) { bpos = q; break; }
      }
    }
    if (!bpos) { T.record('skill.dragon.bed', false, Date.now() - t0, 'no bed placed'); return false; }
    /* wait until the head is close, then right-click: the blast is the damage */
    for (let i = 0; i < 50 && perched(d); i++) {
      if (cloudHere()) await outOfCloud();
      const h = d.position.offset(0, 1.5, 0).distanceTo(bpos.offset(0.5, 0.5, 0.5));
      if (h < 6.5) break;
      await body.wait(100);
    }
    const hp0 = hpOf(d);
    try { await withTimeout(bot.activateBlock(body.at(bpos)), 3000, 'bed boom'); } catch (_) { try { bot.activateBlock(body.at(bpos)); } catch (__) {} }
    bot.setControlState('back', true); await body.wait(400); bot.setControlState('back', false);
    await body.wait(400);
    if (cloudHere()) await outOfCloud();
    const drop = hp0 !== null && hpOf(d) !== null ? hp0 - hpOf(d) : 0;
    T.record('skill.dragon.bed', drop > 5 || !find('ender_dragon')[0], Date.now() - t0, `drop ${Math.round(drop)}`);
    log(`dragon: bed at ${bpos}, dragon ${hp0 !== null ? Math.round(hp0) : '?'} -> ${hpOf(d) !== null ? Math.round(hpOf(d)) : 'gone'}`);
    return true;
  }

  /* The fountain's bowl: its floor lies three under the top. Neck and head hurt whatever is within a block of them, 3 to 8 out and
     down to 2 under the dragon's feet: on the rim that was 3 health a second through iron (life #760), down in the bowl it is nothing. */
  function bowlCell(d, top) {
    const h = headOf(d); let best = null;
    for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) {
      if (Math.abs(x) + Math.abs(z) < 2 || Math.abs(x) + Math.abs(z) > 3) continue; const q = new Vec3(x, top - 3, z);
      if (!solidAt(q.x, q.y - 1, q.z) || solidAt(q.x, q.y, q.z) || solidAt(q.x, q.y + 1, q.z)) continue;
      const off = Math.hypot(h.x - x - 0.5, h.z - z - 0.5); if (!best || off < best.off) best = { q, off };
    }
    return best?.q || null;
  }
  const inBowl = (top) => Math.hypot(body.pos.x - 0.5, body.pos.z - 0.5) < 2.9 && body.pos.y < top - 2.3;
  /* It sits on the fountain: into the bowl on the side of its head. The breath lands beyond the head, 4 to 14 out.
     A blow at the dragon counts against its body and a quarter of it arrives; the head is a part with the next id and takes it all. */
  async function swordPerch(d, top) {
    const t0 = Date.now(), hp0 = hpOf(d), w = body.weapon(); let n = 0, far = 0, last = 0, went = 0; const offs = []; if (w) await tryDo(() => body.equip(w));
    log(`dragon: it sits (phase ${phase(d)}, health ${hp0 === null ? '?' : Math.round(hp0)}), head at ${headOf(d).floored()}, from ${body.pos.floored()}`);
    while (perched(d) && bot.entities[d.id] && Date.now() - t0 < 40000 && bot.health > (inBowl(top) ? 3 : 8)) {
      body.check(); while (body.dodging) await body.wait(60);
      const cell = bowlCell(d, top), off = () => headOf(d).distanceTo(body.pos.offset(0, 1.62, 0));
      if (cell && (!inBowl(top) || Math.hypot(cell.x + 0.5 - body.pos.x, cell.z + 0.5 - body.pos.z) > 1.5) && Date.now() - went > 900) { far++; await tryDo(() => body.goto(new goals.GoalBlock(cell.x, cell.y, cell.z), 3000)); went = Date.now(); }
      if (off() > 6) { await body.wait(100); continue; } offs.push(off().toFixed(1));
      if (Date.now() - last < 640) { await body.wait(640 - (Date.now() - last)); if (!perched(d)) break; }
      if (w && bot.heldItem?.name !== w.name) await tryDo(() => body.equip(w));
      await bot.lookAt(headOf(d), true); last = Date.now(); n++;
      try { bot.attack({ id: d.id + 1, position: headOf(d), height: 1, width: 1 }); } catch (e) { log(`dragon: blow: ${e.message}`); bot.attack(d); }
      await body.wait(60);
    }
    await lookDown(); const hp1 = hpOf(d), drop = hp0 !== null && hp1 !== null ? hp0 - hp1 : 0;
    T.record('skill.dragon.sword', drop > 5 || !bot.entities[d.id], Date.now() - t0, `${n} blows, ${Math.round(drop)} off`);
    log(`dragon: ${n} blows at the head (from ${offs.slice(0, 12).join(' ')} off), ${far} walks, at ${body.pos.floored()}, dragon ${hp0 === null ? '?' : Math.round(hp0)} -> ${hp1 === null ? '?' : Math.round(hp1)}, own health ${Math.round(bot.health)}, phase ${phase(d)}`);
    if (!n) await body.wait(200);
  }

  // Up out of the island: it came in by a tunnel at y 48 and aimed at crystals 30 above through solid end stone (life #756).
  const cover = () => { const f = body.pos.floored(); for (let y = f.y + 45; y > f.y + 1; y--) if (body.at(new Vec3(f.x, y, f.z))?.name === 'end_stone') return y; return null; };
  async function toTop() {
    const y = cover(); if (y === null || !toY || !body.best('pickaxe')) return true;
    const t0 = Date.now(), y0 = Math.round(body.pos.y); log(`dragon: under the island at ${body.pos.floored()}, up to y ${y + 1}`);
    for (let k = 0; k < 4 && cover() !== null && Date.now() - t0 < 150000; k++) await tryDo(() => toY(cover() + 1, () => (cover() === null ? true : null)));
    const ok = cover() === null; T.record('skill.dragon.toTop', ok, Date.now() - t0, `y ${y0}->${Math.round(body.pos.y)}`); log(`dragon: ${ok ? 'on top' : 'still under'} at ${body.pos.floored()}`); return ok;
  }
  /* what earlier lives left: each death leaves the pack in a chest on the spot, bow and arrows too */
  const emptied = new Set();
  /* A grave hands the whole pack back at once and what does not fit falls on the ground: with 6 slots free, 26 arrows did (life #758). */
  const USEFUL = /^(bow|arrow|.*_bed|bread|cooked_.*|golden_.*apple|.*_sword|.*_pickaxe|(diamond|iron|netherite|golden|chainmail)_(helmet|chestplate|leggings|boots)|shield|cobblestone|cobbled_deepslate|dirt|end_stone|ender_pearl|flint|feather|stick|string|.*bucket|player_head)$/;
  async function clearOut() {
    let n = 0; for (const it of bot.inventory.items().filter((i) => !USEFUL.test(i.name))) { body.check(); await tryDo(() => withTimeout(bot.tossStack(it), 1500, 'throwing out')); n++; await body.wait(80); }
    if (n) log(`dragon: ${n} stacks of junk thrown out, ${bot.inventory.emptySlotCount()} slots free`); return n;
  }
  async function lootGraves(r) {
    if (!takeKitFrom) return;
    /* only where it died: its own tidying leaves chests with nine end stone all over the island, and four minutes went on those */
    const d = mem.death, died = (mem.endDeaths ||= [{ x: 31, y: 63, z: 21 }, { x: 97, y: 49, z: 0 }, { x: 33, y: 59, z: 10 }]);
    if (d?.dim === 'the_end' && !died.some((q) => Math.hypot(q.x - d.x, q.z - d.z) < 2)) { died.push({ x: d.x, y: d.y, z: d.z }); mem.endDeaths = died.slice(-14); save(); }
    if (body.find('diamond_sword') && body.armor().some((n) => /chestplate/.test(n)) && body.foodCount() > 8) return; /* it has what it needs: the dragon sat for ten seconds while it looked through old chests */
    for (const p of body.blocks(['chest'], r, 12).filter((q) => !emptied.has(String(q)) && !(mem.endEmpty || []).includes(String(q)) && died.some((k) => Math.hypot(k.x - q.x, k.z - q.z) < 5))) {
      const t0 = Date.now(), a0 = has('arrow'); let ok = false, w = null; emptied.add(String(p));
      try {
        for (const w0 = Date.now(); Math.hypot(p.x, p.z) < 14 && Date.now() - w0 < 60000;) { const d1 = find('ender_dragon')[0]; if (!d1 || ![2, 3, 5, 6, 7].includes(phase(d1))) break; body.check(); await body.wait(300); } /* not under the sitting dragon */
        if (p.distanceTo(body.pos) > 4) await body.goto(new goals.GoalGetToBlock(p.x, p.y, p.z), 25000);
        if (bot.inventory.emptySlotCount() < 24) { await bot.look(bot.entity.yaw + Math.PI, -0.4, true); await clearOut(); }
        w = await withTimeout(bot.openContainer(body.at(p)), 4000, 'opening a grave'); const lay = w.containerItems().map((i) => `${i.count} ${i.name}`).join(', '); log(`dragon: grave at ${p} holds ${lay || 'nothing'}`); if (!/arrow|bow|_bed|sword|chestplate|bread|pickaxe/.test(lay)) { mem.endEmpty = [...(mem.endEmpty || []), String(p)].slice(-60); save(); } await takeKitFrom(w); ok = true;
      } catch (e) { body.check(); log(`dragon: grave at ${p}: ${e.message}`); } finally { try { w?.close(); } catch (_) {} }
      if (ok) await tryDo(() => body.collect(7, 6000, { want: (x) => USEFUL.test(x) && !/cobble|dirt/.test(x), points: [p] }));
      T.record('skill.dragon.grave', ok, Date.now() - t0, `${has('arrow') - a0} arrows`); if (ok) log(`dragon: took the gear from the grave at ${p}: arrows ${a0} -> ${has('arrow')}`);
    }
  }

  /* the exit portal fills the fountain's bowl once the dragon is dead */
  async function leaveEnd() {
    const guard = setInterval(() => { outOfCloud().catch(() => {}); }, 150), t0 = Date.now(), was = body.noReflexFight; body.noReflexFight = true;
    try {
      if (!onIsland()) await leavePlatform(); await toTop();
      if (Math.hypot(body.pos.x, body.pos.z) > 8) await tryDo(() => body.goto(new goals.GoalNearXZ(0, 0, 6), 40000));
      for (let k = 0; k < 6 && body.dim === 'the_end'; k++) { const p = body.blocks(['end_portal'], 24, 1)[0]; if (!p) { await body.wait(2000); continue; } log(`dragon: out through the exit portal at ${p}`); try { await changeDim(p, 20000); } catch (e) { log(`dragon: exit portal: ${e.message}`); } }
    } finally { clearInterval(guard); body.noReflexFight = was; T.record('skill.dragon.leave', body.dim !== 'the_end', Date.now() - t0, `${body.pos.floored()}`); }
    if (body.dim === 'the_end') throw new Error('no exit portal found'); return `back in ${body.dim}`;
  }

  async function dragon() {
    if (body.dim !== 'the_end') await enterEnd();
    const deadline = Date.now() + 1080000; let sawDragon = false, lost = 0, top = 64;
    body.noReflexFight = true; /* leave the endermen alone */
    const guard = setInterval(() => { outOfCloud().catch(() => {}); }, 150); let seen = null, seenAt = 0;
    const watch = setInterval(() => { const d = find('ender_dragon')[0], f = d ? phase(d) : 'away'; if (find('end_crystal').length || (f === seen && Date.now() - seenAt < 20000)) return; if (f !== seen || d) log(`dragon: phase ${seen} -> ${f}${d ? ` at ${d.position.floored()}, health ${hpOf(d) === null ? '?' : Math.round(hpOf(d))}` : ''}; bot at ${body.pos.floored()}`); seen = f; seenAt = Date.now(); }, 250);
    try {
      await lookDown(); await tryDo(() => lootGraves(8));
      if (!onIsland()) await leavePlatform();
      await toTop(); log(`dragon: chests in sight: ${body.blocks(['chest'], 60, 20).join(' ') || 'none'}`); await tryDo(() => lootGraves(40)); top = await fountainTop();
      while (Date.now() < deadline) {
        try {
          body.check(); await body.gate(); await body.wait(50); await lookDown();
          if (body.pos.y < 0) throw new Error('fell into the void');
          const d = find('ender_dragon')[0], crystals = find('end_crystal');
          /* it lands or sits: nothing else counts, and the bowl is the safest place there is. Resting first, it died under the neck (life #761) */
          if (d && !crystals.length && Math.hypot(body.pos.x, body.pos.z) < 40) {
            if (perched(d)) { if (bot.health > 9 || inBowl(top)) { await swordPerch(d, top); continue; } if (Math.hypot(body.pos.x, body.pos.z) < 15) { const k = Math.hypot(body.pos.x, body.pos.z) || 1; await tryDo(() => body.goto(new goals.GoalNearXZ(body.pos.x / k * 22, body.pos.z / k * 22, 3), 5000)); } }
            else if (phase(d) === 3 && bot.health > 12) { const q = inBowl(top) ? null : bowlCell(d, top); if (q) await tryDo(() => body.goto(new goals.GoalBlock(q.x, q.y, q.z), 6000)); if (inBowl(top)) { if (bot.health < 17 && bot.food < 20) await tryDo(() => body.eat()); await body.wait(100); continue; } }
          }
          if (await handleMen()) continue;
          if (await eatIfLow()) continue;
          if (d) { sawDragon = true; lost = 0; } else if ((!crystals.length && Math.hypot(body.pos.x, body.pos.z) < 40 && won()) || (sawDragon && ++lost > 900)) { mem.dragonDead = true; mem.dragonLife = mem.lives; save(); T.record('skill.dragon', true, 0, 'dead'); return 'the ender dragon is dead!'; }
          if (crystals.length) { await breakCrystals(Math.min(deadline, Date.now() + 180000)); continue; }
          if (d && !perched(d) && ![2, 3].includes(phase(d)) && d.position.distanceTo(body.pos) < 12) { /* charge: step off its line, look down */
            await lookDown(); const away = body.pos.offset(body.pos.x - d.position.x, 0, body.pos.z - d.position.z);
            await tryDo(() => body.goto(new goals.GoalNearXZ(away.x, away.z, 3), 4000)); continue;
          }
          if (body.pos.y > 66) { bot.setControlState('sneak', true); await tryDo(() => body.goto(new goals.GoalNearXZ(body.pos.x + 2, body.pos.z, 1), 5000)); bot.setControlState('sneak', false); }
          if (d && perched(d)) {
            await swordPerch(d, top); continue;
          }
          if (d && body.find('bow') && has('arrow') && d.position.distanceTo(body.pos) < 48) { await tryDo(() => shoot(d)); continue; }
          /* wait near the fountain for the perch, never idle without a limit */
          { const far = Math.hypot(body.pos.x, body.pos.z); if (far > 13 || far < 6) { const k = far || 1, x = far ? body.pos.x / k * 9 : 9, z = far ? body.pos.z / k * 9 : 0; await tryDo(() => body.goto(new goals.GoalNearXZ(x, z, 2), 8000)); } } /* near enough to run in, out from under it when it lands */
          await body.wait(400);
        } catch (e) {
          body.check();
          if (/sync|hand shows|disconnected/.test(e.message)) { log(`dragon: ${e.message}; syncing`); await tryDo(() => body.syncWindow()); await body.wait(600); if (body.ended) throw e; continue; }
          throw e;
        }
      }
    } catch (e) { if (body.ended || bot.health <= 0) throw e; log(`dragon: ${e.stack?.split('\n').slice(0, 2).join(' ') || e.message}`); await body.wait(4000); throw e; /* nothing else to do in the End: a pause, then again */
    } finally { clearInterval(guard); clearInterval(watch); body.noReflexFight = false; bot.clearControlStates(); }
    throw new Error('the dragon is still alive');
  }

  /* from the platform or from under the island to its top */
  async function toIsland() { if (!onIsland()) await leavePlatform(); await toTop(); }
  /* beside the exit portal, a few blocks off its rim */
  async function toFountain() { await toIsland(); if (Math.hypot(body.pos.x, body.pos.z) > 10) await tryDo(() => body.goto(new goals.GoalNearXZ(0, 0, 7), 60000)); return Math.hypot(body.pos.x, body.pos.z) < 20; }
  return { enterEnd, leaveEnd, takeBed, toIsland, toFountain, bowPitch, shoot, dragon, outOfCloud, leavePlatform };
};
