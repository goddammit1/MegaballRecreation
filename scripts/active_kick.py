"""Fit normal/tangent velocity models with whole-recording validation."""
from pathlib import Path
import numpy as np
import pandas as pd
from scipy.optimize import minimize_scalar
D=Path(__file__).resolve().parents[1]/'data'
a=pd.read_csv(D/'impulse_reviewed.csv')
late=pd.read_csv(D/'impulse_late.csv')
def vectors(df,prefix):
    return df[[prefix+'_n',prefix+'_t']].to_numpy()
def norm(x):return np.linalg.norm(x,axis=-1)
def rms(x):return np.sqrt(np.mean(np.square(x)))
def fit(train,test,name,actor='player',limit=np.inf):
    def design(df):
        b=vectors(df,'ball')
        p=vectors(df,actor)
        n=np.zeros_like(b);n[:,0]=1
        tangent=1-n
        offset=b.copy()
        basis=[n]
        if name=='v1':offset+=.334*n;basis=[]
        elif name=='reset':offset*=0
        elif name=='reset_n':offset*=tangent
        elif name=='reset_t':offset*=n
        elif name=='ball':basis.append(b)
        elif name=='axes':basis.extend([b*n,b*tangent])
        elif name=='player':basis.append(p)
        elif name=='player_n':basis.append(p*n)
        elif name=='player_t':basis.append(p*tangent)
        elif name=='both':basis.extend([b,p])
        elif name=='speed':basis.append(n*norm(p)[:,None])
        elif name=='coupled':basis.extend([b*n,b*tangent,p*n,p*tangent])
        elif name!='add':raise ValueError(name)
        return b+vectors(df,'jump'),offset,basis
    y,o,x=design(train)
    z,q,u=design(test)
    def clip(v):
        return v*np.minimum(1,limit/np.maximum(norm(v),1e-12))[:,None]
    if np.isfinite(limit):
        assert name=='add'
        obj=lambda j:np.mean(norm(clip(o+j*x[0])-y)**2)
        grid=np.arange(.20,.461,.005)
        best=grid[np.argmin([obj(j) for j in grid])]
        beta=[minimize_scalar(obj,bounds=(best-.005,best+.005),method='bounded').x]
    else:
        beta=np.linalg.lstsq(np.stack(x,-1).reshape(-1,len(x)),(y-o).ravel(),rcond=None)[0] if x else []
    raw=q+sum(c*w for c,w in zip(beta,u))
    return clip(raw)-z,beta,(norm(raw)>limit)

def subsets(df):
    return {'all':df,'gap47':df[df.distance_px>=47],'gap50':df[df.distance_px>=50],
            'pre':df.dropna(subset=['pre_n','pre_t']),
            'gap47_pre':df[(df.distance_px>=47)&df.pre_n.notna()]}
def models():
    for key,df in subsets(a).items():
        actor='pre' if 'pre' in key else 'player'
        for name in ['v1','add','reset','reset_n','reset_t','ball','axes','player','player_n','player_t','speed','both','coupled']:
            for src in [*df.source.unique(),'late','full']:
                tr=df if src in ['late','full'] else df[df.source!=src]
                te=subsets(late)[key] if src=='late' else df if src=='full' else df[df.source==src]
                err,beta,_=fit(tr,te,name,actor)
                yield dict(sample=key,model=name,fold=src,n=len(te),rmse=rms(norm(err)),
                           normal=rms(err[:,0]),tangent=rms(err[:,1]),
                           **{f'b{i}':v for i,v in enumerate(beta)})
def profile():
    for key in ['all','gap47','gap50']:
        df=subsets(a)[key]
        for cap in [*np.arange(30,61)/100,np.inf]:
            for model in ['v1','add']:
                def evaluate(tr,te):
                    if model=='add':return fit(tr,te,'add',limit=cap)
                    b=vectors(te,'ball')
                    raw=b+[.334,0]
                    return raw*np.minimum(1,cap/norm(raw))[:,None]-b-vectors(te,'jump'),[.334],norm(raw)>cap
                folds=[evaluate(df[df.source!=src],df[df.source==src]) for src in df.source.unique()]
                test,j,_=evaluate(df,subsets(late)[key])
                yield dict(sample=key,model=model,cap=cap,J=j[0],clipped=sum(r[2].sum() for r in folds),
                           rmse=rms(norm(np.concatenate([r[0] for r in folds]))),late=rms(norm(test)))
def flights():
    # Use only positions strictly after nominal impact, no fitted incoming trajectory.
    pov=pd.read_csv(D/'megaball_elmanzho_tracks.csv')
    ref=pd.read_csv(D/'megaball_referee_kick_scan.csv')
    for r in a.itertuples():
        isref=r.source=='Yn3ZQafecNY'
        df=ref if isref else pov[pov.source==r.source]
        width=1629.5 if isref else 1669.5
        for span in [.16,.24,.32,.40,.48]:
            for skip in [0,.04]:
                s=df[(df.video_s>r.seconds+skip)&(df.video_s<=r.seconds+span)&(df.ball_score>=.8)]
                if len(s)<4:continue
                t=s.video_s.to_numpy()-r.seconds
                if np.ptp(t)<.60*(span-skip):continue
                p=s[['ball_x','ball_y']].to_numpy()
                u=-np.expm1(-1.33*t)/1.33
                x=np.c_[np.ones(len(t)),u]
                coeff=np.linalg.lstsq(x,p,rcond=None)[0]
                dist=norm(p[-1]-p[0])
                yield dict(source=r.source,frame=r.scan_frame,span=span,skip=skip,n=len(s),
                       first=s.frame.iloc[0],last=s.frame.iloc[-1],travel_px=dist,
                       chord=dist/width/np.ptp(t),speed=norm(coeff[1])/width,
                       rmse_px=rms(norm(p-x@coeff)),joint=np.hypot(r.ball_n+r.jump_n,r.ball_t+r.jump_t))
def main():
    m=pd.DataFrame(models())
    folds=m[~m.fold.isin(['full','late'])].copy()
    for col in ['rmse','normal','tangent']:folds[col]=folds[col]**2*folds.n
    summary=folds.groupby(['sample','model'])[['rmse','normal','tangent','n']].sum()
    for col in ['rmse','normal','tangent']:summary[col]=np.sqrt(summary[col]/summary.n)
    summary=summary.join(m[m.fold=='late'].set_index(['sample','model']).rmse.rename('late'))
    summary=summary.join(m[m.fold=='full'].set_index(['sample','model']).filter(regex='^b[0-9]')).reset_index()
    for name,df in [('folds',m),('models',summary),('caps',pd.DataFrame(profile())),('flights',pd.DataFrame(flights()))]:
        df.to_csv(D/f'active_{name}.csv',index=False)
    print(summary.pivot(index='model',columns='sample',values='rmse').round(4))
    print(summary.query("sample=='all'").round(4).to_string(index=False))
if __name__=='__main__':main()
