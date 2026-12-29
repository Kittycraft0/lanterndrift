// The careful mover (skills.js creep, reachPortal, fetchGraves) over lava on the private server. node tests/creep_arena.js [rounds] [--log]
// Scenes: the perch of life #735 (portal 8 off, 4 below), a portal above, a chest in the lava sea, rough random ground.
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const A = path.join(__dirname, '../arena'), ROUNDS = +(process.argv.slice(2).find((a) => /^\d+$/.test(a)) || 1), LOUD = process.argv.includes('--log');
Object.assign(process.env, { MC_HOST: '127.0.0.1', MC_PORT: '25671', PLACED_FILE: path.join(A, 'placed.json') });
fs.writeFileSync(path.join(A, 'telemetry.json'), '{}');
require('../agent/telemetry').configure({ file: path.join(A, 'telemetry.json') }); // never the live bots' file
const { connect, Vec3, sleep } = require('../worlds/minecraft/body'), makeSkills = require('../worlds/minecraft/skills');
const srv = spawn(process.env.ARENA_JAVA || 'C:/Program Files/Java/jdk-26.0.2/bin/java.exe', ['-Xms400M', '-Xmx1100M', '-XX:+UseSerialGC', '-jar', 'paper-26.3-253.jar', 'nogui'], { cwd: A });
let out = ''; srv.stdout.on('data', (d) => { out = (out + d).slice(-20000); });
const cmd = (c) => srv.stdin.write(c + '\n'), IN = 'execute in minecraft:the_nether run ', NAME = 'ArenaBot';
const stop = async (code) => { cmd('stop'); await sleep(6000); srv.kill(); process.exit(code); };
process.on('unhandledRejection', (e) => console.log('unhandled', e?.message));
const log = (s) => { if (LOUD || /creep|portal|step ended|grave|chest|DIED/.test(s)) console.log('   ', s.trim().slice(0, 230)); };
(async () => {
  for (let i = 0; i < 180 && !/Done \(/.test(out); i++) await sleep(1000);
  cmd('difficulty peaceful'); cmd('gamerule doMobSpawning false'); cmd('gamerule spawn_mobs false'); cmd('gamerule spawn_monsters false'); cmd('gamerule doImmediateRespawn true'); cmd('gamerule immediate_respawn true');
  const mem = { places: {}, lives: 1, danger: [], graveSeeded: true }, body = await connect(NAME, log, mem), bot = body.bot;
  const O = new Vec3(400, 70, 400), at = (x, y, z) => O.offset(x, y, z), res = [];
  const fill = (a, b, k) => cmd(`${IN}fill ${a.x} ${a.y} ${a.z} ${b.x} ${b.y} ${b.z} minecraft:${k} strict`), set = (p, k) => cmd(`${IN}setblock ${p.x} ${p.y} ${p.z} minecraft:${k} strict`);
  cmd(`gamemode creative ${NAME}`); cmd(`${IN}forceload add 384 384 447 447`); cmd(`${IN}fill ${O.x - 2} 94 ${O.z - 2} ${O.x + 2} 94 ${O.z + 2} minecraft:glass`); cmd(`${IN}tp ${NAME} ${O.x} 95 ${O.z}`); await sleep(9000);
  const portal = (p) => { fill(p.offset(0, -1, -1), p.offset(0, 3, 2), 'obsidian'); fill(p, p.offset(0, 2, 1), 'nether_portal[axis=z]'); };
  const seed0 = +(process.argv.find((x) => /^--seed=/.test(x))?.slice(7) || 1); let seed = seed0; const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const scenes = {
    'perch, portal 8 off 4 below': { start: [0, 0, 0], make() { set(at(0, -1, 0), 'netherrack'); portal(at(-8, -4, 0)); }, portal: [-8, -4, 0] },
    'portal 5 above in rock': { start: [0, 0, 0], make() { fill(at(-12, -6, -8), at(3, 12, 8), 'netherrack'); fill(at(0, 0, 0), at(0, 1, 0), 'air'); portal(at(-8, 5, 0)); }, portal: [-8, 5, 0] },
    'chest in the lava sea': { start: [0, 0, 0], make() { fill(at(-1, -1, -1), at(1, -1, 1), 'netherrack'); const g = at(-14, -10, 6); set(g, 'chest'); cmd(`${IN}item replace block ${g.x} ${g.y} ${g.z} container.3 with minecraft:blaze_rod 8`); }, grave: [-14, -10, 6] },
    'portal put out, one block gone': { start: [0, 0, 0], kit: [['obsidian', 11], ['iron_ingot', 3], ['flint', 2], ['crafting_table', 1]], make() { fill(at(-12, -1, -4), at(2, -1, 5), 'netherrack'); const p = at(-8, 0, 0); fill(p.offset(0, -1, -1), p.offset(0, 3, 2), 'obsidian'); fill(p, p.offset(0, 2, 1), 'air'); set(p.offset(0, 1, 2), 'air'); }, portal: [-8, 0, 0] },
    'portal gone, obsidian in the pack': { start: [0, 0, 0], kit: [['obsidian', 11], ['iron_ingot', 3], ['flint', 2], ['crafting_table', 1]], make() { fill(at(-12, -1, -6), at(4, -1, 7), 'netherrack'); }, portal: [-8, 0, 0] },
    'rough ground': { start: [0, 0, 0], make() { for (let i = 0; i < 90; i++) { const x = -18 + Math.floor(rnd() * 20), y = -8 + Math.floor(rnd() * 14), z = -9 + Math.floor(rnd() * 18); fill(at(x, y, z), at(x + 2, y + 1, z + 2), rnd() < 0.08 ? 'lava' : 'netherrack'); } fill(at(-1, 0, -1), at(1, 2, 1), 'air'); fill(at(-1, -1, -1), at(1, -1, 1), 'netherrack'); fill(at(-15, -3, -2), at(-13, 1, 3), 'air'); portal(at(-14, -2, 0)); }, portal: [-14, -2, 0] },
  };
  if (process.argv.includes('--stall')) setInterval(() => { const t = Date.now(); while (Date.now() - t < 350); }, 1700); // a busy process: it stops for 0.35 s now and then
  const only = process.argv.find((x) => /^--only=/.test(x))?.slice(7);
  for (let r = 0; r < ROUNDS; r++) for (const [name, s] of Object.entries(scenes)) {
    if (only && !name.includes(only)) continue; seed = (seed0 + r) * 7919;
    cmd(`gamemode creative ${NAME}`); cmd(`${IN}tp ${NAME} ${O.x + 0.5} 95 ${O.z + 0.5}`); await sleep(3000); // on a platform above, or it falls into the lava while the scene is built
    for (const y of [-14, 0, 14]) fill(at(-22, y, -14), at(12, Math.min(y + 13, 18), 14), 'air'); fill(at(-22, -14, -14), at(12, -10, 14), 'lava'); await sleep(600); s.make(); await sleep(600);
    cmd(`${IN}kill @e[type=!player]`); cmd(`clear ${NAME}`); for (const [i, n] of [['diamond_pickaxe', 1], ['netherrack', 128], ['bread', 8], ...(s.kit || [])]) cmd(`give ${NAME} ${i} ${n}`); cmd(`effect give ${NAME} minecraft:instant_health 1 5`); cmd(`effect clear ${NAME} minecraft:fire_resistance`);
    const st = at(...s.start); cmd(`${IN}tp ${NAME} ${st.x + 0.5} ${st.y} ${st.z + 0.5}`); cmd(`gamemode survival ${NAME}`); await sleep(2000);
    body.cancelled = null; body.mark = body.deaths; body.bad?.clear?.(); mem.places = {}; mem.rodGraves = []; let dead = false; const d = () => { dead = true; }; bot.on('death', d);
    const sk = makeSkills(body, log, mem, () => {}, { botName: NAME }), t0 = Date.now(), hp0 = bot.health, tm = setTimeout(() => { body.cancelled = 'arena: time'; }, 200000);
    let how = '', ok = false;
    try {
      if (s.portal) { const p = at(...s.portal); mem.places.nether_side_portal = { x: p.x, y: p.y, z: p.z, dim: 'the_nether' }; how = await sk.usePortal(); ok = body.dim !== 'the_nether'; }
      else { const g = at(...s.grave); mem.rodGraves = [{ x: g.x, y: g.y, z: g.z, dim: 'the_nether', rods: 8, life: 0, tries: 0 }]; await sk.fetchGraves(7, null, 200); ok = body.count('blaze_rod') === 8; how = `${body.count('blaze_rod')} rods`; }
    } catch (e) { how = e.message.slice(0, 90); }
    clearTimeout(tm); bot.removeListener('death', d); ok &&= !dead; res.push(ok);
    console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${name === 'rough ground' ? ` seed ${seed0 + r}` : ''}: ${dead ? 'DIED ' : ''}${how} in ${Math.round((Date.now() - t0) / 1000)}s, health ${Math.round(hp0)}->${Math.round(bot.health)}`); await sleep(1500);
  }
  console.log(`TOTAL ${res.filter(Boolean).length} of ${res.length}`); await stop(res.every(Boolean) ? 0 : 1);
})().catch(async (e) => { console.log('failed', e); await stop(3); });
