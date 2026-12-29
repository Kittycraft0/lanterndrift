"""Stuck share per half-day from positions alone, comparable across code versions (log wording changed a lot).
A minute is stuck when the bot stays within 4 blocks of one spot for 10+ samples. Usage: python tools/stuck_history.py QwenVoyager QwenVoyager2 ..."""
import re,sys,collections,math
HB=re.compile(r'… \S+ for \d+ min: at \((-?\d+), (-?\d+), (-?\d+)\)')
OWN=re.compile(r'(?:unstick|trapped|surface|escape|hand dig-out|brute move|near hop|force unstick|climb|stepping off|step-off|out of water)[^()]*?(?:at|from) \((-?\d+), (-?\d+), (-?\d+)\)')
def half(t): return t[:10]+('a' if t[11:13]<'12' else 'b')
out=collections.defaultdict(collections.Counter); ys=collections.defaultdict(list)
for bot in sys.argv[1:]:
    samp={}
    for l in open(f'logs/{bot}.log',encoding='utf-8',errors='ignore'):
        t=l[:16]
        if len(t)<16 or t[4]!='-' or t in samp: continue
        m=HB.search(l) or OWN.search(l)
        if m: samp[t]=tuple(map(int,m.groups()))
    ts=sorted(samp); i=0
    while i<len(ts):
        a=samp[ts[i]]; j=i
        while j+1<len(ts) and math.dist(samp[ts[j+1]],a)<=4: j+=1
        n=j-i+1
        for k in range(i,j+1):
            h=half(ts[k]); out[(h,bot)]['m']+=1
            if n>=10: out[(h,bot)]['s']+=1
            ys[(h,bot)].append(samp[ts[k]][1])
        i=j+1
bots=sys.argv[1:]; keys=sorted({k for k,_ in out})
print('half-day   '+''.join(f'{b[-5:]:>20}' for b in bots))
for k in keys:
    row=''
    for b in bots:
        c=out.get((k,b)); y=sorted(ys.get((k,b),[0]))
        row+=f"{100*c['s']/c['m']:4.0f}% {c['m']:4d}m y{y[len(y)//2]:4d}" if c and c['m'] else ' '*20
    print(k,row)
