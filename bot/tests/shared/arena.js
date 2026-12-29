// One test server for every test at once (127.0.0.1:25672): it stays up, and each test stream has worlds of its own.
//   node tests/shared/arena.js start | stop | status | cmd <command>
// In a test:
//   const A = await require('./shared/arena').open('elytra');      // stream name = first part of its world names
//   const { body, bot } = await A.join('ElytraBot', { world: 'end', at: [0, 70, 0], mem: {}, log: console.log });
//   await A.cmd('give ElytraBot elytra');                          // runs in the stream's world, returns the answer
//   await A.close();                                               // the bots leave, the server stays up
const fs = require('fs'), path = require('path'), net = require('net'), { spawn } = require('child_process');
const DIR = process.env.TEST_SERVER || require('path').join(__dirname, '../../testserver');
const PORT = 25672, RCON = 25673, JAR = 'paper-26.3-253.jar', JAVA = process.env.ARENA_JAVA || 'C:/Program Files/Java/jdk-26.0.2/bin/java.exe';
/* The bot code reads the address once, when it is loaded: set here, at the top, it holds for tests that load the bot before join().
   Without it a test bot went to the live server. */
if (require.main !== module) {
  const early = Object.keys(require.cache).some((k) => /worlds[\\/]minecraft[\\/]body\.js$/.test(k)) && process.env.MC_PORT !== String(PORT);
  if (early) throw new Error('load tests/shared/arena.js before any bot code: body.js already holds the live server address');
  Object.assign(process.env, { MC_HOST: '127.0.0.1', MC_PORT: String(PORT) });
}
/* Tests never take the live bots' time: this process, its children and the test server run below normal. */
try { const os = require('os'); os.setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (_) {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const prop = (k) => (new RegExp(`^${k.replace('.', '\\.')}=(.*)$`, 'm').exec(fs.readFileSync(path.join(DIR, 'server.properties'), 'utf8')) || [])[1]?.trim();

/* Each caller has a connection of its own, so answers never mix between tests. */
class Rcon {
  constructor() { this.id = 10; this.wait = new Map(); this.buf = Buffer.alloc(0); }
  open() {
    return new Promise((ok, no) => {
      const s = this.s = net.connect({ host: '127.0.0.1', port: RCON });
      const drop = (e) => { for (const w of this.wait.values()) w.no(e); this.wait.clear(); no(e); };
      s.on('error', drop); s.on('close', () => drop(new Error('the test server closed the control line')));
      s.on('data', (d) => {
        this.buf = Buffer.concat([this.buf, d]);
        while (this.buf.length >= 4 && this.buf.length >= 4 + this.buf.readInt32LE(0)) {
          const n = this.buf.readInt32LE(0), id = this.buf.readInt32LE(4), text = this.buf.toString('utf8', 12, 4 + n - 2);
          this.buf = this.buf.subarray(4 + n);
          if (id === -1) { drop(new Error('wrong control password')); s.destroy(); return; }
          const w = this.wait.get(id); if (w) { this.wait.delete(id); w.ok(text); }
        }
      });
      s.on('connect', () => this.send(3, prop('rcon.password')).then(() => ok(this), no));
    });
  }
  send(type, text) {
    const id = ++this.id, b = Buffer.from(text, 'utf8'), p = Buffer.alloc(14 + b.length);
    p.writeInt32LE(10 + b.length, 0); p.writeInt32LE(id, 4); p.writeInt32LE(type, 8); b.copy(p, 12);
    return new Promise((ok, no) => {
      const t = setTimeout(() => { this.wait.delete(id); no(new Error(`no answer in 60 s: ${type === 3 ? 'login' : text}`)); }, 60000);
      const end = (f) => (x) => { clearTimeout(t); f(x); };
      this.wait.set(id, { ok: end(ok), no: end(no) }); this.s.write(p);
    });
  }
  /* The server reads one command per packet: the next one goes out when the last is answered. */
  cmd(c) { const p = (this.last || Promise.resolve()).catch(() => {}).then(() => this.send(2, c)).then((s) => s.replace(/§./g, '').trim()); this.last = p; return p; }
  close() { this.s?.destroy(); }
}

const up = async () => { try { const r = await new Rcon().open(); r.close(); return true; } catch (_) { return false; } };
async function start() {
  if (await up()) return 'already up';
  const lock = path.join(DIR, 'starting'); let mine = false; /* two tests at the same moment: one starts it, both wait */
  try { fs.mkdirSync(lock); mine = true; } catch (_) { if (Date.now() - fs.statSync(lock).mtimeMs > 300000) { fs.utimesSync(lock, new Date(), new Date()); mine = true; } }
  try {
    if (mine) {
      const o = fs.openSync(path.join(DIR, 'console.log'), 'w');
      spawn(JAVA, ['-Xms512M', '-Xmx2G', '-XX:+UseSerialGC', '-jar', JAR, 'nogui'], { cwd: DIR, detached: true, stdio: ['ignore', o, o], windowsHide: true }).unref();
    }
    for (let i = 0; i < 240; i++) { if (await up()) return mine ? 'started' : 'started by another test'; await sleep(1000); }
    throw new Error(`the test server did not come up in 4 min, see ${DIR}/console.log`);
  } finally { if (mine) { try { fs.rmdirSync(lock); } catch (_) {} } }
}

/* stream: prefix of the worlds in the server's datapack (elytra, guard, lab), or 'main' for the normal overworld, Nether and End. */
async function open(stream) {
  await start(); const r = await new Rcon().open(), bots = [];
  const world = (w) => (stream === 'main' ? `minecraft:${{ land: 'overworld', nether: 'the_nether', end: 'the_end' }[w] || w}` : `arena:${stream}_${w}`);
  const A = {
    stream, world, raw: (c) => r.cmd(c), now: null,
    cmd: (c, w = A.now) => r.cmd(w ? `execute in ${world(w)} run ${c}` : c),
    /* Clear only this stream's world: a selector without a distance reaches every world of the server. */
    clear: (w = A.now) => A.cmd('kill @e[type=!player,distance=0..]', w),
    async join(name, { world: w, at, mem = {}, log = () => {}, mode = 'survival' } = {}) {
      process.env.PLACED_FILE ||= path.join(DIR, `placed_${name}.json`);
      const tf = path.join(DIR, `telemetry_${name}.json`); fs.writeFileSync(tf, '{}'); require('../../agent/telemetry').configure({ file: tf }); /* never the live bots' file */
      const { connect } = require('../../worlds/minecraft/body'), body = await connect(name, log, { places: {}, lives: 1, danger: [], graveSeeded: true, ...mem });
      const at0 = body.bot._client?.socket; if (at0?.remotePort !== PORT || !/127\.0\.0\.1$/.test(at0?.remoteAddress || '')) { body.bot.quit(); throw new Error(`${name} is on ${at0?.remoteAddress}:${at0?.remotePort}, not on the test server: left at once`); }
      A.now = w || A.now; bots.push(body);
      const [x, y, z] = at || [0, 100, 0]; await A.cmd(`forceload add ${Math.floor(x) - 16} ${Math.floor(z) - 16} ${Math.floor(x) + 16} ${Math.floor(z) + 16}`);
      await r.cmd(`gamemode creative ${name}`); await A.cmd(`tp ${name} ${x} ${y} ${z}`); await sleep(2500); await r.cmd(`gamemode ${mode} ${name}`);
      return { body, bot: body.bot };
    },
    async close() { for (const b of bots) { try { b.bot.quit(); } catch (_) {} } await sleep(500); r.close(); },
  };
  return A;
}
module.exports = { open, start, up, Rcon, PORT, DIR };

if (require.main === module) (async () => {
  const [what, ...rest] = process.argv.slice(2);
  if (what === 'start') console.log(await start(), `127.0.0.1:${PORT}`);
  else if (what === 'status') console.log(await up() ? 'up' : 'down');
  else { const r = await new Rcon().open(); console.log(await r.cmd(what === 'stop' ? 'stop' : rest.join(' '))); r.close(); }
  process.exit(0);
})().catch((e) => { console.log('failed:', e.message); process.exit(1); });
