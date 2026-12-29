// node run.js minecraft [--count N] [--names A,B]   play (1 or N in-process swarm bots)
// node run.js workspace "a goal"                      same agent, different job
const fs = require('fs'), path = require('path'), { monitorEventLoopDelay } = require('perf_hooks');
try { const p = require('./tools/patch_pathfinder'); if (p.length) console.log('[pathfinder patch] ' + p.join('; ')); } catch (e) { console.log('[pathfinder patch] ' + e.message); }
try { const p = require('./tools/patch_chunks'); if (p.length) console.log('[chunks patch] ' + p.join('; ')); } catch (e) { console.log('[chunks patch] ' + e.message); }
/* With 0.3 GB free and tests beside it the live process stood still for 7.6 s while a zombie took 14 health (life #766): it goes first,
   with its memory kept in, and a bot on the test server goes last. */
{ const os = require('os'), test = process.env.MC_HOST === '127.0.0.1', pri = os.constants.priority;
  try { os.setPriority(0, test ? pri.PRIORITY_BELOW_NORMAL : pri.PRIORITY_HIGH); } catch (_) {}
  if (!test && process.platform === 'win32') setTimeout(() => { try { require('child_process').spawn('powershell', ['-NoProfile', '-Command', `$p = Get-Process -Id ${process.pid}; $p.MaxWorkingSet = 1600MB; $p.MinWorkingSet = 700MB`], { windowsHide: true, stdio: 'ignore' }).on('error', () => {}).unref(); } catch (_) {} }, 20000).unref(); }
const { Agent, sleep } = require('./agent/core'), { Brain } = require('./agent/brain'), { createSwarm } = require('./agent/swarm');
const { appendLog } = require('./agent/log_writer');

const argv = process.argv.slice(2);
const rest = [];
let countOpt = process.env.BOT_COUNT, namesOpt = process.env.BOT_NAMES;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--count' && argv[i + 1]) countOpt = argv[++i];
  else if (a.startsWith('--count=')) countOpt = a.slice(8);
  else if (a === '--names' && argv[i + 1]) namesOpt = argv[++i];
  else if (a.startsWith('--names=')) namesOpt = a.slice(8);
  else rest.push(a);
}
const worldName = rest[0] || 'minecraft';
const goal = rest[1] || null;

const memDir = path.join(__dirname, 'memory'), logsDir = path.join(__dirname, 'logs');
fs.mkdirSync(memDir, { recursive: true }); fs.mkdirSync(logsDir, { recursive: true });
const mainLogFile = path.join(logsDir, `${worldName}.log`);
let lastLog = Date.now();
const makeLogger = (prefix = null, extraFile = null) => (...a) => {
  lastLog = Date.now();
  const ts = new Date().toISOString().slice(0, 19), msg = a.join(' ');
  const line = prefix ? `${ts} [${prefix}] ${msg}` : `${ts} ${msg}`;
  console.log(line);
  appendLog(mainLogFile, line);
  if (extraFile) appendLog(extraFile, `${ts} ${msg}`);
};

const rootLog = makeLogger(null);
process.on('uncaughtException', (e) => { rootLog('UNCAUGHT', e.stack); if (!/ECONN|EPIPE|PartialRead|chunk|timed out/i.test(e.message)) process.exit(1); });
process.on('unhandledRejection', (e) => rootLog('unhandled', e?.stack || e));

