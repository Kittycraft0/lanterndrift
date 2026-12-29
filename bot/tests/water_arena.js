// A lake 70 blocks across with no dry way round: walkOverland from bank to bank. node tests/water_arena.js [rounds] [--log]
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const A = path.join(__dirname, '../arena'), LOUD = process.argv.includes('--log');
Object.assign(process.env, { MC_HOST: '127.0.0.1', MC_PORT: '25671', PLACED_FILE: path.join(A, 'placed.json') });
fs.writeFileSync(path.join(A, 'telemetry.json'), '{}');
require('../agent/telemetry').configure({ file: path.join(A, 'telemetry.json') }); // never the live bots' file
const { connect, Vec3, sleep } = require('../worlds/minecraft/body'), makeSkills = require('../worlds/minecraft/skills');
const srv = spawn(process.env.ARENA_JAVA || 'C:/Program Files/Java/jdk-26.0.2/bin/java.exe', ['-Xms400M', '-Xmx1100M', '-XX:+UseSerialGC', '-jar', 'paper-26.3-253.jar', 'nogui'], { cwd: A });
let out = ''; srv.stdout.on('data', (d) => { out = (out + d).slice(-20000); });
const cmd = (c) => srv.stdin.write(c + '\n'), IN = 'execute in minecraft:overworld run ', NAME = 'ArenaBot';
const stop = async (code) => { cmd('stop'); await sleep(6000); srv.kill(); process.exit(code); };
process.on('unhandledRejection', (e) => console.log('unhandled', e?.message));
const log = (s) => { if (LOUD || /overland|DIED|air:/.test(s)) console.log('   ', s.trim().slice(0, 200)); };
(async () => {
  for (let i = 0; i < 180 && !/Done \(/.test(out); i++) await sleep(1000);
  if (!/Done \(/.test(out)) { console.log('server did not start', out.slice(-600)); return stop(3); }
  cmd('difficulty normal'); for (const g of ['doMobSpawning false', 'spawn_mobs false', 'spawn_monsters false', 'doImmediateRespawn true', 'immediate_respawn true']) cmd(`gamerule ${g}`);
  const mem = { places: {}, lives: 1, danger: [], graveSeeded: true }, body = await connect(NAME, log, mem), bot = body.bot, res = [], ROUNDS = +(process.argv.slice(2).find((a) => /^\d+$/.test(a)) || 2);
  const fill = (x1, y1, z1, x2, y2, z2, k) => { for (let x = x1; x <= x2; x += 60) cmd(`${IN}fill ${x} ${y1} ${z1} ${Math.min(x2, x + 59)} ${y2} ${z2} minecraft:${k} strict`); };
  cmd(`time set noon`); cmd(`gamerule doDaylightCycle false`); cmd(`gamerule advance_time false`); cmd(`gamemode creative ${NAME}`); cmd(`${IN}tp ${NAME} 410 160 395`); cmd(`${IN}forceload add 304 368 519 495`); await sleep(9000);
  fill(299, 146, 380, 521, 149, 490, 'stone'); fill(299, 150, 380, 521, 151, 399, 'stone'); fill(299, 150, 471, 521, 151, 490, 'stone'); fill(299, 150, 400, 299, 156, 470, 'stone'); fill(521, 150, 400, 521, 156, 470, 'stone');
  for (let r = 0; r < ROUNDS; r++) for (const [name, x1, x2] of [['straight across', 410, 410], ['across on the slant', 380, 420]]) {
    fill(300, 152, 380, 520, 157, 490, 'air'); fill(300, 147, 400, 520, 151, 470, 'water'); cmd(`gamemode creative ${NAME}`); cmd(`clear ${NAME}`); cmd(`give ${NAME} cobblestone 256`); cmd(`give ${NAME} iron_pickaxe`); cmd(`give ${NAME} bread 16`);
    cmd(`${IN}tp ${NAME} ${x1}.5 152 392.5`); cmd(`gamemode survival ${NAME}`); await sleep(4000); body.cancelled = null; body.mark = body.deaths;
    const sk = makeSkills(body, log, mem, () => {}, { botName: NAME }), t0 = Date.now(), tm = setTimeout(() => { body.cancelled = 'arena: time'; }, 200000); let how = 'ok', wet = 0; const w = setInterval(() => { if (bot.entity?.isInWater) wet += 0.1; }, 100);
    try { await sk.walkOverland(x2 + 0.5, 482.5, 5, 190000); } catch (e) { how = e.message.slice(0, 80); } clearTimeout(tm); clearInterval(w);
    const left = Math.hypot(x2 + 0.5 - body.pos.x, 482.5 - body.pos.z), ok = left <= 7, s = (Date.now() - t0) / 1000; res.push(ok);
    console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}: ${s.toFixed(0)}s, ${left.toFixed(0)} short, ${wet.toFixed(0)}s in the water, health ${Math.round(bot.health)}; ${how}`); await sleep(1000);
  }
  console.log(`TOTAL ${res.filter(Boolean).length} of ${res.length}`); await stop(res.every(Boolean) ? 0 : 1);
})().catch(async (e) => { console.log('failed', e); await stop(3); });
