"""Cross-check simultaneous gauges and motion from field-registered coordinates."""
from pov_rates import *
a=pd.read_csv(D/'pov_bars.csv')
g=pd.read_csv(D/'pov_green.csv').query('selected').copy()
r=pd.read_csv(D/'pov_charge.csv')
track=pd.read_csv(D/'megaball_elmanzho_tracks.csv')
rows=[]
for x in r.itertuples():
    b=a[(a.source==x.source)&(a.bar=='green')&(a.frame.between(x.first,x.last))&(a.ring>=180)]
    if len(b)<5 or np.ptp(b.frame)<6:continue
    k,z=np.polyfit(b.frame-x.first,b.px,1)
    rows.append(dict(group=x.group,source=x.source,first=x.first,last=x.last,n=len(b),slope=k,
                   rmse=np.sqrt(np.mean((b.px-z-k*(b.frame-x.first))**2))))
out=pd.DataFrame(rows)
out.to_csv(D/'pov_joint.csv',index=False)
print(out.groupby('group').slope.agg(['size','median',lambda x:(x>0).sum(),lambda x:(x>.25).sum()]))
def speed(t):
    sub=track[(track.source==t.source)&track.frame.between(t.first,t.last)].dropna(subset=['player_x'])
    if len(sub)<7 or np.ptp(sub.frame)<.65*(t.last-t.first):return np.nan
    # Chord speeds over ~0.2 s, camera already removed.
    u=sub.frame.values
    p=sub[['player_x','player_y']].values
    i,j=np.where((u[:,None]-u[None,:]==5))
    if len(i)<4:return np.nan
    return np.median(np.linalg.norm(p[i]-p[j],axis=1)) * 5/1669.5
g['speed']=[speed(t) for t in g.itertuples()]
g.to_csv(D/'pov_motion.csv',index=False)
print(g.groupby(['group','mode']).speed.agg(['count','median']))
print(g.groupby(['group','mode']).slope.agg(['size','median']))
print('red onsets',r.red_delay.describe())
for key,h in r[r.onset.notna()].groupby('group'):
    print(key,{q:np.nanmedian(d) if np.isfinite(d).any() else None for q in (45,47,49)
               for d in [(h['full'+str(q)]-h.onset)/25]})
