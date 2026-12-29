/* Arena test for worlds/minecraft/shrine.js in arena:guard_flat:
   Stage 1: takeEgg from a stone pedestal and from bedrock.
   Stage 2: pickSite checks + build an underground hall with egg and 4 dragon heads (4 free slots left).
   Stage 3: ThiefBot takes the egg and runs 60 blocks; BystanderBot stands near ThiefBot later;
            evidence accuses ThiefBot (not BystanderBot); two guards win the egg back (5 rounds) and replace it. */
Object.assign(process.env, { MC_HOST: '127.0.0.1', MC_PORT: String(require('./shared/arena').PORT) });
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Vec3, sleep } = require('../worlds/minecraft/body');
const makeShrine = require('../worlds/minecraft/shrine');
const { createSwarm } = require('../agent/swarm');
const A0 = require('./shared/arena');

const log = (...s) => console.log('   ', s.join(' ').slice(0, 220));

async function joinRetry(A, name, opts) {
  for (let i = 0; i < 3; i++) {
    try {
      const res = await A.join(name, opts);
      res.sel = res.bot.username;
      return res;
    }
    catch (e) { if (i === 2) throw e; await sleep(1500); }
  }
}

async function giveFitKit(A, name) {
  await A.raw(`clear ${name}`);
  await A.raw(`effect clear ${name}`);
  for (const [slot, item] of [
    ['armor.head', 'iron_helmet'], ['armor.chest', 'iron_chestplate'],
    ['armor.legs', 'iron_leggings'], ['armor.feet', 'iron_boots'],
    ['weapon.offhand', 'shield'],
  ]) {
    await A.raw(`item replace entity ${name} ${slot} with minecraft:${item}`);
  }
  await A.raw(`give ${name} diamond_sword 1`);
  await A.raw(`give ${name} bow 1`);
  await A.raw(`give ${name} arrow 32`);
  await A.raw(`give ${name} bread 24`);
  await A.raw(`effect give ${name} minecraft:instant_health 1 5`);
  await A.raw(`effect give ${name} minecraft:saturation 1 5`);
}

