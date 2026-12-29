/* Private server arena (arena/, Paper 26.3 on 127.0.0.1:25671, Hard difficulty) for worlds/minecraft/beacon.js:
   - Obeys arena/LOCK atomically so only one test server runs on the machine.
   - --skulls [runs] [want] [secs]: JOB 1 witherSkulls(n) behind a 2-high gap in a real Nether Fortress (--natural for unseeded spawns).
   - --end    [runs] [secs]:        JOB 2 fightWither({ mode: 'end' }) under the End exit portal bedrock with the runner's exact kit.
   - --tunnel [runs] [secs]:        JOB 2 fightWither({ mode: 'tunnel' }) in a deep narrow deepslate tunnel far from the farm.
   - --beacon [runs]:               JOB 3 placeBeacon() from raw materials near (-79, 72, 194) open to the sky + effect verification.
   - --compare: runs both --end and --tunnel head-to-head. */
const fs = require('fs'), path = require('path'), net = require('net'), { spawn, execSync } = require('child_process');

const A = path.join(__dirname, '../arena');
const MAIN_LOCK = require('path').join(__dirname, '../arena/LOCK');
const OWNER_FILE = path.join(MAIN_LOCK, 'owner');
const JAVA = process.env.ARENA_JAVA || 'C:/Program Files/Java/jdk-26.0.2/bin/java.exe';
const NAME = 'ArenaBot';

const args = process.argv.slice(2);
const nums = args.filter((a) => /^\d+$/.test(a)).map(Number);
const LOUD = args.includes('--log');
const DO_SKULLS = args.includes('--skulls');
const DO_END = args.includes('--end') || args.includes('--compare');
const DO_TUNNEL = args.includes('--tunnel') || args.includes('--compare');
const DO_BEACON = args.includes('--beacon');
const NATURAL = args.includes('--natural');
const SKULLS_BOTH = args.includes('--skulls-both');
const ARROWS = +(args.find((a) => /^--arrows=/.test(a))?.slice(9) ?? 32);
const RUNS_OPT = +(args.find((a) => /^--runs=/.test(a))?.slice(7) ?? 0);
const END_RUNS = +(args.find((a) => /^--end-runs=/.test(a))?.slice(11) ?? 0);
const TUNNEL_RUNS = +(args.find((a) => /^--tunnel-runs=/.test(a))?.slice(14) ?? 0);
const BEACON_RUNS = +(args.find((a) => /^--beacon-runs=/.test(a))?.slice(14) ?? 0);
const SKULL_RUNS = +(args.find((a) => /^--skull-runs=/.test(a))?.slice(13) ?? 0);
const SECS_OPT = +(args.find((a) => /^--secs=/.test(a))?.slice(7) ?? 0);
const SKULL_SECS_OPT = +(args.find((a) => /^--skull-secs=/.test(a))?.slice(13) ?? 0);
const WANT_OPT = +(args.find((a) => /^--want=/.test(a))?.slice(7) ?? 0);

Object.assign(process.env, { MC_HOST: '127.0.0.1', MC_PORT: '25671', PLACED_FILE: path.join(A, 'placed.json') });
try { fs.unlinkSync(path.join(A, 'telemetry.json')); } catch (_) {}
fs.writeFileSync(path.join(A, 'telemetry.json'), '{}');
require('../agent/telemetry').configure({ file: path.join(A, 'telemetry.json') });

const { connect, Vec3, sleep } = require('../worlds/minecraft/body');
const makeSkills = require('../worlds/minecraft/skills');
const makeBeacon = require('../worlds/minecraft/beacon');

let lockHeld = false, srv = null, out = '';
const waits = [];

function paperRunning() {
  try {
    const txt = execSync('powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \\"Name=\'java.exe\'\\" | Select-Object -ExpandProperty CommandLine"', { encoding: 'utf8', timeout: 6000 });
    return /paper-26\.3/i.test(txt);
  } catch (_) { return false; }
}

