"""Track the three centres against the halfway line and upper sideline."""
from pathlib import Path
import cv2 as cv
import numpy as np
import csv
root=Path(__file__).resolve().parents[2]
v=cv.VideoCapture(str(root/'references/video/Yn3ZQafecNY.mp4'))
assert v.get(5)==60
v.set(1,5610)
images=[v.read()[1][:400,680:1080].copy() for _ in range(141)]
def track(f,x,y,r,xmin,xmax):
    template=images[0][y-r:y+r+1,x-r:x+r+1]
    score=cv.matchTemplate(f[:,xmin:xmax],template,cv.TM_CCOEFF_NORMED)
    _,value,_,(u,w)=cv.minMaxLoc(score)
    return (u+xmin+r,w+r),round(value,3)
rows=[]
for i,f in enumerate(images):
    if i<10:continue
    white=(f.min(2)>210)
    origin=np.array([np.where(white[140:400,220:270].sum(0)>115)[0].mean()+220,
                     np.where(white[:55,:70].sum(1)>50)[0].mean()])
    pts=[];scores=[]
    for args in [(126,99,25,60,225),(237,120,24,170,325),(199,75,15,120,245)]:
        xy,s=track(f[:200],*args)
        pts.append(xy-origin)
        scores.append(s)
    rows.append([5610+i,*np.array(pts).flatten(),*scores])
a=np.array(rows)
assert np.isfinite(a).all()
for j in [1,3,5]:
    print(j,np.max(np.linalg.norm(np.diff(a[:,j:j+2],axis=0),axis=1)))
d=np.linalg.norm(a[:,1:3]-a[:,3:5],axis=1)
print(d[:101].min(),d[:101].max(),a[[0,50,100],:7])
print(np.min(a[:,7:],axis=0))
with open(Path(__file__).with_name('wall.csv'),'w',newline='') as f:
    w=csv.writer(f,lineterminator='\n')
    w.writerow('frame blue_x blue_y red_x red_y ball_x ball_y blue_score red_score ball_score'.split())
    w.writerows(rows)
