// Rock set round the bot's head on the private server: is it out before it dies, with a mob beside it? node tests/bury_arena.js [--log]
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const A = path.join(__dirname, '../arena'), LOUD = process.argv.includes('--log');
Object.assign(process.env, { MC_HOST: '127.0.0.1', MC_PORT: '25671', PLACED_FILE: path.join(A, 'placed.json') });
fs.writeFileSync(path.join(A, 'telemetry.json'), '{}');
require('../agent/telemetry').configure({ file: path.join(A, 'telemetry.json') }); // never the live bots' file
const { connect, Vec3, sleep } = require('../worlds/minecraft/body');
const srv = spawn(process.env.ARENA_JAVA || 'C:/Program Files/Java/jdk-26.0.2/bin/java.exe', ['-Xms400M', '-Xmx1100M', '-XX:+UseSerialGC', '-jar', 'paper-26.3-253.jar', 'nogui'], { cwd: A });
let out = ''; srv.stdout.on('data', (d) => { out = (out + d).slice(-20000); });
const cmd = (c) => srv.stdin.write(c + '\n'), IN = 'execute in minecraft:overworld run ', NAME = 'ArenaBot';
const stop = async (code) => { cmd('stop'); await sleep(6000); srv.kill(); process.exit(code); };
process.on('unhandledRejection', (e) => console.log('unhandled', e?.message));
const log = (s) => { if (LOUD || /head in|DIED|walling|sealed/.test(s)) console.log('   ', s.trim().slice(0, 200)); };
(async () => {
  for (let i = 0; i < 180 && !/Done \(/.test(out); i++) await sleep(1000);
  if (!/Done \(/.test(out)) { console.log('server did not start', out.slice(-600)); return stop(3); }
  cmd('difficulty normal'); for (const g of ['doMobSpawning false', 'spawn_mobs false', 'spawn_monsters false', 'doImmediateRespawn true', 'immediate_respawn true']) cmd(`gamerule ${g}`);
  const body = await connect(NAME, log, { places: {}, lives: 1, danger: [], graveSeeded: true }), bot = body.bot, O = new Vec3(400, -20, 400), res = [];
  const fill = (a, b, k) => cmd(`${IN}fill ${a.x} ${a.y} ${a.z} ${b.x} ${b.y} ${b.z} minecraft:${k} strict`);
  cmd(`${IN}forceload add 384 384 415 415`); await sleep(3000);
  for (const [name, mobs, busy] of [['alone', 0, false], ['skeleton and zombie near', 1, false], ['eating in cover', 1, true]]) {
    cmd(`${IN}kill @e[type=!player]`); cmd(`gamemode creative ${NAME}`);
    fill(O.offset(-6, -4, -6), O.offset(6, 6, 6), 'deepslate'); fill(O, O.offset(0, 1, 0), 'air'); if (mobs) fill(O.offset(3, 0, 0), O.offset(4, 1, 0), 'air');
    cmd(`${IN}tp ${NAME} ${O.x + 0.5} ${O.y} ${O.z + 0.5}`); cmd(`clear ${NAME}`); cmd(`give ${NAME} iron_pickaxe`); cmd(`give ${NAME} bread 16`); cmd(`effect give ${NAME} minecraft:instant_health 1 5`); await sleep(2500);
    if (mobs) for (const m of ['skeleton', 'zombie']) cmd(`${IN}summon ${m} ${O.x + 3.5} ${O.y} ${O.z + 0.5}`);
    cmd(`gamemode survival ${NAME}`); await sleep(1500);
    let dead = false; const d = () => { dead = true; }; bot.on('death', d); const h0 = bot.health, t0 = Date.now();
    fill(O, O.offset(0, 1, 0), 'deepslate');
    const eat = busy && (async () => { while (Date.now() - t0 < 14000 && !dead) { await body.eatInCover().catch(() => {}); await sleep(300); } })();
    let low = h0; while (Date.now() - t0 < 14000 && !dead) { low = Math.min(low, bot.health); await sleep(100); }
    await eat; bot.removeListener('death', d); const inRock = body.solid(body.pos.offset(0, 1.62, 0)), ok = !dead && !inRock && low >= h0 - 8; res.push(ok);
    console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}: health ${Math.round(h0)}, lowest ${dead ? 'DIED' : Math.round(low)}, ${inRock ? 'still in rock' : 'out'}`); await sleep(1500);
  }
  console.log(`TOTAL ${res.filter(Boolean).length} of ${res.length}`); await stop(res.every(Boolean) ? 0 : 1);
})().catch(async (e) => { console.log('failed', e); await stop(3); });
