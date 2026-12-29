// The morning restock: out of a hole with 2 blocks left, blocks for the road out of its walls, and out again. node tests/shared/stock_test.js [rounds]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const A = await require('./arena').open('guard'), NAME = 'StockBot', N = Number(process.argv[2]) || 2; A.now = 'land'; const { goals } = require('../../worlds/minecraft/body'); let bad = 0;
  await A.cmd('forceload add 1968 1968 2032 2032'); await sleep(2500); const { body, bot } = await A.join(NAME, { world: 'land', at: [2000.5, 200, 2000.5], mode: 'creative', log: (s) => { if (/blocks for the road|died/.test(s)) console.log('  ', s.trim()); } });
  bot.tod = () => 1000; const sk = require('../../worlds/minecraft/skills')(body, (s) => { if (/blocks for the road/.test(s)) console.log('  ', s.trim()); }, { lives: 1 }, () => {}, { botName: NAME });
  for (let r = 0; r < N; r++) {
    body.movedByTest = Date.now() + 1e6; await A.cmd(`gamemode creative ${NAME}`); await A.cmd(`spreadplayers 2000 2000 0 28 false ${NAME}`); await sleep(2500); await A.cmd(`clear ${NAME}`); for (const g of ['stone_pickaxe 2', 'iron_shovel', 'dirt 2', 'bread 8']) await A.cmd(`give ${NAME} ${g}`); await A.cmd(`gamemode survival ${NAME}`); await sleep(800);
    const top = body.pos.y; for (let k = 0; k < 2; k++) { const u = body.at(body.pos.offset(0, -0.5, 0)); await bot.dig(u, true); await sleep(500); }
    { const c = body.pos.floored(), around = {}; for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) for (const y of [0, 1]) { const b = body.at(c.offset(x, y, z))?.name; around[b] = (around[b] || 0) + 1; } console.log(`   day ${body.isDay()}, pick ${body.best('pickaxe')?.name}, hostiles ${body.hostiles(8).map((h) => h.name)}, protected ${body.isProtected(c.offset(1, 0, 0))}, ${body.dim}, depth ${(top - body.pos.y).toFixed(1)}, around ${JSON.stringify(around)}`); }
    const t0 = Date.now(); await sk.stockFill(); const n = ['dirt', 'cobblestone', 'andesite', 'diorite', 'granite'].reduce((a, x) => a + body.count(x), 0), s = Math.round((Date.now() - t0) / 1000), p = body.pos.floored();
    let out = true; try { await body.goto(new goals.GoalNearXZ(p.x + 12, p.z, 3), 40000); } catch (e) { out = false; console.log('  ', e.message); }
    const ok = n >= 24 && s < 90 && out && bot.health >= 18; if (!ok) bad++; console.log(`${ok ? 'OK  ' : 'FAIL'} round ${r + 1}: ${n} blocks in ${s} s, out ${out}, health ${Math.round(bot.health)}, feet ${(body.pos.y - top).toFixed(0)} to the start`);
  }
  await A.cmd('forceload remove 1968 1968 2032 2032'); await A.close(); process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('failed', e); process.exit(3); });
