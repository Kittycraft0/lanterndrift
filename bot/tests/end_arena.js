// The real End on the private server (arena/, Paper on 127.0.0.1:25671): enterEnd on a half-filled portal, then the dragon
// skill from the obsidian platform with the kit the runner arrives with. node tests/end_arena.js [runs] [seconds] [--arrows=N] [--bed] [--enter] [--dragon] [--log]
// Each dragon run starts a fresh world_the_end so the dragon and all ten crystals spawn. Report: crystals gone, dragon's lowest
// health, bot's lowest health, how it died, minutes taken.
const fs = require('fs'), path = require('path'), net = require('net'), { spawn } = require('child_process');
const A = path.join(__dirname, '../arena'), args = process.argv.slice(2), num = args.filter((a) => /^\d+$/.test(a)).map(Number);
const N = num[0] || 1, SECS = num[1] || 480, LOUD = args.includes('--log');
const ARROWS = +(args.find((a) => /^--arrows=/.test(a))?.slice(9) ?? 8), BED = args.includes('--bed'), BEDS = +(args.find((a) => /^--beds=/.test(a))?.slice(7) ?? (BED ? 1 : 0));
const DO_ENTER = args.includes('--enter') || !args.includes('--dragon'), DO_DRAGON = args.includes('--dragon') || !args.includes('--enter'), NOCRYSTALS = args.includes('--nocrystals');
Object.assign(process.env, { MC_HOST: '127.0.0.1', MC_PORT: '25671', PLACED_FILE: path.join(A, 'placed.json') });
try { fs.unlinkSync(path.join(A, 'telemetry.json')); } catch (_) {}
fs.writeFileSync(path.join(A, 'telemetry.json'), '{}');
require('../agent/telemetry').configure({ file: path.join(A, 'telemetry.json') }); /* never the live bots' file */
const { connect, Vec3, sleep } = require('../worlds/minecraft/body'), makeSkills = require('../worlds/minecraft/skills');
const JAVA = process.env.ARENA_JAVA || 'C:/Program Files/Java/jdk-26.0.2/bin/java.exe', NAME = 'ArenaBot';
const END_DIR = path.join(A, 'world', 'dimensions', 'minecraft', 'the_end');
const wipeEnd = () => { try { fs.rmSync(END_DIR, { recursive: true, force: true }); } catch (e) { console.log('wipe end', e.message); } };
const wipePlayers = () => { try { fs.rmSync(path.join(A, 'world', 'players'), { recursive: true, force: true }); } catch (e) { console.log('wipe players', e.message); } };
const sleep0 = (ms) => new Promise((r) => setTimeout(r, ms));
const portFree = () => new Promise((ok) => { const s = net.connect({ host: '127.0.0.1', port: 25671 }, () => { s.destroy(); ok(false); }); s.on('error', () => ok(true)); });
let srv = null, out = ''; const waits = [];
const cmd = (c) => srv.stdin.write(c + '\n');
const ask = (c, re, ms = 8000) => new Promise((ok, no) => { out = ''; const w = { re, from: 0, ok }; waits.push(w); if (c) cmd(c); setTimeout(() => { if (waits.includes(w)) { waits.splice(waits.indexOf(w), 1); no(new Error(`no answer to ${c}: ${out.slice(-300)}`)); } }, ms); });
const stop = async (code) => { try { cmd('stop'); } catch (_) {} await sleep0(6000); try { srv?.kill(); } catch (_) {} process.exit(code); };
async function boot() {
  for (let i = 0; i < 90 && !(await portFree()); i++) { if (i === 0) console.log('port 25671 busy, waiting'); await sleep0(1000); }
  if (!(await portFree())) throw new Error('port 25671 still busy');
  wipeEnd(); wipePlayers();
  srv = spawn(JAVA, ['-Xms400M', '-Xmx1100M', '-XX:+UseSerialGC', '-jar', 'paper-26.3-253.jar', 'nogui'], { cwd: A });
  srv.stdout.on('data', (d) => { out = (out + d).slice(-20000); for (const w of [...waits]) { const m = w.re.exec(out.slice(w.from)); if (m) { waits.splice(waits.indexOf(w), 1); w.ok(m); } } });
  srv.stderr.on('data', (d) => { out = (out + d).slice(-20000); });
}
process.on('SIGINT', () => stop(1)); process.on('unhandledRejection', (e) => { console.log('unhandled', e?.message); });
const log = (s) => { if (LOUD || /end portal|dragon|crystal|DIED|now in|arrow|bed |perch|breath|void|enderman/.test(s)) console.log('   ', String(s).trim().slice(0, 230)); };
const hpOf = (e) => { const h = Number(e?.metadata?.[9]); return Number.isFinite(h) ? h : null; };
const G = (item, n = 1) => cmd(`give ${NAME} ${item} ${n}`);

