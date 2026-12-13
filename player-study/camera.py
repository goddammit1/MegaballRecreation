"""Register broadcast pitch via the halfway line and touchlines, adapted from track_controls."""
import cv2 as c,numpy as np,csv
from pathlib import Path
from scan import capture,Pool
def stripe(profile,lo,hi,threshold):
    i=lo+profile[lo:hi].argmax()
    if profile[i]<threshold:return np.nan
    x=np.arange(max(0,i-5),min(i+6,len(profile)))
    return x[profile[x]>0.7*profile[i]].mean()
def camera(y):
    x=stripe((y[::4,830:1090]>198).sum(0),0,260,125)+830
    h=(y[:,::5]>198).sum(1)
    a,b=stripe(h,0,205,190),stripe(h,780,1030,190)
    return x, (a+b)/2 if np.isfinite(a+b) else a+405 if np.isfinite(a) else b-405
def shard(s):
 v=capture(next(Path('../references/video').glob('Yn*.mp4')))
 v.set(c.CAP_PROP_CONVERT_RGB,0)
 if s:v.set(1,s)
 rows=[]
 for n in range(s,min(42411,s+10603)):
  ok,y=v.read()
  if not ok:break
  x,h=camera(y)
  if np.isfinite(x+h):rows.append((n,round(x,2),round(h,2)))
 print(s,len(rows),flush=True)
 return rows
if __name__=='__main__':
 with Pool(2) as pool,open('camera.csv','w') as f:
  for rows in pool.map(shard,range(0,42411,10603)):
   csv.writer(f,lineterminator='\n').writerows(rows)
