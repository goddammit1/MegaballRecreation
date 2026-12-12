"""Measure bar fronts and monotonic segments on the 25 fps video clock."""
import pandas as pd,numpy as np
from pathlib import Path
import re,sys
D=Path(__file__).resolve().parents[1]/'data'
sources=['1b5aJt0Be88','gWQGfvGPWBA']
def read():
    for src in sources:
        for line in (D/(src+'.bars')).open():
            fields=line.strip().split(',')
            if len(fields)!=9 or len(fields[-1])!=50:continue
            f,x,y,q,b,ring,white,trail=map(int,fields[:-1])
            s=fields[-1]
            red=s.count('R')>=5
            if q<1900 or b<110 or white>340:continue
            if red:
                if ring<85 or 'RRR' not in s or s.index('R')>9:continue
                val=s.rindex('RRR')+3
            else:
                if s.count('R')>2:continue
                # Step fit for bright fill followed by dark unfilled track.
                cut=np.argmax(np.r_[0,np.cumsum([1 if ch!='.' else -1 for ch in s])])
                if cut>48 or s[:cut].count('G')<max(2,cut*.23):continue
                val=cut
            yield dict(source=src,frame=f,x=x,y=y,q=q,blue=b,ring=ring,white=white,trail=trail,
                       bar='red' if red else 'green',px=val)
def clean(a):
    a=a.sort_values('q',ascending=False).drop_duplicates(['source','frame','bar'])
    return a.sort_values(['source','bar','frame'])
def blocks(df,gap=4):
    f,x,y,v=df[['frame','x','y','px']].values.T
    dt=np.diff(f)
    split=(dt>gap)|(np.hypot(np.diff(x),np.diff(y))>dt*24+5)
    if df.bar.iloc[0]=='red':split|=np.diff(v)<-9
    for ids in np.split(np.arange(len(f)),np.flatnonzero(split)+1):
        if len(ids)>1:yield df.iloc[ids]
def runs(a):
    for (src,bar),df in a.groupby(['source','bar']):
        for g in blocks(df):
            f,v=g[['frame','px']].values.T
            if bar=='red':
                yield dict(source=src,first=f[0],last=f[-1],n=len(f),lo=v[0],peak=v.max(),end=v[-1],ring=g.ring.median())
def slopes(a,span=16):
    for (src,bar),df in a.groupby(['source','bar']):
        for g in blocks(df):
            f,v,trail=g[['frame','px','trail']].values.T
            length=span if bar=='green' else 9
            for i in range(len(f)):
                m=(f>=f[i])&(f<=f[i]+length)
                if m.sum()<length*.61 or np.ptp(f[m])<length-2:continue
                if bar=='red' and v[m].max()>47:continue
                t=f[m]-f[i]
                k,z=np.polyfit(t,v[m],1)
                err=np.sqrt(np.mean((k*t+z-v[m])**2))
                yield dict(source=src,bar=bar,first=f[i],last=f[m][-1],n=m.sum(),start=z,end=z+k*t[-1],slope=k,rmse=err,trail=np.median(trail[m]),ring=g.ring.values[m].mean())
if __name__=='__main__':
    a=clean(pd.DataFrame(read()))
    r=pd.DataFrame(runs(a));w=pd.DataFrame(slopes(a))
    print(a.groupby(['source','bar']).px.describe().round(1))
    print(r.groupby('source').agg({'n':['size','max'],'peak':['median','max']}))
    print(r.nlargest(10,'n').to_string(index=False))
    for k,g in w[w.rmse<1.6].groupby(['source','bar']):
        print(k,len(g),g.slope.round(1).value_counts().head(15).to_dict())
    for name,df in [('bars',a),('red_runs',r),('slopes',w)]:df.to_csv(D/f'pov_{name}.csv',index=False)
