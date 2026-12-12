"""Fit jump of ball velocity across the independently detected HUD end."""
from pathlib import Path
import pandas as pd,numpy as np
D=Path(__file__).resolve().parents[1]/'data'
def estimate(g,h=5,k=1.33):
    # fit a shared origin at a variable time. Include h video intervals on each side.
    g=g.sort_values('dt').copy()
    for c in ('cx','cy'):
        g[c]=g[c].interpolate(limit_direction='both',limit=3)
    p=g[['x','y']].values-g[['cx','cy']].values
    dt=g.dt.values
    good=(g.score.values>.60)&np.isfinite(p).all(axis=1)
    results=[]
    center=2
    for i in range(center-5,center+5):
        mask=(dt>=center-h)&(dt<=center+h)&good
        if mask.sum()<2*h-1 or sum(mask&(dt<=i))<3 or sum(mask&(dt>i))<3:continue
        for frac in [0,.25,.5,.75]:
            t=(dt[mask]-i-frac)/25
            x=-np.expm1(-k*t)/k
            X=np.c_[np.ones(len(t)),x,np.maximum(0,x)]
            coeff=np.linalg.lstsq(X,p[mask],rcond=None)[0]
            err=np.sqrt(np.mean(np.sum((p[mask]-X@coeff)**2,axis=1)))
            pre,imp=coeff[1:]/1669.5
            v=pre+imp
            results.append((err,i+frac,np.linalg.norm(imp),np.linalg.norm(pre),np.linalg.norm(v),len(t)))
    if results:return min(results)
    return (np.nan,)*6
def analyze():
    for kind in ['charge','short']:
        path=D/f'kick_{kind}_tracks.csv'
        if not path.exists():continue
        for (src,end),g in pd.read_csv(path).groupby(['source','end']):
            r=g[g.dt==0].iloc[0]
            out=dict(source=src,end=end,peak=r.peak,kind=kind,dist=np.hypot(r.x-r.px,r.y-r.py),score=r.score)
            for h in [4,5,6,7,8]:
                stats=estimate(g,h)
                out.update({c+str(h):v for c,v in zip(['err','phase','J','in','out','n'],stats)})
            yield out
if __name__=='__main__':
    a=pd.DataFrame(analyze())
    a.to_csv(D/'kick_charge_fits.csv',index=False)
    print(a.query('J5>.15 and err5<10')[['end','peak','dist','err5','phase5','J4','J5','J6','J7','out5']].round(3).to_string(index=False))
