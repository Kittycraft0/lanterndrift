// Draws every decision in the bots' code as one zoomable map: node tools/decision_map.js -> logs/decision_map.html
// Read from the source itself (Node's own acorn), so it is as complete as the code: each if, loop, planned step, call and
// give-up is a node; every routine is a burst of its own; calls are the wires between them.
const fs = require('fs'), path = require('path');
let acorn; try { acorn = require('internal/deps/acorn/acorn/dist/acorn'); } catch (_) {
  if (process.execArgv.includes('--expose-internals')) throw _;
  process.exit(require('child_process').spawnSync(process.execPath, ['--expose-internals', __filename, ...process.argv.slice(2)], { stdio: 'inherit' }).status ?? 1);
}
const ROOT = path.join(__dirname, '..'), OUT = path.join(ROOT, 'logs', 'decision_map.html');
const FILES = [
  ['agent/core.js', 'Brain loop'], ['worlds/minecraft/index.js', 'The plan'], ['worlds/minecraft/body.js', 'Body and reflexes'], ['worlds/minecraft/skills.js', 'Skills'],
  ['worlds/minecraft/pearls.js', 'Pearl hunt'], ['worlds/minecraft/speedrun.js', 'Speedrun'], ['worlds/minecraft/farmer.js', 'Farming'], ['worlds/minecraft/estate.js', 'Estate'],
  ['agent/brain.js', 'Language model'], ['agent/swarm.js', 'Team'], ['worlds/minecraft/hub.js', 'Hub'], ['worlds/minecraft/traps.js', 'Trap spots'], ['worlds/minecraft/aim.js', 'Aim'],
  ['worlds/minecraft/survey.js', 'Survey'], ['worlds/minecraft/ledger.js', 'Ledger'], ['agent/telemetry.js', 'Telemetry'], ['agent/records.js', 'Records'], ['run.js', 'Supervisor'],
].filter(([f]) => fs.existsSync(path.join(ROOT, f)));
const KINDS = ['fn', 'if', 'else', 'loop', 'step', 'call', 'do', 'return', 'stop', 'case', 'catch', 'tool', 'timer'];
const OWNER = { sk: 'worlds/minecraft/skills.js', skills: 'worlds/minecraft/skills.js', body: 'worlds/minecraft/body.js', b: 'worlds/minecraft/body.js', me: 'worlds/minecraft/body.js', farmer: 'worlds/minecraft/farmer.js', estate: 'worlds/minecraft/estate.js', hub: 'worlds/minecraft/hub.js', swarm: 'agent/swarm.js', brain: 'agent/brain.js', world: 'worlds/minecraft/index.js' };
const DULL = new Set(['check', 'gate', 'log', 'save', 'trace', 'record', 'sleep', 'count', 'has', 'wait', 'solid', 'at', 'step', 'tryDo', 'withTimeout']); // on every other line: no decision, only noise
const nodes = [], tops = [];
const isFn = (x) => x && /Function/.test(x.type);
const squash = (s) => s.replace(/\/\/[^\n]*\n/g, '\n').replace(/\s+/g, ' ').trim();
const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

