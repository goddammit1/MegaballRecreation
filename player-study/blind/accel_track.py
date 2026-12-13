"""Track centres of all team discs and the ball during the registered 60 Hz interval."""
from pathlib import Path
import cv2 as cv,numpy as np,pandas as pd
here=Path(__file__).resolve().parent
data=here.parents[1]/'data'
cv.setNumThreads(1)
def process(bounds):
    start,stop=bounds
    v=cv.VideoCapture(str(here.parents[1]/'references/video/Yn3ZQafecNY.mp4'))
    v.set(1,11920)
    tpl=cv.cvtColor(v.read()[1][89:118,1572:1601],6)
    if start==2760:
        reg=pd.read_csv(data/'megaball_referee_kick_scan.csv',index_col='frame').drop(columns='source').reindex(range(2760,13080)).interpolate(limit=3)
    else:
        d=pd.concat([pd.read_csv(data/f'power_Y{t}.csv')for t in (0,15000,30000)]).set_index('f')
        reg=d[['cx','cy','x','y']].reindex(range(start,stop)).interpolate(limit=3)
        reg.columns=['field_x','field_y','ball_x','ball_y']
        reg.ball_x-=reg.field_x
        reg.ball_y-=reg.field_y
    changes=[];prev=None
    v.set(1,start)
    rows=[]
    yy,xx=np.mgrid[-11:12,-11:12]
    rr=np.hypot(xx,yy)
    kernel=((rr>=7)&(rr<=8.75)).astype('f')-((rr>=9)&(rr<=10.5)).astype('f')
    angle=np.arange(80)*np.pi/40
    dirs=np.stack([np.cos(angle),np.sin(angle)],1)
    radii=np.arange(27,39)
    off=dirs[:,None,:]*radii[None,:,None]
    for n,row in reg.iterrows():
        ok,img=v.read()
        if not ok:break
        if start!=2760:
            grey=cv.cvtColor(cv.resize(img,(480,270),interpolation=cv.INTER_AREA),6)[15:238,35:445]
            if prev is not None:changes.append([n,cv.subtract(cv.absdiff(grey,prev),8).sum()])
            prev=grey
        cx,cy,bx,by=row.field_x,row.field_y,row.ball_x,row.ball_y
        if not np.isfinite(cx+cy+bx+by):continue
        ix,iy=round(cx+bx),round(cy+by)
        if 46<ix<1874 and 46<iy<1034:
            patch=cv.cvtColor(img[iy-46:iy+47,ix-46:ix+47],6)
            _,score,_,(x,y)=cv.minMaxLoc(cv.matchTemplate(patch,tpl,cv.TM_CCOEFF_NORMED))
            if score>.73:rows.append([n,0,ix+x-32-cx,iy+y-32-cy,score])
        small=cv.resize(img,(480,270),interpolation=cv.INTER_NEAREST)
        b,_,r=cv.split(small)
        for team,z in [(1,cv.subtract(r,b)),(-1,cv.subtract(b,r))]:
            mask=cv.threshold(z,75,255,cv.THRESH_BINARY)[1]
            heat=cv.filter2D(mask,cv.CV_32F,kernel)
            for _ in range(3):
                _,peak,_,(x,y)=cv.minMaxLoc(heat)
                if peak<255*22:break
                cv.circle(heat,(x,y),13,-1,-1)
                u,l=4*x,4*y
                if not(42<u<1878 and 42<l<1038):continue
                blue,_,red=cv.split(img[l-41:l+42,u-41:u+42])
                diff=cv.subtract(red,blue) if team==1 else cv.subtract(blue,red)
                pos=np.array([41.,41.])
                for _ in range(2):
                    ij=np.rint(off+pos).astype(int).clip(0,82)
                    edge=(diff[ij[:,:,1],ij[:,:,0]]>75)
                    rad=38-edge[:,::-1].argmax(1)
                    good=(rad>27)&(rad<38)
                    if good.sum()<42:break
                    pos+=2*((rad[good]-np.median(rad[good]))@dirs[good])/good.sum()
                else:
                    if max(abs(pos-41))<6:rows.append([n,team,u+pos[0]-41-cx,l+pos[1]-41-cy,good.mean()])
        if n%2000==0:print(n,len(rows),flush=True)
    df=pd.DataFrame(rows,columns=['frame','team','x','y','quality'])
    print(df.groupby('team').size())
    if changes:pd.DataFrame(changes,columns=['frame','change']).to_csv(here/f'accel_clock_{start}.csv',index=False)
    df.to_csv(here/('accel_rings.csv.gz' if start==2760 else f'accel_rings_{start}.csv.gz'),index=False,float_format='%.4f',compression={'method':'gzip','mtime':0})


if __name__=='__main__':
    from multiprocessing import Pool
    with Pool(3) as pool:
        pool.map(process,[(0,2760),(13080,24000),(24000,30000),(30000,36500),(36500,42410),(2760,13080)])
