import json,numpy as np,glob,os
D=json.load(open('/tmp/f.json'))
def frames():
 for f in glob.glob('/tmp/t[0-9]*'):
  for l in open(f):
   if len(l.split())==10 and l.endswith('\n'):
    row=list(map(float,l.split()));yield int(row[0]),np.array(row[1:])
T=dict(frames())
def get(n):
 a=T[n];b=a[:2];p=np.array(D.get(str(n),[]))
 if len(p)<2:return 999
 v=p[:2,:2]+np.round(b)-b
 return np.linalg.norm(v,axis=1).max() if v[0]@v[1]<0 else 999
dist={n:get(n) for n in T}
ids=sorted(n for n,v in dist.items() if v<=53 and T[n][2]>.73)
groups=np.split(ids,np.where(np.diff(ids)>12)[0]+1)
events=[min(g,key=dist.get) for g in groups if len(g)]
if __name__=='__main__':
 print(len(T),len(D),np.bincount([len(x) for x in D.values()]),len(events))
 for k in ['11919','11920','11922','3261','9152']:print(k,D.get(k))
 print([(int(n),round(dist[n])) for n in events][:100])
