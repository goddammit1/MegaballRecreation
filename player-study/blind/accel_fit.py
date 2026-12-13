"""Estimate acceleration on camera-stabilized 60 Hz team and ball tracks."""
from pathlib import Path
import numpy as np,pandas as pd
from scipy.spatial.distance import cdist
here=Path(__file__).resolve().parent
data=here.parents[1]/'data'
W=1629.5
norm=np.linalg.norm
def tracks():
    clock=pd.read_csv(data/'control_clock.csv',index_col='frame').change
    clock=pd.concat([clock]+[pd.read_csv(f,index_col='frame').change for f in here.glob('accel_clock_*.csv')]).sort_index()
    r=clock/clock.rolling(11,center=True,min_periods=1).median().clip(lower=500)
    tick=pd.Series(np.where(r<.23,0,np.where(r>1.53,2,1)).cumsum(),index=r.index)
    df=pd.concat([pd.read_csv(f)for f in here.glob('accel_rings*.csv.gz')]).sort_values('frame',kind='stable')
    df=df[(df.x.abs()<815)&(df.y.abs()<405)]
    live={};series={0:[]};serial=0;last=-1
    a=df[['frame','team','x','y']].values
    tick=tick.to_dict()
    prev=-100
    for g in np.split(a,np.flatnonzero(np.diff(a[:,0]))+1):
        n=int(g[0,0])
        if n not in tick or tick[n]==last:continue
        last=tick[n]
        if n-prev>5:live={}
        prev=n
        ball=g[g[:,1]==0,2:]
        if len(ball):series[0].append((n,last,*ball[0],0,0))
        ps=g[g[:,1]!=0][:,[2,3,1]]
        if not len(ps):continue
        ds=cdist(ps[:,:2],ps[:,:2]);np.fill_diagonal(ds,999)
        live={k:v for k,v in live.items() if last-v[0]<=4}
        for j,(x,y,team) in enumerate(ps):
            d,k=min(((np.hypot(x-u,y-v)/(last-t),k)for k,(t,u,v,s) in live.items() if t<last and team==s),default=(99,0))
            if d>7:serial+=1;k=serial;series[k]=[]
            live[k]=(last,x,y,team)
            gap=norm(ball[0]-[x,y]) if len(ball) else np.nan
            series[k].append((n,last,x,y,gap,ds[j].min()))
    return series
def segments(rows):
    a=np.array(rows)
    for z in np.split(a,np.where((np.diff(a[:,1])>3)|(np.diff(a[:,0])>5))[0]+1):
        if len(z)<17:continue
        ts=np.arange(z[0,1],z[-1,1]+1)
        yield np.array([np.interp(ts,z[:,1],col) for col in z.T]).T
def line(p):
    t=np.arange(len(p))-(len(p)-1)/2
    v=t@p/(t@t)
    return v,np.sqrt(np.mean(np.sum((p-p.mean(0)-t[:,None]*v)**2,axis=1)))
def player_events(series):
    for k,rows in series.items():
        if not k or len(rows)<18:continue
        for z in segments(rows):
            candidates=[]
            for i in range(10,len(z)-17):
                w=z[i-10:i+18]
                if w[:,5].min()<76 or (abs(w[:,2:4])>[766,356]).any():continue
                gap=w[:,4];valid=gap[np.isfinite(gap)]
                if len(valid)<18:continue
                p=w[:,2:4]
                if norm(np.diff(p,axis=0),axis=1).max()>6:continue
                v,e=line(p[:8]);u,h=line(p[-9:])
                a,b=norm(v)*60/W,norm(u)*60/W
                if max(e,h)>1.15 or not .084<b<.18:continue
                axis=u/norm(u)
                if a<.02:kind='run' if b<.13 else 'fast'
                elif .085<a<.122 and b>.134 and v@axis>.97*norm(v):kind='shift'
                else:continue
                if valid.min()<78:
                    if np.nanmedian(gap[10:])>63 or np.isfinite(gap[10:]).sum()<10:continue
                    kind='carry_'+kind
                side=p@np.array([-axis[1],axis[0]])
                if side.std()>1.4:continue
                candidates.append((e+h+side.std(),i,kind,p@axis,a,b))
            used=[]
            for _,i,kind,p,a,b in sorted(candidates):
                if any(abs(i-j)<20 for j in used):continue
                used.append(i)
                yield k,int(z[i,0]),kind,p,a,b
def player_fit(series, output=here):
    # Fit the 2 asymptotes from independent windows. Profile out unknown input time.
    grid=np.arange(5,45.1,.25)
    t=np.arange(-10,18)
    onset=np.arange(-6,5.01,.125)
    elapsed=np.maximum(0,t-onset[:,None])
    tau=60/grid[:,None,None]
    response=elapsed+tau*np.expm1(-elapsed/tau)
    results=[];costs=[];held=[]
    for k,n,kind,p,a,b in player_events(series):
        v=(0 if kind.endswith(('run','fast')) else a*W/60)
        u=b*W/60
        base=(p[:8]-v*t[:8]).mean()
        residual=base+v*t+(u-v)*response-p
        mse=(residual[:,:,6:22]**2).mean(2)
        ix,iy=np.unravel_index(mse.argmin(),mse.shape)
        if iy in [0,len(onset)-1] or mse[ix,iy]>1.5:continue
        results.append([k,n,kind,a,b,grid[ix],onset[iy],np.sqrt(mse[ix,iy])])
        costs.append(mse.min(1))
        # Estimate time without the middle six samples, then score those samples.
        hide=(t>=-2)&(t<=3)
        fit=(residual[:,:,~hide]**2).mean(2).argmin(1)
        held.append((residual[np.arange(len(grid)),fit][:,hide]**2).mean(1))
    df=pd.DataFrame(results,columns='track frame mode initial terminal rate onset error'.split())
    df.to_csv(output/'accel_players.csv',index=False,float_format='%.5f')
    report={}
    for kind,g in df.groupby('mode'):
        loss=np.array(costs)[g.index]
        fit=grid[loss.mean(0).argmin()]
        rng=np.random.default_rng(42)
        samples=grid[(rng.multinomial(len(g),np.ones(len(g))/len(g),1000)@loss).argmin(1)]
        h=np.array(held)[g.index]
        block=g.frame.to_numpy()//900
        test=[h[i,loss[block!=b].mean(0).argmin()]for i,b in enumerate(block)] if len(set(block))>1 else [np.nan]
        report[kind]=dict(n=len(g),rate=float(fit),ci=np.quantile(samples,[.025,.975]).tolist(),old=float(np.sqrt(h[:,grid==16].mean())),test=float(np.sqrt(np.mean(test))),fraction=[round(1-np.exp(-fit*t),4)for t in [.05,.1,.2]])
        print(kind,len(g),fit,np.round(report[kind]['ci'],2),round(report[kind]['old'],3),round(report[kind]['test'],3))
    import json
    (output/'accel_rates.json').write_text(json.dumps(report,indent=2)+'\n')
if __name__=='__main__':player_fit(tracks())
