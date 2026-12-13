"""Replay the same release windows under each display filter, in Node."""
import csv,subprocess,json,numpy as np
from pathlib import Path
here=Path(__file__).resolve().parent
src=(here/'Play.html').read_text(encoding='utf8').split('<script type="module">')[1]
js='globalThis.window=globalThis;\n'+src[:src.index('const $=')]+src[src.index('let match,history'):src.index('function draw(')]
rows=list(csv.DictReader(open(here/'wide_launches.csv')))
js+=r'''
physics.setReception('bounce');
const weights=[0,.05,.10,.15,.20,.25,.30,.35,.4,.45,.5];
for(let seed=41000;seed<41096;seed++){
 let s=Number(seed);
 match=createMatch('3v3',false,120,()=>((s=Math.imul(s,1664525)+1013904223>>>0)/4294967296));
 while(match.phase==='countdown')match.step();
 historyFrames=[];
 const frames=[];
 for(let i=0;i<900;i++){
   match.step();if(match.phase!=="playing")break;snapshot();
   if(i<4){frames.push(null);continue}
   mode=2;
   const balls=[view().ball,...weights.map(w=>live(historyFrames[1],historyFrames[2],w).ball)];
   if(i>=92)frames.push([balls.map(b=>[b.x,b.y]),historyFrames[2].players.map(p=>[p.x,p.y])]);
 }
 console.log(JSON.stringify(frames.filter(Boolean)));
}
'''
from departures import departures
records=[]
with subprocess.Popen(['node','--input-type=module'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,encoding='utf8') as proc:
 proc.stdin.write(js)
 proc.stdin.close()
 for line in proc.stdout:
    frames=json.loads(line)
    if len(frames)<13:continue
    balls=np.array([b for b,p in frames])
    ps=np.array([p for b,p in frames])
    coords=balls[:,0]
    groups=[(t,x,y,[(u,v,j//3)for j,(u,v)in enumerate(ps[t]-[x,y])]) for t,(x,y) in enumerate(coords)]
    for t,*_ in departures(groups,False):
        j=np.linalg.norm(ps[t]-coords[t],axis=1).argmin()
        records.append(balls[t-3:t+4]-ps[t-3:t+4,j,None])
 assert proc.wait()==0
a=np.array(records)
print(len(a));assert len(a)>0
peak=np.linalg.norm(np.diff(a,n=2,axis=1)[:,1:4],axis=-1).max(1)
post=np.linalg.norm(a[:,6]-a[:,3],axis=-1)/3
v=np.array([[float(r[k])for k in 'm2 m1 s1 s2 s3 peak post'.split()]for r in rows if r['mode']=='video'])
clean=v[(v[:,:5]>0).all(1)]
print(len(clean),np.median(clean,0))
with open(here/'pov_filter.csv','w',newline='') as f:
 w=csv.writer(f,lineterminator='\n')
 w.writerow(['mode','n','peak','post','peak_quantile_error'])
 for j,key in enumerate(['old',*np.arange(11)/20]):
    q=[.25,.5,.75]
    error=np.abs(np.quantile(peak[:,j],q)-np.quantile(clean[:,5],q)).mean()
    w.writerow([key,len(a),*np.round([np.median(peak[:,j]),np.median(post[:,j]),error],3)])
