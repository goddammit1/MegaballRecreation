from refine import *
old=[e['frame'] for e in json.load(open('windows.json'))]+[3378,5439,5581,8790,8878,8938,8975,9012,9199,11944,12098,12602,11920,11874]
q={}
for n,t in T.items():
 if n not in C or min(abs(n-f) for f in old)<45 or not any(33<np.hypot(*p[:2])<=55 for p in C[n]):continue
 if not all(j in C and T[j][2]>.73 for j in range(n-7,n+8)):continue
 ts=np.array([T[j] for j in range(n-7,n+8)])
 if np.ptp(ts[:,3])>3 or np.ptp(ts[:,5])>3 or ts[:,4].min()<75:continue
 if np.min(np.c_[abs(ts[:,1]-ts[:,5]),abs(ts[:,1]-ts[:,7]),815-abs(ts[:,0]-ts[:,3])])<31:continue
 if np.linalg.norm(ts[5,:2]-ts[0,:2])<22:continue
 b,p=refine(n)
 if len(p)!=1 or p[0][3]<32:continue
 d=np.linalg.norm(np.subtract(b,p[0][:2]))
 if 36<=d<54:q[n]=(d,b,p[0])
ids=sorted(q)
picks=[int(min(g,key=lambda n:q[n][0])) for g in np.split(ids,np.where(np.diff(ids)>12)[0]+1) if len(g)]
json.dump({n:q[n] for n in picks},open('picks.json','w'))
print(len(picks),flush=True)
sheet=np.zeros((100*((len(picks)+9)//10),1000,3),np.uint8)
for i,n in enumerate(picks):
 a=c.imread('/tmp/crops/%s.jpg'%n);c.circle(a,tuple(np.rint(q[n][2][:2]).astype(int)),35,(170,30,255),1)
 a=c.resize(a,(100,100));y=i//10*100;x=i%10*100
 for col,w in [(0,3),(255,1)]:c.putText(a,str(n),(1,97),0,.46,(col,)*3,w)
 sheet[y:y+100,x:x+100]=a
c.imwrite('/tmp/picks.jpg',sheet)