if (worldName !== 'minecraft') {
  setInterval(() => { if (Date.now() - lastLog > 360000) { rootLog('watchdog: no log line for 6 minutes; exiting so the supervisor restarts the bot'); process.exit(3); } }, 30000).unref();
  const world = require(`./worlds/${worldName}`)({ dir: memDir, goal, log: rootLog });
  const agent = new Agent({ brain: new Brain(rootLog), world, dir: memDir, log: rootLog });
  if (goal) agent.state.goal = goal;
  agent.run();
} else {
  const cfg = (() => { try { return JSON.parse(fs.readFileSync(path.join(memDir, 'swarm-config.json'), 'utf8')); } catch (_) { return {}; } })();
  const count = Math.max(1, Math.min(20, Number(countOpt ?? cfg.count) || 1));
  const baseName = process.env.BOT_NAME || 'QwenVoyager';
  const child = process.env.BOT_CHILD === '1';
  const namesRaw = (child && process.env.BOT_NAMES) ? process.env.BOT_NAMES : (namesOpt ?? process.env.BOT_NAMES ?? (Array.isArray(cfg.names) ? cfg.names.join(',') : cfg.names));
  const rawNames = namesRaw ? String(namesRaw).split(',').map((s) => s.trim()).filter(Boolean) : [];
  const allNames = rawNames.length ? rawNames : Array.from({ length: count }, (_, i) => (i === 0 ? baseName : `${baseName}${i + 1}`));
  const split = process.env.SWARM_SPLIT === '1' && process.env.SWARM_INPROC !== '1';
  const inproc = !split || allNames.length <= 1 || child;
  // SWARM_SPLIT=1: one child process per bot. Default stays one process: four processes need more RAM than this PC often has free.
  if (!inproc) {
    const { spawn } = require('child_process');
    const kids = new Map();
    const startOne = (botName, idx) => {
      const env = { ...process.env, BOT_CHILD: '1', SWARM_IPC: '1', BOT_NAME: botName, BOT_INDEX: String(idx), BOT_COUNT: String(allNames.length), BOT_NAMES: allNames.join(',') };
      const p = spawn(process.execPath, ['run.js', 'minecraft', '--names', botName, ...rest.slice(1)], { cwd: __dirname, env, stdio: 'inherit', windowsHide: true });
      kids.set(botName, p);
      rootLog(`[swarm] started ${botName} (pid ${p.pid})`);
      p.on('exit', (c) => { kids.delete(botName); rootLog(`[swarm] ${botName} stopped (${c}); restarting in 5s`); setTimeout(() => startOne(botName, idx), 5000); });
    };
    allNames.forEach((n, i) => setTimeout(() => startOne(n, i), i * 4500));
    const halt = () => { for (const p of kids.values()) try { p.kill(); } catch (_) {} process.exit(0); };
    process.on('SIGINT', halt); process.on('SIGTERM', halt);
    return;
  }
  const names = child ? [process.env.BOT_NAME || allNames[Number(process.env.BOT_INDEX) || 0] || allNames[0]] : allNames;
  if (child) process.env.SWARM_IPC = '1';
  const swarm = createSwarm({
    rootDir: memDir, names: allNames, roles: cfg.roles || {},
    seedMemFile: path.join(memDir, 'minecraft.json'),
    seedAgentFile: path.join(memDir, 'minecraft-agent.json'),
    log: rootLog,
  });
  const sharedLog = allNames.length > 1 ? makeLogger('swarm') : rootLog;
  const brain = new Brain(sharedLog);
  const makeMinecraft = require('./worlds/minecraft');
  const bots = [];

  names.forEach((botName) => {
    const idx = Math.max(0, allNames.indexOf(botName));
    const role = (cfg.roles && cfg.roles[botName]) || 'runner';
    if (role === 'farmer') (globalThis.__botViewDistances ||= {})[botName] = 7; /* 112-block radius covers farmer/chest scans without 625-chunk view */
    const botDir = idx === 0 ? memDir : path.join(memDir, 'bots', botName);
    fs.mkdirSync(botDir, { recursive: true });
    const perLog = allNames.length > 1 ? path.join(logsDir, `${botName}.log`) : null;
    let botLastLog = Date.now();
    const baseLog = makeLogger(allNames.length > 1 ? botName : null, perLog);
    const botLog = (...a) => { botLastLog = Date.now(); baseLog(...a); };
    const world = makeMinecraft({ dir: botDir, goal, log: botLog, botName, botIndex: idx, botCount: allNames.length, swarm, role });
    const agent = new Agent({ brain, world, dir: botDir, log: botLog, swarm, botName });
    if (goal) agent.state.goal = goal;
    bots.push({ botName, world, getLastLog: () => botLastLog, resetLog: () => { botLastLog = Date.now(); } });
    void (async () => {
      if (!child && idx > 0) await sleep(idx * 4500);
      for (;;) {
        try { await agent.run(); }
        catch (e) { botLog(`agent loop error (${e?.message}); restarting in 5s`); await sleep(5000); }
      }
    })();
  });

  // Watchdog: global stall exits for supervisor restart; per-bot stall triggers reconnect.
  setInterval(() => {
    if (Date.now() - lastLog > 360000) {
      sharedLog('watchdog: no log line for 6 minutes; exiting so the supervisor restarts the swarm');
      process.exit(3);
    }
    if (bots.length >= 1 && allNames.length > 1) {
      for (const b of bots) {
        if (Date.now() - b.getLastLog() > 600000) {
          b.resetLog();
          sharedLog(`watchdog: ${b.botName} silent for 10m; reconnecting`);
          b.world.forceReconnect?.();
        }
      }
    }
  }, 30000).unref();

  // Names the code behind every freeze of the shared event loop (logs/freezes.jsonl).
  try { require('./agent/freeze').watchFreezes({ killMs: 45000, log: require('path').join(__dirname, 'logs/minecraft.log'), onFreeze: (rec, why) => sharedLog(`[freeze] ${child ? names[0] : 'all bots'} stood still for ${(rec.ms / 1000).toFixed(1)}s: ${why}`) }); } catch (e) { sharedLog(`[freeze] catcher not running: ${e.message}`); }
  const eld = monitorEventLoopDelay({ resolution: 10 });
  eld.enable();
  const watchState = new Map(), alertAt = new Map();
  const alertsFile = path.join(memDir, 'swarm-alerts.json');
  let alertsCache = null, alertWrite = Promise.resolve();
  const recordAlert = (bName, kind, detail, info = {}) => {
    const key = `${bName}:${kind}`, now = Date.now();
    if (now - (alertAt.get(key) || 0) < 90000) return;
    alertAt.set(key, now);
    sharedLog(`[watchdog:alert] ${bName} ${kind}: ${detail}`);
    if (!alertsCache) {
      try { const prev = fs.existsSync(alertsFile) ? JSON.parse(fs.readFileSync(alertsFile, 'utf8')) : []; alertsCache = Array.isArray(prev) ? prev : []; }
      catch (_) { alertsCache = []; }
    }
    alertsCache = alertsCache.concat([{ at: new Date().toISOString(), bot: bName, kind, detail, hp: info.hp ?? null, food: info.food ?? null, pos: info.pos ?? null, doing: info.doing ?? null }]).slice(-50);
    const body = JSON.stringify(alertsCache);
    alertWrite = alertWrite.then(async () => {
      try { const tmp = alertsFile + '.tmp'; await fs.promises.writeFile(tmp, body); await fs.promises.rename(tmp, alertsFile); } catch (_) {}
    });
  };
  setInterval(() => {
    const p95 = Math.round((eld.percentile(95) || 0) / 1e6), maxMs = Math.round((eld.max || 0) / 1e6);
    eld.reset();
    const conn = [...swarm.bots.values()].filter((b) => b.connected !== false);
    const ct = conn.map((b) => b.clientTps).filter(Number.isFinite);
    const st = conn.map((b) => b.serverTps).filter(Number.isFinite);
    const avg = (xs) => (xs.length ? (xs.reduce((a, c) => a + c, 0) / xs.length).toFixed(1) : '?');
    const min = ct.length ? Math.min(...ct).toFixed(1) : '?';
    const rss = Math.round(process.memoryUsage().rss / 1048576);
    sharedLog(`[perf] N=${conn.length}/${allNames.length} loop p95=${p95}ms max=${maxMs}ms clientTPS=${avg(ct)}(min ${min}) serverTPS=${avg(st)} rss=${rss}MB`);
    const now = Date.now();
    if (p95 >= 80 || (ct.length && Number(min) < 16)) recordAlert('swarm', 'perf_lag', `p95=${p95}ms max=${maxMs}ms minTPS=${min}`);
    for (const [bName, b] of swarm.bots) {
      if (b.connected === false) continue;
      const steps = b.lastSteps || [];
      const spin = steps.filter((s) => now - s.at < 25000 && s.durMs < 2000);
      if (spin.length >= 3) recordAlert(bName, '0s_spin', `${spin.length}x <2s steps (last=${steps.at(-1)?.name})`, b);
      const tTail = steps.slice(-3);
      if (tTail.length >= 3 && tTail.every((s) => s.name === 'tend_estate' && s.durMs < 25000 && /\(\+0 new\)/.test(s.res || ''))) {
        recordAlert(bName, 'idle_loop', `3x short tend_estate (+0 new): ${tTail.map((s) => Math.round(s.durMs / 1000) + 's').join(',')}`, b);
      }
      if (b.pos) {
        const ws = watchState.get(bName);
        const moved = ws ? Math.hypot(b.pos.x - ws.pos.x, b.pos.y - ws.pos.y, b.pos.z - ws.pos.z) : 99;
        const anchorMoved = ws?.anchorPos ? Math.hypot(b.pos.x - ws.anchorPos.x, b.pos.y - ws.anchorPos.y, b.pos.z - ws.anchorPos.z) : 99;
        if (!ws) {
          watchState.set(bName, { pos: b.pos, since: now, anchorPos: b.pos, anchorSince: now, stuckCount: 0 });
        } else {
          if (anchorMoved >= 3.5) { ws.anchorPos = b.pos; ws.anchorSince = now; ws.stuckCount = 0; ws.workResets = 0; }
          if (moved >= 1.5) { ws.pos = b.pos; ws.since = now; }
          // Working in place (4+ distinct blocks dug or placed in the last minute) is progress, not a trap.
          if ((b.workSpots || 0) >= 4 && (ws.workResets || 0) < 15) { /* at most ~5 min of it in one 3.5-block spot */ ws.since = now; ws.anchorSince = now; ws.workResets = (ws.workResets || 0) + 1; }
          const posLimit = /^tend_estate/.test(b.doing || '') ? 150000 : 120000;
          const posStuck = now - ws.since >= posLimit;
          const bubbleStuck = now - (ws.anchorSince || ws.since) >= 240000;
          if ((posStuck || bubbleStuck) && !/^(use_refuge|shelter|smelt)/.test(b.doing || '') && !((global.watchdogQuiet || {})[bName] > now) && !b.combat) { // not mid-fight: under cover at the blaze spawner it called that stuck, and the dig-out broke the cover (life #684) // not while it ends a trapped life or digs out by hand; tend stands to harvest
            ws.stuckCount = (ws.stuckCount || 0) + 1;
            const secs = Math.round((now - (posStuck ? ws.since : (ws.anchorSince || ws.since))) / 1000);
            recordAlert(bName, 'stuck_pos', `${secs}s (#${ws.stuckCount}) at ${b.pos.x},${b.pos.y},${b.pos.z} doing ${b.doing}`, b);
            ws.since = now - 60000;
            ws.anchorSince = now - 120000;
            const entry = bots.find((x) => x.botName === bName);
            entry?.world.onStuck?.(ws.stuckCount, b.pos);
            entry?.world.cancel?.('watchdog: stuck_pos');
          }
        }
      }
    }
  }, allNames.length > 1 ? 20000 : 60000).unref();
}
