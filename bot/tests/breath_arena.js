// A harming cloud laid under the bot on the private server, as the dragon's breath does: is it out, and at what cost? node tests/breath_arena.js [--off] [--log]
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const A = path.join(__dirname, '../arena'), LOUD = process.argv.includes('--log'), OFF = process.argv.includes('--off');
Object.assign(process.env, { MC_HOST: '127.0.0.1', MC_PORT: '25671', PLACED_FILE: path.join(A, 'placed.json') });
fs.writeFileSync(path.join(A, 'telemetry.json'), '{}');
require('../agent/telemetry').configure({ file: path.join(A, 'telemetry.json') }); // never the live bots' file
const { connect, Vec3, sleep } = require('../worlds/minecraft/body');
const srv = spawn(process.env.ARENA_JAVA || 'C:/Program Files/Java/jdk-26.0.2/bin/java.exe', ['-Xms400M', '-Xmx1100M', '-XX:+UseSerialGC', '-jar', 'paper-26.3-253.jar', 'nogui'], { cwd: A });
let out = ''; srv.stdout.on('data', (d) => { out = (out + d).slice(-20000); });
const cmd = (c) => srv.stdin.write(c + '\n'), IN = 'execute in minecraft:overworld run ', NAME = 'ArenaBot';
const stop = async (code) => { cmd('stop'); await sleep(6000); srv.kill(); process.exit(code); };
process.on('unhandledRejection', (e) => console.log('unhandled', e?.message));
const log = (s) => { if (LOUD || /breath|DIED/.test(s)) console.log('   ', s.trim().slice(0, 200)); };
(async () => {
  for (let i = 0; i < 180 && !/Done \(/.test(out); i++) await sleep(1000);
  if (!/Done \(/.test(out)) { console.log('server did not start', out.slice(-600)); return stop(3); }
  cmd('difficulty normal'); for (const g of ['spawn_mobs false', 'spawn_monsters false', 'immediate_respawn true']) cmd(`gamerule ${g}`);
  const body = await connect(NAME, log, { places: {}, lives: 1, danger: [], graveSeeded: true }), bot = body.bot, O = new Vec3(400, -20, 400), res = [];
  Object.defineProperty(body, 'dim', { get: () => 'the_end' }); /* the dodge works only there */
  const tryDo = async (f) => { try { return await f(); } catch (e) { log(`tryDo: ${e.message}`); } };
  const D = require('../worlds/minecraft/dragon')({ body, log, mem: {}, save() {}, tryDo });
  const fill = (a, b, k) => cmd(`${IN}fill ${a.x} ${a.y} ${a.z} ${b.x} ${b.y} ${b.z} minecraft:${k} strict`);
  cmd(`${IN}forceload add 384 384 415 415`); await sleep(3000);
  for (const [name, half] of [['open floor', 14], ['on a small platform', 1]]) {
    cmd(`${IN}kill @e[type=!player]`); cmd(`gamemode creative ${NAME}`); body.cancelled = null;
    fill(O.offset(-15, -8, -15), O.offset(15, 10, 15), 'air'); fill(O.offset(-half, -1, -half), O.offset(half, -1, half), 'end_stone');
    cmd(`${IN}tp ${NAME} ${O.x + 0.5} ${O.y} ${O.z + 0.5}`); cmd(`clear ${NAME}`); cmd(`give ${NAME} cobblestone 64`); cmd(`effect give ${NAME} minecraft:instant_health 1 5`); await sleep(2500);
    cmd(`gamemode survival ${NAME}`); await sleep(1500); body.mark = body.deaths;
    let dead = false; const d = () => { dead = true; }; bot.on('death', d); const h0 = bot.health, t0 = Date.now(); let low = h0;
    const guard = OFF ? null : setInterval(() => D.outOfCloud().catch((e) => log(e.message)), 150);
    cmd(`${IN}summon area_effect_cloud ${O.x + 0.5} ${O.y} ${O.z + 0.5} {Radius:4f,Duration:300,WaitTime:0,ReapplicationDelay:20,potion_contents:{potion:"minecraft:harming"}}`);
    while (Date.now() - t0 < 9000 && !dead) { low = Math.min(low, bot.health); await sleep(100); }
    clearInterval(guard); bot.removeListener('death', d); const ok = !dead && low >= 10; res.push(ok);
    console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}: health ${Math.round(h0)}, lowest ${dead ? 'DIED' : Math.round(low)}, ended at ${body.pos.floored()}`); await sleep(1500);
  }
  { /* the bridge from the End platform, a cloud laid at its feet every 9 s, growing as the dragon's do */
    cmd(`${IN}kill @e[type=!player]`); cmd(`gamemode creative ${NAME}`); for (const x of [96, 64, 32]) cmd(`${IN}forceload add ${x - 32} -16 ${x + 15} 16`); await sleep(1500);
    for (let x = 20; x < 110; x += 30) fill(new Vec3(x, 40, -12), new Vec3(x + 29, 75, 12), 'air');
    fill(new Vec3(98, 48, -2), new Vec3(102, 48, 2), 'obsidian'); fill(new Vec3(20, 48, -12), new Vec3(50, 50, 12), 'end_stone');
    cmd(`${IN}tp ${NAME} 100.5 49 0.5`); cmd(`clear ${NAME}`); cmd(`give ${NAME} cobblestone 192`); cmd(`give ${NAME} bread 32`); cmd(`give ${NAME} diamond_pickaxe`); cmd(`effect give ${NAME} minecraft:instant_health 1 5`); await sleep(3000);
    cmd(`gamemode survival ${NAME}`); await sleep(1500); body.mark = body.deaths;
    let dead = false; const d = () => { dead = true; }; bot.on('death', d); const h0 = bot.health, t0 = Date.now(); let low = h0, n = 0, how = 'there';
    const guard = OFF ? null : setInterval(() => D.outOfCloud().catch((e) => log(e.message)), 150);
    const rain = setInterval(() => { if (dead || body.pos.x < 56) return; n++; cmd(`${IN}summon area_effect_cloud ${(body.pos.x - 2).toFixed(1)} ${body.pos.y.toFixed(1)} 0.5 {Radius:3f,RadiusPerTick:0.0067f,Duration:600,WaitTime:0,ReapplicationDelay:20,potion_contents:{potion:"minecraft:harming"}}`); }, 9000);
    const watch = setInterval(() => { low = Math.min(low, bot.health); }, 100);
    try { await D.leavePlatform(); } catch (e) { how = e.message; }
    for (const i of [guard, rain, watch]) clearInterval(i); bot.removeListener('death', d); const ok = !dead && /there/.test(how); res.push(ok);
    console.log(`${ok ? 'OK  ' : 'FAIL'} bridge under fire: health ${Math.round(h0)}, lowest ${dead ? 'DIED' : Math.round(low)}, ${n} clouds, ${Math.round((Date.now() - t0) / 1000)} s, ${how}, ended at ${body.pos.floored()}`);
  }
  console.log(`TOTAL ${res.filter(Boolean).length} of ${res.length}`); await stop(res.every(Boolean) ? 0 : 1);
})().catch(async (e) => { console.log('failed', e); await stop(3); });
