// Keeps the model server and the bot running; restarts either one if it stops. One copy at a time.
//   node supervisor.js          start
//   create a file called STOP   stops everything within 5 seconds
// Default: one Node process for every bot. SWARM_SPLIT=1: one child per bot, restarted alone. SWARM_INPROC=1 forces the single process.
const { spawn, spawnSync } = require('child_process'), fs = require('fs'), path = require('path'), net = require('net');
const at = (f) => path.join(__dirname, f), STOP = at('STOP');
fs.mkdirSync(at('logs'), { recursive: true });
const log = (m) => { const l = `${new Date().toISOString().slice(0, 19)} ${m}`; console.log(l); fs.appendFileSync(at('logs/supervisor.log'), l + '\n'); };
const kids = {};
function keep(name, cmd, args, env) {
  const out = fs.openSync(at(`logs/${name}.out`), 'w');
  const p = spawn(cmd, args, { cwd: __dirname, env: env || process.env, stdio: ['ignore', out, out], windowsHide: true });
  kids[name] = p; log(`started ${name} (pid ${p.pid})`);
  p.on('error', (e) => log(`${name}: ${e.message}`));
  p.on('exit', (c) => { fs.closeSync(out); log(`${name} stopped (${c}); restarting in 15s`); delete kids[name]; if (!fs.existsSync(STOP)) setTimeout(() => keep(name, cmd, args, env), 15000); });
}
function swarmNames() {
  try {
    const cfg = JSON.parse(fs.readFileSync(at('memory/swarm-config.json'), 'utf8'));
    if (Array.isArray(cfg.names) && cfg.names.length) return cfg.names.map(String);
    const n = Math.max(1, Number(cfg.count) || 1);
    return Array.from({ length: n }, (_, i) => (i === 0 ? 'QwenVoyager' : `QwenVoyager${i + 1}`));
  } catch (_) { return ['QwenVoyager']; }
}
const lock = net.createServer().on('error', () => { console.log('already running'); process.exit(0); }).listen(47611, '127.0.0.1', () => {
  try { fs.unlinkSync(STOP); } catch (_) {}
  keep('model', 'pwsh', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', at('start-model.ps1')]);
  const inproc = process.env.SWARM_SPLIT !== '1' || process.env.SWARM_INPROC === '1';
  const names = swarmNames();
  if (inproc || names.length <= 1) {
    keep('bot', process.execPath, ['run.js', 'minecraft', ...process.argv.slice(2)], { ...process.env, SWARM_INPROC: '1' });
  } else {
    names.forEach((botName, idx) => {
      const env = { ...process.env, SWARM_SPLIT: '1', BOT_CHILD: '1', SWARM_IPC: '1', BOT_NAME: botName, BOT_INDEX: String(idx), BOT_COUNT: String(names.length), BOT_NAMES: names.join(',') };
      setTimeout(() => keep(`bot-${botName}`, process.execPath, ['run.js', 'minecraft', '--names', botName, ...process.argv.slice(2)], env), idx * 4500);
    });
  }
  // A bot that logs nothing for 25 minutes is hung.
  setInterval(() => {
    try {
      if (inproc || names.length <= 1) {
        if (Date.now() - fs.statSync(at('logs/minecraft.log')).mtimeMs > 1500000) { log('bot silent for 25 minutes: restarting it'); fs.utimesSync(at('logs/minecraft.log'), new Date(), new Date()); kids.bot?.kill(); }
      } else {
        for (const botName of names) {
          const f = at(`logs/${botName}.log`);
          if (fs.existsSync(f) && Date.now() - fs.statSync(f).mtimeMs > 1500000) { log(`${botName} silent for 25 minutes: restarting it`); fs.utimesSync(f, new Date(), new Date()); kids[`bot-${botName}`]?.kill(); }
        }
      }
    } catch (_) {}
  }, 60000);
  setInterval(() => { if (!fs.existsSync(STOP)) return; log('STOP file found: shutting down'); for (const p of Object.values(kids)) spawnSync('taskkill', ['/pid', p.pid, '/t', '/f']); fs.unlinkSync(STOP); process.exit(0); }, 5000);
});
