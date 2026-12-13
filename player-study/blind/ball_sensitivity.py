"""Offline sensitivity study. Run from any directory with Python, NumPy, pandas and SciPy."""
from pathlib import Path
import numpy as np
import pandas as pd
from accel_fit import W, norm
from audit_ball import path, fit

out = Path(__file__).resolve().parents[1] / 'ball-study'
out.mkdir(exist_ok=True)
reserved = np.array([36093,36524,38031,38269,39057,39380])
radii = np.array([8.3,9.1,9.8,10.1,10.8,11.3,11.8,12.8,13.8])
ratios = np.array([1.,1.5,2.,2.5,3.,4.,6.])
R,M = [a.ravel() for a in np.meshgrid(radii,ratios)]
base = np.flatnonzero((R==9.8)&(M==2))[0]


def save(df,name):
    df.to_csv(out/(name+'.csv'),index=False,float_format='%.6f')


def replay(events,mode,coordinates=False):
    # Vectorized isolated-pair update, equivalent to one Jacobi contact at e=0.
    x,v,y,u,b,p = [np.stack(col)[:,None,:] for col in list(zip(*events))[6:]]
    target = u.copy()
    initial = y.copy()
    share = (M/(M+1))[None,:,None]
    dt = 1/60
    decay = np.exp(-1.33*dt)
    losses = []
    for i in range(b.shape[2]):
        x = x+v*path(dt,1.33)
        v = v*decay
        if mode=='observed':
            prev = p[:,:,i-1] if i else initial
            y = p[:,:,i]
            u = (y-prev)/dt
        else:
            rate = 16 if mode=='drive' else 0
            y = y+target*dt+(u-target)*path(dt,rate)
            u = target+(u-target)*np.exp(-rate*dt)
        d = norm(x-y,axis=-1,keepdims=True)
        normal = (x-y)/np.maximum(d,1e-8)
        overlap = 35.7+R[None,:,None]-d
        closing = ((u-v)*normal).sum(-1,keepdims=True)
        active = (overlap>=-.01)&((overlap>.001)|(closing>.01))
        impulse = np.where(active,np.maximum(0,closing),0)
        overlap = np.where(active,overlap,0)
        corr = np.maximum(0,overlap)*normal
        x = x+share*corr
        v = v+share*impulse*normal
        y = y-(1-share)*corr
        u = u-(1-share)*impulse*normal
        if coordinates:
            losses.append(np.concatenate([x,y],axis=-1))
        else:
            losses.append(np.stack([norm(x-b[:,:,i],axis=-1),norm(y-p[:,:,i],axis=-1)],axis=-1))
    return np.stack(losses,axis=2)


def recording(src):
    d = pd.read_csv(out/f'ball_{src}.csv.gz').query('score>=.73').set_index('frame')
    if src=='Y':
        here = Path(__file__).parent
        files = [here.parents[1]/'data/control_clock.csv',*here.glob('accel_clock_*.csv')]
        change = pd.concat([pd.read_csv(f,index_col='frame').change for f in files]).sort_index()
        rel = change/change.rolling(11,center=True,min_periods=1).median().clip(lower=500)
        ticks = pd.Series(np.where(rel<.23,0,np.where(rel>1.53,2,1)).cumsum(),index=change.index)
        d['t'] = ticks/60
        d = d[~np.any(abs(d.index.values[:,None]-reserved)<50,axis=1)]
    else:
        d['t'] = d.index/25
    d[['cx','cy']] = d[['cx','cy']].interpolate(limit=2,limit_area='inside')
    return d.dropna().drop_duplicates('t')


def interpolate(t,xy,at):
    return np.column_stack([np.interp(at,t,col) for col in xy.T])


