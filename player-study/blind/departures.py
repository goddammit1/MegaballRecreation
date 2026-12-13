"""Detect fast departures from player proximity using geometry only."""
from control import load,simulate,here
import numpy as np,json,csv
def departures(frames,real):
    frames=list(frames)
    samples=[]
    last=-12
    for t in range(5,len(frames)-7):
        n,x,y,ps=frames[t]
        if t-last<9 or not ps or (not real and (abs(x-815)>400 or abs(y-405)>215)):continue
        d,dx,dy,team=min((np.hypot(u,v),u,v,s) for u,v,s in ps)
        if not 30<d<63:continue
        # Follow the same player through the launch to cancel camera motion.
        path={}
        for sign in (-1,1):
            u,v=x+dx,y+dy
            for j in range(6):
                _,bx,by,others=frames[t+j*sign]
                best=min(((np.hypot(bx+a-u,by+b-v),a,b) for a,b,s in others if s==team),default=(99,0,0))
                if best[0]>18:break
                u,v=bx+best[1],by+best[2]
                path[j*sign]=-np.array(best[1:])
        if len(path)<11:continue
        p=np.array([path[k] for k in range(-5,6)])
        r=np.linalg.norm(p,axis=1)
        if r[5]>r[4]+3 or r[8]-r[5]<15 or r[10]-r[5]<24:continue
        if min(r[4:7])>57:continue
        dv=np.diff(p,axis=0)
        speed=np.linalg.norm(dv,axis=1)
        pre=(p[5]-p[2])/3;post=(p[8]-p[5])/3
        last=t
        samples.append([n,round(d,2),*np.round([np.linalg.norm(pre),np.linalg.norm(post),np.linalg.norm(post-pre),
             np.linalg.norm(np.diff(dv,axis=0)[3:6],axis=1).max(),min(speed[3:6]),*speed[3:8]],2)])
    return samples
def report(tag,groups):
    a=[(tag,k,*r) for k,frames in groups for r in departures(frames,tag=='video')]
    if a:print(tag,len(a),np.round(np.median(np.array([r[3:] for r in a]),axis=0),2))
    return a
if __name__=='__main__':
    data=json.loads((here/'control_tracks.json').read_text())
    rows=report('video',data.items())
    rows+=report('base',[(k,simulate(c['frames'][0]))for k,c in enumerate(load('Loose'),1)])
    with open(here/'departures.csv','w',newline='')as f:
        w=csv.writer(f,lineterminator='\n');w.writerow('group clip frame d pre post delta peak min step_m2 step_m1 step_1 step_2 step_3'.split());w.writerows(rows)
