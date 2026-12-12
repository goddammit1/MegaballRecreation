"""One observation per continuous green excursion or red charge."""
from pov_rates import *
def group(src,f):return 'C' if src==sources[1] else ('A' if f<5500 else 'B')
def green(a):
    for src,g in a.query("bar=='green'").groupby('source'):
        for z in blocks(g,gap=5):
            f,v,trail=z[['frame','px','trail']].values.T
            smooth=pd.Series(v).rolling(3,center=True,min_periods=1).median().values
            # Find reversals using 5 px hysteresis, then fit the interior.
            piv=[0];sign=0;ext=0
            for i in range(len(f)):
                if not sign:
                    if abs(smooth[i]-smooth[0])<5:continue
                    sign=np.sign(smooth[i]-smooth[0]);ext=i
                if sign*(smooth[i]-smooth[ext])>=0:ext=i
                elif sign*(smooth[i]-smooth[ext])<=-5:
                    piv.append(ext);sign=-sign;ext=i
            piv.append(ext)
            for l,r in zip(piv,piv[1:]):
                if r-l<8 or abs(smooth[r]-smooth[l])<14:continue
                m=np.arange(l+1,r)
                t=f[m]-f[l];k,b=np.polyfit(t,v[m],1)
                e=np.sqrt(np.mean((k*t+b-v[m])**2))
                yield dict(group=group(src,f[l]),source=src,first=f[l],last=f[r],n=len(m),start=v[l],end=v[r],
                           change=abs(smooth[r]-smooth[l]),mode='drain' if k<0 else 'recover',
                           slope=k,full_s=2/abs(k),rmse=e,trail=np.median(trail[m]),yellow=np.mean(z.ring.values[m]>180))
def charge(a):
    for src,g in a.groupby('source'):
        gr=g[g.bar=='green']
        for z in blocks(g[g.bar=='red']):
            if len(z)<4:continue
            f,v=z[['frame','px']].values.T
            # Estimate ring onset only if also observed without ring right before it.
            near=gr[gr.frame.between(f[0]-12,f[0])].copy()
            near=near[np.hypot(near.x-z.x.iloc[0],near.y-z.y.iloc[0])<=20*(f[0]-near.frame)+14]
            on=f[0];prior=np.nan
            for row in near.sort_values('frame',ascending=False).itertuples():
                if on-row.frame>2:break
                if row.ring>=180:on=row.frame
                elif row.ring<90:
                    prior=row.frame;break
                else:break
            def sat(threshold):
                for i in range(len(f)-1):
                    if v[i]>=threshold and v[i+1]>=threshold and f[i+1]-f[i]<=2:return f[i]
                return np.nan
            full=sat(47)
            m=(v<47)&(f<full if np.isfinite(full) else True)
            k,b=(np.polyfit(f[m]-f[0],v[m],1) if m.sum()>=6 and np.ptp(f[m])>=7 else (np.nan,np.nan))
            yield dict(group=group(src,f[0]),source=src,first=f[0],last=f[-1],n=len(f),first_px=v[0],
                       peak=v.max(),prior=prior,onset=on if np.isfinite(prior) else np.nan,
                       red_delay=(f[0]-on)/25 if np.isfinite(prior) else np.nan,
                       full45=sat(45),full47=full,full49=sat(49),from_ring=(full-on)/25 if np.isfinite(prior) else np.nan,
                       plateau=(f[-1]-full)/25,slope=k,extrapolated_s=2/k if k>0 else np.nan)
def summary(df):
    return df.groupby(['group','mode']).full_s.agg(['size',lambda x:x.quantile(.25),'median',lambda x:x.quantile(.75)]).round(3)
if __name__=='__main__':
    a=pd.read_csv(D/'pov_bars.csv')
    g=pd.DataFrame(green(a));r=pd.DataFrame(charge(a))
    g['selected']=(g.rmse<=2)&(((g['mode']=='drain')&(g.trail>=40))|((g['mode']=='recover')&(g.trail<=25)))
    for name,df in [('green',g),('charge',r)]:df.to_csv(D/f'pov_{name}.csv',index=False)
    print(summary(g[g.selected]));print(summary(g[g.selected&(g.change>=24)]));print(summary(g[g.rmse<=2]))
    print(r.groupby('group').agg({'n':'size','red_delay':['count','median'],'from_ring':['count','median'],'full47':'count','extrapolated_s':['count','median']}))
    print(r[r.full47.notna()][['group','first','last','first_px','onset','full47','from_ring','plateau','extrapolated_s']].round(2).to_string(index=False))