async function acquireLock() {
  for (let tries = 0; tries < 60; tries++) {
    try {
      fs.mkdirSync(MAIN_LOCK);
      lockHeld = true;
      fs.writeFileSync(OWNER_FILE, `beacon ${new Date().toISOString()}\n`);
      return;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        const st = fs.statSync(OWNER_FILE);
        if (Date.now() - st.mtimeMs > 25 * 60000 && !paperRunning()) {
          console.log('removing stale arena LOCK (>25m, no paper-26.3 java running)');
          fs.rmSync(MAIN_LOCK, { recursive: true, force: true });
          continue;
        }
      } catch (_) {}
      const who = (() => { try { return fs.readFileSync(OWNER_FILE, 'utf8').trim(); } catch (_) { return 'unknown'; } })();
      console.log(`arena LOCK held by (${who}); waiting 30s...`);
      await sleep(30000);
    }
  }
  throw new Error('could not acquire arena LOCK after 30 minutes');
}

function releaseLock() {
  if (!lockHeld) return;
  lockHeld = false;
  try { fs.rmSync(MAIN_LOCK, { recursive: true, force: true }); } catch (_) {}
}

const portFree = () => new Promise((ok) => {
  const s = net.connect({ host: '127.0.0.1', port: 25671 }, () => { s.destroy(); ok(false); });
  s.on('error', () => ok(true));
});

const cmd = (c) => srv.stdin.write(c + '\n');
const ask = (c, re, ms = 12000) => new Promise((ok, no) => {
  out = '';
  const w = { re, from: 0, ok };
  waits.push(w);
  if (c) cmd(c);
  setTimeout(() => {
    if (waits.includes(w)) { waits.splice(waits.indexOf(w), 1); no(new Error(`no answer to ${c}: ${out.slice(-300)}`)); }
  }, ms);
});

async function stop(code = 0) {
  try { if (srv) cmd('stop'); } catch (_) {}
  if (srv) await sleep(6000);
  try { srv?.kill(); } catch (_) {}
  srv = null;
  releaseLock();
  process.exit(code);
}

process.on('SIGINT', () => stop(1));
process.on('SIGTERM', () => stop(1));
process.on('exit', () => { try { srv?.kill(); } catch (_) {} releaseLock(); });
process.on('unhandledRejection', (e) => console.log('unhandled', e?.message));

async function bootServer({ wipePlayers = true } = {}) {
  for (let i = 0; i < 60 && !(await portFree()); i++) await sleep(1000);
  if (!(await portFree())) throw new Error('port 25671 busy');
  if (wipePlayers) { try { fs.rmSync(path.join(A, 'world', 'players'), { recursive: true, force: true }); } catch (_) {} }
  srv = spawn(JAVA, ['-Xms400M', '-Xmx1100M', '-XX:+UseSerialGC', '-jar', 'paper-26.3-253.jar', 'nogui'], { cwd: A });
  srv.stdout.on('data', (d) => {
    out = (out + d).slice(-24000);
    for (const w of [...waits]) { const m = w.re.exec(out.slice(w.from)); if (m) { waits.splice(waits.indexOf(w), 1); w.ok(m); } }
  });
  srv.stderr.on('data', (d) => { out = (out + d).slice(-24000); });
  await ask(null, /Done \(/, 240000);
  if (/FAILED TO BIND TO PORT/.test(out)) throw new Error('failed to bind 25671');
  cmd('difficulty hard');
  cmd('gamerule doDaylightCycle false');
  cmd('gamerule doImmediateRespawn true');
  cmd('gamerule immediate_respawn true');
  cmd('gamerule keepInventory false');
}

function giveRunnerKit({ skulls = 0, soulSand = 0, arrows = ARROWS, extraBlocks = 128 } = {}) {
  cmd(`clear ${NAME}`);
  cmd(`effect clear ${NAME}`);
  for (const [slot, item] of [
    ['armor.head', 'iron_helmet'],
    ['armor.chest', 'iron_chestplate'],
    ['armor.legs', 'iron_leggings'],
    ['armor.feet', 'iron_boots'],
    ['weapon.offhand', 'shield'],
  ]) cmd(`item replace entity ${NAME} ${slot} with minecraft:${item}`);
  const G = (it, n = 1) => { if (n > 0) cmd(`give ${NAME} minecraft:${it} ${n}`); };
  G('diamond_sword', 1);
  G('bow', 1);
  G('arrow', arrows);
  G('diamond_pickaxe', 1);
  G('diamond_pickaxe', 1);
  G('bread', 64);
  G('cobblestone', extraBlocks);
  if (skulls) G('wither_skeleton_skull', skulls);
  if (soulSand) G('soul_sand', soulSand);
  cmd(`effect give ${NAME} minecraft:instant_health 1 5`);
  cmd(`effect give ${NAME} minecraft:saturation 1 5`);
}

/* Build an active End exit portal fountain at (0, yTop, 0) matching EndPodiumFeature(active=true) */
async function buildActiveEndFountain(yBed = 60) {
  const E = 'execute in minecraft:the_end run ';
  cmd(`${E}forceload add -32 -32 32 32`);
  cmd(`gamemode creative ${NAME}`);
  cmd(`${E}tp ${NAME} 6 ${yBed + 2} 0`);
  await sleep(3000);
  cmd(`${E}kill @e[type=minecraft:ender_dragon]`);
  cmd(`${E}kill @e[type=minecraft:wither]`);
  /* solid end_stone island core beneath the fountain */
  cmd(`${E}fill -16 ${yBed - 10} -16 18 ${yBed} 16 minecraft:end_stone`);
  cmd(`${E}fill -16 ${yBed + 1} -16 18 ${yBed + 10} 16 minecraft:air`);
  /* EndPodiumFeature layers:
     y = yBed:     bedrock where dist^2 + 1 < 6.25 only: the 5x5 without its corners (21 blocks), end_stone around it
     y = yBed + 1: bedrock rim (2.5 < dist <= 3.5), end_portal inside (dist <= 2.5), central bedrock pillar at (0, yBed+1, 0)
     y = yBed + 2..4: central bedrock column at (0, y, 0), wall torches onyBed+3 */
  for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) {
    const d2 = x * x + z * z;
    if (d2 + 1 < 6.25) cmd(`${E}setblock ${x} ${yBed} ${z} minecraft:bedrock`);
    if (d2 < 12.25 && d2 >= 6.25) cmd(`${E}setblock ${x} ${yBed + 1} ${z} minecraft:bedrock`);
    else if (d2 < 6.25 && (x !== 0 || z !== 0)) cmd(`${E}setblock ${x} ${yBed + 1} ${z} minecraft:end_portal`);
  }
  for (let dy = 1; dy <= 4; dy++) cmd(`${E}setblock 0 ${yBed + dy} 0 minecraft:bedrock`);
  await sleep(1500);
}

