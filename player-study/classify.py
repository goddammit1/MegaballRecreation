"""Exploratory approach types from camera-compensated pre-event velocities."""
from boundary import *
import numpy as np,json
events=list(csv.DictReader(open('events.csv')))
traces=json.load(open('traces.json'))
out=[]
for e,w in zip(events,traces):
 if e['type']!='pair' or e['context']!='clear' or e['pitch']!='interior' or e['split'] not in ['train','val']:continue
 n=int(e['first'])
 prev=[r for r in w if n-6<=r[0]<n and r[0] in cam and r[4]>=60]
 if len(prev)<3 or prev[-1][0]!=n-1:continue
 t=np.array([(r[0]-n)/60 for r in prev])
 xy=np.array([(np.array(r[7:11]).reshape(2,2)-cam[r[0]]).ravel() for r in prev])
 v=np.polyfit(t,xy,1)[0].reshape(2,2)
 normal=np.array(prev[-1][2:4])/prev[-1][1]
 u=v@normal;closing=u[0]-u[1]
 tang=abs((v[0]-v[1])@(normal[::-1]*[-1,1]))
 if max(np.linalg.norm(v,axis=1))>350 or closing<30:continue
 mode='glance' if tang>closing else 'stationary' if min(np.linalg.norm(v,axis=1))<40 else 'head_on' if u[0]>0>u[1] else 'chase'
 out.append([e['id'],n,mode,*np.round([*u,closing,tang],2),e['dmin']])
with open('approach.csv','w') as f:
 wr=csv.writer(f,lineterminator='\n');wr.writerow('id first mode normal1 normal2 closing tangent dmin'.split());wr.writerows(out)
from collections import Counter
print(Counter(r[2] for r in out))
