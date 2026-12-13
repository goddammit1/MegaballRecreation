"""Track local rings relative to the ball; no dependence on the camera velocity."""
import cv2 as cv, numpy as np, json
from pathlib import Path
here=Path(__file__).resolve().parent
video=cv.VideoCapture(str(here.parents[1]/'references/video/Yn3ZQafecNY.mp4'))
video.set(1,11920)
tpl=cv.cvtColor(video.read()[1][89:118,1572:1601],6)
y,x=np.mgrid[-48:49,-48:49]
r=np.hypot(x,y)
kernel=np.float32((r>=30)&(r<=35))-np.float32((r>=36)&(r<=39))

cases=[(3028,822,457),(13321,1125,412),(4325,1258,728),(12913,1269,606),
       (19094,1008,561),(19983,897,588),(21133,985,428),(1429,952,628),
       (3769,1244,593),(11687,1002,410),(13583,1279,625),(14989,983,433),
       (16677,867,643),(17873,931,688)]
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
out={}
for n,x0,y0 in cases:
    video.set(1,n-60)
    frames=[video.read()[1] for _ in range(121)]
    track={}
    for dr in (-1,1):
        x,y=x0,y0
        for j in range(0,61):
            i=j*dr
            result=detect(frames[60+i],x,y)
            if not result:break
            x,y,rims=result
            track[n+i]=[x,y,rims]
    out[n]=[[i,*track[i]] for i in sorted(track)]
    print(n,len(track))
    del frames
(here/'control_tracks.json').write_text(json.dumps(out,separators=(',',':')))
