/* Post-dragon beacon goal: hunt wither skeleton skulls from behind a 2-block-high gap in the known fortress,
   summon and kill the Wither away from the farm (under the End exit portal bedrock or in a deep narrow tunnel),
   craft and place the beacon on a 3x3 iron base open to the sky, and activate its effect. */
const { goals, Vec3, sleep, withTimeout, FILLER, SIDES } = require('./body');
const T = require('../../agent/telemetry');

const FARM_DEFAULT = { x: -79, y: 72, z: 194 };
const FARM_SAFE_DIST = 160;
const PAYMENT_ITEMS = ['iron_ingot', 'gold_ingot', 'emerald', 'diamond', 'netherite_ingot'];
const SKULL_DROP_RATE = 0.025;
const PROTECTED_BLOCK = /^(chest|trapped_chest|barrel|furnace|blast_furnace|smoker|crafting_table|anvil|.*_bed|spawner|end_portal|end_portal_frame|nether_portal|beacon|bedrock|farmland|wheat|carrots|potatoes|beetroots|water|lava)$/;

module.exports = ({
  body, log, mem, save = () => {},
  obtain = null, craft = null, goTo = null, tunnelTo = null, toY = null,
  usePortal = null, changeDim = null, findFortress = null, enterEnd = null, leaveEnd = null, toIsland = null, shoot = null, tryDo = null,
}) => {
  const bot = body.bot;
  const has = (n) => body.count(n);
  const trace = (s) => log(`  · ${s}`);
  const safeDo = tryDo || (async (f) => { try { return await f(); } catch (e) { body.check(); return null; } });
  const P = () => (body.dim === 'the_nether' ? body.pos.offset(0, 0.2, 0).floored() : body.pos.floored());
  const hpOf = (e) => { const h = Number(e?.metadata?.[9]); return Number.isFinite(h) ? h : null; };
  const invulOf = (e) => { const v = Number(e?.metadata?.[19]); return Number.isFinite(v) ? v : 0; };
  const findEnts = (name, maxD = 64) => Object.values(bot.entities)
    .filter((e) => e && e.name === name && e.isValid !== false && (hpOf(e) === null || hpOf(e) > 0) && e.position.distanceTo(body.pos) <= maxD)
    .sort((a, b) => a.position.distanceTo(body.pos) - b.position.distanceTo(body.pos));
  const fillerCount = () => body.items().filter((i) => FILLER.includes(i.name)).reduce((a, i) => a + i.count, 0);
  const fillerName = () => body.items().filter((i) => FILLER.includes(i.name)).sort((a, b) => (a.name === 'cobblestone' ? 0 : 1) - (b.name === 'cobblestone' ? 0 : 1))[0]?.name || null;
  const lookDown = async () => { if (body.dim === 'the_end' && bot.entity.pitch > -1.1) await safeDo(() => bot.look(bot.entity.yaw, -1.25, true)); };

  /* body.js lists soul_sand and soul_soil in JUNK and skills.js lists them in RUBBISH; protect them while active */
  async function withProtectedPack(fn) {
    const tidy0 = body.tidy, free0 = body.freeSlots;
    body.tidy = async () => {};
    body.freeSlots = async (want = 2) => {
      const f = bot.inventory.emptySlotCount?.() ?? 2;
      if (f >= want) return f;
      for (const i of body.items()) {
        if ((bot.inventory.emptySlotCount?.() ?? 2) >= want) break;
        if (/^(netherrack|gravel|andesite|diorite|granite|tuff|rotten_flesh|bone|coal|wheat_seeds|spider_eye)$/.test(i.name)) {
          await safeDo(() => body.toss(i));
        }
      }
      return bot.inventory.emptySlotCount?.() ?? 0;
    };
    try { return await fn(); } finally { body.tidy = tidy0; body.freeSlots = free0; }
  }

  async function ensureFreeSlot(want = 2) {
    if ((bot.inventory.emptySlotCount?.() ?? 2) >= want) return true;
    if (body.freeSlots) await safeDo(() => body.freeSlots(want));
    if ((bot.inventory.emptySlotCount?.() ?? 2) >= want) return true;
    const drop = body.items().find((i) => /^(netherrack|gravel|andesite|diorite|granite|tuff|rotten_flesh|bone|coal|stone_sword)$/.test(i.name) && !(i.name === 'stone_sword' && body.weapon()?.name === 'stone_sword'));
    if (drop) await safeDo(() => body.toss(drop));
    return (bot.inventory.emptySlotCount?.() ?? 1) >= 1;
  }

  function bowPitch(dist, dy) {
    let best = 0, err = 1e9;
    for (let a = -0.9; a < 1.3; a += 0.01) {
      let x = 0, y = 0, vx = Math.cos(a) * 3, vy = Math.sin(a) * 3;
      for (let t = 0; t < 90 && x < dist; t++) { x += vx; y += vy; vx *= 0.99; vy = vy * 0.99 - 0.05; }
      const e = Math.abs(y - dy) + (x < dist ? 50 : 0);
      if (e < err) { err = e; best = a; }
    }
    return best;
  }

  async function fireBowAt(target) {
    if (shoot) return shoot(target);
    const t0 = Date.now(), a0 = has('arrow'), bow = body.find('bow');
    if (!bow || !a0) return 0;
    await body.equip(bow);
    const aim = async () => {
      const p = target.position ? target.position.offset(0, (target.height || 1.8) * 0.5, 0) : target;
      const d = p.minus(body.pos.offset(0, 1.62, 0));
      await bot.look(Math.atan2(-d.x, -d.z), bowPitch(Math.hypot(d.x, d.z), d.y), true);
    };
    try {
      await aim(); bot.activateItem(); await body.wait(1150); await aim(); bot.deactivateItem(); await body.wait(250);
    } finally {
      try { bot.deactivateItem(); } catch (_) {}
      const w = body.weapon(); if (w) await safeDo(() => body.equip(w));
    }
    const used = Math.max(0, a0 - has('arrow'));
    T.record('skill.beacon.shoot', used > 0, Date.now() - t0, `${used} arrows`);
    return used;
  }

  async function stepThroughPortal(portalPos, ms = 22000) {
    if (changeDim) return changeDim(portalPos, ms);
    const d0 = body.dim, t0 = Date.now();
    while (body.dim === d0 && Date.now() - t0 < ms) {
      body.check();
      await safeDo(() => body.goto(new goals.GoalNear(portalPos.x, portalPos.y, portalPos.z, 0.6), 6000));
      await bot.lookAt(portalPos.offset(0.5, 0.5, 0.5), true);
      bot.setControlState('forward', true); await sleep(450); bot.setControlState('forward', false);
      await body.wait(400);
    }
    if (body.dim === d0) throw new Error(`portal at ${portalPos} did not change dimension`);
    return body.dim;
  }

  async function clearCell(p, ms = 6000) {
    const b = body.at(p);
    if (!b || /^(air|cave_air|void_air)$/.test(b.name)) return true;
    if (/bedrock|end_portal|spawner/.test(b.name)) return false;
    if (p.offset(0.5, 0.5, 0.5).distanceTo(body.pos.offset(0, 1.62, 0)) > 4.2) {
      await safeDo(() => body.near(p, 2.8, 8000));
    }
    if (p.offset(0.5, 0.5, 0.5).distanceTo(body.pos.offset(0, 1.62, 0)) > 4.45) return false;
    const b2 = body.at(p);
    if (!b2 || /^(air|cave_air|void_air)$/.test(b2.name)) return true;
    const tl = body.toolFor ? body.toolFor(b2) : body.best('pickaxe');
    if (tl) await safeDo(() => body.equip(tl));
    await safeDo(() => withTimeout(bot.dig(b2, true), ms, `dig ${b2.name}`));
    return !body.solid(p) && /^(air|cave_air|void_air)$/.test(body.at(p)?.name || 'air');
  }

  /* ---------- JOB 1: WITHER SKELETON SKULLS ---------- */
  /* Build or reuse a 3x3 roof two blocks high (y+2) over cell A on a fortress walkway:
     Every open side around A is a 2-block-high gap (y and y+1 air, y+2 solid 1 block out from A in all 8 directions).
     A 2.4-tall wither skeleton approaching from ANY direction stops against the outer edge of the 3x3 roof (1.5 blocks from A's centre,
     outside its ~0.83 melee reach and well inside our 2.95 sword reach), while the bot strikes its legs without leaving cover. */
  const ROOF_RING = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  const roofCells = (A) => [A.offset(0, 2, 0), ...ROOF_RING.map(([x, z]) => A.offset(x, 2, z))];
  const canopyIntact = (A) => roofCells(A).every((q) => body.solid(q));

  async function buildSkullGap(anchor = null) {
    const t0 = Date.now(), c0 = anchor || P();
    const spawners = body.blocks(['spawner'], 32, 4);
    let best = null;
    for (let dx = -10; dx <= 10; dx++) for (let dz = -10; dz <= 10; dz++) for (let dy = -2; dy <= 2; dy++) {
      const A = c0.offset(dx, dy, dz);
      if (Math.hypot(dx, dz) > 10) continue;
      const fl = body.at(A.offset(0, -1, 0));
      if (!fl || fl.boundingBox !== 'block' || /lava|fire|magma/.test(fl.name)) continue;
      if (body.solid(A) || body.solid(A.offset(0, 1, 0)) || body.lavaNear(A) || body.lavaNear(A.offset(0, 1, 0))) continue;
      if (spawners.some((s) => s.distanceTo(A) < 6)) continue;
      let openSides = 0, walkOut = 0, lava = 0;
      for (const [sx, sz] of SIDES) {
        const g1 = A.offset(sx, 0, sz), g2 = A.offset(sx * 2, 0, sz * 2);
        if (body.lavaNear(g1)) lava++;
        if (body.solid(g1.offset(0, -1, 0)) && !body.solid(g1) && !body.solid(g1.offset(0, 1, 0))) openSides++;
        if (body.solid(g2.offset(0, -1, 0)) && !body.solid(g2) && !body.solid(g2.offset(0, 1, 0)) && !body.solid(g2.offset(0, 2, 0))) walkOut++;
      }
      if (openSides < 1 || walkOut < 1 || lava > 0) continue;
      const roof = roofCells(A);
      const need = roof.filter((q) => !body.solid(q)).length;
      const brickBonus = /nether_brick/.test(fl.name) ? 10 : 0;
      const score = brickBonus + walkOut * 5 + openSides * 3 - need * 1.5 - A.distanceTo(body.pos) * 1.2;
      if (!best || score > best.score) best = { A, roof, need, score };
    }
    if (!best) { T.record('skill.skulls.gap', false, Date.now() - t0, 'no candidate'); return null; }
    const { A, roof, need } = best;
    if (need > 0 && fillerCount() < need + 2) {
      T.record('skill.skulls.gap', false, Date.now() - t0, `low filler ${fillerCount()}/${need}`);
      return null;
    }
    if (body.pos.distanceTo(A.offset(0.5, 0, 0.5)) > 0.9) {
      await safeDo(() => body.goto(new goals.GoalBlock(A.x, A.y, A.z), 12000));
    }
    if (body.pos.distanceTo(A.offset(0.5, 0, 0.5)) > 1.5) {
      T.record('skill.skulls.gap', false, Date.now() - t0, 'could not reach cell');
      return null;
    }
    await body.centre();
    /* if no block at y+2 exists yet to attach the 3x3 roof to, place one temporary post at A+(1,0,0)..(1,1,0) and remove it after */
    let tempPost = [];
    if (!roof.some((q) => body.solid(q) || SIDES.some(([sx, sz]) => body.solid(q.offset(sx, 0, sz))) || body.solid(q.offset(0, 1, 0)))) {
      const side = SIDES.find(([sx, sz]) => body.solid(A.offset(sx, -1, sz))) || [1, 0];
      const p0 = A.offset(side[0], 0, side[1]), p1 = A.offset(side[0], 1, side[1]);
      for (const p of [p0, p1]) {
        if (!body.solid(p)) { await safeDo(() => body.rawPlace(p)); if (body.solid(p)) tempPost.push(p); }
      }
    }
    for (let pass = 0; pass < 3 && !canopyIntact(A); pass++) {
      await body.centre();
      for (const q of roof) {
        if (!body.solid(q)) await safeDo(() => body.rawPlace(q));
      }
    }
    for (const p of tempPost.reverse()) {
      if (body.solid(p) && FILLER.includes(body.at(p)?.name)) await clearCell(p, 2500);
    }
    await body.centre();
    const ok = canopyIntact(A);
    T.record('skill.skulls.gap', ok, Date.now() - t0, `${A} (${roof.filter((q) => body.solid(q)).length}/9 roof)`);
    if (ok) trace(`skulls: 3x3 2-high canopy ready at ${A}`);
    return ok ? { pos: A, roof } : null;
  }

  async function sealAndHealGap(st) {
    const t0 = Date.now(), h0 = bot.health, A = st.pos;
    if (body.pos.distanceTo(A.offset(0.5, 0, 0.5)) > 0.9) await safeDo(() => body.goto(new goals.GoalBlock(A.x, A.y, A.z), 5000));
    await body.centre();
    const walls = SIDES.flatMap(([x, z]) => [A.offset(x, 0, z), A.offset(x, 1, z)]);
    const put = [];
    for (const q of walls) {
      if (!body.solid(q)) { await safeDo(() => body.rawPlace(q)); if (body.solid(q)) put.push(q); }
    }
    while (Date.now() - t0 < 25000 && bot.health > 0 && bot.health < 18.5) {
      body.check();
      if (body.foodCount() > 0 && bot.food < 20) await safeDo(() => body.eat());
      else if (bot.food < 18 && !body.foodCount()) break;
      await body.wait(400);
    }
    for (const q of put) if (body.solid(q) && FILLER.includes(body.at(q)?.name)) await clearCell(q, 3000);
    await body.centre();
    T.record('skill.skulls.heal', bot.health > h0, Date.now() - t0, `hp ${Math.round(h0)}->${Math.round(bot.health)}`);
  }

  async function lureToGap(st, target) {
    const t0 = Date.now(), d0 = target.position.distanceTo(body.pos);
    if (d0 <= 11 && body.sees(target)) {
      await bot.lookAt(target.position.offset(0, 1.2, 0), true);
      await body.wait(550);
      return true;
    }
    if (has('bow') && has('arrow') > 0 && d0 < 32 && body.sees(target)) {
      const used = await safeDo(() => fireBowAt(target));
      if (used) {
        T.record('skill.skulls.lure', true, Date.now() - t0, `bow ${Math.round(d0)}m`);
        return true;
      }
    }
    /* never leave the 2-high canopy if another wither skeleton is already within 8 blocks or health < 16 */
    if (findEnts('wither_skeleton', 8).length > 0 || bot.health < 16) return false;
    await safeDo(() => body.goto(new goals.GoalNear(target.position.x, target.position.y, target.position.z, 8.5), 7000));
    if (bot.entities[target.id] && target.position.distanceTo(body.pos) <= 15) {
      await bot.lookAt(target.position.offset(0, 1.4, 0), true);
      await body.wait(550);
    }
    for (let k = 0; k < 4 && body.pos.distanceTo(st.pos.offset(0.5, 0, 0.5)) > 0.9 && bot.health > 0; k++) {
      await safeDo(() => body.goto(new goals.GoalBlock(st.pos.x, st.pos.y, st.pos.z), 7000));
    }
    await body.centre();
    const backIn = body.pos.distanceTo(st.pos.offset(0.5, 0, 0.5)) <= 1.2;
    T.record('skill.skulls.lure', backIn, Date.now() - t0, `foot ${Math.round(d0)}m`);
    return backIn;
  }

  async function patrolFortress(origin, visited) {
    const t0 = Date.now();
    const bricks = body.blocks(['nether_bricks'], 48, 400).filter((p) => {
      const d = Math.hypot(p.x - body.pos.x, p.z - body.pos.z);
      if (d < 14 || d > 44 || Math.abs(p.y - body.pos.y) > 8) return false;
      if (body.solid(p.offset(0, 1, 0)) || body.solid(p.offset(0, 2, 0)) || body.solid(p.offset(0, 3, 0))) return false;
      if (body.lavaNear(p.offset(0, 1, 0))) return false;
      const key = `${p.x >> 3},${p.z >> 3}`;
      return (visited.get(key) || 0) < Date.now();
    });
    if (!bricks.length) {
      if (origin && body.pos.distanceTo(origin) > 16) await safeDo(() => body.goto(new goals.GoalNear(origin.x, origin.y, origin.z, 4), 15000));
      T.record('skill.skulls.patrol', false, Date.now() - t0, 'no fresh bricks');
      return false;
    }
    bricks.sort((a, b) => Math.abs(a.distanceTo(body.pos) - 26) - Math.abs(b.distanceTo(body.pos) - 26));
    const pick = bricks[0].offset(0, 1, 0);
    visited.set(`${pick.x >> 3},${pick.z >> 3}`, Date.now() + 45000);
    await safeDo(() => body.goto(new goals.GoalNear(pick.x, pick.y, pick.z, 2), 16000));
    const ok = findEnts('wither_skeleton', 32).length > 0 || body.pos.distanceTo(pick) < 5;
    T.record('skill.skulls.patrol', ok, Date.now() - t0, `to ${pick}`);
    return ok;
  }

  async function witherSkulls(n = 3, opts = {}) {
    return withProtectedPack(async () => {
      const t0 = Date.now(), maxMs = opts.maxMs || 1200000, deadline = t0 + maxMs;
      const skulls0 = has('wither_skeleton_skull');
      let kills = 0, swings = 0, lastSwing = 0, station = null, idleSince = Date.now();
      const struck = new Map(), visited = new Map();
      const onDead = (e) => { if (e && (e.name === 'wither_skeleton' || struck.has(e.id))) { struck.delete(e.id); kills++; T.record('skill.skulls.kill', true, 0, `${kills}`); } };
      bot.on('entityDead', onDead);
      await body.wearBest();
      if (body.dim === 'the_end' && leaveEnd) await leaveEnd();
      if (body.dim === 'overworld') {
        if (!usePortal) throw new Error('in overworld without usePortal to reach the fortress');
        await usePortal();
      }
      let fort = mem.places?.fortress || mem.places?.blaze_spawner;
      if (!fort && findFortress) { await findFortress(); fort = mem.places?.fortress || mem.places?.blaze_spawner; }
      if (fort && body.dim === 'the_nether' && Math.hypot(fort.x - body.pos.x, fort.z - body.pos.z) > 24) {
        if (toY && Math.abs(P().y - fort.y) > 4 && body.best('pickaxe')) await safeDo(() => toY(fort.y));
        if (tunnelTo && body.best('pickaxe')) await safeDo(() => tunnelTo(fort.x, fort.z, 10));
        else await safeDo(() => body.near(new Vec3(fort.x, fort.y, fort.z), 8, 45000));
      }
      const origin = P();
      const hadReflex = body.noReflexFight;
      body.noReflexFight = true;
      let shieldUp = false;
      const setShield = (on) => {
        const hasSh = bot.inventory.slots[45]?.name === 'shield';
        if (!hasSh || on === shieldUp) return;
        shieldUp = on;
        try { if (on) bot.activateItem(true); else bot.deactivateItem(); } catch (_) {}
      };
      try {
        if (!bot.inventory.slots[45] && body.find('shield')) await safeDo(() => body.equip(body.find('shield'), 'off-hand'));
        station = await buildSkullGap(origin);
        while (has('wither_skeleton_skull') < n && Date.now() < deadline) {
          body.check();
          if (bot.health <= 0) throw new Error('died hunting wither skeletons');
          /* track kills for entities removed without entityDead packet */
          for (const [id, at] of struck) {
            const e = bot.entities[id];
            if (!e || e.isValid === false || (hpOf(e) !== null && hpOf(e) <= 0)) {
              struck.delete(id); kills++; T.record('skill.skulls.kill', true, 0, `${kills}`);
            } else if (Date.now() - at > 45000) struck.delete(id);
          }
          if (body.foodCount() > 0 && (bot.food < 18 || (bot.health < 17 && bot.food < 20)) && findEnts('wither_skeleton', 4).length === 0) {
            setShield(false); await safeDo(() => body.eat());
          }
          if (!station || !canopyIntact(station.pos)) {
            setShield(false);
            station = await buildSkullGap(station?.pos || P());
          }
          if (station && bot.health < 14 && (body.foodCount() > 0 || bot.food >= 18)) {
            setShield(false);
            await sealAndHealGap(station);
            continue;
          }
          /* collect any skull lying on the floor when no wither skeleton is pressing right on us */
          const skullDrop = Object.values(bot.entities).find((e) => e.name === 'item' && e.position.distanceTo(body.pos) < 16 && (body.dropName?.(e) || e.getDroppedItem?.()?.name) === 'wither_skeleton_skull');
          if (skullDrop && (findEnts('wither_skeleton', 4.5).length === 0 && bot.health >= 14)) {
            setShield(false);
            await ensureFreeSlot(2);
            await safeDo(() => body.collect(16, 4500, { want: 'wither_skeleton_skull' }));
            if (station && body.pos.distanceTo(station.pos.offset(0.5, 0, 0.5)) > 0.8) {
              await safeDo(() => body.goto(new goals.GoalBlock(station.pos.x, station.pos.y, station.pos.z), 7000));
              await body.centre();
            }
            if (has('wither_skeleton_skull') >= n) break;
          }
          const wsAll = findEnts('wither_skeleton', 36);
          const others = body.hostiles(5, 3).filter((e) => e.name !== 'wither_skeleton' && e.name !== 'zombified_piglin' && body.mobReachInfo(e).eyeSurfD <= 2.95);
          const inReachWs = wsAll.filter((e) => body.mobReachInfo(e).eyeSurfD <= 2.95);
          const target = inReachWs[0] || others[0];
          if (target) {
            idleSince = Date.now();
            if (station && body.pos.distanceTo(station.pos.offset(0.5, 0, 0.5)) > 0.45) {
              setShield(false);
              await safeDo(() => body.goto(new goals.GoalBlock(station.pos.x, station.pos.y, station.pos.z), 4000));
              await body.centre();
            }
            const w = body.weapon();
            if (w && bot.heldItem?.name !== w.name) { setShield(false); await safeDo(() => body.equip(w)); }
            /* strike at the legs (0.75 up) under the 2-block-high canopy */
            const aimY = target.name === 'wither_skeleton' ? 0.75 : Math.min(1.1, (target.height || 1.6) * 0.6);
            await bot.lookAt(target.position.offset(0, aimY, 0), true);
            /* avoid accidentally striking a neutral zombified_piglin standing directly in front of the skeleton */
            const piglinBlocking = Object.values(bot.entities).some((e) => e && e.name === 'zombified_piglin' && !((body.angry?.get(e.id) || 0) > Date.now()) && e.position.distanceTo(body.pos) < target.position.distanceTo(body.pos) && e.position.distanceTo(target.position) < 1.2);
            if (!piglinBlocking && Date.now() - lastSwing >= 640 && body.mobReachInfo(target).eyeSurfD <= 2.95) {
              setShield(false);
              bot.attack(target);
              lastSwing = Date.now(); swings++;
              if (target.name === 'wither_skeleton') struck.set(target.id, lastSwing);
              await sleep(60);
              if (others.length || body.hostiles(14).some((e) => /^(skeleton|blaze)$/.test(e.name))) setShield(true);
            } else {
              if (body.hostiles(16).some((e) => /^(skeleton|blaze)$/.test(e.name))) setShield(true);
              await body.wait(70);
            }
            continue;
          }
          /* wither skeleton visible outside reach: stay centred under the 3x3 2-high canopy if approaching, or lure safely */
          if (wsAll.length > 0) {
            idleSince = Date.now();
            const nearest = wsAll[0], d = nearest.position.distanceTo(body.pos);
            if (!station) station = await buildSkullGap(P());
            if (station) {
              if (body.pos.distanceTo(station.pos.offset(0.5, 0, 0.5)) > 0.45) {
                setShield(false);
                await safeDo(() => body.goto(new goals.GoalBlock(station.pos.x, station.pos.y, station.pos.z), 6000));
                await body.centre();
              }
              const prevD = station.lureDist?.get(nearest.id);
              if (prevD !== undefined && d >= prevD - 1.0 && d > 12 && findEnts('wither_skeleton', 10).length === 0 && bot.health >= 17) {
                /* skeleton is stuck on a distant walkway; step halfway toward it (staying >= 9 blocks clear) and build a 3x3 2-high canopy there */
                setShield(false);
                await safeDo(() => body.goto(new goals.GoalNear(nearest.position.x, nearest.position.y, nearest.position.z, 10), 7000));
                const nextGap = await buildSkullGap(P());
                if (nextGap) { station = nextGap; continue; }
              }
              (station.lureDist ||= new Map()).set(nearest.id, d);
              if (d <= 9.5 && body.sees(nearest)) {
                await bot.lookAt(nearest.position.offset(0, 0.8, 0), true);
                setShield(body.hostiles(18).some((e) => /^(skeleton|blaze)$/.test(e.name)));
                await body.wait(300);
              } else {
                setShield(false);
                await lureToGap(station, nearest);
              }
              continue;
            }
            /* fallback if no alcove could be built on narrow bridge: fight directly with shield */
            setShield(false);
            const wId = nearest.id;
            struck.set(wId, Date.now());
            await body.fight(nearest, { ms: 12000, flee: 9, leash: 14, commit: true });
            await ensureFreeSlot(2);
            await safeDo(() => body.collect(10, 3000, { want: 'wither_skeleton_skull' }));
            continue;
          }
          setShield(false);
          /* sweep nearby drops right after a wave finishes */
          if (Date.now() - lastSwing < 2500) {
            await ensureFreeSlot(2);
            await safeDo(() => body.collect(8, 2500, { want: 'wither_skeleton_skull' }));
            if (station && body.pos.distanceTo(station.pos.offset(0.5, 0, 0.5)) > 1.1) {
              await safeDo(() => body.goto(new goals.GoalBlock(station.pos.x, station.pos.y, station.pos.z), 6000));
              await body.centre();
            }
            await body.wait(250);
            continue;
          }
          /* never stand idle: after 6 s with no wither skeleton in 36 blocks, patrol to another fortress corridor */
          if (Date.now() - idleSince > 6000) {
            const moved = await patrolFortress(origin, visited);
            if (moved && (!station || body.pos.distanceTo(station.pos) > 14)) station = await buildSkullGap(P());
            idleSince = Date.now();
          } else {
            await body.wait(350);
          }
        }
      } finally {
        setShield(false);
        bot.removeListener('entityDead', onDead);
        body.noReflexFight = hadReflex;
        bot.clearControlStates();
      }
      const ms = Date.now() - t0, gained = has('wither_skeleton_skull') - skulls0;
      const killsPerMin = ms > 0 ? (kills / (ms / 60000)) : 0;
      const expectedKillsFor3 = 3 / SKULL_DROP_RATE; /* 120 kills at 2.5% per wither skeleton */
      const estHoursFor3 = killsPerMin > 0 ? (expectedKillsFor3 / (killsPerMin * 60)) : null;
      witherSkulls.last = { kills, swings, gained, total: has('wither_skeleton_skull'), ms, killsPerMin, expectedKillsFor3, estHoursFor3 };
      const ok = has('wither_skeleton_skull') >= n;
      T.record('skill.witherSkulls', ok, ms, `${kills} kills, ${has('wither_skeleton_skull')}/${n} skulls, ${killsPerMin.toFixed(2)}/min`);
      if (!ok) throw new Error(`have ${has('wither_skeleton_skull')} of ${n} wither skeleton skulls after ${kills} kills (${Math.round(ms / 1000)}s)`);
      return `${has('wither_skeleton_skull')} skulls (${kills} kills in ${Math.round(ms / 1000)}s, ${killsPerMin.toFixed(2)} kills/min; 3 skulls @ 2.5% = ${expectedKillsFor3} kills ~ ${estHoursFor3 ? estHoursFor3.toFixed(2) : '?'} h)`;
    });
  }

  /* ---------- JOB 2: SUMMON AND KILL THE WITHER ---------- */
  function farmCoords() {
    return mem.places?.farm || mem.places?.base || FARM_DEFAULT;
  }

  function soulMaterial() {
    if (has('soul_sand') >= 4) return 'soul_sand';
    if (has('soul_soil') >= 4) return 'soul_soil';
    if (has('soul_sand') + has('soul_soil') >= 4) return has('soul_sand') >= has('soul_soil') ? 'soul_sand' : 'soul_soil';
    return null;
  }

  async function placeSoulAt(p) {
    const item = body.find('soul_sand') || body.find('soul_soil');
    if (!item) throw new Error('need 4 soul_sand (or soul_soil) to summon the Wither');
    await body.placeAt(p, item.name);
  }

  /* Place a skull at `target`, preferring `prefRef` face so the 3rd skull completes the T cleanly without blocking on instant block vanish */
  async function placeSkullAt(target, prefRef = null, isThird = false) {
    if (/wither_skeleton.*skull/.test(body.at(target)?.name || '')) return true;
    const skItem = body.find('wither_skeleton_skull');
    if (!skItem) throw new Error('missing wither_skeleton_skull');
    if (!/^(air|cave_air|void_air)$/.test(body.at(target)?.name || 'air')) await clearCell(target, 3000);
    if (target.offset(0.5, 0.5, 0.5).distanceTo(body.pos.offset(0, 1.62, 0)) > 4.3) {
      await safeDo(() => body.near(target, 3, 10000));
    }
    const overlaps = () => Math.abs(body.pos.x - (target.x + 0.5)) < 0.85 && Math.abs(body.pos.z - (target.z + 0.5)) < 0.85 && target.y >= Math.floor(body.pos.y) - 1 && target.y <= Math.floor(body.pos.y) + 2;
    if (overlaps()) await safeDo(() => body.goto(new goals.GoalInvert(new goals.GoalNear(target.x, target.y, target.z, 1.8)), 5000));
    const dirs = [];
    if (prefRef) {
      const d = prefRef.minus(target);
      dirs.push([d.x, d.y, d.z]);
    }
    for (const d of [[0, -1, 0], [-1, 0, 0], [1, 0, 0], [0, 0, -1], [0, 0, 1]]) {
      if (!dirs.some(([x, y, z]) => x === d[0] && y === d[1] && z === d[2])) dirs.push(d);
    }
    for (const [rx, ry, rz] of dirs) {
      const ref = body.at(target.offset(rx, ry, rz));
      if (ref?.boundingBox !== 'block') continue;
      await body.equip(skItem);
      bot.setControlState('sneak', true);
      await sleep(80);
      try {
        await withTimeout(bot.placeBlock(ref, new Vec3(-rx, -ry, -rz)), isThird ? 900 : 3500, 'skull');
      } catch (_) {}
      bot.setControlState('sneak', false);
      await sleep(120);
      if (findEnts('wither', 32).length > 0 || /wither_skeleton.*skull/.test(body.at(target)?.name || '')) return true;
    }
    return findEnts('wither', 32).length > 0 || /wither_skeleton.*skull/.test(body.at(target)?.name || '');
  }

  /* Find the 5x5 bedrock floor layer under the End exit portal fountain at (0, *, 0) */
  function findExitBedrockFloor() {
    for (let y = 48; y <= 82; y++) {
      let allBed = true;
      for (let x = -1; x <= 1 && allBed; x++) for (let z = -1; z <= 1 && allBed; z++) {
        if (body.at(new Vec3(x, y, z))?.name !== 'bedrock') allBed = false;
      }
      if (allBed && body.at(new Vec3(0, y - 1, 0))?.name !== 'bedrock' && body.at(new Vec3(0, y + 1, 0))?.name === 'bedrock') return y;
    }
    return null;
  }

  /* Method A: Under the bedrock floor of the End exit portal.
     Horizontal T at y = yBed - 2 on a solid pad at y = yBed - 3, tail at (0, yBed - 2, 0), crossbar at (1, yBed - 2, -1..1),
     skulls at (2, yBed - 2, -1..1). Java WitherSkullBlock spawns the Wither at tail + (0.5, 0.55, 0.5) = (0.5, yBed - 1.45, 0.5),
     burying all three heads inside the 5x5 bedrock ceiling + central bedrock pillar while its lower hitbox hangs exposed below. */
  async function fightWitherEnd() {
    const t0 = Date.now();
    if (body.dim !== 'the_end') {
      if (!enterEnd) throw new Error('not in the_end and enterEnd unavailable');
      await enterEnd();
    }
    if (toIsland) await toIsland(); /* the portal lets out on a platform off the island */
    await body.wearBest();
    await lookDown();
    /* walk near the fountain rim on the +x side without stepping into the end_portal bowl */
    if (Math.hypot(body.pos.x - 6, body.pos.z) > 8) {
      await safeDo(() => body.goto(new goals.GoalNearXZ(7, 0, 2), 45000));
    }
    let yBed = findExitBedrockFloor();
    if (yBed === null) {
      await safeDo(() => body.goto(new goals.GoalNearXZ(5, 0, 2), 20000));
      yBed = findExitBedrockFloor();
    }
    if (yBed === null) throw new Error('could not locate End exit portal bedrock floor');
    const yFloor = yBed - 4, yPad = yBed - 3, yT = yBed - 2;
    trace(`wither(end): exit portal bedrock floor at y=${yBed}; building trap at y=${yT} on pad y=${yPad}`);

    /* dig clean stairs from x=8 down to yPad at x=5, then excavate only the 5x3x3 pocket x=0..4, z=-1..1 under bedrock */
    const pick = body.best('pickaxe');
    if (!pick) throw new Error('need a pickaxe to excavate under the End exit portal');
    const surfY = (body.topY(8, 0) ?? yBed) + 1;
    let wither = findEnts('wither', 64)[0] || null; /* one of an earlier try: straight to the fight */
    if (!wither) {
    for (let x = 8; x >= 5; x--) {
      const stepY = Math.max(yPad, surfY - (8 - x));
      await safeDo(() => body.goto(new goals.GoalNear(x + 1, Math.min(surfY, stepY + 1), 0, 1.6), 8000));
      for (const z of [-1, 0, 1]) {
        for (let y = Math.max(surfY + 2, stepY + 2); y >= stepY; y--) {
          if (y >= yBed && x <= 3) continue;
          await clearCell(new Vec3(x, y, z), 5000);
        }
      }
      if (!body.solid(new Vec3(x, stepY - 1, 0))) { const fn = fillerName(); if (fn) await safeDo(() => body.placeAt(new Vec3(x, stepY - 1, 0), fn)); }
      await safeDo(() => body.goto(new goals.GoalNear(x, stepY, 0, 1.4), 8000));
    }
    /* excavate x=4..0, z=-1..1 from yBed-1 down to yPad, ensuring solid floor at yFloor */
    for (let x = 4; x >= 0; x--) {
      await safeDo(() => body.goto(new goals.GoalNear(x + 1, yPad, 0, 1.5), 7000));
      for (const z of [-1, 0, 1]) {
        for (let y = yBed - 1; y >= yPad; y--) await clearCell(new Vec3(x, y, z), 5000);
        if (!body.solid(new Vec3(x, yFloor, z))) {
          const fn = fillerName();
          if (fn) await safeDo(() => body.placeAt(new Vec3(x, yFloor, z), fn));
        }
      }
    }
    /* lay the 3x3 support pad at y=yPad under x=0..2, z=-1..1 (spare obsidian > 3 if carried, else end_stone/cobblestone) */
    const padBlockName = () => (has('obsidian') > 3 ? 'obsidian' : (has('end_stone') ? 'end_stone' : fillerName()));
    for (let x = 0; x <= 2; x++) for (let z = -1; z <= 1; z++) {
      const p = new Vec3(x, yPad, z);
      if (!body.solid(p)) {
        const nm = padBlockName();
        if (!nm) throw new Error('no blocks for Wither support pad');
        await body.placeAt(p, nm);
      }
    }
    /* make sure every cell in the 3x3x2 space above the pad (x=0..2, z=-1..1, y=yT..yBed-1) is pure air */
    for (let x = 0; x <= 2; x++) for (let z = -1; z <= 1; z++) for (const y of [yT, yBed - 1]) {
      await clearCell(new Vec3(x, y, z), 4000);
    }
    /* place 4 soul sand: tail at (0, yT, 0), crossbar at (1, yT, -1..1) */
    await safeDo(() => body.goto(new goals.GoalNear(3, yPad, 0, 1.4), 8000));
    await placeSoulAt(new Vec3(0, yT, 0));
    for (const z of [-1, 0, 1]) await placeSoulAt(new Vec3(1, yT, z));
    for (const z of [-1, 1]) await clearCell(new Vec3(0, yT, z), 3000);

    /* stand at x=4, y=yPad, z=0 and place the 3 skulls on (2, yT, -1), (2, yT, 1), then (2, yT, 0) */
    await safeDo(() => body.goto(new goals.GoalNear(3.6, yPad, 0, 1.2), 8000));
    await placeSkullAt(new Vec3(2, yT, -1), new Vec3(2, yPad, -1), false);
    await placeSkullAt(new Vec3(2, yT, 1), new Vec3(2, yPad, 1), false);
    await placeSkullAt(new Vec3(2, yT, 0), new Vec3(2, yPad, 0), true);

    for (let i = 0; i < 15 && !wither; i++) { wither = findEnts('wither', 32)[0]; if (!wither) await sleep(150); }
    if (!wither) throw new Error('Wither did not spawn under the End exit portal');
    trace(`wither(end): spawned at ${wither.position.x.toFixed(2)},${wither.position.y.toFixed(2)},${wither.position.z.toFixed(2)}; retreating up stairs for 11s birth blast`);

    /* walk up our stairs to (14, surfY, 0) so the radius-7 birth explosion hits nothing near us */
    await safeDo(() => body.goto(new goals.GoalNear(14, surfY, 0, 2), 9000));
    const wait0 = Date.now();
    while (Date.now() - wait0 < 12500) {
      body.check(); await lookDown();
      wither = findEnts('wither', 48)[0];
      if (wither && invulOf(wither) === 0 && Date.now() - wait0 > 2500) break;
      if (body.foodCount() > 0 && bot.food < 20) await safeDo(() => body.eat());
      await body.wait(250);
    }

    }
    /* walk back down our stairs to x=5 at yPad, bridge floor at yFloor up to x=2 over the birth crater, and strike the trapped Wither */
    for (let x = 7; x >= 5; x--) {
      const stepY = Math.max(yPad, surfY - (8 - x));
      await clearCell(new Vec3(x, stepY, 0), 3000);
      await clearCell(new Vec3(x, stepY + 1, 0), 3000);
      if (!body.solid(new Vec3(x, stepY - 1, 0))) {
        const fn = fillerName();
        if (fn) await safeDo(() => body.placeAt(new Vec3(x, stepY - 1, 0), fn));
      }
      await safeDo(() => body.goto(new goals.GoalBlock(x, stepY, 0), 6000));
    }
    for (const x of [4, 3, 2]) {
      await clearCell(new Vec3(x, yPad, 0), 3000);
      await clearCell(new Vec3(x, yPad + 1, 0), 3000);
      if (!body.solid(new Vec3(x, yFloor, 0))) {
        const fn = fillerName();
        if (fn) await safeDo(() => body.placeAt(new Vec3(x, yFloor, 0), fn));
      }
      if (x >= 3) await safeDo(() => body.goto(new goals.GoalBlock(x, yPad, 0), 5000));
    }
    const fight0 = Date.now();
    let swings = 0, lastSwing = 0;
    while (Date.now() - fight0 < 150000) {
      body.check();
      if (bot.health <= 0) throw new Error('died fighting Wither under End portal');
      wither = findEnts('wither', 64)[0];
      if (!wither) break;
      if (bot.health < 13 && body.foodCount() > 0) {
        await safeDo(() => body.goto(new goals.GoalNear(12, surfY, 0, 2), 5000));
        await safeDo(() => body.eat());
        continue;
      }
      const trapped = Math.hypot(wither.position.x - 0.5, wither.position.z - 0.5) < 2.2 && wither.position.y < yBed + 0.5;
      const reach = body.mobReachInfo(wither).eyeSurfD;
      if (reach > 2.92) {
        if (trapped) {
          /* stay strictly under the bedrock ceiling at yPad: never climb onto the fountain rim above yBed */
          for (const x of [4, 3, 2]) {
            if (!body.solid(new Vec3(x, yFloor, 0))) {
              const fn = fillerName();
              if (fn) await safeDo(() => body.placeAt(new Vec3(x, yFloor, 0), fn));
            }
          }
          const wantX = body.pos.x > 3.1 ? 3 : 2;
          await safeDo(() => body.goto(new goals.GoalBlock(wantX, yPad, 0), 4000));
          if (body.mobReachInfo(wither).eyeSurfD > 2.92) {
            await bot.lookAt(new Vec3(wither.position.x, yPad + 1.0, wither.position.z), true);
            bot.setControlState('forward', true); await sleep(220); bot.setControlState('forward', false);
          }
        } else {
          const d = Math.hypot(wither.position.x - body.pos.x, wither.position.z - body.pos.z) || 1;
          const tx = wither.position.x + ((body.pos.x - wither.position.x) / d) * 2.2;
          const tz = wither.position.z + ((body.pos.z - wither.position.z) / d) * 2.2;
          await safeDo(() => body.goto(new goals.GoalNearXZ(tx, tz, 1.2), 3500));
        }
      }
      /* only use bow if the Wither somehow escaped above yBed out of sword reach while > 50% HP */
      if (!trapped && body.mobReachInfo(wither).eyeSurfD > 3.2 && (hpOf(wither) ?? 300) > 150 && has('bow') && has('arrow') > 0) {
        await safeDo(() => fireBowAt(wither));
        continue;
      }
      const w = body.weapon();
      if (w && bot.heldItem?.name !== w.name) await safeDo(() => body.equip(w));
      if (Date.now() - lastSwing >= 640 && body.mobReachInfo(wither).eyeSurfD <= 2.98) {
        const aimPos = new Vec3(wither.position.x, Math.max(body.pos.y + 0.3, Math.min(body.pos.y + 1.9, wither.position.y + 0.6)), wither.position.z);
        await bot.lookAt(aimPos, true);
        bot.attack(wither);
        lastSwing = Date.now(); swings++;
        await sleep(60);
        await lookDown();
      } else {
        await lookDown();
        await body.wait(70);
      }
    }
    await ensureFreeSlot(2);
    for (let k = 0; k < 5 && !has('nether_star'); k++) {
      await safeDo(() => body.collect(18, 4500, { want: 'nether_star' }));
      if (!has('nether_star')) {
        const starEnt = Object.values(bot.entities).find((e) => e.name === 'item' && e.position.distanceTo(body.pos) < 16);
        if (starEnt) await safeDo(() => body.goto(new goals.GoalNear(starEnt.position.x, starEnt.position.y, starEnt.position.z, 1), 4000));
        await body.wait(300);
      }
    }
    const ok = has('nether_star') > 0 && findEnts('wither', 64).length === 0;
    T.record('skill.wither.end', ok, Date.now() - t0, `${swings} swings, star=${has('nether_star')}`);
    if (!ok) throw new Error(`End Wither fight ended without nether_star (wither alive=${findEnts('wither', 64).length})`);
    return `killed Wither under End exit portal bedrock in ${Math.round((Date.now() - t0) / 1000)}s (${swings} swings)`;
  }

  /* Method B: Long narrow 1x2 tunnel deep underground (y ~ -54 in deepslate), far (>= 160 blocks) from the farm.
     Phase 1 (> 50% HP): bow down the 1x2 corridor while backing away from skull blasts.
     Phase 2 (<= 50% HP, Wither Armor): hold inside the 1x2 tunnel lip so the ceiling shields against the high heads,
     strike the Wither's lower body with diamond_sword, raise shield on cooldown, retreat along corridor & duck into side pockets to eat bread. */
  async function fightWitherTunnel(opts = {}) {
    const t0 = Date.now();
    if (body.dim === 'the_end' && leaveEnd) await leaveEnd();
    if (body.dim === 'the_nether' && usePortal) await usePortal();
    if (body.dim !== 'overworld') throw new Error(`tunnel Wither fight expects overworld, in ${body.dim}`);
    await body.wearBest();

    const farm = farmCoords();
    if (Math.hypot(body.pos.x - farm.x, body.pos.z - farm.z) < FARM_SAFE_DIST) {
      const ang = Math.atan2(body.pos.z - farm.z, body.pos.x - farm.x);
      const tx = Math.round(farm.x + Math.cos(ang) * (FARM_SAFE_DIST + 40));
      const tz = Math.round(farm.z + Math.sin(ang) * (FARM_SAFE_DIST + 40));
      trace(`wither(tunnel): too close to farm (${Math.round(Math.hypot(body.pos.x - farm.x, body.pos.z - farm.z))}m); moving to ${tx},${tz}`);
      if (goTo) await safeDo(() => goTo(tx, body.pos.y, tz));
      else if (tunnelTo) await safeDo(() => tunnelTo(tx, tz, 4));
      else await safeDo(() => body.goto(new goals.GoalNearXZ(tx, tz, 6), 90000));
      if (Math.hypot(body.pos.x - farm.x, body.pos.z - farm.z) < FARM_SAFE_DIST - 10) {
        throw new Error(`still within ${FARM_SAFE_DIST} blocks of farm; refusing to spawn Wither near farm`);
      }
    }

    const wantY = opts.y ?? -54;
    if (P().y > wantY + 3) {
      if (!toY) throw new Error('need toY to descend to deep tunnel depth');
      await toY(wantY);
    }
    const y0 = P().y;
    const f0 = P();
    /* pick cardinal heading away from farm and free of nearby lava/water */
    const headings = SIDES.slice().sort(([ax, az], [bx, bz]) => {
      const da = Math.hypot(f0.x + ax * 40 - farm.x, f0.z + az * 40 - farm.z);
      const db = Math.hypot(f0.x + bx * 40 - farm.x, f0.z + bz * 40 - farm.z);
      return db - da;
    });
    const [dx, dz] = headings[0], lx = -dz, lz = dx;
    const LEN = opts.tunnelLen || 32;
    trace(`wither(tunnel): digging ${LEN}-block 1x2 corridor from ${f0} heading ${dx},${dz}`);

    let actualLen = 0;
    for (let k = 1; k <= LEN; k++) {
      body.check();
      const c = f0.offset(dx * k, 0, dz * k);
      if (body.lavaNear(c) || body.lavaNear(c.offset(0, 1, 0)) || body.isWater(c) || body.isWater(c.offset(0, 1, 0))) break;
      if (!(await clearCell(c.offset(0, 1, 0), 6000)) || !(await clearCell(c, 6000))) break;
      if (!body.solid(c.offset(0, -1, 0))) { const fn = fillerName(); if (fn) await safeDo(() => body.placeAt(c.offset(0, -1, 0), fn)); }
      await safeDo(() => body.goto(new goals.GoalNear(c.x, c.y, c.z, 1.2), 6000));
      actualLen = k;
    }
    if (actualLen < 22) throw new Error(`tunnel blocked after ${actualLen} blocks; too short for Wither`);

    const end = f0.offset(dx * actualLen, 0, dz * actualLen);
    await safeDo(() => body.goto(new goals.GoalBlock(end.x, end.y, end.z), 10000));
    /* carve 3-wide x 3-high T-niche 2 blocks past `end` */
    const center = end.offset(dx * 2, 0, dz * 2);
    for (let d = 1; d <= 2; d++) for (let w = -1; w <= 1; w++) for (let h = 0; h <= 2; h++) {
      const q = end.offset(dx * d + lx * w, h, dz * d + lz * w);
      await clearCell(q, 6000);
      if (h === 0 && !body.solid(q.offset(0, -1, 0))) { const fn = fillerName(); if (fn) await safeDo(() => body.placeAt(q.offset(0, -1, 0), fn)); }
    }
    /* place upright T: stem at center, crossbar at center+(0,1,0) and +/- (lx, 0, lz), leaving bottom corners pure air */
    await placeSoulAt(center);
    await placeSoulAt(center.offset(0, 1, 0));
    await placeSoulAt(center.offset(lx, 1, lz));
    await placeSoulAt(center.offset(-lx, 1, -lz));
    await clearCell(center.offset(lx, 0, lz), 3000);
    await clearCell(center.offset(-lx, 0, -lz), 3000);

    await safeDo(() => body.goto(new goals.GoalBlock(end.x, end.y, end.z), 6000));
    await placeSkullAt(center.offset(lx, 2, lz), center.offset(lx, 1, lz), false);
    await placeSkullAt(center.offset(-lx, 2, -lz), center.offset(-lx, 1, -lz), false);
    await safeDo(() => body.goto(new goals.GoalBlock(end.x - dx, end.y, end.z - dz), 5000));
    await placeSkullAt(center.offset(0, 2, 0), center.offset(0, 1, 0), true);

    let wither = null;
    for (let i = 0; i < 15 && !wither; i++) { wither = findEnts('wither', 36)[0]; if (!wither) await sleep(150); }
    if (!wither) throw new Error('Wither did not spawn in underground chamber');

    /* sprint 22 blocks back down the 1x2 corridor before the 11s birth blast */
    const safeIdx = Math.max(2, actualLen - 22);
    const waitSpot = f0.offset(dx * safeIdx, 0, dz * safeIdx);
    await safeDo(() => body.goto(new goals.GoalBlock(waitSpot.x, waitSpot.y, waitSpot.z), 10000));
    const wait0 = Date.now();
    while (Date.now() - wait0 < 12500) {
      body.check();
      wither = findEnts('wither', 48)[0];
      if (wither && invulOf(wither) === 0 && Date.now() - wait0 > 2500) break;
      if (body.foodCount() > 0 && bot.food < 20) await safeDo(() => body.eat());
      await body.wait(250);
    }

    if (!bot.inventory.slots[45] && body.find('shield')) await safeDo(() => body.equip(body.find('shield'), 'off-hand'));
    let shieldUp = false;
    const setShield = (on) => {
      const hasSh = bot.inventory.slots[45]?.name === 'shield';
      if (!hasSh || on === shieldUp) return;
      shieldUp = on;
      try { if (on) bot.activateItem(true); else bot.deactivateItem(); } catch (_) {}
    };
    const extendBack = async () => {
      /* dig 6 more blocks backward along (-dx, -dz) if Wither pushes us to f0 */
      const cur = P();
      for (let i = 1; i <= 6; i++) {
        const q = cur.offset(-dx * i, 0, -dz * i);
        if (body.lavaNear(q) || body.lavaNear(q.offset(0, 1, 0))) break;
        await clearCell(q.offset(0, 1, 0), 5000);
        await clearCell(q, 5000);
      }
    };
    const eatInPocket = async () => {
      setShield(false);
      /* step 4 blocks back down the 1x2 corridor and dig a 2-block side dogleg out of skull line-of-sight */
      const backP = P().offset(-dx * 4, 0, -dz * 4);
      if (!body.solid(backP) && !body.solid(backP.offset(0, 1, 0))) {
        await safeDo(() => body.goto(new goals.GoalBlock(backP.x, y0, backP.z), 4000));
      }
      const p1 = P().offset(lx, 0, lz), p2 = p1.offset(-dx, 0, -dz);
      if (!body.lavaNear(p1) && !body.lavaNear(p2)) {
        await clearCell(p1.offset(0, 1, 0), 4000); await clearCell(p1, 4000);
        await clearCell(p2.offset(0, 1, 0), 4000); await clearCell(p2, 4000);
        await safeDo(() => body.goto(new goals.GoalBlock(p2.x, y0, p2.z), 3500));
      }
      const e0 = Date.now();
      while (Date.now() - e0 < 8000 && bot.health > 0 && bot.health < 18 && body.foodCount() > 0) {
        body.check();
        if (bot.food < 20) await safeDo(() => body.eat());
        else await body.wait(350);
      }
    };

    const fight0 = Date.now();
    let swings = 0, arrowsShot = 0, lastSwing = 0, bowStall = 0, lastBowHp = 300;
    /* clear straight-line view inside our 1x2 corridor to the Wither's lower body at y0+1.1 (so a high head in the blast roof doesn't look occluded) */
    const tunnelClearTo = (w) => {
      const eye = body.pos.offset(0, 1.55, 0), tgt = new Vec3(w.position.x, y0 + 1.15, w.position.z);
      const d = tgt.minus(eye), len = d.norm() || 1;
      for (let k = 0.5; k < len - 0.8; k += 0.4) if (body.solid(eye.plus(d.scaled(k / len)).floored())) return false;
      return true;
    };
    try {
      while (Date.now() - fight0 < 240000) {
        body.check();
        if (bot.health <= 0) throw new Error('died fighting Wither in underground tunnel');
        wither = findEnts('wither', 64)[0];
        if (!wither) break;
        const wHp = hpOf(wither) ?? 300;
        const dist = wither.position.distanceTo(body.pos);

        if (bot.health < 11 && body.foodCount() > 0) {
          await eatInPocket();
          continue;
        }
        /* if backed near the start of our corridor, extend it further so we always have 1x2 ceiling overhead */
        if ((body.pos.x - f0.x) * dx + (body.pos.z - f0.z) * dz < 4) {
          setShield(false);
          await extendBack();
        }
        /* Phase 1 (> 150 HP): shoot arrows down the 1x2 corridor at y0+1.1 so arrows don't clip the y0+2 ceiling */
        if (wHp > 150 && has('bow') && has('arrow') > 0 && bowStall < 5) {
          if (dist < 6.5) {
            setShield(false);
            const stepB = P().offset(-dx * 3, 0, -dz * 3);
            await safeDo(() => body.goto(new goals.GoalNear(stepB.x, y0, stepB.z, 1.0), 3000));
          } else if (dist > 18 || !tunnelClearTo(wither)) {
            setShield(false);
            await safeDo(() => body.goto(new goals.GoalNear(wither.position.x - dx * 11, y0, wither.position.z - dz * 11, 1.5), 3500));
          }
          setShield(false);
          const lowTarget = new Vec3(wither.position.x, y0 + 1.0, wither.position.z);
          const shot = (await safeDo(() => fireBowAt(lowTarget))) || 0;
          arrowsShot += shot;
          setShield(true);
          await body.wait(250);
          const wHpAfter = hpOf(findEnts('wither', 64)[0]) ?? wHp;
          if (wHpAfter < lastBowHp - 1) { bowStall = 0; lastBowHp = wHpAfter; }
          else bowStall++;
          continue;
        }
        /* Phase 2 (<= 150 HP, immune to arrows, or out of arrows): close in with shield lowered so sprint works, then strike & raise shield */
        const reach = body.mobReachInfo(wither).eyeSurfD;
        if (reach > 2.95) {
          setShield(false);
          await safeDo(() => body.goto(new goals.GoalNear(wither.position.x, y0, wither.position.z, 2.0), 3500));
          if (body.mobReachInfo(wither).eyeSurfD > 2.95 && dist < 8) {
            await bot.lookAt(wither.position.offset(0, 1.0, 0), true);
            bot.setControlState('sprint', true); bot.setControlState('forward', true);
            for (let i = 0; i < 12 && body.mobReachInfo(wither).eyeSurfD > 2.85; i++) await sleep(50);
            bot.setControlState('forward', false); bot.setControlState('sprint', false);
          }
        }
        const w = body.weapon();
        if (w && bot.heldItem?.name !== w.name) { setShield(false); await safeDo(() => body.equip(w)); }
        await bot.lookAt(wither.position.offset(0, 1.0, 0), true);
        if (Date.now() - lastSwing >= 640 && body.mobReachInfo(wither).eyeSurfD <= 2.98) {
          setShield(false);
          bot.attack(wither);
          lastSwing = Date.now(); swings++;
          await sleep(50);
          if (!body.solid(P().offset(0, 2, 0))) {
            bot.setControlState('back', true); await sleep(160); bot.setControlState('back', false);
          }
          setShield(true);
        } else {
          setShield(dist < 12);
          await body.wait(70);
        }
        if (bot.food < 18 && bot.health < 16 && body.foodCount() > 0 && dist > 4.5) {
          setShield(false);
          await safeDo(() => body.eat());
        }
      }
    } finally {
      setShield(false);
      bot.clearControlStates();
    }
    await ensureFreeSlot(2);
    for (let k = 0; k < 4 && !has('nether_star'); k++) {
      await safeDo(() => body.collect(20, 5000, { want: 'nether_star' }));
      if (!has('nether_star')) await body.wait(400);
    }
    const ok = has('nether_star') > 0 && findEnts('wither', 64).length === 0;
    T.record('skill.wither.tunnel', ok, Date.now() - t0, `${swings} swings, ${arrowsShot} arrows, star=${has('nether_star')}`);
    if (!ok) throw new Error(`tunnel Wither fight ended without nether_star (wither alive=${findEnts('wither', 64).length})`);
    return `killed Wither in deep tunnel in ${Math.round((Date.now() - t0) / 1000)}s (${swings} swings, ${arrowsShot} arrows)`;
  }

  async function fightWither(opts = {}) {
    return withProtectedPack(async () => {
      const t0 = Date.now();
      if (has('nether_star') > 0 && !opts.force) {
        T.record('skill.fightWither', true, 0, 'already have nether_star');
        return 'already holding nether_star';
      }
      const alive = findEnts('wither', 64).length > 0;
      if (!alive && has('wither_skeleton_skull') < 3) throw new Error(`need 3 wither_skeleton_skull, have ${has('wither_skeleton_skull')}`);
      if (!alive && !soulMaterial()) throw new Error(`need 4 soul_sand (or soul_soil), have ${has('soul_sand') + has('soul_soil')}`);
      if (!body.weapon()) throw new Error('need a sword to fight the Wither');

      const useEnd = opts.mode ? opts.mode === 'end' : !!(body.dim === 'the_end' || mem.dragonDead || mem.endMissing === 0 || mem.places?.end_portal);
      const hadReflex = body.noReflexFight;
      body.noReflexFight = true;
      try {
        const res = useEnd ? await fightWitherEnd() : await fightWitherTunnel(opts);
        T.record('skill.fightWither', true, Date.now() - t0, useEnd ? 'end' : 'tunnel');
        return res;
      } catch (e) {
        T.record('skill.fightWither', false, Date.now() - t0, `${useEnd ? 'end' : 'tunnel'}: ${e?.message}`);
        throw e;
      } finally {
        body.noReflexFight = hadReflex;
      }
    });
  }

  /* ---------- JOB 3: CRAFT, PLACE AND ACTIVATE THE BEACON ---------- */
  function skyOpenAbove(x, y, z) {
    for (let yy = y + 1; yy <= 319; yy++) {
      const b = body.at(new Vec3(x, yy, z));
      if (!b) continue;
      if (!/^(air|cave_air|void_air|bedrock|.*glass.*)$/.test(b.name) && b.boundingBox === 'block') return false;
    }
    return true;
  }

  function pickBeaconSite(target) {
    const tx = Math.round(target.x), tz = Math.round(target.z);
    const tyBase = Number.isFinite(target.y) ? Math.round(target.y) - 1 : (body.topY(tx, tz) ?? Math.floor(body.pos.y) - 1);
    let best = null;
    for (let r = 0; r <= 14; r++) {
      for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        const cx = tx + dx, cz = tz + dz;
        const surf = r === 0 && Number.isFinite(target.y) ? tyBase : (body.topY(cx, cz) ?? tyBase);
        for (const by of [surf, surf + 1]) {
          if (!skyOpenAbove(cx, by + 1, cz)) continue;
          let blocked = false, support = 0, digNeed = 0;
          for (let ix = -1; ix <= 1 && !blocked; ix++) for (let iz = -1; iz <= 1 && !blocked; iz++) {
            const cell = new Vec3(cx + ix, by, cz + iz), above = cell.offset(0, 1, 0), under = cell.offset(0, -1, 0);
            const bCell = body.at(cell), bAbove = body.at(above), bUnder = body.at(under);
            if (!bCell || PROTECTED_BLOCK.test(bCell.name) || PROTECTED_BLOCK.test(bAbove?.name || '')) { blocked = true; break; }
            if (/lava|water/.test(bUnder?.name || '')) { blocked = true; break; }
            if (bUnder?.boundingBox === 'block') support++;
            if (bCell.boundingBox === 'block' && bCell.name !== 'iron_block') digNeed++;
            if (bAbove?.boundingBox === 'block' && !(ix === 0 && iz === 0 && bAbove.name === 'beacon')) digNeed++;
          }
          if (blocked || support < 5) continue;
          const score = support * 2 - digNeed - r * 3 - Math.abs(by - tyBase) * 2;
          if (!best || score > best.score) best = { cx, by, cz, score };
        }
        if (best && r === 0) return best;
      }
      if (best) return best;
    }
    return { cx: tx, by: tyBase, cz: tz, score: 0 };
  }

  async function ensureCraftingTable() {
    let p = body.blocks(['crafting_table'], 5, 1)[0];
    if (p) return body.at(p);
    if (!has('crafting_table')) {
      if (obtain) await obtain('crafting_table', 1);
      else if (craft && (has('planks') >= 4 || has('log') >= 1)) {
        if (has('planks') < 4) {
          const lg = body.find('log');
          if (lg) await craft(lg.name.replace(/_(log|stem)$/, '_planks'), 4);
        }
        await craft('crafting_table', 1);
      } else {
        const it = bot.registry.itemsByName.crafting_table;
        const r = bot.recipesFor(it.id, null, 1, null)[0];
        if (!r) throw new Error('need a crafting_table (or 4 planks / 1 log) to craft beacon and iron blocks');
        await withTimeout(bot.craft(r, 1, null), 10000, 'craft table');
      }
    }
    const blk = await body.placeNear('crafting_table', { clearAbove: true });
    return blk;
  }

  async function craftWithTable(itemName, count) {
    if (craft) { await craft(itemName, count); return; }
    const table = await ensureCraftingTable();
    const item = bot.registry.itemsByName[itemName];
    if (!item) throw new Error(`unknown item ${itemName}`);
    const want = has(itemName) + count;
    for (let k = 0; k < count && has(itemName) < want; k++) {
      const r = bot.recipesFor(item.id, null, 1, table)[0];
      if (!r) throw new Error(`missing ingredients to craft ${itemName}`);
      await withTimeout(bot.craft(r, 1, table), 15000, `craft ${itemName}`);
      await sleep(150);
    }
    await body.syncWindow();
  }

  function resolveEffectId(effectName = 'haste') {
    const clean = String(effectName || 'haste').toLowerCase().replace(/^minecraft:/, '').replace(/[_\s]/g, '');
    /* A 3x3 1-layer pyramid unlocks only Speed and Haste; map effects via registry (0-indexed in 1.20.5+/26.x protocol) */
    const reg = Object.values(bot.registry.effects || {});
    const found = reg.find((e) => e.name.toLowerCase().replace(/[_\s]/g, '') === clean || e.displayName?.toLowerCase().replace(/[_\s]/g, '') === clean);
    if (found) return { id: found.id, name: found.name };
    return clean === 'speed' ? { id: 0, name: 'Speed' } : { id: 2, name: 'Haste' };
  }

  function hasActiveEffect(effectId) {
    const fx = bot.entity?.effects;
    if (!fx) return false;
    if (Array.isArray(fx)) return fx.some((e) => e && Number(e.id) === effectId);
    return fx[effectId] != null || Object.values(fx).some((e) => e && Number(e.id) === effectId);
  }

  async function placeBeacon(spot = null, effect = 'haste') {
    return withProtectedPack(async () => {
      const t0 = Date.now();
      if (body.dim === 'the_end') {
        if (leaveEnd) await leaveEnd();
        else {
          const ep = body.blocks(['end_portal'], 32, 1)[0];
          if (!ep) throw new Error('in the_end with no exit portal in sight');
          await stepThroughPortal(ep, 25000);
        }
      }
      if (body.dim === 'the_nether') {
        if (!usePortal) throw new Error('in the_nether without usePortal');
        await usePortal();
      }

      const target = spot || mem.places?.farm || FARM_DEFAULT;
      if (Math.hypot(body.pos.x - target.x, body.pos.z - target.z) > 14) {
        if (goTo) await safeDo(() => goTo(target.x, target.y ?? body.pos.y, target.z));
        if (Math.hypot(body.pos.x - target.x, body.pos.z - target.z) > 14) {
          await safeDo(() => body.goto(new goals.GoalNearXZ(target.x, target.z, 6), 60000));
        }
      }

      /* 1. Craft beacon (1 nether_star, 5 glass, 3 obsidian) if not already crafted */
      await ensureFreeSlot(3);
      if (has('beacon') < 1) {
        if (has('nether_star') < 1) throw new Error('missing nether_star to craft beacon');
        if (has('glass') < 5 && obtain) await obtain('glass', 5);
        if (has('obsidian') < 3 && obtain) await obtain('obsidian', 3);
        if (has('glass') < 5) throw new Error(`need 5 glass for beacon, have ${has('glass')}`);
        if (has('obsidian') < 3) throw new Error(`need 3 obsidian for beacon, have ${has('obsidian')}`);
        await craftWithTable('beacon', 1);
        T.record('skill.beacon.craftBeacon', has('beacon') >= 1, Date.now() - t0, '');
      }

      /* 2. Craft 9 iron_block (81 iron_ingot) + keep/get 1 payment ingot to activate the beacon effect */
      if (has('iron_block') < 9) {
        const blocksNeed = 9 - has('iron_block');
        const otherPay = PAYMENT_ITEMS.filter((x) => x !== 'iron_ingot').some((x) => has(x) > 0);
        const ingotsNeed = blocksNeed * 9 + (otherPay ? 0 : 1);
        if (has('iron_ingot') < ingotsNeed && obtain) await safeDo(() => obtain('iron_ingot', ingotsNeed));
        if (has('iron_ingot') < blocksNeed * 9) {
          throw new Error(`need ${blocksNeed * 9} iron_ingot for ${blocksNeed} iron_block, have ${has('iron_ingot')}`);
        }
        await craftWithTable('iron_block', blocksNeed);
        T.record('skill.beacon.craftBase', has('iron_block') >= 9, Date.now() - t0, `${has('iron_block')} blocks`);
      }
      if (!PAYMENT_ITEMS.some((x) => has(x) > 0)) {
        if (has('iron_block') > 9) await craftWithTable('iron_ingot', 9);
        else if (obtain) await safeDo(() => obtain('iron_ingot', 1));
      }

      /* 3. Choose 3x3 spot open to the sky, lay 9 iron blocks, set the beacon on top */
      const site = pickBeaconSite(target);
      const { cx, by, cz } = site;
      const beaconPos = new Vec3(cx, by + 1, cz);
      if (!skyOpenAbove(cx, by + 1, cz)) throw new Error(`no clear sky above beacon spot ${beaconPos}`);
      trace(`beacon: laying 3x3 iron base at (${cx}, ${by}, ${cz}) and beacon at ${beaconPos}`);

      await safeDo(() => body.goto(new goals.GoalNear(cx + 2, by + 1, cz + 2, 2), 15000));
      /* clear 3x3 base and beacon cell + air above it, then place 9 iron_block */
      for (let ix = -1; ix <= 1; ix++) for (let iz = -1; iz <= 1; iz++) {
        const p = new Vec3(cx + ix, by, cz + iz), up = p.offset(0, 1, 0);
        if (body.at(up)?.name !== 'beacon') await clearCell(up, 5000);
        if (body.at(p)?.name !== 'iron_block') await clearCell(p, 5000);
        if (!body.solid(p.offset(0, -1, 0))) {
          const fn = fillerName();
          if (fn) await safeDo(() => body.placeAt(p.offset(0, -1, 0), fn));
        }
      }
      for (let ix = -1; ix <= 1; ix++) for (let iz = -1; iz <= 1; iz++) {
        const p = new Vec3(cx + ix, by, cz + iz);
        if (body.at(p)?.name === 'iron_block') continue;
        await body.placeAt(p, 'iron_block');
      }
      if (body.at(beaconPos)?.name !== 'beacon') {
        await body.placeAt(beaconPos, 'beacon');
      }
      if (body.at(beaconPos)?.name !== 'beacon') throw new Error(`failed to set beacon at ${beaconPos}`);
      mem.places ||= {};
      mem.places.beacon = { x: cx, y: by + 1, z: cz, dim: body.dim };
      save();

      /* 4. Activate the beacon effect: BeaconBlockEntity checks its pyramid every 80 ticks (4.0 s), so wait until levels >= 1,
         deposit 1 payment ingot into slot 0, and send set_beacon_effect */
      const payItem = PAYMENT_ITEMS.map((n) => body.find(n)).find(Boolean);
      if (!payItem) {
        T.record('skill.placeBeacon', false, Date.now() - t0, 'missing 1 payment ingot for effect');
        throw new Error(`beacon placed at ${beaconPos}, but missing 1 ingot/gem (82nd iron) to activate effect`);
      }
      const eff = resolveEffectId(effect);
      if (beaconPos.distanceTo(body.pos) > 3.8) await safeDo(() => body.near(beaconPos, 2.5, 10000));
      bot.setControlState('sneak', false);
      await sleep(150);

      let activated = false, win = null;
      try {
        /* wait up to 4.6 s before/during open so the 80-tick pyramid check sets level >= 1 */
        win = await withTimeout(bot.openBlock(body.at(beaconPos)), 6000, 'opening beacon');
        const w0 = Date.now();
        while (Date.now() - w0 < 5200 && !(win.properties?.[0] >= 1)) await body.wait(250);
        await withTimeout(win.deposit(payItem.type, null, 1), 4000, 'depositing beacon payment');
        await sleep(150);
        bot._client.write('set_beacon_effect', { primary_effect: eff.id, secondary_effect: undefined });
        await sleep(300);
        const prop1 = win.properties?.[1];
        win.close(); win = null;
        /* beacon applies the status effect to nearby players every 80 ticks (4 s) */
        const e0 = Date.now();
        while (Date.now() - e0 < 5000 && !hasActiveEffect(eff.id)) await body.wait(250);
        activated = hasActiveEffect(eff.id) || prop1 === eff.id || body.count(payItem.name) < payItem.count;
      } finally {
        try { win?.close(); } catch (_) {}
      }
      T.record('skill.placeBeacon', activated, Date.now() - t0, `${eff.name} at ${beaconPos}`);
      if (!activated) throw new Error(`beacon placed at ${beaconPos} on 3x3 iron, but effect ${eff.name} did not activate`);
      return `beacon active at (${cx}, ${by + 1}, ${cz}) on 3x3 iron blocks with ${eff.name}`;
    });
  }

  return { witherSkulls, fightWither, fightWitherEnd, fightWitherTunnel, placeBeacon, bowPitch };
};
