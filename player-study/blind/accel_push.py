"""Low-speed ball pushed into motion by a nearby player, with sustained proximity."""
from accel_fit import *
def pushes(series):
    ball={t:np.array([x,y])for n,t,x,y,*_ in series[0]}
    out=[]
    for k,rows in series.items():
        if not k or len(rows)<12:continue
        for z in segments(rows):
            p=z[:,2:4]
            b=np.array([ball.get(t,[np.nan,np.nan]) for t in z[:,1]])
            d=norm(p-b,axis=1)
            for i in range(6,len(z)-12):
                if not 40<=d[i]<=58 or min(z[i-3:i+12,5])<82:continue
                q=b[i-6:i+13].copy()
                valid=np.flatnonzero(np.isfinite(q[:,0]))
                if len(valid)<13 or valid[0]!=0 or valid[-1]!=18:continue
                for ax in range(2):q[:,ax]=np.interp(range(19),valid,q[valid,ax])
                pp=p[i-6:i+13]
                if (abs(q)>[750,340]).any() or np.max(norm(pp[6:]-q[6:],axis=1))>65:continue
                axis=(b[i]-p[i])/d[i]
                pre=(q[6]-q[0])@axis*10/W
                pv=(pp[6]-pp[0])@axis*10/W
                if abs(pre)>.045 or pv-pre<.035:continue
                vs=[(q[j]-q[j-3])@axis*20/W for j in (9,12,18)]
                if not .055<np.mean(vs)<.18 or max(vs)>.21:continue
                out.append([int(z[i,0]),k,d[i],pre,pv,*vs])
    used=[]
    for row in sorted(out,key=lambda a:abs(a[2]-45.5)):
        if all(abs(row[0]-r[0])>15 for r in used):used.append(row)
    df=pd.DataFrame(used,columns='frame track gap before player v50 v100 v200'.split())
    print(len(df),df.median())
    df.to_csv(here/'accel_push.csv',index=False,float_format='%.6f')
if __name__=='__main__':pushes(tracks())
