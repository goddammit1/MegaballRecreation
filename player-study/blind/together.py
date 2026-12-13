"""Track the same two opponents throughout each contest, without switching IDs."""
import base64,csv,gzip,json
from pathlib import Path
import numpy as np

here=Path(__file__).resolve().parent
src=(here/'Pressure-AB.html').read_text(encoding='utf8')
clips=json.loads(gzip.decompress(base64.b64decode(src.split("atob('")[1].split("'")[0])))
rows=[]
def describe(name,p):
    left,right,ball=p.transpose(1,0,2)
    mid=(left+right)/2
    between=(left[:,0]<ball[:,0]) & (ball[:,0]<right[:,0])
    rows.append([name,len(p),round(len(p)/60,3),*np.round([
        np.median(np.linalg.norm(left-right,axis=1)),np.median(abs(ball[:,0]-mid[:,0])),
        np.median(mid[:,1]-ball[:,1]),np.ptp(mid[:,0]),between.mean(),
        np.max(abs(np.diff(mid[:,0])))],2)])
for name,n in [('wall',120),('wall2',75)]:
    a=np.loadtxt(here/(name+'.csv'),delimiter=',',skiprows=1)[:n,1:7]
    describe(name,a.reshape(-1,3,2))
for k,(clip,t) in enumerate(zip(clips,[207,217,202,226],strict=True),1):
    for side,tape in enumerate(clip['frames']):
        a=np.array([[p[:2]for p in row] for row in tape])/100
        ids=[lo+np.argmin(np.linalg.norm(a[t,lo:lo+3]-a[t,0],axis=1)) for lo in (1,4)]
        ids.sort(key=lambda i:a[t,i,0])
        p=a[t:,ids+[0]]
        near=(np.linalg.norm(p[:,:2]-p[:,2:],axis=2)<63).all(1)&(p[:,2,1]<41)
        n=np.flatnonzero(~near)[0]
        describe(f'{k}-'+('drive' if side else 'base'),p[:n])
with open(here/'pressure_metrics.csv','w',newline='') as f:
    w=csv.writer(f,lineterminator='\n')
    w.writerow('case frames seconds distance_median ball_x_error_median ball_toward_wall_median mid_x_span ball_between_fraction max_mid_x_step'.split())
    w.writerows(rows)
