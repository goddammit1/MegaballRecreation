"""Offline sensitivity analysis of prescribed-track contacts with mu fixed at zero."""
from bisect import bisect_right
from itertools import product
from math import exp,expm1,sqrt
import csv
import numpy as np
from scipy.stats import t as student
from check_ball_events import collect_events,EventFit
from replay_ball_physics import ROOT,Physics
from calibrate_ball_events import repeat_contacts

DATA=ROOT/'data'
PH=Physics()
K=PH.damping
def advance(dt):
    return -expm1(-K*dt)/K

def save(key,rows):
    with (DATA/f'steps_{key}.csv').open('w',newline='') as f:
        writer=csv.DictWriter(f,fieldnames=rows[0],lineterminator='\n')
        writer.writeheader()
        writer.writerows(rows)

def simulate(fit,hz,phase,mode,ratio,radius,elasticity=.30):
    """Sample tick states at observation times without adding integration steps."""
    event=fit.event
    times=fit.player_time.tolist()
    centers=[complex(*p) for p in fit.player]
    def at(t):
        j=min(len(times)-2,max(0,bisect_right(times,t)-1))
        return centers[j]+(centers[j+1]-centers[j])*((t-times[j])/(times[j+1]-times[j]))
    x,v=complex(*fit.state.position),complex(*fit.state.velocity)
    now,stop=0.,phase/hz
    count,first=0,None
    active=False
    predictions=[]
    for sample in event.post.time.tolist():
        while stop<=sample+1e-10:
            dt=stop-now
            end=x+v*advance(dt)
            center=at(stop)
            dist=abs(end-center)
            if dist>radius+.75:
                active=False
            if dist>=radius:
                x,v=end,v*exp(-K*dt)
            else:
                hit=stop
                # Resolve first crossing of a detected entry within this tick.
                # If already touching at tick start, retain the end-step constraint.
                if mode=='crossing' and abs(x-at(now))>radius+1e-8:
                    lo,hi=now,stop
                    for _ in range(24):
                        mid=(lo+hi)/2
                        if abs(x+v*advance(mid-now)-at(mid))<radius:
                            hi=mid
                        else:
                            lo=mid
                    hit=hi
                center=at(hit)
                off=x+v*advance(hit-now)-center
                normal=off/abs(off)
                speed=(center-at(hit-2/60))*30
                decay=exp(-K*(hit-now))
                if mode!='after':
                    v*=decay
                closing=((speed-v)*normal.conjugate()).real
                allowed=not ((mode=='once' and active) or (mode=='single' and count))
                if closing>0 and allowed:
                    e=0 if active and mode=='inelastic_repeat' else elasticity
                    v+=normal*closing*(1+e)*ratio/(1+ratio)
                    if first is None:
                        first=hit
                    count+=1
                    active=True
                if mode=='after':
                    v*=decay
                x=center+normal*radius+v*advance(stop-hit)
                v*=exp(-K*(stop-hit))
                # After the within-tick hit, correct residual penetration without a second impulse.
                if hit<stop and abs(x-at(stop))<radius:
                    q=x-at(stop)
                    x=at(stop)+radius*q/abs(q)
            now=stop
            stop+=1/hz
        z=x+v*advance(sample-now)
        predictions.append([z.real,z.imag])
    pos=np.array(predictions)
    err=pos[~event.early]-event.post.ball[~event.early]
    mse=np.mean(np.sum(err**2,axis=1))
    return mse,count,first,pos

def groups(frames):
    order=np.argsort(frames)
    return np.cumsum(np.r_[0,np.diff(np.array(frames)[order])>120])[np.argsort(order)]

def paired(tag,subset,ids,a,b):
    # d < 0 favors b. Each event gets one vote regardless of its duration.
    g=groups(ids)
    n=len(ids)
    G=len(set(g))
    diff=b-a
    delta=diff.mean()
    score=np.bincount(g,weights=diff-delta)
    se=np.linalg.norm(score)*sqrt(G/(G-1))/n
    q=student.ppf(.975,G-1)
    totals=np.bincount(g,weights=diff)
    null=np.array(list(product([-1,1],repeat=G)))@totals
    loo=[diff[g!=i].mean() for i in range(G)]
    return dict(test=tag,sample=subset,n=n,groups=G,ref_px=sqrt(a.mean()),variant_px=sqrt(b.mean()),
                delta_px2=delta,se=se,lo=delta-q*se,hi=delta+q*se,
                p_t=2*student.sf(abs(delta/se),G-1) if se else 1,
                p_flip=np.mean(abs(null)>=abs(totals.sum())-1e-9),
                wins=sum(diff < -1e-7),ties=sum(abs(diff)<=1e-7),loo_min=min(loo),loo_max=max(loo))

