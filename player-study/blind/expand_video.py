"""Track the neighbourhood of every indexed interior ball contact."""
import csv,json,cv2 as cv,numpy as np
from pathlib import Path
here=Path(__file__).resolve().parent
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

video=cv.VideoCapture(str(here.parents[1]/'references/video/Yn3ZQafecNY.mp4'))
video.set(1,11920)
tpl=cv.cvtColor(video.read()[1][89:118,1572:1601],6)
y,x=np.mgrid[-48:49,-48:49]
r=np.hypot(x,y)
kernel=np.float32((r>=30)&(r<=35))-np.float32((r>=36)&(r<=39))

def detect(f,bx,by):
    patch=cv.cvtColor(f[by-54:by+55,bx-54:bx+55],6)
    _,score,_,(x,y)=cv.minMaxLoc(cv.matchTemplate(patch,tpl,cv.TM_CCOEFF_NORMED))
    bx+=x-40;by+=y-40
    if score<.68 or min(bx,by,1920-bx,1080-by)<200:return
    b,g,red=cv.split(f[by-199:by+200,bx-199:bx+200])
    z=red.astype('f')-b
    rims=[]
    for side in (-1,1):
        heat=cv.filter2D(np.float32(side*z>65),-1,kernel)
        for _ in range(3):
            _,peak,_,(u,w)=cv.minMaxLoc(heat)
            if peak<220:break
            cv.circle(heat,(u,w),53,-1,-1)
            if np.hypot(u-199,w-199)>148:continue
            if any(np.hypot(u-199-i,w-199-j)<50 for i,j,*_ in rims):continue
            rims.append([u-199,w-199,side])
    return bx,by,rims

cv.setNumThreads(1)
events=[e for e in csv.DictReader(open(here.parent/'events.csv')) if e['video'].startswith('Yn') and e['type']=='ball' and e['pitch']=='interior']
out={}
for idx,e in enumerate(events):
    n,x0,y0=map(int,(e['minimum'],e['x1'],e['y1']))
    video.set(1,n-14)
    frames=[video.read()[1] for _ in range(29)]
    for sign in (-1,1):
        x,y=x0,y0
        for j in range(15):
            i=j*sign
            if n+i in out:
                x,y=out[n+i][:2]
                continue
            if min(x,y,1920-x,1080-y)<60:break
            frame=frames[14+i]
            found=detect(frame,x,y)
            if not found:break
            x,y,rims=found
            a,b=camera(cv.cvtColor(frame,6))
            out[n+i]=[x,y,rims,*([round(a,2),round(b,2)] if np.isfinite(a+b) else [None,None])]
    del frames
    if idx%50==0:print(idx,len(out),flush=True)
(here/'expanded_tracks.json').write_text(json.dumps(out,separators=(',',':'),allow_nan=False))
print(len(events),len(out))
