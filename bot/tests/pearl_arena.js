// The pearl den (pearls.js) on the private server. node tests/pearl_arena.js [rounds] [pearls] [seconds] [--reach] [--log]
// A rough warped floor, five endermen kept about (--herd=n). --cubes: eight magma cubes come first. --slope: it starts where none can come. --reach: starts 40 off behind rock and has to find the forest first.
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const nums = process.argv.slice(2).filter((a) => /^\d+$/.test(a)).map(Number), A = path.join(__dirname, '../arena'), ROUNDS = nums[0] || 1, WANT = nums[1] || 4, SECS = nums[2] || 240, LOUD = process.argv.includes('--log'), SEEK = process.argv.includes('--seek'), REACH = process.argv.includes('--reach'), HERD = +(process.argv.find((x) => /^--herd=/.test(x))?.slice(7) || 5);
Object.assign(process.env, { MC_HOST: '127.0.0.1', MC_PORT: '25671', PLACED_FILE: path.join(A, 'placed.json') });
fs.writeFileSync(path.join(A, 'telemetry.json'), '{}');
require('../agent/telemetry').configure({ file: path.join(A, 'telemetry.json') }); // never the live bots' file
const { connect, Vec3, sleep } = require('../worlds/minecraft/body'), makeSkills = require('../worlds/minecraft/skills');
const srv = spawn(process.env.ARENA_JAVA || 'C:/Program Files/Java/jdk-26.0.2/bin/java.exe', ['-Xms400M', '-Xmx1100M', '-XX:+UseSerialGC', '-jar', 'paper-26.3-253.jar', 'nogui'], { cwd: A });
let out = ''; srv.stdout.on('data', (d) => { out = (out + d).slice(-20000); });
const cmd = (c) => srv.stdin.write(c + '\n'), IN = 'execute in minecraft:the_nether run ', NAME = 'ArenaBot';
const stop = async (code) => { cmd('stop'); await sleep(6000); srv.kill(); process.exit(code); };
process.on('unhandledRejection', (e) => console.log('unhandled', e?.message));
const log = (s) => { if (LOUD || /pearls|creep:|DIED|hurt:/.test(s)) console.log('   ', s.trim().slice(0, 230)); };
(async () => {
  for (let i = 0; i < 180 && !/Done \(/.test(out); i++) await sleep(1000);
  cmd('difficulty hard'); for (const g of ['doMobSpawning', 'spawn_mobs', 'spawn_monsters']) cmd(`gamerule ${g} false`); cmd('gamerule doImmediateRespawn true'); cmd('gamerule immediate_respawn true');
  const mem = { places: {}, lives: 1, danger: [], graveSeeded: true }, body = await connect(NAME, log, mem), bot = body.bot;
  const O = new Vec3(400, 70, 400), at = (x, y, z) => O.offset(x, y, z), res = [];
  const fill = (a, b, k) => cmd(`${IN}fill ${a.x} ${a.y} ${a.z} ${b.x} ${b.y} ${b.z} minecraft:${k} strict`);
  cmd(`gamemode creative ${NAME}`); cmd(`${IN}forceload add 368 368 447 447`); cmd(`${IN}fill ${O.x - 2} 94 ${O.z - 2} ${O.x + 2} 94 ${O.z + 2} minecraft:glass`); cmd(`${IN}tp ${NAME} ${O.x} 95 ${O.z}`); await sleep(9000);
  // --bridge: 40 blocks of nothing between two ledges, 25 up. Crossed by creep, by the corridor routine, and back over what they laid.
  if (process.argv.includes('--bridge')) {
    for (const x of [-24, 1]) for (const y of [-26, -10, 6]) fill(at(x, y, -24), at(x + 24, y + 15, 24), 'air'); fill(at(-24, -27, -24), at(24, -27, 24), 'netherrack');
    const sk = makeSkills(body, log, mem, () => {}, { botName: NAME }); setInterval(() => cmd(`${IN}kill @e[type=!player]`), 1500);
    if (process.argv.includes('--stall')) setInterval(() => { const t = Date.now(); while (Date.now() - t < 350); }, 1700); // a busy process: it stops for 0.35 s now and then
    for (const [name, z, back, go] of [['creep', -8, 0, (t) => sk.creep((c) => c.equals(t), t, 120000)], ['corridor', 0, 0, (t) => sk.tunnelTo(t.x, t.z, 1)], ['creep, over its own floor', -8, 1, (t) => sk.creep((c) => c.distanceTo(t) < 1.5, t, 120000)], ['creep, on the slant', 8, 0, (t) => sk.creep((c) => c.distanceTo(t) < 1.5, t, 120000)], ['rock', -16, 0, (t) => sk.tunnelTo(t.x, t.z, 1)], ['rock with holes in it', -16, 0, (t) => sk.tunnelTo(t.x, t.z, 1)], ['rock with lava in it', -16, 0, (t) => sk.tunnelTo(t.x, t.z, 1)], ['rock, stone pickaxe', -16, 0, (t) => sk.tunnelTo(t.x, t.z, 1)], ['blackstone and basalt', -16, 0, (t) => sk.tunnelTo(t.x, t.z, 1)]]) {
      const from = at(back ? 20 : -20, 0, z), to = at(back ? -20 : 20, 0, name.includes('slant') ? z + 10 : z);
      if (/^rock|^blackstone/.test(name)) {
        fill(at(-22, -4, z - 5), at(22, 5, z + 5), /^black/.test(name) ? 'blackstone' : 'netherrack'); if (/^black/.test(name)) fill(at(0, -4, z - 5), at(22, 5, z + 5), 'basalt');
        if (/holes/.test(name)) for (const x of [-15, -6, 2, 11]) fill(at(x, -4, z - 3), at(x + 3, 3, z + 3), 'air');
        if (/lava/.test(name)) for (const [x, dz] of [[-8, 0], [6, 1]]) fill(at(x, 0, z + dz), at(x, 1, z + dz), 'lava');
        for (const q of [from, to]) fill(q, q.offset(0, 1, 0), 'air'); await sleep(1500);
      }
      for (const q of [from, to]) fill(q.offset(-1, -1, -1), q.offset(1, -1, 1), 'cobblestone'); cmd(`clear ${NAME}`); cmd(`effect clear ${NAME}`); cmd(`${IN}tp ${NAME} ${from.x + 0.5} ${from.y} ${from.z + 0.5}`); cmd(`gamemode survival ${NAME}`);
      for (const [i, n] of [[name.includes('stone pickaxe') ? 'stone_pickaxe' : 'diamond_pickaxe', 1], ['cobblestone', 128], ['bread', 16]]) cmd(`give ${NAME} ${i} ${n}`); for (let i = 0; i < 40 && !body.best('pickaxe'); i++) await sleep(500); await sleep(1500);
      body.cancelled = null; body.mark = body.deaths; const t0 = Date.now(), d = Math.hypot(to.x - from.x, to.z - from.z); let how = 'ok'; try { await go(to); } catch (e) { how = e.message.slice(0, 80); }
      const s = (Date.now() - t0) / 1000, left = Math.hypot(body.pos.x - to.x, body.pos.z - to.z), ok = left < 3 && Math.abs(body.pos.y - to.y) < 1.5; res.push(ok); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}: ${Math.round(d - left)} of ${Math.round(d)} blocks in ${s.toFixed(1)}s, ${((d - left) / s).toFixed(1)} a second; health ${Math.round(bot.health)}, y ${(body.pos.y - to.y).toFixed(1)}; ${how}`);
    }
    // Left on the rim of a block, over the gap: it has to find its way on from there.
    for (const [k, f] of [[0, 0.7], [1, 0.75]]) {
      const from = at(-20, 0, 16), to = at(0, 0, 16); fill(at(-22, -2, 12), at(22, 6, 20), 'air'); fill(from.offset(-1, -1, -1), from.offset(0, -1, 1), 'cobblestone'); fill(to.offset(-1, -1, -1), to.offset(1, -1, 1), 'cobblestone'); await sleep(500); cmd(`${IN}tp ${NAME} ${from.x + 0.5 + f} ${from.y} ${from.z + 0.5}`); await sleep(1500);
      const s0 = body.pos.clone(); let how = 'ok'; try { await (k ? sk.creep((c) => c.distanceTo(to) < 1.5, to, 40000) : sk.tunnelTo(to.x, to.z, 1)); } catch (e) { how = e.message.slice(0, 60); }
      const ok = Math.abs(body.pos.y - to.y) < 0.6 && Math.abs(body.pos.x - to.x) < 3; res.push(ok); console.log(`${ok ? 'OK  ' : 'FAIL'} from the rim at ${(s0.x - from.x).toFixed(2)}: ${how}, ends ${(to.x - body.pos.x).toFixed(1)} short`);
    }
    // Broken off in the middle of the gap, eight times: it has to be standing on its own floor afterwards.
    for (let k = 0; k < 8; k++) {
      const from = at(-20, 0, 16); for (const y of [-2]) fill(at(-22, y, 12), at(22, 6, 20), 'air'); fill(from.offset(-1, -1, -1), from.offset(1, -1, 1), 'cobblestone'); cmd(`${IN}tp ${NAME} ${from.x + 0.5} ${from.y} ${from.z + 0.5}`); cmd(`give ${NAME} cobblestone 64`); await sleep(2000);
      const cut = from.x + 6 + k * 0.4, went = await sk.dash(Array.from({ length: 30 }, (_, i) => from.offset(i + 1, 0, 0)), () => body.pos.x > cut); await sleep(1500);
      const ok = Math.abs(body.pos.y - from.y) < 0.6; res.push(ok); console.log(`${ok ? 'OK  ' : 'FAIL'} broken off after ${went}: y ${(body.pos.y - from.y).toFixed(1)}, health ${Math.round(bot.health)}`);
    }
    console.log(`TOTAL ${res.filter(Boolean).length} of ${res.length}`); await stop(res.every(Boolean) ? 0 : 1);
  }
  // --meek: an angry enderman while the hunt's own fights are off and nothing else answers. The body has to strike back by itself.
  if (process.argv.includes('--meek')) {
    for (let r = 0; r < Math.max(6, ROUNDS); r++) {
      cmd(`${IN}kill @e[type=!player]`); fill(at(-12, 0, -12), at(12, 6, 12), 'air'); fill(at(-12, -1, -12), at(12, -1, 12), 'warped_nylium'); cmd(`clear ${NAME}`); cmd(`${IN}tp ${NAME} 400.5 70 400.5`); cmd(`gamemode survival ${NAME}`); cmd(`effect give ${NAME} minecraft:instant_health 1 5`);
      for (const [i, k2] of [['diamond_sword', 1], ['diamond_pickaxe', 1], ['bread', 16]]) cmd(`give ${NAME} ${i} ${k2}`); for (const [sl, i] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings']]) cmd(`item replace entity ${NAME} armor.${sl} with ${i}`); if (r % 3) cmd(`item replace entity ${NAME} weapon.offhand with shield`); // every third time without
      for (let i = 0; i < 30 && !body.best('pickaxe'); i++) await sleep(300); await sleep(1500); await body.equip(body.best('pickaxe')); body.noReflexFight = true; body.mark = body.deaths; const d0 = body.deaths;
      cmd(`${IN}summon enderman 406.5 70 400.5 {PersistenceRequired:1b}`); await sleep(1200); const e = Object.values(bot.entities).find((x) => x.name === 'enderman'), t0 = Date.now();
      for (let i = 0; i < 8 && e?.metadata?.[17] !== true; i++) { cmd(`${IN}damage @e[type=enderman,limit=1] 1 minecraft:player_attack by ${NAME}`); await sleep(700); }
      await bot.look(0, 1.2, true); const roused = e?.metadata?.[17] === true; let low = 20; while (Date.now() - t0 < 30000 && bot.entities[e.id] === e && body.deaths === d0) { low = Math.min(low, bot.health); await sleep(100); }
      const ok = roused && body.deaths === d0 && bot.entities[e.id] !== e; res.push(ok); console.log(`${ok ? 'OK  ' : 'FAIL'} meek ${r + 1}, ${r % 3 ? 'shield' : 'no shield'}: roused ${roused}, deaths ${body.deaths - d0}, lowest health ${low.toFixed(0)}, ${((Date.now() - t0) / 1000).toFixed(0)}s`); body.noReflexFight = false;
    }
    console.log(`TOTAL ${res.filter(Boolean).length} of ${res.length}`); await stop(res.every(Boolean) ? 0 : 1);
  }
  // --seek: natural ground and natural mobs, 260 blocks from a warped forest nothing is known of; from there it is all the bot's own.
  if (SEEK) {
    for (const g of ['doMobSpawning', 'spawn_mobs', 'spawn_monsters']) cmd(`gamerule ${g} true`);
    for (let r = 0; r < ROUNDS; r++) {
      const from = [[0, 0], [2000, -1500], [-3000, 900], [5000, 5000]][r % 4]; out = ''; cmd(`execute in minecraft:the_nether positioned ${from[0]} 64 ${from[1]} run locate biome minecraft:warped_forest`);
      let m = null; for (let i = 0; i < 60 && !(m = /warped_forest[^[]*\[(-?\d+), (?:~|-?\d+), (-?\d+)\]/.exec(out.replace(/\x1b\[[\d;]*m/g, ''))); i++) await sleep(500); if (!m) { console.log('no forest located', out.slice(-300)); continue; }
      const F = { x: +m[1], z: +m[2] }, FAR = Number((process.argv.find((v) => v.startsWith('--far=')) || '').slice(6)) || 260, a = (r + Number((process.argv.find((v) => v.startsWith('--turn=')) || '').slice(7) || 0)) * 1.3, S0 = { x: Math.round(F.x + FAR * Math.cos(a)), z: Math.round(F.z + FAR * Math.sin(a)) };
      cmd(`gamemode creative ${NAME}`); cmd(`${IN}tp ${NAME} ${S0.x} 62 ${S0.z}`); await sleep(6000);
      cmd(`${IN}fill ${S0.x - 6} 57 ${S0.z - 6} ${S0.x + 6} 68 ${S0.z + 6} minecraft:netherrack`); /* a lump of rock: over the lava sea it stepped off its slab */ cmd(`${IN}fill ${S0.x - 1} 62 ${S0.z - 1} ${S0.x + 1} 64 ${S0.z + 1} minecraft:air`); cmd(`clear ${NAME}`); cmd(`effect clear ${NAME}`);
      for (const [slot, item] of [['armor.head', 'iron_helmet'], ['armor.chest', 'iron_chestplate'], ['armor.legs', 'iron_leggings'], ['armor.feet', 'golden_boots'], ['weapon.offhand', 'shield']]) cmd(`item replace entity ${NAME} ${slot} with minecraft:${item}`);
      for (const [i, n] of [['diamond_sword', 1], ['diamond_pickaxe', 1], ['cobblestone', 128], ['bread', 32]]) cmd(`give ${NAME} ${i} ${n}`);
      cmd(`${IN}tp ${NAME} ${S0.x + 0.5} 62 ${S0.z + 0.5}`); cmd(`effect give ${NAME} minecraft:instant_health 1 5`); cmd(`gamemode survival ${NAME}`); for (let i = 0; i < 40 && !body.best('pickaxe'); i++) await sleep(500); await sleep(2500);
      body.cancelled = null; body.mark = body.deaths; body.bad?.clear?.(); mem.places = {}; mem.nether = null; let dead = false; const d = () => { dead = true; }; bot.on('death', d);
      const sk = makeSkills(body, log, mem, () => {}, { botName: NAME }), t0 = Date.now(), tm = setTimeout(() => { body.cancelled = 'arena: time'; }, SECS * 1000); let how = ''; console.log(`forest located at ${F.x},${F.z}; starting at ${S0.x},${S0.z}`);
      try { how = await sk.huntPearls(WANT); } catch (e) { how = e.message.slice(0, 90); }
      clearTimeout(tm); bot.removeListener('death', d); const got = body.count('ender_pearl'), ok = !dead && got >= WANT; res.push(ok);
      console.log(`${ok ? 'OK  ' : 'FAIL'} seek ${r + 1}: ${dead ? 'DIED ' : ''}${got} pearls in ${Math.round((Date.now() - t0) / 1000)}s; ${how}`); await sleep(1500);
    }
    console.log(`TOTAL ${res.filter(Boolean).length} of ${res.length}`); await stop(res.every(Boolean) ? 0 : 1);
  }
  for (let r = 0; r < ROUNDS; r++) {
    let seed = (r + 1) * 7919; const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    cmd(`gamemode creative ${NAME}`); cmd(`${IN}tp ${NAME} ${O.x + 0.5} 95 ${O.z + 0.5}`); await sleep(3000);
    for (const y of [-2, 8]) for (const x of [-24, 1]) fill(at(x, y, -24), at(x + 24, y + 9, 24), 'air');
    fill(at(-24, -3, -24), at(24, -2, 24), 'netherrack'); fill(at(-24, -1, -24), at(24, -1, 24), 'warped_nylium');
    for (let i = 0; i < 40; i++) { const x = -20 + Math.floor(rnd() * 40), z = -20 + Math.floor(rnd() * 40); if (rnd() < 0.3) fill(at(x, 0, z), at(x, 5, z), 'warped_stem'); else if (rnd() < 0.5) fill(at(x, 0, z), at(x + 2, 0, z + 2), 'warped_nylium'); else fill(at(x, 0, z), at(x, 0, z), 'warped_roots'); }
    // --slope: the bot starts on a small ledge no enderman can climb to; the floor they walk is 8 below, two blocks of gap round the ledge.
    if (process.argv.includes('--slope')) { fill(at(-24, -2, -24), at(24, -1, 24), 'air'); for (const x of [-24, 1]) fill(at(x, -12, -24), at(x + 23, -9, 24), 'warped_nylium'); for (let i = 0; i < 25; i++) { const x = -20 + Math.floor(rnd() * 40), z = -20 + Math.floor(rnd() * 40); fill(at(x, -8, z), at(x + 1, -8 + Math.floor(rnd() * 2), z + 2), 'warped_nylium'); } fill(at(-2, -3, -2), at(2, -1, 2), 'warped_nylium'); fill(at(-24, -3, -24), at(24, -3, -3), 'air'); fill(at(-24, -3, 3), at(24, -3, 24), 'air'); fill(at(-24, -3, -2), at(-3, -3, 2), 'air'); fill(at(3, -3, -2), at(24, -3, 2), 'air'); }
    if (REACH) { fill(at(-24, 0, 6), at(24, 6, 24), 'netherrack'); fill(at(0, 0, 20), at(0, 1, 20), 'air'); }
    await sleep(800); cmd(`${IN}kill @e[type=!player]`); cmd(`clear ${NAME}`); cmd(`effect clear ${NAME}`);
    for (const [slot, item] of [['armor.head', 'iron_helmet'], ['armor.chest', 'iron_chestplate'], ['armor.legs', 'iron_leggings'], ['armor.feet', 'golden_boots'], ['weapon.offhand', 'shield']]) cmd(`item replace entity ${NAME} ${slot} with minecraft:${item}`);
    for (const [i, n] of [['diamond_sword', 1], ['diamond_pickaxe', 1], ['cobblestone', 128], ['bread', 32]]) cmd(`give ${NAME} ${i} ${n}`);
    cmd(`effect give ${NAME} minecraft:instant_health 1 5`); cmd(`effect give ${NAME} minecraft:saturation 1 5`); const st = REACH ? at(0, 0, 20) : at(0, 0, 0);
    cmd(`${IN}tp ${NAME} ${st.x + 0.5} ${st.y} ${st.z + 0.5}`); cmd(`gamemode survival ${NAME}`); await sleep(2000);
    body.cancelled = null; body.mark = body.deaths; body.bad?.clear?.(); mem.places = {}; let dead = false, low = 20; const d = () => { dead = true; }; bot.on('death', d);
    const herd = setInterval(() => { low = Math.min(low, bot.health); if (!process.argv.includes('--wild')) for (const k of process.argv.includes('--cubes') ? ['ghast', 'zombified_piglin'] : ['magma_cube', 'ghast', 'zombified_piglin']) cmd(`${IN}kill @e[type=minecraft:${k}]`); const n = Object.values(bot.entities).filter((e) => e.name === 'enderman').length; if (n < HERD) { const a = Math.random() * 6.28, d = 8 + Math.random() * 14, q = at(Math.round(Math.cos(a) * d), process.argv.includes('--slope') ? -7 : 1, Math.round(Math.sin(a) * d) - (REACH ? 10 : 0)); cmd(`${IN}summon minecraft:enderman ${q.x} ${q.y} ${q.z}`); } }, 2500);
    // --watch: every enderman near, twice a second: distance, reach, health, hits landed
    const watch = process.argv.includes('--watch') ? setInterval(() => { const l = Object.values(bot.entities).filter((e) => e.name === 'enderman' && e.position.distanceTo(bot.entity.position) < 40).map((e) => `#${e.id} ${e.position.minus(bot.entity.position).toArray().map((v) => v.toFixed(1))} reach ${body.mobReachInfo(e).eyeSurfD.toFixed(2)} hp ${e.metadata?.[9]} angry ${e.metadata?.[17]}/${e.metadata?.[18]}`); console.log(`W ${((Date.now() - T0) / 1000).toFixed(1)} pitch ${bot.entity.pitch.toFixed(2)} ${l.join(' | ')}`); }, 500) : null, T0 = Date.now();
    if (process.argv.includes('--cubes')) for (let i = 0; i < 8; i++) cmd(`${IN}summon minecraft:magma_cube ${O.x + 6 + i % 3} ${O.y + 1} ${O.z - 3 + i} {Size:${i % 2 ? 1 : 3}}`);
    const sk = makeSkills(body, log, mem, () => {}, { botName: NAME }), t0 = Date.now(), tm = setTimeout(() => { body.cancelled = 'arena: time'; }, SECS * 1000); let how = '';
    try { how = await (REACH ? sk.huntPearls(WANT) : sk.pearlDen(WANT)); } catch (e) { how = e.message.slice(0, 90); }
    clearTimeout(tm); clearInterval(herd); clearInterval(watch); bot.removeListener('death', d); const got = body.count('ender_pearl'), ok = !dead && got >= WANT; res.push(ok);
    console.log(`${ok ? 'OK  ' : 'FAIL'} round ${r + 1}: ${dead ? 'DIED ' : ''}${got} pearls in ${Math.round((Date.now() - t0) / 1000)}s, lowest health ${Math.round(low)}; ${how}`); await sleep(1500);
  }
  console.log(`TOTAL ${res.filter(Boolean).length} of ${res.length}`); await stop(res.every(Boolean) ? 0 : 1);
})().catch(async (e) => { console.log('failed', e); await stop(3); });
