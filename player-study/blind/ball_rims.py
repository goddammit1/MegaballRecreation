"""Track the same player's rim both ways from indexed minimum separations."""
from ball_rescan import root, out, player, pd, np, cv, Pool, templates


def track(src):
    file = next((root/'references/video').glob(src+'*.mp4'))
    cap = cv.VideoCapture(str(file),cv.CAP_FFMPEG,[cv.CAP_PROP_N_THREADS,2])
    events = pd.read_csv(root/'player-study/events.csv')
    events = events[(events.video==file.stem)&(events.type=='ball')&(events.context=='clear')]
    span = 15 if src=='Y' else 8
    radius = 35.7 if src=='Y' else 36.6
    yy,xx = np.mgrid[-41:42,-41:42]
    dist = np.hypot(xx,yy)
    kernel = (((dist>=radius-5)&(dist<=radius)).astype('f')-
              ((dist>radius)&(dist<=radius+4)).astype('f'))
    def refine(im,guess,side):
        x,y = np.rint(guess).astype(int)
        if min(x,y,1920-x,1080-y)<62:
            return None
        b,g,r = cv.split(im[y-61:y+62,x-61:x+62])
        mask = ((r.astype('f')-b)*side>65)|((np.minimum(g,r).astype('f')-b>115)&(g>163))
        _,score,_,(u,v) = cv.minMaxLoc(cv.matchTemplate(mask.astype('f'),kernel,cv.TM_CCORR))
        if score<185:
            return None
        return player(im,(x+u-20,y+v-20),side,radius)
    recent,records = {},[]
    targets = {}
    needed = set()
    for e in events.itertuples():
        targets.setdefault(e.minimum+span,[]).append(e)
        needed.update(range(e.minimum-span,e.minimum+span+1))
    for i in range(max(needed)+1):
        if not cap.grab():
            break
        recent.pop(i-2*span-1,None)
        if i not in needed:
            continue
        recent[i] = cap.retrieve()[1]
        for e in targets.get(i,[]):
            center = np.array([e.x2,e.y2])
            records.append([e.id,e.minimum,*center])
            for step in (-1,1):
                xy,vel = center,np.zeros(2)
                for k in range(1,span+1):
                    j = e.minimum+k*step
                    pt = refine(recent[j],xy+vel,e.side2)
                    if pt is None or np.linalg.norm(pt-xy)>(13 if src=='Y' else 23):
                        break
                    records.append([e.id,j,*pt])
                    vel = (pt-xy)*.75+.25*vel
                    xy = pt
    cap.release()
    pd.DataFrame(records,columns=['id','frame','x','y']).to_csv(out/f'rims_{src}.csv.gz',index=False,float_format='%.4f',compression={'method':'gzip','mtime':0})
    print(src,len(records),flush=True)


if __name__=='__main__':
    with Pool(3) as pool:
        pool.map(track,templates)
