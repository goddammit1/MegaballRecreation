"""Non-spinning disc diagnostics. Run from repository root with NumPy and SciPy."""
import csv
from dataclasses import replace
import numpy as np
from scipy.stats import t as student
from check_ball_events import collect_events, EventFit, read_groups, flight_time
from replay_ball_physics import Physics, ROOT, fit_flight, FPS
from calibrate_ball_events import player_at, contact_change, repeat_contacts

DATA = ROOT/'data'
MU = np.linspace(0, .5, 501)
PH = Physics(end_wall_bounce=.68)
W = PH.width


def write(name, rows):
    with (DATA/('friction_'+name+'.csv')).open('w',newline='') as f:
        out=csv.DictWriter(f,fieldnames=rows[0],lineterminator='\n')
        out.writeheader()
        out.writerows(rows)


def wall_windows(adjusted, sides_only=False):
    for frame,event in collect_events(adjusted,quiet=True):
        if event and event.kind=='wall' and not (sides_only and event.actor=='right'):
            yield frame,'marked',event.actor,event.pre.time,event.pre.ball,event.post.time,event.post.ball,event.high/2
    rows=read_groups('megaball_wall_bounce_samples.csv','closest_frame_0_based')[4339]
    clock='estimated_time_s' if adjusted else 'video_time_s'
    anchor=next(float(r[clock]) for r in rows if r['frame_0_based']=='4339')
    def part(label):
        group=[r for r in rows if r['sample_segment']==label]
        return (np.array([float(r[clock])-anchor for r in group]),
                np.array([[float(r['x_field'])*W,PH.height/2-float(r['inward_from_painted_line_field'])*W] for r in group]))
    yield 4339,'short','bottom',*part('approach'),*part('rebound'),0.
    # Additional 30 fps windows. Freeze IDs across clock/damping checks.
    for name,ids in [('megaball_referee_kick_scan',[3806,6420,9672,10854]),
                     ('impulse_scan',[20588,21294,21516])]:
        grouped=read_groups(name+'.csv','frame')
        if sides_only and name=='megaball_referee_kick_scan':
            ids=ids+[6472,7488]
        for frame in ids:
            z=np.array([[float(grouped[i][0]['ball_'+a]) for a in 'xy']
                        for i in range(frame-12,frame+13,2)])
            time=np.arange(-6,7)/30
            yield frame,'scan','top' if z[6,1]<0 else 'bottom',time[:6],z[:6],time[7:],z[7:],0.


def walls(adjusted=True,k=1.33,sides_only=False):
    rows=[]
    errors=[]
    for f,source,side,t,x,s,y,phase in wall_windows(adjusted,sides_only):
        j=int(side in ('right','left'))
        before,r1=fit_flight(t,x,k,phase)
        after,r2=fit_flight(s,y,k,phase)
        vt=before.velocity[j]/W
        vn=abs(before.velocity[1-j])/W
        out=after.velocity[j]/W
        impulse=vn*(1+(.68 if j else .77))
        rows.append(dict(frame=f,source=source,side=side,vt=vt,vn=vn,out=out,delta=out-vt,
                         loss=np.sign(vt)*(vt-out),Jn=impulse,pre_px=r1,post_px=r2))
        # Predict only the tangential coordinate. Phase fixed without post-fit optimization.
        held=s>phase+.071
        assert held.sum()>=2
        dist=flight_time(s[held]-phase,k)
        def mse(factor):
            speed=np.sign(vt)*np.maximum(0,abs(vt)*factor-MU*impulse)
            pred=before.position[j]+W*speed[:,None]*dist
            return np.mean((pred-y[held,j])**2,axis=1)
        errors.append([mse(1.),mse(.98),mse(np.exp(-k/60))])
    assert len(set(r['frame'] for r in rows))==len(rows)==24
    return rows,np.array(errors).transpose(1,0,2)


def cluster_ids(frames):
    order=np.argsort(frames)
    return np.cumsum(np.r_[0,np.diff(np.array(frames)[order])>120])[np.argsort(order)]


