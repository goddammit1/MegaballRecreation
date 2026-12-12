import numpy as np,json,pandas as pd
x=pd.read_csv('mirror.csv').set_index('frame')
for w in json.load(open('windows.json')):
 if not w['rows']:continue
 r=np.array(w['rows']);n=w['frame']
 for i,l,h,label in [(4,0,4,'entry'),(7,11,16,'exit')]:
  u=r[i];v=r[h,:2]-r[l,:2];b=u[:2]-u[2:4];c=u[:2]-u[4:]
  vec=b/np.linalg.norm(b)+c/np.linalg.norm(c)
  x.loc[n,label]=np.sign(np.linalg.det([vec,v]))
for what in ['entry','exit']:
 for k,g in x.groupby(what):
  print(what,k,len(g),(g.plus<g.minus-1e-6).sum(),np.sqrt((g[['plus','minus']]**2).mean()).round(2).values)
 print(pd.crosstab(x.group,x[what]))
x['contribution']=x.minus**2-x.plus**2
x.sort_values('contribution',ascending=False).to_csv('contributions.csv')
