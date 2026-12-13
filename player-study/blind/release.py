"""Track the ball and count surrounding player rims in midfield."""
import cv2 as cv,numpy as np,csv
from pathlib import Path
here=Path(__file__).resolve().parent
v=cv.VideoCapture(str(here.parents[1]/'references/video/Yn3ZQafecNY.mp4'))
v.set(1,11920)
tpl=cv.cvtColor(v.read()[1][89:118,1572:1601],6)
y,x=np.mgrid[-40:41,-40:41]
r=np.hypot(x,y)
kernel=np.float32((r>=30)&(r<=35))-np.float32((r>=36)&(r<=39))
rows=[]
for start,bx,by in [(3000,938,473),(12890,1164,671),(13320,1128,412)]:
 v.set(1,start)
 for i in range(120):
    f=v.read()[1]
    patch=cv.cvtColor(f[by-54:by+55,bx-54:bx+55],6)
    _,score,_,(x,y)=cv.minMaxLoc(cv.matchTemplate(patch,tpl,cv.TM_CCOEFF_NORMED))
    bx+=x-40;by+=y-40
    if score<.62:print('low ball',start+i,score);break
    if min(bx,by,1920-bx,1080-by)<191:break
    b,g,red=cv.split(f[by-190:by+191,bx-190:bx+191])
    z=red.astype('f')-b
    rims=[]
    for side in (-1,1):
        heat=cv.filter2D(np.float32(side*z>65),-1,kernel)
        for _ in range(3):
            _,peak,_,(u,w)=cv.minMaxLoc(heat)
            if peak<220:break
            cv.circle(heat,(u,w),50,-1,-1)
            if np.hypot(u-190,w-190)<145:rims.append((round(np.hypot(u-190,w-190),1),side))
    white=(f[130:840,830:1090].min(2)>210).sum(0)
    cx=830+np.where(white>white.max()*.85)[0].mean()
    top=(f[:180,::4].min(2)>210).sum(1)
    cy=np.where(top>top.max()*.8)[0].mean()
    rows.append([start,start+i,bx-cx,by-cy,round(score,3),sum(d<140 for d,s in rims),sum(d<63 for d,s in rims),min((d for d,s in rims),default=145)])
with open(here/'midfield.csv','w',newline='') as f:
 w=csv.writer(f,lineterminator='\n');w.writerow('clip frame x y score within140 within63 nearest'.split());w.writerows(rows)
for s in sorted(set(r[0] for r in rows)):
 a=np.array([r for r in rows if r[0]==s])
 print(s,len(a),sum(a[:,5]>=3),sum(a[:,6]>=2),np.max(np.abs(np.diff(a[:,2:4],axis=0)),axis=0))