for (const [file] of FILES) {
  const src = fs.readFileSync(path.join(ROOT, file), 'utf8'), comments = new Map(); // last line of a comment block -> its text
  const ast = acorn.parse(src, { ecmaVersion: 'latest', locations: true, allowHashBang: true, onComment: (block, text, a, b, la, lb) => {
    const own = !src.slice(src.lastIndexOf('\n', a) + 1, a).trim(), prev = own && comments.get(la.line - 1); // trailing ones belong to their own line
    if (prev) comments.delete(la.line - 1); comments.set(own ? lb.line : `t${la.line}`, (prev ? prev + ' ' : '') + text.trim());
  } });
  const text = (n, max = 700) => cut(squash(src.slice(n.start, n.end)), max);
  const make = (k, t, n, c = [], more = {}) => { const l = n.loc.start.line, why = comments.get(l - 1) || comments.get(`t${l}`); return { k, t, l, c, file, ...(why && k !== 'else' ? { why: cut(why, 700) } : {}), ...more }; };
  const calleeOf = (c) => { const e = c.callee; if (e.type === 'Identifier') return { name: e.name }; if (e.type === 'MemberExpression' && !e.computed) { let o = e.object; if (o.type === 'ChainExpression') o = o.expression; return { obj: o.type === 'ThisExpression' ? 'this' : o.type === 'Identifier' ? o.name : o.type === 'MemberExpression' ? o.property.name : '', name: e.property.name }; } return {}; };
  const strip = (x) => { while (x && (x.type === 'AwaitExpression' || x.type === 'ChainExpression' || x.type === 'UnaryExpression')) x = x.argument || x.expression; return x; };
  // An expression: only what decides or calls something.
  // `asks`: a statement of its own, where `a && b()` is a decision. Inside a test or a value it is part of one question.
  function expr(x, asks = false) {
    if (!x || typeof x !== 'object') return [];
    if (Array.isArray(x)) return x.flatMap((q) => expr(q));
    if (isFn(x)) return bodyOf(x);
    if (x.type === 'ConditionalExpression') { const a = expr(x.consequent, asks), b = expr(x.alternate, asks), q = expr(x.test); return a.length || b.length ? [...q, make('if', text(x.test), x, [...(a.length ? a : [make('do', text(x.consequent), x.consequent)]), make('else', 'otherwise', x.alternate, b.length ? b : [make('do', text(x.alternate), x.alternate)])])] : q; }
    if (x.type === 'LogicalExpression') { const a = expr(x.left), b = expr(x.right, asks); return asks && b.length && x.operator === '&&' ? [...a, make('if', text(x.left), x, b)] : [...a, ...b]; }
    if (x.type === 'CallExpression') {
      const { obj, name } = calleeOf(x), args = x.arguments;
      if (name === 'step' && args[0]) return [make('step', text(args[0]).replace(/^['"`]|['"`]$/g, '') + (args[1] && text(args[1]) !== '{}' ? ' ' + text(args[1], 80) : ''), x, [], { step: args[0].type === 'Literal' ? args[0].value : null, say: args[2] ? text(args[2], 400).replace(/^['"`]|['"`]$/g, '') : '', re: args[2] ? quasis(args[2]) : null })];
      if (name === 'tool' && args[0]?.type === 'Literal') return [make('tool', args[0].value, x, args.slice(3).flatMap((q) => expr(q)), { step: args[0].value, say: args[1]?.value || '' })];
      if (/^set(Interval|Timeout)$/.test(name || '') && isFn(args[0])) { const c = bodyOf(args[0]); return c.length ? [make('timer', `${name === 'setInterval' ? 'every' : 'after'} ${args[1] ? text(args[1], 60) : '0'} ms`, x, c)] : []; }
      const inner = [...expr(x.callee), ...args.flatMap((q) => expr(q))];
      return name && !DULL.has(name) ? [...inner, make('call', cut(text(x), 160), x, [], { to: { obj, name } })] : inner;
    }
    const out = []; for (const k in x) if (k !== 'loc' && x[k] && typeof x[k] === 'object') out.push(...expr(x[k])); return out;
  }
  // Fixed parts of a reason, to find the planned step a log line came from.
  const quasis = (x) => (x.type === 'Literal' ? [String(x.value)] : x.type === 'TemplateLiteral' ? x.quasis.map((q) => q.value.cooked).filter((q) => q.trim().length > 2) : null);
  const bodyOf = (f) => (f.body.type === 'BlockStatement' ? f.body.body.flatMap((s) => stmt(s)) : expr(f.body, true));
  // A branch always shows what it does, if only as a line of code.
  const branch = (s) => { const c = stmt(s); if (c.length) return c; const l = s.type === 'BlockStatement' ? s.body : [s]; return l.length ? [make('do', cut(l.map((q) => text(q, 200)).join(' '), 300), l[0])] : []; };
  const named = (name, f, at) => { const c = bodyOf(f); return c.some((n) => n.k !== 'call') || c.length > 2 ? [make('fn', name, at, c, { name })] : []; };
  function decl(name, init, at) { // const f = () => …, or f = T.track('x', async () => …)
    if (isFn(init)) return named(name, init, at);
    if (init?.type === 'CallExpression') { const f = init.arguments.find(isFn); if (f && /track$/.test(calleeOf(init).name || '')) { const r = named(name, f, at); if (r[0] && init.arguments[0]?.type === 'Literal') r[0].track = init.arguments[0].value; return r; } }
    return null;
  }
  function stmt(s) {
    if (!s) return [];
    switch (s.type) {
      case 'BlockStatement': return s.body.flatMap(stmt);
      case 'FunctionDeclaration': return named(s.id.name, s, s);
      case 'ClassDeclaration': return s.body.body.filter((m) => m.type === 'MethodDefinition').flatMap((m) => named(m.key.name || 'method', m.value, m));
      case 'IfStatement': { const c = branch(s.consequent), chain = s.alternate?.type === 'IfStatement' ? stmt(s.alternate) : null; // else-if: the next question beside this one
        if (chain) { const q = chain.find((n) => n.k === 'if'); if (q && !/^otherwise, /.test(q.t)) q.t = 'otherwise, ' + q.t; return [...expr(s.test), make('if', text(s.test), s, c), ...chain]; }
        if (s.alternate) c.push(make('else', 'otherwise', s.alternate, branch(s.alternate))); return [...expr(s.test), make('if', text(s.test), s, c)]; }
      case 'ForStatement': case 'WhileStatement': case 'DoWhileStatement': case 'ForOfStatement': case 'ForInStatement': {
        const c = stmt(s.body), h = s.type === 'ForStatement' ? `while ${s.test ? text(s.test) : 'true'}` : /While/.test(s.type) ? `while ${text(s.test)}` : `each ${text(s.left).replace(/^(const|let) /, '')} of ${text(s.right)}`;
        const q = expr(s.type === 'ForStatement' ? [s.init, s.test] : s.test || s.right); return c.length ? [...q, make('loop', h, s, c)] : q; }
      case 'SwitchStatement': return s.cases.map((k) => make('case', `${text(s.discriminant, 60)} is ${k.test ? text(k.test) : 'anything else'}`, k, k.consequent.flatMap(stmt)));
      case 'TryStatement': { const h = s.handler ? stmt(s.handler.body) : []; return [...stmt(s.block), ...(h.length ? [make('catch', 'if that fails', s.handler, h)] : []), ...stmt(s.finalizer)]; }
      case 'ReturnStatement': { const c = expr(s.argument, true); return c.length ? c : [make('return', s.argument ? cut(text(s), 300) : 'return', s)]; }
      case 'ThrowStatement': return [make('stop', (() => { const a = s.argument, m = a.type === 'NewExpression' && a.arguments[0] ? text(a.arguments[0], 300).replace(/^['"`]|['"`]$/g, '') : text(a, 300); return m; })(), s)];
      case 'ContinueStatement': return [make('return', 'next round', s)];
      case 'BreakStatement': return [make('return', 'leave the loop', s)];
      case 'LabeledStatement': return stmt(s.body);
      case 'VariableDeclaration': return s.declarations.flatMap((d) => (d.id.type === 'Identifier' && decl(d.id.name, d.init, d)) || expr(d.init));
      case 'ExpressionStatement': { let x = strip(s.expression);
        if (x.type === 'AssignmentExpression' && x.left) { const nm = x.left.type === 'Identifier' ? x.left.name : x.left.property?.name; const wrap = x.left.type === 'MemberExpression' && nm === 'exports'; if (wrap && isFn(x.right)) return bodyOf(x.right); return (nm && decl(nm, x.right, s)) || expr(x.right); }
        return expr(x, true); }
      default: return [];
    }
  }
  // Module level: routines stand alone, everything else goes under one burst for the file's own set-up.
  const all = ast.body.flatMap(stmt), loose = all.filter((n) => n.k !== 'fn');
  for (const n of all.filter((n) => n.k === 'fn')) tops.push(n);
  if (loose.length) { // the plan's tools and a file's timers
    const tl = loose.filter((n) => n.k === 'tool'), rest = loose.filter((n) => n.k !== 'tool');
    if (tl.length) tops.push({ k: 'fn', t: 'tools: what the plan can ask for', name: 'tools', l: 1, c: tl, file });
    if (rest.length > 1) tops.push({ k: 'fn', t: 'start-up and timers', name: '(start)', l: 1, c: rest, file });
  }
}
// ---- number the nodes, join calls to routines ----
const byFile = new Map();
const add = (n, p, top, d) => { n.i = nodes.length; n.p = p; n.top = top; n.d = d; nodes.push(n); if (n.k === 'fn') { const m = byFile.get(n.file) || byFile.set(n.file, new Map()).get(n.file); if (!m.has(n.name) || d === 0) m.set(n.name, n); } for (const c of n.c) add(c, n.i, top, d + 1); };
tops.forEach((n, i) => add(n, -1, i, 0));
for (const n of nodes) if (n.to) {
  const { obj, name } = n.to, f = !obj || obj === 'this' ? n.file : OWNER[obj]; let hit = f && byFile.get(f)?.get(name);
  if (!hit && f === OWNER.sk) hit = byFile.get('worlds/minecraft/pearls.js')?.get(name) || byFile.get('worlds/minecraft/speedrun.js')?.get(name);
  if (!hit && f === n.file && obj === 'this') hit = byFile.get('worlds/minecraft/body.js')?.get(name);
  n.go = hit && hit.i !== n.i ? hit.i : -1;
}
// A call to something too small to be a routine here says nothing: out, unless it is all its branch does.
const keep = (n) => { n.c = n.c.filter((c) => { keep(c); return c.k !== 'call' || c.go >= 0; }); const seen = new Set(); n.c = n.c.filter((c) => c.k !== 'call' || (!seen.has(c.go) && seen.add(c.go))); if (!n.c.length && n.k === 'if') n.c = [{ k: 'do', t: 'carry on', l: n.l, c: [], file: n.file }]; if (n.k === 'else' && !n.c.length) n.c = [{ k: 'do', t: 'carry on', l: n.l, c: [], file: n.file }]; };
const target = new Map(nodes.map((n) => [n, n.go >= 0 ? nodes[n.go] : null]));
tops.forEach(keep); nodes.length = 0; byFile.clear(); tops.forEach((n, i) => add(n, -1, i, 0));
for (const n of nodes) { const t = target.get(n); n.go = t ? t.i : -1; }

// ---- lay out: every routine a burst, bursts packed into a cloud per file, clouds packed round the plan ----
const ROW = 17, RING = 330;
for (const t of tops) {
  const weigh = (n) => { const own = ROW / Math.max(1, n.d); n.w = Math.max(own, n.c.reduce((a, c) => a + weigh(c), 0)); return n.w; };
  weigh(t); const gap = Math.max(RING, t.w / (Math.PI * 2)), scale = (Math.PI * 2) / Math.max(t.w, gap * 0.0001 + t.w); const far = [];
  const put = (n, a0, a1) => { const a = (a0 + a1) / 2, r = n.d * gap; n.x = Math.cos(a) * r; n.y = Math.sin(a) * r; far.push(r); let s = n.c.reduce((q, c) => q + c.w, 0), at = a0 + Math.max(0, (a1 - a0 - s * scale) / 2); for (const c of n.c) { put(c, at, at + c.w * scale); at += c.w * scale; } };
  put(t, -Math.PI / 2, Math.PI * 1.5); far.sort((a, b) => a - b); t.R = far[Math.floor((far.length - 1) * 0.95)] + 190; // the longest few arms reach into the gaps
  // the same routine as a mind map, left to right
  let row = 0, deep = 0; const tidy = (n) => { deep = Math.max(deep, n.d); if (!n.c.length) n.v = row++; else { n.c.forEach(tidy); n.v = (n.c[0].v + n.c[n.c.length - 1].v) / 2; } n.u = n.d * 400; }; tidy(t); t.W = deep * 400 + 420; t.H = row * 30 + 90;
}
function pack(list, pad, wide = 1) { // biggest in the middle, each next one as near to it as it fits
  const done = [], s = [...list].sort((a, b) => (b.first || 0) - (a.first || 0) || b.R - a.R);
  for (const q of s) { if (!done.length) { q.cx = q.cy = 0; done.push(q); continue; }
    let best = null; for (const o of done) for (let k = 0; k < 40; k++) { const a = k / 40 * Math.PI * 2 + o.R, d = o.R + q.R + pad, x = o.cx + Math.cos(a) * d, y = o.cy + Math.sin(a) * d, h = Math.hypot(x / wide, y); if (best && h >= best.h) continue; if (done.every((p) => (p.cx - x) ** 2 + (p.cy - y) ** 2 >= (p.R + q.R + pad * 0.98) ** 2)) best = { x, y, h }; }
    q.cx = best.x; q.cy = best.y; done.push(q); }
  return Math.max(...s.map((q) => Math.hypot(q.cx, q.cy) + q.R));
}
const mods = FILES.map(([file, title], i) => ({ file, title, i, lines: fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n').length, tops: tops.filter((t) => t.file === file) })).filter((m) => m.tops.length);
for (const m of mods) { m.R = pack(m.tops, 20) + 300; m.first = /minecraft.index/.test(m.file) ? 1 : 0; }
pack(mods, 100, 2.1);
// Mind maps: columns inside each file, files side by side in rows.
for (const m of mods) { const area = m.tops.reduce((a, t) => a + t.W * t.H, 0), tall = Math.max(Math.sqrt(area * 0.8), ...m.tops.map((t) => t.H)); let x = 0, y = 0, w = 0; m.mh = 0; for (const t of [...m.tops].sort((a, b) => b.H - a.H)) { if (y && y + t.H > tall) { x += w + 160; y = 0; w = 0; } t.mx = x; t.my = y; y += t.H + 40; w = Math.max(w, t.W); m.mh = Math.max(m.mh, y); } m.mw = x + w; }
{ const total = Math.sqrt(mods.reduce((a, m) => a + m.mw * m.mh, 0)) * 1.5; let x = 0, y = 0, h = 0; for (const m of [...mods].sort((a, b) => b.mh - a.mh)) { if (x && x + m.mw > total) { x = 0; y += h + 1800; h = 0; } m.mx = x; m.my = y; x += m.mw + 1200; h = Math.max(h, m.mh); } }

// ---- telemetry, and the last decisions of the runner's log ----
let tel = {}; try { tel = JSON.parse(fs.readFileSync(path.join(ROOT, 'memory', 'telemetry.json'), 'utf8')); } catch (_) {}
const sum = {}; for (const [k, r] of Object.entries(tel)) { const b = k.replace(/:.*/, ''), s = sum[b] ||= { calls: 0, ok: 0, ms: 0 }; s.calls += r.calls; s.ok += r.ok; s.ms += r.ms; }
const areaOf = { 'worlds/minecraft/skills.js': 'skill', 'worlds/minecraft/farmer.js': 'farmer', 'worlds/minecraft/body.js': 'body', 'worlds/minecraft/pearls.js': 'skill', 'worlds/minecraft/speedrun.js': 'run' };
const statOf = (n) => { const s = n.track ? sum[n.track] : n.step ? sum[`step.${n.step}`] : n.k === 'fn' && n.d === 0 ? sum[`${areaOf[n.file]}.${n.name}`] : null; return s ? [s.calls, s.ok, Math.round(s.ms / 60000)] : null; };
const RUNNER = process.argv[2] || (fs.existsSync(path.join(ROOT, 'logs/SirDies_A_Lot.log')) ? 'SirDies_A_Lot' : 'QwenVoyager'), trail = [];
try {
  const lines = fs.readFileSync(path.join(ROOT, 'logs', `${RUNNER}.log`), 'utf8').split('\n').filter((l) => />> \[|\d << (OK|FAIL)| DIED /.test(l)).slice(-260), steps = nodes.filter((n) => n.k === 'step' && n.step), tools = nodes.filter((n) => n.k === 'tool');
  for (const l of lines) {
    const at = l.slice(11, 19); let m;
    if ((m = />> \[([^\]]+)\] (\w+)\((.*?)\)(?: \/\/ (.*))?$/.exec(l))) {
      const why = m[4] || '', fit = (n) => (n.re || []).filter((q) => why.includes(q.trim())).reduce((a, q) => a + q.length, 0), best = steps.filter((n) => n.step === m[2]).map((n) => ({ n, s: fit(n) })).sort((a, b) => b.s - a.s)[0], tl = tools.find((n) => n.step === m[2]);
      trail.push({ at, by: m[1], name: m[2], args: cut(m[3], 60), why: cut(why, 160), n: best && (best.s > 3 || !why) ? best.n.i : -1, tool: tl ? tl.i : -1 });
    } else if ((m = /<< (OK|FAIL) \((\d+)s\) (.*)/.exec(l)) && trail.length) Object.assign(trail[trail.length - 1], { ok: m[1] === 'OK' ? 1 : 0, s: +m[2], res: cut(m[3], 150) });
    else if (/ DIED /.test(l) && trail.length) trail[trail.length - 1].died = cut((/DIED (life #\d+ \[[^\]]*\]+)/.exec(l) || [])[1] || 'died', 80);
  }
} catch (e) { console.log('no log to replay:', e.message); }

const strs = [], sidx = new Map(), S = (s) => { if (!s) return -1; if (!sidx.has(s)) { sidx.set(s, strs.length); strs.push(s); } return sidx.get(s); }, modOf = new Map(mods.map((m, i) => [m.file, i]));
const data = {
  made: new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC', runner: RUNNER, kinds: KINDS, strs,
  mods: mods.map((m) => ({ t: m.title, f: m.file, lines: m.lines, x: Math.round(m.cx), y: Math.round(m.cy), r: Math.round(m.R), mx: Math.round(m.mx), my: Math.round(m.my), mw: Math.round(m.mw), mh: Math.round(m.mh) })),
  tops: tops.map((t) => { const m = mods[modOf.get(t.file)]; return [t.i, modOf.get(t.file), Math.round(m.cx + t.cx), Math.round(m.cy + t.cy), Math.round(t.R), Math.round(m.mx + t.mx), Math.round(m.my + t.my)]; }),
  // kind, parent, routine, line, text, reason, comment, call target, burst x y, mind-map x y
  n: nodes.map((n) => [KINDS.indexOf(n.k), n.p, n.top, n.l, S(n.t), S(n.say), S(n.why), n.go, Math.round(n.x), Math.round(n.y), Math.round(n.u), Math.round(n.v * 30 + 45)]),
  stat: Object.fromEntries(nodes.map((n) => [n.i, statOf(n)]).filter(([, s]) => s)), trail: trail.slice(-90),
};
fs.writeFileSync(OUT, fs.readFileSync(path.join(__dirname, 'decision_map.template.html'), 'utf8').replace('/*DATA*/null', () => JSON.stringify(data).replace(/</g, '\\u003c')));
const by = {}; for (const n of nodes) by[n.k] = (by[n.k] || 0) + 1;
console.log(`${nodes.length} nodes in ${tops.length} routines of ${mods.length} files, deepest ${nodes.reduce((a, n) => Math.max(a, n.d), 0)}, ${nodes.filter((n) => n.go >= 0).length} wires; ${JSON.stringify(by)}`);
console.log(`${trail.length} logged decisions, ${trail.filter((t) => t.n >= 0).length} found in the plan; ${(fs.statSync(OUT).size / 1e6).toFixed(1)} MB -> ${OUT}`);
