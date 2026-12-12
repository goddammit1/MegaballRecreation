"""Sensitivity to player transfer and to the frame used for the kick axis."""
from active_kick import D,np,pd,a,late,norm,vectors,subsets,rms

def transfer():
    for key,df in subsets(a).items():
        who='pre' if 'pre' in key else 'player'
        for beta in [-.25,0,.1,.25,.5,1.]:
            def resid(g):
                return vectors(g,'jump')-beta*vectors(g,who)
            def score(tr,te):
                return norm(resid(te)-[resid(tr)[:,0].mean(),0])
            errors=[score(df[df.source!=s],df[df.source==s]) for s in df.source.unique()]
            yield dict(sample=key,n=len(df),beta=beta,J=resid(df)[:,0].mean(),
                       rmse=rms(np.concatenate(errors)),late=rms(score(df,subsets(late)[key])))

def timing():
    data=pd.read_csv(D/'megaball_kick_motion_samples.csv')
    for frame,g in data.groupby('kick_frame_0_based'):
        for clock in ('estimated_time_s','video_time_s'):
            for length in (7,10,13):
                left=g[g.frame_0_based<frame].tail(length)
                right=g[g.frame_0_based>=frame].head(length)
                ref=left[clock].iloc[-1]
                def track(df,prefix):
                    return df[[prefix+'_x_field',prefix+'_y_field']].values
                def fit(df):
                    t=df[clock].values-ref
                    x=np.c_[np.ones(len(t)),-np.expm1(-1.33*t)/1.33]
                    return np.linalg.lstsq(x,track(df,'ball'),rcond=None)[0]
                x,v=fit(left);y,w=fit(right)
                player=np.polyfit(left[clock].values-ref,track(left,'player'),1)[0]
                # Intersection in damping-time coordinates, restricted to the frame gap.
                tmax=right[clock].iloc[0]-ref
                u=np.clip((x-y)@(w-v)/norm(w-v)**2,0,-np.expm1(-1.33*tmax)/1.33)
                dt=-np.log1p(-1.33*u)/1.33
                jump=(w-v)*np.exp(-1.33*dt)
                for mode in ['last','estimated','next']:
                    if mode=='last':
                        delta=track(left,'ball')[-1]-track(left,'player')[-1]
                    elif mode=='estimated':
                        delta=x+u*v-track(left,'player')[-1]-player*dt
                    else:
                        delta=track(right,'ball')[0]-track(right,'player')[0]
                    n=delta/norm(delta)
                    rot=np.array([n,[-n[1],n[0]]]).T
                    jn,jt=jump@rot
                    pn,pt=player@rot
                    yield dict(frame=frame,actor=g.actor.iloc[0],clock=clock,length=length,axis=mode,
                               phase_ms=dt*1000,gap_ms=tmax*1000,distance=norm(delta)*1629.5,
                               incoming=norm(v)*np.exp(-1.33*dt),outgoing=norm(w)*np.exp(-1.33*dt),
                               J=norm(jump),angle=np.degrees(np.arctan2(jt,jn)),
                               error=norm(jump-.334*n),jump_n=jn,jump_t=jt,player_n=pn,player_t=pt)
if __name__=='__main__':
    s=pd.DataFrame(transfer())
    t=pd.DataFrame(timing())
    s.to_csv(D/'active_transfer.csv',index=False)
    t.to_csv(D/'active_timing.csv',index=False)
    print(s.pivot(index='beta',columns='sample',values='rmse').round(4))
    print(t.groupby(['clock','length','axis']).agg({'error':rms,'angle':rms,'J':'mean'}).round(4))
    print(t.query("clock=='estimated_time_s' and length==10 and axis=='last'").round(4).to_string(index=False))