def regress(rows,tag):
    a,b,c,y=np.array([[abs(r['vt']),r['vn'],r['Jn'],r['loss']] for r in rows]).T
    groups=cluster_ids([r['frame'] for r in rows])
    out=[]
    for name,cols in [('vt',[a]),('vn',[b]),('Jn',[c]),('vt+vn',[a,b]),('vt+Jn',[a,c])]:
        X=np.array(cols).T
        beta=np.linalg.lstsq(X,y,rcond=None)[0]
        residual=y-X@beta
        clusters=np.unique(groups)
        G=len(clusters)
        sums=np.array([X[groups==g].T@residual[groups==g] for g in clusters])
        inv=np.linalg.inv(X.T@X)
        cov=inv@sums.T@sums@inv*G/(G-1)*(len(y)-1)/(len(y)-len(cols))
        se=np.sqrt(np.diag(cov))
        pred=np.zeros_like(y)
        for g in clusters:
            test=groups==g
            pred[test]=X[test]@np.linalg.lstsq(X[~test],y[~test],rcond=None)[0]
        for col,val,err in zip(name.split('+'),beta,se):
            out.append(dict(sample=tag,n=len(y),clusters=G,model=name,term=col,estimate=val,se=err,
                upper95=val+student.ppf(.95,G-1)*err,rmse=np.mean(residual**2)**.5,
                cv_rmse=np.mean((pred-y)**2)**.5))
    return out


def rough_contacts(origin, velocity, clocks, players, observations, physics, hz, first_step, mu, speed_offset=0):
    # Physics steps use their own clock. Observation times never insert steps.
    position, velocity = origin.copy(), velocity.copy()
    now = np.zeros(len(origin))
    next_step = first_step.copy()
    radius = physics.ball_radius + physics.player_radius
    positions = []
    counts = np.zeros(len(origin), dtype=int)
    last_distance = []
    for sample in observations.T:
        while np.any(next_step <= sample + 1e-10):
            step = next_step <= sample + 1e-10
            when = np.where(step, next_step, now)
            elapsed = (when - now)[:, None]
            position += velocity * flight_time(elapsed, physics.damping)
            velocity *= np.exp(-physics.damping * elapsed)
            centers = player_at(when, clocks, players)
            past_centers = player_at(when - 2 / FPS, clocks, players)
            speeds = (centers - past_centers) * (FPS / 2) + speed_offset
            offset = position - centers
            distance = np.linalg.norm(offset, axis=1)
            normal = offset / np.maximum(distance[:, None], 1e-8)
            overlap = step & (distance < radius) & (distance > 1e-8)
            closing = np.sum((velocity - speeds) * normal, axis=1)
            change = contact_change(closing, physics)
            position[overlap] = centers[overlap] + radius * normal[overlap]
            tangent = np.column_stack((-normal[:, 1], normal[:, 0]))
            slip = np.sum((velocity - speeds) * tangent, axis=1)
            share = physics.ball_inverse_mass / (physics.ball_inverse_mass + physics.player_inverse_mass)
            drag = np.clip(share * slip, -mu * change, mu * change)
            velocity[overlap] -= drag[overlap, None] * tangent[overlap]
            velocity[overlap] += change[overlap, None] * normal[overlap]
            counts += overlap & (change > 1e-8)
            now = when
            next_step += step / hz
        predicted = position + velocity * flight_time((sample - now)[:, None], physics.damping)
        positions.append(predicted)
        last_distance.append(np.linalg.norm(predicted - player_at(sample, clocks, players), axis=1))
    return np.stack(positions, axis=1), counts, np.stack(last_distance, axis=1)


