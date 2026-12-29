// Straight up through solid rock (the climb out of a mine): how often does the server put the bot back, and what does it hold there?
//   node tests/shared/setback_test.js [pickaxe] [rock] [blocks up] [place 0..9: several at once]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const A = await require('./arena').open('lab'), SPOT = Number(process.argv[5]) || 0, NAME = `SetbackBot${SPOT}`, PICK = process.argv[2] || 'diamond_pickaxe', ROCK = process.argv[3] || 'deepslate', UP = Number(process.argv[4]) || 25; A.now = 'flat';
  const Y = -55, X = 800 + 40 * SPOT, Z = 800;
  await A.cmd(`forceload add ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`); await sleep(1500);
  await A.cmd(`fill ${X - 6} ${Y - 3} ${Z - 6} ${X + 6} ${Y + UP + 8} ${Z + 6} ${ROCK}`); await A.cmd(`fill ${X} ${Y} ${Z} ${X} ${Y + 1} ${Z} air`);
  const { body, bot } = await A.join(NAME, { world: 'flat', at: [X + 0.5, Y, Z + 0.5] });
  await A.raw(`clear ${NAME}`); await A.raw(`give ${NAME} ${PICK}`); await A.raw(`give ${NAME} cobblestone 64`); await A.raw(`effect give ${NAME} saturation 120 1 true`); await sleep(1000);
  const sk = require('../../worlds/minecraft/skills')(body, (s) => { if (/climb|sync|kept/.test(s)) console.log('  ', s.slice(0, 160)); }, {}, () => {}, { botName: NAME });
  let n = 0, last = '-', lastAt = Date.now(), prev = null; const note = (s) => { last = s; lastAt = Date.now(); };
  bot.on('diggingCompleted', () => note('dig')); const place = bot.placeBlock.bind(bot); bot.placeBlock = async (...a) => { note(`place at y ${body.pos.y.toFixed(2)}`); return place(...a); };
  bot.on('physicsTick', () => { prev = bot.entity.position.clone(); });
  bot.on('forcedMove', async () => {
    const to = bot.entity.position.clone(), from = prev, why = last, ms = Date.now() - lastAt; if (++n > 14) return; const f = to.floored(), held = [];
    for (const dy of [-1, 0, 1, 2, 3]) { const r = await A.cmd(`execute if block ${f.x} ${f.y + dy} ${f.z} #minecraft:air`); held.push(/passed/i.test(r) ? '.' : '#'); }
    console.log(`   put back ${from ? `y ${from.y.toFixed(3)} > ${to.y.toFixed(3)}, side ${Math.hypot(from.x - to.x, from.z - to.z).toFixed(3)}` : ''}; ${ms} ms after ${why}; server column from y-1: ${held.join('')}`);
  });
  const t0 = Date.now(), y0 = body.pos.y; try { await Promise.race([sk.climbToward(X, Y + UP, Z), sleep(50000)]); } catch (e) { console.log('  ', e.message); }
  const s = (Date.now() - t0) / 1000; console.log(`${PICK} in ${ROCK}: up ${Math.round(body.pos.y - y0)} of ${UP - 1} in ${s.toFixed(0)} s, put back ${n} times, ${body.ended ? 'REJOINED' : 'stayed'}`);
  await A.cmd(`forceload remove ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`); await A.close(); process.exit(0);
})().catch((e) => { console.log('failed', e); process.exit(3); });
