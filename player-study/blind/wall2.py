from pathlib import Path
import cv2 as cv,numpy as np,csv
v=cv.VideoCapture(str(Path(__file__).resolve().parents[2]/'references/video/Yn3ZQafecNY.mp4'))
v.set(1,12330)
frames=[v.read()[1][:830,840:1530].copy() for i in range(80)]
rows=[]
for i,f in enumerate(frames):
    white=(f[140:830,:240].min(2)>208).sum(0)
    x0=np.where(white>white.max()*.82)[0].mean()+840
    y0=np.where((f[:70,260:430].min(2)>210).sum(1)>120)[0].mean()
    points=[];scores=[]
    for x,y,r in [(158,98,23),(260,66,23),(212,77,15)]:
        template=frames[0][y-r:y+r+1,390+x-r:390+x+r+1]
        m=cv.matchTemplate(f[:180,490:690],template,cv.TM_CCOEFF_NORMED)
        _,score,_,(u,w)=cv.minMaxLoc(m)
        points.extend([u+1330+r-x0,w+r-y0])
        scores.append(round(score,3))
    rows.append([12330+i,*points,*scores])
a=np.array(rows)
print(a[::10]);print(a[:,7:].min(0))
for i in [1,3,5]: print(np.sort(np.linalg.norm(np.diff(a[:,i:i+2],axis=0),axis=1))[-4:])
assert np.isfinite(a).all() and np.min(a[:,7:])>.65
with open(Path(__file__).with_name('wall2.csv'),'w',newline='') as f:
    w=csv.writer(f,lineterminator='\n');w.writerow('frame blue_x blue_y red_x red_y ball_x ball_y blue_score red_score ball_score'.split());w.writerows(rows)
