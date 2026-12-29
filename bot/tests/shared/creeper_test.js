// One creeper walks up to a bot with sword, shield and armour: duel or run? node tests/shared/creeper_test.js [--run] [--bare] [rounds]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const RUN = process.argv.includes('--run'), BARE = process.argv.includes('--bare') /* iron sword and nothing else */, N = Number(process.argv.find((x) => /^\d+$/.test(x))) || 5, S = RUN ? 1 : BARE ? 2 : 0;
  const A = await require('./arena').open('guard'), NAME = `Boom${S}`, X = 1600 + S * 120, Y = 100, Z = 1600; A.now = 'flat';
  await A.cmd(`forceload add ${X - 32} ${Z - 32} ${X + 32} ${Z + 32}`); await sleep(2000); await A.cmd(`fill ${X - 30} ${Y - 1} ${Z - 30} ${X + 30} ${Y - 1} ${Z + 30} obsidian`); await A.cmd(`fill ${X - 30} ${Y} ${Z - 30} ${X + 30} ${Y + 1} ${Z + 30} air`);
  const { body, bot } = await A.join(NAME, { world: 'flat', at: [X + 0.5, Y, Z + 0.5], log: (s) => { if (/creeper|died|DIED/.test(s)) console.log('     ', s.trim().slice(0, 150)); } }); body.noDuel = RUN; body.movedByTest = Date.now() + 1e7;
  let ok = 0, lost = 0; const near = () => Object.values(bot.entities).find((e) => e.name === 'creeper' && e.position.distanceTo(bot.entity.position) < 60);
  for (let r = 1; r <= N; r++) {
    await A.cmd(`kill @e[type=creeper,x=${X},y=${Y},z=${Z},distance=..60]`); await A.cmd(`clear ${NAME}`); await A.cmd(`tp ${NAME} ${X + 0.5} ${Y} ${Z + 0.5}`); await A.cmd(`effect give ${NAME} instant_health 1 5`);
    if (!BARE) for (const [slot, it] of [['armor.head', 'iron_helmet'], ['armor.chest', 'iron_chestplate'], ['armor.legs', 'iron_leggings'], ['weapon.offhand', 'shield']]) await A.cmd(`item replace entity ${NAME} ${slot} with ${it}`); for (const g of [BARE ? 'iron_sword' : 'diamond_sword', 'bread 16']) await A.cmd(`give ${NAME} ${g}`);
    await sleep(1500); const a = r * 1.7; await A.cmd(`summon creeper ${(X + 0.5 + Math.cos(a) * 9).toFixed(1)} ${Y} ${(Z + 0.5 + Math.sin(a) * 9).toFixed(1)} {PersistenceRequired:1b}`); await sleep(400);
    const h0 = bot.health, t0 = Date.now(); let low = h0, dead = false; const die = () => { dead = true; }; bot.once('death', die); while (Date.now() - t0 < 25000 && !dead && near()) { low = Math.min(low, bot.health); await sleep(100); } await sleep(600); low = Math.min(low, bot.health); bot.removeListener('death', die);
    const gone = !near(), good = gone && !dead && h0 - low <= 6; if (good) ok++; lost += dead ? 20 : h0 - low; if (body.lastDuel) console.log(`      ${JSON.stringify(body.lastDuel)}`); console.log(`${good ? 'OK  ' : 'FAIL'} round ${r}: ${((Date.now() - t0) / 1000).toFixed(1)} s, health ${Math.round(h0)} -> ${dead ? 'dead' : low.toFixed(1)}, creeper ${gone ? 'gone' : 'still there'}`);
    if (dead) await sleep(2500);
  }
  console.log(`TOTAL ${RUN ? 'run' : 'duel'}: ${ok} of ${N}, ${(lost / N).toFixed(1)} health a round`); await A.cmd(`kill @e[type=creeper,x=${X},y=${Y},z=${Z},distance=..60]`); await A.cmd(`fill ${X - 30} ${Y - 1} ${Z - 30} ${X + 30} ${Y - 1} ${Z + 30} air`); await A.cmd(`forceload remove ${X - 32} ${Z - 32} ${X + 32} ${Z + 32}`); await A.close(); process.exit(0);
})().catch((e) => { console.log('failed', e); process.exit(3); });
