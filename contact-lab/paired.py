import pandas as pd,numpy as np
x=pd.read_csv('mirror.csv')
x['delta']=x.minus**2-x.plus**2
print(x[['mirrorX','mirrorY','swap','rot180']].max())
rng=np.random.default_rng(42)
for key,y in [('18',x[x.group=='strict']),('31',x[x.group!='crowd']),('44',x),*x.groupby('group'),*x.groupby('game'),*x.groupby('cross'),*x.groupby('coin')]:
 d=y.delta.values
 a,b=np.sqrt((y[['plus','minus']]**2).mean())
 p=np.mean(abs((rng.choice([-1,1],(50000,len(y)))*d).sum(1))>=abs(d.sum())-1e-8)
 print(key,len(y),round(a,2),round(b,2),sum(d>1e-6),sum(d< -1e-6),round(d.sum()),round(p,3),round(np.median(y.minus-y.plus),2))
print(x.sort_values('delta').iloc[[0,1,2,3,-5,-4,-3,-2,-1]][['frame','group','game','plus','minus','delta']].round(1))
