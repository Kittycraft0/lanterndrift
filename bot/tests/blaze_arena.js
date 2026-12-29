// The real blaze skill against a real spawner on a private server (arena/, Paper on 127.0.0.1), instead of one try per
// 45-minute life. node tests/blaze_arena.js [trials] [seconds per trial] [--hard] [--log] [--map] [--live]
// --live: the room as the live bots left it (memory/blaze_room.json, saved by the skill), an iron sword, the old tunnel in.
// Each trial: the fortress room is put back as generated, mobs cleared, the kit the runner arrives with handed out.
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const A = path.join(__dirname, '../arena'), args = process.argv.slice(2), num = args.filter((a) => /^\d+$/.test(a)).map(Number);
const N = num[0] || 6, SECS = num[1] || 300, LOUD = args.includes('--log');
Object.assign(process.env, { MC_HOST: '127.0.0.1', MC_PORT: '25671', PLACED_FILE: path.join(A, 'placed.json') });
try { fs.unlinkSync(path.join(A, 'telemetry.json')); } catch (_) {}
fs.writeFileSync(path.join(A, 'telemetry.json'), '{}');
require('../agent/telemetry').configure({ file: path.join(A, 'telemetry.json') }); // never the live bots' file
const { connect, Vec3, sleep } = require('../worlds/minecraft/body'), makeSkills = require('../worlds/minecraft/skills');
const JAVA = process.env.ARENA_JAVA || 'C:/Program Files/Java/jdk-26.0.2/bin/java.exe', SPOT = path.join(A, 'spot.json');
const srv = spawn(JAVA, ['-Xms400M', '-Xmx1100M', '-XX:+UseSerialGC', '-jar', 'paper-26.3-253.jar', 'nogui'], { cwd: A });
let out = ''; const waits = [];
srv.stdout.on('data', (d) => { out = (out + d).slice(-20000); for (const w of [...waits]) { const m = w.re.exec(out.slice(w.from)); if (m) { waits.splice(waits.indexOf(w), 1); w.ok(m); } } });
const cmd = (c) => srv.stdin.write(c + '\n');
const ask = (c, re, ms = 8000) => new Promise((ok, no) => { out = ''; const w = { re, from: 0, ok }; waits.push(w); if (c) cmd(c); setTimeout(() => { if (waits.includes(w)) { waits.splice(waits.indexOf(w), 1); no(new Error(`no answer to ${c}: ${out.slice(-300)}`)); } }, ms); });
const stop = async (code) => { try { cmd('stop'); } catch (_) {} await sleep(6000); srv.kill(); process.exit(code); };
process.on('SIGINT', () => stop(1)); process.on('unhandledRejection', (e) => { console.log('unhandled', e?.message); });
const IN = 'execute in minecraft:the_nether run ', NAME = 'ArenaBot';
const log = (s) => { if (LOUD) console.log(new Date().toISOString().slice(11, 19), s); else if (/blaze:|DIED|wither/.test(s)) lines.push(`${Math.round((Date.now() - t0) / 1000)}s ${s.trim()}`); };
let lines = [], t0 = Date.now();

