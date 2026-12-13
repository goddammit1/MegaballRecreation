"""Compare discrete launch impulses on the same player-adjacent ball trajectories."""
from accel_fit import *
from scipy.optimize import minimize_scalar
def launches(series):
    near={}
    for k,rows in series.items():
        if k:
            for n,t,x,y,d,_ in rows:
                if d<66:near[t]=True
    for z in segments(series[0]):
        p=z[:,2:4]
        if len(p)<24:continue
        delta=norm(p[6:]-2*p[3:-3]+p[:-6],axis=1)/3
        used=[]
        for i in np.argsort(-delta)+3:
            if delta[i-3]<4:break
            if i<8 or i+13>=len(z) or any(abs(i-j)<10 for j in used):continue
            w=p[i-8:i+14]
            if (abs(w)>[776,364]).any() or norm(np.diff(w,axis=0),axis=1).max()>23:continue
            t=int(z[i,1])
            if not any(j in near for j in range(t-2,t+3)):continue
            a,e=line(w[:7]);b,h=line(w[-10:])
            if norm(b-a)<5 or norm(b)<5 or max(e,h)>2.25:continue
            used.append(i)
            yield int(z[i,0]),w
def fit_ball(series, output=here):
    cases=list(launches(series))
    observed={n:tick for n,tick,*_ in series[0]}
    ts=set(observed.values())
    complete=np.array([n in observed and all(observed[n]+j in ts for j in range(-2,3)) for n,_ in cases])
    p=np.stack([w-w[8] for n,w in cases])
    time=np.arange(-8,14)
    def path(t,k=1.33):return -np.expm1(-k*t/60)*60/k
    # Compare one-tick impulse against an impulse spread over neighbouring ticks.
    losses=[];centres=[]
    offsets=np.arange(-2,2.01,.125)
    weights=list(np.arange(0,.501,.01))
    for w in weights:
        y=[]
        for phase in offsets:
            t=time-phase
            h=sum(c*path(np.maximum(0,t+j)) for c,j in [(w,-1),(1-2*w,0),(w,1)])
            design=np.column_stack([np.ones(len(t)),path(t),h])
            residual=(np.eye(len(t))-design@np.linalg.pinv(design))@p
            y.append(np.mean((residual**2).sum(2),1))
        losses.append(np.min(y,0));centres.append(offsets[np.argmin(y,0)])
    loss=np.array(losses)
    keep=(loss.min(0)<2.25**2)&(abs(centres[0])<2)
    loss=loss[:,keep];p=p[keep];phase=np.array(centres)[0,keep]
    assert len(p)
    fitted=loss.mean(1).argmin()
    best=np.array(weights)[(loss.sum(1,keepdims=True)-loss).argmin(0)]
    print('launch',len(p),len(cases),weights[fitted],np.quantile(best,[0,.5,1]),np.sqrt(loss.mean(1)[[0,15,fitted]]))
    # Fit damping on the post-contact samples only, with a free initial position and speed.
    def damp(k):
        q=p[:,10:]
        design=np.column_stack([np.ones(12),path(np.arange(12),k)])
        residual=(np.eye(12)-design@np.linalg.pinv(design))@q
        return (residual**2).sum((1,2))
    print('damping',minimize_scalar(lambda k:damp(k).mean(),bounds=(.05,4),method='bounded').x)
    measures=[]
    for n,a,dt in zip(np.array([n for n,_ in cases])[keep],p,phase):
        tt=np.arange(-8,14)-dt
        z=np.stack([np.interp(np.arange(13),tt,col)for col in a.T],axis=1)
        measures.append([n,dt,*[norm(z[j]-z[j-3])*20/W for j in (3,6,12)]])
    print('vel',np.median(measures,0))
    df=pd.DataFrame(measures,columns='frame offset v50 v100 v200'.split())
    df['error_raw']=np.sqrt(loss[0]);df['error_live']=np.sqrt(loss[15])
    # A single maximum in the change of velocity requires 1-2w >= w.
    # Limit the adjustment to one third. This is a visual kernel, not extra force.
    ix=loss[np.array(weights)<=1/3].mean(1).argmin()
    df['error_new']=np.sqrt(loss[ix])
    # Infer incoming/outgoing velocities away from the contact and replay with
    # a one-frame visual correction at the measured transition.
    predicted=[]
    for a,dt in zip(p,phase):
        tt=time-dt
        design=np.column_stack([np.ones(len(tt)),path(tt),path(np.maximum(0,tt))])
        use=abs(tt)>2
        origin,pre,jump=np.linalg.lstsq(design[use],a[use],rcond=None)[0]
        u=np.arange(13)
        xy=origin+path(u)[:,None]*(pre+jump)
        delta=path(-1)*pre+path(1)*(pre+jump)
        line=[]
        for weight in (.15,weights[ix]):
            y=xy.copy()
            y[0]+=delta*min(weight,4/max(1e-8,norm(delta)))
            line.extend(norm(y[j]-y[j-3])*20/W for j in (3,6,12))
        predicted.append(line)
    df[['old50','old100','old200','new50','new100','new200']]=predicted
    print('replay',np.median(predicted,0),[np.mean(abs(df[k+'50']-df.v50))for k in ['old','new']])
    print('bounded',weights[ix],np.sqrt(loss[ix].mean()))
    for region in [df.frame.between(2760,13080),~df.frame.between(2760,13080)]:
        print(len(df[region]),np.sqrt(loss[[0,15,ix]][:,region].mean(1)))
    mask=complete[keep]
    print('complete',mask.sum(),weights[loss[:,mask].mean(1).argmin()],np.sqrt(loss[[0,15,ix]][:,mask].mean(1)))
    df['complete']=mask
    import json
    (output/'accel_launch.json').write_text(json.dumps(dict(weight=weights[ix],events=len(p)),indent=2)+'\n')
    df.to_csv(output/'accel_ball.csv',index=False,float_format='%.5f')
if __name__=='__main__':fit_ball(tracks())
