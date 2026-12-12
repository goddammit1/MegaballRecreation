"""Pruned Viterbi for inertial control. Complex numbers represent (x,y) in pixels."""
from control_data import *
import itertools
def decode(t,obs,train,k=16,coast=10,width=96,penalty=5,diag=1):
    # For every history, position = initial_position + h*initial_velocity + q.
    # Fit these two nuisance terms recursively by centered least squares.
    dirs=np.exp(1j*np.arange(8)*np.pi/4)
    dirs[1::2]*=diag
    goals=np.r_[0,.108*dirs,.154*dirs]*W/60
    decay=np.exp(-np.r_[coast,np.full(16,k)]/60)
    data=dict(zip(t[train],obs[train]))
    prior=np.polyfit(t[train][:4],obs[train][:4],1)[0]
    state=np.array([[0,6,1,0,0,0,0,obs[0],.5,.5*prior,.5*abs(prior)**2,0]],complex)
    n=1
    paths=[]
    for tick in range(1,int(t[-1])+1):
        m=np.tile(np.arange(17),len(state))
        ix=np.repeat(np.arange(len(state)),17)
        last,age,d,h,v,q,mh,mq,hh,hq,qq,cost=state[ix].T
        switch=(m!=last)&(tick>1)
        cost=cost.real+switch*penalty*(1+np.maximum(0,6-age.real)/3)
        age=np.where(switch,1,age.real+1)
        d=d.real*decay[m];h=h.real+d
        v=goals[m]+(v-goals[m])*decay[m]
        q=q+v
        if tick in data:
            x=h-mh.real;y=data[tick]-q-mq
            c=n/(n+1)
            hh=hh.real+c*x*x;hq=hq+c*x*y;qq=qq.real+c*abs(y)**2
            n+=1
            mh=mh.real+x/n;mq=mq+y/n
        loss=cost+qq.real-abs(hq)**2/hh.real
        # Keep a survivor per mode plus globally competitive alternatives.
        keep=np.unique(np.r_[np.argmin(loss.reshape(-1,17),axis=0)*17+np.arange(17),
                            np.argpartition(loss,min(width,len(loss))-1)[:width]])
        paths.append((ix[keep],m[keep]))
        state=np.column_stack([a[keep] for a in (m,age,d,h,v,q,mh,mq,hh,hq,qq,cost)])
    idx=np.argmin(loss[keep])
    _,_,_,_,_,_,mh,mq,hh,hq,_,_=state[idx]
    seq=[]
    for ix,m in reversed(paths):
        seq.append(m[idx]);idx=ix[idx]
    seq=seq[::-1]
    v=hq/hh
    pred=[mq-mh*v]
    for m in seq:
        v=goals[m]+(v-goals[m])*decay[m]
        pred.append(pred[-1]+v)
    return np.array(pred)[t],seq

def windows():
    for f,t,p in tracks():
        j=0
        while j<len(t):
            m=(t>=t[j])&(t<=t[j]+26)
            if m.sum()>=16 and np.ptp(t[m])>=22:
                yield f[m],t[m]-t[j],p[m,0]+1j*p[m,1]
            j+=m.sum()
def run():
    for f,t,z in windows():
        for test,mask in [('block',(t>=10)&(t<=15)),('sparse',(np.arange(len(t))%4==2)&(t<t[-1]))]:
            if not mask.any():continue
            for name,kw in [('base',{}),('wide',dict(width=256)),('slow',dict(k=10)),('fast',dict(k=24)),('diagonal',dict(diag=np.sqrt(2))),('regular',dict(penalty=10))]:
                if test=='sparse' and name!='base':continue
                pred,seq=decode(t,z,~mask,**kw)
                linear=np.polyval(np.polyfit(t[~mask],z[~mask],1),t)
                interp=np.interp(t[mask],t[~mask],z[~mask])
                rmse=lambda x:np.sqrt(np.mean(abs(x)**2))
                yield dict(first=f[0],last=f[-1],ticks=t[-1],test=test,model=name,n=mask.sum(),
                           rmse=rmse(pred[mask]-z[mask]),linear=rmse(linear[mask]-z[mask]),
                           interp=rmse(interp-z[mask]),switches=np.count_nonzero(np.diff(seq)),
                           sequence=' '.join(f'{key}x{len(list(group))}' for key,group in itertools.groupby(seq)))
if __name__=='__main__':
    a=pd.DataFrame(run())
    a.to_csv(D/'control_validation.csv',index=False)
    print(a.groupby(['model','test']).agg({'rmse':['size','median',lambda r:np.sqrt(np.mean(r**2)),lambda r:(r<=1).mean()],'switches':'mean'}).to_string())