def pairs(src,d,meta,tracker):
    scale = 1 if src=='Y' else W/1669.5
    players = pd.read_csv(out/f'{tracker}_{src}.csv.gz')
    used = -1
    for key,g in players.groupby('id'):
        z = g.rename(columns={'x':'xp','y':'yp'}).set_index('frame').join(d,how='inner').sort_index()
        if len(z)<7:
            continue
        cam = z[['cx','cy']].values
        b = (z[['x','y']].values-cam)*scale
        p = (z[['xp','yp']].values-cam)*scale
        dist = norm(b-p,axis=1)
        time = z.t.values
        near = np.flatnonzero(dist<=52)
        if not len(near):
            continue
        j = near[0]
        anchor = time[j]
        if anchor-used<.25 or abs(z.index[j]-meta.loc[key,'first'])>5:
            continue
        t = time-anchor
        sel = (t>=-.16)&(t<=.14)
        if min(t)>-.10 or max(t)<.10 or max(np.diff(t[sel]))>.081:
            continue
        if min(dist[sel])<36 or min(dist[sel])>51 or (abs(b[sel])>[755,345]).any() or (abs(p[sel])>[780,370]).any():
            continue
        pre = (t>=-.16)&(t<=-.025)
        post = (t>=.025)&(t<=.16)
        if pre.sum()<3 or post.sum()<2 or min(dist[pre])<52:
            continue
        x,v,e = fit(path(t[pre]+2/60,1.33),b[pre])
        y,u,h = fit(t[pre]+2/60,p[pre])
        closing = (u-v)@(x-y)/norm(x-y)
        if max(e,h)>2.1 or norm(u)>305 or closing<30:
            continue
        _,after,_ = fit(path(t[post]-.06,1.33),b[post])
        if norm(after)>max(345,norm(v)+100) or norm(after-v*np.exp(-1.33*.0933))>max(360,closing+120):
            continue
        used = anchor
        at = np.arange(-1,7)/60
        yield (src,int(z.index[j]),key,min(dist[sel]),closing,max(e,h),x,v,y,u,
               interpolate(t,b,at),interpolate(t,p,at))


def ends(src,d,inner,outer):
    scale = 1 if src=='Y' else W/1669.5
    pos = (d[['x','y']].values-d[['cx','cy']].values)*scale
    time = d.t.values
    gap = W/2-abs(pos[:,0])
    last = -1
    for j in np.flatnonzero((gap<44)&(abs(pos[:,1])>164)&(abs(pos[:,1])<370)):
        if time[j]-last<.25 or j<3 or j+3>=len(d) or gap[j]>min(gap[j-2:j+3]):
            continue
        sl = slice(max(0,j-25),j+26)
        t = time[sl]-time[j]
        pre = (t>=-outer-1e-6)&(t<=-inner+1e-6)
        post = (t>=inner-1e-6)&(t<=outer+1e-6)
        if min(pre.sum(),post.sum())<3 or max(np.diff(t[pre|post|(abs(t)<inner)]))>.081:
            continue
        if min(np.ptp(t[pre]),np.ptp(t[post]))<.075:
            continue
        u = path(t,1.33)
        p = np.column_stack([gap[sl],pos[sl,1]])
        a,v,e = fit(u[pre],p[pre])
        b,w,h = fit(u[post],p[post])
        if max(e,h)>2.25 or v[0]>-.04*W or w[0]<.025*W or abs(v[1]-w[1])>.06*W:
            continue
        join = (b[0]-a[0])/(v[0]-w[0])
        hit = a+join*v
        if abs(join)>.075 or abs(hit[1]-b[1]-join*w[1])>6 or not 0<hit[0]<44:
            continue
        last = time[j]
        free = a[0]+u[post]*v[0]
        actual = p[post,0]
        yield [src,int(d.index[j]),int(np.sign(pos[j,0])),hit[0],-w[0]/v[0],max(e,h),free,actual]


