// Night overland walk with zombies, skeletons and a creeper. node tests/walk_mobs_arena.js [rounds] [--log]
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const A = path.join(__dirname, '../arena'), ROUNDS = +(process.argv.find((a) => /^\d+$/.test(a)) || 6), LOUD = process.argv.includes('--log');
Object.assign(process.env, { MC_HOST: '127.0.0.1', MC_PORT: '25671', PLACED_FILE: path.join(A, 'placed.json') });
fs.writeFileSync(path.join(A, 'telemetry.json'), '{}');
require('../agent/telemetry').configure({ file: path.join(A, 'telemetry.json') });
const { connect, Vec3, sleep } = require('../worlds/minecraft/body'), makeSkills = require('../worlds/minecraft/skills');
const srv = spawn(process.env.ARENA_JAVA || 'C:/Program Files/Java/jdk-26.0.2/bin/java.exe', ['-Xms400M', '-Xmx1100M', '-XX:+UseSerialGC', '-jar', 'paper-26.3-253.jar', 'nogui'], { cwd: A });
let out = ''; srv.stdout.on('data', (d) => { out = (out + d).slice(-20000); });
const cmd = (c) => srv.stdin.write(c + '\n'), NAME = 'ArenaBot', O = new Vec3(400, 70, 400);
const stop = async (code) => { cmd('stop'); await sleep(6000); srv.kill(); process.exit(code); };
process.on('unhandledRejection', (e) => console.log('unhandled', e?.message));
const log = (s) => { if (LOUD || /reflex:|hurt|DIED|ignoring|creeper|skeleton|zombie|night:/.test(s)) console.log('   ', s.trim().slice(0, 200)); };
(async () => {
  for (let i = 0; i < 180 && !/Done \(/.test(out); i++) await sleep(1000);
  if (!/Done \(/.test(out)) { console.log('server did not start', out.slice(-600)); return stop(3); }
  cmd('difficulty hard'); cmd('gamerule doMobSpawning false'); cmd('gamerule doDaylightCycle false'); cmd('time set midnight'); cmd('weather clear'); cmd('gamerule doImmediateRespawn true'); cmd('gamerule immediate_respawn true');
  const mem = { places: {}, lives: 1, danger: [], graveSeeded: true }, body = await connect(NAME, log, mem), bot = body.bot;
  const results = [];
  cmd(`fill 392 69 392 430 69 408 minecraft:grass_block`); cmd(`fill 392 70 392 430 82 408 minecraft:air`); await sleep(1200);
  for (let r = 0; r < ROUNDS; r++) {
    cmd(`kill @e[type=!player]`); cmd(`clear ${NAME}`);
    for (const it of ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'golden_boots', 'shield', 'diamond_sword', 'iron_pickaxe', 'bread 16', 'cobblestone 64', 'dirt 32']) cmd(`give ${NAME} minecraft:${it}`);
    cmd(`effect give ${NAME} minecraft:instant_health 1 5`); cmd(`effect give ${NAME} minecraft:saturation 1 0`);
    cmd(`tp ${NAME} 400.5 70 400.5`); await sleep(1200); await body.wearBest().catch(() => {});
    cmd(`fill 392 70 392 430 82 408 minecraft:air`); cmd(`fill 392 69 392 430 69 408 minecraft:grass_block`); await sleep(400);
    cmd(`summon minecraft:zombie 408 70 402`); cmd(`summon minecraft:zombie 412 70 398`);
    cmd(`summon minecraft:skeleton 416 70 403`); cmd(`summon minecraft:skeleton 418 70 397`);
    cmd(`summon minecraft:creeper 414 70 400`);
    await sleep(800);
    body.cancelled = null; body.mark = body.deaths; let dead = false, low = 20; const d = () => { dead = true; }; bot.on('death', d);
    const watch = setInterval(() => { if (bot.health > 0) low = Math.min(low, bot.health); }, 150);
    const sk = makeSkills(body, log, mem, () => {}, { botName: NAME }), t0 = Date.now();
    let how = '';
    try { await sk.walkOverland(424.5, 400.5, 3, 45000); how = `walked to ${body.pos.floored()}`; } catch (e) { how = e.message.slice(0, 80); }
    clearInterval(watch); bot.removeListener('death', d);
    const hp = dead ? 0 : Math.max(0, bot.health); if (!dead) low = Math.min(low, hp);
    const left = Object.values(bot.entities).filter((e) => /^(zombie|skeleton|creeper)$/.test(e.name || '')).length;
    const ok = !dead && low >= 10;
    results.push({ ok, hp, low, dead, left });
    console.log(`RUN ${r + 1}: ${dead ? 'DEAD' : 'alive'} hp 20->${Math.round(hp)} lowest ${Math.round(low)} mobs left ${left} ${how} in ${Math.round((Date.now() - t0) / 1000)}s`);
    await sleep(900);
  }
  const deaths = results.filter((x) => x.dead).length, below = results.filter((x) => x.low < 10).length, avgLow = results.reduce((a, x) => a + x.low, 0) / results.length, avgHp = results.reduce((a, x) => a + x.hp, 0) / results.length;
  console.log(`TOTAL ${results.filter((x) => x.ok).length} of ${results.length}; deaths ${deaths}; runs below 10 hp ${below}; mean lowest ${avgLow.toFixed(1)}; mean end hp ${avgHp.toFixed(1)}`);
  await stop(deaths === 0 && below <= 1 ? 0 : 1);
})().catch(async (e) => { console.log('failed', e); await stop(3); });