(async () => {
  await ask(null, /Done \(/, 180000);
  cmd(`difficulty ${args.includes('--hard') ? 'hard' : 'normal'}`); cmd('gamerule doDaylightCycle false'); cmd('gamerule doImmediateRespawn true'); cmd('gamerule immediate_respawn true');
  cmd('scoreboard objectives add kills minecraft.killed:minecraft.blaze');
  const mem = { places: {}, lives: 1, danger: [] };
  let body = await connect(NAME, log, mem); const bot = body.bot;
 bot.on('kicked', (x) => console.log('kicked', String(x).slice(0, 200)));
  if (LOUD) { let last = null; bot.on('physicsTick', () => { last = bot.entity.position.clone(); }); bot.on('forcedMove', () => console.log(`  moved back: ${last} -> ${bot.entity.position} v ${bot.entity.velocity} under ${body.at(bot.entity.position.offset(0, -0.5, 0).floored())?.name}`)); }
  if (!fs.existsSync(SPOT)) { // find the spawner once, keep a copy of the room in the overworld
    cmd(`gamemode spectator ${NAME}`); let found = null; const m = await ask(IN.replace('run ', 'positioned 0 64 0 run ') + 'locate structure minecraft:fortress', /\[(-?\d+), ~, (-?\d+)\]/, 20000), fx = +m[1], fz = +m[2];
    for (const [dx, dz] of [[0, 0], [64, 0], [-64, 0], [0, 64], [0, -64], [64, 64], [-64, -64], [64, -64], [-64, 64]]) {
      cmd(`${IN}tp ${NAME} ${fx + dx} 75 ${fz + dz}`); await sleep(9000);
      found = bot.findBlock({ matching: bot.registry.blocksByName.spawner.id, maxDistance: 90 }); if (found) break;
    }
    if (!found) { console.log('no spawner found'); return stop(2); }
    const s = found.position, a = s.offset(-16, -10, -16), b = s.offset(15, 13, 15);
    cmd(`${IN}forceload add ${a.x} ${a.z} ${b.x} ${b.z}`); cmd('forceload add 0 0 31 31'); cmd(`${IN}tp ${NAME} ${s.x} ${s.y + 6} ${s.z}`); await sleep(6000);
    console.log(String((await ask(`clone from minecraft:the_nether ${a.x} ${a.y} ${a.z} ${b.x} ${b.y} ${b.z} to minecraft:overworld 0 100 0`, /(cloned [^\n]*|No blocks[^\n]*|not loaded[^\n]*|Incorrect[^\n]*|Unknown[^\n]*)/i, 20000))[0]));
    const starts = [[13, 0], [0, 13], [-13, 0], [0, -13]].map(([x, z]) => s.offset(x, 0, z));
    fs.writeFileSync(SPOT, JSON.stringify({ s, starts })); console.log(`spawner at ${s}, ${starts.length} starts: ${starts.join(' ')}`);
  }
  const spot = JSON.parse(fs.readFileSync(SPOT)), S = new Vec3(spot.s.x, spot.s.y, spot.s.z), a = S.offset(-16, -10, -16), b = S.offset(15, 13, 15), results = [];
  mem.places.blaze_spawner = { x: S.x, y: S.y, z: S.z, dim: 'the_nether' }; mem.places.fortress = mem.places.blaze_spawner;
  const LIVE = args.includes('--live') && path.join(__dirname, '../memory/blaze_room.json'), src = LIVE ? 64 : 0;
  if (LIVE) { // a second copy in the overworld, overlaid with the saved cells; the spawner stays the generated one
    const { pal, cells } = JSON.parse(fs.readFileSync(LIVE)); cmd('forceload add 64 0 95 31'); await sleep(3000);
    await ask('clone 0 100 0 31 123 31 64 100 0', /cloned|No blocks/i, 20000).catch((e) => console.log(e.message)); let i = 0, n = 0;
    for (let y = 0; y < 24; y++) for (let z = 0; z < 32; z++) for (let x = 0; x < 32;) { const p = cells[i + x]; let e = x; while (e + 1 < 32 && cells[i + e + 1] === p) e++; const nm = pal[p] || 'air'; if (!/^spawner/.test(nm)) { cmd(`fill ${64 + x} ${100 + y} ${z} ${64 + e} ${100 + y} ${z} minecraft:${nm} strict`); if (++n % 200 === 0) await sleep(120); } x = e + 1; if (x >= 32) i += 32; }
    await sleep(4000); console.log(`live room: ${n} fills, ${pal.length} kinds; last: ${out.slice(-160).trim()}`);
    spot.starts = (args.includes('--pit') ? [[3, -7, 1]] : args.includes('--low') ? [[6, -2, 6]] : args.includes('--chest') ? [[8, -1, -8]] : [[0, 0, -8]]).map(([x, y, z]) => S.offset(x, y, z));
  }
  const G = (item, n = 1) => cmd(`give ${NAME} ${item} ${n}`);
  for (let k = 0; k < N; k++) {
    const q0 = spot.starts[k % spot.starts.length], st = new Vec3(q0.x, q0.y, q0.z); lines = [];
    cmd(`gamemode creative ${NAME}`); cmd(`${IN}tp ${NAME} ${S.x} ${S.y + 14} ${S.z}`); await sleep(2500);
    cmd(`${IN}kill @e[type=!player]`); await ask(`clone from minecraft:overworld ${src} 100 0 ${src + 31} 123 31 to minecraft:the_nether ${a.x} ${a.y} ${a.z}`, /cloned|No blocks/i, 20000).catch((e) => console.log(e.message)); cmd(`${IN}kill @e[type=!player]`);
    if (LIVE) for (const [x, y, z, k] of [[1, -1, 0, 2], [-1, -1, 3, 1], [-2, 0, 0, 1], [3, 0, 2, 1]]) cmd(`${IN}item replace block ${S.x + x} ${S.y + y} ${S.z + z} container.4 with minecraft:blaze_rod ${k}`); // chests of earlier lives
    mem.rodGraves = []; if (args.includes('--grave')) { const g = S.offset(11, 0, -9); cmd(`${IN}setblock ${g.x} ${g.y} ${g.z} minecraft:chest`); cmd(`${IN}setblock ${g.x} ${g.y + 1} ${g.z} minecraft:air`); cmd(`${IN}item replace block ${g.x} ${g.y} ${g.z} container.7 with minecraft:blaze_rod 5`); mem.rodGraves = [{ x: g.x, y: g.y, z: g.z, dim: 'the_nether', rods: 5, life: 0, tries: 0 }]; }
    if (args.includes('--chest')) { const g = S.offset(-1, -3, 5); cmd(`${IN}setblock ${g.x} ${g.y} ${g.z} minecraft:chest`); cmd(`${IN}item replace block ${g.x} ${g.y} ${g.z} container.7 with minecraft:blaze_rod 11`); mem.rodGraves = [{ x: g.x, y: g.y, z: g.z, dim: 'the_nether', rods: 11, life: 738, tries: 0 }]; } // as life #738 left it
    if (args.includes('--pit') || args.includes('--low')) { cmd(`${IN}fill ${st.x} ${st.y} ${st.z} ${st.x} ${st.y + 1} ${st.z} minecraft:air`); cmd(`${IN}setblock ${st.x} ${st.y - 1} ${st.z} minecraft:cobblestone`); } // the pit of life #730
    if (!LIVE) { // the runner arrives through its own tunnel, 1x2 inside, on the spawner's level: four blocks of it, open toward the spawner
      const dx = Math.sign(S.x - st.x), dz = Math.sign(S.z - st.z), box = (p, q, b2) => cmd(`${IN}fill ${p.x} ${p.y} ${p.z} ${q.x} ${q.y} ${q.z} minecraft:${b2}`), end = st.offset(dx * 3, 0, dz * 3), sx = dz ? 1 : 0, sz = dx ? 1 : 0;
      box(st.offset(-dx - sx, -1, -dz - sz), end.offset(sx, 2, sz), 'cobblestone'); box(st, end.offset(0, 1, 0), 'air');
    }
    cmd(`clear ${NAME}`); cmd(`effect clear ${NAME}`);
    for (const [slot, item] of [['armor.head', 'iron_helmet'], ['armor.chest', 'iron_chestplate'], ['armor.legs', 'iron_leggings'], ['armor.feet', 'golden_boots'], ['weapon.offhand', 'shield']]) cmd(`item replace entity ${NAME} ${slot} with minecraft:${item}`);
    G(LIVE ? 'iron_sword' : 'diamond_sword'); if (k % 2) { G('bow'); G('arrow', 12); } G('diamond_pickaxe'); G('cobblestone', 192); G('bread', 40); G('torch', 16); G('oak_planks', 8); G('stick', 4);
    cmd(`scoreboard players set ${NAME} kills 0`); cmd(`effect give ${NAME} minecraft:instant_health 1 5`); cmd(`effect give ${NAME} minecraft:saturation 1 5`);
    await sleep(800); cmd(`${IN}tp ${NAME} ${st.x + 0.5} ${st.y} ${st.z + 0.5}`); cmd(`gamemode survival ${NAME}`); await sleep(2500);
    body.cancelled = null; mem.blazeStallLife = null; body.ignore?.clear?.(); body.mark = body.deaths;
    let dead = false, low = 20, rods = 0; t0 = Date.now(); const firsts = [];
    const onDeath = () => { dead = true; }; bot.on('death', onDeath);
    const sk = makeSkills(body, log, mem, () => {}, { botName: NAME });
    const beat = setInterval(() => { if (dead) return; low = Math.min(low, bot.health); const r = body.count('blaze_rod'); if (r > rods) { rods = r; firsts.push(Math.round((Date.now() - t0) / 1000)); } if (Date.now() - t0 > SECS * 1000) body.cancelled = 'arena: time'; }, 100);
    // --map: floor plans round the spawner (S), the bot (@) and the blazes (B) every 20 s
    const map = args.includes('--map') ? setInterval(() => { const c = S, ys = [-2, -1, 0, 1, 2, 3].map((y) => c.y + y), bl = Object.values(bot.entities).filter((e) => e.name === 'blaze' && e.position.distanceTo(S) < 14); console.log(`MAP ${Math.round((Date.now() - t0) / 1000)}s bot ${body.pos.minus(S)} hp ${Math.round(bot.health)} blazes ${bl.map((e) => e.position.minus(S).floored()).join(' ')}`); for (let z = -8; z <= 8; z++) console.log('  ' + ys.map((y) => { let r = ''; for (let x = -8; x <= 8; x++) { const q = new Vec3(c.x + x, y, c.z + z), k = body.at(q); r += body.pos.floored().equals(q) || body.pos.floored().offset(0, 1, 0).equals(q) ? '@' : bl.some((e) => e.position.floored().equals(q)) ? 'B' : k?.name === 'spawner' ? 'S' : !k || !body.solid(q) ? (body.isLava(q) ? '~' : '.') : /fence/.test(k.name) ? 'f' : /stairs/.test(k.name) ? '/' : /nether_brick/.test(k.name) ? '#' : 'o'; } return r; }).join('  ')); }, 20000) : null;
    let how = 'done'; try { await sk.blazeRods(7); } catch (e) { how = e.message.slice(0, 70); }
    clearInterval(beat); clearInterval(map); bot.removeListener('death', onDeath); const secs = Math.round((Date.now() - t0) / 1000);
    const kills = +((await ask(`scoreboard players get ${NAME} kills`, /has (\d+)/).catch(() => [0, 0]))[1]);
    results.push({ rods, kills, dead, secs, low: Math.round(low) });
    console.log(`#${k + 1} from ${st.x - S.x},${st.y - S.y},${st.z - S.z}: ${rods} rods, ${kills} kills, ${dead ? 'DIED' : 'alive'} at ${secs}s, lowest health ${Math.round(low)}, rods at ${firsts.join(',') || '-'}; ${how}`);
    if (!LOUD) { for (const l of lines.slice(0, 40)) console.log('    ' + l.slice(0, 200)); }
    { const left = Object.values(bot.entities).filter((e) => e.name === 'item' && (body.dropName?.(e) || e.getDroppedItem?.()?.name) === 'blaze_rod').map((e) => e.position.minus(S).floored()); console.log(`   rods left lying: ${left.length} at ${left.join(' ')}`); }
    await sleep(2500);
  }
  const sum = (f) => results.reduce((x, r) => x + f(r), 0);
  console.log(`TOTAL ${N} trials: ${sum((r) => r.rods)} rods, ${sum((r) => r.kills)} kills, ${sum((r) => +r.dead)} deaths, ${sum((r) => +(r.rods >= 7))} with all 7, ${(sum((r) => r.rods) / (sum((r) => r.secs) / 60)).toFixed(2)} rods a minute`);
  await stop(0);
})().catch(async (e) => { console.log('arena failed', e); await stop(3); });
