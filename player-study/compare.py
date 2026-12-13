"""Paired error breakdown for frozen rankings. Squared errors in errors.csv."""
import pandas as pd,numpy as np,json
a=pd.read_csv('errors.csv').merge(pd.read_csv('events.csv')[['id','first','minimum','video','context','pitch']])
best=json.load(open('frozen.json'))['ranking'][0]
print('Selected:',best)
for split,d in a.groupby('split'):
 m=d[best]-d.hard
 print(split,len(d),'wins/ties',sum(m<0),sum(m==0),'median diff',round(m.median(),3))
 for name,b in d.groupby('video'):
  g=(b[best]-b.hard).groupby(b['first']//(300 if name.startswith('Yn') else 125)).mean()
  print(name,len(b),'blocks',len(g),'wins',sum(g<0),'range dropping one block',
    [round(float(x),3) for x in ((g.sum()-g).min()/(len(g)-1),(g.sum()-g).max()/(len(g)-1))] if len(g)>1 else '-')
  print('RMSE',np.sqrt(b[['hard',best]].mean()).round(3).tolist())
