// Ten obsidian from a lava pool far below: down to it, water over it, mined. node tests/shared/obsidian_test.js [seconds] [depth, 102 for the shaft] [--log]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const A = await require('./arena').open('lab'), NAME = 'ObsidianBot', LOUD = process.argv.includes("--log"), SECS = Number(process.argv[2]) || 240; A.now = 'flat';
  const X = 1600, Z = 800, Y = 60, D = Number(process.argv[3]) || 26; await A.cmd(`forceload add ${X - 24} ${Z - 24} ${X + 24} ${Z + 24}`); await sleep(2000);
  const box = (y0, y1, b) => A.cmd(`fill ${X - 20} ${y0} ${Z - 20} ${X + 20} ${y1} ${Z + 20} ${b}`);
  for (let y = Y - D - 6; y < Y; y += 12) await box(y, Math.min(Y - 1, y + 11), 'stone');
  await A.cmd(`fill ${X + 4} ${Y - D} ${Z - 5} ${X + 12} ${Y - D + 4} ${Z + 5} air`); await A.cmd(`fill ${X + 7} ${Y - D - 1} ${Z - 3} ${X + 11} ${Y - D - 1} ${Z + 3} lava`); /* a cave with a pool one deep */
  await A.cmd(`setblock ${X - 4} ${Y - 1} ${Z} water`); await A.cmd(`setblock ${X - 3} ${Y - 1} ${Z} water`); await A.cmd(`setblock ${X - 4} ${Y - 1} ${Z + 1} water`); await A.cmd(`setblock ${X - 3} ${Y - 1} ${Z + 1} water`);
  const { body, bot } = await A.join(NAME, { world: 'flat', at: [X + 0.5, Y, Z + 0.5] }); await A.raw(`clear ${NAME}`);
  for (const g of ['diamond_pickaxe', 'bucket 2', 'cobblestone 64', 'bread 16', 'torch 16', 'iron_sword']) await A.raw(`give ${NAME} ${g}`); await sleep(1000);
  const t0 = Date.now(), sk = require('../../worlds/minecraft/skills')(body, (s) => { if (LOUD || /obsid|bucket|pool/.test(s)) console.log(`   ${Math.round((Date.now() - t0) / 1000)}s ${s.slice(0, 170)}`); }, {}, () => {}, { botName: NAME });
  if (D > 60) { const run = require('../../worlds/minecraft/speedrun')(body, sk, console.log, {}, () => {}, { botName: NAME }); sk.setShaft((y, u) => run.digDown(y, u)); }
  let how = 'done'; try { await Promise.race([sk.obtain('obsidian', 10), sleep(SECS * 1000).then(() => { throw new Error("out of time"); })]); } catch (e) { how = e.message; }
  const n = body.count('obsidian'); console.log(`${n >= 10 ? 'OK  ' : 'FAIL'} ${n} obsidian in ${Math.round((Date.now() - t0) / 1000)} s: ${how}; health ${Math.round(bot.health)}, y ${Math.round(body.pos.y)}`);
  for (let y = Y - D - 6; y < Y; y += 12) await box(y, Math.min(Y - 1, y + 11), 'air'); await A.cmd(`forceload remove ${X - 24} ${Z - 24} ${X + 24} ${Z + 24}`); await A.close(); process.exit(n >= 10 ? 0 : 1);
})().catch((e) => { console.log('failed', e); process.exit(3); });