def players(hz=120, adjusted=True, radius=45.5, phase=1):
    ph=replace(PH,ball_radius=radius-PH.player_radius)
    rows=[]
    errors=[]
    for frame,event in collect_events(adjusted,quiet=True):
        if not event or event.kind!='contact':
            continue
        fit=EventFit(event,ph)
        mid=event.high/2
        slip=fit.impact(np.asarray(mid),fit.state.position,fit.state.velocity)[-1]/W
        args=[fit.state.position,fit.state.velocity,fit.player_time,fit.player,event.post.time]
        def batch(count):
            return [np.broadcast_to(z,(count,*z.shape)) for z in args]+[ph,hz,np.full(count,phase/hz)]
        pos,count,_=rough_contacts(*batch(len(MU)),MU)
        control=repeat_contacts(*batch(1))[0]
        np.testing.assert_allclose(pos[0],control[0],atol=1e-8,rtol=0)
        e=np.mean(np.sum((pos[:,~event.early]-event.post.ball[~event.early])**2,axis=2),axis=1)
        errors.append(e)
        rows.append(dict(frame=frame,actor=event.actor,slip=slip,n=len(event.post.time),held=sum(~event.early),
                         hits0=count[0],hits20=count[200],**{'px'+str(i):e[i]**.5 for i in [0,50,100,200,300,500]}))
    return rows,np.array(errors)


def predictive(nsim=1024, hz=120, sigma=2, jitter=.12, seed=0):
    """One draw per event and simulation; paired nuisance draws across mu."""
    from calibrate_ball_events import EventDraws, regress as flights
    grid=MU[::10]
    results=[]
    def record(label, projections):
        means=np.mean(projections,axis=0)
        for mu,dist in zip(grid,means):
            results.append(dict(sample=label,mu=mu,n=len(projections),nsim=nsim,hz=hz,
                         sigma=sigma,jitter=jitter,mean_px=np.mean(dist),q95_px=np.quantile(dist,.95),
                         tail=(1+np.sum(dist>=0))/(nsim+1)))
    players_all=[]
    fast=[]
    for f,event in collect_events(True,quiet=True):
        if not event or event.kind!='contact':
            continue
        fit=EventFit(event,PH)
        _,_,normal,slip=fit.impact(np.asarray(event.high/2),fit.state.position,fit.state.velocity)
        tangent=np.sign(slip)*np.array([-normal[1],normal[0]])
        draw=EventDraws(fit,nsim,f+seed)
        ts=draw.clocks(jitter)
        before,after=ts[:,:draw.split],ts[:,draw.split:]
        pos,vel,*_=flights(before,draw.ball_positions(sigma),0,PH.damping)
        actor=fit.player+draw.player_z[:,None,:]*.5
        errors=[]
        for mu in grid:
            prediction,*_=rough_contacts(pos,vel,ts,actor,after,PH,hz,draw.step_phase/hz,
                               mu,draw.player_speed_z*fit.player_velocity_sigma)
            diff=prediction+sigma*draw.observation_z-event.post.ball
            errors.append(np.mean(diff[:,~event.early]@tangent,axis=1))
        players_all.append(errors)
        if abs(slip/W)>=.08:
            fast.append(errors)
        if f==3378:
            record('3378',[errors])
    record('player',players_all)
    record('player_fast',fast)
    return results


def profiles(rows,errors,name,curves,summary):
    # Whole two-second groups are sampled together. This describes stability
    # of the empirical optimum, not confidence coverage for a physical law.
    ids=cluster_ids([r['frame'] for r in rows])
    g=len(np.unique(ids))
    sample=np.random.default_rng(413).multinomial(g,[1/g]*g,5000)
    weights=sample[:,ids]
    rmse=errors.mean(axis=0)**.5
    minima=MU[(weights@errors).argmin(axis=1)]
    loo=[MU[errors[ids!=i].mean(axis=0).argmin()] for i in range(g)]
    # Invert one-sided paired tests against mu=0, without selecting a new
    # comparator after looking at the data. A true minimizer of expected MSE
    # cannot have higher expected error than zero in a well-specified model.
    delta=errors-errors[:, :1]
    means=delta.mean(axis=0)
    score=np.array([(delta[ids==i]-means).sum(axis=0) for i in range(g)])
    se=np.sqrt((score**2).sum(axis=0)*g/(g-1))/len(rows)
    lower=means-student.ppf(.95,g-1)*se
    curves['lower_mse_'+name]=lower
    upper=MU[lower<=0].max()
    summary.append(dict(upper_grid95=upper,sample=name,n=len(rows),groups=g,best=MU[rmse.argmin()],
                        bootstrap_p95=np.quantile(minima,.95),loo_min=min(loo),loo_max=max(loo),
                        **{'px'+str(i):rmse[i] for i in (0,10,20,50,100,200,500)}))
    curves[name]=rmse


