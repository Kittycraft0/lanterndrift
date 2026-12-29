// The way into the monument alone: stairs down into a hill and up again, every step closed behind the bot. Several bots side by side. node tests/shared/stairs_test.js [bots] [depth] [--slot=0..3: another place, for a process of its own] [--log]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const A = await require('./arena').open('guard'), N = Number(process.argv[2]) || 3, D = Number(process.argv[3]) || 14, LOUD = process.argv.includes("--log"), SLOT = Number(process.argv.find((x) => x.startsWith("--slot="))?.slice(7)) || 0; A.now = 'land';
  const { Vec3 } = require('../../worlds/minecraft/body'); await A.cmd('gamerule spawn_mobs false');
  const one = async (n) => {
    const NAME = `Stairs${n + SLOT}`, [DX, DZ] = [[-70, -70], [70, 70], [-70, 70], [70, -70]][(n + SLOT) % 4], X = 2000 + DX, Z = 2000 + DZ, say = (s) => { if (LOUD || /shrine/.test(s)) console.log(`   ${NAME}: ${s.slice(0, 200)}`); };
    await A.cmd(`forceload add ${X - 32} ${Z - 32} ${X + 32} ${Z + 32}`); await sleep(5000);
    const { body, bot } = await A.join(NAME, { world: 'land', at: [X + 0.5, 200, Z + 0.5], mode: 'creative' }); for (let k = 0; k < 4 && (k === 0 || body.pos.y > 180); k++) { await A.cmd(`spreadplayers ${X} ${Z} 0 24 false ${NAME}`); await sleep(4000); }
    await A.raw(`clear ${NAME}`); await A.raw(`gamemode survival ${NAME}`); for (const g of ['diamond_pickaxe', 'iron_shovel', 'bread 16', 'cobblestone 64', 'dirt 32']) await A.raw(`give ${NAME} ${g}`); await sleep(1000);
    const shrine = require('../../worlds/minecraft/shrine')({ body, log: say, mem: { lives: 1 } }), c = body.pos.floored(); let route = null;
    for (let r = 0; r <= 6 && !route; r++) for (const [ox, oz] of [[0, 0], [r * 5, 0], [-r * 5, 0], [0, r * 5], [0, -r * 5]]) { route = shrine.planRoute({ x: c.x + ox, y: c.y - D, z: c.z + oz }, 4); if (route?.steps.length < D / 2) route = null; if (route) break; }
    if (!route) { console.log(`SKIP ${NAME}: no clean way in around ${c}`); return null; }
    let t = Date.now(); const down = await shrine.goDown(route), td = Math.round((Date.now() - t) / 1000); t = Date.now(); const up = down && await shrine.goUp(route); const tu = Math.round((Date.now() - t) / 1000); await sleep(800);
    const holes = []; for (const st of route.steps) for (const k of [-1, ...st.cells.map((q) => q.k)]) { const p = new Vec3(st.x, st.y + k, st.z); if (!body.solid(p)) holes.push(`${k}@${st.x},${st.y},${st.z}`); }
    const ok = down && up && !holes.length && body.roof() === null; console.log(`${ok ? 'OK  ' : 'FAIL'} ${NAME}: ${route.steps.length} steps, down ${down} ${td} s, up ${up} ${tu} s, ${holes.length} holes ${holes.slice(0, 4).join(' ')}, health ${Math.round(bot.health)}`);
    await A.cmd(`forceload remove ${X - 32} ${Z - 32} ${X + 32} ${Z + 32}`).catch(() => {}); return ok;
  };
  const res = await Promise.all(Array.from({ length: N }, (_, n) => sleep(n * 7000).then(() => one(n)).catch((e) => { console.log(`FAIL Stairs${n}: ${e.message}`); return false; })));
  const ran = res.filter((r) => r !== null); console.log(`TOTAL ${ran.filter(Boolean).length} of ${ran.length}`); await A.close(); process.exit(ran.length && ran.every(Boolean) ? 0 : 1);
})().catch((e) => { console.log('failed', e); process.exit(3); });
