import numpy as np, cv2 as c,sys,glob,os
c.setNumThreads(1)
y,x=np.mgrid[-22:23,-22:23];d=np.hypot(x,y)
def kernel(r):
 a=(d>=r-2.8)&(d<=r);b=(d>r)&(d<r+2.6)
 return (a/a.sum()-b/b.sum()).astype('f')
K=kernel(17.8)
theta=np.arange(128)*np.pi/64;u=np.array([np.cos(theta),np.sin(theta)],'f')
def fit(z,p,r,threshold):
 p=np.array(p,dtype='f')
 for w in [5,3,2]:
  rr=np.arange(r-w,r+w+.1,.5,dtype='f')
  xx,yy=p[:,None,None]+rr[None,:,None]*u[:,None,:]
  v=c.remap(z,xx,yy,c.INTER_LINEAR,borderMode=c.BORDER_REPLICATE)
  e=v[:-4]-v[4:]
  valid=e.max(0)>threshold
  if valid.sum()<24:return *p,0,0
  b=rr[e.argmax(0)[valid]]+1
  A=np.c_[u[:,valid].T,np.ones(len(b))]
  sol=np.linalg.solve(A.T@A+np.diag([.01,.01,8]),A.T@b+[0,0,r*8])
  p+=sol[:2]
 return *p,sol[2],int(valid.sum())
def detect(a):
 b,g,r=c.split(a);z=b.astype('f')-r
 yellow=(np.minimum(r,g).astype('f')-b>115)&(g>163)
 out=[]
 for sign in [1,-1]:
  layer=z*sign
  mask=((layer>60)|yellow).astype('f')
  m=c.filter2D(c.resize(mask,(96,96),interpolation=c.INTER_AREA),-1,K)
  for _ in range(3):
   _,s,_,(x,y)=c.minMaxLoc(m)
   if s<.20:break
   c.circle(m,(x,y),27,-1,-1)
   if np.hypot(x-48,y-48)>37:continue
   p,q,rad,count=fit(np.where(yellow,180,layer).astype('f'),[2*x+.5,2*y+.5],35.5,65)
   if count>=30 and 32<rad<39:out.append((float(p-96),float(q-96),sign,count,round(s,3)))
 ans=[]
 for row in sorted(out,key=lambda v:-v[-1]):
  if all(np.hypot(row[0]-t[0],row[1]-t[1])>52 for t in ans):ans.append(row)
 return sorted(ans,key=lambda v:np.hypot(*v[:2]))
if __name__=='__main__':
 import json,time
 out={}
 for i in range(1000):
  for path in glob.glob('/tmp/crops/*.jpg'):
   n=os.path.basename(path)[:-4]
   if n in out:continue
   a=c.imread(path)
   if a is not None:out[n]=detect(a)
  json.dump(out,open('/tmp/rings.tmp','w'));os.replace('/tmp/rings.tmp','/tmp/rings.json')
  if os.path.exists('/tmp/finished'):break
  time.sleep(3)
