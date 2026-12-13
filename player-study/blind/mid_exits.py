"""Count only exits that clear all players for three frames. Group adjacent contacts."""
import base64,csv,gzip,json
from pathlib import Path
import numpy as np
from audit import longest
here=Path(__file__).resolve().parent
src=(here/'Midfield-AB.html').read_text(encoding='utf8')
clips=json.loads(gzip.decompress(base64.b64decode(src.split("atob('")[1].split("'")[0])))
rows=[]
def exits(case,xy,crowd,nearest,offset):
    close=nearest<63
    for t in range(len(xy)-6):
        if not (close[t] and crowd[t]>=3 and not close[t+1:t+4].any()):continue
        rows.append([case,t+offset,int(crowd[t]),round(np.linalg.norm(xy[t+6]-xy[t]),1),
                     int((nearest[t+1:t+7]<63).any())])
data=np.loadtxt(here/'midfield.csv',delimiter=',',skiprows=1)
for start in np.unique(data[:,0]):
    a=data[data[:,0]==start]
    exits('video',a[:,2:4],a[:,5],a[:,7],int(start))
for k,clip in enumerate(clips,1):
    for mode,tape in zip(['base','slip'],clip['frames']):
        a=np.array([[p[:2]for p in row] for row in tape])/100
        d=np.linalg.norm(a[:,1:]-a[:,:1],axis=2)
        x,y=a[:,0].T
        central=(abs(x-815)<400)&(abs(y-405)<215)
        exits(f'{mode}-{k}',a[:,0],(d<140).sum(1)*central,d.min(1),0)
        print(k,mode,'still',longest(a,2))
for tag in ['video','base','slip']:
    r=[x[3] for x in rows if x[0].startswith(tag)]
    print(tag,len(r),np.median(r))
with open(here/'mid_exits.csv','w',newline='') as f:
    w=csv.writer(f,lineterminator='\n');w.writerow('case frame near140 displacement_100ms contact_again_100ms'.split());w.writerows(rows)
