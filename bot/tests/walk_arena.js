// How fast and how surely the bots walk natural ground: the same trips every run. node tests/walk_arena.js [trips] [--log]
// Own world (arena/walkworld, seed 20261228). Prints blocks a second, trips made, failed steps. FOLLOW=old: the path follower as it was.
// --only=3,6: just those trips. --repeat=3: the same trips again in this server start. --trace: positions and paths.
const path = require('path'), fs = require('fs'), { spawn } = require('child_process');
const A = path.join(__dirname, '../arena'), N = +(process.argv.slice(2).find((a) => /^\d+$/.test(a)) || 12), LOUD = process.argv.includes('--log');
Object.assign(process.env, { MC_HOST: '127.0.0.1', MC_PORT: '25671', PLACED_FILE: path.join(A, 'placed.json') });
fs.writeFileSync(path.join(A, 'telemetry.json'), '{}');
require('../agent/telemetry').configure({ file: path.join(A, 'telemetry.json') }); // never the live bots' file
const { connect, sleep, goals } = require('../worlds/minecraft/body');
const srv = spawn(process.env.ARENA_JAVA || 'C:/Program Files/Java/jdk-26.0.2/bin/java.exe', ['-Xms600M', '-Xmx1600M', '-XX:+UseSerialGC', '-jar', 'paper-26.3-253.jar', '--config', 'walk.properties', 'nogui'], { cwd: A });
let out = ''; srv.stdout.on('data', (d) => { out = (out + d).slice(-20000); });
const cmd = (c) => srv.stdin.write(c + '\n'), NAME = 'ArenaBot', stop = async (code) => { cmd('stop'); await sleep(8000); srv.kill(); process.exit(code); };
process.on('unhandledRejection', (e) => console.log('unhandled', e?.message));
const log = (s) => { if (LOUD) console.log('   ', s.trim().slice(0, 260)); };
(async () => {
  for (let i = 0; i < 300 && !/Done \(/.test(out); i++) await sleep(1000);
  cmd('difficulty peaceful'); for (const g of ['doMobSpawning', 'spawn_mobs', 'spawn_monsters', 'doDaylightCycle', 'advance_time', 'doWeatherCycle', 'advance_weather']) cmd(`gamerule ${g} false`); cmd('time set noon'); cmd('gamerule doImmediateRespawn true'); cmd('gamerule immediate_respawn true');
  const mem = { places: {}, lives: 1, danger: [], graveSeeded: true }, body = await connect(NAME, log, mem), bot = body.bot, fixes = {};
  bot.on('path_fix', (k, kind) => { const n = k + (kind ? `.${kind}` : ''); fixes[n] = (fixes[n] || 0) + 1; }); bot.on('ledge_stop', () => { fixes.ledge = (fixes.ledge || 0) + 1; });
  if (process.env.FOLLOW === 'old') setInterval(() => { bot.pathfinder.oldFollow = true; }, 200);
  const spots = []; for (const b of ['forest', 'taiga', 'plains', 'savanna', 'birch_forest', 'dark_forest']) { out = ''; cmd(`execute positioned ${b === 'plains' ? 3000 : 0} 64 0 run locate biome minecraft:${b}`); let m = null; for (let i = 0; i < 60 && !(m = /\[(-?\d+), (?:~|-?\d+), (-?\d+)\]/.exec(out.replace(/\x1b\[[\d;]*m/g, ''))); i++) await sleep(500); if (m) spots.push([+m[1], +m[2], b]); }
  console.log('ground:', spots.map((s) => s.join(',')).join(' | '));
  // Where the time goes, tick by tick: digging, swimming, on its way, or standing with no key down.
  const spent = {}; let on = false, walked = 0, lastWalk = null, stuckN = 0, badN = 0, replanN = 0;
  bot.on('physicsTick', () => {
    if (!on) return;
    const p = bot.entity.position;
    if (lastWalk) walked += Math.hypot(p.x - lastWalk.x, p.z - lastWalk.z);
    lastWalk = p.clone();
    const c = bot.controlState, k = bot.targetDigBlock ? 'dig' : bot.entity.isInWater ? (c.forward ? 'swim' : 'float') : c.forward ? (c.sprint ? 'sprint' : 'walk') : c.back || c.sneak ? 'place' : 'stand'; spent[k] = (spent[k] || 0) + 0.05;
  });
  const table = (t) => Object.entries(t).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(' ');
  let made = 0, time = 0, dist = 0, died = 0, walkedAll = 0, straightAll = 0, badAll = 0, stuckAll = 0, replanAll = 0, trips = 0;
  bot.on('death', () => { died++; }); let resyncs = 0; const quit0 = bot.quit.bind(bot); bot.quit = (r) => { if (r === 'resync') resyncs++; else quit0(r); };
  const ONLY = (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean).map(Number), TRACE = process.argv.includes('--trace');
  const REPEAT = Math.max(1, +(String(process.argv.find((a) => a.startsWith('--repeat=')) || '').slice(9) || 1));
  let lastPath = null, given = false; bot.on('path_update', (r) => { lastPath = r; if (TRACE && on && (r.status !== 'partial' || r.path.length)) console.log(`    path ${r.status}: ${r.path.length} steps, ${r.visitedNodes} cells, ${Math.round(r.time)} ms, cost ${Math.round(r.cost)}`); });
  bot.on('path_reset', (why) => { if (on && why === 'stuck') stuckN++; if (TRACE && on) console.log('    reset', why); });
  bot.on('path_fix', (k) => { if (!on) return; if (k === 'badStep') badN++; if (k === 'replan' || k === 'onward') replanN++; });
  if (TRACE) setInterval(() => { if (!on) return; const c = bot.controlState, p = bot.entity.position; console.log(`    ${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)} ${bot.entity.onGround ? 'ground' : bot.entity.isInWater ? 'water' : 'air'} [${Object.keys(c).filter((k) => c[k]).join(' ')}]${bot.targetDigBlock ? ' dig ' + bot.targetDigBlock.name : ''} -> ${(lastPath?.path || []).slice(0, 3).map((n) => `${Math.floor(n.x)},${Math.floor(n.y)},${Math.floor(n.z)}${n.toBreak.length ? ' b' + n.toBreak.length : ''}${n.toPlace.length ? ' p' + n.toPlace.length : ''}`).join(' | ')}`); }, 500);
  for (let r = 0; r < REPEAT; r++) {
    if (REPEAT > 1) console.log(`RUN ${r + 1} of ${REPEAT}`);
    let madeR = 0, timeR = 0, distR = 0, walkedR = 0, straightR = 0, badR = 0, stuckR = 0, replanR = 0, tripsR = 0;
    for (let i = 0; i < N; i++) {
      if (ONLY.length && !ONLY.includes(i + 1)) continue;
      const a = i * 2.4, C = spots[i % spots.length], sx = C[0] + Math.round(30 * Math.cos(a * 1.7)), sz = C[1] + Math.round(30 * Math.sin(a * 1.7)), gx = sx + Math.round(60 * Math.cos(a)), gz = sz + Math.round(60 * Math.sin(a));
      bot.physicsEnabled = false; cmd(`gamemode spectator ${NAME}`); cmd(`tp ${NAME} ${sx} 120 ${sz}`); await sleep(given ? 5000 : 12000); cmd(`execute positioned ${sx}.5 0 ${sz}.5 positioned over motion_blocking run tp ${NAME} ~ ~ ~`); /* always the same block: spreadplayers chose one at random, a treetop or the ground beside it */ await sleep(1500); cmd(`gamemode survival ${NAME}`); await sleep(500); bot.physicsEnabled = true;
      if (!given) for (const [n, c] of [['diamond_pickaxe', 1], ['iron_axe', 1], ['iron_shovel', 1], ['cobblestone', 128], ['dirt', 64]]) cmd(`give ${NAME} ${n} ${c}`); cmd(`effect give ${NAME} minecraft:saturation 5 5`); cmd(`effect give ${NAME} minecraft:instant_health 1 5`);
      given = true; for (let k = 0; k < 40 && !body.best('pickaxe'); k++) await sleep(250); await sleep(1500);
      body.cancelled = null; body.mark = body.deaths; body.bad?.clear?.(); bot.pathfinder.movements?.badSteps?.clear?.();
      walked = 0; lastWalk = null; stuckN = 0; badN = 0; replanN = 0;
      on = true; const s0 = { ...spent }, from = body.pos.clone(), f0 = { ...fixes }, t0 = Date.now(), d0 = Math.hypot(gx - from.x, gz - from.z); let how = 'ok';
      try { await body.goto(new goals.GoalNearXZ(gx, gz, 2), 90000); } catch (e) { how = e.message.slice(0, 70); }
      on = false; const ds = Object.fromEntries(Object.entries(spent).map(([k, v]) => [k, v - (s0[k] || 0)]).filter(([, v]) => v > 0.4)); const s = (Date.now() - t0) / 1000, left = Math.hypot(gx - body.pos.x, gz - body.pos.z), ok = left < 4; made += ok; madeR += ok; time += s; timeR += s; dist += Math.max(0, d0 - left); distR += Math.max(0, d0 - left);
      walkedAll += walked; walkedR += walked; straightAll += d0; straightR += d0; badAll += badN; badR += badN; stuckAll += stuckN; stuckR += stuckN; replanAll += replanN; replanR += replanN; trips++; tripsR++;
      const df = Object.entries(fixes).map(([k, v]) => [k, v - (f0[k] || 0)]).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(', ');
      const tag = REPEAT > 1 ? ` trip ${i + 1} run ${r + 1}` : ` trip ${i + 1}`;
      console.log(`${ok ? 'OK  ' : 'FAIL'}${tag}: ${Math.round(d0 - left)} of ${Math.round(d0)} blocks (${C[2]}) in ${s.toFixed(1)}s, ${((d0 - left) / s).toFixed(1)} a second, y ${Math.round(from.y)}->${Math.round(body.pos.y)}; ${how}; ${table(ds)}${df ? `; ${df}` : ''}; walked ${walked.toFixed(1)} vs ${d0.toFixed(1)} straight (${(walked / Math.max(d0, 0.1)).toFixed(2)}x); bad ${badN} stuck ${stuckN} replan ${replanN}; ${Math.round(from.x)},${Math.round(from.z)} -> ${gx},${gz}`);
    }
    if (REPEAT > 1) console.log(`RUN ${r + 1} TOTAL ${madeR} of ${tripsR} trips, ${Math.round(distR)} blocks in ${Math.round(timeR)}s: ${(distR / Math.max(timeR, 0.001)).toFixed(2)} a second; walked ${walkedR.toFixed(0)} vs ${straightR.toFixed(0)} straight; bad ${badR} stuck ${stuckR} replan ${replanR}`);
  }
  console.log(`TOTAL ${made} of ${trips} trips, ${Math.round(dist)} blocks in ${Math.round(time)}s: ${(dist / Math.max(time, 0.001)).toFixed(2)} a second; walked ${walkedAll.toFixed(0)} vs ${straightAll.toFixed(0)} straight (${(walkedAll / Math.max(straightAll, 0.1)).toFixed(2)}x); bad ${badAll} stuck ${stuckAll} replan ${replanAll}; ${table(spent)}; deaths ${died}, out of sync ${resyncs}; ${JSON.stringify(fixes)}`); await stop(0);
})().catch(async (e) => { console.log('failed', e); await stop(3); });
