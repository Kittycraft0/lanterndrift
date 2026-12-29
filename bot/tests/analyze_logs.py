import re,sys,collections,json,datetime as dt
def ts(l):
    try: return dt.datetime.strptime(l[:19],'%Y-%m-%dT%H:%M:%S')
    except: return None
since=dt.datetime.strptime(sys.argv[1],'%Y-%m-%dT%H:%M')
for bot in sys.argv[2:]:
    steps=collections.defaultdict(lambda:[0,0,0,0,0]) # n ok sec failsec zero
    act=collections.Counter(); actstep=collections.Counter()
    deaths=[]; stuck=collections.Counter(); cur=None; first=last=None
    runs=collections.defaultdict(list); idle=collections.Counter()
    for l in open(f'logs/{bot}.log',encoding='utf-8',errors='replace'):
        t=ts(l)
        if not t or t<since: continue
        first=first or t; last=t
        m=re.search(r'>> \[(\w+)\] (\w+)\((.*?)\)( //|$)',l)
        if m:
            a=m.group(3); v=''
            try:
                j=json.loads(a); v=next((str(x) for x in j.values() if isinstance(x,str)),'')
            except: pass
            cur=m.group(2)+(':'+v if v else ''); continue
        m=re.search(r'<< (OK|FAIL) \((\d+)s\)',l)
        if m and cur:
            s=steps[cur]; s[0]+=1; sec=int(m.group(2)); s[2]+=sec
            if m.group(1)=='OK': s[1]+=1
            else: s[3]+=sec
            if sec==0: s[4]+=1
            cur=None; continue
        m=re.search(r'… (\w+) for \d+ min: .*?, (standing|walking|digging|in a reflex|placing|swimming|sleeping|eating|[a-z ]+?), holding',l)
        if m: act[m.group(2)]+=1; actstep[(m.group(1),m.group(2))]+=1; continue
        if 'DIED' in l:
            m=re.search(r'near: ([^,]*(?:,[^,]*)*?), while doing (\w+)',l); deaths.append((t.strftime('%H:%M'), m.group(2) if m else '?', (m.group(1) if m else '')[:40], 'nether' if 'the_nether' in l else ''))
            continue
        for k in ['walk stuck','walk went nowhere','no path','cannot close distance','took too long','goal was changed']:
            if k in l: stuck[k]+=1
        m=re.search(r'\[run\] (\d+):(\d+) (.+?) \(life',l)
        if m: runs[m.group(3)].append(int(m.group(1))*60+int(m.group(2)))
        m=re.search(r'\[farmer\] idle: .*tried=(\S+)',l)
        if m: idle[m.group(1)[:80]]+=1
    hrs=(last-first).total_seconds()/3600 if first else 0
    print(f'\n===== {bot}: {first} -> {last} ({hrs:.1f} h), deaths {len(deaths)} ({len(deaths)/max(hrs,.1):.1f}/h)')
    tot=sum(s[2] for s in steps.values())
    print(f"{'step':32}{'n':>6}{'ok%':>5}{'min':>6}{'failmin':>8}{'zero-s':>7}")
    for k,s in sorted(steps.items(),key=lambda kv:-kv[1][2])[:14]:
        print(f'{k[:32]:32}{s[0]:>6}{100*s[1]//s[0]:>5}{s[2]//60:>6}{s[3]//60:>8}{s[4]:>7}')
    n=sum(act.values()); print('activity (1-min heartbeats):', ', '.join(f'{k} {100*v//n}%' for k,v in act.most_common(6)), f'(n={n})')
    print('top step/activity:', ', '.join(f'{a}/{b} {v}' for (a,b),v in actstep.most_common(6)))
    print('stuck:', dict(stuck))
    dc=collections.Counter(d[1] for d in deaths); print('deaths by step:', dict(dc.most_common(6)))
    mc=collections.Counter(); [mc.update(set(x for x in d[2].split(',') if x)) for d in deaths]; print('deaths near:', dict(mc.most_common(8)), 'nether:', sum(1 for d in deaths if d[3]))
    for k in ['wood','iron pickaxe','diamonds','Nether']:
        v=sorted(runs.get(k,[]))
        if v: print(f'  {k}: n={len(v)} best {v[0]//60}:{v[0]%60:02} median {v[len(v)//2]//60}:{v[len(v)//2]%60:02}')
    if idle: print('farmer idle:', idle.most_common(4))
