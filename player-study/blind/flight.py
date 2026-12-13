"""Compare release timing on the same recorded match, with no simulation feedback."""
import base64,csv,gzip,json,subprocess,tempfile
import numpy as np
from pathlib import Path
from pack import here,root,simulate
from departures import departures
from control import simulate as points
from audit import longest

cases=[(642,220),(3174457726,238),(611,254),(661,178)]
def variants(tape):
    xy=np.array([b for b,*_ in tape])/100
    ps=np.array([[p[:2]for p in team]for _,*team in tape])/100
    # progress=0 is the first recorded tick of an accepted action in the arena.
    hits=[t for t,(_, *team) in enumerate(tape) if any(p[4]==0 for p in team)]
    lead=np.zeros(len(tape))
    for t in hits:
        for i in range(t,min(t+9,len(tape)-1)):
            lead[i]=max(lead[i],.8*(1-(i-t)/9)**2)
    shift=np.diff(xy,axis=0,append=xy[-1:])*lead[:,None]
    # Five-frame centred filter. Limit the displacement near other players.
    padded=np.pad(xy,((2,2),(0,0)),mode='edge')
    avg=sum(w*padded[j:j+len(tape)] for j,w in enumerate([1,2,3,2,1]))/9
    def bounded(delta):
        s=np.minimum(1,8/np.maximum(np.linalg.norm(delta,axis=1),1e-8))
        for _ in range(10):
            bad=(np.linalg.norm((xy+s[:,None]*delta)[:,None]-ps,axis=2)<42).any(1)
            s[bad]*=.7
        out=xy+s[:,None]*delta
        out[[0,-1]]=xy[[0,-1]]
        return out
    versions=[xy,bounded(shift),bounded(avg-xy)]
    return hits,versions

def build(work):
    simulate(work,[])
    subprocess.run(['node','record.mjs','flight',json.dumps([(seed,0)for seed,_ in cases])],cwd=work,check=True)
    data=[];stats=[]
    for seed,focus in cases:
        tape=json.loads((work/f'{seed}.json').read_text())
        hits,versions=variants(tape)
        assert len(tape)==900 and focus in hits
        assert longest(np.array([[p[:2]for p in f]for f in tape])/100,2)[0]<12
        events=[i for i in hits if 4<=i<895 and abs(tape[i][0][0]-81500)<42000 and abs(tape[i][0][1]-40500)<24000]
        for j,xy in enumerate(versions):
            assert np.isfinite(xy).all() and np.linalg.norm(xy-versions[0],axis=1).max()<=8.001
            for i in events:
                a=np.diff(xy[i-3:i+4],axis=0)
                stats.append([seed,j,i,*np.round([np.linalg.norm(a[2]),np.linalg.norm(a[3]),np.linalg.norm(np.diff(a,axis=0),axis=1).max()],3)])
        data.append(dict(focus=focus,players=[team for _,*team in tape],balls=[np.rint(x*100).astype(int).tolist()for x in versions]))
    with open(here/'flight_stats.csv','w',newline='')as f:
        w=csv.writer(f,lineterminator='\n');w.writerow('seed mode tick same_step next_step peak_change'.split());w.writerows(stats)
    for j in range(3):
        a=np.array([r[3:]for r in stats if r[1]==j])
        print(j,len(a),np.median(a,axis=0))
    modules=['const DT=1/60;']
    for name in ['config','theme','renderer']:
        modules.extend(s for s in (root/f'prototype/js/{name}.js').read_text(encoding='utf8').splitlines() if not s.startswith('import '))
    payload=base64.b64encode(gzip.compress(json.dumps(data,separators=(',',':'),allow_nan=False).encode(),mtime=0)).decode()
    ref=(here/'reference.in').read_text(encoding='utf-8-sig').replace('верхняя бровка','центр поля').replace('1:33','0:50').replace('3:26','3:42').replace('openClip(89)','openClip(47)').replace('openClip(201)','openClip(219)')
    html=(here/'flight.in').read_text(encoding='utf-8-sig').replace('REF_CONTROLS',ref).replace('GAME_MODULES','\n'.join(modules)).replace('GAME_DATA',payload)
    (here/'Flight.html').write_text(html,encoding='utf8')
if __name__=='__main__':
    with tempfile.TemporaryDirectory() as d:build(Path(d))
