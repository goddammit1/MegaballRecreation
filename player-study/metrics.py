"""Compare published approach windows and synthetic controls, in referee pixels."""
import pandas as pd
import numpy as np
frames=pd.read_csv('bench_frames.csv')
ref=pd.read_csv('approach.csv').merge(pd.read_csv('recovery.csv'),how='left')
rows=[]
for eid,g in frames.groupby('id'):
    g=g.set_index('tick')
    for prefix in ('','m'):
        d=g[prefix+'d']
        mask=(d<=74)&(g.index>=0)
        if prefix:mask &= g.support>=75
        if mask.sum()<2:continue
        n=d[mask].round(4).idxmin()
        row=[eid,prefix or 'state',n,d[n],g.sumR[n]]
        if n<=21:
            xy=g.loc[n-3:n+3,[prefix+'x',prefix+'y']].values
            normal=xy[3]/d[n]
            v=np.diff(xy,axis=0)@np.stack([normal,normal[::-1]*[-1,1]]).T*60
            row.extend([d[n+3]-d[n],*v[:3].mean(axis=0),*v[3:].mean(axis=0),max(abs(np.diff(v[:,0])))])
        rows.append(row)
cols='id source n dmin sumR rebound_50ms vn_in vt_in vn_out vt_out max_step_dvn'.split()
out=pd.DataFrame(rows,columns=cols)
out.round(5).to_csv('bench_metrics.csv',index=False)
paired=set(ref.dropna().id)&set(out.dropna().query('source=="m"').id)
for key,t in [('ref',ref),*out.groupby('source')]:
    good=t.dropna(subset=['rebound_50ms'])
    print(key,len(t),t.dmin.median(),sum(t.dmin<68),len(good))
    for group in [good,good[good.id.isin(paired)]]:
        print(len(group),group[cols[5:]].assign(vt_in=group.vt_in.abs(),vt_out=group.vt_out.abs()).median().round(3).tolist())
print(out.query('id==1122').to_string(index=False))
print('bias', (frames.md-frames.d).quantile([0,.5,1]),'matched min',ref.merge(out.query('source=="m"'),on='id').dmin_x.median())
print('matched recovery',set(ref.dropna().id)-set(out.query('source=="m"').dropna().id))
mid=pd.read_csv('reaction.csv').query("group=='mid'")[['id','delta_ball','delta_player']].copy()
for rate in (0,10,16):
    t=np.arange(1,7)/60
    distance=-np.expm1(-rate*t)/rate if rate else t
    factor=np.polyfit(t,distance,1)[0]
    pred=-.5*factor*mid.delta_ball
    mid[f'pred{rate}']=pred
    print(rate,factor,abs(pred).median(),abs(mid.delta_player-pred).median())
print('null',abs(mid.delta_player).median())
mid.round(6).to_csv('bench_recoil.csv',index=False)
