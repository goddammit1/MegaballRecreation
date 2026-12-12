import cv2 as c,numpy as np,json
events=json.load(open('candidates.json'))
sheet=np.zeros((100*((len(events)+2)//3),1200,3),np.uint8)
for i,w in enumerate(events):
 n=w['n'];y=i//3*100
 for j,dt in enumerate([-5,-2,0,5]):
  a=c.resize(c.imread('/tmp/crops/%d.jpg'%(n+dt)),(100,100));x=i%3*400+j*100
  if j==0:
   for col,th in [(0,3),(255,1)]:c.putText(a,str(n),(1,97),0,.46,(col,)*3,th)
  sheet[y:y+99,x:x+100]=a[:99];sheet[y:y+100,i%3*400:i%3*400+3]=0
c.imwrite('/tmp/inspect.jpg',sheet)
