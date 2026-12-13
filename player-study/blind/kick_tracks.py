"""Offsets and yellow ring onsets. A ring is a visual cue, not an input timestamp."""
import cv2 as cv,numpy as np,csv
from pathlib import Path
here=Path(__file__).resolve().parent
v=cv.VideoCapture(str(here.parents[1]/'references/video/Yn3ZQafecNY.mp4'))
assert v.get(5)==60
def read(n,count):
    v.set(1,n)
    for i in range(count):
        yield v.read()[1]
def tracks(name):
    data=np.loadtxt(here/(name+'.csv'),delimiter=',',skiprows=1)
    v.set(1,int(data[0,0]))
    for row in data:
        f=v.read()[1]
        l,r=(900,950) if name=='wall' else (840,1080)
        white=(f[140:400,l:r].min(2)>210).sum(0)
        x=l+np.where(white>white.max()*.82)[0].mean()
        y=np.where((f[:70,1100:1270].min(2)>210).sum(1)>120)[0].mean()
        yield int(row[0]),f,row[1:7].reshape(3,2)+[x,y],np.array([x,y])
def corner():
    # The lower left corner is fixed during this passage.
    for i,f in enumerate(read(7130,76)):
        crop=f[650:875,150:462]
        if i==0:
            samples=[crop[y-r:y+r+1,x-r:x+r+1] for x,y,r in [(90,122,22),(176,175,23),(134,160,15)]]
        pts=[]
        for j,s in enumerate(samples):
            r=len(s)//2
            score=np.maximum(*[cv.matchTemplate(crop,z,cv.TM_CCOEFF_NORMED) for z in (s,cv.flip(s,1))]) if j<2 else cv.matchTemplate(crop,s,cv.TM_CCOEFF_NORMED)
            _,peak,_,(x,y)=cv.minMaxLoc(score)
            if peak<.5:print('low',7130+i,j,round(peak,2))
            pts.append([150+x+r,650+y+r])
        yield 7130+i,f,np.array(pts),np.array([181,853])
yy,xx=np.mgrid[-49:50,-49:50]
ring=(xx*xx+yy*yy>=38**2)&(xx*xx+yy*yy<=47**2)
def fraction(f,p):
    x,y=np.rint(p).astype(int)
    patch=f[y-49:y+50,x-49:x+50]
    b,g,r=patch[ring].astype(float).T
    return np.mean((r>213)&(g>188)&(b<105)&(r>g-25))
rows=[]
for name,source in [('wall',tracks('wall')),('wall2',tracks('wall2')),('corner',corner())]:
    for n,f,p,o in source:
        rows.append([name,n,*(p-o).flatten(),*[round(fraction(f,x),3) for x in p[:2]]])
with open(here/'kick_tracks.csv','w',newline='') as f:
    w=csv.writer(f,lineterminator='\n');w.writerow('case frame blue_x blue_y red_x red_y ball_x ball_y blue_ring red_ring'.split());w.writerows(rows)
for name in ['wall','wall2','corner']:
    a=np.array([r[1:] for r in rows if r[0]==name])
    for j in [1,3,5]:print(name,j,np.round(np.linalg.norm(np.diff(a[:,j:j+2],axis=0),axis=1).max(),2))
    for j in [7,8]:
        print(j,a[np.where(np.diff((a[:,j]>.28).astype(int))==1)[0]+1,0])
# The velocity difference is a finite-window estimate, not a measured force.
out=[]
for name in ['wall','wall2','corner']:
    a=np.array([r[1:] for r in rows if r[0]==name])
    on=np.diff((a[:,7:9]>.28).astype(int),axis=0)>0
    for i in np.where(on.any(1))[0]+1:
        if i<3 or i+3>=len(a):continue
        pos=a[:,1:7].reshape(-1,3,2)
        d=np.linalg.norm(pos[i,:2]-pos[i,2],axis=1)
        if max(d)>63:continue
        pre=(pos[i]-pos[i-3])*20
        post=(pos[i+3]-pos[i])*20
        delta=post-pre
        mid=pos[:,:2].mean(1)
        side='both' if all(on[i-1]) else ('blue' if on[i-1,0] else 'red')
        j=int(side=='red')
        axis=pos[i,2]-pos[i,j];axis/=np.linalg.norm(axis)
        along=delta@axis if side!='both' else [float('nan')]*3
        out.append([name,int(a[i,0]),side,*np.round([*d,*along,np.linalg.norm(pos[i+3,2]-pos[i,2]),np.linalg.norm(mid[i+3]-mid[i])],2)])
with open(here/'kick_windows.csv','w',newline='') as f:
    w=csv.writer(f,lineterminator='\n');w.writerow('case frame cue blue_distance red_distance blue_dv red_dv ball_dv ball_travel_50ms mid_travel_50ms'.split());w.writerows(out)
