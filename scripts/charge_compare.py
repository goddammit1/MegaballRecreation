"""Exploratory hand-reviewed local launches. End = last bar or short flash candidate."""
from charge_fit import D,np,pd
# Visual classification of outgoing trail, separate from the bar peak.
events={'short':[1628,2313,2536,1583,1775],
        'plain':[1103,10831,10940,11861,1927,2653,2869,5662,7490,9697,10163,11451,11571],
        'gold':[7199,10777,11398,14962,2429,2489,2819,4250,6344,6744,10577,15274]}
a=pd.read_csv(D/'kick_charge_fits.csv').merge(pd.read_csv(D/'kick_ring.csv'),on=['source','end','kind'])
tracks=pd.concat([pd.read_csv(D/f'kick_{k}_tracks.csv') for k in ['short','charge']])
rows=[]
for label,ids in events.items():
    for f in ids:
        z,=a[a.end==f].itertuples()
        g=tracks[(tracks.end==f)&(tracks.source==z.source)].set_index('dt').sort_index()
        p=g[['x','y']].values-g[['cx','cy']].values
        step=pd.Series(np.linalg.norm(np.diff(p,axis=0),axis=1),index=g.index[1:])
        off=next(i for i in range(1,9) if getattr(z,'ring'+str(i))<140)
        d=dict(group='C' if z.source.startswith('g') else ('A' if f<5500 else 'B'),end=f,label=label,peak=z.peak,off=off)
        for threshold in (13,15,17):
            hit=next((i for i in range(-1,8) if step[i]>=threshold and step[i]+step[i+1]>=28),np.nan)
            d['hit'+str(threshold)]=hit
            d['lag'+str(threshold)]=hit-off
        rows.append(dict(**d,phase=z.phase6,err=z.err6,J5=z.J5,J6=z.J6,J7=z.J7,J8=z.J8,vin=z.in6,vout=z.out6))
b=pd.DataFrame(rows)
import sys
if '--exclude-wall' in sys.argv:
    b=b[b.end!=9697]
b.to_csv(D/('kick_review_filtered.csv' if '--exclude-wall' in sys.argv else 'kick_review.csv'),index=False,float_format='%.6f')
print(b[['group','end','label','peak','off','hit15','lag15','phase','J6']].round(3).to_string(index=False))
for s in (b[b.label=='short'],b[b.label!='short']):
    for t in (13,15,17):
        lag=s['lag'+str(t)]
        print(t,'median hit, off, lag, within 1, n',s['hit'+str(t)].median(),s.off.median(),lag.median(),sum(abs(lag)<=1),lag.count())
print(b.groupby(['group','label'])[['J5','J6','J7','J8']].median())
for name,q in [('partial',b.query("group=='C' and label=='plain'")),('all holds',b.query("group=='C' and label!='short' and peak!=45"))]:
    for j in ('J5','J6','J7','J8'):
        y=q[j].values
        X=np.c_[np.ones(len(y)),q.peak.values/50,(q.label=='gold').astype(float)]
        print(name,j,'slope',np.linalg.lstsq(X[:,:2],y,rcond=None)[0][1])
        for cols in ([[0],[0,1]] if name=='partial' else [[0],[0,1],[0,2],[0,1,2]]):
            x=X[:,cols]
            H=x@np.linalg.pinv(x)
            print(cols,round(np.sqrt(np.mean(((y-H@y)/(1-H.diagonal()))**2)),4))