def evaluate(df,loss,grid,idx,tag):
    # Choose parameters on remaining recordings only. Also bootstrap fixed contrasts.
    blocks = df.src+'_'+(df.frame//np.where(df.src=='Y',900,375)).astype(str)
    groups = pd.factorize(blocks)[0]
    count = groups.max()+1
    totals = np.zeros((count,loss.shape[1]))
    np.add.at(totals,groups,loss-loss[:,idx,None])
    weights = np.random.default_rng(42).multinomial(count,np.full(count,1/count),4000)
    diffs = (weights@totals)/(weights@np.bincount(groups))[:,None]
    grid = grid.copy()
    grid['mean'] = loss.mean(0)
    grid['median'] = np.median(loss,axis=0)
    grid['delta'] = grid['mean']-grid['mean'][idx]
    grid['low'],grid['high'] = np.quantile(diffs,[.025,.975],axis=0)
    grid['wins'] = (loss<loss[:,idx,None]).sum(0)
    cv = np.full(len(loss),np.nan)
    print(tag,len(df),count,'baseline',round(loss[:,idx].mean(),3),'best',grid.loc[grid['mean'].idxmin()].round(3).to_dict())
    for src in df.src.unique():
        sel = (df.src==src).values
        grid[src] = loss[sel].mean(0)
        if (~sel).any():
            j = loss[~sel].mean(0).argmin()
            cv[sel] = loss[sel,j]
            print(src,sel.sum(),grid.iloc[j,:2].values,round(loss[sel,idx].mean(),3),round(cv[sel].mean(),3))
    df[tag+'_base'] = loss[:,idx]
    df[tag+'_cv'] = cv
    cv_delta = np.bincount(groups,weights=cv-loss[:,idx])
    ci = np.quantile((weights@cv_delta)/(weights@np.bincount(groups)),[.025,.975])
    print('cv',round(cv.mean(),4),'difference interval',ci.round(4))
    save(grid,tag)


def main():
    meta = pd.read_csv(out.parent/'events.csv').query("type=='ball'").set_index('id')
    geom = meta.groupby(['video','context']).dmin.agg(['count','median']).reset_index()
    save(geom,'distances')
    rec = {src:recording(src) for src in 'Y1g'}
    for tracker in ['rims','player']:
        events = [e for src,d in rec.items() for e in pairs(src,d,meta,tracker)]
        df = pd.DataFrame([e[:6] for e in events],columns='src frame id dmin closing error'.split())
        prefix = '' if tracker=='rims' else 'control_'
        for mode in ['drive','coast','observed']:
            err = replay(events,mode)
            score = err[:,:,2:,:].mean(2)
            loss = score[:,:,0] if mode=='observed' else score.mean(2)
            grid = pd.DataFrame(dict(radius=R,mass=M,ball=score[:,:,0].mean(0)))
            if mode!='observed':
                grid['player'] = score[:,:,1].mean(0)
            evaluate(df,loss,grid,base,prefix+mode)
            if tracker=='rims' and mode=='drive':
                # Separate the radius-only and mass-only effects.
                for label,mask in [('radius',M==2),('mass',R==9.8)]:
                    evaluate(df,loss[:,mask],grid[mask].reset_index(drop=True),
                             np.flatnonzero(np.where(mask)[0]==base)[0],label)
                for subset,sel in [('fast',df.closing>=160),('slow',df.closing<160)]:
                    subgrid = grid.assign(ball=score[sel,:,0].mean(0),player=score[sel,:,1].mean(0))
                    evaluate(df[sel].copy(),loss[sel],subgrid,base,subset)
                df['r11_m2'] = loss[:,(R==11.3)&(M==2)].ravel()
                df['r98_m4'] = loss[:,(R==9.8)&(M==4)].ravel()
        save(df,prefix+'contacts')
    for inner,outer in [(.033,.17),(.066,.22),(.1,.26)]:
        rows = [r for src,d in rec.items() for r in ends(src,d,inner,outer)]
        df = pd.DataFrame([r[:6] for r in rows],columns='src frame side inset ratio error'.split())
        planes,factors = [a.ravel() for a in np.meshgrid([14,16,17,18,19,20,21,22,22.6,23,24,26],[.62,.65,.68,.71,.74,.77,.8])]
        idx = np.flatnonzero((planes==22.6)&(factors==.68))[0]
        losses = []
        for *_,free,actual in rows:
            pred = free+(1+factors[:,None])*np.maximum(planes[:,None]-free,0)
            losses.append(np.sqrt(np.mean((pred-actual)**2,axis=1)))
        loss = np.stack(losses)
        tag = 'wall'+str(round(inner*1000))
        evaluate(df,loss,pd.DataFrame(dict(plane=planes,factor=factors)),idx,tag)
        mask = factors==.68
        fixed = pd.DataFrame(dict(plane=planes[mask],factor=factors[mask]))
        evaluate(df,loss[:,mask],fixed,np.flatnonzero(planes[mask]==22.6)[0],tag+'_fixed')
        df['plane19'] = loss[:,mask&(planes==19)].ravel()
        df['plane18'] = loss[:,mask&(planes==18)].ravel()
        df['plane20'] = loss[:,mask&(planes==20)].ravel()
        print(df.groupby('side').inset.agg(['count','median']))
        save(df,tag+'_events')


if __name__=='__main__':
    main()
