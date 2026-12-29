// The dragon egg on a real exit portal (bedrock bowl, portal blocks, pillar): does the bot bring it into the pack and stay in the End? node tests/shared/egg_test.js [rounds] [--chest: the egg lies in a chest by the bowl, then a tidy-up with a full pack must leave it alone]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const A = await require('./arena').open('lab'), N = Number(process.argv[2]) || 3, NAME = 'EggBot', LOUD = process.argv.includes('--log'), CHEST = process.argv.includes('--chest'); A.now = 'end';
  await A.cmd('forceload add -32 -32 32 32'); await sleep(3000);
  const { body, bot } = await A.join(NAME, { world: 'end', at: [14.5, 90, 0.5], mode: 'creative', log: (s) => { if (LOUD) console.log('   ', s.slice(0, 180)); } }); await sleep(1500);
  const Y = 70, floor = [`fill -20 ${Y - 6} -20 20 ${Y - 1} 20 end_stone`, `fill -20 ${Y} -20 20 ${Y + 12} 20 air`];
  const bowl = []; for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) { const d = Math.hypot(x, z); if (d > 3.5) continue; bowl.push(`setblock ${x} ${Y - 1} ${z} bedrock`); bowl.push(`setblock ${x} ${Y} ${z} ${d > 2.5 ? 'bedrock' : 'end_portal'}`); }
  for (let k = 0; k < 4; k++) bowl.push(`setblock 0 ${Y + k} 0 bedrock`);
  let won = 0; const mem = {}, shrine = require('../../worlds/minecraft/shrine')({ body, log: console.log, mem });
  for (let r = 1; r <= N; r++) {
    await A.cmd(`gamemode creative ${NAME}`); await A.cmd(`tp ${NAME} 9.5 ${Y + 1} 0.5`); await A.clear(); for (const c of [...floor, ...bowl, ...(CHEST ? [`setblock 12 ${Y} -9 chest`] : [`setblock 0 ${Y + 4} 0 dragon_egg`])]) await A.cmd(c);
    if (CHEST) { await A.cmd(`item replace block 12 ${Y} -9 container.4 with dragon_egg 1`); mem.chests = [{ x: 100, y: 49, z: 1, dim: 'the_end' }, { x: 12, y: Y, z: -9, dim: 'the_end' }]; }
    await A.cmd(`clear ${NAME}`); for (const g of ['diamond_pickaxe', 'torch 16', 'cobblestone 64', 'diamond_sword', 'bread 32']) await A.cmd(`give ${NAME} ${g}`);
    await A.cmd(`tp ${NAME} 9.5 ${Y} 0.5`); await A.cmd(`gamemode survival ${NAME}`); await sleep(1500);
    let was = ''; const eye = LOUD ? setInterval(() => { const e = body.blocks(['dragon_egg'], 64, 8).map((p) => `block ${p}`).concat(Object.values(bot.entities).filter((x) => x.name === 'falling_block' || (x.name === 'item' && x.getDroppedItem?.()?.name === 'dragon_egg')).map((x) => `${x.name}${x.name === 'item' ? ' ' + (x.getDroppedItem?.()?.name || '?') : ''} ${x.position.floored()}`)).join(' | '); if (e !== was) { was = e; console.log(`    ${((Date.now() - t0) / 1000).toFixed(1)} s, bot ${body.pos.floored()}: ${e || 'no egg to be seen'}`); } }, 100) : null;
    const t0 = Date.now(); let res; try { res = await Promise.race([shrine.takeEgg({ radius: 64 }), sleep(90000).then(() => ({ ok: false, reason: 'over 90 s' }))]); } catch (e) { res = { ok: false, reason: e.message }; }
    clearInterval(eye);
    if (CHEST && res.ok) { for (const g of ['rotten_flesh', 'bone', 'spider_eye', 'gunpowder', 'poppy', 'dandelion', 'quartz', 'calcite', 'cornflower', 'allium', 'kelp', 'redstone', 'clay_ball', 'lapis_lazuli', 'oak_slab', 'ink_sac', 'raw_copper', 'dragon_head', 'elytra', 'chest', 'moss_block', 'soul_soil', 'nether_wart', 'poisonous_potato', 'stone_stairs', 'red_dye']) await A.cmd(`give ${NAME} ${g}`); await sleep(600); const n = bot.inventory.emptySlotCount(); await body.tidy({ force: true }); await sleep(600); console.log(`  tidy: ${n} free slots before, ${bot.inventory.emptySlotCount()} after, egg ${body.count('dragon_egg')}, head ${body.count('dragon_head')}, elytra ${body.count('elytra')}`); if (!body.count('dragon_head') || !body.count('elytra')) res = { ok: false, reason: 'a prize was stored' }; }
    const ok = res.ok && body.count('dragon_egg') === 1 && body.dim === 'the_end'; if (ok) won++;
    console.log(`${ok ? 'OK  ' : 'FAIL'} round ${r}: ${res.ok ? 'egg in the pack' : res.reason}, ${Math.round((Date.now() - t0) / 1000)} s, health ${Math.round(bot.health)}, ${body.dim} at ${body.pos.floored()}`);
  }
  console.log(`TOTAL ${won} of ${N}`); await A.cmd('forceload remove all'); await A.close(); process.exit(won === N ? 0 : 1);
})().catch((e) => { console.log('failed', e); process.exit(3); });
