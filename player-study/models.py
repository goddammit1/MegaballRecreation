"""Short-range relative-motion probes. Not a replacement game solver."""
import csv,json,sys
import numpy as np
from pathlib import Path
from math import hypot,exp
def samples(events,traces):
 for e,w in zip(events,traces):
  if e['type']!='pair' or e['context']!='clear' or e['split'] in ('old','edge','reserve'):continue
  fps=25 if e['split']=='pov' else 60
  if fps==60 and e['pitch']!='interior':continue
  first=int(e['first'])
  before=[r for r in w if first-.1*fps<=r[0]<first and r[4]>=60]
  after=[r for r in w if first<=r[0]<=first+.10*fps and r[4]>=60]
  if len(before)<2 or len(after)<2 or before[-1][0]!=first-1 or after[-1][0]<first+.05*fps:continue
  if any(r[5]<100 or r[6]<100 for r in before+after):continue
  if any(r[1]<73 for r in before):continue
  t=np.array([r[0] for r in before]);xy=np.array([r[2:4] for r in before])
  v=np.polyfit((t-t[-1])/fps,xy,1)[0]
  r=xy[-1];d=np.linalg.norm(r)
  closing=-v@r/d
  if not 30<=closing<=530 or np.linalg.norm(v)>570:continue
  yield e['id'],e['split'],fps,r,v,[(a[0]-t[-1],a[1]) for a in after]
def predict(sample,model,param):
 _,_,fps,r,v,obs=sample
 pos=r.copy();vel=v.copy();display=r.copy()
 history=[np.linalg.norm(r)]
 for k in range(1,1+int(np.ceil(obs[-1][0]*60/fps))):
  steps=8 if model=='spring' else 1
  h=1/(60*steps)
  for _ in range(steps):
   # Unobserved input: continue the incoming velocity target symmetrically.
   vel=v+(vel-v)*exp(-16*h)
   pos+=h*vel
   d=np.linalg.norm(pos);u=pos/d
   depth=(param if model=='radius' else 71.4)-d
   if depth<=0:continue
   approach=max(0.,-vel@u)
   if model=='spring':
    vel+=u*h*(param*depth+1.4*np.sqrt(param)*approach)
   else:
    pos+=depth*u*(param if model=='partial' else .2 if model=='limit' else 1)
    vel+=approach*u*(param if model=='limit' else 1)
  display+=(pos-display)*(param if model=='filter' else 1)
  history.append(np.linalg.norm(display))
 times,truth=np.array(obs).T
 pred=np.interp(times/fps*60,np.arange(len(history)),history)
 return np.mean((truth-pred)**2)
grid={'hard':[71.4],'radius':[65,67,68,69,70,71],'partial':[.1,.25,.5,.75],
      'spring':[800,1600,3200,6400,12800],'limit':[.25,.5,.75,1.],'filter':[.4,.6,.8,.9]}
def main():
 events=list(csv.DictReader(open('events.csv')))
 traces=json.load(open('traces.json'))
 data=list(samples(events,traces))
 select=lambda s:[a for a in data if a[1]==s]
 def score(sub,key,p):return np.sqrt(np.mean([predict(a,key,p) for a in sub]))
 if '--test' not in sys.argv:
  settings={k:min(grid[k],key=lambda p:score(select('train'),k,p)) for k in grid}
  ranking=sorted(settings,key=lambda k:score(select('val'),k,settings[k]))
  print('Order',ranking)
  Path('frozen.json').write_text(json.dumps(dict(settings=settings,ranking=ranking),indent=2)+'\n')
  splits=['train','val']
 else:
  settings=json.load(open('frozen.json'))['settings']
  splits=['train','val','test','pov']
 with open('errors.csv','w') as f:
  writer=csv.writer(f,lineterminator='\n');writer.writerow(['id','split',*settings])
  for split in splits:
   sub=select(split)
   print(split,len(sub),{k:round(score(sub,k,p),3) for k,p in settings.items()} if sub else 'empty')
   for a in sub:writer.writerow([*a[:2],*[round(float(predict(a,k,p)),5) for k,p in settings.items()]])
if __name__=='__main__':main()
