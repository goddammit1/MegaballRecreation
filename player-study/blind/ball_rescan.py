"""Measure end-wall trajectories and player/ball approaches from local videos."""
from pathlib import Path
import sys
from multiprocessing import Pool
import cv2 as cv
import numpy as np
import pandas as pd

root = Path(__file__).resolve().parents[2]
sys.path.insert(0,str(root/'contact-lab/preprocessing'))
from rings import fit

out = root/'player-study/ball-study'
out.mkdir(exist_ok=True)
templates = {'Y':(11920,1586,103),'1':(1750,301,406),'g':(1875,1143,797)}
cv.setNumThreads(1)


def camera(im,half):
    # Estimate the central stripe from full-resolution columns.
    white = cv.inRange(im[::3,770:1150],(204,221,204),(255,255,255))
    cols = np.flatnonzero(white.sum(0)>160*255)
    x = 770+np.median(cols) if len(cols) else np.nan
    rows = np.flatnonzero(cv.inRange(im[:,::4],(204,221,204),(255,255,255)).sum(1)>245*255)
    top,bot = rows[rows<270],rows[rows>780]
    y = np.median(top)+half if len(top) else np.median(bot)-half if len(bot) else np.nan
    return x,y


def find_ball(im,tpl,small,prev):
    def local(x,y,r):
        l,u = max(0,x-r),max(0,y-r)
        patch = im[u:y+r,l:x+r]
        _,score,_,(a,b) = cv.minMaxLoc(cv.matchTemplate(patch,tpl,cv.TM_CCOEFF_NORMED))
        return a+l+14,b+u+14,score
    if prev and prev[2]>.69:
        hit = local(*prev[:2],75)
        if hit[2]>.69:
            return hit
    low = cv.resize(im,(480,270),interpolation=cv.INTER_AREA)
    scores = cv.matchTemplate(low,small,cv.TM_CCOEFF_NORMED)
    best = (0,0,0)
    for _ in range(3):
        _,_,_,(a,b) = cv.minMaxLoc(scores)
        hit = local(a*4+14,b*4+14,24)
        if hit[2]>best[2]:
            best = hit
        if best[2]>.74:
            break
        cv.circle(scores,(a,b),6,-1,-1)
    return best


def player(im,xy,side,r):
    x,y = np.rint(xy).astype(int)
    if min(x,y,1920-x,1080-y)<58:
        return None
    b,g,red = cv.split(im[y-57:y+57,x-57:x+57])
    z = (red.astype('f')-b)*side
    z[(np.minimum(g,red).astype('f')-b>115)&(g>163)] = 180
    u,v,rad,count = fit(z,[57,57],r,65)
    if count<44 or abs(rad-r)>1.8 or np.hypot(u-57,v-57)>10:
        return None
    return np.array([x+u-57,y+v-57])


def scan(src):
    file = next((root/'references/video').glob(src+'*.mp4'))
    cap = cv.VideoCapture(str(file),cv.CAP_FFMPEG,[cv.CAP_PROP_N_THREADS,2])
    f,x,y = templates[src]
    cap.set(1,f)
    tpl = cv.cvtColor(cap.read()[1][y-14:y+15,x-14:x+15],6)
    small = cv.resize(tpl,(7,7),interpolation=cv.INTER_AREA)
    cap.set(1,0)
    events = pd.read_csv(root/'player-study/events.csv')
    events = events[(events.video==file.stem)&(events.type=='ball')&(events.context=='clear')]
    span = 15 if src=='Y' else 7
    radius = 35.7 if src=='Y' else 36.6
    centers = {}
    for e in events.itertuples():
        centers.setdefault(e.minimum,[]).append(e)
    recent,active,rows,players = {},{},[],[]
    last = None
    for i in range(int(cap.get(7))):
        ok,im = cap.read()
        if not ok:
            break
        recent[i] = im
        recent.pop(i-span-1,None)
        last = find_ball(cv.cvtColor(im,6),tpl,small,last)
        if last[2]>.69:
            rows.append([i,*last,*camera(im,405.25 if src=='Y' else 415.25)])
        for e in centers.get(i,[]):
            for direction in [-1,1]:
                xy = np.array([e.x2,e.y2])
                vel = np.zeros(2)
                for j in range(i,max(i-span-1,-1),-1):
                    pt = player(recent[j],xy+vel,e.side2,radius)
                    if pt is None:
                        break
                    if direction==1:
                        active[e.id]=(i,e.side2,pt,np.zeros(2))
                        break
                    players.append([e.id,j,*pt])
                    vel = pt-xy if j!=i else vel
                    xy = pt
        for key,(n,side,xy,vel) in list(active.items()):
            if i==n:
                continue
            pt = player(im,xy+vel,side,radius)
            if pt is None or i-n>span:
                del active[key]
            else:
                players.append([key,i,*pt])
                active[key]=(n,side,pt,pt-xy)
    cap.release()
    for name,records,cols in [('ball',rows,'frame x y score cx cy'),('player',players,'id frame x y')]:
        pd.DataFrame(records,columns=cols.split()).to_csv(out/f'{name}_{src}.csv.gz',index=False,float_format='%.4f',compression={'method':'gzip','mtime':0})
    print(src,len(rows),len(players),flush=True)


if __name__=='__main__':
    with Pool(3) as pool:
        pool.map(scan,templates)
