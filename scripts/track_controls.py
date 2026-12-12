"""Extract Akashi from 1080p YUV420, register pitch and flag crowded frames."""
import subprocess as sp
from pathlib import Path
import numpy as np
import csv
ROOT=Path(__file__).resolve().parents[1]
src=ROOT/'references/video/Yn3ZQafecNY.mp4'
def frames(start,n):
    cmd=['ffmpeg','-loglevel','error','-threads','4','-ss',str(start/60),'-i',str(src),'-frames:v',str(n),'-pix_fmt','yuv420p','-f','rawvideo','-']
    with sp.Popen(cmd,stdout=sp.PIPE) as p:
        for i in range(n):
            buf=np.frombuffer(p.stdout.read(3110400),np.uint8)
            yield buf[:2073600].reshape(1080,1920),*buf[2073600:].reshape(2,540,960)
def stripe(profile,lo,hi,threshold):
    i=lo+profile[lo:hi].argmax()
    if profile[i]<threshold:return np.nan
    x=np.arange(max(0,i-5),min(i+6,len(profile)))
    return x[profile[x]>0.7*profile[i]].mean()
def camera(y):
    x=stripe((y[::4,830:1090]>198).sum(0),0,260,125)+830
    h=(y[:,::5]>198).sum(1)
    a,b=stripe(h,0,205,190),stripe(h,780,1030,190)
    return x, (a+b)/2 if np.isfinite(a+b) else a+405 if np.isfinite(a) else b-405
_,u,v=next(frames(7500,1))
dy,dx=np.mgrid[-16:17:2,-16:17:2].reshape(2,-1)
ref=np.stack([a[132+dy,429+dx] for a in (u,v)]).astype(float)
yy,xx=np.mgrid[-22:23,-22:23]
def locate(u,v):
    y,x=np.where((u[20:510:2,40:920:3]>153)&(u[24:514:2,40:920:3]<72))
    y=y*2+20-7
    x=x*3+40
    if not len(x):return None
    best=None
    for sign in (1,-1):
        err=sum(((a[y[:,None]+dy,x[:,None]+sign*dx]-r)**2).mean(1) for a,r in zip((u,v),ref))
        i=err.argmin()
        if best is None or err[i]<best[0]:best=err[i],x[i],y[i]
    err,x,y=best
    if err>1000 or y<23:return None
    X=Y=0.
    red=v[y-22:y+23,x-22:x+23]>174
    for width in (4,2.4,2):
        r=np.hypot(xx-X,yy-Y)
        m=red&(abs(r-15.8)<width)
        if m.sum()<45:return None
        X,Y,_=np.linalg.lstsq(np.c_[2*xx[m],2*yy[m],np.ones(m.sum())],r[m]**2+2*X*xx[m]+2*Y*yy[m],rcond=None)[0]
    x+=X;y+=Y
    i,j=round(x),round(y)
    # Opposing circle or teammate at the edge of contact
    s=np.s_[j-25:j+26,i-25:i+26]
    if j<25:return None
    crowd=np.count_nonzero(((u[s]>155)|(v[s]>176)) & (np.hypot(*np.mgrid[-25:26,-25:26])>21))
    return 2*x+0.5,2*y+0.5,err,crowd
with (ROOT/'data/control_track.csv').open('w') as f:
    w=csv.writer(f,lineterminator='\n')
    w.writerow(['frame','x','y','cx','cy','error','crowd'])
    for i,(l,u,v) in enumerate(frames(2760,10320),2760):
        pos=locate(u,v)
        if pos:
            x,y,e,c=pos
            a,b=camera(l)
            w.writerow([i,*np.round([x-a,y-b,a,b,e],3),c])
        if i%600==0:f.flush()
