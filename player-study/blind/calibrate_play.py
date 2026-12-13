"""Read the actual main-branch measurements. No colour classification of actions."""
import subprocess,io,json
from pathlib import Path
from baseline import copy_engine
import pandas as pd,numpy as np
here=Path(__file__).resolve().parent
def read(name):
    return pd.read_csv(io.BytesIO(subprocess.check_output(['git','show','main:data/'+name+'.csv'],cwd=here)))
bars=read('pov_bars')
motion=read('pov_motion')
q=read('power_review').query("label=='quick' and err<=8")
carry=[]
cams=[]
for src in ['11050','g500']:
    d=read('power_'+src).dropna(subset=['cx','cy','px','py']).set_index('f')
    a=d[['px','py']].values-d[['cx','cy']].values
    b=d[['x','y']].values-d[['cx','cy']].values
    cam=np.array([960,540])-d[['cx','cy']].values
    rel=np.linalg.norm(a-b,axis=1)
    for ax in range(2):
        ok=(np.diff(d.index)==1)&(abs(np.diff(cam[:,ax]))<20)&(abs(cam[1:,ax])<[57,105][ax])&(abs(cam[:-1,ax])<[57,105][ax])
        A=np.stack([a[1:,ax]-cam[:-1,ax],b[1:,ax]-cam[:-1,ax]],1)[ok]
        v=np.diff(cam[:,ax])[ok]
        cams.append(np.column_stack([A,v]))
    tab=bars[bars.source.str.startswith(src[0])]
    green=tab[tab.bar=='green'].set_index('frame').px
    red=tab[tab.bar=='red'].set_index('frame').px
    idx=np.flatnonzero((rel<=64)&(rel>=40)&(d.q.values>.75))
    runs=np.split(idx,np.where(np.diff(d.index[idx])>1)[0]+1)
    for run in runs:
        for j in range(0,len(run)-10):
            i=run[j:j+11];f=d.index[i]
            p=a[i];ball=b[i]
            if np.linalg.norm(np.diff(p,axis=0),axis=1).max()>28:continue
            u=p[-1]-p[0]
            speed=np.linalg.norm(u)/1669.5/.4
            drift=np.max(np.linalg.norm(p-p[0]-np.linspace(0,1,11)[:,None]*u,axis=1))
            gs=green.reindex(f).dropna()
            charge=red.reindex(f).count()
            change=np.polyfit(gs.index-f[0],gs,1)[0]*10 if len(gs)>=6 else np.nan
            mode='charge' if charge>=9 else 'sprint' if change<-4 else 'run' if change>4 else 'unknown'
            group='C' if src=='g500' else 'A' if f[0]<5000 else 'B'
            if np.linalg.norm(u-(ball[-1]-ball[0]))>16:continue
            carry.append([group,d.index[run[0]],f[0],speed,np.linalg.norm(ball[-1]-ball[0])/1669.5/.4,drift,mode,change,np.median(rel[i])])
c=pd.DataFrame(carry,columns='group episode frame speed ball drift mode change gap'.split())
clean=c.query("drift<=10 and speed>.05 and mode!='unknown'").copy()
clean=clean.groupby(["group","mode","episode"],as_index=False).median()
print(clean.groupby(['group','mode']).speed.agg(['count','median']))
print(clean.groupby('mode').speed.agg(['count','median']))
print(q.groupby('g').j5.mean())
print(motion.query("selected").groupby(['group','mode']).full_s.median())
X=np.vstack(cams)
w=np.linalg.lstsq(X[:,:2],X[:,2],rcond=None)[0]
print(w,-25*np.log(1-sum(w)),w/w.sum())
clean.to_csv(here/'pov_carry.csv',index=False,float_format='%.7f')
review=read('impulse_reviewed')
def err(k):
    return np.sqrt(np.mean((review.jump_n-k)**2+review.jump_t**2))
for k in [.334,q.j5.mean(),.334*1.1]:
    print('kick',k,err(k),np.sqrt(np.mean((q.j5-k)**2)))
for train,test in [(cams[:2],cams[2:]),(cams[2:],cams[:2])]:
    fit=np.vstack(train);hold=np.vstack(test)
    wc=np.linalg.lstsq(fit[:,:2],fit[:,2],rcond=None)[0]
    print('cam',len(hold),*[np.sqrt(np.mean((hold[:,:2]@v-hold[:,2])**2))for v in [wc,np.ones(2)*(1-np.exp(-2.25/25))/2]])
print('n',len(X),clean.groupby(['group','episode']).ngroups)
print('green',motion.query('selected').groupby('mode').full_s.median())
print('rates',clean.groupby('mode').speed.median().to_dict())
# Calibrate on a sustained straight push, measuring actual motion after collision response.
# The same game modules are used for identification and verification.
target=clean.groupby('mode').speed.median().to_dict()
probe="""
import {createArena,physics} from './prototype/js/arena.js';
import {createMatch} from './prototype/js/match.js';
function push(speed,mode){
 const p=createMatch('3v3',true).arena.players[0];
 p.x=815-45.5*1630/1629.5;
 const arena=createArena([p]);
 p.runSpeed=p.sprintSpeed=speed;
 let x;
 for(let t=0;t<60;t++){
   arena.step([{x:1,shift:mode==='sprint',charging:mode==='charge'}]);
   if(t===35)x=p.x;
 }
 return (p.x-x)/1630/.4;
}
const out={};
for(const [mode,target] of Object.entries(TARGET)){
 const baseline=mode==='sprint'?0.154:0.108;
 let l=0,r=baseline*2;
 for(let i=0;i<32;i++){
   const m=(l+r)/2;
   if(push(m,mode)<target)l=m;else r=m;
 }
 out[mode]={baseline:push(baseline,mode),target,rate:r,actual:push(r,mode)};
}
console.log(JSON.stringify(out))
"""
import tempfile,shutil
with tempfile.TemporaryDirectory() as t:
    temp=Path(t)
    copy_engine(temp)
    src=(temp/'lab/physics.js').read_text(encoding='utf8')
    assert 'const CONTACT_RESTITUTION = 0.30;' in src
    (temp/'lab/physics.js').write_text(src.replace('const CONTACT_RESTITUTION = 0.30;','const CONTACT_RESTITUTION = 0;'),encoding='utf8')
    response=json.loads(subprocess.check_output(['node','--input-type=module'],input=probe.replace('TARGET',json.dumps(target)),cwd=temp,text=True))
stamina=motion.query("selected").groupby('mode').full_s.median().to_dict()
fit=dict(main=subprocess.check_output(['git','rev-parse','main'],cwd=here,text=True).strip(),carry=response,stamina=stamina,
         quick=float(q.j5.mean()),quick_n=len(q),outgoing=float(q.vo.median()),quick_rmse={str(k):float(err(k))for k in [.334,q.j5.mean(),.334*1.1]})
(here/'pov_fit.json').write_text(json.dumps(fit,indent=2)+'\n')
