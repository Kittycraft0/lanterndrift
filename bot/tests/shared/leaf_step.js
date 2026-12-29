// One step up with leaves about the head: every place of the leaves, tool or none, middle of the cell or its edge. node tests/shared/leaf_step.js [--slot=0..2] [--only=text] [--log]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const arg = (k, d) => process.argv.find((x) => x.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d, SLOT = Number(arg('slot', 0)), ONLY = arg('only', ''), LOUD = process.argv.includes('--log');
  const A = await require('./arena').open('lab'), NAME = `Leafy${SLOT}`; A.now = 'flat';
  const { goals } = require('../../worlds/minecraft/body'), X = 600 + SLOT * 40, Y = 100, Z = 600;
  await A.cmd(`forceload add ${X - 8} ${Z - 8} ${X + 16} ${Z + 8}`); await sleep(1500);
  let lines = []; const { body, bot } = await A.join(NAME, { world: 'flat', at: [X + 0.5, Y, Z + 0.5], mode: 'creative', log: (s) => { lines.push(s); if (LOUD) console.log('     ', s.slice(0, 260)); } }); await sleep(1000);
  /* leaves: cells relative to the bot's feet; +x is the way up */
  const row = (y, x0, x1, z0, z1) => { const r = []; for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) r.push([x, y, z]); return r; };
  const layouts = { over: [[0, 2, 0]], front: [[1, 2, 0]], both: [[0, 2, 0], [1, 2, 0]], face: [[1, 1, 0]], side: [[0, 2, 1]], sides: [[0, 2, 1], [0, 2, -1]], behind: [[-1, 2, 0]], corner: [[1, 2, 1]], roof: row(2, -2, 3, -2, 2), thick: [...row(2, -2, 3, -2, 2), ...row(3, -2, 3, -2, 2)], ring: row(2, -1, 1, -1, 1).filter(([x, , z]) => x || z), tunnel: [...row(2, -2, 3, -1, 1), ...row(1, -2, 3, -1, -1), ...row(1, -2, 3, 1, 1), ...row(0, -2, 0, 1, 1), ...row(0, -2, 0, -1, -1)] };
  /* fall: the route is planned in the air one block too high, as after a slip; high: the ledge is two up, planned from its own height */
  layouts.high = [];
  const spots = { mid: [0.5, 0.5], edge: [0.5, 0.78], back: [0.22, 0.22], fall: [0.6, 0.5, 1] }, kits = { tools: ['stone_axe', 'stone_pickaxe', 'cobblestone 32'], bare: ['wheat_seeds 8'] };
  let bad = 0, n = 0;
  for (const [kit, gear] of Object.entries(kits)) for (const [ln, cells] of Object.entries(layouts)) for (const [sn, [ox, oz, up = 0]] of Object.entries(spots)) {
    const name = `${ln}/${sn}/${kit}`; if (ln === 'high' && (!up || kit === 'bare')) continue; const H = ln === 'high' ? 2 : 1, rise = up ? H : 0; if (ONLY && !name.includes(ONLY)) continue; if (!ONLY && n++ % 3 !== SLOT) continue;
    body.movedByTest = Date.now() + 3e6;
    await A.cmd(`gamemode spectator ${NAME}`); await A.cmd(`fill ${X - 6} ${Y - 1} ${Z - 6} ${X + 12} ${Y + 6} ${Z + 6} air`); await A.cmd(`fill ${X - 4} ${Y - 1} ${Z - 4} ${X + 8} ${Y - 1} ${Z + 4} stone`); await A.cmd(`fill ${X + 1} ${Y} ${Z - 4} ${X + 8} ${Y + H - 1} ${Z + 4} stone`);
    for (const [x, y, z] of cells) await A.cmd(`setblock ${X + x} ${Y + y} ${Z + z} oak_leaves[persistent=true]`);
    await A.cmd(`clear ${NAME}`); for (const g of gear) await A.cmd(`give ${NAME} ${g}`);
    await A.cmd(`tp ${NAME} ${X + ox} ${Y} ${Z + oz} -90 0`); await sleep(500); await A.cmd(`gamemode survival ${NAME}`); await sleep(500); bot.pathfinder.movements?.badSteps?.clear?.(); lines = [];
    if (LOUD) console.log('      start', body.pos.toString(), bot.game.gameMode, 'health', bot.health);
    if (rise) { A.cmd(`tp ${NAME} ${X + ox} ${Y + rise} ${Z + oz} -90 0`); for (let k = 0; k < 100 && body.pos.y < Y + rise - 0.3; k++) await sleep(5); }
    const t0 = Date.now(); let err = ''; try { await body.goto(new goals.GoalBlock(X + 4, Y + H, Z), 20000); } catch (e) { err = e.message; }
    const s = (Date.now() - t0) / 1000, there = Math.abs(body.pos.x - X - 4.5) < 0.9 && Math.abs(body.pos.y - Y - H) < 0.6, steps = lines.filter((l) => /bad step|stuck|nowhere|no path/i.test(l)).length, ok = there && !steps && s < (H > 1 ? 9 : 6); if (!ok) bad++;
    console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}: ${s.toFixed(1)} s, ${there ? 'there' : `at ${(body.pos.x - X).toFixed(2)},${(body.pos.y - Y).toFixed(2)},${(body.pos.z - Z).toFixed(2)}`}${steps ? `, ${steps} stuck lines: ${lines.find((l) => /bad step|stuck|nowhere|no path/i.test(l)).slice(0, 170)}` : ''}${err ? `; ${err.slice(0, 80)}` : ''}`);
  }
  console.log(`TOTAL ${bad} failed`); await A.cmd(`forceload remove ${X - 8} ${Z - 8} ${X + 16} ${Z + 8}`); await A.close(); process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('failed', e); process.exit(3); });
