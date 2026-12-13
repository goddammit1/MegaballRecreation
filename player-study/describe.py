"""Per-episode minima and robustness to arc support."""
import pandas as pd,numpy as np,json
from scipy.stats import spearmanr
a=pd.read_csv('events.csv')
t=json.load(open('traces.json'))
print(a.groupby(['video','type']).size())
print(a.groupby(['type','context']).size())
b=a.query("type=='pair' and context=='clear' and pitch=='interior' and split in ['train','val']")
print('development',len(b))
for k in (55,65,75,85):
 rows=[]
 for e in b.itertuples():
  r=[x for x in t[e.id] if e.first<=x[0]<=e.last and x[4]>=k and x[5]>=100 and x[6]>=100 and x[1]<=74]
  if len(r)<2:continue
  q=min(r,key=lambda x:x[1])
  rows.append([e.id,e.minimum,q[1],q[13],e.closing,len({tuple(x[2:4]) for x in r if x[1]<68}),e.tangent])
 d=pd.DataFrame(rows,columns=['id','n','d','sumR','closing','low','tangent'])
 print(k,len(d),d.d.quantile([.1,.5,.9]).round(2).tolist(),round(d.sumR.median(),2),'under68',sum(d.d<68),'repeated',sum(d.low>=2))
 sub=d[d.closing.between(30,530)]
 if len(sub)>2:print('speed',len(sub),spearmanr(sub.d,sub.closing), 'slow/fast',sub.groupby(sub.closing>=150).d.median().to_dict())
 if k==75:print(d.nsmallest(6,'d').to_string(index=False))
if __name__=='__main__':
 p=pd.read_csv('../data/player_response.csv')
 print(p.query('clock=="adjusted" and rate==0 and trim==0')[['frame','ratio','smooth_px','fixed_px']])
 lag=pd.read_csv('../data/megaball_player_track_lag_sweep.csv')
 print(lag.groupby('kind').frame.nunique())
