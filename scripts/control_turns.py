"""Profile direct, diagonal and coast transitions on the same samples."""
from control_data import *
from scipy.optimize import minimize_scalar
def compare(item):
    _,frame,kind,a,b,turn,f,t,p,v,w=item
    # Fit the interval of intermediate input in integer ticks.
    def predict(start,length,middle):
        first=np.maximum(0,(t-start)/60)
        second=np.maximum(0,(t-start-length)/60)
        hold=first-second
        rate=10 if norm(middle)==0 else 16
        end=middle+(v-middle)*np.exp(-rate*length/60)
        at=(t/60-first)[:,None]*v+hold[:,None]*middle
        at+=(-np.expm1(-rate*hold)/rate)[:,None]*(v-middle)
        at+=second[:,None]*w+(-np.expm1(-16*second)/16)[:,None]*(end-w)
        return at*W
    out=dict(frame=frame)
    for name in ['direct','coast','diagonal']:
        mid=v/a+w/b
        mid=mid/norm(mid)*(a+b)/2 if name=='diagonal' else v*0
        def fit(length):
            def loss(start):
                err=p-predict(start,length,mid)
                return np.mean(np.sum((err-err.mean(0))**2,axis=1))
            result=minimize_scalar(loss,bounds=(-13,5),method='bounded')
            return np.sqrt(result.fun),length,result.x
        val,length,on=min(fit(l) for l in (range(1,13) if name!='direct' else [0]))
        out[name]=val;out[name+'_ticks']=length
    return out
def straight():
    for item in events(tracks(near_limit=200)):
        _,i,kind,a,b,_,f,t,p,v,w=item
        if kind not in ('up','down'):continue
        side=np.ptp(p@np.array([-v[1],v[0]])/a)
        if side>4:continue
        # Both speed levels fixed independently of the transition.
        v0,v1=(.108,.154) if kind=='up' else (.154,.108)
        s=p@v/a
        def fit(k):
            def loss(on):
                z=np.maximum(t-on,0)/60
                q=v0*t/60+(v1-v0)*(z+np.expm1(-k*z)/k)
                return np.std(s-W*q)
            return minimize_scalar(loss,bounds=(-13,9),method='bounded').fun
        yield dict(frame=i,kind=kind,cross_px=side,incoming=a,outgoing=b,
                   **{'k'+str(k):fit(k) for k in (10,16,24,40,100000)})
if __name__=='__main__':
    turns=pd.DataFrame([compare(e) for e in events(tracks()) if e[2]=='90'])
    speeds=pd.DataFrame(straight())
    for name,df in [('turns',turns),('sprint',speeds)]:
        df.to_csv(D/f'control_{name}.csv',index=False)
        print(df.round(3).to_string(index=False))
