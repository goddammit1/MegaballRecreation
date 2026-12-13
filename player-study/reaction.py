"""Normal velocity changes across relative-distance minima, no claim of input state."""
from boundary import *
import numpy as np,json
events=list(csv.DictReader(open('events.csv')))
traces=json.load(open('traces.json'))
out=[]
for e,w in zip(events,traces):
 if e['type']!='ball' or e['context']!='clear' or e['pitch']!='interior' or e['split'] in ('old','edge','reserve'):continue
 n=int(e['minimum'])
 if not 37<float(e['dmin'])<=50:continue
 window=[r for r in w if abs(r[0]-n)<=6 and r[0] in cam and r[4]>=60 and r[6]>100 and margin(r)>60]
 if not any(r[0]==n for r in window):continue
 center=next(r for r in window if r[0]==n)
 axis=-np.array(center[2:4])/center[1]
 def velocity(data):
  if len(data)<3:return None
  t=np.array([(r[0]-n)/60 for r in data])
  xy=np.array([(np.array(r[7:11]).reshape(2,2)-cam[r[0]])@axis for r in data])
  return np.polyfit(t,xy,1)[0]/1629.5
 a=velocity([r for r in window if r[0]<n])
 b=velocity([r for r in window if r[0]>n])
 if a is None or b is None:continue
 db,dp=b-a
 if a[1]-a[0]<.04 or max(abs(a[1]),abs(b[1]))>.22:continue
 group='large' if db>.235 else 'mid' if db>.055 else 'weak'
 out.append([e['id'],n,group,*[round(x,5) for x in (*a,*b,db,dp,dp+.5*db)]])
with open('reaction.csv','w') as f:
 wr=csv.writer(f,lineterminator='\n');wr.writerow('id frame group ball_in player_in ball_out player_out delta_ball delta_player residual'.split());wr.writerows(out)
for key in ('mid','weak','large'):
 vals=np.array([r[3:] for r in out if r[2]==key])
 if len(vals):print(key,len(vals),np.median(vals,axis=0),sum(vals[:,5]<0),np.median(abs(vals[:,5])),np.median(abs(vals[:,6])))