const hpOf = (e) => { const h = Number(e?.metadata?.[9]); return Number.isFinite(h) ? h : null; };

async function runWitherTrials(mode, runs, secs, bodyRef, log, mem) {
  let body = bodyRef;
  const results = [];
  for (let r = 0; r < runs; r++) {
    if (body.ended) {
      await sleep(1500);
      body = await connect(NAME, log, mem);
      cmd(`op ${NAME}`);
      await sleep(1500);
    }
    const bot = body.bot;
    cmd('execute in minecraft:the_end run kill @e[type=minecraft:wither]');
    cmd('execute in minecraft:overworld run kill @e[type=minecraft:wither]');
    cmd('execute in minecraft:the_end run kill @e[type=minecraft:item]');
    cmd('execute in minecraft:overworld run kill @e[type=minecraft:item]');
    if (mode === 'end') {
      await buildActiveEndFountain(60);
      giveRunnerKit({ skulls: 3, soulSand: 4, arrows: ARROWS });
      await sleep(800);
      cmd(`execute in minecraft:the_end run tp ${NAME} 8.5 61 0.5`);
      cmd(`gamemode survival ${NAME}`);
      await sleep(2500);
    } else {
      /* deep underground in overworld, 280 blocks away from farm (-79, 72, 194) at (200, -54, 194) */
      const sx = 200 + r * 24, sz = 194, sy = -54;
      cmd(`execute in minecraft:overworld run forceload add ${sx - 16} ${sz - 16} ${sx + 64} ${sz + 32}`);
      cmd(`gamemode creative ${NAME}`);
      cmd(`execute in minecraft:overworld run tp ${NAME} ${sx + 0.5} ${sy} ${sz + 0.5}`);
      await sleep(3000);
      /* solid deepslate slab so caves/lava don't invalidate the comparison between runs */
      cmd(`execute in minecraft:overworld run fill ${sx - 12} ${sy - 4} ${sz - 8} ${sx + 56} ${sy + 7} ${sz + 8} minecraft:deepslate`);
      cmd(`execute in minecraft:overworld run fill ${sx - 1} ${sy} ${sz - 1} ${sx + 1} ${sy + 1} ${sz + 1} minecraft:air`);
      giveRunnerKit({ skulls: 3, soulSand: 4, arrows: ARROWS });
      await sleep(800);
      cmd(`execute in minecraft:overworld run tp ${NAME} ${sx + 0.5} ${sy} ${sz + 0.5}`);
      cmd(`gamemode survival ${NAME}`);
      await sleep(2500);
    }

    body.cancelled = null; body.mark = body.deaths; body.bad?.clear?.();
    mem.dragonDead = true;
    mem.places = { farm: { x: -79, y: 72, z: 194, dim: 'overworld' } };
    const sk = makeSkills(body, log, mem, () => {}, { botName: NAME });
    const beacon = makeBeacon({ body, log, mem, save: () => {}, ...sk });

    let deaths = 0, lowHp = bot.health, prevHp = bot.health, hpLost = 0, witherLow = 300, deathCause = '';
    const bread0 = body.count('bread'), arrows0 = body.count('arrow');
    const onHealth = () => {
      if (bot.health < prevHp) hpLost += (prevHp - bot.health);
      prevHp = bot.health;
      if (bot.health > 0) lowHp = Math.min(lowHp, bot.health);
    };
    const onDeath = () => { deaths++; lowHp = 0; };
    const onMsg = (m) => { const s = String(m); if (/slain|wither|blown|shot|died|suffocated|fell/i.test(s)) deathCause = s.slice(0, 90); };
    bot.on('health', onHealth); bot.on('death', onDeath); bot.on('messagestr', onMsg);

    const t0 = Date.now();
    let sawActive = false;
    const beat = setInterval(() => {
      const w = Object.values(bot.entities).find((e) => e.name === 'wither');
      const wh = hpOf(w), inv = Number(w?.metadata?.[19] ?? 0);
      if (w && inv === 0) sawActive = true;
      if (wh !== null && (sawActive || wh < witherLow)) {
        if (sawActive) witherLow = Math.min(witherLow, wh);
      }
      if (Date.now() - t0 > secs * 1000 && !body.cancelled) body.cancelled = 'arena: time';
    }, 150);
    const snap = LOUD ? setInterval(() => {
      const w = Object.values(bot.entities).find((e) => e.name === 'wither');
      console.log(`    [t=${Math.round((Date.now() - t0) / 1000)}s] bot=${body.pos.floored()} hp=${bot.health.toFixed(1)} food=${bot.food} wither=${w ? `hp:${hpOf(w)} inv:${w.metadata?.[19]} pos:${w.position.x.toFixed(1)},${w.position.y.toFixed(1)},${w.position.z.toFixed(1)}` : 'none'}`);
    }, 4000) : null;

    let msg = 'done';
    try { msg = await sk.fightWither({ mode, force: true }); /* wired as the live bot has it */ }
    catch (e) { msg = e.message.slice(0, 100); }
    clearInterval(beat);
    if (snap) clearInterval(snap);
    bot.removeListener('health', onHealth); bot.removeListener('death', onDeath); bot.removeListener('messagestr', onMsg);

    const elapsed = (Date.now() - t0) / 1000;
    const star = body.ended ? 0 : body.count('nether_star');
    if (star >= 1) witherLow = 0;
    const won = deaths === 0 && star >= 1;
    const breadUsed = Math.max(0, bread0 - body.count('bread'));
    const arrowsUsed = Math.max(0, arrows0 - body.count('arrow'));
    const row = { mode, run: r + 1, won, deaths, hpLost: +hpLost.toFixed(1), lowHp: +lowHp.toFixed(1), endHp: +bot.health.toFixed(1), witherLow: Math.round(witherLow), breadUsed, arrowsUsed, secs: +elapsed.toFixed(1), msg: deaths ? (deathCause || msg) : msg };
    results.push(row);
    console.log(`[${mode.toUpperCase()} #${r + 1}] ${won ? 'WIN ' : 'FAIL'} | time=${row.secs}s | hpLost=${row.hpLost} | lowHp=${row.lowHp} | deaths=${deaths} | witherLow=${row.witherLow} | arrows=${arrowsUsed} | bread=${breadUsed} | star=${star} | ${row.msg}`);
    await sleep(2000);
  }
  const wins = results.filter((x) => x.won).length;
  const totLost = results.reduce((a, x) => a + x.hpLost, 0);
  const totDeaths = results.reduce((a, x) => a + x.deaths, 0);
  console.log(`SUMMARY ${mode.toUpperCase()}: ${wins}/${results.length} wins, ${totDeaths} deaths, avg hpLost ${(totLost / results.length).toFixed(1)}, avg time ${(results.reduce((a, x) => a + x.secs, 0) / results.length).toFixed(1)}s`);
  return results;
}

