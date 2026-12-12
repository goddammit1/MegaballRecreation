import numpy as np,cv2 as c,json,glob,sys
c.setNumThreads(1)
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
reserve=[36093,36524,38031,38269,39057,39380]
events={int(k):v for k,v in json.load(open('picks.json')).items() if int(k) not in reserve}
T={int(k):v for k,v in json.load(open('centers.json')).items()}
def measure(n):
 v.set(1,n-8);seq=[];flow=[]
 center=np.round(T[n]).astype(int)
 for j in range(n-8,n+8):
  a=v.read()[1];g=c.cvtColor(a,c.COLOR_BGR2GRAY)
  seq.append(a[max(center[1]-160,0):center[1]+160,center[0]-160:center[0]+160].copy())
  if j>n-8:
   b,_,r=c.split(prev);mask=c.dilate((c.absdiff(r,b)>86).astype('uint8'),np.ones((13,13),'uint8'))
   mask[:55]=0;mask[875:]=0;mask[:,:130]=0;mask[:,1790:]=0
   c.circle(mask,tuple(center),145,0,-1)
   p=c.goodFeaturesToTrack(old,300,.008,10,mask=mask)
   vals=[]
   if p is not None:
    q,s,e=c.calcOpticalFlowPyrLK(old,g,p,None,winSize=(19,19),maxLevel=2)
    d=np.linalg.norm(q-p,axis=2).ravel()
    vals=d[(s.ravel()==1)&(e.ravel()<15)&(d<20)].tolist()
   flow.append([int((c.absdiff(old,g)>20).sum()),*np.percentile(vals or [0],[80,90,95]).tolist()])
  old=g;prev=a
 if min(z.shape[1] for z in seq)<300:return {}
 origin=np.array([160,min(160,center[1])])
 anchor=origin+events[n][2][:2]-96
 gs=[c.cvtColor(z,6) for z in seq]
 tpl=c.getRectSubPix(gs[8],(37,37),tuple(anchor))
 rows={}
 for step in [1,-1]:
  p=anchor.copy()
  for i in range(8,16 if step==1 else 0,step):
   a=seq[i];g=gs[i];roi=c.getRectSubPix(g,(67,67),tuple(p))
   def match(template):
    m=c.matchTemplate(roi,template,c.TM_CCOEFF_NORMED)
    _,s,_,(x,y)=c.minMaxLoc(m)
    return s,p+np.array([x-15,y-15])
   s,u=max([match(tpl),match(tpl[:,::-1])],key=lambda t:t[0])
   if s<.54 or np.linalg.norm(u-p)>11:return {}
   p=u
   ball=fit(-g.astype('f'),origin+T[n+i-8]-center,15.5,65)
   rows[i]=[*map(float,ball[:2]),*map(float,p),round(s,3),ball[3]]
 return {'flow':flow[1:],'rows':[rows[i] for i in range(1,16)]}
if __name__=='__main__':
 v=c.VideoCapture('../references/video/Yn3ZQafecNY.mp4',c.CAP_FFMPEG,[c.CAP_PROP_N_THREADS,2])
 k=int(sys.argv[1]);out={}
 for n in list(events)[k::4]:
  out[n]=measure(n);json.dump(out,open('/tmp/glide%d.json'%k,'w'))
