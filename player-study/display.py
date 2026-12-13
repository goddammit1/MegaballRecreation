"""Common interpolation bound, and appearance of deep minima under tracking gates."""
import numpy as np,pandas as pd,json
from math import sqrt
traces=json.load(open('traces.json'))
a=pd.read_csv('events.csv')
b=a.query("type=='pair' and context=='clear' and pitch=='interior' and split in ['train','val']")
# If two sampled relative positions have norm >= D and are separated by <=L,
# squared norm of any convex blend is >= D^2 - L^2/4.
D=71.4
for dt in [1/60,1/30,1/25]:
 L=2*.154*1629.5*dt
 print('span',dt,'max drop',D-sqrt(D**2-L**2/4))
rows=[]
for e in b.itertuples():
 points=[r for r in traces[e.id] if e.first<=r[0]<=e.last and r[4]>=75 and r[5]>=100 and r[6]>=100 and r[1]<=74]
 if len(points)<2:continue
 r=min(points,key=lambda x:x[1])
 if r[1]>=68:continue
 # Deduplicate relative positions at 0.3 px across the low part of each episode.
 keep=[]
 for x in points:
  if x[1]<68 and all(np.linalg.norm(np.subtract(x[2:4],y[2:4]))>.3 for y in keep):keep.append(x)
 rows.append([e.id,r[0],r[1],r[13],r[4],len(keep),r[14],round(2*sqrt(D**2-r[1]**2)/(2*.154*1629.5)*1000,1)])
d=pd.DataFrame(rows,columns='id frame distance radii support distinct_low detections span_ms'.split())
d.to_csv('deep.csv',index=False)
print(d.to_string(index=False))
print('multi',sum(d.distinct_low>=2),'six',sum(d.detections==6))