const kit = () => {
  cmd(`clear ${NAME}`); cmd(`effect clear ${NAME}`);
  for (const [slot, item] of [['armor.head', 'iron_helmet'], ['armor.chest', 'iron_chestplate'], ['armor.legs', 'iron_leggings'], ['armor.feet', 'iron_boots'], ['weapon.offhand', 'shield']]) cmd(`item replace entity ${NAME} ${slot} with minecraft:${item}`);
  G('diamond_sword'); G('bow'); if (ARROWS) G('arrow', ARROWS); G('diamond_pickaxe'); G('cobblestone', 192); G('bread', 72); if (BEDS) G('white_bed', BEDS);
  cmd(`effect give ${NAME} minecraft:instant_health 1 5`); cmd(`effect give ${NAME} minecraft:saturation 1 5`);
};

const crystalsNow = (bot) => Object.values(bot.entities).filter((e) => e.name === 'end_crystal' && e.isValid !== false).length;
const dragonNow = (bot) => Object.values(bot.entities).find((e) => e.name === 'ender_dragon');
const angryMen = (bot) => Object.values(bot.entities).filter((e) => e.name === 'enderman' && e.metadata?.[17] === true).length;

async function findPlatform(bot, body) {
  cmd(`gamemode spectator ${NAME}`);
  cmd(`execute in minecraft:the_end run tp ${NAME} 100 64 0`); await sleep(4000);
  const spots = [];
  for (let y = 40; y <= 70; y++) for (let x = 96; x <= 104; x++) for (let z = -4; z <= 4; z++) {
    const b = body.at(new Vec3(x, y, z)); if (b?.name === 'obsidian') spots.push({ x, y, z });
  }
  if (!spots.length) { /* the platform is not always at 100,0: scan a wider box */
    for (let y = 40; y <= 70; y++) for (let x = 80; x <= 120; x++) for (let z = -20; z <= 20; z++) {
      const b = body.at(new Vec3(x, y, z)); if (b?.name === 'obsidian') spots.push({ x, y, z });
    }
  }
  if (!spots.length) throw new Error('no obsidian platform in the End');
  const y = Math.max(...spots.map((s) => s.y)), top = spots.filter((s) => s.y === y);
  const cx = Math.round(top.reduce((a, s) => a + s.x, 0) / top.length), cz = Math.round(top.reduce((a, s) => a + s.z, 0) / top.length);
  return { x: cx, y: y + 1, z: cz, n: top.length };
}

