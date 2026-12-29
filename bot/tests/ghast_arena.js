// Ghast fireballs struck back (aim.js) on the private server. node tests/ghast_arena.js [ghasts] [--gaze] [--log]
// Each ghast hangs 18 to 40 off; a round ends when it is dead or 45 s are up. --gaze: walks among calm endermen instead.
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const A = path.join(__dirname, '../arena'), N = +(process.argv.slice(2).find((a) => /^\d+$/.test(a)) || 6), LOUD = process.argv.includes('--log'), GAZE = process.argv.includes('--gaze');
Object.assign(process.env, { MC_HOST: '127.0.0.1', MC_PORT: '25671', PLACED_FILE: path.join(A, 'placed.json') });
fs.writeFileSync(path.join(A, 'telemetry.json'), '{}');
require('../agent/telemetry').configure({ file: path.join(A, 'telemetry.json') }); // never the live bots' file
const { connect, Vec3, sleep } = require('../worlds/minecraft/body'), { goals } = require('../worlds/minecraft/body');
const srv = spawn(process.env.ARENA_JAVA || 'C:/Program Files/Java/jdk-26.0.2/bin/java.exe', ['-Xms400M', '-Xmx1100M', '-XX:+UseSerialGC', '-jar', 'paper-26.3-253.jar', 'nogui'], { cwd: A });
let out = ''; srv.stdout.on('data', (d) => { out = (out + d).slice(-20000); });
const cmd = (c) => srv.stdin.write(c + '\n'), IN = 'execute in minecraft:the_nether run ', NAME = 'ArenaBot';
const stop = async (code) => { cmd('stop'); await sleep(6000); srv.kill(); process.exit(code); };
process.on('unhandledRejection', (e) => console.log('unhandled', e?.message));
const log = (s) => { if (LOUD || /fireball|aim:|DIED|hurt:/.test(s)) console.log('   ', s.trim().slice(0, 230)); };
(async () => {
  for (let i = 0; i < 180 && !/Done \(/.test(out); i++) await sleep(1000);
  cmd('difficulty hard'); for (const g of ['doMobSpawning', 'spawn_mobs', 'spawn_monsters']) cmd(`gamerule ${g} false`); cmd('gamerule doImmediateRespawn true'); cmd('gamerule immediate_respawn true');
  const mem = { places: {}, lives: 1, danger: [], graveSeeded: true }, body = await connect(NAME, log, mem), bot = body.bot, O = new Vec3(400, 70, 400), at = (x, y, z) => O.offset(x, y, z);
  const fill = (a, b, k) => cmd(`${IN}fill ${a.x} ${a.y} ${a.z} ${b.x} ${b.y} ${b.z} minecraft:${k} strict`), kit = () => { for (const [slot, item] of [['armor.head', 'iron_helmet'], ['armor.chest', 'iron_chestplate'], ['armor.legs', 'iron_leggings'], ['armor.feet', 'golden_boots']]) cmd(`item replace entity ${NAME} ${slot} with minecraft:${item}`); cmd(`give ${NAME} diamond_sword`); cmd(`effect give ${NAME} minecraft:instant_health 1 5`); cmd(`effect give ${NAME} minecraft:saturation 5 5`); };
  cmd(`gamemode creative ${NAME}`); cmd(`${IN}forceload add 352 352 447 447`); cmd(`${IN}tp ${NAME} ${O.x} 95 ${O.z}`); await sleep(9000);
  const ground = () => { for (const y of [0, 14]) for (const x of [-45, -15, 16]) for (const z of [-45, -15, 16]) fill(at(x, y, z), at(x + 29, y + 13, z + 29), 'air'); fill(at(-24, -2, -24), at(24, -1, 24), 'obsidian'); };
  ground(); await sleep(1500); cmd(`${IN}kill @e[type=!player]`); cmd(`clear ${NAME}`); kit(); cmd(`${IN}tp ${NAME} ${O.x + 0.5} ${O.y} ${O.z + 0.5}`); cmd(`gamemode survival ${NAME}`); await sleep(2500); body.noReflexFight = true;
  if (GAZE) {
    for (let i = 0; i < 12; i++) { const a = i * 0.52, r = 6 + (i % 4) * 4; cmd(`${IN}summon minecraft:enderman ${Math.round(O.x + Math.cos(a) * r)} ${O.y} ${Math.round(O.z + Math.sin(a) * r)}`); } await sleep(1500);
    let roused = new Set(), looked = new Set(); const t0 = Date.now(), w = setInterval(() => { for (const e of Object.values(bot.entities)) if (e.name === 'enderman') { if (e.metadata?.[17] === true) roused.add(e.id); if (e.metadata?.[18] === true) looked.add(e.id); } }, 50);
    for (let i = 0; Date.now() - t0 < 60000; i++) { const a = i * 2.2; try { await body.goto(new goals.GoalNear(O.x + Math.cos(a) * 16, O.y, O.z + Math.sin(a) * 16, 2), 9000); } catch (e) {} if (body.cancelled) body.cancelled = null; }
    clearInterval(w); console.log(`GAZE 60 s among 12 endermen: ${roused.size} roused, ${looked.size} looked at, health ${Math.round(bot.health)}`); return stop(roused.size ? 1 : 0);
  }
  let shots = 0, dead = 0, low = 20, deaths = 0; const seen = new Set(); bot.on('death', () => deaths++); bot.on('entitySpawn', (e) => { if (e.name === 'fireball' && !seen.has(e.id)) { seen.add(e.id); shots++; } });
  for (let r = 0; r < N; r++) {
    ground(); cmd(`effect give ${NAME} minecraft:instant_health 1 5`); cmd(`${IN}tp ${NAME} ${O.x + 0.5} ${O.y} ${O.z + 0.5}`); await sleep(1000); const a = r * 2.4, d = 22 + (r * 7) % 17, s0 = shots, h0 = bot.health;
    cmd(`${IN}summon minecraft:ghast ${Math.round(O.x + Math.cos(a) * d)} ${O.y + 6 + r % 3 * 5} ${Math.round(O.z + Math.sin(a) * d)} {Tags:["mine"]}`); await sleep(1200); const g = Object.values(bot.entities).find((e) => e.name === 'ghast'), t0 = Date.now(); let lo = 20;
    const tidy = setInterval(() => { cmd(`${IN}kill @e[type=minecraft:magma_cube]`); cmd(`${IN}execute as @e[type=minecraft:ghast,tag=!mine] run kill @s`); }, 2000);
    while (g && bot.entities[g.id] && !(Number(g.metadata?.[9]) <= 0) && Date.now() - t0 < 45000) { lo = Math.min(lo, bot.health); await sleep(100); }
    const ok = g && (!bot.entities[g.id] || Number(g.metadata?.[9]) <= 0); if (ok) dead++; low = Math.min(low, lo); console.log(`${ok ? 'OK  ' : 'FAIL'} ghast ${r + 1} at ${d}: ${ok ? 'dead' : 'alive'} after ${shots - s0} shots, ${Math.round((Date.now() - t0) / 1000)}s, health ${Math.round(h0)}, lowest ${Math.round(lo)}`); clearInterval(tidy); cmd(`${IN}kill @e[type=!player]`); await sleep(1200);
  }
  console.log(`TOTAL ${dead} of ${N} ghasts dead, ${shots} shots, ${deaths} deaths, lowest health ${Math.round(low)}`); console.log(require('fs').readFileSync(path.join(A, 'telemetry.json'), 'utf8').match(/"body\.deflect[^}]*\}/g)?.join('\n').slice(0, 900)); await stop(dead === N ? 0 : 1);
})().catch(async (e) => { console.log('failed', e); await stop(3); });