def run():
    details,tests,metrics=[],[],[]
    fast=set()
    samples={}
    for adjusted in (True,False):
        for frame,event in collect_events(adjusted,quiet=True):
            if event and event.kind=='contact':
                fit=EventFit(event,PH)
                samples.setdefault(adjusted,{})[frame]=fit
                if adjusted:
                    slip=fit.impact(np.asarray(event.high/2),fit.state.position,fit.state.velocity)[-1]/PH.width
                    if abs(slip)>=.08:
                        fast.add(frame)
    assert len(fast)==7
    def trial(tag,hz,phases=(1,),mode='base',ratio=2.,radius=45.5,adjusted=True,elasticity=.3):
        scores={}
        for f,fit in samples[adjusted].items():
            mses=[]
            for phase in phases:
                mse,hits,first,pos=simulate(fit,hz,phase,mode,ratio,radius,elasticity)
                if tag=='default':
                    state=fit.state
                    match,nums,_=repeat_contacts(state.position[None],state.velocity[None],fit.player_time[None],
                        fit.player[None],fit.event.post.time[None],PH,hz,np.array([1/hz]))
                    np.testing.assert_allclose(match[0],pos,atol=1e-7,rtol=0)
                    assert hits==nums[0]
                mses.append(mse)
                details.append(dict(test=tag,hz=hz,phase=phase,frame=f,actor=fit.event.actor,fast=f in fast,
                    mode=mode,mass_ratio=ratio,radius=radius,e=elasticity,hits=hits,first_ms=None if first is None else first*1000,
                    rmse_px=sqrt(mse)))
            scores[f]=np.mean(mses)
        for label in ('all','fast'):
            a=np.array([v for f,v in scores.items() if label=='all' or f in fast])
            metrics.append(dict(test=tag,hz=hz,sample=label,n=len(a),rms=sqrt(a.mean()),
                    median=np.median(np.sqrt(a)),dribble=sqrt(scores[3378])))
        return scores
    def compare(tag,a,b):
        for label in ('all','fast'):
            ids=sorted(f for f in a.keys() & b.keys() if label=='all' or f in fast)
            tests.append(paired(tag,label,ids,np.array([a[f] for f in ids]),np.array([b[f] for f in ids])))
    hzlist=[30,60,90,120,240]
    base={hz:trial('default',hz) for hz in hzlist}
    phases=(.25,.5,.75,1.)
    for hz in [30,90,120,240]:
        compare(f'{hz}-60',base[60],base[hz])
    for name,args in [('phase',dict(phases=phases)),('half',dict(phases=(.5,))),
                      ('raw',dict(adjusted=False)),('small',dict(radius=44.8)),('big',dict(radius=45.8)),
                      *[(key,dict(mode=key)) for key in ['crossing','after','single','once','inelastic_repeat']]]:
        a,b=[trial(name,hz,**args) for hz in (60,120)]
        compare(name+'_120-60',a,b)
        for hz,row in [(60,a),(120,b)]:
            compare(name+'_'+str(hz),base[hz],row)
    for hz in (60,120):
        for ratio in [1,1.25,1.5,1.75,2.,2.25,2.5,3.,4.]:
            trial(f'mass_{ratio:g}',hz,phases=phases,ratio=ratio)
        for ratio in [1.5,2.5,3.]:
            same=trial(f'equiv_{ratio:g}',hz,ratio=ratio,elasticity=(1+.3)*2/3*(1+ratio)/ratio-1)
            np.testing.assert_allclose(list(same.values()),list(base[hz].values()),atol=1e-7,rtol=0)
    # Same absolute tick origin for a nested 60/120 grid (two fine steps per coarse one).
    coarse=np.arange(1,33)/32
    fine=((np.arange(1,33)-1)%16+1)/16
    reference_grid={}
    for mode in ('base','crossing'):
        for radius in (44.8,45.5,45.8):
            tag=f'grid_{mode}_{radius}'
            values=[]
            for hz,grid in ((60,coarse),(120,fine)):
                values.append(trial(tag,hz,grid,mode=mode,radius=radius))
            compare(tag,*values)
            if mode=='base':
                reference_grid[radius]=values
            else:
                for i,hz in enumerate((60,120)):
                    compare(f'within_{hz}_{radius}',reference_grid[radius][i],values[i])
    for hz in (60,120):
        for mode in ('crossing','base'):
            tag=f'no12602_{mode}_{hz}'
            cur={r['frame']:r['rmse_px']**2 for r in details
                 if r['hz']==hz and r['test']==('default' if mode=='base' else mode)
                 and r['frame']!=12602}
            if hz!=60 or mode!='base':
                compare(tag,base[60],cur)
    save('events',details)
    save('summary',metrics)
    save('paired',tests)

if __name__=='__main__':
    run()