async function buildPortalRing(body) {
  cmd(`gamemode creative ${NAME}`); cmd(`tp ${NAME} 8 -59 8`); await sleep(1500);
  cmd(`kill @e[type=minecraft:slime]`); cmd(`kill @e[type=!player,distance=..24]`);
  const y = -60, x0 = 8, z0 = 8;
  cmd(`fill ${x0 - 3} ${y - 1} ${z0 - 3} ${x0 + 3} ${y + 3} ${z0 + 3} minecraft:air`);
  cmd(`fill ${x0 - 3} ${y - 1} ${z0 - 3} ${x0 + 3} ${y - 1} ${z0 + 3} minecraft:stone`);
  /* 12 frames, 8 already holding an eye: 4 eyes fill the rest */
  const frames = [
    [x0 - 1, z0 - 2, 'south'], [x0, z0 - 2, 'south'], [x0 + 1, z0 - 2, 'south'],
    [x0 - 1, z0 + 2, 'north'], [x0, z0 + 2, 'north'], [x0 + 1, z0 + 2, 'north'],
    [x0 - 2, z0 - 1, 'east'], [x0 - 2, z0, 'east'], [x0 - 2, z0 + 1, 'east'],
    [x0 + 2, z0 - 1, 'west'], [x0 + 2, z0, 'west'], [x0 + 2, z0 + 1, 'west'],
  ];
  frames.forEach(([x, z, facing], i) => cmd(`setblock ${x} ${y} ${z} minecraft:end_portal_frame[facing=${facing},eye=${i < 8}]`));
  cmd(`tp ${NAME} ${x0} ${y} ${z0 - 4}`); await sleep(1500);
  cmd(`clear ${NAME}`); G('ender_eye', 4); G('bread', 8); G('diamond_pickaxe');
  cmd(`gamemode survival ${NAME}`); await sleep(2000);
  return { x0, y, z0, empty: 4 };
}