async function runSkullsArena(runs, want, secs, body, log, mem, naturalOverride = null) {
  const isNatural = naturalOverride !== null ? naturalOverride : NATURAL;
  const bot = body.bot, IN = 'execute in minecraft:the_nether run ', results = [];
  cmd('scoreboard objectives add wskills minecraft.killed:minecraft.wither_skeleton');
  cmd(`gamemode spectator ${NAME}`);
  const loc = await ask('execute in minecraft:the_nether positioned 0 64 0 run locate structure minecraft:fortress', /\[(-?\d+), ~, (-?\d+)\]/, 25000);
  const fx = +loc[1], fz = +loc[2];
  cmd(`${IN}forceload add ${fx - 48} ${fz - 48} ${fx + 48} ${fz + 48}`);
  cmd(`${IN}tp ${NAME} ${fx} 70 ${fz}`);
  await sleep(6000);
  /* find an open 3-high nether_bricks walkway with at least 12 connected walkway cells on the same level */
  let walk = null, bestWalkN = -1;
  const allBricks = body.blocks(['nether_bricks'], 64, 900).filter((p) => !body.solid(p.offset(0, 1, 0)) && !body.solid(p.offset(0, 2, 0)) && !body.solid(p.offset(0, 3, 0)) && !body.lavaNear(p.offset(0, 1, 0)));
  for (const p of allBricks.slice(0, 120)) {
    const sameLvl = allBricks.filter((q) => Math.abs(q.y - p.y) <= 1 && q.distanceTo(p) <= 18).length;
    if (sameLvl > bestWalkN) { bestWalkN = sameLvl; walk = p.offset(0, 1, 0); }
  }
  if (!walk) {
    walk = new Vec3(fx, 66, fz);
    cmd(`${IN}fill ${fx - 18} 65 ${fz - 2} ${fx + 18} 65 ${fz + 2} minecraft:nether_bricks`);
    cmd(`${IN}fill ${fx - 18} 66 ${fz - 2} ${fx + 18} 69 ${fz + 2} minecraft:air`);
    await sleep(1500);
  }
  console.log(`fortress walkway at ${walk} (same-level bricks=${bestWalkN}, located fortress ${fx},${fz})`);

  for (let r = 0; r < runs; r++) {
    cmd(`gamerule doMobSpawning ${isNatural ? 'true' : 'false'}`);
    cmd(`${IN}kill @e[type=minecraft:wither_skeleton]`);
    cmd(`${IN}kill @e[type=minecraft:blaze]`);
    cmd(`scoreboard players set ${NAME} wskills 0`);
    giveRunnerKit({ arrows: 16 });
    await sleep(800);
    cmd(`${IN}tp ${NAME} ${walk.x + 0.5} ${walk.y} ${walk.z + 0.5}`);
    cmd(`gamemode survival ${NAME}`);
    await sleep(2500);

    body.cancelled = null; body.mark = body.deaths;
    mem.places = { fortress: { x: walk.x, y: walk.y, z: walk.z, dim: 'the_nether' } };
    const sk = makeSkills(body, log, mem, () => {}, { botName: NAME });
    const beacon = makeBeacon({ body, log, mem, save: () => {}, ...sk });

    let deaths = 0, hpLost = 0, prevHp = bot.health, lowHp = bot.health;
    const onHealth = () => { if (bot.health < prevHp) hpLost += (prevHp - bot.health); prevHp = bot.health; if (bot.health > 0) lowHp = Math.min(lowHp, bot.health); };
    const onDeath = () => { deaths++; lowHp = 0; };
    bot.on('health', onHealth); bot.on('death', onDeath);

    /* unless natural mode, keep 3 wither skeletons stocked on same-deck nether_bricks 7-18 blocks out */
    const feeder = isNatural ? null : setInterval(() => {
      const cur = Object.values(bot.entities).filter((e) => e.name === 'wither_skeleton' && e.isValid !== false && e.position.distanceTo(body.pos) < 28).length;
      if (cur >= 3) return;
      const spots = body.blocks(['nether_bricks'], 22, 250).filter((p) => {
        const d = Math.hypot(p.x - body.pos.x, p.z - body.pos.z);
        return d >= 6 && d <= 18 && Math.abs(p.y + 1 - body.pos.y) <= 2 && !body.solid(p.offset(0, 1, 0)) && !body.solid(p.offset(0, 2, 0)) && !body.solid(p.offset(0, 3, 0));
      });
      const sp = spots[Math.floor(Math.random() * spots.length)];
      if (sp) cmd(`${IN}summon minecraft:wither_skeleton ${sp.x + 0.5} ${sp.y + 1} ${sp.z + 0.5}`);
    }, 2500);

    const t0 = Date.now();
    let msg = 'done';
    try { msg = await beacon.witherSkulls(want, { maxMs: secs * 1000 }); }
    catch (e) { msg = e.message.slice(0, 110); }
    if (feeder) clearInterval(feeder);
    cmd('gamerule doMobSpawning true');
    bot.removeListener('health', onHealth); bot.removeListener('death', onDeath);

    const elapsed = (Date.now() - t0) / 1000;
    const sbKills = +((await ask(`scoreboard players get ${NAME} wskills`, /has (\d+)/).catch(() => [0, 0]))[1]);
    const kills = Math.max(sbKills, beacon.witherSkulls.last?.kills || 0);
    const skulls = body.count('wither_skeleton_skull');
    const kpm = elapsed > 0 ? (kills / (elapsed / 60)) : 0;
    const hoursFor120 = kpm > 0 ? (120 / (kpm * 60)) : null;
    results.push({ run: r + 1, kills, skulls, deaths, hpLost: +hpLost.toFixed(1), lowHp: +lowHp.toFixed(1), secs: +elapsed.toFixed(1), kpm: +kpm.toFixed(2), hoursFor120 });
    console.log(`[SKULLS #${r + 1}${isNatural ? ' natural' : ' stocked'}] kills=${kills} | skulls=${skulls}/${want} | rate=${kpm.toFixed(2)} kills/min | 120-kill est=${hoursFor120 ? hoursFor120.toFixed(2) + 'h' : 'inf'} | hpLost=${hpLost.toFixed(1)} | lowHp=${lowHp.toFixed(1)} | deaths=${deaths} | ${elapsed.toFixed(1)}s | ${msg}`);
    await sleep(1500);
  }
  return results;
}

