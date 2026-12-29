// The dragon egg in the chest of an earlier life, 90 blocks off, the pack nearly full: does it come back? node tests/shared/egg_grave.js
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const A = await require('./arena').open('guard'), NAME = 'GraveBot'; A.now = 'land'; const { Vec3 } = require('../../worlds/minecraft/body');
  await A.cmd('forceload add 1920 1968 2100 2032'); await sleep(3500); const { body, bot } = await A.join(NAME, { world: 'land', at: [2000.5, 200, 2000.5], mode: 'creative', log: (s) => { if (/egg|chest|died|bad step/.test(s)) console.log('  ', s.trim().slice(0, 200)); } }); body.movedByTest = Date.now() + 1e7; bot.tod = () => 1000;
  const mem = { lives: 1 }, sk = require('../../worlds/minecraft/skills')(body, (s) => { if (/egg/.test(s)) console.log('  ', s.trim().slice(0, 200)); }, mem, () => {}, { botName: NAME });
  await A.cmd(`spreadplayers 2075 2000 0 6 false ${NAME}`); await sleep(3000); const g = body.pos.floored(); await A.cmd(`setblock ${g.x + 1} ${g.y} ${g.z} chest`); await A.cmd(`item replace block ${g.x + 1} ${g.y} ${g.z} container.3 with dragon_egg 1`); await A.cmd(`item replace block ${g.x + 1} ${g.y} ${g.z} container.5 with diamond_sword 1`);
  await A.cmd(`spreadplayers 1985 2000 0 6 false ${NAME}`); await sleep(2500); await A.cmd(`clear ${NAME}`); for (const x of ['stone_pickaxe', 'bread 20', 'dirt 60', 'cobblestone 60']) await A.cmd(`give ${NAME} ${x}`); for (let k = 0; k < 31; k++) await A.cmd(`give ${NAME} ${k % 2 ? 'oak_sapling' : 'wheat_seeds'} 64`); await A.cmd(`gamemode survival ${NAME}`); await sleep(1000);
  for (let dy = -1; dy <= 2; dy++) console.log(`  dy ${dy}: chest column ${bot.blockAt(new Vec3(g.x + 1, g.y + dy, g.z))?.name}, bot column ${bot.blockAt(new Vec3(g.x, g.y + dy, g.z))?.name}`);
  const G = { x: g.x, y: g.y, z: g.z, dim: 'overworld', egg: 1, heads: 0, tries: 0 }, t0 = Date.now(); console.log(`  ${Math.round(Math.hypot(g.x - body.pos.x, g.z - body.pos.z))} blocks away, ${bot.inventory.emptySlotCount()} free slots`);
  let r; try { r = await sk.eggGrave(G); } catch (e) { r = e.message; }
  const ok = body.count('dragon_egg') === 1 && G.done; console.log(`${ok ? 'OK  ' : 'FAIL'} ${Math.round((Date.now() - t0) / 1000)} s: ${r}; sword ${body.count('diamond_sword')}, health ${Math.round(bot.health)}`);
  await A.cmd(`setblock ${g.x + 1} ${g.y} ${g.z} air`); await A.cmd('forceload remove 1920 1968 2100 2032'); await A.close(); process.exit(ok ? 0 : 1);
})().catch((e) => { console.log('failed', e); process.exit(3); });
