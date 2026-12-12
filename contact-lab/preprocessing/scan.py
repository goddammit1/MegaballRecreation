import cv2 as c,numpy as np,sys,os
c.setNumThreads(1)
v=c.VideoCapture('../references/video/Yn3ZQafecNY.mp4',c.CAP_FFMPEG,[c.CAP_PROP_N_THREADS,2])
v.set(1,11920);im=v.read()[1]
tpl=c.cvtColor(im[89:118,1572:1601],6)
lo,hi=map(int,sys.argv[1:]);v.set(1,lo)
x=y=-1
def peak(a):
 i=a.argmax(); return i, a[i]
with open('/tmp/t%d'%lo,'w') as f:
 for n in range(lo,hi):
  ok,a=v.read()
  if not ok:break
  if x<0 and n%4:continue
  l,r,t,b=(max(0,x-54),x+55,max(0,y-54),y+55) if x>=0 else (0,1920,0,1080)
  m=c.matchTemplate(c.cvtColor(a[t:b,l:r],6),tpl,c.TM_CCOEFF_NORMED)
  _,s,_,(i,j)=c.minMaxLoc(m)
  if s<(.56 if x<0 else .44):
   x=-1;continue
  def off(q):
   if len(q)!=3:return 0
   return .5*(q[0]-q[2])/(2*q[1]-q[0]-q[2]+1e-8)
  x=l+i+14;y=t+j+14
  mask=c.inRange(a,(205,215,215),(255,255,255))
  xx=mask[250:810,895:1025].sum(0)/255;yy=mask[:,250:1670].sum(1)/255
  def center(vec,start):
   p=vec.argmax();u=np.arange(len(vec));w=np.maximum(vec-vec.max()*.45,0)*(abs(u-p)<14)
   return round(start+(u@w)/(w.sum()+1e-8),2),int(vec[p])
  print(n,round(x+off(m[j,i-1:i+2]),3),round(y+off(m[j-1:j+2,i]),3),round(s,3),*center(xx,895),*center(yy[:260],0),*center(yy[820:],820),file=f)
  if 100<=x<=1820 and 100<=y<=980 or (95<x<1825 and 0<y<1080):
   z=a[max(0,y-96):y+96,x-96:x+96]
   if y<96 or y>984:z=c.copyMakeBorder(z,max(0,96-y),max(0,y-984),0,0,0)
   c.imwrite('/tmp/crops/%d.jpg'%n,z,[1,92])
  if n%600==0:f.flush()