async function runBeaconArena(runs, body, log, mem) {
  const bot = body.bot, results = [];
  for (let r = 0; r < runs; r++) {
    const fx = -79, fz = 194, fy = 72;
    cmd(`execute in minecraft:overworld run forceload add ${fx - 16} ${fz - 16} ${fx + 16} ${fz + 16}`);
    cmd(`gamemode creative ${NAME}`);
    cmd(`execute in minecraft:overworld run tp ${NAME} ${fx + 0.5} ${fy} ${fz + 0.5}`);
    await sleep(3000);
    /* clear open sky grass plot at (-79, 71, 194) */
    cmd(`execute in minecraft:overworld run fill ${fx - 8} ${fy - 3} ${fz - 8} ${fx + 8} ${fy - 1} ${fz + 8} minecraft:dirt`);
    cmd(`execute in minecraft:overworld run fill ${fx - 8} ${fy - 1} ${fz - 8} ${fx + 8} ${fy - 1} ${fz + 8} minecraft:grass_block`);
    cmd(`execute in minecraft:overworld run fill ${fx - 8} ${fy} ${fz - 8} ${fx + 8} 200 ${fz + 8} minecraft:air`);

    giveRunnerKit({ arrows: 8 });
    /* raw beacon + base ingredients: 1 nether_star, 5 glass, 3 obsidian, 82 iron_ingot (81 for 9 blocks + 1 payment), 4 oak_planks */
    cmd(`give ${NAME} minecraft:nether_star 1`);
    cmd(`give ${NAME} minecraft:glass 5`);
    cmd(`give ${NAME} minecraft:obsidian 3`);
    cmd(`give ${NAME} minecraft:iron_ingot 82`);
    cmd(`give ${NAME} minecraft:oak_planks 8`);
    await sleep(800);
    cmd(`execute in minecraft:overworld run tp ${NAME} ${fx + 3.5} ${fy} ${fz + 3.5}`);
    cmd(`gamemode survival ${NAME}`);
    await sleep(2000);

    body.cancelled = null; body.mark = body.deaths;
    mem.places = { farm: { x: fx, y: fy, z: fz, dim: 'overworld' } };
    const sk = makeSkills(body, log, mem, () => {}, { botName: NAME });
    const beacon = makeBeacon({ body, log, mem, save: () => {}, ...sk });

    const t0 = Date.now();
    let msg = '', ok = false;
    try {
      msg = await beacon.placeBeacon({ x: fx, y: fy, z: fz }, 'haste');
      ok = true;
    } catch (e) { msg = e.message; }
    const bp = mem.places.beacon;
    let baseCount = 0;
    if (bp) {
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
        if (body.at(new Vec3(bp.x + dx, bp.y - 1, bp.z + dz))?.name === 'iron_block') baseCount++;
      }
    }
    const beaconBlk = bp ? body.at(new Vec3(bp.x, bp.y, bp.z))?.name === 'beacon' : false;
    const fxActive = Object.values(bot.entity.effects || {}).map((e) => bot.registry.effects?.[e.id]?.name || e.id);
    const pass = ok && baseCount === 9 && beaconBlk && fxActive.some((n) => /haste/i.test(String(n)));
    results.push({ run: r + 1, pass, baseCount, beaconBlk, fxActive, secs: +((Date.now() - t0) / 1000).toFixed(1), msg });
    console.log(`[BEACON #${r + 1}] ${pass ? 'PASS' : 'FAIL'} | ironBase=${baseCount}/9 | beacon=${beaconBlk} | effects=[${fxActive.join(',')}] | ${((Date.now() - t0) / 1000).toFixed(1)}s | ${msg}`);
  }
  return results;
}

