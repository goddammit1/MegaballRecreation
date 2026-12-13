"""Refine coloured contours, reject UI, locate ball. No identity assumptions."""
from scan import *
from itertools import combinations
from math import hypot
import csv
sys.path.insert(0,'../contact-lab/preprocessing')
from rings import fit
T={'Yn':(11920,1586,103),'1b':(1750,301,406),'gW':(1875,1143,797)}
def template(key,path):
 if key=='Ky':return template('Yn',next(path.parent.glob('Yn*')))
 n,x,y=T[key]
 v=capture(path);v.set(1,n);ok,im=v.read();v.release()
 return c.cvtColor(im[y-14:y+15,x-14:x+15],6)
def ball(im,t,small,last):
 gray=c.cvtColor(im,6)
 def local(x,y,r):
  l=max(0,x-r);u=max(0,y-r)
  patch=gray[u:y+r,l:x+r]
  _,s,_,(a,b)=c.minMaxLoc(c.matchTemplate(patch,t,c.TM_CCOEFF_NORMED))
  return a+l+14,b+u+14,s
 if last and last[2]>.69:
  q=local(*last[:2],65)
  if q[2]>.69:return q
 low=c.resize(gray,(480,270),interpolation=c.INTER_AREA)
 scores=c.matchTemplate(low,small,c.TM_CCOEFF_NORMED)
 best=(0,0,0)
 for _ in range(3):
  _,_,_,(a,b)=c.minMaxLoc(scores)
  q=local(a*4+14,b*4+14,23)
  if q[2]>best[2]:best=q
  if q[2]>.74:break
  c.circle(scores,(a,b),6,-1,-1)
 return best
def circle(im,x,y,s,r):
 if min(x,y,1920-x,1080-y)<49:return
 b,g,red=c.split(im[y-48:y+48,x-48:x+48])
 z=(red.astype('f')-b)*np.sign(float(s))
 z[(np.minimum(g,red).astype('f')-b>115)&(g>163)]=180
 xx,yy,rad,count=fit(z,[48,48],r,65)
 if count<44 or abs(rad-r)>1.65 or hypot(xx-48,yy-48)>7:return
 # require a coherent coloured rim and exterior contrast
 theta=np.arange(64)*np.pi/32
 def ring(k):return z[np.rint(yy+k*np.sin(theta)).astype(int),np.rint(xx+k*np.cos(theta)).astype(int)]
 inside=ring(rad-3)
 if ((inside>65)&(inside-ring(rad+2)>55)).sum()<23:return
 return [round(x+float(xx)-48,2),round(y+float(yy)-48,2),1 if s>0 else -1,round(float(rad),2),count]
def refine(file):
 name,start=file.stem.rsplit('_',1);key=name[:2]
 path=Path('../references/video')/(name+'.mp4')
 t=template(key,path);small=c.resize(t,(7,7),interpolation=c.INTER_AREA)
 v=capture(path)
 if int(start):v.set(1,int(start))
 last=None
 with file.open() as inp,file.with_suffix('.obs').open('w') as out:
  for line in inp:
   n,*a=map(int,line.split())
   assert v.grab()
   if len(a)<6:continue
   ok,im=v.retrieve()
   b,g,r=c.split(im[::24,::24])
   if ((g>110)&(g>r)&(g>b)).mean()<.19:continue
   p=[]
   for x,y,s in zip(a[::3],a[1::3],a[2::3]):
    if abs(s)<14:break
    if key=='Yn' and y>915 and x<440:continue
    pt=circle(im,x,y,s,35.7 if key=='Yn' else 36.6)
    if pt:p.append(pt)
   if len(p)<2:continue
   last=ball(im,t,small,last)
   print(json.dumps([n,[*last[:2],round(last[2],3)],p],separators=(',',':')),file=out)
 v.release()
 print(file,flush=True)
if __name__=='__main__':
 files=sorted(Path('.').glob('*.raw'))
 with Pool(5) as pool:pool.map(refine,files,chunksize=1)
