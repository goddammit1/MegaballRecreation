"""Compare contacts on displayed positions in field pixels at 60 Hz."""
import numpy as np,csv,json,gzip
from expand_sim import here,modes
from departures import departures
rows=[];launches=[]
def sample(mode,block,n,b,p,crowd):
    path=b-p
    radius=np.linalg.norm(path,axis=1)
    if not 35<=radius[6]<=52:return
    normal=-path[6]/radius[6]
    incoming=(path[6]-path[0])@normal/6
    recoil=(p[-1]+p[0]-2*p[6])@normal/6
    post=np.linalg.norm(path[-1]-path[6])/6
    rows.append([mode,block,n,int(crowd),incoming,post,abs(recoil),float(radius[-1]<63)])

def video():
    data={int(k):v for k,v in json.loads((here/'expanded_tracks.json').read_text()).items()}
    frames=[(t,x,y,ps) for t,(x,y,ps,*_) in sorted(data.items())]
    for group in np.split(np.arange(len(frames)),np.where(np.diff([r[0]for r in frames])>1)[0]+1):
        for r in departures([frames[i] for i in group],True):
            launches.append(['video',r[0]//900,*r,int(sum(np.hypot(u,v)<140 for u,v,s in data[r[0]][2])>=3)])
    for e in csv.DictReader(open(here.parent/'events.csv')):
        if not (e['video'].startswith('Yn') and e['type']=='ball' and e['pitch']=='interior'):continue
        n=int(e['minimum'])
        if any(t not in data for t in range(n-6,n+7)):continue
        w=[data[t]for t in range(n-6,n+7)]
        cam=np.array([r[3:] for r in w],float)
        valid=np.flatnonzero(np.isfinite(cam[:,0]))
        if len(valid)<10 or valid[0]!=0 or valid[-1]!=12:continue
        for k in range(2):cam[:,k]=np.interp(range(13),valid,cam[valid,k])
        if not np.isfinite(cam).all() or np.linalg.norm(np.diff(cam,axis=0),axis=1).max()>8:continue
        b=np.array([r[:2]for r in w])-cam
        p=np.zeros_like(b)
        for sign in (-1,1):
            last=np.array([int(e['x2']),int(e['y2'])])-cam[6]
            for j in range(7):
                i=6+j*sign
                candidates=[b[i]+[u,v] for u,v,s in w[i][2] if s==int(e['side2'])]
                if not candidates:break
                p[i]=min(candidates,key=lambda x:np.linalg.norm(x-last))
                if np.linalg.norm(p[i]-last)>(9 if j==0 else 13):break
                last=p[i]
            else:continue
            break
        else:
            if np.linalg.norm(np.diff(b,axis=0),axis=1).max()<26:
                sample('video',n//900,n,b,p,sum(np.hypot(u,v)<140 for u,v,s in w[6][2])>=3)
def simulated():
    for line in gzip.open(here/'expanded_sim.json.gz','rt'):
        s,m,a=json.loads(line)
        if len(a)<13:continue
        a=np.array(a)-[815,405]
        d=np.linalg.norm(a[:,1:]-a[:,:1],axis=2)
        mask=np.zeros(len(a),bool)
        for j in range(6):
            hits=np.flatnonzero(d[:,j]<=51)
            for g in np.split(hits,np.where(np.diff(hits)>7)[0]+1):
                if len(g)<2:continue
                n=g[d[g,j].argmin()]
                if n<6 or n+6>=len(a):continue
                pair=a[g[0]-min(4,g[0]):g[-1]+5,[0,j+1]]
                if (abs(pair)>[750,340]).any():continue
                mask[max(0,n-14):n+15]=True
                w=a[n-6:n+7]
                sample(m,s,n+90,w[:,0],w[:,j+1],(d[n]<140).sum()>=3)
        idx=np.flatnonzero(mask)
        for group in np.split(idx,np.where(np.diff(idx)>1)[0]+1):
            if len(group)<13:continue
            frames=[(i+90,*a[i,0],[(u,v,j//3)for j,(u,v)in enumerate(a[i,1:]-a[i,0]) if d[i,j]<=148]) for i in group]
            for r in departures(frames,True):launches.append([m,s,*r,int((d[r[0]-90]<140).sum()>=3)])
if __name__=='__main__':
    video()
    simulated()
    with open(here/'wide_contacts.csv','w',newline='') as f:
        out=csv.writer(f,lineterminator='\n')
        out.writerow('mode block tick crowd incoming exit6 recoil near6'.split())
        out.writerows(rows)
    with open(here/'wide_launches.csv','w',newline='') as f:
        out=csv.writer(f,lineterminator='\n')
        out.writerow('mode block tick d pre post delta peak min m2 m1 s1 s2 s3 crowd'.split())
        out.writerows(launches)
    for m in ['video',*modes]:
        a=np.array([r[3:]for r in rows if r[0]==m])
        z=np.array([r[4:7]for r in launches if r[0]==m])
        print(m,len(z),np.median(z,0),len(a),np.nanmedian(a,0),np.nanmean(a,0))