(async () => {
  await acquireLock();
  await bootServer();
  const log = (s) => { if (LOUD || /wither|skulls|beacon|DIED/i.test(s)) console.log('   ', String(s).trim().slice(0, 220)); };
  const mem = { places: { farm: { x: -79, y: 72, z: 194, dim: 'overworld' } }, lives: 1, danger: [], dragonDead: true };
  let body = await connect(NAME, log, mem);
  body.bot.on('kicked', (x) => console.log('kicked', String(x).slice(0, 200)));
  cmd(`op ${NAME}`);
  await sleep(1500);

  const anyFlag = DO_SKULLS || DO_END || DO_TUNNEL || DO_BEACON;
  if (DO_SKULLS || !anyFlag) {
    await runSkullsArena(SKULL_RUNS || RUNS_OPT || nums[0] || 1, WANT_OPT || nums[1] || 5, SKULL_SECS_OPT || SECS_OPT || nums[2] || 90, body, log, mem, SKULLS_BOTH ? false : null);
    if (SKULLS_BOTH) {
      if (body.ended) { body = await connect(NAME, log, mem); cmd(`op ${NAME}`); await sleep(1500); }
      await runSkullsArena(1, WANT_OPT || 3, SKULL_SECS_OPT || 90, body, log, mem, true);
    }
  }
  if (body.ended) { body = await connect(NAME, log, mem); cmd(`op ${NAME}`); await sleep(1500); }
  if (DO_END || !anyFlag) {
    await runWitherTrials('end', END_RUNS || RUNS_OPT || nums[0] || 3, SECS_OPT || nums[1] || 210, body, log, mem);
  }
  if (body.ended) { body = await connect(NAME, log, mem); cmd(`op ${NAME}`); await sleep(1500); }
  if (DO_TUNNEL || !anyFlag) {
    await runWitherTrials('tunnel', TUNNEL_RUNS || RUNS_OPT || nums[0] || 3, SECS_OPT || nums[1] || 210, body, log, mem);
  }
  if (body.ended) { body = await connect(NAME, log, mem); cmd(`op ${NAME}`); await sleep(1500); }
  if (DO_BEACON || !anyFlag) {
    await runBeaconArena(BEACON_RUNS || RUNS_OPT || nums[0] || 1, body, log, mem);
  }
  await stop(0);
})().catch(async (e) => {
  console.log('wither_arena failed:', e);
  await stop(2);
});
