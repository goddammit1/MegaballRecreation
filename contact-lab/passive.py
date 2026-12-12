import inspect,json,numpy as np,pandas as pd,contact_steps as cs
samples={f:cs.EventFit(e,cs.PH) for f,e in cs.collect_events(True,quiet=True) if e and e.kind=='contact'}
g=next(v for v in json.load(open('grid.json')) if (__import__('os').getenv('ONLY48')!='1' or v['R']==48) and min(v['upper'],v['delay'])<=10)
src=inspect.getsource(cs.simulate)
src=src[:src.index('            end=x+')] + '''            h=dt/N
            for i in range(N):
                center=at(now+(i+.5)*h)
                speed=(center-at(now+(i+.5)*h-2/60))*30
                x+=v*advance(h/2)
                v*=exp(-K*h/2)
                d=abs(x-center)
                if d<R and d>0:
                    n=(x-center)/d
                    closing=((speed-v)*n.conjugate()).real
                    v+=n*h*(stiff*(R-d)+damp*max(0,closing))
                x+=v*advance(h/2)
                v*=exp(-K*h/2)
''' +src[src.index('            now=stop'):]
orig=cs.simulate
cs.stiff,cs.damp,cs.R=g['K'],g['C'],g['R']
exec(src,cs.__dict__)
a={}
for n in (0,16,64):
 cs.N=n
 a[n]={f:np.mean([(cs.simulate if n else orig)(e,60,phase,'base',2,45.5)[0] for phase in (.25,.5,.75,1)])**.5 for f,e in samples.items()}
x=pd.DataFrame(a);x.to_csv('passive48.csv' if g['R']==48 else 'passive.csv');print(x.round(2));print(np.sqrt((x*x).mean()))
