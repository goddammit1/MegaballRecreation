from pathlib import Path
import numpy as np
import pandas as pd
D=Path(__file__).resolve().parents[1]/'data'
W=1629.5
norm=np.linalg.norm
def tracks(clock='control_clock.csv',near_limit=80):
    s=pd.read_csv(D/clock,index_col='frame').change
    r=s/s.rolling(11,center=True,min_periods=1).median().clip(lower=500)
    t=np.where(r<.23,0,np.where(r>1.53,2,1))
    a=pd.read_csv(D/'control_track.csv',index_col='frame')
    b=pd.read_csv(D/'megaball_referee_kick_scan.csv',index_col='frame')[['ball_x','ball_y','ball_score']].reindex(s.index).interpolate(limit=3)
    a=a.join(pd.Series(t.cumsum(),index=s.index,name='tick'),how='inner')
    b=b.reindex(a.index)
    near=pd.read_csv(D/'control_near.csv',index_col='frame').near.reindex(a.index)
    a=a.where((near<near_limit)&~a.index.to_series().between(11245,11300))
    d=np.hypot(a.x-b.ball_x,a.y-b.ball_y)
    a=a[(d>85)&(b.ball_score>.78)&(a.crowd<150)&(a.x.abs()<768)&(a.y.abs()<357)]
    a=a[~a.tick.duplicated()]
    p=a[['x','y']].values
    cut=(np.diff(a.index)>4)|(np.diff(a.tick)>4)|(norm(np.diff(p,axis=0),axis=1)>5*np.diff(a.tick)+2)
    for ids in np.split(np.arange(len(a)),np.flatnonzero(cut)+1):
        if len(ids)>=12: yield a.index.values[ids],a.tick.values[ids].astype(int),p[ids]
def line(t,p):
    dt=t-t.mean()
    v=dt@p/(dt@dt)
    return v*60/W,np.sqrt(np.mean(np.sum((p-p.mean(0)-dt[:,None]*v)**2,axis=1)))
def angle(v):return np.degrees(np.arctan2(v[1],v[0]))
def events(tr):
    candidates=[]
    for f,t,p in tr:
        for i in range(len(t)):
            u=t-t[i]
            l=(u>=-14)&(u<=-5)
            r=(u>=5)&(u<=14)
            if min(l.sum(),r.sum())<6:continue
            v,e=line(u[l],p[l]); w,h=line(u[r],p[r])
            a,b=norm(v),norm(w)
            turn=abs((angle(v)-angle(w)+180)%360-180)
            kind=None
            if .089<a<.18 and b<.026:kind='stop'
            if .086<min(a,b) and max(a,b)<.18:
                if abs(turn-90)<18:kind='90'
                if turn>161:kind='180'
                if turn<12 and min(a,b)<.12 and max(a,b)>.137:kind='up' if b>a else 'down'
            if kind and max(e,h)<1.25:
                q=(abs(u)<=14)
                candidates.append((e+h,f[i],kind,a,b,turn,f[q],u[q],p[q],v,w))
    chosen=[]
    for item in sorted(candidates,key=lambda x:x[0]):
        if not any(abs(item[1]-j[1])<19 for j in chosen):chosen.append(item)
    return sorted(chosen,key=lambda x:x[1])
if __name__=='__main__':
    tr=list(tracks())
    print(len(tr),sum(len(f) for f,t,p in tr))
    for e,f,k,a,b,r,*_ in events(tr):print(f,k,round(a,3),round(b,3),round(r),round(e,2))
