"""Measure steady motion and fit single transitions before decoding keys."""
from control_data import *
from scipy.optimize import minimize_scalar
import fit_akashi_motion as old

def steady(tr):
    for f,t,p in tr:
        j=0
        while j<len(t):
            m=(t>=t[j])&(t<=t[j]+15)
            if m.sum()>=10 and np.ptp(t[m])>=14:
                v,e=line(t[m],p[m])
                s=norm(v)
                if e<1 and .088<s<.25:
                    ang=angle(v)%360
                    yield dict(frame=f[j],last=f[m][-1],speed=s,angle=ang,error=e,
                               offset=abs((ang+22.5)%45-22.5),diag=round(ang/45)%2,fast=s>.132)
                    j+=m.sum()
                    continue
            j+=1

def transition(item):
    err,frame,kind,a,b,turn,f,t,p,v,w=item
    # Compare like speeds, with no snapping of directions to a keyboard.
    target=w if kind!='stop' else np.zeros(2)
    if kind in ('up','down'):target=b*v/a
    if kind=='180':target=-b*v/a
    def score(k,arc=False):
        def mse(on):
            z=np.maximum(t-on,0)/60
            pred=t[:,None]/60*v+(z+np.expm1(-k*z)/k)[:,None]*(target-v)
            if arc:
                # Same heading evolution, interpolate scalar speed separately.
                h=z[:,None]*(np.arange(48)+.5)/48
                alpha=1-np.exp(-k*h)
                vec=v+alpha[:,:,None]*(target-v)
                speed=a+alpha*(b-a)
                pred=(t/60-z)[:,None]*v+z[:,None]*(vec*(speed/norm(vec,axis=2))[:,:,None]).mean(1)
            diff=p-W*pred
            return np.mean(np.sum((diff-diff.mean(0))**2,axis=1))
        res=minimize_scalar(mse,bounds=(-10,5),method='bounded')
        return res.fun,res.x
    k0=10 if kind=='stop' else 16
    k=minimize_scalar(lambda k:score(k)[0],bounds=(3,60),method='bounded').x
    mse,on=score(k0)
    arc=np.nan
    if kind=='90':
        ka=minimize_scalar(lambda k:score(k,True)[0],bounds=(3,60),method='bounded').x
        arc=np.sqrt(score(ka,True)[0])
    speeds=[]
    for i in range(-6,7):
        m=abs(t-i)<=2
        if m.sum()>=3 and np.ptp(t[m])>=3:
            u=line(t[m],p[m])[0]
            speeds.append((norm(u),i,u@v/a))
    low=min(speeds)[0] if speeds else np.nan
    zero=np.nan
    if kind=='180':
        for (_,l,x),(_,r,y) in zip(speeds,speeds[1:]):
            if x>0>=y:zero=l+x/(x-y)*(r-l)
    return dict(frame=frame,kind=kind,incoming=a,outgoing=b,angle=turn,
                dip=low/a,zero_tick=zero,onset_tick=on,zero_ms_from_fit=(zero-on)*1000/60,
                k_fit=k,rmse_fixed=np.sqrt(mse),rmse_fit=np.sqrt(score(k)[0]),rmse_arc=arc)
def calibration():
    for adjusted in [True,False]:
        ep=list(old.load_episodes(adjusted))
        for kind in ['run_start','stop','sprint_entry']:
            sub=[e for e in ep if e.kind==kind]
            fit=lambda s:old.fit_shared_parameter(s,'exponential')
            shared=fit(sub)
            for e in sub:
                k=fit([q for q in sub if q is not e])
                yield dict(adjusted=adjusted,kind=kind,anchor=e.anchor,k_shared=shared,k_without=k,
                           k_single=fit([e]),n=len(e.time),rmse_transfer=np.sqrt(old.fit_onset(e,'exponential',k)[0]))
if __name__=='__main__':
    tr=list(tracks())
    s=pd.DataFrame(steady(tr))
    print(len(tr),sum(len(f) for f,t,p in tr),s.groupby(['fast','diag']).speed.agg(['size','median']),s.offset.describe(),(s.offset<5).mean())
    e=pd.DataFrame(map(transition,events(tr)))
    print(e[e.kind!='stop'].round(3).to_string(index=False))
    cal=pd.DataFrame(calibration())
    print(cal.groupby(['adjusted','kind']).agg({'k_shared':'first','k_without':['min','max'],'k_single':'median','rmse_transfer':lambda r:np.sqrt(np.mean(r**2))}))
    for name,df in [('steady',s),('events',e),('calibration',cal)]:df.to_csv(D/f'control_{name}.csv',index=False)
