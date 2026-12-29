// Private hard-mode overworld trials for three phantoms and two zombies.
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const A = path.join(__dirname, '../arena'), ROUNDS = +(process.argv.find((a) => /^\d+$/.test(a)) || 6);
Object.assign(process.env, { MC_HOST: '127.0.0.1', MC_PORT: '25671', PLACED_FILE: path.join(A, 'placed.json') });
fs.writeFileSync(path.join(A, 'telemetry.json'), '{}');
require('../agent/telemetry').configure({ file: path.join(A, 'telemetry.json') });
const { connect, Vec3, sleep } = require('../worlds/minecraft/body');
const srv = spawn(process.env.ARENA_JAVA || 'C:/Program Files/Java/jdk-26.0.2/bin/java.exe', ['-Xms400M', '-Xmx1100M', '-XX:+UseSerialGC', '-jar', 'paper-26.3-253.jar', 'nogui'], { cwd: A });
let out = ''; srv.stdout.on('data', (d) => { out = (out + d).slice(-20000); });
const cmd = (c) => srv.stdin.write(c + '\n'), NAME = 'ArenaBot', O = new Vec3(400, 70, 400);
const stop = async (code) => { cmd('stop'); await sleep(6000); srv.kill(); process.exit(code); };
(async () => {
  for (let i = 0; i < 180 && !/Done \(/.test(out); i++) await sleep(1000);
  if (!/Done \(/.test(out)) { console.log('server did not start', out.slice(-600)); return stop(3); }
  cmd('difficulty hard'); cmd('gamerule doMobSpawning false'); cmd('gamerule doDaylightCycle false'); cmd('time set midnight'); cmd('weather clear'); cmd('gamerule doImmediateRespawn true');
  const body = await connect(NAME, (s) => { if (/reflex:|walled in|phantom|zombie|struck back|hurt while sealed/.test(s)) console.log(' ', s.trim().slice(0, 180)); }, { places: {}, lives: 1 });
  const bot = body.bot, results = [];
  cmd(`fill 392 69 392 408 69 408 minecraft:grass_block`); cmd(`fill 392 70 392 408 82 408 minecraft:air`); await sleep(1200);
  for (let r = 0; r < ROUNDS; r++) {
    cmd(`kill @e[type=!player]`); cmd(`clear ${NAME}`); cmd(`give ${NAME} minecraft:iron_helmet`); cmd(`give ${NAME} minecraft:iron_chestplate`); cmd(`give ${NAME} minecraft:iron_leggings`); cmd(`give ${NAME} minecraft:golden_boots`); cmd(`give ${NAME} minecraft:shield`); cmd(`give ${NAME} minecraft:diamond_sword`); cmd(`give ${NAME} minecraft:bread 8`); cmd(`give ${NAME} minecraft:dirt 245`); cmd(`effect give ${NAME} minecraft:instant_health 1 5`); cmd(`effect give ${NAME} minecraft:saturation 1 0`);
    cmd(`tp ${NAME} 400.5 70 400.5`); cmd(`effect give ${NAME} minecraft:instant_health 1 5`); cmd(`effect give ${NAME} minecraft:saturation 1 20`); await sleep(1200); await body.wearBest().catch(() => {}); console.log('  worn:', body.armor().join(' '), '| off hand', bot.inventory.slots[45]?.name || 'empty'); cmd(`fill 392 70 392 408 82 408 minecraft:air`); cmd(`fill 392 69 392 408 69 408 minecraft:grass_block`); await sleep(500); cmd(`summon minecraft:phantom 402 75 400 {Size:0}`); cmd(`summon minecraft:phantom 398 76 401 {Size:0}`); cmd(`summon minecraft:phantom 400 77 397 {Size:0}`); cmd(`summon minecraft:zombie 402 70 402`); cmd(`summon minecraft:zombie 398 70 398`); await sleep(1500);
    body.cancelled = null; body.mark = body.deaths; bot.health = 20; let dead = false; const d = () => { dead = true; }; bot.on('death', d); const h0 = bot.health, t = Date.now();
    while (Date.now() - t < 40000 && bot.health > 0 && !dead && Object.values(bot.entities).some((e) => /^(phantom|zombie)$/.test(e.name || ''))) await sleep(250);
    bot.removeListener('death', d); const left = Object.values(bot.entities).filter((e) => /^(phantom|zombie)$/.test(e.name || '')).length, hp = dead ? 0 : Math.max(0, bot.health); results.push({ ok: !dead && left === 0, hp, left, dead }); console.log(`RUN ${r + 1}: ${dead ? 'DEAD' : 'alive'} hp ${h0}->${hp}, mobs left ${left}`); await sleep(900);
  }
  const ok = results.filter((x) => x.ok).length, avg = results.reduce((a, x) => a + (20 - x.hp), 0) / results.length; console.log(`TOTAL ${ok} of ${results.length}; mean health lost ${avg.toFixed(1)}; deaths ${results.filter((x) => x.dead).length}`); await stop(ok >= Math.ceil(results.length * 5 / 6) && avg < 10 ? 0 : 1);
})().catch(async (e) => { console.log('failed', e); await stop(3); });
