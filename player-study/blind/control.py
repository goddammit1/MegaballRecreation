"""Use proximity as a proxy for control. All distances use the local ball frame."""
import numpy as np, json,base64,gzip,csv
from pathlib import Path
here=Path(__file__).resolve().parent
def load(name):
    src=(here/(name+'-AB.html')).read_text(encoding='utf8')
    return json.loads(gzip.decompress(base64.b64decode(src.split("atob('")[1].split("'")[0])))
def simulate(tape):
    for t,(ball,*team) in enumerate(tape):
        x,y=np.array(ball)/100
        ps=[]
        for j,(u,v,*_) in enumerate(team):
            ps.append((u/100-x,v/100-y,-1 if j<3 else 1))
        yield t,x,y,ps
transitions=[]
def measure(frames,real=False,label="video",clip=0):
    data=[];prev={};serial=0
    for t,bx,by,players in frames:
        entries=[]
        for x,y,s in players:
            d=np.hypot(x,y)
            if d>145:continue
            u,v=x+bx,y+by
            options=[(np.hypot(u-i,v-j),key)for key,(i,j,team) in prev.items() if s==team]
            gap,key=min(options,default=(99,None))
            if gap>19:serial+=1;key=serial
            else:del prev[key]
            entries.append((key,u,v,s,d,x,y))
        prev={k:(u,v,s) for k,u,v,s,*_ in entries}
        dense=sum(e[4]<140 for e in entries)>=3 and (real or abs(bx-815)<400 and abs(by-405)<215)
        data.append((dense,{k:(d,x,y)for k,_,_,_,d,x,y in entries}))
    # Measure changes of direction relative to the pair. Both identities
    # must be visible throughout, with a stable nearest player on each side.
    def nearest(p):
        return min(p,key=lambda j:p[j][0]) if p else None
    last=-10
    for t in range(3,len(data)-3):
        dense,p=data[t]
        if not dense or t-last<6:continue
        i,j=nearest(data[t-1][1]),nearest(p)
        if i is None or j is None or i==j:continue
        if data[t-1][1][i][0]>=63 or p[j][0]>=63:continue
        if nearest(data[t-2][1])!=i or nearest(data[t+1][1])!=j:continue
        span=[q for _,q in data[t-3:t+4]]
        if any(i not in q or j not in q for q in span):continue
        path=np.array([[-(q[i][k]+q[j][k])/2 for k in (1,2)] for q in span])
        u=path[3]-path[0];v=path[6]-path[3]
        dist=np.linalg.norm(u)+np.linalg.norm(v)
        bend=np.linalg.norm(v-u)/max(.001,dist)
        transitions.append([label,clip,t,round(dist,2),round(bend,3)])
        last=t
    rows=[]
    for i,(dense,p) in enumerate(data[:-6]):
        if not dense:continue
        near=sorted((d,j) for j,(d,*_) in p.items() if d<63)
        if not near:continue
        d,j=near[0]
        run=0
        for _,q in data[i+1:i+7]:
            if j not in q or q[j][0]>=63:break
            run+=1
        z=data[i+6][1].get(j)
        drift=np.hypot(z[1]-p[j][1],z[2]-p[j][2]) if z else 999
        # A change in the nearest tracked player is a proxy, not possession.
        switch=next((k for k in range(1,7) if any(m!=j and a[0]<63 and a[0]<data[i+k][1].get(j,[999])[0] for m,a in data[i+k][1].items())),0)
        rows.append([run==6,run==6 and drift<12,switch>0,len(near)>1,switch>0 and switch<=3])
    return np.array(rows,dtype=int).reshape(-1,5)

if __name__=='__main__':
    from audit import longest
    ref=json.loads((here/'control_tracks.json').read_text())
    groups={'video':[measure(f,True,clip=n) for n,f in ref.items()]}
    for k,c in enumerate(load('Loose'),1):
        for index,tape in enumerate(c['frames']):
            key=c['kind']+('-test' if index else '-base')
            groups.setdefault(key,[]).append(measure(simulate(tape),label=key,clip=k))
            a=np.array([[p[:2]for p in row] for row in tape])/100
            print(key,'still ticks',longest(a,2)[0])
    with open(here/'control_summary.csv','w',newline='') as f:
        w=csv.writer(f,lineterminator='\n')
        w.writerow('group frames same_100ms together_100ms switch_100ms overlap switch_50ms'.split())
        for label,rr in groups.items():
            a=np.vstack(rr)
            w.writerow([label,len(a),*np.round(a.mean(0),4)])

    with open(here/'switches.csv','w',newline='') as f:
        w=csv.writer(f,lineterminator='\n')
        w.writerow('group clip local_frame travel_100ms bend'.split())
        w.writerows(transitions)
    for key in groups:
        a=np.array([r[3:] for r in transitions if r[0]==key])
        if len(a):print(key,len(a),np.median(a,0))
