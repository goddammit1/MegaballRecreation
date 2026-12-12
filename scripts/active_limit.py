"""Profile speed at first visible post-kick state using only outgoing positions."""
from active_kick import D,np,pd,norm,rms

def profile():
    a=pd.read_csv(D/'megaball_kick_motion_samples.csv')
    for frame,g in a.groupby('kick_frame_0_based'):
        post=g[g.frame_0_based>=frame]
        for clock in ('estimated_time_s','video_time_s'):
            sub=post.drop_duplicates(clock)
            for label,h in [('all',post),('unique',sub),('late',sub.iloc[2:]),('early',post.iloc[:16])]:
                t=h[clock].values-post[clock].iloc[0]
                p=h[['ball_x_field','ball_y_field']].values
                for k in [1.2,1.3,1.33,1.36,1.45]:
                    u=-np.expm1(-k*t)/k
                    # Intercept eliminated by centering. Isotropic regression makes
                    # the constrained least-squares velocity a radial projection.
                    x=u-u.mean()
                    y=p-p.mean(0)
                    v=x@y/(x@x)
                    for cap in [.35,.4,.42,.44,.45,.46,.47,.48,.49,.5,np.inf]:
                        b=v*min(1,cap/norm(v))
                        yield dict(frame=frame,actor=g.actor.iloc[0],clock=clock,window=label,
                                   n=len(t),k=k,cap=cap,speed=norm(v),
                                   rmse=rms(norm(y-x[:,None]*b))*1629.5,
                                   dt=t[-1]-t[0],distance=norm(p[-1]-p[0])*1629.5,
                                   chord_speed=norm(p[-1]-p[0])/(u[-1]-u[0]))
if __name__=='__main__':
    # Cross-check the 29 internal frame intervals against the separate control clock.
    motion=pd.read_csv(D/'megaball_kick_motion_samples.csv').set_index('frame_0_based')
    s=pd.read_csv(D/'control_clock.csv',index_col='frame').change
    r=s/s.rolling(11,center=True,min_periods=1).median().clip(lower=500)
    t=pd.Series(np.where(r<.23,0,np.where(r>1.53,2,1)),index=r.index)
    assert np.array_equal(t.loc[8983:9011],motion.loc[8983:9011].estimated_steps_from_previous)
    a=pd.DataFrame(profile())
    a.to_csv(D/'active_limit.csv',index=False)
    s=a.query("frame==8982 and clock=='estimated_time_s'")
    print(s.query("window=='all' and k==1.33").round(4).to_string(index=False))
    print(s[s.cap==np.inf].pivot(index='k',columns='window',values='speed').round(4))
