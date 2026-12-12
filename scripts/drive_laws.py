"""Compare drive laws with identical timing searches and 60 Hz transport."""
from control_data import D,W,events,tracks,norm,angle,np,pd
from fit_akashi_motion import load_episodes
from control_turns import straight

# Each active law has one parameter. Coasting is fixed independently.
grids={'v1':np.array([16.]),'target':np.arange(6,40.01,.25),'drag_cap':np.arange(.154,.301,.001),
       'force_cap':np.arange(.5,4.01,.025)}

def update(speed,direction,cap,law,value):
    if law in ('target','v1'):
        return speed+(direction*cap-speed)*(-np.expm1(-value/60))
    if law=='drag_cap':
        v=speed+(direction*value-speed)*(-np.expm1(-10/60))
    else:
        v=speed+direction*value/60
    return v*np.minimum(1,cap/np.maximum(np.abs(v),1e-12))

def curves(law,e,transport='trap'):
    vals=grids[law]
    lo,hi=np.array(e.switch_bounds)*60
    on=np.linspace(lo,hi,round(4*(hi-lo))+1)
    elapsed=np.maximum(0,e.time[None,:]*60-on[:,None])
    v=np.full_like(vals,e.incoming_speed/W)
    s=[v*0]
    for j in range(int(elapsed.max())+1):
        nv=update(v,1,e.target_speed/W,law,vals)
        s.append(s[-1]+(nv if transport=='end' else (v+nv)/2)*W/60)
        v=nv
    s=np.array(s)
    i=np.floor(elapsed).astype(int)
    pred=s[i]+(s[i+1]-s[i])*(elapsed-i)[:,:,None]
    pred+=(e.time-elapsed/60)[:,:,None]*e.incoming_speed
    return np.mean((pred-e.position[None,:,None])**2,axis=1).min(axis=0)

def calibrate():
    out=[];params={}
    for clock in ('adjusted','video'):
        active=[e for e in load_episodes(clock=='adjusted') if e.kind!='stop']
        n=np.array([len(e.time) for e in active])
        for method in ('trap','end'):
            for law,g in grids.items():
                mse=np.array([curves(law,e,method) for e in active])
                total=n@mse
                params[clock,method,law]=g[total.argmin()]
                for j,e in enumerate(active):
                    ix=(total-n[j]*mse[j]).argmin()
                    out.append(dict(clock=clock,method=method,law=law,frame=e.anchor,kind=e.kind,
                      n=n[j],shared=g[total.argmin()],without=g[ix],rmse=np.sqrt(mse[j,ix])))
    return params,pd.DataFrame(out)

def unit(v,snap):
    a=angle(v)*np.pi/180
    return np.exp(1j*(round(a*4/np.pi)*np.pi/4 if snap else a))

def compare(item,law,value,method,snap,hidden):
    _,frame,kind,a,b,_,f,t,p,v,w=item
    s0=.154 if a>.132 else .108
    s1=.154 if b>.132 else .108
    u0,u1=unit(v,snap),unit(w,snap)
    # Anchor on the observed approach. Switch times are on a quarter-tick grid.
    vin=complex(*v)
    if kind=='90':
        mid=(u0+u1)/abs(u0+u1)
        options=[('direct',0,0,0)]
        for n in range(1,13):
            options.append(('pause',n,0,0))
            for cap in sorted({s0,s1}):options.append(('diagonal',n,mid,cap))
    elif kind=='180':
        options=[('direct',0,0,0)]+[('pause',n,0,0) for n in range(1,13)]
    else:
        vin=u0*s0
        u1=u0
        options=[('direct',0,0,0)]
    lo,hi=(-13,9) if kind=='down' else (-13,5)
    on=np.arange(lo,hi+.01,.25)
    length=np.array([o[1] for o in options])
    middle=np.array([o[2] for o in options],complex)
    caps=np.array([o[3] for o in options])
    vel=np.full(len(options),vin)
    pos=[vel*0]
    for j in range(int(t.max())-lo+1):
        drive=np.where(j<length,middle,u1)
        cap=np.where(j<length,caps,s1)
        nv=np.where(drive==0,vel*np.exp(-10/60),update(vel,drive,cap,law,value))
        pos.append(pos[-1]+(nv if method=='end' else (vel+nv)/2)*W/60)
        vel=nv
    pos=np.array(pos)
    z=p[:,0]+1j*p[:,1]
    elapsed=np.maximum(t[None,:]-on[:,None],0)
    idx=elapsed.astype(int)
    pred=pos[idx]+(pos[idx+1]-pos[idx])*(elapsed-idx)[:,:,None]
    pred+=(t-elapsed)[:,:,None]*vin*W/60
    test=(abs(t)<=3) if hidden else np.ones(len(t),bool)
    train=~test if hidden else test
    err=pred-z[None,:,None]
    err-=err[:,train,:].mean(1,keepdims=True)
    loss=np.mean(abs(err[:,train,:])**2,axis=1)
    i,j=np.unravel_index(loss.argmin(),loss.shape)
    return dict(frame=frame,kind=kind,law=law,value=value,method=method,snap=snap,
                hidden=hidden,mode=options[j][0],ticks=length[j],onset=on[i],
                rmse=np.sqrt(np.mean(abs(err[i,test,j])**2)),train=np.sqrt(loss[i,j]))
def main():
    params,cal=calibrate()
    cal.to_csv(D/'drive_calibration.csv',index=False)
    print(cal.groupby(['clock','method','law','kind'])[['rmse','n']].apply(lambda g:np.sqrt(np.average(g.rmse**2,weights=g.n))).unstack().round(3))
    print(params)
    chosen=[e for e in events(tracks()) if e[2] in ('90','180')]
    down={r['frame'] for r in straight() if r['kind']=='down'}
    chosen.extend(e for e in events(tracks(near_limit=200)) if e[1] in down)
    rows=[]
    for item in chosen:
        for method in ['trap','end']:
            for law in grids:
                val=params['adjusted',method,law]
                for snap in [True,False]:
                    for hidden in [True,False]:
                        rows.append(compare(item,law,val,method,snap,hidden))
    df=pd.DataFrame(rows)
    df.to_csv(D/'drive_comparison.csv',index=False)
    print(df.groupby(['method','snap','hidden','kind','law']).rmse.agg(lambda r:np.sqrt(np.mean(r**2))).unstack().round(3).to_string())
if __name__=='__main__':main()
