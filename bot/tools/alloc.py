# Wall-clock time allocation per bot: every second between log lines goes to the state in force.
# usage: python -W ignore tools/alloc.py logs <startISO+00:00> [endISO+00:00]   (give +00:00: log stamps are UTC)
import re, sys, os, collections, datetime as dt
d, start = sys.argv[1], sys.argv[2]
t0 = dt.datetime.fromisoformat(start).timestamp(); t1 = dt.datetime.fromisoformat(sys.argv[3]).timestamp() if len(sys.argv) > 3 else 9e18
ts = lambda l: dt.datetime.fromisoformat(l[:19] + '+00:00').timestamp()
fmt = lambda s: f"{int(s // 3600)}h{int(s % 3600 // 60):02d}"
def sub(l):
    # sub-activity inside a step, from the narration line
    for k, pat in [('fight/flee', r'reflex:|fight:|creeper:|bunker:'), ('air/swim', r'air:|swimming|reached land|waterfall'),
                   ('walk-stuck', r'walk stuck|walk went nowhere|force unstick|climb:|walk refused|No path'),
                   ('wood', r'logs?:|gatherLocalWood|holding \d+ wood|wood_bootstrap|sapling'), ('wall/fort', r'skimmed|wall|fort|torch|light'),
                   ('salvage', r'salvage'), ('crops', r'harvest|plant|till|wheat|bread|seed|farmland'), ('refuge', r'refuge')]:
        if re.search(pat, l): return k
    return None
for f in sorted(os.listdir(d)):
    m = re.fullmatch(r'(QwenVoyager\d?)\.log', f)
    if not m: continue
    name = m.group(1)
    alloc, inner, trap = collections.Counter(), collections.Counter(), {}
    state, substate, prev, deaths, ok, fail = 'between', None, None, 0, collections.Counter(), collections.Counter()
    farm = []
    for l in open(os.path.join(d, f), encoding='utf-8', errors='replace'):
        try: t = ts(l)
        except ValueError: continue
        if t < t0: continue
        if t > t1: break
        if prev is not None:
            gap = t - prev
            if gap > 600: alloc['silent >10 min'] += gap
            else:
                alloc[state] += gap
                if state.startswith('step:') and substate: inner[(state, substate)] += gap
        prev = t
        if (x := re.search(r' >> \[(\w+)\] (\w+)\(', l)): state, substate = f'step:{x.group(2)}', None
        elif (x := re.search(r' << (OK|FAIL) ', l)):
            (ok if x.group(1) == 'OK' else fail)[state] += 1; state = 'between'
        elif re.search(r'DIED life', l): deaths += 1; state = 'dead/respawn'
        elif re.search(r'respawned at| joined as ', l): state = 'between'
        elif re.search(r'\[watchdog\]|unstick|· charge: trapped|· surface: (digging a staircase|entombed|drowning|could not get into)', l) and not state.startswith('step:'):
            state = 'unstick'
        elif state.startswith('step:'):
            s = sub(l); substate = s or substate
        if (x := re.search(r'unstick: trapped at \(([-\d, ]+)\) \((\d+) tries', l)):
            p = x.group(1); a = trap.setdefault(p, [t, t, 0]); a[1] = t; a[2] = int(x.group(2))
        if (x := re.search(r'\[farmer\] Farm (\d+)/240.*?\| (\d+)/hr h (\d+)/hr b', l)): farm.append((t, int(x.group(1)), int(x.group(2)), int(x.group(3))))
    tot = sum(alloc.values())
    print(f"\n== {name}: {fmt(tot)} wall, {deaths} deaths ({deaths / max(tot / 3600, .01):.1f}/h)")
    for k, v in alloc.most_common(9):
        o, fl = ok[k], fail[k]
        print(f"   {100 * v / tot:5.1f}% {fmt(v):>6} {k}" + (f"  ok {o}/{o + fl}" if o + fl else ''))
    for (st, s), v in sorted(inner.items(), key=lambda kv: -kv[1])[:6]:
        print(f"          {100 * v / tot:5.1f}% {fmt(v):>6}  inside {st[5:]}: {s}")
    big = sorted(trap.items(), key=lambda kv: -(kv[1][1] - kv[1][0]))[:3]
    for p, (a, b, n) in big:
        if b - a > 300: print(f"   trapped at ({p}) {fmt(b - a)} span, {n} tries  [{dt.datetime.utcfromtimestamp(a):%H:%M}-{dt.datetime.utcfromtimestamp(b):%H:%M}]")
    if farm:
        print(f"   farm plots {farm[0][1]} -> {farm[-1][1]}; mean reported harvest {sum(x[2] for x in farm) / len(farm):.0f}/h, bread {sum(x[3] for x in farm) / len(farm):.1f}/h")
