from groups import *
from rings import c,fit
R=json.load(open('/tmp/rings.json'))
def candidates(n):
 rows=[]
 for x,y,j,s in D.get(str(n),[]):
  if s<.69:continue
  rows.append([x,y,s])
 for x,y,j,q,s in R.get(str(n),[]):
  if not any(np.hypot(x-u,y-v)<40 for u,v,_ in rows) and s>.20:rows.append([x,y,0])
 return [v for v in rows if np.hypot(*v[:2])<=77]
def refine(n):
 a=c.imread('/tmp/crops/%s.jpg'%n)
 b,g,r=c.split(a);z=b.astype('f')-r
 yellow=(np.minimum(r,g).astype('f')-b>115)&(g>163)
 out=[]
 ball=fit(-c.cvtColor(a,6).astype('f'),[96,96],15.5,65)
 for x,y,s in C[n]:
  p,q=round(x)+96,round(y)+96
  patch=a[q-20:q+20,p-20:p+20]
  if patch.size==0 or patch.std(axis=(0,1)).max()<36:continue
  m=z[q-20:q+20,p-20:p+20];sign=1 if np.mean(m)>0 else -1
  best=None
  for sign in [sign,-sign]:
   layer=np.where(yellow,180,sign*z).astype('f')
   px,py,rad,count=fit(layer,[x+96,y+96],35.5,65)
   if best is None or count>best[-1]:best=[px,py,rad,count]
  px,py,rad,count=best
  if count<30 or abs(rad-35.5)>2.3:
   if s<.745:continue
   px,py=x+96,y+96;count=0
  if s<.69 and count<45:continue
  if any(np.hypot(px-u,py-v)<55 for u,v,*_ in out):continue
  out.append([float(px),float(py),s,count])
 return [[float(ball[0]),float(ball[1])],out]
C={n:candidates(n) for n in T if str(n) in D and T[n][2]>.69}
cand=[n for n,rows in C.items() if sum(np.hypot(*v[:2])<57 for v in rows)>=2]
def batch(seq):
 out={}
 for n in seq:out[n]=refine(n)
 return out
if __name__=='__main__':
 print(len(C),len(cand),flush=True)
 A=batch(cand)
 def test(n):
  b,ps=A[n];ds=sorted([np.linalg.norm(np.subtract(p[:2],b)),i] for i,p in enumerate(ps))
  if len(ds)<2 or ds[1][0]>53:return False
  u,v=[np.subtract(ps[i][:2],b) for d,i in ds[:2]]
  return u@v<0
 wins=[n for n in A if test(n)]
 more=set(j for n in wins for j in range(n-14,n+16) if j in C and j not in A)
 print(len(wins),len(more),flush=True)
 A.update(batch(more));json.dump(A,open('/tmp/refined.json','w'))
