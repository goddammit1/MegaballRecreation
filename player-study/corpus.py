"""Generate contact candidates without looking at model prediction errors."""
from boundary import setting
import json, csv, itertools, math
from pathlib import Path
from collections import defaultdict, Counter
import numpy as np
from math import hypot
def dist(p,q):return hypot(p[0]-q[0],p[1]-q[1])
def split(name,a,b):
 if name[:2]!='Yn':return 'pov'
 if any(a<=j and b>=i for i,j in [(3261,3582),(5414,5609),(8749,9270),(11853,12248)]):return 'old'
 if any(a<=i<=b for i in [36093,36524,38031,38269,39057,39380]):return 'reserve'
 for i,j,s in [(0,25446,'train'),(25446,33928,'val'),(33928,42411,'test')]:
  if a>=i and b<j:return s
 return 'edge'
def source(name):
 fps=60 if name[:2]=='Yn' else 25
 scale=1 if fps==60 else 1629.5/1669.5
 observations={}
 for file in sorted(Path('.').glob(name+'_*.obs')):
  for line in file.open():
   n,ball,people=json.loads(line)
   observations[n]=(ball,people)
 print(name,len(observations),'frames with 2+ rings')
 tracks={};serial=0; pairs=defaultdict(list)
 for n,(ball,people) in sorted(observations.items()):
  tracks={i:(m,p) for i,(m,p) in tracks.items() if n-m<=3}
  choices=sorted((dist(p,q)/(n-m),i,j) for i,(m,p) in tracks.items()
   for j,q in enumerate(people) if p[2]==q[2] and dist(p,q)<min(46,27*(n-m)))
  assigned={}
  for cost,i,j in choices:
   if j not in assigned and i not in assigned.values():assigned[j]=i
  ids={}
  for j,p in enumerate(people):
   if j not in assigned:serial+=1;assigned[j]=serial
   i=assigned[j];tracks[i]=(n,p);ids[i]=p
  if ball[2]>=.73:ids[0]=[ball[0],ball[1],0,0,128]
  for i,j in itertools.combinations(sorted(ids),2):
   p,q=ids[i],ids[j];d=dist(p,q)*scale
   if d>200:continue
   other=min([dist(h,l)*scale for k,h in ids.items() if k not in (0,i,j) for l in (p,q)]+[999])
   bd=min(dist(p,ball),dist(q,ball))*scale if 0 in ids else -1
   pairs[i,j].append([n,round(d,2),round((q[0]-p[0])*scale,2),round((q[1]-p[1])*scale,2),min(p[4],q[4]),round(bd,1),round(other,1),round(p[0]),round(p[1]),round(q[0]),round(q[1]),p[2],q[2],round((p[3]+q[3])*scale,2),len(people)])
 for (i,j),rows in pairs.items():
  threshold=74 if i else 51
  hits=[r for r in rows if r[1]<=threshold and r[4]>=55]
  if not hits:continue
  breaks=[0]+[k for k in range(1,len(hits)) if hits[k][0]-hits[k-1][0]>max(3,round(.12*fps))]+[len(hits)]
  for l,h in zip(breaks,breaks[1:]):
   g=hits[l:h]
   if len(g)<2 or min(x[1] for x in g)<(54 if i else 20):continue
   m=min(g,key=lambda r:r[1]);start,end=g[0][0],g[-1][0]
   a=max(0,start-round(.5*fps));b=min(max(observations),end+round(.7*fps))
   group=split(name,a,b)
   if group=='reserve':continue
   win=[x for x in rows if a<=x[0]<=b]
   near=[x for x in win if start-round(.08*fps)<=x[0]<=end+round(.08*fps)]
   ball=[x[5] for x in near if x[5]>=0];third=min(x[6] for x in near)
   status='crowd' if third<100 else 'ball' if i and ball and min(ball)<100 else 'unknown' if len(ball)<.75*len(near) else 'clear'
   prior=[x for x in win if start-.12*fps<=x[0]<start and x[4]>=55]
   v=tangent=None
   if len(prior)>=2:
    u,w=prior[0],prior[-1];dt=(w[0]-u[0])/fps
    v=round((u[1]-w[1])/dt,1)
    tangent=round(abs(u[2]*w[3]-u[3]*w[2])/max(w[1],1)/dt,1)
   kind='pair' if i else 'ball'
   label=('hold' if (end-start)/fps>=.18 else 'short' if v is None else 'glance' if tangent>abs(v) else 'approach' if v>0 else 'other')
   yield [name,group,kind,status,label,a,start,m[0],end,b,round(m[0]/fps,3),m[1],m[4],len(g),v,tangent,round(min(ball),1) if i and ball else '',third if third<999 else '',*m[7:13],setting(name,near)],win
if __name__=='__main__':
 items=sorted((r for name in sorted({p.stem.split('_')[0] for p in Path('.').glob('*.obs')}) for r in source(name)),key=lambda r:(r[0][0],r[0][7],r[0][2]))
 with open('events.csv','w',newline='') as f:
  w=csv.writer(f,lineterminator='\n');w.writerow('id video split type context motion left first minimum last right seconds dmin support hits closing tangent ball_min other_min x1 y1 x2 y2 side1 side2 pitch'.split())
  for n,(r,_) in enumerate(items):w.writerow([n,*r])
 Path('traces.json').write_text(json.dumps([t for _,t in items]))
 print(len(items),Counter((r[0][:2],r[2],r[3]) for r,t in items))