async function run() {
  const A = await A0.open('guard');
  A.now = 'flat';
  const tmpSwarmDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shrine-swarm-'));
  try {
    await A.cmd('gamerule doMobSpawning false');
    await A.cmd('gamerule spawn_mobs false');
    await A.cmd('difficulty hard');
    await A.clear();
    const g1 = await joinRetry(A, 'GuardBot', { world: 'flat', at: [100.5, -60, 103.5], log });
    const { body, bot } = g1;
    const g1n = g1.sel;
    const swarm = createSwarm({ rootDir: tmpSwarmDir, names: [g1n, 'GuardBot2', '.GuardBot2'], ipc: false, log: () => {} });
    const mem = {};
    swarm.bindSharedMem(mem);
    body.swarm = swarm;
    const shrine = makeShrine({ body, log, mem, swarm });

    if (!process.argv.includes('--only=4')) {
    /* ---- STAGE 1: takeEgg from pedestal & from bedrock ---- */
    console.log('=== STAGE 1: takeEgg (pedestal + bedrock) ===');
    await A.cmd('forceload add 80 80 132 120');
    await A.cmd('fill 94 -61 94 126 -50 126 minecraft:air');
    await A.cmd('fill 94 -61 94 126 -61 126 minecraft:stone');
    await A.cmd('setblock 100 -60 100 minecraft:stone');
    await A.cmd('setblock 100 -59 100 minecraft:stone');
    await A.cmd('setblock 100 -58 100 minecraft:stone');
    await A.cmd('setblock 100 -57 100 minecraft:dragon_egg');
    await A.raw(`clear ${g1n}`);
    await A.raw(`give ${g1n} diamond_pickaxe 1`);
    await A.raw(`give ${g1n} torch 16`);
    await A.raw(`give ${g1n} cobblestone 32`);
    await sleep(600);

    const r1 = await shrine.takeEgg({ radius: 32 });
    assert(r1.ok && body.count('dragon_egg') >= 1, `pedestal takeEgg failed: ${JSON.stringify(r1)}`);
    console.log('OK  pedestal takeEgg');

    /* From bedrock */
    await A.raw(`clear ${g1n}`);
    await A.raw(`give ${g1n} diamond_pickaxe 1`);
    await A.raw(`give ${g1n} torch 16`);
    await A.raw(`give ${g1n} cobblestone 32`);
    await A.cmd('fill 114 -60 99 116 -56 101 minecraft:air');
    await A.cmd('setblock 115 -60 100 minecraft:bedrock');
    await A.cmd('setblock 115 -59 100 minecraft:bedrock');
    await A.cmd('setblock 115 -58 100 minecraft:dragon_egg');
    await A.cmd(`tp ${g1n} 115.5 -60 103.5`);
    await sleep(800);

    const r2 = await shrine.takeEgg({ radius: 32 });
    assert(r2.ok && body.count('dragon_egg') >= 1, `bedrock takeEgg failed: ${JSON.stringify(r2)}`);
    console.log('OK  bedrock takeEgg');

    /* ---- STAGE 2: pickSite & build underground hall ---- */
    console.log('=== STAGE 2: pickSite + build ===');
    const picked = shrine.pickSite({ farm: { x: -79, z: 194 } });
    const dFarm = Math.hypot(picked.x - (-79), picked.z - 194);
    assert(dFarm >= 1500 && dFarm <= 3000, `pickSite distance out of range: ${dFarm}`);
    assert(picked.y <= -20 && picked.y >= -45, `pickSite y out of range: ${picked.y}`);
    console.log(`OK  pickSite (dist=${Math.round(dFarm)}, y=${picked.y})`);

    await A.cmd('forceload add 192 192 224 224');
    await A.cmd('fill 201 -62 201 215 -52 215 minecraft:deepslate');
    await A.cmd('fill 204 -60 204 212 -55 212 minecraft:air'); /* pre-hollowed start or dig test */
    await A.cmd('setblock 208 -60 208 minecraft:deepslate');
    await A.cmd(`tp ${g1n} 206.5 -60 206.5`);
    await A.raw(`clear ${g1n}`);
    await A.raw(`give ${g1n} diamond_pickaxe 1`);
    await A.raw(`give ${g1n} polished_deepslate 256`);
    await A.raw(`give ${g1n} torch 16`);
    await A.raw(`give ${g1n} dragon_egg 1`);
    await A.raw(`give ${g1n} dragon_head 4`);
    await sleep(800);

    const site2 = { x: 208, y: -60, z: 208, dim: 'overworld' };
    shrine.state().site = site2;
    shrine.state().build = { dug: false, lined: false, pedestal: false, lit: false, eggPlaced: false, sealed: false };
    const bRes = await shrine.build({ site: site2, skipTravel: true, skipRockCheck: true });
    assert(bRes.ok && bRes.eggPlaced, `build failed: ${JSON.stringify(bRes)}`);
    assert.strictEqual(bRes.headsFilled, 4, `expected 4 heads, got ${bRes.headsFilled}`);
    assert.strictEqual(bRes.freeHeadSlots, 4, `expected 4 free head slots, got ${bRes.freeHeadSlots}`);
    const wRes = await shrine.watch({ ignoreSchedule: true, ignoreOutsider: true, checkWalls: true });
    assert(wRes.ok && wRes.eggOk && !wRes.breached, `watch after build failed: ${JSON.stringify(wRes)}`);
    console.log('OK  build + watch (4/8 heads, 4 free slots, egg placed)');

    /* ---- STAGE 2b: Passer-by (30s above hall), Own-egg (not stolen), and No-trace hunt ---- */
    console.log('=== STAGE 2b: Passer-by, Own-egg, No-trace ===');
    const thief = await joinRetry(A, 'ThiefBot', { world: 'flat', at: [300.5, -60, 301.5], log });
    const thn = thief.sel;
    const bystander = await joinRetry(A, 'BystanderBot', { world: 'flat', at: [380.5, -60, 380.5], log });
    const byn = bystander.sel;

    /* Own-egg test: player holds dragon_egg when s.stolenAt is null */
    shrine.state().site = { x: 208, y: -60, z: 208, dim: 'overworld' };
    shrine.state().build.eggPlaced = false;
    shrine.state().stolenAt = null;
    shrine.state().evidence = [];
    await A.raw(`give ${byn} dragon_egg 1`);
    await A.cmd(`tp ${byn} 212.5 -60 212.5`);
    await A.cmd(`tp ${g1n} 205.5 -60 205.5`);
    await sleep(600);
    shrine.recordSightings();
    const ownEggAcc = shrine.accuse();
    assert.strictEqual(ownEggAcc.thief, null, 'own-egg player must not be accused when not stolen');
    const ownEggHunt = await shrine.hunt({ thief: bystander.bot.username, skipFitCheck: true, maxMs: 5000 });
    assert.strictEqual(ownEggHunt.reason, 'not_stolen', 'hunt must return not_stolen');
    await A.raw(`clear ${byn}`);
    console.log('OK  own-egg player not accused & hunt returns not_stolen');

    /* Passer-by test: 30s on surface 30 blocks above hall (dy > 24) */
    await A.cmd('fill 206 -31 206 210 -31 210 minecraft:stone');
    await A.cmd(`tp ${byn} 208.5 -30 208.5`);
    await sleep(700);
    shrine.state().build.eggPlaced = true;
    shrine.state().stolenAt = Date.now();
    shrine.state().evidence = [];
    for (let k = 0; k < 6; k++) {
      shrine.recordSightings();
      await sleep(5000);
    }
    const passAcc = shrine.accuse();
    assert.strictEqual(passAcc.thief, null, `passer-by 30 blocks above must not be accused, got ${passAcc.thief}`);
    console.log('OK  passer-by 30s above hall not accused');

    /* No-trace hunt test: goes round targets twice and returns no_trace early */
    shrine.state().playerSightings.GhostPlayer = { x: 206, y: -60, z: 206, dim: 'overworld', at: Date.now() };
    await giveFitKit(A, g1n);
    await sleep(600);
    const noTraceRes = await shrine.hunt({ thief: 'GhostPlayer', maxMs: 120000 });
    assert.strictEqual(noTraceRes.reason, 'no_trace', `expected no_trace, got ${JSON.stringify(noTraceRes)}`);
    console.log('OK  hunt returns no_trace early');

    /* ---- STAGE 3: Thief + Bystander + 2 Guards (5 rounds) ---- */
    console.log('=== STAGE 3: ThiefBot + BystanderBot + 2 Guards (5 rounds) ===');
    await A.cmd('forceload add 288 288 384 320');
    await A.cmd('fill 290 -61 290 375 -61 315 minecraft:stone');
    await A.cmd('fill 290 -60 290 375 -50 315 minecraft:air');

    const g2 = await joinRetry(A, 'GuardBot2', { world: 'flat', at: [305.5, -60, 305.5], log });
    const g2n = g2.sel;
    const mem2 = {};
    swarm.bindSharedMem(mem2);
    g2.body.swarm = swarm;
    const shrine2 = makeShrine({ body: g2.body, log, mem: mem2, swarm });

    let wins = 0;
    for (let round = 1; round <= 5; round++) {
      body.noReflexFight = true; g2.body.noReflexFight = true; thief.body.noReflexFight = true; bystander.body.noReflexFight = true;
      await A.clear();
      const s = shrine.state();
      s.site = { x: 300, y: -60, z: 300, dim: 'overworld' };
      s.build = { dug: true, lined: true, pedestal: true, lit: true, eggPlaced: true, sealed: true };
      s.evidence = []; s.thief = null; s.eggMissing = false; s.stolenAt = null; s.spottedEggPos = null;
      if (swarm.shared.reputations) delete swarm.shared.reputations.thiefbot;
      if (swarm.shared.reputations) delete swarm.shared.reputations.bystanderbot;

      await A.cmd('setblock 300 -60 300 minecraft:polished_deepslate');
      await A.cmd('setblock 300 -59 300 minecraft:polished_deepslate');
      await A.cmd('setblock 300 -58 300 minecraft:dragon_egg');

      await giveFitKit(A, g1n);
      await giveFitKit(A, g2n);
      await A.raw(`clear ${thn}`);
      for (const [slot, item] of [
        ['armor.head', 'iron_helmet'], ['armor.chest', 'iron_chestplate'],
        ['armor.legs', 'iron_leggings'], ['armor.feet', 'iron_boots'],
      ]) {
        await A.raw(`item replace entity ${thn} ${slot} with minecraft:${item}`);
      }
      await A.raw(`give ${thn} iron_sword 1`);
      await A.raw(`effect give ${thn} minecraft:instant_health 1 5`);
      await A.raw(`effect give ${thn} minecraft:saturation 1 5`);

      for (const b of [body, g2.body, thief.body, bystander.body]) {
        try { b.bot.pathfinder.setGoal(null); b.bot.clearControlStates(); } catch (_) {}
      }
      await A.cmd(`tp ${g1n} 304.5 -60 304.5`);
      await A.cmd(`tp ${g2n} 304.5 -60 296.5`);
      await A.cmd(`tp ${thn} 300.5 -60 301.5`);
      await A.cmd(`tp ${byn} 380.5 -60 380.5`);
      await sleep(1000);

      /* ThiefBot breaks egg (or picks up dropped egg) and runs 60 blocks */
      await A.cmd('setblock 300 -58 300 minecraft:air');
      await A.cmd('summon minecraft:item 300.5 -59.5 301.5 {PickupDelay:0s,Item:{id:"minecraft:dragon_egg",Count:1b}}');
      await sleep(1200);
      shrine.recordSightings();
      await A.cmd(`tp ${thn} 360.5 -60 300.5`);
      await A.cmd(`tp ${byn} 363.5 -60 302.5`);
      await sleep(1000);

      const wCheck = await shrine.watch({ ignoreSchedule: true, ignoreOutsider: true });
      assert(!wCheck.eggOk, `round ${round}: watch should detect missing egg`);
      const acc = shrine.accuse();
      assert.strictEqual(acc.thief, thief.bot.username, `round ${round}: expected ${thief.bot.username} accused, got ${acc.thief}`);
      assert.strictEqual(body.playerStance(thief.bot.username), 'hostile', `${thief.bot.username} should be hostile`);
      assert.strictEqual(body.playerStance(bystander.bot.username), 'neutral', `${bystander.bot.username} must stay neutral`);
      body.noReflexFight = false; g2.body.noReflexFight = false;

      /* Script ThiefBot to fight nearby guards while two guards hunt */
      let thiefActive = true;
      const thiefLoop = (async () => {
        while (thiefActive && thief.bot.health > 0 && !thief.body.ended) {
          const tgt = Object.values(thief.bot.entities).find((e) => e.type === 'player' && /GuardBot/.test(e.username || ''));
          if (tgt && tgt.position.distanceTo(thief.body.pos) < 3.5) {
            try { await thief.bot.lookAt(tgt.position.offset(0, 1.3, 0), true); thief.bot.attack(tgt); } catch (_) {}
          }
          await sleep(650);
        }
      })();

      const [h1, h2] = await Promise.all([
        shrine.hunt({ thief: thief.bot.username, maxMs: 35000, skipReturn: true }).catch((e) => ({ ok: false, reason: e.message })),
        shrine2.hunt({ thief: thief.bot.username, maxMs: 35000, skipReturn: true }).catch((e) => ({ ok: false, reason: e.message })),
      ]);
      thiefActive = false;
      await thiefLoop.catch(() => {});

      const recovered = (h1.ok || h2.ok || body.count('dragon_egg') > 0 || g2.body.count('dragon_egg') > 0);
      if (recovered) {
        if (body.count('dragon_egg') > 0) await shrine.build({ site: s.site, skipTravel: true });
        else if (g2.body.count('dragon_egg') > 0) await shrine2.build({ site: s.site, skipTravel: true });
        if (body.at(new Vec3(300, -58, 300))?.name === 'dragon_egg') {
          wins++;
          console.log(`  round ${round}/5: WIN (egg recovered & replaced, ThiefBot stance=${body.playerStance('ThiefBot')})`);
        } else {
          console.log(`  round ${round}/5: FAIL (recovered but not replaced)`);
        }
      } else {
        console.log(`  round ${round}/5: FAIL (not recovered: h1=${h1.reason}, h2=${h2.reason})`);
      }
    }

    console.log(`=== FIGHT RESULT: ${wins}/5 wins ===`);
    assert(wins >= 3, `expected at least 3/5 guard wins, got ${wins}/5`);

    }
    if (process.argv.includes('--skip4')) { console.log('STAGES 1 TO 3 PASSED'); return; }
    /* ---- STAGE 4: arena:guard_land full surface-to-underground build & surface restore ---- */
    console.log('=== STAGE 4: arena:guard_land surface-to-underground build ===');
    A.now = 'land';
    await A.cmd('gamerule doMobSpawning false');
    await A.cmd('gamerule spawn_mobs false');
    await A.cmd('forceload add -16 -16 128 128');
    const lg = await joinRetry(A, 'LandGuard', { world: 'land', at: [0.5, 110, 0.5], log });
    const lgn = lg.sel;
    /* Find solid surface at (0,0) and teleport there */
    let landSurfY = 70;
    for (let y = 140; y >= 50; y--) {
      const b = lg.body.at(new Vec3(0, y, 0));
      if (b && b.boundingBox === 'block' && !/leaves|log/.test(b.name)) { landSurfY = y; break; }
    }
    await A.cmd(`tp ${lgn} 0.5 ${landSurfY + 1} 0.5`);
    await A.raw(`clear ${lgn}`);
    await A.raw(`give ${lgn} diamond_pickaxe 1`);
    await A.raw(`give ${lgn} diamond_shovel 1`);
    await A.raw(`give ${lgn} polished_deepslate 256`);
    await A.raw(`give ${lgn} grass_block 64`);
    await A.raw(`give ${lgn} dirt 64`);
    await A.raw(`give ${lgn} stone 64`);
    await A.raw(`give ${lgn} torch 16`);
    await A.raw(`give ${lgn} dragon_egg 1`);
    await sleep(1000);

    const landShrine = makeShrine({ body: lg.body, log, mem: {}, swarm: null });
    let lSite = landShrine.pickSite({ minDist: 60, maxDist: 100, farm: { x: 0, z: 0 } }), found = null;
    /* Snapshot surface around site + entry (24-block radius around entry & site) */
    const snapSurface = (cx, cz, rad = 24) => {
      const out = new Map();
      for (let dx = -rad; dx <= rad; dx++) {
        for (let dz = -rad; dz <= rad; dz++) {
          for (let y = 140; y >= 40; y--) {
            const b = lg.body.at(new Vec3(cx + dx, y, cz + dz));
            if (b && b.boundingBox === 'block' && !/leaves|log/.test(b.name)) {
              out.set(`${cx + dx},${cz + dz}`, `${y}:${b.name}`);
              break;
            }
          }
        }
      }
      return out;
    };
    for (let k = 0; k < 8 && !found; k++) {
      await A.cmd(`forceload add ${lSite.x - 40} ${lSite.z - 40} ${lSite.x + 40} ${lSite.z + 40}`);
      await A.cmd(`spreadplayers ${lSite.x} ${lSite.z} 0 10 false ${lgn}`); await sleep(5000);
      found = await landShrine.settle(lSite); if (!found) lSite = landShrine.pickSite({ minDist: 60, maxDist: 100, farm: { x: 0, z: 0 } });
    }
    assert(found, 'no site with solid rock in 8 tries'); lSite = found.site; const mouth = found.route.out;
    console.log(`     stairs of ${found.route.steps.length} steps, the hall ${mouth.y - lSite.y} below the surface`);
    const beforeSurf = snapSurface(mouth.x, mouth.z, 24), beforeTop = snapSurface(lSite.x, lSite.z, 24), tb = Date.now();
    const lbRes = await landShrine.build({ site: lSite, skipTravel: false });
    console.log(`     built in ${Math.round((Date.now() - tb) / 1000)} s: ${JSON.stringify(lbRes)}, bot at ${lg.body.pos.floored()}`);
    assert(lbRes.ok && lbRes.eggPlaced, `land build failed: ${JSON.stringify(lbRes)}`);
    const afterSurf = snapSurface(mouth.x, mouth.z, 24); for (const [k, v] of snapSurface(lSite.x, lSite.z, 24)) if (beforeTop.has(k) && !afterSurf.has(k)) { afterSurf.set(k, v); beforeSurf.set(k, beforeTop.get(k)); }
    let changed = 0;
    for (const [k, v] of beforeSurf.entries()) {
      if (afterSurf.get(k) !== v) { changed++; if (changed < 8) console.log(`     changed ${k}: ${v} -> ${afterSurf.get(k)}`); }
    }
    assert.strictEqual(changed, 0, `expected 0 changed surface blocks within 24 blocks, got ${changed}`);
    console.log('OK  arena:guard_land build + surface restore (0 changed surface blocks)');

    console.log('ALL SHRINE ARENA CHECKS PASSED');
  } finally {
    await A.cmd('forceload remove all').catch(() => {});
    await A.close();
    fs.rmSync(tmpSwarmDir, { recursive: true, force: true });
  }
}

run().then(() => process.exit(0)).catch((e) => { console.error('FAIL:', e); process.exit(1); });
