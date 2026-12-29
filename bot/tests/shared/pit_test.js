// At the bottom of its own night hole, broken into a flooded pocket, a lake ahead: out over the rim and on? node tests/shared/pit_test.js [--old]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const A = await require('./arena').open('guard'), NAME = 'PitBot', X = 1400, Z = 1200, Y = 80; A.now = 'flat'; let bad = 0; const box = (a, b, c) => A.cmd(`fill ${X + a[0]} ${Y + a[1]} ${Z + a[2]} ${X + b[0]} ${Y + b[1]} ${Z + b[2]} ${c}`);
  await A.cmd(`forceload add ${X - 16} ${Z - 16} ${X + 48} ${Z + 16}`); await sleep(2000);
  const { body, bot } = await A.join(NAME, { world: 'flat', at: [X + 0.5, Y, Z + 0.5], mode: 'spectator' }), T = require('../../agent/telemetry'); const lines = []; body.movedByTest = Date.now() + 1e7; bot.tod = () => 1000;
  const sk = require('../../worlds/minecraft/skills')(body, (s) => { lines.push(s); console.log('    ', s.trim().slice(0, 170)); }, {}, () => {}, { botName: NAME });
  if (process.argv.includes('--old')) T.culled = ((f) => (k) => k === 'skill.outOfPit' || f(k))(T.culled);
  for (const [name, dig] of [['shaft', []], ['flooded pocket', [[[1, -6, 0], [2, -5, 1], 'water'], [[1, -8, 0], [1, -7, 0], 'water']]], ['wide pit', [[[-1, -5, -1], [1, -1, 1], 'air'], [[1, -6, -1], [1, -6, 1], 'water']]], ['lake without blocks', [[[0, -5, 0], [0, -1, 0], 'sandstone'], [[5, -7, -14], [30, -1, 14], 'water'], [[2, -6, 2], [4, -4, 4], 'water'], [[3, -3, 3], [3, -1, 3], 'air'], [[2, -5, -1], [3, -1, 1], 'water'], [[2, -1, -1], [3, -1, 1], 'air'], [[4, -5, 0], [5, -4, 0], 'water']]]]) {
    if (process.argv[2] && !process.argv[2].startsWith('--') && !name.includes(process.argv[2])) continue; const lake = name.startsWith('lake');
    await A.cmd(`gamemode spectator ${NAME}`); await A.cmd(`tp ${NAME} ${X + 0.5} ${Y + 12} ${Z + 0.5}`); await box([-14, -10, -14], [44, -1, 14], 'sandstone'); await box([-14, 0, -14], [44, 6, 14], 'air'); await box([5, -3, -14], [14, -1, 14], 'water'); await box([0, -5, 0], [0, -1, 0], 'air'); for (const [a, b, c] of dig) await box(a, b, c);
    await A.cmd(`clear ${NAME}`); for (const g of ['iron_pickaxe', 'bread 8', ...(lake ? [] : ['cobblestone 32'])]) await A.cmd(`give ${NAME} ${g}`); await A.cmd(`tp ${NAME} ${X + 0.5} ${lake ? Y : Y - 5} ${Z + 0.5}`); await A.cmd(`gamemode survival ${NAME}`); await sleep(1500); lines.length = 0;
    const t0 = Date.now(); let err = ''; try { await sk.walkOverland(X + 38, Z, 5, 60000); } catch (e) { err = e.message; } const s = Math.round((Date.now() - t0) / 1000), there = Math.hypot(body.pos.x - X - 38, body.pos.z - Z) < 8, ok = there && s < 50; if (!ok) bad++;
    console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}: ${s} s, at x+${Math.round(body.pos.x - X)} y${Math.round(body.pos.y - Y)}, health ${Math.round(bot.health)} ${err.slice(0, 80)}`);
  }
  await box([-14, -10, -14], [44, 6, 14], 'air'); await A.cmd(`forceload remove ${X - 16} ${Z - 16} ${X + 48} ${Z + 16}`); await A.close(); process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('failed', e); process.exit(3); });
