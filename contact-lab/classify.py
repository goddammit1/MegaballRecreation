import numpy as np,json
events=json.load(open('tracks.json'))
out=[]
for k,w in events.items():
 if not w:continue
 r=np.array(w['rows'])[:,:4]
 f=np.array(w['flow']);z=f[:,1:]
 baseline=np.array([np.median(a[a>.6]) if np.any(a>.6) else 1 for a in z.T])
 u=z/baseline;signal=np.maximum(u[:,-1],np.median(u,axis=1))
 t=np.cumsum([0,*np.where(f[:,0]<1200,0,np.clip(np.rint(signal),1,3)).astype(int)]) 
 if not 12<=t[-1]<=16:continue
 r=np.array(list({int(tt):row for tt,row in zip(t,r)}.values()))
 tc=t[7];t=np.unique(t)-tc
 idx=(t<=-3)
 if idx.sum()<3 or (t>=3).sum()<3:continue
 p=r[:,:2]-r[:,2:]
 v=np.polyfit(t[idx],p[idx],1)[0]*60
 speed=np.linalg.norm(v)
 offset=abs(np.linalg.det([p[idx][-1],v]))/max(speed,1e-5)
 if 34<=offset<=54 and speed>=400 and p[idx][-1]@v<0:
  out.append(dict(n=int(k),t=t.tolist(),r=r.tolist(),speed=speed,offset=offset,d=np.linalg.norm(p,axis=1).min()))
out.sort(key=lambda z:z['n']);json.dump(out,open('candidates.json','w'))
print(len(events),sum(bool(w) for w in events.values()),len(out))
for w in out:print(w['n'],*[round(w[k],1) for k in ['speed','offset','d']])