(async () => {
  await boot();
  await ask(null, /Done \(/, 240000);
  if (/FAILED TO BIND TO PORT/.test(out)) throw new Error('the test server could not bind 25671');
  cmd('difficulty hard'); cmd('gamerule doDaylightCycle false'); cmd('gamerule doImmediateRespawn true'); cmd('gamerule immediate_respawn true');
  cmd('gamerule doMobSpawning true'); cmd('gamerule keepInventory false');
  const mem = { places: {}, lives: 1, danger: [] };
  let body = await connect(NAME, log, mem); const bot = body.bot;
  bot.on('kicked', (x) => console.log('kicked', String(x).slice(0, 200)));
  cmd(`op ${NAME}`);
  cmd(`execute in minecraft:overworld run tp ${NAME} 4 -60 4`); cmd(`gamemode survival ${NAME}`); cmd(`clear ${NAME}`); await sleep(1500);
  if (body.dim === 'the_end') { cmd(`execute in minecraft:overworld run tp ${NAME} 4 -60 4`); await sleep(2000); }

  if (DO_ENTER) {
    const ring = await buildPortalRing(body);
    body.cancelled = null; body.mark = body.deaths; mem.places = {};
    const sk = makeSkills(body, log, mem, () => {}, { botName: NAME });
    const t0 = Date.now(); let how = '', ok = false;
    try { how = await sk.enterEnd(); ok = body.dim === 'the_end' && !/already/.test(how); } catch (e) { how = e.message.slice(0, 90); }
    const eyesLeft = body.count('ender_eye'), framesLeft = body.blocks(['end_portal_frame'], 16, 16).filter((f) => { const e = body.at(f)?.getProperties?.().eye; return e !== true && e !== 'true'; }).length;
    console.log(`ENTER ${ok ? 'OK' : 'FAIL'}: ${how}; dim ${body.dim}; eyes left ${eyesLeft}; empty frames seen ${framesLeft}; ${Math.round((Date.now() - t0) / 1000)}s; ring ${ring.x0},${ring.y},${ring.z0}`);
    if (!ok) { await stop(1); }
    cmd(`gamemode spectator ${NAME}`); cmd(`execute in minecraft:overworld run tp ${NAME} 0 80 0`); await sleep(2000);
  }

  const results = [];
  if (DO_DRAGON) for (let k = 0; k < N; k++) {
    if (k > 0) { console.log('fresh End needs a server restart between runs: stop this process and start again, or pass 1 run'); break; }
    cmd(`execute in minecraft:the_end run forceload add 80 -16 112 16`);
    cmd(`execute in minecraft:the_end run forceload add -48 -48 48 48`);
    const plat = await findPlatform(bot, body);
    console.log(`platform at ${plat.x},${plat.y},${plat.z} (${plat.n} obsidian)`);
    kit(); await sleep(600);
    cmd(`execute in minecraft:the_end run tp ${NAME} ${plat.x + 0.5} ${plat.y} ${plat.z + 0.5}`);
    cmd(`gamemode survival ${NAME}`); await sleep(8000);
    if (NOCRYSTALS) { cmd('execute in minecraft:the_end run kill @e[type=end_crystal]'); await sleep(1500); console.log('crystals removed'); }
    const under = body.at(body.pos.floored().offset(0, -1, 0))?.name, inBlock = body.solid(body.pos.floored()) || body.solid(body.pos.floored().offset(0, 1, 0));
    console.log(`start ${body.pos.floored()} dim ${body.dim} under ${under} inside ${!!inBlock} hp ${Math.round(bot.health)} bow ${body.count('bow')} arrows ${body.count('arrow')} bed ${body.count('white_bed')} crystals ${crystalsNow(bot)} dragon ${dragonNow(bot) ? 'yes' : 'no'}`);
    body.cancelled = null; mem.dragonDead = false; body.mark = body.deaths; body.ignore?.clear?.();
    let dead = false, low = bot.health, dLow = 200, c0 = crystalsNow(bot), cMin = c0, voided = false, leftPlat = false, roused = 0, howDied = '';
    const onDeath = () => { dead = true; howDied = howDied || (body.pos.y < 0 ? 'void' : 'died'); }; bot.on('death', onDeath);
    const onMsg = (m) => { const s = String(m); if (/died|slain|shot|blown|fell|hit the ground|burned|dragon|void|squashed|fireball/.test(s)) howDied = s.slice(0, 80); }; bot.on('messagestr', onMsg);
    const t0 = Date.now();
    const beat = setInterval(() => {
      if (dead) return;
      low = Math.min(low, bot.health); const d = dragonNow(bot), h = hpOf(d); if (h !== null) dLow = Math.min(dLow, h);
      const c = crystalsNow(bot); if (c < cMin) cMin = c; if (c0 < c) c0 = c;
      if (Math.hypot(body.pos.x - plat.x, body.pos.z - plat.z) > 6) leftPlat = true;
      if (body.pos.y < 0) voided = true; roused = Math.max(roused, angryMen(bot));
      if (Date.now() - t0 > SECS * 1000) body.cancelled = 'arena: time';
    }, 200);
    const snap = LOUD ? setInterval(() => { const d = dragonNow(bot); console.log(`  t${Math.round((Date.now() - t0) / 1000)}s ${body.pos.floored()} hp ${Math.round(bot.health)} crystals ${crystalsNow(bot)} dragon ${d ? `${Math.round(hpOf(d) ?? -1)} at ${d.position.floored()}` : '-'} men ${angryMen(bot)}`); }, 15000) : null;
    const sk = makeSkills(body, log, mem, () => {}, { botName: NAME });
    let how = 'done'; try { how = await sk.dragon(); } catch (e) { how = e.message.slice(0, 90); }
    clearInterval(beat); clearInterval(snap); bot.removeListener('death', onDeath); bot.removeListener('messagestr', onMsg);
    const secs = Math.round((Date.now() - t0) / 1000), won = /dead/.test(how) && !dead;
    const gone = Math.max(0, 10 - crystalsNow(bot));
    const row = { won, dead, secs, crystals: gone, dLow: Math.round(dLow), low: Math.round(low), how: dead ? (howDied || how) : how, leftPlat, voided, roused, arrows: ARROWS, bed: BED };
    results.push(row);
    console.log(`#${k + 1} arrows ${ARROWS} beds ${BEDS}: ${won ? 'WIN' : dead ? 'DIED' : 'LOST'} crystals ${gone}/${c0 || 10} dragon low ${row.dLow} bot low ${row.low} ${ (secs / 60).toFixed(1) } min; left platform ${leftPlat}; void ${voided}; endermen roused ${roused}; ${row.how}`);
    await sleep(1500);
  }
  if (results.length) console.log(`TOTAL ${results.filter((r) => r.won).length} of ${results.length} won`);
  await stop(results.length && results.every((r) => r.won) ? 0 : (DO_DRAGON ? 1 : 0));
})().catch(async (e) => { console.log('arena failed', e); await stop(3); });
