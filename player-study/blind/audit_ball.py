"""Re-estimate ball parameters using referee and POV coordinates. No game edits."""
from pathlib import Path
import sys
import numpy as np
import pandas as pd
from accel_fit import W, tracks, norm

root = Path(__file__).resolve().parents[2]
data = root/'data'


def recordings(series):
    a = np.array(series[0])
    yield 'Y', 60, a[:, 0], a[:, 1], a[:, 2:4]
    for src, file in [('1', '11050'), ('g', 'g500')]:
        d = pd.read_csv(data/f'power_{file}.csv').query('q >= .75').dropna(subset=['cx','cy'])
        xy = d[['x','y']].values - d[['cx','cy']].values
        yield src, 25, d.f.values, d.f.values, xy*W/1669.5


def path(t, k):
    return -np.expm1(-k*t)/k if k else t


def fit(t, p):
    design = np.column_stack([np.ones(len(t)), t])
    origin, v = np.linalg.lstsq(design, p, rcond=None)[0]
    return origin, v, np.sqrt(np.mean(norm(p-origin-t[:, None]*v, axis=1)**2))


def walls(src, hz, frames, ticks, xy, k=1.33, outer=.16, inner=.033):
    # Extrapolate independent lines in exponential time to their normal intersection.
    for axis, half in enumerate([W/2, 405.25]):
        inward = half-abs(xy[:, axis])
        span = round(outer*hz)
        skip = max(1,round(inner*hz))
        used = -100
        for i in np.flatnonzero(inward < 39):
            if i-used < span or i < span or i+span >= len(ticks):
                continue
            if inward[i] != min(inward[i-2:i+3]) or (axis==0 and abs(xy[i,1]) < 164):
                continue
            sl = slice(i-span, i+span+1)
            t = (ticks[sl]-ticks[i])/hz
            if np.diff(t).max()*hz > 3.01 or max(abs(t)) > outer+.08:
                continue
            p = np.column_stack([inward[sl], xy[sl, 1-axis]])
            u = path(t,k)
            a, v, e = fit(u[:span-skip+1], p[:span-skip+1])
            b, w, h = fit(u[span+skip:], p[span+skip:])
            if max(e,h)>2 or v[0]>-.04*W or w[0]<.025*W:
                continue
            join = (b[0]-a[0])/(v[0]-w[0])
            hit = a+join*v
            gap = abs(hit[1]-b[1]-join*w[1])
            if abs(join)>.065 or gap>5 or not 5<hit[0]<39:
                continue
            # For a fixed wall, reflect the predicted free position in exponential time.
            free = a[0]+u[span+skip:]*v[0]
            actual = p[span+skip:,0]
            def mse(r):
                pred = free+(1+r)*np.maximum(22.6-free,0)
                return np.mean((actual-pred)**2)
            used = i
            scale = (1-k*join)/W
            yield [src,int(frames[i]),int(frames[i]//(hz*15)),axis,hit[0],-v[0]*scale,
                   w[0]*scale,v[1]*scale,w[1]*scale,max(e,h),gap,mse(.68),mse(.77)]


def flights(src, hz, frames, ticks, xy, duration):
    # Independent estimate from displacements over equal time intervals.
    half = round(hz*duration/2)
    end = -1
    for i in range(len(ticks)):
        if i < end:
            continue
        mid, j = np.searchsorted(ticks,ticks[i]+np.array([half,2*half]))
        if j>=len(ticks):
            break
        if ticks[mid]!=ticks[i]+half or ticks[j]!=ticks[i]+2*half or j-i<1.6*half:
            continue
        p = xy[i:j+1]
        if (abs(p)>[776,366]).any():
            continue
        a,b = xy[mid]-xy[i],xy[j]-xy[mid]
        if min(norm(a),norm(b))<22 or a@b < .997*norm(a)*norm(b):
            continue
        k = np.log(norm(a)/norm(b))*hz/half
        time = (ticks[i:j+1]-ticks[i])/hz
        _,v,e = fit(path(time,k),p)
        if e > 1.5:
            continue
        yield [src,int(frames[i]),int(frames[i]//(hz*15)),k,norm(v)/W,e]
        end = j+1


def summary(df, func):
    # Resample whole 15-second blocks within the pooled collection.
    groups = df.groupby(['src','block']).indices
    if len(groups)<2:
        return len(df),func(df)
    idx = np.array(list(groups.values()),dtype=object)
    rng = np.random.default_rng(42)
    raw = df.select_dtypes('number').to_dict('list')
    raw = {k:np.asarray(v) for k,v in raw.items()}
    draws = []
    for sample in rng.integers(len(idx),size=(3000,len(idx))):
        ids = np.concatenate(idx[sample]).astype(int)
        draws.append(func({k:v[ids] for k,v in raw.items()}))
    return len(df),len(groups),np.round(func(raw),5),np.round(np.quantile(draws,[.025,.975],axis=0),5)


def wall_stats(d):
    def slope(x,y):
        return np.dot(x,y)/np.dot(x,x)
    return [slope(d['vn'],d['out']),slope(d['vt'],d['post']),np.median(d['inset'])]


def kicks():
    q = pd.read_csv(data/'power_review.csv').query('err<=8').copy()
    q['src'] = q.g.replace({'B':'A'})
    q['block'] = q.f//375
    for label,g in q.groupby('label'):
        print(label,summary(g,lambda d:[np.mean(d[k]) for k in ('j4','j5','j6','j7')]))
    r = pd.read_csv(data/'megaball_kick_range_ordinary.csv')
    r['src'] = r.source
    r['block'] = r.video_s//15
    print('ordinary',summary(r,lambda d:[d['impulse_field_s'].mean(),np.median(abs(d['angle_deg']))]))
    print('range',r.groupby('source').distance_ref_px.agg(['count','max']))
    a = pd.read_csv(data/'impulse_reviewed.csv')
    a['src'] = a.source
    a['block'] = a.seconds//15
    def transfer(d):
        x = np.column_stack((np.ones(len(d['jump_n'])),d['ball_n'],d['player_n']))
        return np.linalg.lstsq(x,d['jump_n'],rcond=None)[0]
    print('normal J, ball and player transfer',summary(a,transfer))
    print('max outgoing',np.max(np.hypot(a.ball_n+a.jump_n,a.ball_t+a.jump_t)))


def contacts():
    sys.path.insert(0,str(root/'scripts'))
    from contact_steps import collect_events, EventFit, PH, simulate
    fits = [EventFit(e,PH) for _,e in collect_events(True,quiet=True) if e and e.kind=='contact']
    for ratio,radius in [(1.5,45.5),(2,45.5),(2.5,45.5),(3,45.5),(4,45.5),
                         (2,44.8),(2,45.8),(2,47.5)]:
        losses = np.array([[simulate(f,60,t,'base',ratio,radius,0)[0]
                            for t in [.25,.5,.75,1]] for f in fits]).mean(1)
        print('contact',len(fits),ratio,radius,np.sqrt(losses.mean()),np.median(np.sqrt(losses)))


def main():
    kicks()
    contacts()
    series = tracks()
    # One median per sustained isolated encounter, avoiding frame weighting.
    gaps = []
    for key,rows in series.items():
        if not key:
            continue
        a = np.array(rows)
        idx = np.flatnonzero((a[:,4]<60)&(a[:,5]>90)&(abs(a[:,2])<750)&(abs(a[:,3])<340))
        for part in np.split(idx,np.flatnonzero(np.diff(a[idx,1])>2)+1):
            if len(part)>=10:
                gaps.append(['Y',int(a[part[0],0]//900),np.median(a[part,4]),np.min(a[part,4])])
    print('sustained distances',summary(pd.DataFrame(gaps,columns=['src','block','gap','low']),
                                        lambda d:[np.median(d['gap']),np.median(d['low'])]))
    sources = list(recordings(series))
    near = {t for key,rows in series.items() if key for _,t,_,_,gap,_ in rows if gap<=72}
    ref = sources[0]
    by_frame = dict(zip(ref[2],ref[3]))
    for duration in [.30,.40,.50]:
        f = pd.DataFrame([row for rec in sources for row in flights(*rec,duration)],
                         columns='src frame block k speed err'.split())
        print(duration,f.groupby('src').k.agg(['count','median']))
        print('flight',summary(f,lambda d:np.median(d['k'])))
        isolated = f.query("src=='Y' and speed>=.17").copy()
        mask = [near.isdisjoint(range(int(by_frame[n]),int(by_frame[n])+round(duration*60)+1))
                for n in isolated.frame]
        print('isolated fast',summary(isolated[mask],lambda d:np.median(d['k'])))
    columns = 'src frame block axis inset vn out vt post err gap mse68 mse77'.split()
    runs = []
    for outer,inner in [(.16,.033),(.20,.067),(.25,.10),(.30,.133)]:
        rows = list(walls(*ref,outer=outer,inner=inner))
        clean = [r for r in rows if abs(r[7]-r[8])<.05 and
                 near.isdisjoint(range(int(by_frame[r[1]])-round(60*outer),int(by_frame[r[1]])+round(60*outer)+1))]
        run = pd.DataFrame(clean,columns=columns)
        runs.append(run.assign(outer=outer))
        for axis,g in run.groupby('axis'):
            print('isolated',outer,axis,len(g),np.round(wall_stats(g),4),
                  np.sqrt(g[['mse68','mse77']].mean().values))
            if outer==.25:
                print('intervals',summary(g,wall_stats))
    pd.concat(runs).to_csv(data/'ball_audit_isolated.csv',index=False,float_format='%.6f')
    for axis in (0,1):
        a,b = [r[r.axis==axis] for r in [runs[0],runs[2]]]
        same = set(a.frame)&set(b.frame)
        if same:
            print('paired',axis,len(same),*[np.round(wall_stats(r[r.frame.isin(same)]),4) for r in (a,b)])
    for k in [1.33,1.25,1.4]:
        w = pd.DataFrame([row for rec in sources for row in walls(*rec,k)],
                         columns=columns)
        for axis,g in w.groupby('axis'):
            print('wall',k,axis,summary(g,wall_stats))
            if k==1.33:
                for src,d in g.groupby('src'):
                    print(src,len(d),wall_stats(d))
                clean = g.query('err<=1.2 and gap<=3 and abs(vt-post)<.05')
                print('strict',summary(clean,wall_stats))
                print('forecast 68,77,delta MSE',summary(clean,lambda d:[
                    np.sqrt(d['mse68'].mean()),np.sqrt(d['mse77'].mean()),
                    (d['mse68']-d['mse77']).mean()]))
        if k==1.33:
            w.to_csv(root/'data/ball_audit_walls.csv',index=False,float_format='%.6f')


if __name__ == '__main__':
    main()
