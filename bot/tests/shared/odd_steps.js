// Steps that fail most in the live logs, each built small: off a chest, down through water, down through its own floor. node tests/shared/odd_steps.js [--slot=0..2] [--only=text] [--log]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const arg = (k, d) => process.argv.find((x) => x.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d, SLOT = Number(arg('slot', 0)), ONLY = arg('only', ''), LOUD = process.argv.includes('--log');
  const A = await require('./arena').open('lab'), NAME = `Oddy${SLOT}`; A.now = 'flat';
  const { goals } = require('../../worlds/minecraft/body'), X = 600 + SLOT * 40, Y = 100, Z = 700;
  await A.cmd(`forceload add ${X - 8} ${Z - 8} ${X + 16} ${Z + 8}`); await sleep(1500);
  let lines = []; const { body, bot } = await A.join(NAME, { world: 'flat', at: [X + 0.5, Y, Z + 0.5], mode: 'spectator', log: (s) => { lines.push(s); if (LOUD) console.log('     ', s.slice(0, 300)); } }); await sleep(1000); body.movedByTest = Date.now() + 3e6;
  const box = (a, b, n) => `fill ${X + a[0]} ${Y + a[1]} ${Z + a[2]} ${X + b[0]} ${Y + b[1]} ${Z + b[2]} ${n}`, one = (p, n) => `setblock ${X + p[0]} ${Y + p[1]} ${Z + p[2]} ${n}`;
  /* start and goal relative to X, Y, Z; the ground (stone) is y -8 to -1 */
  const onto = (n, h) => ({ cmds: [box([1, 0, -3], [6, 0, 3], 'stone'), one([0, 0, 0], n)], at: [0.5, h, 0.5], goal: [3, 1, 0], s: 4 });
  const well = (depth, fill, open) => ({ cmds: [box([1, -depth, 0], [1, -1, 0], 'air'), box([2, -depth, 0], [5, 1 - depth, 0], 'air'), ...fill(depth), ...(open || [])], at: [0.5, 0, 0.5], goal: [4, -depth, 0], s: 3 + depth * 1.6 });
  const cases = {
    'chest to block': onto('chest', 0.875), 'chest to block, off centre': { ...onto('chest', 0.875), at: [0.3, 0.875, 0.7] }, 'farmland to block': onto('farmland[moisture=7]', 0.9375), 'slab to block': onto('stone_slab', 0.5),
    'chest under a roof': { cmds: [...onto('chest', 0.875).cmds, box([-1, 3, -1], [6, 3, 1], 'stone')], at: [0.5, 0.875, 0.5], goal: [3, 1, 0], s: 4 },
    'chest, table beside': { cmds: [...onto('chest', 0.875).cmds, one([-1, 0, 0], 'cobblestone'), one([-1, 1, 0], 'cobblestone'), one([0, 0, 1], 'water')], at: [0.5, 0.875, 0.5], goal: [3, 1, 0], s: 4 },
    'chest full of water': { ...onto('chest[waterlogged=true]', 0.875), s: 4 }, 'long dive 7': well(7, () => [one([1, -1, 0], 'water')]), 'no way out below': { cmds: [box([1, -8, 0], [1, -1, 0], 'water'), one([0, -8, 0], 'air')], at: [1.5, -7, 0.5], goal: [-3, 0, 0], s: 16, air: true },
    'up a waterfall 5': { cmds: [box([1, -5, 0], [1, -1, 0], 'air'), one([1, -1, 0], 'water')], at: [1.5, -5, 0.5], goal: [-3, 0, 0], s: 11 }, 'up from the foot 6': { cmds: [box([1, -6, 0], [1, -1, 0], 'water'), box([2, -6, 0], [4, -5, 0], 'air')], at: [3.5, -6, 0.5], goal: [-3, 0, 0], s: 13, air: true, known: true /* digs its way up beside the water */ }, 'deep pool 7': { cmds: [box([1, -7, -2], [5, -1, 2], 'water')], at: [2.5, -6, 0.5], goal: [-3, 0, 0], s: 11, air: true /* six blocks under: the air reflex may lead the way up */ },
    'dry shaft 3': well(3, () => []), 'water shaft 4': well(4, (d) => [box([1, -d, 0], [1, -1, 0], 'water')]), 'waterfall 5': well(5, () => [one([1, -1, 0], 'water')]), 'water shaft 6': well(6, (d) => [box([1, -d, 0], [1, -1, 0], 'water')]),
    'on the water': { ...well(5, (d) => [box([1, -d, 0], [1, -1, 0], 'water')]), at: [1.5, -0.4, 0.5] }, 'in the waterfall': { ...well(5, () => [one([1, -1, 0], 'water')]), at: [1.5, -1, 0.5] },
    'through the floor 1': { cmds: [box([-2, -4, -1], [5, -2, 1], 'air')], at: [0.5, 0, 0.5], goal: [0, -4, 0], s: 7 }, 'through the floor, off centre': { cmds: [box([-2, -4, -1], [5, -2, 1], 'air')], at: [0.95, 0, 0.5], goal: [0, -4, 0], s: 7 },
  };
  let bad = 0, n = 0;
  for (const [name, c] of Object.entries(cases)) {
    if (ONLY ? !name.includes(ONLY) : n++ % 3 !== SLOT) continue;
    await A.cmd(`gamemode spectator ${NAME}`); await A.cmd(box([-6, 0, -6], [12, 6, 6], 'air')); await A.cmd(box([-6, -8, -6], [12, -1, 6], 'stone')); for (const q of c.cmds) await A.cmd(q);
    if (c.cmds.some((q) => q.endsWith(' water'))) await sleep(2800); /* until it has run down */
    await A.cmd(`clear ${NAME}`); for (const g of ['stone_pickaxe', 'stone_axe', 'cobblestone 32']) await A.cmd(`give ${NAME} ${g}`);
    await A.cmd(`tp ${NAME} ${X + c.at[0]} ${Y + c.at[1]} ${Z + c.at[2]} -90 0`); await sleep(400); await A.cmd(`gamemode survival ${NAME}`); await A.cmd(`effect give ${NAME} instant_health 1 5`); await sleep(500); bot.pathfinder.movements?.badSteps?.clear?.(); lines = [];
    const from = body.pos.clone(), t0 = Date.now(); let err = ''; const eye = LOUD ? setInterval(() => console.log(`      ${((Date.now() - t0) / 1000).toFixed(1)} at ${(body.pos.x - X).toFixed(2)},${(body.pos.y - Y).toFixed(2)},${(body.pos.z - Z).toFixed(2)} ground ${bot.entity.onGround} water ${bot.entity.isInWater} keys ${Object.keys(bot.controlState).filter((k) => bot.controlState[k]).join('+')}`), 300) : null;
    try { await body.goto(new goals.GoalBlock(X + c.goal[0], Y + c.goal[1], Z + c.goal[2]), 25000); } catch (e) { err = e.message; } clearInterval(eye);
    const s = (Date.now() - t0) / 1000, there = Math.abs(body.pos.x - X - c.goal[0] - 0.5) < 0.9 && Math.abs(body.pos.y - Y - c.goal[1]) < 1, hits = lines.filter((l) => (c.air ? /drown|died/i : /bad step|stuck|nowhere|no path|reflex/i).test(l)), ok = there && !hits.length && s < c.s; if (!ok && !c.known) bad++;
    console.log(`${ok ? 'OK  ' : c.known ? 'KNOWN' : 'FAIL'} ${name}: ${s.toFixed(1)} s of ${c.s.toFixed(1)}, ${there ? 'there' : `at ${(body.pos.x - X).toFixed(2)},${(body.pos.y - Y).toFixed(2)},${(body.pos.z - Z).toFixed(2)}`}${hits.length ? `, ${hits.length}: ${hits[0].trim().slice(0, 190)}` : ''}${err ? `; ${err.slice(0, 80)}` : ''}`);
  }
  console.log(`TOTAL ${bad} failed`); await A.cmd(`forceload remove ${X - 8} ${Z - 8} ${X + 16} ${Z + 8}`); await A.close(); process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('failed', e); process.exit(3); });
