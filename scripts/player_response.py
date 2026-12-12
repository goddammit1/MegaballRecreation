"""Estimate player recoil using existing approach and rebound windows, with no friction fit."""
from pathlib import Path
import csv
from collections import defaultdict
import numpy as np
from replay_ball_physics import fit_flight

ROOT=Path(__file__).resolve().parents[1]
W=1629.5
K=1.33

def design(t,rate):
    # Independent constant accelerations, or constant target velocities either side.
    # Position is continuous, the speed jump is the final column.
    if not rate:
        q=t*t/2
        response=t
    else:
        response=-np.expm1(-rate*t)/rate
        q=t-response
    return np.column_stack((np.ones(len(t)),response,q*(t<0),q*(t>=0),response*(t>=0)))

def study(frame,rows,clock,rate,trim):
    pre=[r for r in rows if r['fit_window']=='approach'][trim:]
    post=[r for r in rows if r['fit_window']=='rebound']
    if trim: post=post[:-trim]
    selected=pre+post
    t=np.array([float(r['elapsed_adjusted_from_anchor_s']) if clock=='adjusted'
                else (int(r['frame_0_based'])-frame)/60 for r in selected])
    ball,player=[np.array([[float(r[key+'_'+a+'_field']) for a in 'xy'] for r in selected])*W
                 for key in ('ball','player')]
    split=len(pre)
    left,right=[fit_flight(t[s],ball[s],K,0)[0] for s in (slice(split),slice(split,None))]
    gap=right.position-left.position
    jump=right.velocity-left.velocity
    u=-gap@jump/(jump@jump)
    phase=-np.log1p(-K*u)/K
    if not t[split-1]<=phase<=t[split]:
        return None
    impact=left.position+u*left.velocity
    A=design(t-phase,rate)
    coef=np.linalg.lstsq(A,player,rcond=None)[0]
    offset=impact-coef[0]
    n=offset/np.linalg.norm(offset)
    delta=jump@ n*np.exp(-K*phase)
    if delta<=0:return None
    def error(kind):
        # Drop a contiguous pair per side, predict those player coordinates.
        # Only the ball fit is shared. Re-estimate the player center on the retained rows.
        pred=np.zeros_like(t)
        for indices in (np.arange(split),np.arange(split,len(t))):
            for block in np.array_split(indices,(len(indices)+1)//2):
                use=~np.isin(np.arange(len(t)),block)
                model=A if kind=='free' else A[:,:-1]
                center=np.linalg.lstsq(A[use],player[use],rcond=None)[0][0]
                axis=impact-center
                axis/=np.linalg.norm(axis)
                target=player@axis
                local_jump=jump@axis*np.exp(-K*phase)
                extra=-.5*local_jump*A[:,-1] if kind=='fixed' else np.zeros_like(t)
                beta=np.linalg.lstsq(model[use],(target-extra)[use],rcond=None)[0]
                pred[block]=model[block]@beta+extra[block]-target[block]
        return np.mean(pred**2)**.5
    dv=coef[-1]@n
    approach=(coef[1]-left.velocity*np.exp(-K*phase))@n
    return dict(frame=frame,actor=selected[0]['player'],clock=clock,rate=rate,trim=trim,
                ms=phase*1000,dist_px=np.linalg.norm(offset),gap_px=np.linalg.norm(gap+jump*u),
                ball_jump=delta/W,player_jump=dv/W,ratio=-dv/delta,
                restitution=(delta-dv)/approach-1 if approach>0 else None,
                smooth_px=error('smooth'),fixed_px=error('fixed'),free_px=error('free'))

if __name__=='__main__':
    windows=defaultdict(list)
    with (ROOT/'data/megaball_passive_contact_samples.csv').open() as f:
        for r in csv.DictReader(f):
            windows[int(r['contact_anchor_frame_0_based'])].append(r)
    results=[]
    for frame,rows in windows.items():
        for clock in ('adjusted','video'):
            for rate in (0,10,16):
                for trim in (0,1):
                    result=study(frame,rows,clock,rate,trim)
                    if result:
                        results.append(result)
    with (ROOT/'data/player_response.csv').open('w',newline='') as f:
        w=csv.DictWriter(f,fieldnames=results[0],lineterminator='\n')
        w.writeheader()
        w.writerows(results)