def run():
    curves={}
    summary=[]
    reg=[]
    for name,clock,k in [('base',True,1.33),('raw',False,1.33),('low',True,1.27),('high',True,1.39)]:
        rows,errors=walls(clock,k)
        reg+=regress(rows,name)
        profiles(rows,errors[0],'wall_'+name,curves,summary)
        if name=='base':
            write('walls',rows)
            for tag,predicate in [('marked',lambda r:r['source']=='marked'),
                                  ('side',lambda r:r['side']!='right'),
                                  ('fast',lambda r:abs(r['vt'])>=.08)]:
                mask=np.array([predicate(r) for r in rows])
                selected=[r for r in rows if predicate(r)]
                reg+=regress(selected,tag)
                profiles(selected,errors[0,mask],'wall_'+tag,curves,summary)
            profiles(rows,errors[1],'wall_098',curves,summary)
            profiles(rows,errors[2],'wall_step',curves,summary)
    extra,ex=walls(sides_only=True)
    write('sides24',extra)
    profiles(extra,ex[0],'wall_sides24',curves,summary)
    profiles(extra,ex[1],'wall_sides24_098',curves,summary)
    profiles(extra,ex[2],'wall_sides24_step',curves,summary)
    reg+=regress(extra,'sides24')
    for name,args in [('base',{}),('raw',dict(adjusted=False)),('60',dict(hz=60)),
                      ('240',dict(hz=240)),('small',dict(radius=44.8)),('big',dict(radius=45.8)),
                      ('half',dict(phase=.5))]:
        rows,errors=players(**args)
        profiles(rows,errors,'player_'+name,curves,summary)
        if name!='base':
            selected=np.array([abs(r['slip'])>=.08 for r in rows])
            profiles([r for r in rows if abs(r['slip'])>=.08],errors[selected],
                     'player_fast_'+name,curves,summary)
        if name=='base':
            write('players',rows)
            for row,err in zip(rows,errors):
                curves['f'+str(row['frame'])]=err**.5
            for tag,predicate in [('fast',lambda r:abs(r['slip'])>=.08),
                                  ('hit',lambda r:r['hits0']>0),
                                  ('fast_hit',lambda r:abs(r['slip'])>=.08 and r['hits0']>0)]:
                mask=np.array([predicate(r) for r in rows])
                profiles([r for r in rows if predicate(r)],errors[mask],'player_'+tag,curves,summary)
    from scipy.stats import nct
    power=[]
    for label in ('walls','sides24'):
        with (DATA/f'friction_{label}.csv').open() as stream:
            design=np.array([[abs(float(r['vt'])),float(r['Jn'])] for r in csv.DictReader(stream)])
        for noise in [.01,.011]:
            se=noise*np.sqrt(np.linalg.inv(design.T@design)[0,0])
            df=len(design)-2
            threshold=student.ppf(.975,df)
            shift=(1-np.exp(-1.33/60))/se
            prob=nct.sf(threshold,df,shift)+nct.cdf(-threshold,df,shift)
            power.append(dict(sample=label,noise=noise,se=se,power=prob))
    write('power',power)
    write('profile_summary',summary)
    write('regressions',reg)
    write('profiles',[dict(mu=mu,**{k:v[i] for k,v in curves.items()}) for i,mu in enumerate(MU)])


if __name__=='__main__':
    import sys
    run()
    if '--simulate' in sys.argv:
        for n,h,s,j in [(1024,120,2,.12),(512,60,2,.12),(512,120,1,.06),(512,120,3,.18)]:
            write(f'mc{h}_{s}',predictive(n,h,s,j))
