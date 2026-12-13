import cv2 as c,numpy as np,glob,os,json,time
c.setNumThreads(1)
def read(n):return c.imread('/tmp/crops/%s.jpg'%n,0)
bank=[]
for n,x,y in [(775,49,84),(775,139,73),(4105,83,52),(32478,123,137)]:
 a=read(n)[y-21:y+21,x-21:x+21];a=c.resize(a,(21,21),interpolation=c.INTER_AREA)
 bank.extend([a,a[:,::-1]])
def detect(a,n):
 a=c.resize(a,(96,96),interpolation=c.INTER_AREA)
 rows=[]
 for j in ([0,1,2,3,4,5] if n<24000 else [0,1,4,5,6,7]):
  m=c.matchTemplate(a,bank[j],c.TM_CCOEFF_NORMED)
  for _ in range(2):
   _,s,_,(x,y)=c.minMaxLoc(m)
   if s<.59:break
   def off(q):return .5*(q[0]-q[2])/(2*q[1]-q[0]-q[2]+1e-8) if len(q)==3 else 0
   rows.append([round(float(2*(x+off(m[y,x-1:x+2]))-75.5),2),round(float(2*(y+off(m[y-1:y+2,x]))-75.5),2),j,round(s,3)])
   c.circle(m,(x,y),27,-1,-1)
 ans=[]
 for v in sorted(rows,key=lambda a:-a[3]):
  if all(np.hypot(u[0]-v[0],u[1]-v[1])>55 for u in ans):ans.append(v)
 return sorted(ans,key=lambda a:np.hypot(*a[:2]))
out={}
for i in range(500):
 done=os.path.exists('/tmp/finished')
 for path in glob.glob('/tmp/crops/*.jpg'):
  n=os.path.basename(path)[:-4]
  if n in out:continue
  a=read(n)
  if a is not None:out[n]=detect(a,int(n))
  if len(out)%5000==0:json.dump(out,open('/tmp/f.tmp','w'));os.replace('/tmp/f.tmp','/tmp/f.json')
 json.dump(out,open('/tmp/f.tmp','w'));os.replace('/tmp/f.tmp','/tmp/f.json')
 if done:break
 time.sleep(4)
