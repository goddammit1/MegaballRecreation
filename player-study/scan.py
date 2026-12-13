"""Run from player-study. Shards decode nonoverlapping frame ranges."""
import cv2 as c, numpy as np,ctypes as ct,sys,json
from pathlib import Path
from multiprocessing import Pool
c.setNumThreads(1)
lib=ct.CDLL('./fast.so')
lib.seeds.argtypes=[ct.c_void_p,ct.c_void_p,ct.c_float]
def capture(path):
 return c.VideoCapture(str(path),c.CAP_FFMPEG,[c.CAP_PROP_N_THREADS,2])
def scan(job):
 path,start,end=job
 name=path.stem
 v=capture(path)
 if start:v.set(1,start)
 buf=np.empty((14,3),np.int32)
 with open(f'{name}_{start}.raw','w') as f:
  for i in range(start,end):
   ok,frame=v.read()
   if not ok:break
   n=lib.seeds(frame.ctypes.data,buf.ctypes.data,35.7 if name.startswith('Yn') else 36.6)
   print(i,*buf[:n].flat,file=f)
 v.release()
 print(name,start,i,flush=True)
if __name__=='__main__':
 jobs=[]
 for path in sorted(Path('../references/video').glob('*.mp4')):
  v=capture(path);n=int(v.get(7));v.release()
  jobs.extend((path,s,min(n,s+5500)) for s in range(0,n,5500))
 with Pool(6) as pool:pool.map(scan,jobs,chunksize=1)
