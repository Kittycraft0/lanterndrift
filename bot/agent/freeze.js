// Freeze catcher. All bots share one event loop: while one of them computes for 10 s, none of them swims, eats or walks
// (two drownings on 25 Dec were 20-30 s freezes with every hit landing in the same second).
// A worker thread watches a heartbeat; when it stops for `ms` it pauses the main thread through the inspector, takes the
// call stack, resumes, and samples again, so each freeze is logged with the code that caused it.
// Output: logs/freezes.jsonl { at, ms, samples: [[stack], ...] } and onFreeze(record) in the main thread.
// Each record also carries meter: free RAM, RSS, major page faults, last GC, event-loop delay. Scattered stacks with a
// jump in faults and a drop in free RAM point at paging; a long GC points at the collector; neither plus one stack is our code.
const { Worker, isMainThread, workerData, parentPort } = require('worker_threads');
const fs = require('fs'), path = require('path'), os = require('os');

if (!isMainThread && workerData?.freezeCatcher) {
  const inspector = require('inspector');
  const beat = new Float64Array(workerData.sab), { file, ms } = workerData;
  const session = new inspector.Session(); session.connectToMainThread();
  const urls = new Map();
  session.on('Debugger.scriptParsed', ({ params }) => urls.set(params.scriptId, params.url));
  let samples = [], frozenSince = 0, on = false, asked = 0;
  session.on('Debugger.paused', ({ params }) => {
    asked = 0;
    const short = (u) => String(u || '').replace(/^file:\/+/, '').replace(/\\/g, '/').replace(/^.*\/(worlds|agent|tools|node_modules)\//, '$1/');
    const st = params.callFrames.slice(0, 40).map((f) => `${f.functionName || '(anon)'} ${short(f.url || urls.get(f.location.scriptId))}:${f.location.lineNumber + 1}`);
    if (frozenSince && samples.length < 25) samples.push(st);
    session.post('Debugger.resume');
  });
  const post = (m, p) => { try { session.post(m, p); } catch (_) {} };
  const meter = () => {
    const ru = process.resourceUsage(), mu = process.memoryUsage();
    return {
      freeMB: Math.round(os.freemem() / 1048576), rssMB: Math.round(mu.rss / 1048576),
      faults: ru.majorPageFault, gcMs: Math.round(beat[5] || 0), gcAt: beat[6] || 0, gcKind: beat[8] || 0,
      eldMax: Math.round(beat[7] || 0), heapMB: Math.round(mu.heapUsed / 1048576),
      heapTotalMB: Math.round(mu.heapTotal / 1048576), externalMB: Math.round(mu.external / 1048576), arrayBuffersMB: Math.round(mu.arrayBuffers / 1048576),
    };
  };
  let lastSample = 0, early = false, tick = Date.now(), seen = 0, meter0 = null; // seen: frozen time this thread watched pass (a sleeping machine does not count)
  const put = (rec) => { try { if (fs.existsSync(file) && fs.statSync(file).size > 5e6) fs.renameSync(file, file + '.old'); fs.appendFileSync(file, JSON.stringify(rec) + '\n'); } catch (_) {} };
  setInterval(() => {
    const now = Date.now(), gap = now - beat[0]; seen = gap >= ms ? seen + Math.min(500, now - tick) : 0; tick = now;
    if (gap >= ms) {
      if (!frozenSince) { frozenSince = beat[0]; samples = []; meter0 = meter(); }
      // A freeze that never ends left no record. Written down at 10 s, and at `killMs` the process is ended for the supervisor
      // to start again: 45 s lost instead of every bot standing still until somebody looks.
      const long = now - frozenSince;
      if (long > 10000 && !early) { early = true; const m1 = meter(); put({ at: new Date(frozenSince).toISOString(), ms: long, unfinished: true, samples, meter: { start: meter0, now: m1, faultDelta: m1.faults - (meter0?.faults || 0), freeDeltaMB: m1.freeMB - (meter0?.freeMB || 0) } }); }
      if (workerData.killMs && seen > workerData.killMs) { put({ at: new Date(frozenSince).toISOString(), ms: long, killed: true, samples: samples.slice(-3), meter: { start: meter0, now: meter() } }); if (workerData.log) try { fs.appendFileSync(workerData.log, `${new Date().toISOString().slice(0, 19)} [swarm] [freeze] still frozen after ${Math.round(long / 1000)}s at ${(samples[samples.length - 1] || ['?']).slice(0, 3).join(' < ')}; ending the process for a restart\n`); } catch (_) {} process.kill(process.pid, 'SIGKILL'); }
      if (!on) { on = true; post('Debugger.enable'); }
      if (now - lastSample > 700 && samples.length < 25 && (!asked || now - asked > 3000)) { lastSample = now; asked = now; post('Debugger.pause'); }
    } else if (frozenSince) {
      const m1 = meter();
      const rec = { at: new Date(frozenSince).toISOString(), ms: Math.round(beat[1] || now - frozenSince), samples, meter: { start: meter0, end: m1, faultDelta: m1.faults - (meter0?.faults || 0), freeDeltaMB: m1.freeMB - (meter0?.freeMB || 0), gcDuring: (m1.gcAt || 0) >= frozenSince } };
      frozenSince = 0; on = false; asked = 0; early = false; meter0 = null; post('Debugger.disable');
      put(rec);
      parentPort.postMessage(rec);
    }
  }, 100);
}

function watchFreezes({ file = path.join(__dirname, '../logs/freezes.jsonl'), ms = 1200, killMs = 0, log = '', onFreeze } = {}) {
  const sab = new SharedArrayBuffer(72), beat = new Float64Array(sab);
  beat[0] = Date.now();
  let lastGc = { ms: 0, at: 0, kind: 0 };
  try {
    const { PerformanceObserver, monitorEventLoopDelay } = require('perf_hooks');
    const obs = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) lastGc = { ms: e.duration, at: Date.now(), kind: e.detail?.kind || e.kind || 0 };
    });
    obs.observe({ entryTypes: ['gc'] });
    const eld = monitorEventLoopDelay({ resolution: 20 }); eld.enable();
    const t = setInterval(() => {
      const n = Date.now(); if (n - beat[0] >= ms) beat[1] = n - beat[0]; beat[0] = n;
      beat[5] = lastGc.ms; beat[6] = lastGc.at; beat[8] = lastGc.kind;
      beat[7] = (eld.max || 0) / 1e6; eld.reset();
    }, 50); t.unref();
    const w = new Worker(__filename, { workerData: { freezeCatcher: true, sab, file, ms, killMs, log } });
    w.on('error', (e) => console.log('[freeze catcher] ' + e.message)); w.unref();
    if (onFreeze) w.on('message', (rec) => { try { onFreeze(rec, blame(rec)); } catch (_) {} });
    w.unref();
    return () => { clearInterval(t); try { obs.disconnect(); eld.disable(); } catch (_) {} return w.terminate(); };
  } catch (_) {
    const t = setInterval(() => { const n = Date.now(); if (n - beat[0] >= ms) beat[1] = n - beat[0]; beat[0] = n; }, 50); t.unref();
    const w = new Worker(__filename, { workerData: { freezeCatcher: true, sab, file, ms, killMs, log } });
    w.on('error', (e) => console.log('[freeze catcher] ' + e.message)); w.unref();
    if (onFreeze) w.on('message', (rec) => { try { onFreeze(rec, blame(rec)); } catch (_) {} });
    w.unref();
    return () => { clearInterval(t); return w.terminate(); };
  }
}
// The deepest frame in our own code, by share of samples; and the frame on top.
function blame(rec) {
  const n = {};
  for (const st of rec.samples) {
    const own = st.filter((f) => /\b(worlds|agent)\//.test(f)).slice(0, 2).map((f) => f.replace('worlds/minecraft/', '')).join(' < ');
    const k = `${st[0].replace(/^.*node_modules\//, (m) => m.split(' ')[0] + ' ')} | ${own || 'no own frame'}`; n[k] = (n[k] || 0) + 1;
  }
  const top = Object.entries(n).sort((a, b) => b[1] - a[1])[0];
  const m = rec.meter;
  const extra = m ? ` faults+${m.faultDelta ?? '?'} free ${m.start?.freeMB ?? '?'}->${(m.end || m.now)?.freeMB ?? '?'}MB gc=${m.gcDuring ? (m.end?.gcMs || m.now?.gcMs || '?') + 'ms' : 'no'}` : '';
  return (top ? `${top[0]} (${top[1]}/${rec.samples.length} samples)` : 'no sample (native code, disk or the machine itself)') + extra;
}
module.exports = { watchFreezes, blame };
