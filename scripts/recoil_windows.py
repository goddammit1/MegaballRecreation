"""Hold ball fits fixed while varying player sampling for two Strdzh contacts."""
from player_response import ROOT, W, K, design, fit_flight, study
import csv
import numpy as np

def audit(frame,rows,clock):
    t=np.array([float(r['elapsed_adjusted_from_anchor_s']) if clock=='adjusted'
                else (int(r['frame_0_based'])-frame)/60 for r in rows])
    ball,player=[np.array([[float(r[key+'_'+a+'_field']) for a in 'xy'] for r in rows])*W
                 for key in ('ball','player')]
    mask=lambda label:np.array([r['fit_window']==label for r in rows])
    pre,post=mask('approach'),mask('rebound')
    left,right=[fit_flight(t[s],ball[s],K,0)[0] for s in (pre,post)]
    gap=right.position-left.position
    jump=right.velocity-left.velocity
    u=-gap@jump/(jump@jump)
    phase=-np.log1p(-K*u)/K
    impact=left.position+u*left.velocity
    marked=pre|post
    full=(t>=t[marked].min())&(t<=t[marked].max())
    def unique(mask):
        idx=np.flatnonzero(mask)
        keep=mask.copy()
        keep[idx[1:]]=np.diff(t[idx])>1e-6
        return keep
    windows={'marked':marked,'marked_unique':unique(marked),'full':full,'full_unique':unique(full)}
    for ms in (100,125,150,175,200):
        windows[str(ms)+'ms']=unique(abs(t-phase)<=ms/1000)
    for name,keep in windows.items():
        X=design(t[keep]-phase,0)
        coef=np.linalg.lstsq(X,player[keep],rcond=None)[0]
        axis=impact-coef[0]
        axis/=np.linalg.norm(axis)
        dp=coef[-1]@axis
        db=jump@axis*np.exp(-K*phase)
        ratio=-dp/db
        if name=='marked':
            assert abs(ratio-study(frame,rows,clock,0,0)['ratio'])<1e-8
        yield dict(frame=frame,clock=clock,window=name,n=sum(keep),player_jump=dp/W,
                   ball_jump=db/W,ratio=ratio,first=rows[np.flatnonzero(keep)[0]]['frame_0_based'],
                   last=rows[np.flatnonzero(keep)[-1]]['frame_0_based'])

if __name__=='__main__':
    with (ROOT/'data/megaball_passive_contact_samples.csv').open() as f:
        rows=list(csv.DictReader(f))
    out=[r for frame in (11944,12602) for clock in ('adjusted','video')
         for r in audit(frame,[a for a in rows if int(a['contact_anchor_frame_0_based'])==frame],clock)]
    with (ROOT/'data/recoil_windows.csv').open('w',newline='') as f:
        writer=csv.DictWriter(f,fieldnames=out[0],lineterminator='\n')
        writer.writeheader()
        writer.writerows(out)
