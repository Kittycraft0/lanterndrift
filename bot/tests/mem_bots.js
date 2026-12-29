// Measure RSS of 1 bot, 4 bots in one process, and 4 bot processes on the local test server.
// node tests/mem_bots.js
const fs = require('fs'), path = require('path'), { spawn, spawnSync } = require('child_process');
const A = path.join(__dirname, '../arena');
const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const JAVA = process.env.ARENA_JAVA || 'C:/Program Files/Java/jdk-26.0.2/bin/java.exe';

function rssOf(pid) {
  try {
    const r = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8' });
    const m = /","([\d\s,\.]+) K"/i.exec(String(r.stdout).replace(/\u00a0/g, ' '));
    if (!m) return 0;
    return Math.round(Number(m[1].replace(/[^\d]/g, '')) / 1024);
  } catch (_) { return 0; }
}
function rssTree(pid) {
  const r = spawnSync('powershell', ['-NoProfile', '-Command', `
    $ids = @(${pid});
    Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid}" | ForEach-Object { $ids += $_.ProcessId };
    $sum = 0; foreach ($i in $ids) { try { $sum += (Get-Process -Id $i).WorkingSet64 } catch {} };
    [math]::Round($sum/1MB,1)
  `], { encoding: 'utf8' });
  return Number(String(r.stdout).trim());
}
function freeMB() {
  const r = spawnSync('powershell', ['-NoProfile', '-Command', '[math]::Round((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory/1024,0)'], { encoding: 'utf8' });
  return Number(String(r.stdout).trim());
}

async function waitDone(srv, out) {
  for (let i = 0; i < 180 && !/Done \(/.test(out.s); i++) await sleep(1000);
  if (!/Done \(/.test(out.s)) throw new Error('test server did not start');
}

async function runBots({ label, procs, names, ms }) {
  const kids = [];
  if (procs === 1) {
    const env = { ...process.env, MC_HOST: '127.0.0.1', MC_PORT: '25671', SWARM_INPROC: '1', BOT_COUNT: String(names.length), BOT_NAMES: names.join(','), SWARM_IPC: '' };
    kids.push(spawn(process.execPath, ['run.js', 'minecraft', '--names', names.join(',')], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] }));
  } else {
    names.forEach((botName, idx) => {
      const env = { ...process.env, MC_HOST: '127.0.0.1', MC_PORT: '25671', SWARM_SPLIT: '1', BOT_CHILD: '1', SWARM_IPC: '1', BOT_NAME: botName, BOT_INDEX: String(idx), BOT_COUNT: String(names.length), BOT_NAMES: names.join(',') };
      kids.push(spawn(process.execPath, ['run.js', 'minecraft', '--names', botName], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] }));
    });
  }
  let log = '';
  for (const k of kids) { k.stdout.on('data', (d) => { log = (log + d).slice(-8000); }); k.stderr.on('data', (d) => { log = (log + d).slice(-8000); }); }
  await sleep(ms);
  const rss = kids.map((k) => rssOf(k.pid));
  const joined = (log.match(/joined as/g) || []).length;
  const sum = rss.reduce((a, b) => a + (b || 0), 0);
  for (const k of kids) {
    try { spawnSync('taskkill', ['/pid', String(k.pid), '/t', '/f']); } catch (_) {}
  }
  await sleep(2500);
  return { label, procs: kids.length, names: names.length, rssEach: rss, rssSumMB: sum, joined, logTail: log.slice(-400) };
}

(async () => {
  if (!fs.existsSync(path.join(A, 'paper-26.3-253.jar'))) throw new Error('arena not copied');
  fs.mkdirSync(path.join(ROOT, 'memory'), { recursive: true });
  fs.mkdirSync(path.join(ROOT, 'logs'), { recursive: true });
  const out = { s: '' };
  const srv = spawn(JAVA, ['-Xms600M', '-Xmx1600M', '-XX:+UseSerialGC', '-jar', 'paper-26.3-253.jar', '--config', 'walk.properties', 'nogui'], { cwd: A });
  srv.stdout.on('data', (d) => { out.s = (out.s + d).slice(-20000); });
  srv.stderr.on('data', (d) => { out.s = (out.s + d).slice(-20000); });
  try {
    await waitDone(srv, out);
    srv.stdin.write('difficulty peaceful\n');
    const javaRss = rssOf(srv.pid);
    const free0 = freeMB();
    console.log(JSON.stringify({ phase: 'server', javaRssMB: javaRss, freeMB: free0 }));
    const one = await runBots({ label: 'one-bot', procs: 1, names: ['MemBot1'], ms: 65000 });
    console.log(JSON.stringify({ phase: 'one', ...one, freeMB: freeMB() }));
    const fourIn = await runBots({ label: 'four-inproc', procs: 1, names: ['MemBot1', 'MemBot2', 'MemBot3', 'MemBot4'], ms: 50000 });
    console.log(JSON.stringify({ phase: 'four-inproc', ...fourIn, freeMB: freeMB() }));
    const fourP = await runBots({ label: 'four-procs', procs: 4, names: ['MemBot1', 'MemBot2', 'MemBot3', 'MemBot4'], ms: 65000 });
    console.log(JSON.stringify({ phase: 'four-procs', ...fourP, freeMB: freeMB() }));
    const report = { javaRssMB: javaRss, freeStartMB: free0, one, fourIn, fourP, shareNowMB: fourIn.rssSumMB / 4, oneVsShare: one.rssSumMB - fourIn.rssSumMB / 4, fourProcVsInproc: fourP.rssSumMB - fourIn.rssSumMB };
    fs.writeFileSync(path.join(ROOT, 'logs/mem_bots.json'), JSON.stringify(report, null, 2));
    console.log('MEM REPORT', JSON.stringify(report));
  } finally {
    try { srv.stdin.write('stop\n'); } catch (_) {}
    await sleep(8000);
    try { srv.kill(); } catch (_) {}
  }
})().catch((e) => { console.error(e); process.exit(1); });
