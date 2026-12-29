// A dig the server refuses must come back in the bot's map; real digs must stay dug. node tests/shared/ghost_test.js
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const A = await require('./arena').open('lab'), NAME = 'GhostBot', X = 2000, Z = 800, Y = -55; A.now = 'flat'; let bad = 0;
  await A.cmd(`forceload add ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`); await sleep(1500); await A.cmd(`fill ${X - 6} ${Y - 3} ${Z - 6} ${X + 6} ${Y + 6} ${Z + 6} deepslate`); await A.cmd(`fill ${X - 1} ${Y} ${Z - 1} ${X + 1} ${Y + 2} ${Z + 1} air`);
  const { body, bot } = await A.join(NAME, { world: 'flat', at: [X + 0.5, Y, Z + 0.5] }); await A.raw(`clear ${NAME}`); await A.raw(`give ${NAME} diamond_pickaxe`); await A.raw(`give ${NAME} cobblestone 8`); await sleep(1000); await bot.equip(bot.inventory.items()[0], 'hand');
  const { Vec3 } = require('../../worlds/minecraft/body'), srv = async (p) => !/passed/i.test(await A.cmd(`execute if block ${p.x} ${p.y} ${p.z} air`)), real = bot.digTime;
  const walls = []; for (let d = -1; d <= 1; d++) for (const y of [0, 1]) for (const [x, z] of [[2, d], [-2, d], [d, 2], [d, -2]]) walls.push(new Vec3(X + x, Y + y, Z + z));
  let ghosts = 0, back = 0, right = 0; for (let i = 0; i < 18; i++) {
    const p = walls[i], short = i % 2 === 0; await bot.equip(bot.inventory.items().find((q) => q.name === 'diamond_pickaxe'), 'hand'); await sleep(150); bot.digTime = short ? () => 100 : real; await bot.dig(bot.blockAt(p), true); bot.digTime = real; if (short) { const c = bot.inventory.items().find((i) => i.name === 'cobblestone'); await bot.equip(c, 'hand'); } const at0 = body.solid(p); await sleep(1000); const here = body.solid(p), there = await srv(p);
    if (short && there) { ghosts++; if (here && !at0) back++; } if (here === there) right++; else { bad++; console.log(`   ${p}: bot sees ${here ? 'rock' : 'air'}, server has ${there ? 'rock' : 'air'}`); }
  }
  console.log(`${bad || !ghosts ? 'FAIL' : 'OK  '} ${ghosts} refused digs, ${back} put back, map right ${right} of 18`); await A.cmd(`forceload remove ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`); await A.close(); process.exit(bad || !ghosts ? 1 : 0);
})().catch((e) => { console.log('failed', e); process.exit(3); });
