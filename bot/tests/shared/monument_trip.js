// The whole monument trip on natural land with the real walking code: travel, find rock, build, close, look from above, bring two heads. node tests/shared/monument_trip.js [blocks away] [--log]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const A = await require('./arena').open('guard'), NAME = 'MonumentBot', FAR = Number(process.argv[2]) || 450, LOUD = process.argv.includes('--log'); A.now = 'land';
  const X = 2000, Z = 2000; await A.cmd('gamerule spawn_mobs false'); await A.cmd(`forceload add ${X - 32} ${Z - 32} ${X + 32} ${Z + 32}`); await sleep(4000);
  const { body, bot } = await A.join(NAME, { world: 'land', at: [X + 0.5, 200, Z + 0.5], mode: 'creative' }); await A.cmd(`spreadplayers ${X} ${Z} 0 40 false ${NAME}`); await sleep(3000);
  await A.raw(`clear ${NAME}`); await A.raw(`gamemode survival ${NAME}`); const c = body.pos.floored(), mem = { lives: 1 }, t0 = Date.now(), T = () => `${((Date.now() - t0) / 60000).toFixed(1)} min`;
  for (const g of ['diamond_pickaxe', 'iron_pickaxe', 'iron_shovel', 'iron_sword', 'bread 48', 'torch 12', 'cobblestone 64', 'dirt 32', 'dragon_egg']) await A.raw(`give ${NAME} ${g}`); await sleep(1000);
  const log = (s) => { if (LOUD || /shrine|monument|long walk/.test(s)) console.log(`   ${T()} ${s.slice(0, 190)}`); };
  bot.tod = () => 3000; /* always day for this bot: the nights have a test of their own */
  const sk = require('../../worlds/minecraft/skills')(body, log, mem, () => {}, { botName: NAME }), shrine = require('../../worlds/minecraft/shrine')({ body, log, mem, craft: sk.craft, goTo: sk.goTo, toY: sk.toY });
  const say = (ok, what) => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${T()} ${what}; health ${Math.round(bot.health)}, at ${body.pos.floored()}`); return ok; }; let good = true;
  const opts = { farm: { x: c.x, z: c.z }, minDist: FAR, maxDist: FAR * 1.2 }, tick = setInterval(() => console.log(`   ${T()} at ${body.pos.floored()}`), 60000);
  const r = await shrine.raise(opts), s = shrine.state(); good &= say(r.eggPlaced && s.build.sealed && body.roof() === null, `build: ${JSON.stringify(r)}, closed ${s.build.sealed}, ${s.site ? Math.round(Math.hypot(s.site.x - c.x, s.site.z - c.z)) : '-'} from home`);
  if (r.eggPlaced) {
    await sk.goTo(s.site.x + 150, undefined, s.site.z).catch((e) => console.log('  ', e.message)); s.nextVisitAt = 0; const due = shrine.due(), v = await shrine.visit(); good &= say(due && v.loaded && v.eggOk && !v.breached, `visit: due ${due}, ${JSON.stringify(v)}`);
    await A.raw(`give ${NAME} dragon_head 2`); await sleep(800); const h = await shrine.raise(opts); good &= say(h.headsFilled === 2 && h.eggPlaced && s.build.sealed, `heads: ${JSON.stringify(h)}, closed ${s.build.sealed}`);
  }
  clearInterval(tick); console.log(good ? 'MONUMENT TRIP PASSED' : 'MONUMENT TRIP FAILED'); await A.cmd(`forceload remove ${X - 32} ${Z - 32} ${X + 32} ${Z + 32}`).catch(() => {}); await A.close(); process.exit(good ? 0 : 1);
})().catch((e) => { console.log('failed', e); process.exit(3); });
